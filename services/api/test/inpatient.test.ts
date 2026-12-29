import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { at, CASHIER, createWard, day, type Ward } from "./support/ward.ts";

let w: Ward;
const DR = "dr-w";
const NURSE = "inf-w";
type Stay = Awaited<ReturnType<Ward["stay"]>>;

before(async () => {
  w = await createWard();
  await w.staff(DR, "physician");
  await w.staff("dr-anes", "physician");
  await w.staff(NURSE, "nurse");
  await w.staff("inf-bloc", "nurse");
});
after(() => w.close());

const err = (r: { body: { error?: { code: string } } }) => r.body.error?.code;
const treat = (stay: Stay, body: Record<string, unknown>) =>
  w.call("doctor", "POST", `/api/stays/${stay.id}/treatments`, body, DR);
const med = (drugCode: string, over: Record<string, unknown> = {}) => ({
  kind: "medication",
  drugCode,
  dose: 1,
  route: "oral",
  asNeeded: true,
  ...over,
});
const give = (orderId: string, body: Record<string, unknown>) =>
  w.call("nurse", "POST", `/api/treatments/${orderId}/administrations`, body, NURSE);

test("dose donnée : elle sort de la réserve du service, une seule fois ; le manque est signalé", async () => {
  const stay = await w.stay("MED-01");
  await w.receive("PAR-500", 5);
  const order = await treat(
    stay,
    med("PAR-500", {
      dose: 1.5,
      asNeeded: false,
      times: ["00:00", "23:59"],
      startsAt: at(-1, "00:00"),
    }),
  );
  assert.equal(order.status, 201, order.raw);
  // L'entrée au lit précède les soins : on la recule pour donner la prise de minuit.
  await w.db.owner.query(
    "update hosp.stays set admitted_at = now() - interval '2 days' where id = $1",
    [stay.id],
  );
  const care = await w.call("nurse", "GET", `/api/stays/${stay.id}/care?date=${day(0)}`);
  assert.equal(care.body.doses.length, 2, care.raw);
  const scheduledFor = care.body.doses[0].scheduledFor as string;
  const twice = await Promise.all([
    give(order.body.id, { scheduledFor, outcome: "given" }),
    give(order.body.id, { scheduledFor, outcome: "given" }),
  ]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [201, 409]);
  assert.equal(
    await w.balance("PAR-500"),
    3,
    "1,5 unité entame 2 unités, prélevées une seule fois",
  );
  const moves = await w.db.owner.query(
    "select ref_id, patient_id from stock.movements where ref_type = 'administration'",
  );
  assert.deepEqual(moves.rows, [{ ref_id: stay.number, patient_id: stay.patientId }]);

  const prn = await treat(stay, med("IBU-400"));
  const short = await give(prn.body.id, { outcome: "given" });
  assert.equal(short.status, 201, short.raw);
  assert.equal(short.body.stockMissing, 1);
  const open = await w.call("pharmacy", "GET", "/api/stock/shortfalls");
  assert.ok(open.raw.includes("IBU-400"), "la pharmacie voit l'écart à régulariser");

  const refused = await give(prn.body.id, { outcome: "refused", reason: "le patient refuse" });
  assert.equal(refused.status, 201);
  assert.equal(err(await give(prn.body.id, { outcome: "withheld" })), "reason_required");
  assert.equal(err(await give(prn.body.id, { outcome: "given", doseGiven: 2 })), "dose_differs");
  assert.equal(
    err(await give(order.body.id, { outcome: "given", scheduledFor: at(0, "11:11") })),
    "not_scheduled",
  );
  assert.equal(
    err(await give(prn.body.id, { outcome: "given", givenAt: at(3, "08:00") })),
    "observed_in_future",
  );
  assert.equal(
    (await w.call("pharmacy", "POST", `/api/treatments/${prn.body.id}/administrations`, {})).status,
    403,
  );
});

