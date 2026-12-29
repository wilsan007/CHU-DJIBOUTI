import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ROLES } from "../src/auth/permissions.ts";
import { sendDueReminders } from "../src/modules/appointments/reminders.ts";
import {
  authenticatePatient,
  requestOtp,
  verifyOtp,
  type PortalConfig,
} from "../src/modules/portal/service.ts";
import { newPatient, startConsultation } from "./support/scenario.ts";
import { at, CASHIER, createWard, day, type Ward } from "./support/ward.ts";

// La règle « consultation payée d'abord » a son propre test (consultation-payment.test.ts).
process.env.CONSULTATION_PAYMENT_REQUIRED = "false";

let w: Ward;
const DR = "dr-deces";
const PRACT = "dr-agenda-deces";
const NIL = "00000000-0000-4000-8000-000000000000";
const sent: { to: string; text: string }[] = [];
const cfg: PortalConfig = {
  provider: { send: async (m) => void sent.push(m) },
  secret: new TextEncoder().encode("secret-de-test-secret-de-test-0123456789"),
  resultDelayHours: 24,
};

before(async () => {
  w = await createWard();
  const acts = await w.call(
    "admin",
    "POST",
    "/api/catalog/acts/import",
    `code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj
URG-T,Accueil des urgences (essai),استقبال الطوارئ,3000,URG,consultation,Responsable test,2026-11-01
SOIN-T,Soin d'essai,رعاية تجريبية,2000,HOSP,hospitalisation,Responsable test,2026-11-01
`,
  );
  assert.equal(acts.body.rejected.length, 0, acts.raw);
  await w.call("admin", "PUT", `/api/schedule/practitioners/${PRACT}`, {
    displayName: "Dr Agenda",
    departmentCode: "CONS",
  });
  await w.call("admin", "PUT", `/api/schedule/practitioners/${PRACT}/availability`, {
    rules: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      start: "08:00",
      end: "12:00",
      slotMinutes: 30,
    })),
  });
});
after(() => w.close());

type Res = Awaited<ReturnType<Ward["call"]>>;
const code = (r: Res) => r.body.error?.code;
const ok = (r: Res, status = 200): Res["body"] => {
  assert.equal(r.status, status, r.raw);
  return r.body;
};
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const declare = (body: Record<string, unknown>, sub = DR) =>
  w.call("doctor", "POST", "/api/deaths", { diedAt: ago(5), place: "ward", ...body }, sub);
const act = (id: string, action: string, body: unknown = {}) =>
  w.call("mortuary", "POST", `/api/deaths/${id}/${action}`, body);
const detail = async (id: string, role: "doctor" | "mortuary" | "admin" = "doctor") =>
  ok(await w.call(role, "GET", `/api/deaths/${id}`));
const voidIt = (id: string, over: Record<string, unknown> = {}) =>
  w.call("admin", "POST", `/api/deaths/${id}/void`, { reason: "dossier confondu", ...over });
/** Décès d'un nouveau patient, sans séjour. Le caractère médico-légal est donné sauf demande contraire. */
async function dead(over: Record<string, unknown> = {}, name = "Defunt") {
  const patient = await newPatient(w.call, name);
  const d = ok(await declare({ patientId: patient.id, medicoLegal: false, ...over }), 201);
  return { patient, id: d.id as string, number: d.number as string };
}
let places = 0;
async function newPlace(): Promise<string> {
  places += 1;
  const res = await w.call("mortuary", "PUT", `/api/mortuary/places/P-${places}`, {
    labelFr: `Place ${places}`,
    labelAr: `مكان ${places}`,
  });
  assert.equal(res.status, 204, res.raw);
  return `P-${places}`;
}
let beds = 0;
async function freshStay() {
  beds += 1;
  const bed = `DC-${beds}`;
  ok(await w.call("admin", "POST", "/api/beds", { code: bed, ward: "Essai", label: bed }), 201);
  return { ...(await w.stay(bed)), bed };
}
const arrive = async (patientId: string) =>
  ok(
    await w.call("nurse", "POST", "/api/emergency/arrivals", {
      patientId,
      payerCode: "DIRECT",
      actCode: "URG-T",
    }),
    201,
  ).encounterId as string;
const HANDOVER = { releasedTo: "Proche d'essai", link: "frère", document: "Pièce d'essai n° 1" };

test("droits : déclarer (médecin), garder et remettre (morgue), annuler (administration), compter (direction)", async () => {
  const period = `from=${day(0)}&to=${day(0)}`;
  const allowed: [string, string, unknown, string[]][] = [
    ["GET", `/api/deaths?${period}`, undefined, ["doctor", "mortuary", "admin"]],
    ["GET", `/api/deaths/${NIL}`, undefined, ["doctor", "mortuary", "admin"]],
    ["GET", `/api/deaths/summary?${period}`, undefined, ["mortuary", "direction"]],
    ["GET", `/api/deaths/${NIL}/certificate`, undefined, ["doctor", "mortuary"]],
    ["POST", "/api/deaths", {}, ["doctor"]],
    ["PUT", `/api/deaths/${NIL}`, {}, ["doctor"]],
    ["POST", `/api/deaths/${NIL}/void`, {}, ["admin"]],
    ["POST", `/api/deaths/${NIL}/authorization`, {}, ["mortuary"]],
    ["POST", `/api/deaths/${NIL}/custody`, {}, ["mortuary"]],
    ["POST", `/api/deaths/${NIL}/move`, {}, ["mortuary"]],
    ["POST", `/api/deaths/${NIL}/release`, {}, ["mortuary"]],
    ["GET", "/api/mortuary/settings", undefined, ["doctor", "mortuary", "admin"]],
    ["PUT", "/api/mortuary/places/X", {}, ["mortuary", "admin"]],
    ["PUT", "/api/mortuary/checks/X", {}, ["admin"]],
    ["PUT", "/api/mortuary/certificate", {}, ["admin"]],
  ];
  for (const [method, url, body, roles] of allowed)
    for (const role of ROLES) {
      const res = await w.call(role, method as "GET", url, body);
      assert.equal(
        res.status !== 403,
        roles.includes(role),
        `${role} ${method} ${url} : ${res.raw}`,
      );
    }
});

