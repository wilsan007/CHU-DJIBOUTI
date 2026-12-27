import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { localDate, localToUtc } from "../src/common/time.ts";
import { board as readBoard } from "../src/modules/emergency/service.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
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

const DR = "dr-urgences";
const RDV = "dr-suivi";
const NIGHT = "HOSP-1J";
const URG = { departmentCode: "URG", payerCode: "DIRECT", actCode: "URG-T" };
const arrival = { payerCode: "DIRECT", actCode: "URG-T" };

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  await importClinicalCatalogs(call);
  const bloc = await call("admin", "POST", "/api/catalog/departments", {
    code: "BLOC",
    nameFr: "Bloc opératoire",
    nameAr: "غرفة العمليات",
  });
  assert.equal(bloc.status, 201, bloc.raw);
  const acts = await call(
    "admin",
    "POST",
    "/api/catalog/acts/import",
    `code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj
URG-T,Accueil des urgences,استقبال الطوارئ,3000,URG,consultation,Responsable test,2026-11-01
CHIR-T,Opération de test,عملية اختبار,50000,BLOC,autre,Responsable test,2026-11-01
`,
  );
  assert.equal(acts.body.rejected.length, 0, acts.raw);
  await openCash(call);
  await call("admin", "PUT", `/api/schedule/practitioners/${RDV}`, {
    displayName: "Dr Suivi",
    departmentCode: "CONS",
  });
  const rules = await call("admin", "PUT", `/api/schedule/practitioners/${RDV}/availability`, {
    rules: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      start: "08:00",
      end: "12:00",
      slotMinutes: 30,
    })),
  });
  assert.equal(rules.status, 200, rules.raw);
  for (const code of ["U-1", "U-2"])
    await call("admin", "POST", "/api/beds", { code, ward: "Médecine", label: `Lit ${code}` });
});
after(async () => {
  await t.close();
  await db.drop();
});

/** Patient admis aux urgences ; renvoie son passage. */
async function arrive(name = "Urgence") {
  const patient = await newPatient(call, name);
  const res = await call("nurse", "POST", "/api/emergency/arrivals", {
    ...arrival,
    patientId: patient.id,
  });
  assert.equal(res.status, 201, res.raw);
  return { patient, id: res.body.encounterId as string, ticket: res.body.ticket as string };
}
const url = (id: string, end = "") => `/api/emergency/visits/${id}${end}`;
const board = async () => (await call("nurse", "GET", "/api/emergency/board")).body;
const onBoard = async (id: string) =>
  (await board()).patients.find((p: { encounterId: string }) => p.encounterId === id);
const triage = (id: string, levelCode: string, complaint = "douleur") =>
  call("nurse", "POST", url(id, "/triages"), { levelCode, complaint });
const decide = (id: string, body: object, role: "doctor" | "nurse" = "doctor") =>
  call(role, "POST", url(id, "/decisions"), body, role === "doctor" ? DR : undefined);
const code = (r: { body: { error?: { code: string } } }) => r.body.error?.code;
const tomorrow = (time: string, days = 1) =>
  localToUtc(localDate(new Date(Date.now() + days * 86_400_000)), time).toISOString();

test("arrivée par la réception : le patient apparaît au tableau, une seule fois", async () => {
  const p = await newPatient(call, "Guichet");
  const adm = await call("reception", "POST", "/api/admissions", { ...URG, patientId: p.id });
  assert.equal(adm.status, 201, adm.raw);
  await t.dispatcher.drain();
  await db.owner.query(
    "update events.consumer_cursor set last_id = 0 where consumer = 'emergency.visit-on-admission'",
  );
  await t.dispatcher.drain();
  const rows = (await board()).patients.filter(
    (x: { patient: { id: string } }) => x.patient.id === p.id,
  );
  assert.equal(rows.length, 1);
  assert.match(rows[0].ticket, /^URG-\d{3}$/);
  assert.equal(rows[0].triage, null);
  // Une admission dans un autre service n'y apparaît pas.
  const other = await newPatient(call, "Ailleurs");
  await call("reception", "POST", "/api/admissions", {
    patientId: other.id,
    departmentCode: "CONS",
    payerCode: "DIRECT",
    actCode: "CONS-GEN",
  });
  await t.dispatcher.drain();
  assert.ok(
    !(await board()).patients.some((x: { patient: { id: string } }) => x.patient.id === other.id),
  );
});

