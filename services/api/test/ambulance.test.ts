import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ROLES, can } from "../src/auth/permissions.ts";
import { localDate } from "../src/common/time.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  admitPatient,
  importCatalogs,
  importClinicalCatalogs,
  makeCaller,
  newPatient,
  openCash,
  type Caller,
} from "./support/scenario.ts";

let db: TestDatabase;
let t: TestApp;
let call: Caller;

const NIL = "00000000-0000-4000-8000-000000000000";
const today = (): string => localDate(new Date());
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  await importClinicalCatalogs(call);
  const acts = await call(
    "admin",
    "POST",
    "/api/catalog/acts/import",
    `code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj
URG-T,Accueil des urgences,استقبال الطوارئ,3000,URG,consultation,Responsable test,2026-11-01
`,
  );
  assert.equal(acts.body.rejected.length, 0, acts.raw);
  await openCash(call);
});
after(async () => {
  await t.close();
  await db.drop();
});

const rescue = (over: Record<string, unknown> = {}) => ({
  kind: "rescue",
  urgent: true,
  place: "Quartier 4, face à la pharmacie",
  toEmergency: true,
  reason: "Chute d'une échelle",
  callerName: "Voisin",
  callerPhone: "77 00 00 00",
  ...over,
});
const free = [{ name: "Conducteur sans fiche", duty: "driver" }];

let plates = 0;
async function vehicle(over: Record<string, unknown> = {}): Promise<string> {
  plates += 1;
  const res = await call("nurse", "POST", "/api/ambulance/vehicles", {
    name: `Ambulance ${plates}`,
    plate: `${100 + plates} D 45`,
    ...over,
  });
  assert.equal(res.status, 201, res.raw);
  return res.body.id;
}
async function mission(over: Record<string, unknown> = {}): Promise<string> {
  const res = await call("reception", "POST", "/api/ambulance/missions", rescue(over));
  assert.equal(res.status, 201, res.raw);
  return res.body.id;
}
const act = (id: string, path: string, body: unknown) =>
  call("nurse", "POST", `/api/ambulance/missions/${id}/${path}`, body);
async function onTheWay(over: Record<string, unknown> = {}) {
  const vehicleId = await vehicle();
  const id = await mission(over);
  const res = await act(id, "dispatch", { vehicleId, crew: free });
  assert.equal(res.status, 200, res.raw);
  return { id, vehicleId };
}
let staff = 0;
async function agent(over: Record<string, unknown> = {}): Promise<string> {
  staff += 1;
  const res = await call("hr", "POST", "/api/staff", {
    givenName: "Agent",
    familyName: `Essai${staff}`,
    sex: "male",
    birthDate: "1988-06-01",
    phone: "+25377123456",
    category: "support",
    jobTitle: "Conducteur",
    departmentCode: "URG",
    hiredOn: "2020-01-15",
    ...over,
  });
  assert.equal(res.status, 201, res.raw);
  return res.body.id;
}
const arrive = (over: Record<string, unknown>) =>
  call("nurse", "POST", "/api/emergency/arrivals", {
    payerCode: "DIRECT",
    actCode: "URG-T",
    ...over,
  });

test("droits : réception, infirmier et médecin seulement ; la direction lit le résumé, sans nom", async () => {
  const period = `from=${today()}&to=${today()}`;
  for (const role of ROLES) {
    const allowed = can([role], "ambulance:manage");
    assert.equal(allowed, ["reception", "nurse", "doctor"].includes(role), role);
    const expected = allowed ? 200 : 403;
    for (const url of ["board", "crew", `missions?${period}`])
      assert.equal((await call(role, "GET", `/api/ambulance/${url}`)).status, expected, url);
    assert.equal(
      (await call(role, "GET", `/api/ambulance/summary?${period}`)).status,
      allowed || role === "direction" ? 200 : 403,
      role,
    );
    if (allowed) continue;
    for (const [method, url] of [
      ["POST", "vehicles"],
      ["GET", `vehicles/${NIL}`],
      ["PUT", `vehicles/${NIL}`],
      ["POST", `vehicles/${NIL}/status`],
      ["POST", "missions"],
      ["GET", `missions/${NIL}`],
      ["PUT", `missions/${NIL}`],
      ...["dispatch", "reassign", "progress", "no-transport", "cancel", "notes"].map(
        (x) => ["POST", `missions/${NIL}/${x}`] as const,
      ),
    ] as const)
      assert.equal(
        (await call(role, method, `/api/ambulance/${url}`, method === "GET" ? undefined : {}))
          .status,
        403,
        `${role} ${method} ${url}`,
      );
  }
  assert.equal((await call("reception", "GET", "/api/emergency/expected")).status, 403);
  assert.equal(
    (await call("reception", "POST", `/api/emergency/visits/${NIL}/ambulance`, {})).status,
    403,
  );
  assert.equal(
    (await call("reception", "POST", `/api/emergency/visits/${NIL}/transfer-ambulance`, {})).status,
    403,
  );
});

