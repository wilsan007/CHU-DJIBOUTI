import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { TAR_END, readTar, tarEntry } from "./tar.ts";

/**
 * Images d'Orthanc : chaque nuit, seules les images encore jamais sauvegardées partent dans de nouveaux paquets chiffrés.
 * Une image effacée d'Orthanc, par erreur ou non, reste dans son paquet. On passe par l'API d'Orthanc et non par ses fichiers :
 * pas d'arrêt du service, et l'identifiant d'une image dépend de son contenu, donc les dossiers la retrouvent après restauration.
 *
 * Un paquet = `images-<date>-<n>.tar.age`, `.liste` (image, étude, octets, somme) et `.sha256`, écrit en dernier : sans lui, le paquet
 * ne compte pas et ses images repartent la nuit suivante.
 */
export interface Orthanc {
  url: string;
  user: string;
  password: string;
}
export interface Listed {
  instance: string;
  study: string;
  size: number;
  sha256: string;
}
/** Commande qui chiffre ou déchiffre de son entrée vers sa sortie, comme `age -r <clé publique>`. */
export type Filter = [command: string, ...args: string[]];

const ID = /^[0-9a-f]{8}(-[0-9a-f]{8}){4}$/;
const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

async function call(o: Orthanc, path: string, init: RequestInit = {}): Promise<Response> {
  const auth = Buffer.from(`${o.user}:${o.password}`).toString("base64");
  return fetch(`${o.url.replace(/\/$/, "")}${path}`, {
    ...init,
    headers: { authorization: `Basic ${auth}` },
    signal: AbortSignal.timeout(300_000),
  });
}
async function ok(o: Orthanc, path: string, init?: RequestInit): Promise<Response> {
  const res = await call(o, path, init);
  if (!res.ok) throw new Error(`Orthanc répond ${res.status} (${path})`);
  return res;
}
/** `null` : supprimée d'Orthanc pendant la sauvegarde. */
async function orNull(o: Orthanc, path: string): Promise<Response | null> {
  const res = await call(o, path);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Orthanc répond ${res.status} (${path})`);
  return res;
}

const packs = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /^images-.*\.tar\.age$/.test(f) && existsSync(join(dir, `${f}.sha256`)))
        .sort()
    : [];

function listPack(dir: string, pack: string): Listed[] {
  return readFileSync(join(dir, `${pack}.liste`), "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => {
      const [instance = "", study = "", size = "", sum = ""] = l.split(" ");
      if (!ID.test(instance) || !ID.test(study) || !/^[0-9a-f]{64}$/.test(sum))
        throw new Error(`Liste illisible : ${pack}.liste`);
      return { instance, study, size: Number(size), sha256: sum };
    });
}
export const listImages = (dir: string): Listed[] => packs(dir).flatMap((p) => listPack(dir, p));

/** Écrit un paquet : ce qui sort du chiffrement va dans un fichier partiel, dont la somme est calculée au passage. */
function openPack(path: string, encrypt: Filter) {
  const child = spawn(encrypt[0], encrypt.slice(1), { stdio: ["pipe", "pipe", "inherit"] });
  const out = createWriteStream(path, { mode: 0o600 });
  const hash = createHash("sha256");
  const finished = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    out.on("error", reject);
    // Le chiffrement s'arrête tout seul : son code de sortie dit pourquoi, pas l'erreur de tuyau.
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", (d: Buffer) => hash.update(d));
    child.stdout.pipe(out);
    let code: number | null = null;
    let written = false;
    const end = (): void => {
      if (code === null || !written) return;
      if (code === 0) resolve();
      else reject(new Error(`Chiffrement en échec (code ${code})`));
    };
    child.on("close", (c) => {
      code = c ?? 1;
      end();
    });
    out.on("close", () => {
      written = true;
      end();
    });
  });
  // Sans ceci, un échec survenu entre deux images arrêterait le programme avant son nettoyage.
  finished.catch(() => undefined);
  return {
    async write(data: Buffer): Promise<void> {
      if (!child.stdin.write(data)) await Promise.race([once(child.stdin, "drain"), finished]);
    },
    async close(): Promise<string> {
      child.stdin.end(TAR_END);
      await finished;
      return hash.digest("hex");
    },
    abort: () => child.kill(),
  };
}

export async function saveImages(o: {
  orthanc: Orthanc;
  dir: string;
  encrypt: Filter;
  stamp: string;
  /** Un paquet est clos au-delà de cette taille : une coupure ne fait perdre que le paquet en cours. */
  packBytes: number;
}): Promise<{ saved: number; known: number; packs: number }> {
  await mkdir(o.dir, { recursive: true, mode: 0o700 });
  const known = new Set(listImages(o.dir).map((l) => l.instance));
  const present = (await (await ok(o.orthanc, "/instances")).json()) as string[];
  const todo = present.filter((id) => !known.has(id));
  const studyOf = new Map<string, string>();
  let saved = 0;
  let made = 0;
  let at = 0;
  while (at < todo.length) {
    const name = `images-${o.stamp}-${String(made + 1).padStart(4, "0")}.tar.age`;
    const partial = join(o.dir, `${name}.partial`);
    const pack = openPack(partial, o.encrypt);
    const lines: Listed[] = [];
    let bytes = 0;
    try {
      for (; at < todo.length && bytes < o.packBytes; at += 1) {
        const instance = todo[at] as string;
        const about = await orNull(o.orthanc, `/instances/${instance}`);
        const file = about && (await orNull(o.orthanc, `/instances/${instance}/file`));
        if (!about || !file) continue;
        const { ParentSeries } = (await about.json()) as { ParentSeries: string };
        let study = studyOf.get(ParentSeries);
        if (!study) {
          const series = await orNull(o.orthanc, `/series/${ParentSeries}`);
          if (!series) continue;
          study = ((await series.json()) as { ParentStudy: string }).ParentStudy;
          studyOf.set(ParentSeries, study);
        }
        const data = Buffer.from(await file.arrayBuffer());
        await pack.write(tarEntry(`${instance}.dcm`, data));
        lines.push({ instance, study, size: data.length, sha256: sha256(data) });
        bytes += data.length;
      }
      const sum = await pack.close();
      if (lines.length === 0) {
        await rm(partial, { force: true });
        continue;
      }
      const list = lines.map((l) => `${l.instance} ${l.study} ${l.size} ${l.sha256}\n`).join("");
      await rename(partial, join(o.dir, name));
      await writeFile(join(o.dir, `${name}.liste`), list, { mode: 0o600 });
      await writeFile(
        join(o.dir, `${name}.sha256`),
        `${sum}  ${name}\n${sha256(Buffer.from(list))}  ${name}.liste\n`,
        { mode: 0o600 },
      );
    } catch (e) {
      pack.abort();
      await rm(partial, { force: true });
      throw e;
    }
    made += 1;
    saved += lines.length;
  }
  return { saved, known: present.length - todo.length, packs: made };
}

async function checkSum(dir: string, pack: string): Promise<void> {
  for (const line of readFileSync(join(dir, `${pack}.sha256`), "utf8")
    .trim()
    .split("\n")) {
    const [sum, name = ""] = line.split(/\s+\*?/);
    const hash = createHash("sha256");
    for await (const part of createReadStream(join(dir, basename(name))))
      hash.update(part as Buffer);
    if (hash.digest("hex") !== sum) throw new Error(`Fichier altéré ou incomplet : ${name}`);
  }
}

/** Renvoie les images à Orthanc. Rejouable : une image déjà présente ne change pas. */
export async function restoreImages(o: {
  orthanc: Orthanc;
  dir: string;
  decrypt: Filter;
  study?: string;
}): Promise<{ restored: number; already: number }> {
  let restored = 0;
  let already = 0;
  const all = packs(o.dir);
  if (all.length === 0) throw new Error(`Aucun paquet d'images dans ${o.dir}`);
  for (const pack of all) {
    const wanted = new Map(
      listPack(o.dir, pack)
        .filter((l) => !o.study || l.study === o.study)
        .map((l) => [l.instance, l]),
    );
    if (wanted.size === 0) continue;
    await checkSum(o.dir, pack);
    const child = spawn(o.decrypt[0], o.decrypt.slice(1), { stdio: ["pipe", "pipe", "inherit"] });
    const closed = new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (c) => resolve(c ?? 1));
    });
    closed.catch(() => undefined);
    child.stdin.on("error", () => undefined);
    createReadStream(join(o.dir, pack)).pipe(child.stdin);
    try {
      for await (const f of readTar(child.stdout as AsyncIterable<Buffer>)) {
        const l = wanted.get(f.name.replace(/\.dcm$/, ""));
        if (!l) continue;
        if (sha256(f.data) !== l.sha256) throw new Error(`Image altérée : ${l.instance}`);
        const res = await ok(o.orthanc, "/instances", {
          method: "POST",
          body: new Uint8Array(f.data),
        });
        const answer = (await res.json()) as { ID: string; Status: string };
        // Autre identifiant : les dossiers du CHU ne retrouveraient pas cette image.
        if (answer.ID !== l.instance)
          throw new Error(`Orthanc a changé l'identifiant de ${l.instance}`);
        if (answer.Status === "Success") restored += 1;
        else if (answer.Status === "AlreadyStored") already += 1;
        else throw new Error(`Orthanc refuse ${l.instance} : ${answer.Status}`);
        wanted.delete(l.instance);
      }
    } catch (e) {
      child.kill();
      // Rien n'est sorti du déchiffrement : la clé, pas l'archive, est en cause.
      if (e instanceof Error && e.message === "Archive incomplète" && (await closed) !== 0)
        throw new Error(`Déchiffrement impossible : ${pack} (mauvaise clé ?)`, { cause: e });
      throw e;
    }
    if ((await closed) !== 0) throw new Error(`Déchiffrement impossible : ${pack}`);
    if (wanted.size > 0)
      throw new Error(`${pack} : ${wanted.size} images de la liste sont absentes`);
  }
  if (o.study && restored + already === 0)
    throw new Error(`Étude absente des sauvegardes : ${o.study}`);
  return { restored, already };
}