test("livré vide : ni place, ni pièce exigée, ni modèle de certificat inventé", async () => {
  const rows = await w.db.owner.query(
    `select (select count(*) from mortuary.release_checks)::int as checks, certificate_fr, certificate_ar, validated_by
       from mortuary.settings`,
  );
  assert.deepEqual(rows.rows, [
    { checks: 0, certificate_fr: null, certificate_ar: null, validated_by: null },
  ]);
  const s = ok(await w.call("mortuary", "GET", "/api/mortuary/settings"));
  assert.deepEqual([s.places, s.checks], [[], []]);
});

test("décès en hospitalisation : séjour terminé, lit libre, traitements arrêtés, facture due gardée", async () => {
  const stay = await freshStay();
  await w.db.owner.query(
    "update hosp.stays set admitted_at = now() - interval '2 days' where id = $1",
    [stay.id],
  );
  ok(
    await w.call("nurse", "POST", `/api/stays/${stay.id}/charges`, {
      actCode: "SOIN-T",
      quantity: 1,
    }),
    201,
  );
  const drug = await w.call(
    "doctor",
    "POST",
    `/api/stays/${stay.id}/treatments`,
    { kind: "medication", drugCode: "PAR-500", dose: 1, route: "oral", asNeeded: true },
    DR,
  );
  ok(drug, 201);
  // Une demande impayée ne retient pas le séjour d'un patient décédé.
  await w.order(stay.id, "LAB-GLY");
  const d = ok(await declare({ patientId: stay.patientId, causeCodes: ["B50"] }), 201);
  await w.t.dispatcher.drain();
  const closed = ok(await w.call("doctor", "GET", `/api/stays/${stay.id}`));
  assert.equal(closed.status, "discharged");
  assert.equal(closed.endedByDeath, true);
  assert.equal(closed.nights, 2);
  assert.equal(closed.finalInvoice.status, "pending");
  assert.ok(closed.finalInvoice.amountDue > 2000, "nuit et soin");
  const bed = ok(await w.call("nurse", "GET", "/api/beds")).beds.find(
    (b: { code: string }) => b.code === stay.bed,
  );
  assert.equal(bed.occupied, false);
  const orders = ok(await w.call("doctor", "GET", `/api/stays/${stay.id}/treatments`));
  assert.ok(JSON.stringify(orders).includes("sortie du patient"), JSON.stringify(orders));
  // La somme due reste chez la caisse, avec les autres dettes.
  const debts = ok(await w.call("cashier", "GET", "/api/billing/debts", undefined, CASHIER));
  assert.ok(
    debts.debts.some((x: { number: string }) => x.number === closed.finalInvoice.number),
    JSON.stringify(debts),
  );
  assert.equal((await detail(d.id)).stay.number, stay.number);
});

test("rien n'est prévu ni envoyé après un décès : rendez-vous, attente, rappels, ordonnance, portail, opération", async () => {
  const c = await startConsultation(w.call, DR, "Suivi");
  const p = c.patient;
  const slot = at(3, "09:00");
  const rdv = ok(
    await w.call("reception", "POST", "/api/appointments", {
      patientId: p.id,
      practitionerId: PRACT,
      startsAt: slot,
    }),
    201,
  );
  ok(
    await w.call("reception", "POST", "/api/waitlist", {
      patientId: p.id,
      departmentCode: "CONS",
      earliest: day(1),
      latest: day(9),
    }),
    201,
  );
  const rx = ok(
    await w.call(
      "doctor",
      "POST",
      "/api/prescriptions",
      {
        patientId: p.id,
        consultationId: c.consultation.id,
        lines: [{ drugCode: "PAR-500", dose: 1, perDay: 3, days: 3, route: "oral" }],
        overrides: [],
      },
      DR,
    ),
    201,
  );
  await w.t.dispatcher.drain();
  await requestOtp(w.db.app, cfg, { identifier: p.identifier, ip: "10.1.0.1" });
  const otp = /(\d{6})/.exec(sent.at(-1)?.text ?? "")?.[1] as string;
  const { token } = await verifyOtp(w.db.app, cfg, {
    identifier: p.identifier,
    code: otp,
    ip: "10.1.0.1",
  });
  await authenticatePatient(w.db.app, cfg, token);
  sent.length = 0;

  ok(await declare({ patientId: p.id }), 201);
  // Avant même que les suites automatiques passent, rien ne part.
  const later = new Date(Date.parse(slot) - 3_600_000);
  await sendDueReminders(w.db.app, cfg.provider, later);
  await assert.rejects(authenticatePatient(w.db.app, cfg, token), /Session invalide/);
  await requestOtp(w.db.app, cfg, { identifier: p.identifier, ip: "10.1.0.2" });
  await w.t.dispatcher.drain();
  await sendDueReminders(w.db.app, cfg.provider, later);
  assert.deepEqual(sent, [], "aucun message, ni au patient ni à la famille");
  await assert.rejects(
    verifyOtp(w.db.app, cfg, { identifier: p.identifier, code: otp, ip: "10.1.0.3" }),
    /incorrect/,
  );
  const state = await w.db.owner.query(
    `select (select status from appointments.appointments where id = $1) as rdv,
            (select status from appointments.waitlist where patient_id = $2) as attente,
            (select status from prescriptions.prescriptions where id = $3) as ordonnance,
            (select count(*)::int from appointments.reminders where patient_id = $2 and status = 'pending') as rappels,
            (select count(*)::int from portal.sessions where patient_id = $2 and revoked_at is null) as sessions`,
    [rdv.id, p.id, rx.id],
  );
  assert.deepEqual(state.rows[0], {
    rdv: "cancelled",
    attente: "cancelled",
    ordonnance: "cancelled",
    rappels: 0,
    sessions: 0,
  });
});