test("véhicules : immatriculation et nom uniques, états avec motif, corrections, inconnus", async () => {
  const id = await vehicle({ name: "Ambulance A", plate: "900 D 45" });
  const twice = { name: "Ambulance B", plate: "900d45" };
  const plate = await call("nurse", "POST", "/api/ambulance/vehicles", twice);
  assert.equal(plate.body.error.code, "plate_exists", plate.raw);
  const name = await call("nurse", "POST", "/api/ambulance/vehicles", {
    name: "ambulance a",
    plate: "901 D 45",
  });
  assert.equal(name.body.error.code, "name_exists", name.raw);
  assert.equal(
    (await call("nurse", "POST", "/api/ambulance/vehicles", { name: "X", plate: "--" })).status,
    400,
  );
  const put = await call("nurse", "PUT", `/api/ambulance/vehicles/${id}`, {
    name: "Ambulance A",
    plate: "900 D 45",
    equipment: "Brancard, oxygène",
  });
  assert.equal(put.body.equipment, "Brancard, oxygène", put.raw);
  const status = (s: string, reason = "Révision au garage") =>
    call("nurse", "POST", `/api/ambulance/vehicles/${id}/status`, { status: s, reason });
  assert.equal((await status("in_service")).body.error.code, "same_status");
  assert.equal((await status("out_of_service", "x")).status, 400);
  assert.equal((await status("out_of_service")).status, 200);
  const m = await mission();
  const refused = await act(m, "dispatch", { vehicleId: id, crew: free });
  assert.equal(refused.body.error.code, "vehicle_unavailable");
  // Retiré, il laisse son nom ; il ne revient pas tant qu'un autre le porte.
  assert.equal((await status("retired")).status, 200);
  await vehicle({ name: "Ambulance A" });
  assert.equal((await status("in_service")).body.error.code, "name_exists");
  const card = await call("nurse", "GET", `/api/ambulance/vehicles/${id}`);
  assert.deepEqual(
    card.body.states.map((s: { status: string }) => s.status),
    ["retired", "out_of_service", "in_service"],
  );
  assert.equal((await call("nurse", "GET", `/api/ambulance/vehicles/${NIL}`)).status, 404);
  assert.equal((await call("nurse", "PUT", `/api/ambulance/vehicles/${NIL}`, twice)).status, 404);
  await assert.rejects(
    db.owner.query("update ambulance.vehicle_states set reason = 'x'"),
    /ne se modifie/,
  );
});