test("prescription du séjour : alertes à justifier, un médicament à la fois, arrêt motivé", async () => {
  const stay = await w.stay("MED-02");
  assert.equal((await treat(stay, med("WAR-5"))).status, 201);
  const alert = await treat(stay, med("IBU-400"));
  assert.equal(err(alert), "alerts_require_justification");
  const key = alert.body.error.details.alerts[0].key as string;
  const ok = await treat(
    stay,
    med("IBU-400", { overrides: [{ key, justification: "bénéfice supérieur au risque" }] }),
  );
  assert.equal(ok.status, 201, ok.raw);
  assert.equal(err(await treat(stay, med("WAR-5"))), "drug_already_ordered");
  assert.equal(err(await treat(stay, med("PAR-500", { asNeeded: false }))), "times_or_as_needed");
  const care = await treat(stay, { kind: "care", label: "Pansement", times: ["08:00"] });
  assert.equal(care.status, 201, care.raw);
  assert.equal(
    (await w.call("nurse", "POST", `/api/stays/${stay.id}/treatments`, med("PAR-500"))).status,
    403,
    "seul le médecin prescrit",
  );

  const stop = () =>
    w.call("doctor", "POST", `/api/treatments/${ok.body.id}/stop`, { reason: "saignement" }, DR);
  assert.equal((await stop()).body.stopReason, "saignement");
  assert.equal(err(await stop()), "already_stopped");
  assert.equal(err(await give(ok.body.id, { outcome: "given" })), "order_stopped");
  await assert.rejects(
    w.db.app.query("update inpatient.treatment_orders set dose = 9"),
    /permission denied/,
  );
});

test("tournée : patients vus, prises en retard, fin refusée sans explication ; notes corrigées sans effacer", async () => {
  const stay = await w.stay("MED-03");
  const planned = await w.call("doctor", "POST", "/api/rounds", {
    ward: "Médecine",
    doctorId: DR,
    nurseId: NURSE,
    startsAt: new Date(Date.now() - 60_000).toISOString(),
    endsAt: new Date(Date.now() + 3600_000).toISOString(),
  });
  assert.equal(planned.status, 201, planned.raw);
  const url = `/api/rounds/${planned.body.id}`;
  const note = await w.call(
    "doctor",
    "POST",
    `/api/stays/${stay.id}/progress-notes`,
    { text: "État stable.", roundId: planned.body.id },
    DR,
  );
  assert.equal(note.status, 201, note.raw);
  const opened = await w.call("nurse", "GET", url);
  const seen = opened.body.patients.filter((p: { seenAt: string | null }) => p.seenAt);
  assert.deepEqual(
    seen.map((p: { stayId: string }) => p.stayId),
    [stay.id],
  );
  assert.ok(opened.body.patients.length > 1);
  const early = await w.call("doctor", "POST", `${url}/finish`, {});
  assert.equal(err(early), "patients_not_seen");
  assert.equal(
    (await w.call("doctor", "POST", `${url}/finish`, { note: "au bloc" })).body.status,
    "done",
  );
  assert.equal(err(await w.call("doctor", "POST", `${url}/finish`, {})), "round_closed");
  const free = await w.db.owner.query(
    "select 1 from staff.engagements where user_id = $1 and ends_at > now()",
    [DR],
  );
  assert.equal(free.rowCount, 0, "tournée finie en avance : le médecin est de nouveau disponible");

  const fix = {
    text: "État stable, fièvre.",
    corrects: note.body.id,
    correctionReason: "oubli",
  };
  const notes = `/api/stays/${stay.id}/progress-notes`;
  assert.equal((await w.call("doctor", "POST", notes, fix, DR)).status, 201);
  assert.equal(err(await w.call("doctor", "POST", notes, fix, DR)), "already_corrected");
  const list = (await w.call("nurse", "GET", notes)).body.notes;
  assert.equal(list.length, 2);
  assert.equal(list.find((n: { id: string }) => n.id === note.body.id).superseded, true);
  assert.equal((await w.call("nurse", "POST", notes, { text: "essai" })).status, 403);
  const audit = await w.db.owner.query(
    "select detail::text d from audit.log where action like 'inpatient.%'",
  );
  assert.ok(audit.rows.every((r: { d: string }) => !r.d.includes("fièvre")));
});

test("tournée de nuit : visible la veille et le lendemain", async () => {
  await w.staff("dr-nuit", "physician");
  const ward = (await w.call("nurse", "GET", "/api/beds")).body.beds[0].ward as string;
  const planned = await w.call("doctor", "POST", "/api/rounds", {
    ward,
    doctorId: "dr-nuit",
    startsAt: at(20, "23:50"),
    endsAt: at(21, "00:40"),
  });
  assert.equal(planned.status, 201, planned.raw);
  const listed = async (n: number) =>
    (await w.call("doctor", "GET", `/api/rounds?date=${day(n)}`)).body.rounds.length as number;
  assert.deepEqual(
    [await listed(19), await listed(20), await listed(21), await listed(22)],
    [0, 1, 1, 0],
  );
});