test("arrivée de nuit par l'infirmier : facture émise, numéro immédiat, pas de doublon", async () => {
  const { patient, id, ticket } = await arrive("Nuit");
  assert.match(ticket, /^URG-\d{3}$/);
  await t.dispatcher.drain();
  const queue = (await call("nurse", "GET", "/api/queue?department=URG")).body.queue;
  assert.equal(queue.filter((q: { encounterId: string }) => q.encounterId === id).length, 1);
  const inv = await call("cashier", "GET", `/api/billing/invoices?patientId=${patient.id}`);
  assert.equal(inv.body.invoices.length, 1);
  const twice = await call("nurse", "POST", "/api/emergency/arrivals", {
    ...arrival,
    patientId: patient.id,
  });
  assert.equal(twice.status, 409);
  assert.equal(code(twice), "encounter_already_open");
  const both = await call("nurse", "POST", "/api/emergency/arrivals", {
    ...arrival,
    patientId: patient.id,
    unknown: {},
  });
  assert.equal(both.status, 400);
  assert.equal(
    (
      await call("nurse", "POST", "/api/emergency/arrivals", {
        ...arrival,
        unknown: {},
        actCode: "CONS-GEN",
      })
    ).status,
    400,
  );
});

test("personne non identifiée : prise en charge, puis rattachée ; le tableau montre son vrai nom", async () => {
  const before = (await db.owner.query("select count(*)::int n from identity.patients")).rows[0].n;
  const bad = await call("nurse", "POST", "/api/emergency/arrivals", {
    payerCode: "DIRECT",
    actCode: "INCONNU",
    unknown: { sex: "male", estimatedAge: 40 },
  });
  assert.equal(bad.status, 404);
  assert.equal(
    (await db.owner.query("select count(*)::int n from identity.patients")).rows[0].n,
    before,
    "refus : aucun dossier provisoire orphelin",
  );
  const res = await call("nurse", "POST", "/api/emergency/arrivals", {
    ...arrival,
    unknown: { sex: "male", estimatedAge: 40, note: "chemise bleue" },
    arrivalMode: "ambulance",
  });
  assert.equal(res.status, 201, res.raw);
  assert.equal((await onBoard(res.body.encounterId)).patient.kind, "provisional");
  const real = await newPatient(call, "Retrouve");
  const link = await call("reception", "POST", `/api/patients/${res.body.patientId}/link`, {
    patientId: real.id,
  });
  assert.equal(link.status, 200, link.raw);
  const row = await onBoard(res.body.encounterId);
  assert.equal(row.patient.identifier, real.identifier);
  assert.equal((await triage(res.body.encounterId, "N2")).status, 201);
  const detail = await call("nurse", "GET", url(res.body.encounterId));
  assert.equal(detail.body.patient.id, real.id);
  assert.equal(detail.body.arrivalMode, "ambulance");
  assert.equal((await decide(res.body.encounterId, { outcome: "home" })).status, 201);
});

test("tri : non triés d'abord, puis niveau, puis arrivée ; un nouveau tri remplace l'ancien", async () => {
  const a = await arrive("TriA");
  const b = await arrive("TriB");
  const c = await arrive("TriC");
  const d = await arrive("TriD");
  for (const [x, level] of [
    [a, "N4"],
    [b, "N2"],
    [c, "N4"],
  ] as const)
    assert.equal((await triage(x.id, level)).status, 201);
  const mine = async () =>
    (await board()).patients
      .map((p: { encounterId: string }) => p.encounterId)
      .filter((id: string) => [a.id, b.id, c.id, d.id].includes(id));
  assert.deepEqual(await mine(), [d.id, b.id, a.id, c.id]);
  assert.equal((await triage(c.id, "N1", "aggravation")).status, 201);
  assert.deepEqual(await mine(), [d.id, c.id, b.id, a.id]);
  const detail = await call("doctor", "GET", url(c.id));
  assert.equal(detail.body.triages.length, 2, "l'ancien tri reste lisible");
  assert.equal(detail.body.triages[0].complaint, "aggravation");

  assert.equal(
    code(await call("nurse", "POST", url(d.id, "/triages"), { complaint: "x" })),
    "level_required",
  );
  assert.equal(code(await triage(d.id, "N99")), "unknown_level");
  assert.equal((await triage("00000000-0000-4000-8000-000000000000", "N1")).status, 404);
  for (const x of [a, b, c, d]) await decide(x.id, { outcome: "left" }, "nurse");
});