test("mission complète : appel, départ, sur place, retour, arrivée ; étapes dans l'ordre et heures cohérentes", async () => {
  const { id, vehicleId } = await onTheWay();
  assert.equal(
    (await act(id, "dispatch", { vehicleId, crew: free })).body.error.code,
    "already_dispatched",
  );
  assert.equal(
    (await act(id, "progress", { status: "arrived" })).body.error.code,
    "bad_transition",
  );
  assert.equal(
    (await act(id, "progress", { status: "transporting" })).body.error.code,
    "bad_transition",
  );
  assert.equal(
    (await act(id, "no-transport", { reason: "Personne" })).body.error.code,
    "not_on_site",
  );
  const early = await act(id, "progress", { status: "on_site", at: ago(30) });
  assert.equal(early.body.error.code, "time_order", early.raw);
  const future = new Date(Date.now() + 3_600_000).toISOString();
  assert.equal((await act(id, "progress", { status: "on_site", at: future })).status, 400);
  assert.equal((await act(id, "progress", { status: "on_site", distanceKm: 3 })).status, 400);
  assert.equal((await act(id, "progress", { status: "on_site" })).body.status, "on_site");
  assert.equal(
    (await act(id, "progress", { status: "on_site" })).body.error.code,
    "bad_transition",
  );
  assert.equal((await act(id, "cancel", { reason: "Trop tard" })).body.error.code, "too_late");
  assert.equal((await act(id, "notes", { note: "Conscient, douleur au bras" })).status, 201);
  assert.equal((await act(id, "progress", { status: "transporting" })).status, 200);
  const end = await act(id, "progress", { status: "arrived", distanceKm: 12 });
  assert.equal(end.body.distanceKm, 12, end.raw);
  for (const [path, body] of [
    ["progress", { status: "arrived" }],
    ["cancel", { reason: "Trop tard" }],
    ["dispatch", { vehicleId, crew: free }],
    ["reassign", { vehicleId, crew: free, reason: "Trop tard" }],
  ] as const)
    assert.equal((await act(id, path, body)).body.error.code, "mission_closed", path);
  assert.equal(
    (await call("nurse", "PUT", `/api/ambulance/missions/${id}`, rescue())).body.error.code,
    "mission_closed",
  );
  const card = await call("doctor", "GET", `/api/ambulance/missions/${id}`);
  assert.deepEqual(
    card.body.events.map((e: { kind: string }) => e.kind),
    ["called", "dispatched", "on_site", "note", "transporting", "arrived"],
  );
  // Le véhicule est libre à nouveau.
  const next = await mission();
  assert.equal((await act(next, "dispatch", { vehicleId, crew: free })).status, 200);
  await assert.rejects(
    db.owner.query("update ambulance.missions set place = 'x' where id = $1", [id]),
    /plus modifiable/,
  );
  await assert.rejects(db.owner.query("delete from ambulance.mission_events"), /ne se modifie/);
  assert.equal((await act(NIL, "cancel", { reason: "Inconnue" })).status, 404);
  assert.equal((await call("nurse", "GET", `/api/ambulance/missions/${NIL}`)).status, 404);
});

test("départ saisi après coup : l'heure réelle est gardée, l'appel n'est jamais après le départ", async () => {
  const id = await mission();
  const vehicleId = await vehicle();
  const at = ago(20);
  const res = await act(id, "dispatch", { vehicleId, crew: free, at });
  assert.equal(res.body.dispatchedAt, at, res.raw);
  assert.ok(res.body.calledAt <= res.body.dispatchedAt);
});

test("concurrence : dix départs simultanés du même véhicule, un seul part", async () => {
  const vehicleId = await vehicle();
  const ids = await Promise.all(Array.from({ length: 10 }, () => mission()));
  const all = await Promise.all(ids.map((id) => act(id, "dispatch", { vehicleId, crew: free })));
  assert.equal(all.filter((r) => r.status === 200).length, 1);
  for (const r of all.filter((x) => x.status !== 200))
    assert.equal(r.body.error.code, "vehicle_busy", r.raw);
  const winner = ids[all.findIndex((r) => r.status === 200)] as string;
  const steps = await Promise.all(
    Array.from({ length: 5 }, () => act(winner, "progress", { status: "on_site" })),
  );
  assert.equal(steps.filter((r) => r.status === 200).length, 1);
  // La base refuse aussi, sans passer par le service.
  await assert.rejects(
    db.owner.query(
      "update ambulance.missions set vehicle_id = $1, status = 'dispatched', dispatched_at = now() where id = $2",
      [vehicleId, ids.find((id) => id !== winner)],
    ),
    /missions_one_per_vehicle_idx/,
  );
  const status = await call("nurse", "POST", `/api/ambulance/vehicles/${vehicleId}/status`, {
    status: "out_of_service",
    reason: "Panne en route",
  });
  assert.equal(status.body.error.code, "vehicle_on_mission", status.raw);
});