test("changement de lit : tracé, l'ancien lit est libre, un lit occupé est refusé", async () => {
  const beds = (await w.call("nurse", "GET", "/api/beds")).body.beds.filter(
    (b: { occupied: boolean; active: boolean }) => !b.occupied && b.active,
  );
  const [from, to] = [beds[0].code as string, beds[1].code as string];
  const stay = await w.stay(from);
  const move = (bedCode: string) =>
    w.call("nurse", "POST", `/api/stays/${stay.id}/move`, { bedCode, reason: "isolement" });
  assert.equal(err(await move(from)), "same_bed");
  assert.equal(err(await move("MED-01")), "bed_occupied");
  assert.equal(err(await move("NOPE")), "unknown_bed");
  assert.equal((await move(to)).body.bedCode, to);
  const seen = await w.call("doctor", "GET", `/api/stays/${stay.id}`);
  assert.deepEqual([seen.body.moves[0].from, seen.body.moves[0].to], [from, to]);
  assert.equal(
    (
      await w.call("doctor", "POST", `/api/stays/${stay.id}/move`, {
        bedCode: from,
        reason: "essai",
      })
    ).status,
    403,
  );
});

test("compte rendu : brouillon versionné, signature complète, imprimable, plus modifiable ; sortie arrête les traitements", async () => {
  const bed = (await w.call("nurse", "GET", "/api/beds")).body.beds.find(
    (b: { occupied: boolean }) => !b.occupied,
  ).code;
  const stay = await w.stay(bed);
  const url = `/api/stays/${stay.id}/summary`;
  assert.equal((await w.call("doctor", "GET", url)).body.summary, null);
  const save = (version: number, over = {}) =>
    w.call("doctor", "PUT", url, { version, reason: "Fièvre", course: "Bonne <b>", ...over }, DR);
  assert.equal((await save(0)).body.version, 1);
  assert.equal(err(await save(0)), "version_conflict");
  const sign = (version: number) => w.call("doctor", "POST", `${url}/sign`, { version }, DR);
  assert.equal(err(await sign(1)), "summary_incomplete");
  assert.equal(err(await w.call("doctor", "GET", `${url}/print`)), "not_signed");
  const full = { conditionAtExit: "Bon", outcome: "home", diagnosisCodes: ["B50"] };
  assert.equal((await save(1, full)).body.version, 2);
  assert.equal((await sign(2)).body.status, "signed");
  assert.equal(err(await save(2, full)), "already_signed");
  const print = await w.call("nurse", "GET", `${url}/print`);
  assert.ok(print.raw.includes("Bonne &lt;b&gt;") && print.raw.includes("ملاريا"));
  assert.equal((await w.call("nurse", "PUT", url, { version: 0 })).status, 403);

  const order = await treat(stay, med("PAR-500"));
  assert.equal(order.status, 201);
  assert.equal((await w.call("doctor", "POST", `/api/stays/${stay.id}/discharge`)).status, 200);
  assert.equal((await w.call("nurse", "POST", `/api/stays/${stay.id}/exit`, {})).status, 200);
  await w.t.dispatcher.drain();
  const list = await w.call("doctor", "GET", `/api/stays/${stay.id}/treatments`);
  assert.equal(list.body.treatments[0].stopReason, "sortie du patient");
  assert.equal(err(await give(order.body.id, { outcome: "given" })), "stay_not_admitted");
});