test("délai dépassé : signalé seulement quand le niveau est validé, et plus après l'examen", async () => {
  const a = await arrive("Delai");
  await triage(a.id, "N3");
  const later = new Date(Date.now() + 45 * 60_000);
  const overdue = async () =>
    (await readBoard(db.app, later)).patients.find((p) => p.encounterId === a.id)?.overdue;
  const level = { labelFr: "Niveau 3", labelAr: "المستوى 3", rank: 3, targetMinutes: 30 };
  const put = (body: object) => call("admin", "PUT", "/api/emergency/levels/N3", body);
  assert.equal((await put(level)).status, 200);
  assert.equal(await overdue(), false, "délai non validé : aucune alerte");
  assert.equal((await put({ ...level, validatedBy: "Direction médicale" })).status, 400);
  assert.equal(
    (await put({ ...level, validatedBy: "Direction médicale", validatedOn: "2026-11-01" })).status,
    200,
  );
  assert.equal(await overdue(), true);
  const c = await call(
    "doctor",
    "POST",
    "/api/consultations",
    { patientId: a.patient.id, encounterId: a.id },
    DR,
  );
  assert.equal(c.status, 201, c.raw);
  assert.equal(await overdue(), false);
  assert.equal((await onBoard(a.id)).consultation.status, "draft");
  // Consultation encore ouverte : le patient reste dans la file du médecin, qui pourra la clôturer.
  const out = await decide(a.id, { outcome: "home" });
  assert.equal(out.body.consultationOpen, true);
  const queue = (await call("doctor", "GET", "/api/queue?department=URG", undefined, DR)).body
    .queue;
  assert.ok(queue.some((q: { encounterId: string }) => q.encounterId === a.id));
});

test("box : un seul patient par box, libéré à la sortie ; un box occupé ne se ferme pas", async () => {
  const a = await arrive("BoxA");
  const b = await arrive("BoxB");
  const put = (id: string, boxCode: string | null) =>
    call("nurse", "PUT", url(id, "/box"), { boxCode });
  assert.equal((await put(a.id, "BOX-1")).status, 200);
  assert.equal(code(await put(b.id, "BOX-1")), "box_occupied");
  assert.equal(code(await put(b.id, "BOX-9")), "unknown_box");
  const seen = (await call("direction", "GET", "/api/dashboard")).body.emergency;
  assert.equal(seen.boxes.find((x: { code: string }) => x.code === "BOX-1").occupied, true);
  assert.equal(seen.boxes.find((x: { code: string }) => x.code === "BOX-2").occupied, false);
  assert.equal(seen.patientsPresent, (await board()).patients.length);
  const box = { labelFr: "Box 1", labelAr: "غرفة 1" };
  const close = await call("admin", "PUT", "/api/emergency/boxes/BOX-1", { ...box, active: false });
  assert.equal(code(close), "box_occupied");
  const [x, y] = await Promise.all([put(a.id, "BOX-2"), put(b.id, "BOX-2")]);
  assert.deepEqual([x.status, y.status].sort(), [200, 409], "deux déplacements simultanés");
  await put(a.id, null);
  await put(b.id, "BOX-3");
  await decide(b.id, { outcome: "home" });
  assert.equal((await put(a.id, "BOX-3")).status, 200, "box libéré par la sortie");
  assert.equal(code(await put(b.id, "BOX-1")), "visit_closed");
  await decide(a.id, { outcome: "home" });
  const added = await call("admin", "PUT", "/api/emergency/boxes/box-9", box);
  assert.equal(added.status, 200, added.raw);
  assert.ok((await board()).boxes.some((z: { code: string }) => z.code === "BOX-9"));
  await call("admin", "PUT", "/api/emergency/boxes/BOX-9", { ...box, active: false });
  assert.ok(!(await board()).boxes.some((z: { code: string }) => z.code === "BOX-9"));
});

