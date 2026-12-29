import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcp, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { clientCredentials, createForwarder } from "../src/forward.ts";
import { sendAstm } from "../src/simulator.ts";

/* Le pont lancé comme en exploitation, avec son vrai compte de service, face à une API simulée. */
let api: Server;
let base = "";
let tokens = 0;
let refuseToken = false;
let expiresIn = 300;
let messages: { auth: string | undefined }[] = [];
before(async () => {
  api = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/token") {
        tokens += 1;
        res.statusCode = refuseToken ? 401 : 200;
        return res.end(JSON.stringify({ access_token: `jeton-${tokens}`, expires_in: expiresIn }));
      }
      messages.push({ auth: req.headers.authorization });
      return res.end(JSON.stringify({ accepted: [{}], rejected: [] }));
    });
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});
after(() => api.close());

const folder = () => mkdtempSync(join(tmpdir(), "pont-"));
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createTcp().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
function launch(extra: Record<string, string>, ...args: string[]) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../src/main.ts", import.meta.url)), ...args],
    {
      env: {
        PATH: process.env.PATH,
        ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
        BRIDGE_API_URL: base,
        BRIDGE_TOKEN_URL: `${base}/token`,
        BRIDGE_CLIENT_SECRET: "essai",
        BRIDGE_HOST: "127.0.0.1",
        ...extra,
      },
    },
  );
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  const end = new Promise<number | null>((r) => child.on("close", (code) => r(code)));
  return { child, end, output: () => output };
}
const until = async (fn: () => boolean, what: () => string) => {
  for (let i = 0; i < 200; i += 1) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`délai dépassé : ${what()}`);
};

test("pont en service : reçoit l'automate, envoie à l'API avec son jeton, s'arrête sur demande", async () => {
  const spool = folder();
  const port = await freePort();
  messages = [];
  const p = launch({ BRIDGE_ANALYZER: "SIM1", BRIDGE_PORT: String(port), BRIDGE_SPOOL_DIR: spool });
  try {
    await until(() => p.output().includes('"listening"'), p.output);
    await sendAstm("127.0.0.1", port, [
      "H|\\^&|||Analyseur",
      "O|1|S-000123X||^^^GLU",
      "R|1|^^^GLU|5.2|mmol/L|||||F",
      "L|1|N",
    ]);
    await until(() => p.output().includes('"delivered"'), p.output);
    assert.match(messages[0]?.auth ?? "", /^Bearer jeton-/);
    assert.equal(readdirSync(join(spool, "done")).length, 1);
  } finally {
    p.child.kill("SIGTERM");
  }
  assert.equal(await p.end, 0, p.output());
  rmSync(spool, { recursive: true, force: true });
});

test("--requeue : les messages refusés repartent, puis le programme se termine", async () => {
  const spool = folder();
  mkdirSync(join(spool, "rejected"), { recursive: true });
  writeFileSync(
    join(spool, "rejected", "1.json"),
    JSON.stringify({
      id: "m-1",
      receivedAt: new Date().toISOString(),
      message: { analyzer: "SIM1", specimenScan: "S-1", results: [], skipped: [] },
    }),
  );
  messages = [];
  const p = launch({ BRIDGE_SPOOL_DIR: spool }, "--requeue");
  assert.equal(await p.end, 0, p.output());
  assert.match(p.output(), /"requeued","count":1/);
  assert.equal(messages.length, 1);
  assert.ok(existsSync(join(spool, "done", "1.json")));
  rmSync(spool, { recursive: true, force: true });
});

test("réglage manquant ou protocole inconnu : le pont ne démarre pas et dit pourquoi", async () => {
  const spool = folder();
  const [missing, unknown] = [
    launch({ BRIDGE_API_URL: "", BRIDGE_SPOOL_DIR: spool }),
    launch({ BRIDGE_ANALYZER: "SIM1", BRIDGE_PROTOCOL: "autre", BRIDGE_SPOOL_DIR: spool }),
  ];
  assert.notEqual(await missing.end, 0);
  assert.match(missing.output(), /BRIDGE_API_URL est obligatoire/);
  assert.notEqual(await unknown.end, 0);
  assert.match(unknown.output(), /astm ou hl7/);
  rmSync(spool, { recursive: true, force: true });
});

test("jeton du pont : gardé tant qu'il est valable, redemandé sur ordre, refus signalé", async () => {
  tokens = 0;
  const source = clientCredentials({ tokenUrl: `${base}/token`, clientId: "p", clientSecret: "s" });
  assert.equal(await source.token(), "jeton-1");
  assert.equal(await source.token(), "jeton-1");
  assert.equal(await source.token(true), "jeton-2");
  expiresIn = 30; // moins d'une minute : déjà à renouveler
  assert.equal(await source.token(true), "jeton-3");
  assert.equal(await source.token(), "jeton-4");
  expiresIn = 300;
  refuseToken = true;
  await assert.rejects(source.token(true), /jeton refusé \(401\)/);
  refuseToken = false;
});

test("API injoignable : le message reste en file", async () => {
  const spool = folder();
  const events: string[] = [];
  const f = createForwarder({
    spoolDir: spool,
    apiUrl: "http://127.0.0.1:1",
    tokens: { token: async () => "jeton" },
    log: (e) => events.push(String(e.event)),
  });
  f.submit({ analyzer: "SIM1", specimenScan: "S-1", results: [], skipped: [] });
  await until(
    () => events.includes("api_unreachable"),
    () => events.join(),
  );
  assert.equal(f.pendingCount(), 1);
  f.stop();
  rmSync(spool, { recursive: true, force: true });
});