test("rééducation : payée d'abord, séances planifiées avec un soignant libre, ticket terminé à la dernière", async () => {
  const bed = (await w.call("nurse", "GET", "/api/beds")).body.beds.find(
    (b: { occupied: boolean }) => !b.occupied,
  ).code;
  const stay = await w.stay(bed);
  const url = `/api/stays/${stay.id}/rehab`;
  const ask = (actCode: string) =>
    w.call("doctor", "POST", url, { actCode, sessions: 2, goals: "Reprendre la marche" }, DR);
  assert.equal(err(await ask("LAB-GLY")), "not_rehab");
  const program = await ask("REEDU-S");
  assert.equal(program.status, 201, program.raw);
  const plan = (from: string, to: string, n = 1) =>
    w.call("nurse", "POST", `/api/rehab/programs/${program.body.id}/sessions`, {
      therapistId: NURSE,
      startsAt: at(n, from),
      endsAt: at(n, to),
    });
  assert.equal(err(await plan("09:00", "10:00")), "payment_required");
  await w.pay(program.body.orderNumber);
  const first = await plan("09:00", "10:00");
  assert.equal(first.status, 201, first.raw);
  assert.equal(err(await plan("09:30", "10:30")), "patient_busy");
  const second = await plan("11:00", "12:00");
  assert.equal(second.status, 201, second.raw);
  assert.equal(err(await plan("14:00", "15:00")), "all_sessions_planned");
  const round = await w.call("doctor", "POST", "/api/rounds", {
    ward: "Médecine",
    doctorId: DR,
    nurseId: NURSE,
    startsAt: at(1, "09:30"),
    endsAt: at(1, "10:30"),
  });
  assert.equal(err(round), "staff_busy");

  const close = (id: string, outcome: string) =>
    w.call("nurse", "POST", `/api/rehab/sessions/${id}/close`, { outcome, note: "bien toléré" });
  assert.equal(err(await close(first.body.id, "done")), "session_not_closable");
  await w.db.owner.query(
    "update rehab.sessions set starts_at = starts_at - interval '3 days', ends_at = ends_at - interval '3 days'",
  );
  assert.equal((await close(first.body.id, "missed")).status, 200);
  const third = await plan("14:00", "15:00");
  assert.equal(third.status, 201, "une séance manquée se replanifie");
  await w.db.owner.query(
    "update rehab.sessions set starts_at = starts_at - interval '3 days', ends_at = ends_at - interval '3 days' where id = $1",
    [third.body.id],
  );
  const ticket = async () =>
    (
      await w.db.owner.query(
        `select t.id, t.status from orders.department_tickets t join orders.service_orders o on o.id = t.order_id where o.number = $1`,
        [program.body.orderNumber],
      )
    ).rows[0];
  assert.equal((await close(second.body.id, "done")).status, 200);
  assert.equal((await ticket()).status, "in_progress");
  const id = (await ticket()).id as string;
  assert.equal(
    err(await w.call("nurse", "POST", `/api/department-tickets/${id}/complete`)),
    "use_rehab",
  );
  assert.equal((await close(third.body.id, "done")).status, 200);
  assert.equal((await ticket()).status, "completed");
  assert.equal((await w.call("doctor", "GET", url)).body.programs[0].status, "done");
  assert.equal((await w.call("nurse", "POST", url, {})).status, 403);

  const other = await ask("REEDU-S");
  const stop = await w.call("doctor", "POST", `/api/rehab/programs/${other.body.id}/stop`, {
    reason: "douleur",
  });
  assert.equal(stop.body.status, "stopped");
});

/* ------------------------------------------------------------------ bloc et stérilisation */

const tray = async (code: string) => {
  const res = await w.call("nurse", "POST", "/api/sterilization/trays", {
    code,
    labelFr: "Boîte d'essai",
    labelAr: "علبة تجريبية",
  });
  assert.equal(res.status, 201, res.raw);
};
const cycle = (machine: string, trays: string[]) =>
  w.call("nurse", "POST", "/api/sterilization/cycles", { machine, program: "Essai", trays });
const endCycle = (id: string, over: Record<string, unknown> = {}) =>
  w.call("nurse", "POST", `/api/sterilization/cycles/${id}/finish`, {
    physicalOk: true,
    chemicalOk: true,
    biological: "not_done",
    sterileUntil: day(10),
    ...over,
  });
const trayStatus = async (code: string) =>
  (await w.call("doctor", "GET", "/api/sterilization/trays")).body.trays.find(
    (x: { code: string }) => x.code === code,
  ).status;
let beds = 0;
const freeStay = async () => {
  beds += 1;
  const code = `ESSAI-${beds}`;
  const bed = await w.call("admin", "POST", "/api/beds", { code, ward: "Essai", label: code });
  assert.equal(bed.status, 201, bed.raw);
  return w.stay(code);
};
const operationOf = async (stay: Stay) => {
  const list = await w.call("doctor", "GET", `/api/theatre/operations?patientId=${stay.patientId}`);
  assert.equal(list.status, 200, list.raw);
  return list.body.operations[0];
};
const op = (id: string, action: string, body: unknown = {}, role: "doctor" | "nurse" = "doctor") =>
  w.call(
    role,
    "POST",
    `/api/theatre/operations/${id}/${action}`,
    body,
    role === "doctor" ? DR : NURSE,
  );