test("équipage : conducteur obligatoire, agent en congé, inactif ou déjà parti refusé", async () => {
  const [driver, nurse, away] = [await agent(), await agent({ category: "nurse" }), await agent()];
  await db.owner.query(
    `insert into staff.leaves (member_id, kind, starts_on, ends_on, status, requested_by, decided_by, decided_at)
     values ($1, 'annual', $2, $2, 'approved', 'test', 'test', now())`,
    [away, today()],
  );
  const vehicleId = await vehicle();
  const id = await mission();
  const go = (crew: unknown[], mid = id, v = vehicleId) =>
    act(mid, "dispatch", { vehicleId: v, crew });
  assert.equal((await go([])).status, 400);
  assert.equal((await go([{ memberId: nurse, duty: "nurse" }])).status, 400, "sans conducteur");
  assert.equal((await go([{ duty: "driver" }])).status, 400, "ni agent ni nom");
  assert.equal(
    (
      await go([
        { memberId: driver, duty: "driver" },
        { memberId: driver, duty: "nurse" },
      ])
    ).status,
    400,
    "deux fois le même",
  );
  assert.equal((await go([{ memberId: away, duty: "driver" }])).body.error.code, "crew_absent");
  assert.equal((await go([{ memberId: NIL, duty: "driver" }])).body.error.code, "crew_absent");
  const crew = [
    { memberId: driver, duty: "driver" },
    { memberId: nurse, duty: "nurse" },
  ];
  const sent = await go(crew);
  assert.equal(sent.status, 200, sent.raw);
  assert.equal(sent.body.crew.length, 2);
  const second = await vehicle();
  assert.equal((await go(crew, await mission(), second)).body.error.code, "crew_busy");
  const list = (await call("nurse", "GET", "/api/ambulance/crew")).body.members as {
    id: string;
    onLeave: boolean;
    mission: string | null;
  }[];
  assert.equal(list.find((m) => m.id === away)?.onLeave, true);
  assert.equal(list.find((m) => m.id === driver)?.mission, sent.body.number);
  // Relève : l'infirmier est libéré, le véhicule remplacé redevient disponible.
  assert.equal(
    (await act(id, "reassign", { vehicleId: second, crew: [crew[0]], reason: "non" })).status,
    400,
  );
  const relay = await act(id, "reassign", {
    vehicleId: second,
    crew: [crew[0]],
    reason: "Crevaison en route",
  });
  assert.equal(relay.status, 200, relay.raw);
  assert.deepEqual(
    relay.body.crew.map((c: { memberId: string }) => c.memberId),
    [driver],
  );
  const other = await go(
    [
      { name: "Conducteur B", duty: "driver" },
      { memberId: nurse, duty: "nurse" },
    ],
    await mission(),
  );
  assert.equal(other.status, 200, other.raw);
  const waiting = await mission();
  assert.equal(
    (await act(waiting, "reassign", { vehicleId, crew: free, reason: "Pas partie" })).body.error
      .code,
    "not_dispatched",
  );
});