test("opération prévue : elle quitte le programme et libère la salle ; un paiement tardif n'en crée pas d'autre", async () => {
  const stay = await freshStay();
  const paid = await w.order(stay.id, "CHIR-X");
  await w.pay(paid.number);
  const late = await w.order(stay.id, "CHIR-X");
  ok(await declare({ patientId: stay.patientId }), 201);
  await w.t.dispatcher.drain();
  const ops = () =>
    w.db.owner.query("select status, cancel_reason from theatre.operations where patient_id = $1", [
      stay.patientId,
    ]);
  assert.deepEqual((await ops()).rows, [{ status: "cancelled", cancel_reason: "patient décédé" }]);
  await w.pay(late.number);
  assert.equal((await ops()).rows.length, 1);
});

test("séances, opération et rendez-vous prévus : le temps réservé des soignants est libéré, et il resert aussitôt", async () => {
  const team = ["kine-deces", "chir-deces", "anes-deces"] as const;
  await w.staff(team[0], "nurse");
  await w.staff(team[1], "physician");
  await w.staff(team[2], "physician");
  const [stay, other] = [await freshStay(), await freshStay()];
  const program = async (stayId: string) => {
    const p = ok(
      await w.call(
        "doctor",
        "POST",
        `/api/stays/${stayId}/rehab`,
        { actCode: "REEDU-S", sessions: 2, goals: "Essai" },
        DR,
      ),
      201,
    );
    await w.pay(p.orderNumber);
    return p.id as string;
  };
  const plan = (programId: string, from: string, to: string) =>
    w.call("nurse", "POST", `/api/rehab/programs/${programId}/sessions`, {
      therapistId: team[0],
      startsAt: at(2, from),
      endsAt: at(2, to),
    });
  const [mine, theirs] = [await program(stay.id), await program(other.id)];
  const running = ok(await plan(mine, "09:00", "10:00"), 201);
  const coming = ok(await plan(mine, "11:00", "12:00"), 201);
  // La première séance a déjà commencé au moment du décès.
  for (const table of ["rehab.sessions where id", "staff.engagements where ref_id"]) {
    const [name, column] = table.split(" where ");
    await w.db.owner.query(
      `update ${name} set starts_at = now() - interval '10 minutes', ends_at = now() + interval '50 minutes' where ${column}::text = $1`,
      [running.id],
    );
  }
  await w.pay((await w.order(stay.id, "CHIR-X")).number);
  const operation = ok(
    await w.call("doctor", "GET", `/api/theatre/operations?patientId=${stay.patientId}`),
  ).operations[0];
  ok(
    await w.call(
      "doctor",
      "POST",
      `/api/theatre/operations/${operation.id}/schedule`,
      {
        roomCode: "SALLE-1",
        startsAt: at(2, "14:00"),
        endsAt: at(2, "15:00"),
        team: [
          { userId: team[1], role: "surgeon" },
          { userId: team[2], role: "anaesthetist" },
        ],
        trays: [],
        noTrayReason: "geste sans instrument",
      },
      DR,
    ),
  );
  const rdv = ok(
    await w.call("reception", "POST", "/api/appointments", {
      patientId: stay.patientId,
      practitionerId: PRACT,
      startsAt: at(6, "10:00"),
    }),
    201,
  );
  const refs = [running.id, coming.id, operation.id, rdv.id];
  const reserved = async () =>
    (
      await w.db.owner.query(
        "select count(*)::int as n from staff.engagements where ref_id = any($1::text[])",
        [refs],
      )
    ).rows[0].n;
  assert.equal(await reserved(), 5, "deux séances, deux personnes au bloc, un rendez-vous");
  assert.equal(code(await plan(theirs, "11:00", "12:00")), "staff_busy");

  ok(await declare({ patientId: stay.patientId }), 201);
  await w.t.dispatcher.drain();
  assert.equal(await reserved(), 0);
  const seen = ok(await w.call("doctor", "GET", `/api/stays/${stay.id}/rehab`)).programs[0];
  assert.equal(seen.status, "stopped");
  assert.deepEqual(
    seen.sessions.map((x: { status: string }) => x.status),
    ["cancelled", "cancelled"],
  );
  assert.notEqual((await plan(mine, "16:00", "17:00")).status, 201);
  ok(await plan(theirs, "11:00", "12:00"), 201);
});

