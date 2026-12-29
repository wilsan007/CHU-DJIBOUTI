import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { LIMITS } from "../../../apps/portal/src/limits.ts";
import { createWard, type Ward } from "./support/ward.ts";

let w: Ward;
before(async () => {
  w = await createWard();
  await w.call("admin", "POST", "/api/beds", { code: "P-1", ward: "Unité", label: "Lit 1" });
});
after(() => w.close());

const get = async (url: string, etag?: string, role: "nurse" | "cashier" = "nurse") =>
  w.t.app.inject({
    url,
    headers: { ...(await w.t.as(role)), ...(etag ? { "if-none-match": etag } : {}) },
  });

test("lecture sans changement : 304 vide, puis réponse complète dès que la liste change", async () => {
  const first = await get("/api/beds");
  const etag = String(first.headers.etag);
  assert.match(etag, /^W\/"/);
  assert.equal(first.headers["cache-control"], "no-store", "rien sur le disque du poste");
  const same = await get("/api/beds", etag);
  assert.deepEqual([same.statusCode, same.body, same.headers.etag], [304, "", etag]);
  await w.call("admin", "POST", "/api/beds", { code: "P-2", ward: "Unité", label: "Lit 2" });
  const changed = await get("/api/beds", etag);
  assert.equal(changed.statusCode, 200);
  assert.notEqual(changed.headers.etag, etag);
});

test("l'empreinte ne contourne ni la connexion, ni les droits, ni l'audit", async () => {
  const stay = await w.stay("P-1");
  const url = `/api/patients/${stay.patientId}`;
  const etag = String((await get(url)).headers.etag);
  const traces = async () =>
    (
      await w.db.owner.query(
        "select count(*)::int n from audit.log where patient_id = $1 and action = 'patient.read'",
        [stay.patientId],
      )
    ).rows[0].n as number;
  const n = await traces();
  assert.equal((await get(url, etag)).statusCode, 304);
  assert.equal(await traces(), n + 1, "une lecture sans changement reste une lecture tracée");
  assert.equal((await w.t.app.inject({ url, headers: { "if-none-match": etag } })).statusCode, 401);
  const beds = String((await get("/api/stays")).headers.etag);
  const refused = await get("/api/stays", beds, "cashier");
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.headers.etag, undefined);
});

test("une action ne reçoit jamais d'empreinte", async () => {
  const res = await w.t.app.inject({
    method: "POST",
    url: "/api/beds",
    headers: { ...(await w.t.as("admin")), "if-none-match": "*" },
    payload: { code: "P-3", ward: "Unité", label: "Lit 3" },
  });
  assert.deepEqual([res.statusCode, res.headers.etag], [201, undefined]);
});

test("fiche de séjour : le nombre de requêtes ne dépend pas du nombre de demandes", async () => {
  await w.call("admin", "POST", "/api/beds", { code: "P-4", ward: "Unité", label: "Lit 4" });
  const stay = await w.stay("P-4");
  const count = async (): Promise<number> => {
    const original = w.db.app.query.bind(w.db.app);
    let n = 0;
    w.db.app.query = ((...a: Parameters<typeof original>) => {
      n += 1;
      return original(...a);
    }) as typeof w.db.app.query;
    try {
      assert.equal((await get(`/api/stays/${stay.id}`)).statusCode, 200);
    } finally {
      w.db.app.query = original;
    }
    return n;
  };
  await w.order(stay.id, "REEDU-S");
  const before = await count();
  for (let i = 0; i < 5; i += 1) await w.order(stay.id, "REEDU-S");
  assert.equal(await count(), before);
  const view = (await w.call("nurse", "GET", `/api/stays/${stay.id}`)).body;
  assert.equal(view.orders.length, 7);
  assert.ok(view.orders.every((o: { status?: string }) => o.status));
});

test("séjours : un patient encore présent passe avant les sorties plus récentes", async () => {
  await w.call("admin", "POST", "/api/beds", { code: "P-5", ward: "Unité", label: "Lit 5" });
  await w.call("admin", "POST", "/api/beds", { code: "P-6", ward: "Unité", label: "Lit 6" });
  const old = await w.stay("P-5");
  const gone = await w.stay("P-6");
  await w.db.owner.query(
    "update hosp.stays set created_at = now() - interval '90 days' where id = $1",
    [old.id],
  );
  await w.db.owner.query(
    "update hosp.stays set status = 'discharged', bed_code = null where id = $1",
    [gone.id],
  );
  const ids = (await w.call("nurse", "GET", "/api/stays")).body.stays.map(
    (s: { id: string }) => s.id,
  );
  assert.ok(ids.indexOf(old.id) < ids.indexOf(gone.id));
});

/** Où se trouve chaque limite dans l'API : le portail doit annoncer la même. */
const SOURCES: Record<keyof typeof LIMITS, [file: string, text: string]> = {
  stays: ["hospitalization/service.ts", "created_at desc limit #"],
  prescriptions: ["prescriptions/service.ts", "order by signed_at desc, number desc limit #) r"],
  invoices: ["billing/schemas.ts", "max(#)"],
  cycles: ["sterilization/service.ts", "c.started_at desc limit #"],
  pregnancies: ["maternity/service.ts", "p.opened_at desc limit #"],
  childVisits: ["childhealth/service.ts", "order by next_visit_on limit #"],
  operations: ["theatre/service.ts", "emergency desc, created_at limit #"],
  bloodRequests: ["blood/requests.ts", "r.requested_at desc limit #"],
  bloodUnits: ["blood/units.ts", '"u.expires_on, u.number"} limit #'],
  stockItems: ["stock/service.ts", "order by kind, label_fr limit #"],
  purchaseOrders: ["stock/purchasing.ts", "number desc limit #"],
  staff: ["staff/service.ts", "order by family_name, given_name limit #"],
  programmes: ["sessions/programmes.ts", "number desc limit #"],
  infections: ["quality/infections.ts", "recorded_at desc limit #"],
  users: ["admin/service.ts", "order by username, id limit #"],
  deaths: ["mortuary/service.ts", "order by died_at desc limit #"],
  claims: ["billing/claims.ts", "b.number desc limit #"],
  recentConsultations: ["clinical/service.ts", "order by opened_at desc limit #`"],
};
test("listes pleines : le portail annonce la vraie limite du serveur", () => {
  for (const [name, [file, text]] of Object.entries(SOURCES)) {
    const code = readFileSync(new URL(`../src/modules/${file}`, import.meta.url), "utf8");
    const wanted = text.replace("#", String(LIMITS[name as keyof typeof LIMITS]));
    assert.ok(code.includes(wanted), `${name} : « ${wanted} » absent de ${file}`);
  }
});