test("appel : champs obligatoires, correction tracée, annulation, sans transport", async () => {
  const post = (over: Record<string, unknown>) =>
    call("reception", "POST", "/api/ambulance/missions", rescue(over));
  assert.equal((await post({ place: " " })).status, 400);
  assert.equal((await post({ toEmergency: false })).status, 400, "destination absente");
  assert.equal((await post({ kind: "outgoing" })).status, 400, "départ vers ses urgences");
  assert.equal((await post({ people: 0 })).status, 400);
  assert.equal((await post({ patientId: NIL })).status, 404);
  const id = await mission({ sex: "male", estimatedAge: 40 });
  const put = (over: Record<string, unknown>) =>
    call("nurse", "PUT", `/api/ambulance/missions/${id}`, rescue(over));
  assert.equal((await put({ kind: "incoming" })).body.error.code, "kind_fixed");
  const patient = await newPatient(call, "Ayan");
  const fixed = await put({ place: "Quartier 5", patientId: patient.id, sex: "male" });
  assert.equal(fixed.body.patient.id, patient.id, fixed.raw);
  assert.equal(fixed.body.sex, null, "une personne connue n'est plus décrite à part");
  const card = await call("nurse", "GET", `/api/ambulance/missions/${id}`);
  assert.match(card.body.events[1].note, /Quartier 4.*→ Quartier 5/);
  assert.equal((await act(id, "cancel", { reason: "non" })).status, 400);
  assert.equal((await act(id, "cancel", { reason: "Fausse alerte" })).body.status, "cancelled");
  assert.equal((await act(id, "notes", { note: "Trop tard" })).body.error.code, "mission_closed");
  const none = await onTheWay();
  await act(none.id, "progress", { status: "on_site" });
  const refused = await act(none.id, "no-transport", { reason: "Refuse le transport" });
  assert.equal(refused.body.status, "no_transport", refused.raw);
  // Aucun motif médical ni nom dans l'audit.
  const log = await db.owner.query<{ detail: unknown }>(
    "select detail from audit.log where action like 'ambulance.%'",
  );
  const text = JSON.stringify(log.rows);
  for (const secret of ["Chute", "Voisin", "77 00", "Refuse", "Fausse", "Conscient"])
    assert.equal(text.includes(secret), false, secret);
});

test("arrivée aux urgences : la mission préremplit et relie le passage, une étape oubliée n'est pas inventée", async () => {
  const patient = await newPatient(call, "Idil");
  const { id } = await onTheWay({ patientId: patient.id, people: 2 });
  await act(id, "notes", { note: "Tension prise en route" });
  const expected = async () =>
    (
      (await call("nurse", "GET", "/api/emergency/expected")).body.missions as {
        id: string;
        registered: number;
        notes: { note: string }[];
      }[]
    ).find((m) => m.id === id);
  assert.equal((await expected())?.registered, 0);
  assert.equal((await expected())?.notes[0]?.note, "Tension prise en route");
  const first = await arrive({ patientId: patient.id, missionId: id });
  assert.equal(first.status, 201, first.raw);
  const visit = await call("nurse", "GET", `/api/emergency/visits/${first.body.encounterId}`);
  assert.equal(visit.body.arrivalMode, "ambulance");
  assert.equal(visit.body.broughtBy.reason, "Chute d'une échelle");
  assert.equal(visit.body.broughtBy.notes[0].note, "Tension prise en route");
  const m = await call("nurse", "GET", `/api/ambulance/missions/${id}`);
  assert.equal(m.body.status, "arrived");
  assert.equal(m.body.onSiteAt, null, "heure inconnue, laissée vide");
  assert.equal(m.body.arrivals.length, 1);
  // La seconde personne, inscrite par la réception, est reliée ensuite ; puis il n'y a plus personne à inscrire.
  assert.equal((await expected())?.registered, 1);
  const other = await newPatient(call, "Second");
  const admitted = await admitPatient(call, other.id, { department: "URG", act: "URG-T" });
  await t.dispatcher.drain();
  const link = (encounterId: string, missionId = id) =>
    call("nurse", "POST", `/api/emergency/visits/${encounterId}/ambulance`, { missionId });
  assert.equal((await link(first.body.encounterId)).body.error.code, "already_linked");
  const linked = await link(admitted.encounter.id);
  assert.equal(linked.status, 200, linked.raw);
  assert.equal(await expected(), undefined);
  const third = await arrive({ unknown: {}, missionId: id });
  assert.equal(third.body.error.code, "all_registered", third.raw);
  const kept = await db.owner.query("select 1 from identity.patients where kind = 'provisional'");
  assert.equal(kept.rowCount, 0, "rien n'est créé quand l'arrivée est refusée");
  // Ambulances qui n'amènent personne aux urgences.
  assert.equal(
    (await arrive({ unknown: {}, missionId: await mission() })).body.error.code,
    "not_dispatched",
  );
  const elsewhere = await onTheWay({ toEmergency: false, destination: "Maternité" });
  assert.equal(
    (await arrive({ unknown: {}, missionId: elsewhere.id })).body.error.code,
    "not_expected",
  );
  const cancelled = await mission();
  await act(cancelled, "cancel", { reason: "Fausse alerte" });
  assert.equal(
    (await arrive({ unknown: {}, missionId: cancelled })).body.error.code,
    "mission_closed",
  );
  assert.equal((await arrive({ unknown: {}, missionId: NIL })).status, 404);
});