test("patient décédé : montré comme tel, et tout nouvel acte est refusé avec la même explication", async () => {
  const { patient } = await dead();
  const file = ok(await w.call("reception", "GET", `/api/patients/${patient.id}`));
  assert.ok(file.deceasedAt);
  const found = ok(await w.call("reception", "GET", `/api/patients?q=${patient.identifier}`));
  assert.ok(found.results[0].deceasedAt);
  const tries: [string, "reception" | "doctor" | "nurse", string, unknown][] = [
    [
      "admission",
      "reception",
      "/api/admissions",
      { patientId: patient.id, departmentCode: "CONS", payerCode: "DIRECT", actCode: "CONS-GEN" },
    ],
    [
      "rendez-vous",
      "reception",
      "/api/appointments",
      { patientId: patient.id, practitionerId: PRACT, startsAt: at(4, "09:00") },
    ],
    [
      "liste d'attente",
      "reception",
      "/api/waitlist",
      { patientId: patient.id, departmentCode: "CONS", earliest: day(1), latest: day(2) },
    ],
    [
      "urgences",
      "nurse",
      "/api/emergency/arrivals",
      { patientId: patient.id, payerCode: "DIRECT", actCode: "URG-T" },
    ],
    ["grossesse", "nurse", `/api/patients/${patient.id}/pregnancies`, {}],
  ];
  for (const [name, role, url, body] of tries)
    assert.equal(code(await w.call(role, "POST", url, body)), "patient_deceased", name);
  // Un événement indésirable qui concerne un défunt reste déclarable.
  const incident = await w.call("nurse", "POST", "/api/quality/incidents", {
    kind: "care",
    severity: "serious",
    departmentCode: "HOSP",
    happenedOn: day(0),
    description: "Essai de déclaration",
    patientId: patient.id,
  });
  assert.equal(incident.status, 201, incident.raw);
});

test("dates : jamais dans le futur, ni avant la naissance ou l'entrée ; patient inconnu ; champs obligatoires", async () => {
  const p = await newPatient(w.call, "Dates");
  assert.equal(
    (await declare({ patientId: p.id, diedAt: new Date(Date.now() + 3_600_000).toISOString() }))
      .status,
    400,
  );
  assert.equal(
    code(await declare({ patientId: p.id, diedAt: "1980-01-01T10:00:00Z" })),
    "before_birth",
  );
  const stay = await freshStay();
  assert.equal(
    code(await declare({ patientId: stay.patientId, diedAt: ago(3 * 1440) })),
    "before_admission",
  );
  assert.equal((await declare({ patientId: NIL })).status, 404);
  assert.equal((await declare({})).status, 400);
  assert.equal((await declare({ patientId: p.id, unknown: {} })).status, 400);
  assert.equal((await declare({ patientId: p.id, diedAt: undefined })).status, 400);
  assert.equal((await declare({ patientId: p.id, causeCodes: ["ZZZ"] })).status >= 400, true);
  // Rien n'a été écrit par les refus.
  assert.equal(ok(await w.call("doctor", "GET", `/api/patients/${p.id}`)).deceasedAt, null);
});