test("surveillance : constantes contrôlées, relevé annulé mais lisible, rien de médical dans l'audit", async () => {
  const a = await arrive("Surveille");
  const observe = (body: object) => call("nurse", "POST", url(a.id, "/observations"), body);
  const pulse = (value: number) => ({ vitals: [{ kind: "pulse", value }] });
  assert.equal((await observe({})).status, 400);
  assert.equal(code(await observe(pulse(900))), "vital_impossible");
  assert.equal(code(await observe(pulse(200))), "value_needs_confirmation");
  const odd = await observe({ ...pulse(200), confirm: true, note: "secret-clinique" });
  assert.equal(odd.status, 201, odd.raw);
  assert.equal((await onBoard(a.id)).lastObservation.unusual, true);
  assert.equal(
    (await observe({ ...pulse(80), observedAt: tomorrow("10:00") })).status,
    400,
    "heure future",
  );
  assert.equal((await observe(pulse(80))).status, 201);
  assert.equal((await onBoard(a.id)).lastObservation.unusual, false);
  const cancel = (id: string, reason = "mauvais patient") =>
    call("nurse", "POST", `/api/emergency/observations/${id}/void`, { reason });
  assert.equal((await cancel(odd.body.id, "x")).status, 400);
  assert.equal((await cancel(odd.body.id)).status, 200);
  assert.equal(code(await cancel(odd.body.id)), "already_voided");
  const detail = await call("nurse", "GET", url(a.id));
  assert.equal(detail.body.observations.length, 2);
  assert.ok(detail.body.observations.some((o: { voidReason: string }) => o.voidReason));
  const leak = await db.owner.query(
    "select 1 from audit.log where detail::text like '%secret-clinique%'",
  );
  assert.equal(leak.rowCount, 0);
  await decide(a.id, { outcome: "home" });
  assert.equal(code(await observe(pulse(80))), "visit_closed");
});

test("sortie avec rendez-vous : le créneau est pris dans la même action, ou rien n'est enregistré", async () => {
  const a = await arrive("Rdv");
  const b = await arrive("RdvBis");
  const slot = { outcome: "appointment", practitionerId: RDV, startsAt: tomorrow("09:00") };
  const res = await decide(a.id, slot);
  assert.equal(res.status, 201, res.raw);
  assert.equal(await onBoard(a.id), undefined);
  assert.equal(code(await decide(b.id, slot)), "slot_taken");
  assert.equal((await onBoard(b.id)).decision, null);
  const list = await call("reception", "GET", `/api/appointments?patientId=${a.patient.id}`);
  assert.equal(list.body.appointments.length, 1);
  assert.equal(list.body.appointments[0].status, "booked");
  // Décision annulée : le rendez-vous aussi, et le patient revient au tableau.
  const back = await call("doctor", "POST", `/api/emergency/decisions/${res.body.id}/void`, {
    reason: "mauvais patient choisi",
  });
  assert.equal(back.status, 200, back.raw);
  assert.ok(await onBoard(a.id));
  const after = await call("reception", "GET", `/api/appointments?patientId=${a.patient.id}`);
  assert.equal(after.body.appointments[0].status, "cancelled");
  assert.equal((await decide(b.id, slot)).status, 201, "créneau rendu");
  await decide(a.id, { outcome: "home" });
});

test("hospitalisation : après la consultation clôturée, place gardée jusqu'au lit", async () => {
  const a = await arrive("Hospi");
  const c = await call(
    "doctor",
    "POST",
    "/api/consultations",
    { patientId: a.patient.id, encounterId: a.id },
    DR,
  );
  await call(
    "doctor",
    "POST",
    `/api/consultations/${c.body.id}/diagnoses`,
    { code: "J06", primary: true },
    DR,
  );
  const closed = await call("doctor", "POST", `/api/consultations/${c.body.id}/close`, {}, DR);
  assert.equal(closed.status, 200, closed.raw);
  await t.dispatcher.drain();
  assert.ok(await onBoard(a.id), "consultation clôturée : toujours présent, sans décision");
  await call("nurse", "PUT", url(a.id, "/box"), { boxCode: "BOX-1" });

  assert.equal(code(await decide(a.id, { outcome: "hospitalized" }, "nurse")), "forbidden");
  const res = await decide(a.id, { outcome: "hospitalized", note: "surveillance" });
  assert.equal(res.status, 201, res.raw);
  assert.equal(code(await decide(a.id, { outcome: "home" })), "already_decided");
  const waiting = await onBoard(a.id);
  assert.equal(waiting.decision.stay.status, "awaiting_payment");
  assert.equal(waiting.boxCode, "BOX-1", "le patient est encore physiquement là");
  const admit = () =>
    call("nurse", "POST", `/api/stays/${res.body.stayId}/admit`, { bedCode: "U-1" });
  assert.equal(code(await admit()), "payment_required");
  await t.dispatcher.drain(); // la facture du forfait arrive à la caisse
  const inv = await call(
    "cashier",
    "GET",
    `/api/billing/invoices?status=pending&patientId=${a.patient.id}`,
  );
  for (const i of inv.body.invoices)
    await call("cashier", "POST", `/api/billing/invoices/${i.id}/pay`, {
      method: "cash",
      receivedAmount: 100000,
    });
  await t.dispatcher.drain();
  assert.equal((await admit()).status, 200);
  await t.dispatcher.drain();
  assert.equal(await onBoard(a.id), undefined, "au lit : il quitte les urgences et libère son box");
  assert.ok(!(await board()).patients.some((p: { boxCode: string }) => p.boxCode === "BOX-1"));
  const late = await call("doctor", "POST", `/api/emergency/decisions/${res.body.id}/void`, {
    reason: "trop tard pour annuler",
  });
  assert.equal(code(late), "stay_started");
});