test("transfert décidé aux urgences : une ambulance demandée, retirée avec la décision, gardée si elle est partie", async () => {
  const patient = await newPatient(call, "Transfert");
  const arrived = await arrive({ patientId: patient.id });
  const encounter = arrived.body.encounterId as string;
  const ask = () =>
    call("nurse", "POST", `/api/emergency/visits/${encounter}/transfer-ambulance`, {
      urgent: true,
      note: "Patient sous oxygène",
    });
  assert.equal((await ask()).body.error.code, "no_transfer");
  const decide = async (): Promise<string> => {
    const d = await call("doctor", "POST", `/api/emergency/visits/${encounter}/decisions`, {
      outcome: "transfer",
      destination: "Autre hôpital",
    });
    assert.equal(d.status, 201, d.raw);
    return d.body.id;
  };
  const cancelDecision = (id: string) =>
    call("doctor", "POST", `/api/emergency/decisions/${id}/void`, { reason: "Reste au CHU" });
  const first = await decide();
  const both = await Promise.all([ask(), ask()]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal(both.find((r) => r.status === 409)?.body.error.code, "already_requested");
  const asked = both.find((r) => r.status === 201)?.body as { id: string; destination: string };
  assert.equal(asked.destination, "Autre hôpital");
  const other = await newPatient(call, "Autre");
  const swap = await call("nurse", "PUT", `/api/ambulance/missions/${asked.id}`, {
    ...rescue({ kind: "outgoing", toEmergency: false, destination: "Ailleurs" }),
    patientId: other.id,
  });
  assert.equal(swap.body.error.code, "patient_fixed", swap.raw);
  assert.equal((await cancelDecision(first)).status, 200);
  const visit = await call("nurse", "GET", `/api/emergency/visits/${encounter}`);
  assert.equal(visit.body.transferMission.status, "cancelled");
  // Décidé de nouveau : l'ambulance part, la décision ne s'annule plus.
  const second = await decide();
  const again = await ask();
  assert.equal(again.status, 201, again.raw);
  await act(again.body.id, "dispatch", { vehicleId: await vehicle(), crew: free });
  const late = await cancelDecision(second);
  assert.equal(late.body.error.code, "ambulance_left", late.raw);
});

test("tableau, registre, export et résumé", async () => {
  const board = (await call("reception", "GET", "/api/ambulance/board")).body;
  assert.ok(board.vehicles.some((v: { mission: unknown }) => v.mission !== null));
  assert.ok(board.missions.every((m: { closedAt: unknown }) => m.closedAt === null));
  assert.equal(board.missions[0].status, "called", "ce qui attend un départ d'abord");
  const period = `from=${today()}&to=${today()}`;
  const list = await call("nurse", "GET", `/api/ambulance/missions?${period}`);
  assert.ok(list.body.missions.length >= 5);
  assert.equal(list.body.more, false);
  const csv = await call("nurse", "GET", `/api/ambulance/missions?${period}&format=csv`);
  assert.match(csv.raw, /^numero,type,urgent,appel/);
  assert.equal(/Chute|Idil|Voisin|77 00/.test(csv.raw), false, "ni nom ni motif");
  assert.equal(
    (await call("nurse", "GET", `/api/ambulance/missions?from=2026-02-02&to=2026-02-01`)).status,
    400,
  );
  const s = (await call("direction", "GET", `/api/ambulance/summary?${period}`)).body;
  assert.ok(s.missions.total >= s.missions.arrived + s.missions.cancelled);
  assert.ok(s.medianMinutes.toLeave !== null && s.distanceKm === 12, JSON.stringify(s));
  const empty = await call(
    "direction",
    "GET",
    "/api/ambulance/summary?from=2020-01-01&to=2020-01-02",
  );
  assert.equal(empty.body.medianMinutes.toSite, null);
  assert.equal(empty.body.missions.total, 0);
});