const program = (n: number, from: string, to: string, over: Record<string, unknown> = {}) => ({
  roomCode: "SALLE-1",
  startsAt: at(n, from),
  endsAt: at(n, to),
  team: [
    { userId: DR, role: "surgeon" },
    { userId: "dr-anes", role: "anaesthetist" },
    { userId: "inf-bloc", role: "scrub_nurse" },
  ],
  trays: [],
  noTrayReason: "geste sans instrument",
  ...over,
});
const sign = async (id: string, phase: string) => {
  const items = (await w.call("nurse", "GET", `/api/theatre/operations/${id}`)).body.checklist.find(
    (c: { phase: string }) => c.phase === phase,
  ).items;
  return op(id, "checklist", { phase, codes: items.map((i: { code: string }) => i.code) }, "nurse");
};

test("stérilisation : seul un cycle conforme rend un plateau stérile ; un rappel retire les plateaux", async () => {
  await tray("BT-1");
  await tray("BT-2");
  const bad = await cycle("Autoclave 1", ["BT-1", "BT-2"]);
  assert.equal(bad.status, 201, bad.raw);
  assert.equal(err(await cycle("autoclave 1", ["BT-1"])), "tray_not_ready");
  await tray("BT-3");
  assert.equal(err(await cycle("autoclave 1", ["BT-3"])), "machine_busy");
  assert.equal(err(await endCycle(bad.body.id, { chemicalOk: false })), "note_required");
  const rejected = await endCycle(bad.body.id, { chemicalOk: false, note: "virage incomplet" });
  assert.equal(rejected.body.status, "rejected", rejected.raw);
  assert.equal(await trayStatus("BT-1"), "dirty");

  const good = await cycle("Autoclave 1", ["BT-1", "BT-2"]);
  assert.equal(
    err(await endCycle(good.body.id, { sterileUntil: undefined })),
    "sterile_until_required",
  );
  assert.equal((await endCycle(good.body.id)).body.status, "released");
  assert.equal(await trayStatus("BT-1"), "sterile");
  assert.equal(err(await endCycle(good.body.id)), "cycle_finished");
  const recall = await w.call("nurse", "POST", `/api/sterilization/cycles/${good.body.id}/recall`, {
    note: "test biologique positif",
  });
  assert.equal(recall.body.status, "rejected");
  assert.equal(await trayStatus("BT-1"), "dirty");
  assert.equal(await trayStatus("BT-2"), "dirty");
  assert.equal((await w.call("doctor", "POST", "/api/sterilization/cycles", {})).status, 403);
  assert.equal((await w.call("cashier", "GET", "/api/sterilization/trays")).status, 403);
});