test("bloc : un acte opératoire est exigé ; l'urgence vitale n'attend pas la caisse", async () => {
  const a = await arrive("Bloc");
  assert.equal(code(await decide(a.id, { outcome: "theatre" })), "theatre_act_required");
  assert.equal(
    code(await decide(a.id, { outcome: "theatre", acts: [NIGHT] })),
    "theatre_act_required",
  );
  const res = await decide(a.id, {
    outcome: "theatre",
    acts: ["CHIR-T"],
    vitalEmergency: "hémorragie, pronostic engagé",
  });
  assert.equal(res.status, 201, res.raw);
  const tickets = await db.owner.query(
    `select t.department_code from orders.department_tickets t join hosp.stays s on s.initial_order_id = t.order_id
      where s.id = $1 order by 1`,
    [res.body.stayId],
  );
  assert.deepEqual(
    tickets.rows.map((r) => r.department_code),
    ["BLOC", "HOSP"],
  );
  // Erreur de décision : le séjour est annulé avec elle, le patient peut être orienté autrement.
  const back = await call("doctor", "POST", `/api/emergency/decisions/${res.body.id}/void`, {
    reason: "opération annulée par le chirurgien",
  });
  assert.equal(back.status, 200, back.raw);
  const again = await decide(a.id, { outcome: "hospitalized" });
  assert.equal(again.status, 201, again.raw);
});

test("séjour demandé depuis un autre écran : l'entrée au lit sort quand même le patient des urgences", async () => {
  const a = await arrive("Autre");
  const stay = await call(
    "doctor",
    "POST",
    "/api/stays",
    {
      patientId: a.patient.id,
      encounterId: a.id,
      items: [{ actCode: NIGHT, quantity: 1 }],
      emergency: { justification: "détresse respiratoire" },
    },
    DR,
  );
  assert.equal(stay.status, 201, stay.raw);
  const bed = await call("nurse", "POST", `/api/stays/${stay.body.id}/admit`, { bedCode: "U-2" });
  assert.equal(bed.status, 200, bed.raw);
  await t.dispatcher.drain();
  assert.equal(await onBoard(a.id), undefined);
  const detail = await call("doctor", "GET", url(a.id));
  assert.equal(detail.body.decisions[0].outcome, "hospitalized");
});

test("transfert, départ, décès : champs obligatoires, droits, registre du jour", async () => {
  const [a, b, c] = [await arrive("Transfert"), await arrive("Parti"), await arrive("Deces")];
  assert.equal((await decide(a.id, { outcome: "transfer" })).status, 400);
  assert.equal(
    (await decide(a.id, { outcome: "transfer", destination: "Autre hôpital" })).status,
    201,
  );
  assert.equal((await decide(b.id, { outcome: "left" }, "nurse")).status, 201);
  assert.equal((await decide(c.id, { outcome: "death" })).status, 400);
  assert.equal(
    (await decide(c.id, { outcome: "death", happenedAt: tomorrow("10:00") })).status,
    400,
  );
  const death = { outcome: "death", happenedAt: new Date().toISOString() };
  assert.equal(code(await decide(c.id, death, "nurse")), "forbidden");
  assert.equal((await decide(c.id, death)).status, 201);
  const reg = await call("doctor", "GET", `/api/emergency/register?date=${localDate(new Date())}`);
  const outcome = (id: string) =>
    reg.body.visits.find((v: { encounterId: string }) => v.encounterId === id).outcome;
  assert.deepEqual(
    [a, b, c].map((x) => outcome(x.id)),
    ["transfer", "left", "death"],
  );
  assert.equal(
    (await call("doctor", "GET", "/api/emergency/register?date=2026-02-31")).status,
    400,
  );
});