test("deux déclarations en même temps : une seule passe ; la suivante est refusée clairement", async () => {
  const p = await newPatient(w.call, "Course");
  const both = await Promise.all([
    declare({ patientId: p.id }, "dr-un"),
    declare({ patientId: p.id }, "dr-deux"),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal(code(both.find((r) => r.status === 409) as Res), "already_declared");
  assert.equal(code(await declare({ patientId: p.id })), "already_declared");
});

test("décès et sortie du patient au même moment : un seul des deux termine le séjour, le lit est libre", async () => {
  const stay = await freshStay();
  const [d, s] = await Promise.all([
    declare({ patientId: stay.patientId }),
    w.call("doctor", "POST", `/api/stays/${stay.id}/discharge`, undefined, DR),
  ]);
  ok(d as Res, 201);
  assert.ok([200, 409].includes(s.status), s.raw);
  const closed = ok(await w.call("doctor", "GET", `/api/stays/${stay.id}`));
  assert.equal(closed.status, "discharged");
});

test("urgences sans séjour : la décision du médecin vaut déclaration ; seule l'administration l'annule", async () => {
  const p = await newPatient(w.call, "Urgence");
  const visit = await arrive(p.id);
  await w.t.dispatcher.drain();
  const decided = ok(
    await w.call(
      "doctor",
      "POST",
      `/api/emergency/visits/${visit}/decisions`,
      { outcome: "death", happenedAt: ago(2) },
      DR,
    ),
    201,
  );
  const list = ok(await w.call("mortuary", "GET", "/api/deaths?open=true")).deaths;
  const d = list.find((x: { person: { patientId: string } }) => x.person.patientId === p.id);
  assert.equal(d.place, "emergency");
  assert.equal(d.medicoLegal, null, "non précisé : à dire avant la remise");
  const refused = await w.call("doctor", "POST", `/api/emergency/decisions/${decided.id}/void`, {
    reason: "erreur de saisie",
  });
  assert.equal(code(refused), "death_declared");
  ok(await voidIt(d.id));
  const board = ok(await w.call("nurse", "GET", "/api/emergency/board"));
  assert.ok(JSON.stringify(board).includes(visit), "le patient revient au tableau");
});

test("urgences, hospitalisation déjà décidée : le séjour en attente est annulé, puis reprend si c'était une erreur", async () => {
  const p = await newPatient(w.call, "Attente");
  const visit = await arrive(p.id);
  await w.t.dispatcher.drain();
  const { stayId } = ok(
    await w.call(
      "doctor",
      "POST",
      `/api/emergency/visits/${visit}/decisions`,
      { outcome: "hospitalized" },
      DR,
    ),
    201,
  );
  const d = ok(await declare({ patientId: p.id, place: "emergency" }), 201);
  assert.equal(ok(await w.call("doctor", "GET", `/api/stays/${stayId}`)).status, "cancelled");
  const seen = ok(await w.call("doctor", "GET", `/api/emergency/visits/${visit}`));
  assert.ok(seen.closedAt);
  assert.equal(
    seen.decisions.find((x: { voidedAt: string | null }) => !x.voidedAt).outcome,
    "death",
  );
  ok(await voidIt(d.id));
  assert.equal(
    ok(await w.call("doctor", "GET", `/api/stays/${stayId}`)).status,
    "awaiting_payment",
  );
});

test("amené décédé et non identifié : dossier provisoire, aucune admission ni facture ; puis rattaché à son vrai dossier", async () => {
  const d = ok(
    await declare({
      unknown: { sex: "male", estimatedAge: 40 },
      place: "arrival",
      timeKnown: false,
      medicoLegal: true,
    }),
    201,
  );
  const seen = await detail(d.id, "mortuary");
  assert.equal(seen.person.unidentified, true);
  assert.equal(seen.timeKnown, false);
  const costs = await w.db.owner.query(
    "select count(*)::int as n from billing.encounters where patient_id = $1",
    [seen.person.patientId],
  );
  assert.equal(costs.rows[0].n, 0);
  // Identifié : son rendez-vous pris sous son vrai dossier tombe aussi.
  const real = await newPatient(w.call, "Identifie");
  const rdv = ok(
    await w.call("reception", "POST", "/api/appointments", {
      patientId: real.id,
      practitionerId: PRACT,
      startsAt: at(5, "10:00"),
    }),
    201,
  );
  await w.t.dispatcher.drain();
  const linked = await w.call("reception", "POST", `/api/patients/${seen.person.patientId}/link`, {
    patientId: real.id,
  });
  assert.ok(ok(linked).deceasedAt);
  await w.t.dispatcher.drain();
  const after = await w.db.owner.query(
    "select status from appointments.appointments where id = $1",
    [rdv.id],
  );
  assert.equal(after.rows[0].status, "cancelled");
  const named = await detail(d.id, "mortuary");
  assert.equal(named.person.patientId, real.id);
  assert.equal(named.person.unidentified, false);
  // La déclaration annulée rend le dossier conservé à la vie.
  ok(await voidIt(d.id));
  assert.equal(ok(await w.call("reception", "GET", `/api/patients/${real.id}`)).deceasedAt, null);
});

test("fusion : deux décès, ou un décès et un séjour en cours, ne se réunissent pas", async () => {
  const [a, b] = [await dead(), await dead()];
  const merge = (survivorId: string, mergedId: string) =>
    w.call("admin", "POST", "/api/patients/merge", {
      survivorId,
      mergedId,
      reason: "même personne",
    });
  assert.equal(code(await merge(a.patient.id, b.patient.id)), "both_deceased");
  const stay = await freshStay();
  assert.equal(code(await merge(stay.patientId, a.patient.id)), "deceased_and_in_bed");
  assert.equal(code(await merge(a.patient.id, stay.patientId)), "deceased_and_in_bed");
  const other = await newPatient(w.call, "Doublon");
  assert.ok(ok(await merge(other.id, a.patient.id)).deceasedAt);
  assert.equal((await detail(a.id)).person.patientId, other.id);
});

test("enfant mort-né : nommé par sa mère, sans dossier ; un enfant né vivant passe par le sien", async () => {
  const mother = await newPatient(w.call, "Maman");
  const preg = ok(await w.call("nurse", "POST", `/api/patients/${mother.id}/pregnancies`, {}), 201);
  const child = (vitalStatus: string) => ({ vitalStatus, sex: "female" });
  ok(
    await w.call("nurse", "POST", `/api/pregnancies/${preg.id}/delivery`, {
      mode: "vaginal",
      motherOutcome: "well",
      practitioner: "Sage-femme test",
      deliveredAt: ago(90),
      newborns: [child("stillborn"), child("alive")],
    }),
    201,
  );
  const [p] = ok(
    await w.call("doctor", "GET", `/api/patients/${mother.id}/pregnancies`),
  ).pregnancies;
  const [still, alive] = p.delivery.newborns;
  const body = { diedAt: undefined, newbornId: still.id, medicoLegal: false };
  assert.equal(code(await declare({ ...body, newbornId: alive.id })), "not_stillborn");
  const both = await Promise.all([declare(body), declare(body)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  const id = both.find((r) => r.status === 201)?.body.id;
  const seen = await detail(id, "mortuary");
  assert.equal(seen.kind, "stillbirth");
  assert.equal(seen.person.patientId, null);
  assert.equal(seen.person.identifier, mother.identifier);
  assert.equal(seen.person.birthRank, 1);
  assert.equal(ok(await w.call("doctor", "GET", `/api/patients/${mother.id}`)).deceasedAt, null);
  ok(await act(id, "custody"), 201);
  ok(await act(id, "release", HANDOVER));
});

test("cause du décès : médecins seulement ; absente chez les autres, dans l'audit et dans l'événement", async () => {
  const { id } = await dead({ causeCodes: ["N39.0"] });
  ok(
    await w.call("doctor", "PUT", `/api/deaths/${id}`, {
      version: 1,
      diedAt: ago(10),
      timeKnown: true,
      place: "ward",
      causeCodes: ["B50"],
      medicoLegal: false,
      reason: "cause précisée",
    }),
  );
  const forDoctor = await detail(id);
  assert.deepEqual(
    forDoctor.causes.map((c: { code: string }) => c.code),
    ["B50"],
  );
  assert.deepEqual(forDoctor.events[1].before.causeCodes, ["N39.0"]);
  for (const role of ["mortuary", "admin"] as const) {
    const res = await w.call(role, "GET", `/api/deaths/${id}`);
    assert.ok(!/cause|B50|N39|Paludisme/i.test(res.raw.replace("cause précisée", "")), res.raw);
    assert.equal("stay" in res.body, false);
  }
  const paper = ok(await w.call("mortuary", "GET", `/api/deaths/${id}/certificate`)).html;
  assert.ok(!/B50|Paludisme/.test(paper));
  const traces = await w.db.owner.query(
    `select (select string_agg(detail::text, ' ') from audit.log where entity_id = $1) as audit,
            (select string_agg(payload::text, ' ') from events.outbox where payload->>'deathId' = $1) as events`,
    [id],
  );
  assert.ok(!/B50|N39/.test(`${traces.rows[0].audit} ${traces.rows[0].events}`));
});

test("correction : motif, version, date reportée dans le dossier, valeurs d'avant gardées", async () => {
  const { id, patient } = await dead();
  const body = (over = {}) => ({
    version: 1,
    diedAt: ago(60),
    timeKnown: true,
    place: "theatre",
    causeCodes: [],
    medicoLegal: false,
    reason: "heure relue sur la feuille",
    ...over,
  });
  const put = (over = {}) => w.call("doctor", "PUT", `/api/deaths/${id}`, body(over));
  assert.equal((await put({ reason: "" })).status, 400);
  assert.equal(code(await put({ version: 7 })), "version_conflict");
  assert.equal(code(await put({ diedAt: "1980-01-01T10:00:00Z" })), "before_birth");
  const first = body();
  const done = ok(await w.call("doctor", "PUT", `/api/deaths/${id}`, first));
  assert.equal(done.version, 2);
  assert.equal(done.events[1].before.place, "ward");
  const file = ok(await w.call("reception", "GET", `/api/patients/${patient.id}`));
  assert.equal(file.deceasedAt, first.diedAt);
  assert.equal((await w.call("doctor", "PUT", `/api/deaths/${NIL}`, body())).status, 404);
  await assert.rejects(
    w.db.owner.query("update mortuary.death_events set note = 'x' where death_id = $1", [id]),
  );
  await assert.rejects(w.db.owner.query("delete from mortuary.deaths where id = $1", [id]));
});

test("déclaration par erreur : annulée avec motif, séjour repris, lit pris par un autre, facture gardée jusqu'à la vraie sortie", async () => {
  const stay = await freshStay();
  await w.db.owner.query(
    "update hosp.stays set admitted_at = now() - interval '2 days' where id = $1",
    [stay.id],
  );
  const d = ok(await declare({ patientId: stay.patientId }), 201);
  const first = ok(await w.call("doctor", "GET", `/api/stays/${stay.id}`)).finalInvoice;
  await w.t.dispatcher.drain();
  await w.stay(stay.bed); // le lit est donné à un autre
  assert.equal((await w.call("admin", "POST", `/api/deaths/${d.id}/void`, {})).status, 400);
  assert.equal(code(await voidIt(d.id)), "bed_occupied");
  assert.equal(code(await voidIt(d.id, { bedCode: "INCONNU" })), "unknown_bed");
  ok(
    await w.call("admin", "POST", "/api/beds", { code: "DC-LIBRE", ward: "Essai", label: "Libre" }),
    201,
  );
  ok(await voidIt(d.id, { bedCode: "DC-LIBRE" }));
  assert.equal(code(await voidIt(d.id)), "death_voided");
  const back = ok(await w.call("doctor", "GET", `/api/stays/${stay.id}`));
  assert.deepEqual([back.status, back.bedCode, back.endedByDeath], ["admitted", "DC-LIBRE", false]);
  assert.equal(
    ok(await w.call("doctor", "GET", `/api/patients/${stay.patientId}`)).deceasedAt,
    null,
  );
  const kept = await detail(d.id, "admin");
  assert.equal(kept.voidReason, "dossier confondu");
  // Nouveaux soins, vraie sortie : les deux factures doivent être réglées.
  ok(
    await w.call("nurse", "POST", `/api/stays/${stay.id}/charges`, {
      actCode: "SOIN-T",
      quantity: 1,
    }),
    201,
  );
  ok(await w.call("doctor", "POST", `/api/stays/${stay.id}/discharge`, undefined, DR));
  const second = ok(await w.call("doctor", "GET", `/api/stays/${stay.id}`)).finalInvoice;
  assert.notEqual(second.number, first.number);
  const pay = (id: string) =>
    w.call(
      "cashier",
      "POST",
      `/api/billing/invoices/${id}/pay`,
      { method: "cash", receivedAmount: 1_000_000 },
      CASHIER,
    );
  const exit = () => w.call("nurse", "POST", `/api/stays/${stay.id}/exit`, {});
  ok(await pay(second.id));
  assert.equal(code(await exit()), "final_invoice_unpaid");
  ok(await pay(first.id));
  ok(await exit());
  // Le même patient peut mourir plus tard : une nouvelle déclaration est possible.
  ok(await declare({ patientId: stay.patientId }), 201);
});

test("morgue : place occupée, corps reçu une fois, déplacé avec motif, remis une seule fois", async () => {
  const [p1, p2] = [await newPlace(), await newPlace()];
  const [a, b] = [await dead(), await dead()];
  assert.equal(code(await act(a.id, "release", HANDOVER)), "not_in_custody");
  assert.equal(
    code(await act(a.id, "move", { location: p2, reason: "entretien" })),
    "not_in_custody",
  );
  assert.equal(code(await act(a.id, "custody", { location: "NULLE-PART" })), "unknown_place");
  assert.equal(code(await act(a.id, "custody", { receivedAt: ago(600) })), "before_death");
  // Deux corps envoyés à la même place en même temps.
  const race = await Promise.all([a, b].map((x) => act(x.id, "custody", { location: p1 })));
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
  assert.equal(code(race.find((r) => r.status === 409) as Res), "place_occupied");
  const [inside, outside] = race[0]?.status === 201 ? [a, b] : [b, a];
  assert.equal(code(await act(inside.id, "custody", {})), "already_received");
  ok(await act(outside.id, "custody", { belongings: "Une montre" }), 201);
  assert.equal(
    code(await act(outside.id, "move", { location: p1, reason: "rangement" })),
    "place_occupied",
  );
  assert.equal(
    code(await act(inside.id, "move", { location: p1, reason: "rangement" })),
    "same_place",
  );
  ok(await act(inside.id, "move", { location: p2, reason: "entretien de la place" }));
  const retire = await w.call("mortuary", "PUT", `/api/mortuary/places/${p2}`, {
    labelFr: "Place 2",
    labelAr: "مكان 2",
    active: false,
  });
  assert.equal(code(retire), "place_occupied");
  assert.equal((await act(inside.id, "release", { releasedTo: "Proche" })).status, 400);
  const twice = await Promise.all([
    act(inside.id, "release", HANDOVER),
    act(inside.id, "release", { ...HANDOVER, releasedTo: "Autre personne" }),
  ]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409]);
  assert.equal(code(twice.find((r) => r.status === 409) as Res), "already_released");
  assert.equal(
    code(await act(inside.id, "move", { location: null, reason: "rangement" })),
    "already_released",
  );
  // La place est libre ; la fiche remise quitte la liste des corps présents.
  ok(await act(outside.id, "move", { location: p2, reason: "place libérée" }));
  const open = ok(await w.call("mortuary", "GET", "/api/deaths?open=true")).deaths;
  assert.ok(!open.some((x: { id: string }) => x.id === inside.id));
  await assert.rejects(
    w.db.owner.query("update mortuary.custody set released_to = 'x' where death_id = $1", [
      inside.id,
    ]),
  );
});

test("médico-légal : remise bloquée tant que ce n'est pas dit, puis tant que l'autorisation manque", async () => {
  const { id } = await dead({ medicoLegal: null });
  ok(await act(id, "custody"), 201);
  assert.equal(code(await act(id, "release", HANDOVER)), "medico_legal_unknown");
  const auth = { reference: "ESSAI-1", authority: "Autorité d'essai", authorizedOn: day(0) };
  assert.equal(code(await act(id, "authorization", auth)), "not_medico_legal");
  ok(
    await w.call("doctor", "PUT", `/api/deaths/${id}`, {
      version: 1,
      diedAt: ago(5),
      timeKnown: true,
      place: "ward",
      causeCodes: [],
      medicoLegal: true,
      reason: "mort violente",
    }),
  );
  assert.equal(code(await act(id, "release", HANDOVER)), "authorization_required");
  // Même par une écriture directe dans la base.
  await assert.rejects(
    w.db.owner.query(
      `update mortuary.custody set released_at = now(), released_to = 'x', released_document = 'x', released_by = 'x' where death_id = $1`,
      [id],
    ),
  );
  assert.equal(
    code(await act(id, "authorization", { ...auth, authorizedOn: day(-3) })),
    "before_death",
  );
  ok(await act(id, "authorization", auth));
  assert.equal(code(await act(id, "authorization", auth)), "already_authorized");
  ok(await act(id, "release", HANDOVER));
  const locked = await w.call("doctor", "PUT", `/api/deaths/${id}`, {
    version: 3,
    diedAt: ago(5),
    timeKnown: true,
    place: "ward",
    causeCodes: [],
    medicoLegal: false,
    reason: "changement d'avis",
  });
  assert.equal(code(locked), "already_released");
});

test("facture impayée : elle ne bloque pas la remise ; vérifications exigées seulement si le CHU en a créé", async () => {
  const stay = await freshStay();
  ok(
    await w.call("nurse", "POST", `/api/stays/${stay.id}/charges`, {
      actCode: "SOIN-T",
      quantity: 1,
    }),
    201,
  );
  const d = ok(await declare({ patientId: stay.patientId, medicoLegal: false }), 201);
  ok(await act(d.id, "custody"), 201);
  const check = { labelFr: "Vérification d'essai", labelAr: "تحقق تجريبي" };
  assert.equal((await w.call("admin", "PUT", "/api/mortuary/checks/ESSAI", check)).status, 204);
  assert.equal(code(await act(d.id, "release", HANDOVER)), "checks_missing");
  ok(await act(d.id, "release", { ...HANDOVER, checks: ["ESSAI"] }));
  const inv = ok(await w.call("doctor", "GET", `/api/stays/${stay.id}`)).finalInvoice;
  assert.equal(inv.status, "pending");
  await w.call("admin", "PUT", "/api/mortuary/checks/ESSAI", { ...check, active: false });
});

test("annuler une déclaration libère la place de la morgue ; un corps déjà remis reste écrit comme tel", async () => {
  const place = await newPlace();
  const a = await dead();
  ok(await act(a.id, "custody", { location: place }), 201);
  ok(await voidIt(a.id));
  const s = ok(await w.call("mortuary", "GET", "/api/mortuary/settings"));
  assert.equal(s.places.find((p: { code: string }) => p.code === place).occupied, false);
  assert.equal(code(await act(a.id, "release", HANDOVER)), "death_voided");
  assert.equal(
    code(await w.call("mortuary", "GET", `/api/deaths/${a.id}/certificate`)),
    "death_voided",
  );
  const b = await dead();
  ok(await act(b.id, "custody", { location: place }), 201);
  ok(await act(b.id, "release", HANDOVER));
  ok(await voidIt(b.id));
  assert.ok((await detail(b.id, "mortuary")).custody.releasedAt);
});

test("imprimé : document interne tant que le texte n'est pas validé par le CHU ; saisie échappée", async () => {
  const { id } = await dead({}, "<b>Gras</b>");
  const print = async () =>
    ok(await w.call("doctor", "GET", `/api/deaths/${id}/certificate`)).html as string;
  const draft = await print();
  assert.match(draft, /ne remplace pas le certificat de décès officiel/);
  assert.ok(!draft.includes("<b>Gras"));
  const put = (body: Record<string, unknown>) =>
    w.call("admin", "PUT", "/api/mortuary/certificate", {
      textFr: null,
      textAr: null,
      validatedBy: null,
      validatedOn: null,
      ...body,
    });
  assert.equal((await put({ validatedBy: "Comité d'essai" })).status, 400);
  assert.equal((await put({ validatedBy: "Comité d'essai", validatedOn: day(0) })).status, 400);
  assert.equal((await put({ textFr: "Texte fictif", textAr: "نص تجريبي" })).status, 204);
  assert.ok(!(await print()).includes("Texte fictif"), "écrit mais pas validé : pas imprimé");
  const valid = { textFr: "Texte fictif", textAr: "نص تجريبي", validatedBy: "Comité d'essai" };
  assert.equal((await put({ ...valid, validatedOn: day(0) })).status, 204);
  const final = await print();
  assert.match(final, /Certificat de décès/);
  assert.match(final, /Texte fictif/);
  assert.equal((await put({})).status, 204);
});

test("compte rendu du séjour : « décès » demande la déclaration, et un séjour terminé par un décès le dit", async () => {
  const stay = await freshStay();
  const url = `/api/stays/${stay.id}/summary`;
  const save = (version: number, outcome: string) =>
    w.call(
      "doctor",
      "PUT",
      url,
      {
        version,
        reason: "Essai",
        course: "Essai",
        conditionAtExit: "Essai",
        diagnosisCodes: ["B50"],
        outcome,
      },
      DR,
    );
  const sign = (version: number) => w.call("doctor", "POST", `${url}/sign`, { version }, DR);
  ok(await save(0, "death"));
  assert.equal(code(await sign(1)), "death_not_declared");
  ok(await declare({ patientId: stay.patientId }), 201);
  ok(await save(1, "home"));
  assert.equal(code(await sign(2)), "stay_ended_by_death");
  ok(await save(2, "death"));
  ok(await sign(3));
});

test("liste et chiffres : période, bornes, direction sans nom", async () => {
  const today = `from=${day(0)}&to=${day(0)}`;
  const before = ok(await w.call("direction", "GET", `/api/deaths/summary?${today}`));
  const a = await dead({ place: "other" }, "Compte");
  const after = await w.call("direction", "GET", `/api/deaths/summary?${today}`);
  assert.equal(ok(after).deaths, before.deaths + 1);
  assert.equal(after.body.byPlace.other, before.byPlace.other + 1);
  assert.ok(!after.raw.includes(a.number) && !after.raw.includes("Compte"));
  const list = async (q: string) => ok(await w.call("mortuary", "GET", `/api/deaths?${q}`)).deaths;
  assert.ok((await list(today)).some((d: { id: string }) => d.id === a.id));
  assert.equal((await list(`from=2020-01-01&to=2020-01-02`)).length, 0);
  assert.equal((await w.call("mortuary", "GET", "/api/deaths")).status, 400);
  assert.equal(
    (await w.call("mortuary", "GET", `/api/deaths?from=${day(0)}&to=${day(-1)}`)).status,
    400,
  );
});