test("bloc : payé, programmé, contrôlé, stérile ; médicaments et matériel déduits du stock ; traçabilité du plateau", async () => {
  const stay = await freeStay();
  const order = await w.order(stay.id, "CHIR-X");
  await w.t.dispatcher.drain();
  assert.equal(await operationOf(stay), undefined, "avant le paiement, aucune intervention");
  await w.pay(order.number);
  const { id, number } = await operationOf(stay);

  await tray("OP-1");
  const planned = await op(id, "schedule", program(1, "16:00", "18:00", { trays: ["OP-1"] }));
  assert.equal(planned.status, 200, planned.raw);
  assert.equal(planned.body.team.length, 3);
  const round = await w.call("doctor", "POST", "/api/rounds", {
    ward: "Médecine",
    doctorId: DR,
    startsAt: at(1, "17:00"),
    endsAt: at(1, "17:30"),
  });
  assert.equal(err(round), "staff_busy", "le chirurgien au bloc ne fait pas de tournée");

  assert.equal(err(await op(id, "start")), "checklist_required");
  assert.equal(
    err(await op(id, "checklist", { phase: "sign_in", codes: [] })),
    "checklist_incomplete",
  );
  assert.equal((await sign(id, "sign_in")).status, 200);
  assert.equal((await sign(id, "time_out")).status, 200);
  assert.equal(err(await op(id, "start")), "tray_not_sterile");
  const c = await cycle("Autoclave 2", ["OP-1"]);
  await endCycle(c.body.id);
  const started = await op(id, "start");
  assert.equal(started.body.status, "in_progress", started.raw);
  assert.equal(await trayStatus("OP-1"), "in_use");

  // Médicament et consommable utilisés : sortis de la réserve tout de suite, rendus si la saisie était fausse.
  const before = await w.balance("AMO-500", "BLOC");
  await w.receive("AMO-500", 10, "BLOC");
  const add = (itemCode: string, quantity: number) =>
    op(id, "materials", { itemCode, quantity, usage: "anaesthesia" }, "nurse");
  const used = await add("AMO-500", 4);
  assert.equal(used.status, 201, used.raw);
  assert.equal(await w.balance("AMO-500", "BLOC"), before + 6);
  const wrong = await add("AMO-500", 3);
  assert.equal(await w.balance("AMO-500", "BLOC"), before + 3);
  const undo = () => op(id, `materials/${wrong.body.id}/void`, { reason: "non utilisé" }, "nurse");
  assert.equal((await undo()).status, 200);
  assert.equal((await undo()).status, 404);
  assert.equal(await w.balance("AMO-500", "BLOC"), before + 6);
  const short = await add("AMO-500", before + 8);
  assert.equal(short.body.missing, 2, "le soin est fait : le manque est signalé, pas bloqué");
  assert.equal((await add("NOPE", 1)).status, 404);
  const trace = await w.db.owner.query(
    "select count(*)::int n from stock.movements where ref_type = 'operation' and ref_id = $1 and patient_id = $2",
    [number, stay.patientId],
  );
  assert.ok(trace.rows[0].n >= 3);

  const ticket = (
    await w.db.owner.query("select ticket_id from theatre.operations where id = $1", [id])
  ).rows[0].ticket_id;
  assert.equal(
    err(await w.call("nurse", "POST", `/api/department-tickets/${ticket}/complete`)),
    "use_theatre",
  );
  assert.equal((await op(id, "finish", {})).status, 400, "matériel non relu");
  assert.equal(err(await op(id, "finish", { materialsConfirmed: true })), "checklist_required");
  assert.equal((await sign(id, "sign_out")).status, 200);
  const done = await op(id, "finish", { materialsConfirmed: true });
  assert.equal(done.body.status, "done", done.raw);
  assert.equal(await trayStatus("OP-1"), "dirty");
  assert.equal(err(await add("AMO-500", 1)), "wrong_status");

  const report = (kind: string, sub: string) =>
    w.call(
      "doctor",
      "POST",
      `/api/theatre/operations/${id}/reports`,
      { kind, text: "Geste sans incident." },
      sub,
    );
  assert.equal(err(await report("surgery", "dr-anes")), "not_author");
  assert.equal((await report("surgery", DR)).status, 200);
  assert.equal(err(await report("surgery", DR)), "already_signed");
  const print = await w.call("nurse", "GET", `/api/theatre/operations/${id}/reports/surgery/print`);
  assert.ok(print.raw.includes("Geste sans incident") && print.raw.includes("تقرير العملية"));

  const seen = await w.call("doctor", "GET", `/api/sterilization/cycles/${c.body.id}`);
  assert.equal(seen.body.uses[0].operation.number, number, "du cycle au patient opéré");
  assert.equal((await w.call("cashier", "GET", `/api/theatre/operations/${id}`)).status, 403);
});