test("deux médecins décident en même temps : une seule décision", async () => {
  const a = await arrive("Course");
  const both = await Promise.all([
    decide(a.id, { outcome: "home" }),
    decide(a.id, { outcome: "hospitalized" }),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
});

test("minuit et retour : patient de la veille toujours là ; un retour ferme le passage oublié sans inventer de sortie", async () => {
  const a = await arrive("Minuit");
  await db.owner.query(
    "update emergency.visits set arrived_at = now() - interval '20 hours' where encounter_id = $1",
    [a.id],
  );
  assert.ok(await onBoard(a.id));
  // Présent depuis moins de 24 heures : la réception ne crée pas un second passage, même après « parti » dans la file.
  await db.owner.query(
    "update appointments.queue_entries set status = 'left' where encounter_id = $1",
    [a.id],
  );
  const again = () =>
    call("nurse", "POST", "/api/emergency/arrivals", { ...arrival, patientId: a.patient.id });
  assert.equal(code(await again()), "encounter_already_open");
  await db.owner.query(
    "update emergency.visits set arrived_at = now() - interval '26 hours' where encounter_id = $1",
    [a.id],
  );
  const back = await again();
  assert.equal(back.status, 201, back.raw);
  assert.equal(await onBoard(a.id), undefined);
  const old = await call("doctor", "GET", url(a.id));
  assert.ok(old.body.closedAt);
  assert.deepEqual(old.body.decisions, []);
  const now = await call("doctor", "GET", url(back.body.encounterId));
  assert.equal(now.body.previous.length, 1);
});

test("mise en service : les admissions anciennes ne remplissent pas le tableau", async () => {
  const p = await newPatient(call, "Ancien");
  const adm = await call("reception", "POST", "/api/admissions", { ...URG, patientId: p.id });
  // Le journal est en ajout seul : le garde-fou est levé un instant pour vieillir l'événement.
  await db.owner.query("alter table events.outbox disable trigger user");
  await db.owner.query(
    "update events.outbox set occurred_at = now() - interval '3 days' where payload->>'encounterId' = $1",
    [adm.body.encounter.id],
  );
  await db.owner.query("alter table events.outbox enable trigger user");
  await t.dispatcher.drain();
  assert.equal(await onBoard(adm.body.encounter.id), undefined);
});

test("aucune échelle active : le tri reste possible par ordre d'arrivée", async () => {
  await db.owner.query("update emergency.triage_levels set active = false");
  const a = await arrive("SansEchelle");
  const res = await call("nurse", "POST", url(a.id, "/triages"), { complaint: "fièvre" });
  assert.equal(res.status, 201, res.raw);
  await db.owner.query("update emergency.triage_levels set active = true");
});

test("échelle : deux niveaux actifs n'ont pas le même rang", async () => {
  const res = await call("admin", "PUT", "/api/emergency/levels/N9", {
    labelFr: "Doublon",
    labelAr: "مكرر",
    rank: 1,
  });
  assert.equal(code(res), "rank_taken");
});

test("droits : réception, caisse et direction n'ouvrent pas les urgences ; seul l'administrateur règle", async () => {
  const id = "00000000-0000-4000-8000-000000000000";
  for (const role of ["reception", "cashier", "lab", "direction", "admin"] as const) {
    assert.equal((await call(role, "GET", "/api/emergency/board")).status, 403, role);
    assert.equal((await call(role, "GET", url(id))).status, 403, role);
    assert.equal((await call(role, "POST", url(id, "/triages"), {})).status, 403, role);
    assert.equal((await call(role, "POST", "/api/emergency/arrivals", {})).status, 403, role);
  }
  assert.equal(
    (await call("nurse", "POST", `/api/emergency/decisions/${id}/void`, {})).status,
    403,
  );
  assert.equal((await call("doctor", "PUT", "/api/emergency/levels/N1", {})).status, 403);
  assert.equal((await call("nurse", "PUT", "/api/emergency/boxes/BOX-1", {})).status, 403);
  assert.equal((await call("admin", "GET", "/api/emergency/settings")).status, 200);
  assert.equal((await call("reception", "GET", "/api/emergency/settings")).status, 403);
});
