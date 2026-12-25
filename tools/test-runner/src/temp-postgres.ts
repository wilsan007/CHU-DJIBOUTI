import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chownSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TempPostgres {
  adminUrl: string;
  stop: () => void;
}

/**
 * Dossier des binaires PostgreSQL : variable PG_BIN, sinon les emplacements habituels (Debian et Ubuntu, Homebrew,
 * Postgres.app), version la plus récente d'abord. `null` si rien n'est installé.
 */
function findBinDir(): string | null {
  const fromEnv = process.env.PG_BIN;
  if (fromEnv) {
    if (existsSync(join(fromEnv, "initdb"))) return fromEnv;
    throw new Error(`PG_BIN ne contient pas initdb : ${fromEnv}`);
  }
  const roots = [
    "/usr/lib/postgresql",
    "/opt/homebrew/opt",
    "/usr/local/opt",
    "/Applications/Postgres.app/Contents/Versions",
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const found = readdirSync(root)
      .map((name) => ({
        dir: join(root, name, "bin"),
        version: /^(?:postgresql@)?(\d+)$/.exec(name),
      }))
      .filter((c) => c.version && existsSync(join(c.dir, "initdb")))
      .sort((x, y) => Number(y.version?.[1]) - Number(x.version?.[1]));
    if (found[0]) return found[0].dir;
  }
  return null;
}

/** Sans PostgreSQL installé : le même serveur jetable dans un conteneur, données en mémoire, joignable de cette machine seule. */
async function startDockerPostgres(): Promise<TempPostgres> {
  const docker = (...args: string[]) => spawnSync("docker", args, { encoding: "utf8" });
  if (docker("info", "--format", "{{.ServerVersion}}").status !== 0) {
    throw new Error(
      "Ni PostgreSQL ni Docker disponibles. Démarrez Docker, installez PostgreSQL 16 (ou indiquez PG_BIN), ou fournissez TEST_DATABASE_ADMIN_URL.",
    );
  }
  const image = process.env.TEST_POSTGRES_IMAGE ?? "postgres:16";
  console.warn(`PostgreSQL n'est pas installé : conteneur temporaire ${image}.`);
  const run = docker(
    ...["run", "-d", "--rm", "--name", `chu-tests-${randomBytes(4).toString("hex")}`],
    ...["-p", "127.0.0.1::5432", "-e", "POSTGRES_HOST_AUTH_METHOD=trust"],
    ...["--tmpfs", "/var/lib/postgresql/data", image],
    ...FAST_SETTINGS.flatMap((s) => ["-c", s]),
  );
  if (run.status !== 0) throw new Error(`Conteneur PostgreSQL impossible à lancer : ${run.stderr}`);
  const id = run.stdout.trim();
  const stop = () => void docker("rm", "-f", id);
  try {
    // Par TCP : pendant son initialisation, l'image ne répond que sur sa prise locale.
    const limit = Date.now() + 60_000;
    while (
      docker("exec", id, "pg_isready", "-q", "-h", "127.0.0.1", "-U", "postgres").status !== 0
    ) {
      if (Date.now() > limit)
        throw new Error(`PostgreSQL ne démarre pas : ${docker("logs", "--tail", "20", id).stderr}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    const port = docker("port", id, "5432/tcp").stdout.trim().split(":").pop();
    if (!port) throw new Error("Port du conteneur PostgreSQL introuvable.");
    return { adminUrl: `postgres://postgres@127.0.0.1:${port}/postgres`, stop };
  } catch (error) {
    stop();
    throw error;
  }
}

/** Base jetable : aucune garantie d'écriture sur disque, vitesse maximale. */
const FAST_SETTINGS = [
  "fsync=off",
  "synchronous_commit=off",
  "full_page_writes=off",
  "max_connections=200",
];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Démarre un PostgreSQL jetable (sans sauvegarde sur disque, très rapide) pour les tests.
 * PostgreSQL refuse de tourner sous le compte root : dans ce cas on passe par le compte `postgres`.
 */
export async function startTempPostgres(): Promise<TempPostgres> {
  const bin = findBinDir();
  if (!bin) return startDockerPostgres();
  const asRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const root = mkdtempSync(join(tmpdir(), "chu-pg-"));
  const data = join(root, "data");
  const sock = join(root, "sock");
  mkdirSync(sock);
  let wrap: (cmd: string, args: string[]) => [string, string[]] = (cmd, args) => [cmd, args];
  if (asRoot) {
    const uid = Number(execFileSync("id", ["-u", "postgres"], { encoding: "utf8" }).trim());
    const gid = Number(execFileSync("id", ["-g", "postgres"], { encoding: "utf8" }).trim());
    chownSync(root, uid, gid);
    chownSync(sock, uid, gid);
    wrap = (cmd, args) => ["runuser", ["-u", "postgres", "--", cmd, ...args]];
  }
  const run = (cmd: string, args: string[]) => {
    const [c, a] = wrap(cmd, args);
    return spawnSync(c, a, { encoding: "utf8" });
  };

  let init = run(join(bin, "initdb"), [
    "-D",
    data,
    "-U",
    "postgres",
    "--auth=trust",
    "-E",
    "UTF8",
    "--locale=C.UTF-8",
  ]);
  if (init.status !== 0) {
    rmSync(data, { recursive: true, force: true });
    init = run(join(bin, "initdb"), [
      "-D",
      data,
      "-U",
      "postgres",
      "--auth=trust",
      "-E",
      "UTF8",
      "--locale=en_US.UTF-8",
    ]);
  }
  if (init.status !== 0) {
    rmSync(root, { recursive: true, force: true });
    throw new Error(`initdb a échoué : ${init.stderr}`);
  }
  const port = await freePort();
  const options = [
    `-p ${port}`,
    `-k ${sock}`,
    "-c listen_addresses=127.0.0.1",
    ...FAST_SETTINGS.map((setting) => `-c ${setting}`),
  ].join(" ");
  const start = run(join(bin, "pg_ctl"), [
    "-D",
    data,
    "-l",
    join(root, "log"),
    "-w",
    "-o",
    options,
    "start",
  ]);
  if (start.status !== 0) {
    rmSync(root, { recursive: true, force: true });
    throw new Error(`Démarrage de PostgreSQL impossible : ${start.stderr || start.stdout}`);
  }
  return {
    adminUrl: `postgres://postgres@127.0.0.1:${port}/postgres`,
    stop: () => {
      run(join(bin, "pg_ctl"), ["-D", data, "-m", "immediate", "-w", "stop"]);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
