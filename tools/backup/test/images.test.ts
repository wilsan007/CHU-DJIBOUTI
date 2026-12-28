import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { listImages, restoreImages, saveImages, type Filter } from "../src/images.ts";
import { TAR_END, readTar, tarEntry } from "../src/tar.ts";

// Orthanc simulé : mêmes adresses et mêmes réponses, l'identifiant dépend du contenu. Le vrai Orthanc et le vrai `age` sont essayés par
// tools/backup/full-test.sh ; ici le « chiffrement » est `cat`, pour lire ce qui est écrit.
const COPY: Filter = ["cat"];
const idOf = (data: Buffer | string): string =>
  (createHash("sha1").update(data).digest("hex").match(/.{8}/g) as string[]).join("-");
let store = new Map<string, { data: Buffer; study: string }>();
let vanish = "";
let server: Server;
let dir = "";
const orthanc = { url: "", user: "chu", password: "essai" };
/** Les deux premiers octets donnent l'étude. */
const put = (data: Buffer): string => {
  const id = idOf(data);
  store.set(id, { data, study: idOf(data.subarray(0, 2)) });
  return id;
};

before(async () => {
  server = createServer((req, res) => {
    const json = (body: unknown, status = 200): void => {
      res.writeHead(status).end(JSON.stringify(body));
    };
    const basic = `Basic ${Buffer.from("chu:essai").toString("base64")}`;
    if (req.headers.authorization !== basic) return json({}, 401);
    const [, kind, id = "", file] = (req.url ?? "").split("/");
    if (req.method === "POST") {
      const parts: Buffer[] = [];
      req.on("data", (d: Buffer) => parts.push(d));
      req.on("end", () => {
        const data = Buffer.concat(parts);
        const had = store.has(idOf(data));
        json({ ID: put(data), Status: had ? "AlreadyStored" : "Success" });
      });
      return;
    }
    if (kind === "series") return json({ ParentStudy: id });
    if (!id) return json([...store.keys()]);
    const found = id === vanish ? undefined : store.get(id);
    if (!found) return json({}, 404);
    if (file) return void res.writeHead(200).end(found.data);
    json({ ParentSeries: found.study });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  orthanc.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());
beforeEach(() => {
  store = new Map();
  vanish = "";
  dir = mkdtempSync(join(tmpdir(), "chu-images-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let nights = 0;
const save = (packBytes = 1e9, encrypt = COPY) =>
  saveImages({ orthanc, dir, encrypt, stamp: `N${(nights += 1)}`, packBytes });
const restore = (study?: string) =>
  restoreImages({ orthanc, dir, decrypt: COPY, ...(study ? { study } : {}) });
const onePack = () => readdirSync(dir).find((f) => f.endsWith(".tar.age")) as string;

test("chaque nuit, seules les nouvelles images partent ; une image effacée est retrouvée à l'identique", async () => {
  const lost = randomBytes(5000);
  const id = put(lost);
  put(randomBytes(512));
  assert.deepEqual(await save(), { saved: 2, known: 0, packs: 1 });
  assert.deepEqual(await save(), { saved: 0, known: 2, packs: 0 });
  put(randomBytes(3));
  store.delete(id);
  assert.deepEqual(await save(), { saved: 1, known: 1, packs: 1 });
  assert.deepEqual(await restore(), { restored: 1, already: 2 });
  assert.deepEqual(store.get(id)?.data, lost);
  assert.deepEqual(await restore(), { restored: 0, already: 3 }, "rejouable");
});

test("restauration d'une seule étude, étude inconnue refusée", async () => {
  const a = put(Buffer.from("AA un"));
  const b = put(Buffer.from("BB deux"));
  await save();
  store = new Map();
  assert.deepEqual(await restore(idOf("AA")), { restored: 1, already: 0 });
  assert.ok(store.has(a) && !store.has(b));
  await assert.rejects(restore(idOf("CC")), /Étude absente/);
});

test("paquets coupés à la taille voulue ; une image effacée pendant la sauvegarde ne l'arrête pas", async () => {
  for (let i = 0; i < 5; i += 1) put(randomBytes(1000));
  vanish = [...store.keys()][2] as string;
  assert.deepEqual(await save(1500), { saved: 4, known: 0, packs: 2 });
  assert.equal(listImages(dir).length, 4);
  vanish = "";
  assert.equal((await save()).saved, 1, "reprise la nuit suivante");
});

test("paquet lisible par le tar du système", async () => {
  const data = randomBytes(700);
  const id = put(data);
  await save();
  const pack = join(dir, onePack());
  assert.equal(execFileSync("tar", ["-tf", pack], { encoding: "utf8" }).trim(), `${id}.dcm`);
  assert.deepEqual(execFileSync("tar", ["-xOf", pack]), data);
});

test("paquet abîmé, sans somme, ou chiffrement en échec", async () => {
  put(randomBytes(3000));
  await assert.rejects(save(1e9, ["sh", "-c", "head -c 10; exit 3"]), /Chiffrement en échec/);
  await assert.rejects(save(1e9, ["commande-absente"]));
  assert.deepEqual(readdirSync(dir), [], "rien de partiel ne reste");
  await save();
  const pack = onePack();
  const good = readFileSync(join(dir, pack));
  const bad = Buffer.from(good);
  bad[600] = (bad[600] as number) ^ 1;
  writeFileSync(join(dir, pack), bad);
  await assert.rejects(restore(), /altéré/);
  writeFileSync(join(dir, pack), good);
  await assert.rejects(
    restoreImages({ orthanc, dir, decrypt: ["false"] }),
    /Déchiffrement impossible/,
  );
  rmSync(join(dir, `${pack}.sha256`));
  assert.equal((await save()).saved, 1, "un paquet non terminé ne compte pas");
});

test("Orthanc en panne ou mot de passe faux : échec clair, aucun faux succès", async () => {
  const wrong = { ...orthanc, password: "faux" };
  await assert.rejects(
    saveImages({ orthanc: wrong, dir, encrypt: COPY, stamp: "X", packBytes: 1 }),
    /Orthanc répond 401/,
  );
  await assert.rejects(restore(), /Aucun paquet/);
});

test("archive coupée ou illisible", async () => {
  const whole = Buffer.concat([
    tarEntry("a", randomBytes(900)),
    tarEntry("b", Buffer.alloc(0)),
    TAR_END,
  ]);
  const read = async (data: Buffer, step: number): Promise<string[]> => {
    const names: string[] = [];
    const parts = async function* () {
      for (let i = 0; i < data.length; i += step) yield data.subarray(i, i + step);
    };
    for await (const f of readTar(parts())) names.push(`${f.name}:${f.data.length}`);
    return names;
  };
  assert.deepEqual(await read(whole, 77), ["a:900", "b:0"]);
  await assert.rejects(read(whole.subarray(0, 1000), 100), /incomplète/);
  await assert.rejects(read(Buffer.alloc(512, 7), 512), /illisible/);
  assert.throws(() => tarEntry("x".repeat(101), Buffer.alloc(1)), /trop long/);
});