test("bloc : salle, plateau et équipe jamais pris deux fois ; report ; avoir de la caisse", async () => {
  const [a, b] = [await freeStay(), await freeStay()];
  const orders = [await w.order(a.id, "CHIR-X"), await w.order(b.id, "CHIR-X")];
  await w.pay(orders[0]!.number);
  const invoice = await w.pay(orders[1]!.number);
  const [x, y] = [(await operationOf(a)).id, (await operationOf(b)).id];
  await tray("OP-2");
  assert.equal(
    (await op(x, "schedule", program(2, "08:00", "10:00", { trays: ["OP-2"] }))).status,
    200,
  );
  const other = { team: [{ userId: "dr-libre", role: "surgeon" }] };
  await w.staff("dr-libre", "physician");
  assert.equal(err(await op(y, "schedule", program(2, "09:00", "11:00", other))), "room_busy");
  assert.equal(
    err(await op(y, "schedule", program(2, "09:00", "11:00", { roomCode: "SALLE-2" }))),
    "staff_busy",
  );
  assert.equal(
    err(
      await op(
        y,
        "schedule",
        program(2, "09:00", "11:00", { roomCode: "SALLE-2", ...other, trays: ["OP-2"] }),
      ),
    ),
    "tray_taken",
  );
  assert.equal(
    err(
      await op(y, "schedule", program(2, "09:00", "11:00", { overrideReason: "je suis pressé" })),
    ),
    "not_an_emergency",
  );
  assert.equal(
    err(
      await op(
        y,
        "schedule",
        program(2, "11:00", "12:00", { team: [{ userId: NURSE, role: "surgeon" }] }),
      ),
    ),
    "wrong_category",
  );
  assert.equal((await operationOf(b)).status, "to_schedule", "un refus ne laisse rien à moitié");

  assert.equal((await sign(x, "sign_in")).status, 200);
  const postponed = await op(x, "postpone", { reason: "patient fébrile" });
  assert.equal(postponed.body.status, "to_schedule", postponed.raw);
  assert.equal(postponed.body.checklist[0].completedAt, null, "liste à refaire");
  assert.equal((await op(y, "schedule", program(2, "08:00", "10:00"))).status, 200);
  const credit = await w.call(
    "cashier",
    "POST",
    `/api/billing/invoices/${invoice}/credit-note`,
    { reason: "intervention annulée" },
    CASHIER,
  );
  assert.ok(credit.status < 300, credit.raw);
  await w.t.dispatcher.drain();
  assert.equal((await operationOf(b)).status, "cancelled");
  assert.equal(
    (await op(x, "schedule", program(2, "08:00", "10:00"))).status,
    200,
    "tout est libéré",
  );
});

test("bloc en urgence vitale : personne déjà prise gardée avec motif, liste passée outre par le médecin seul", async () => {
  const stay = await freeStay();
  const res = await w.call("doctor", "POST", `/api/stays/${stay.id}/orders`, {
    items: [{ actCode: "CHIR-X", quantity: 1 }],
    emergency: { justification: "hémorragie interne" },
  });
  assert.equal(res.status, 201, res.raw);
  await w.t.dispatcher.drain();
  const { id, emergency } = await operationOf(stay);
  assert.equal(emergency, true);
  const body = program(2, "08:30", "09:30", { roomCode: "SALLE-2" });
  assert.equal(err(await op(id, "schedule", body)), "staff_busy");
  const why = { overrideReason: "urgence vitale, seul chirurgien" };
  assert.equal((await op(id, "schedule", { ...body, ...why }, "nurse")).status, 403);
  const planned = await op(id, "schedule", { ...body, ...why });
  assert.equal(planned.status, 200, planned.raw);
  assert.match(planned.body.team.find((m: { userId: string }) => m.userId === DR).conflict, /bloc/);
  assert.equal(err(await op(id, "start")), "checklist_required");
  assert.equal((await op(id, "start", why, "nurse")).status, 403);
  assert.equal((await op(id, "start", why)).body.status, "in_progress");
});

test("réglages du bloc : salles et liste de contrôle, à valider ; administrateur seul", async () => {
  const items = await w.call("admin", "GET", "/api/theatre/checklist-items");
  assert.ok(items.body.items.every((i: { validatedBy: string | null }) => i.validatedBy === null));
  const ok = await w.call("admin", "POST", "/api/theatre/checklist-items/validate", {
    validatedBy: "Comité test",
    validatedOn: "2026-12-01",
  });
  assert.equal(ok.body.validated, items.body.items.length);
  const edit = await w.call("admin", "PUT", "/api/theatre/checklist-items/TO-TEAM", {
    phase: "time_out",
    position: 1,
    labelFr: "Texte changé",
    labelAr: "نص جديد",
  });
  assert.equal(edit.body.validatedBy, null, "un texte modifié n'est plus validé");
  const room = (active: boolean, code = "SALLE-9") =>
    w.call("admin", "PUT", `/api/theatre/rooms/${code}`, {
      labelFr: "Salle",
      labelAr: "قاعة",
      active,
    });
  assert.equal((await room(true)).status, 200);
  assert.equal(err(await room(false, "SALLE-2")), "room_in_use");
  assert.equal((await w.call("doctor", "PUT", "/api/theatre/rooms/X", {})).status, 403);
});
