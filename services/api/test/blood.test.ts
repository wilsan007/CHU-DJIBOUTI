import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { ROLES, type Role } from "../src/auth/permissions.ts";
import { addDays, localDate } from "../src/common/time.ts";
import { cardPayload } from "../src/modules/identity/card.ts";
import { GROUPS, redCellsAllowed } from "../src/modules/blood/groups.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  admitPatient,
  importCatalogs,
  makeCaller,
  newPatient,
  type Caller,
} from "./support/scenario.ts";

/**
 * P4-05 : banque du sang. Toutes les valeurs médicales de ce fichier (durées, délais, examens, tables du plasma et des plaquettes)
 * sont FICTIVES : elles ne servent qu'aux essais. Chaque interdit est essayé par l'API, puis directement dans la base.
 */
let db: TestDatabase;
let t: TestApp;
let call: Caller;
const B = "/api/blood";
const today = localDate(new Date());
const VALID = { validatedBy: "Responsable fictif", validatedOn: today };
const RULES = {
  crossmatchValidHours: 5,
  startWithinMinutes: 17,
  returnWithinMinutes: 11,
  emergencyUnknownGroup: null as boolean | null,
  ...VALID,
};
type Res = Awaited<ReturnType<Caller>>;
type Method = "GET" | "POST" | "PUT" | "DELETE";
const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, res.raw);
  return res.body;
};
const refused = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, res.raw);
  assert.equal(res.body.error.code, code, res.raw);
};
const as =
  (role: Role, sub?: string) =>
  (method: Method, path: string, body?: unknown): Promise<Res> =>
    call(role, method, `${B}${path}`, body, sub);
const admin = as("admin");
const lab = as("lab", "labo-1");
const bio = as("biologist", "bio-1");
const doctor = as("doctor", "dr-1");
const nurse = as("nurse", "inf-1");
const nurse2 = as("nurse", "inf-2");
/** Refus de la base elle-même : écriture directe, sans passer par l'API, avec le rôle de l'application. */
const dbRefuses = async (code: string, sql: string, values: unknown[] = []) =>
  assert.rejects(db.app.query(sql, values), (e: { code?: string; detail?: string }) => {
    assert.equal(e.code, "CH409", String(e));
    assert.equal(e.detail, code);
    return true;
  });
const now = () => new Date().toISOString();

let n = 0;
const next = () => (n += 1);
interface Unit {
  id: string;
  number: string;
  donationNumber: string;
}
const label = (over: object = {}) => {
  const k = next();
  return {
    number: `P-${k}`,
    donationNumber: `DON-${k}`,
    source: "Don sur place (fictif)",
    productCode: "CGR",
    bloodGroup: "O-",
    collectedOn: today,
    expiresOn: addDays(today, 10),
    ...over,
  };
};
const receive = async (over: object = {}): Promise<Unit> =>
  ok(await lab("POST", "/units", label(over)), 201);
async function qualified(over: object = {}): Promise<Unit> {
  const u = await receive(over);
  ok(
    await lab("POST", "/donation-tests", {
      donationNumber: u.donationNumber,
      testCode: "EXAM-X",
      result: "compliant",
    }),
    201,
  );
  ok(await bio("POST", `/units/${u.id}/qualify`));
  return u;
}
interface Person {
  id: string;
  identifier: string;
}
const determine = (who: typeof lab, p: Person, bloodGroup: string, sampleRef = `T${next()}`) =>
  who("POST", `/patients/${p.id}/groups`, { bloodGroup, sampleRef });
async function patient(group?: string): Promise<Person> {
  const p = await newPatient(call, "Sang");
  if (group) {
    ok(await determine(lab, p, group), 201);
    ok(await determine(bio, p, group), 201);
  }
  return p;
}
const ASK = {
  productCode: "CGR",
  quantity: 2,
  urgency: "urgent",
  indication: "Indication fictive",
  departmentCode: "HOSP",
};
const VITAL = { urgency: "vital", vitalReason: "Hémorragie fictive, aucun délai possible" };
const ask = async (p: Person, over: object = {}): Promise<{ id: string; number: string }> =>
  ok(await doctor("POST", `/patients/${p.id}/requests`, { ...ASK, ...over }), 201);
const reserve = (r: { id: string }, u: { id: string }) =>
  lab("POST", `/requests/${r.id}/units`, { unitId: u.id });
const cross = (r: { id: string }, u: { id: string }, result = "compatible", performedAt = now()) =>
  lab("POST", `/requests/${r.id}/crossmatches`, {
    unitId: u.id,
    result,
    sampleRef: `T${next()}`,
    performedAt,
  });
const issue = (r: { id: string }, u: { id: string }) =>
  lab("POST", `/requests/${r.id}/units/${u.id}/issue`, { issuedTo: "Agent fictif" });
const scan = (p: Person, u: { number: string }) => ({
  card: cardPayload(p.identifier),
  unitNumber: u.number,
});
/** Patient O+, une demande, une poche O− délivrée. */
async function issued(over: object = {}) {
  const p = await patient("O+");
  const r = await ask(p, over);
  const u = await qualified();
  ok(await reserve(r, u), 201);
  ok(await cross(r, u), 201);
  ok(await issue(r, u));
  return { p, r, u };
}
async function running(over: object = {}) {
  const x = await issued(over);
  const { id } = ok(await nurse("POST", "/bedside/check", scan(x.p, x.u)), 201);
  ok(await nurse2("POST", `/transfusions/${id}/confirm`, scan(x.p, x.u)));
  return { ...x, id: id as string };
}
const statusOf = async (u: { id: string }) =>
  (await db.owner.query("select status from blood.units where id = $1", [u.id])).rows[0].status;
/** Change une date passée sans attendre : le propriétaire lève un instant les garde-fous. */
async function rewind(sql: string, values: unknown[]) {
  const c = await db.owner.connect();
  try {
    await c.query("begin");
    await c.query("alter table blood.units disable trigger units_guard");
    await c.query("alter table blood.crossmatches disable trigger crossmatches_guard");
    await c.query(sql, values);
    await c.query("alter table blood.units enable trigger units_guard");
    await c.query("alter table blood.crossmatches enable trigger crossmatches_guard");
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
});
after(async () => {
  await t.close();
  await db.drop();
});

/* ------------------------------------------------------------------ mise en service */

test("livrée éteinte et sans aucune valeur médicale : tout travail est refusé, par l'API et par la base", async () => {
  const s = ok(await admin("GET", "/settings"));
  assert.equal(s.enabled, false);
  assert.deepEqual(s.missing.required, [
    "crossmatchValidHours",
    "startWithinMinutes",
    "products",
    "screening",
  ]);
  assert.deepEqual(s.missing.optional, [
    "returnWithinMinutes",
    "emergencyUnknownGroup",
    "compatibility.plasma",
    "compatibility.platelets",
  ]);
  assert.deepEqual(s.screening, []);
  for (const p of s.products) assert.equal(p.shelfLifeDays ?? p.storage ?? p.validatedBy, null);
  const p = await newPatient(call, "Eteint");
  refused(await lab("POST", "/units", label()), 409, "module_off");
  refused(await determine(lab, p, "O+"), 409, "module_off");
  refused(await doctor("POST", `/patients/${p.id}/requests`, ASK), 409, "module_off");
  await dbRefuses(
    "module_off",
    `insert into blood.patient_groups (patient_id, blood_group, sample_ref, determined_by) values ($1, 'O+', 'X', 'x')`,
    [p.id],
  );
  await dbRefuses(
    "module_off",
    `insert into blood.units (number, donation_number, source, product_code, blood_group, collected_on, expires_on, received_by)
     values ('X-1', 'X-1', 'x', 'CGR', 'O+', current_date, current_date, 'x')`,
  );
  await assert.rejects(db.app.query("update blood.settings set enabled = true"), /settings_ready/);
});

test("mise en service : réglages complets et validés par une personne nommée, sinon refus", async () => {
  const on = { enabled: true, ...VALID };
  refused(await admin("POST", "/service", on), 409, "settings_incomplete");
  refused(await admin("POST", "/service", { enabled: true }), 400, "validation_error");
  refused(await admin("PUT", "/settings", { ...RULES, validatedBy: "" }), 400, "validation_error");
  ok(await admin("PUT", "/settings", RULES));
  const product = {
    labelFr: "Concentré de globules rouges",
    labelAr: "كريات",
    component: "red_cells",
    shelfLifeDays: 23,
    storage: "Consigne fictive",
  };
  refused(await admin("PUT", "/products/CGR", product), 400, "validation_error");
  ok(await admin("PUT", "/products/CGR", { ...product, ...VALID }));
  refused(
    await admin("PUT", "/products/CGR", { ...product, component: "plasma", ...VALID }),
    409,
    "component_fixed",
  );
  const missing = await admin("POST", "/service", on);
  refused(missing, 409, "settings_incomplete");
  assert.deepEqual(missing.body.error.details.missing, ["screening"]);
  ok(
    await admin("PUT", "/screening/EXAM-X", { labelFr: "Examen fictif", labelAr: "فحص", ...VALID }),
  );
  const live = ok(await admin("POST", "/service", on));
  assert.equal(live.enabled, true);
  assert.equal(live.settings.serviceValidatedBy, VALID.validatedBy);
  refused(await admin("POST", "/service", on), 409, "nothing_changed");
  refused(
    await admin("PUT", "/settings", { ...RULES, crossmatchValidHours: null }),
    409,
    "setting_required",
  );
  const trace = await db.owner.query(
    "select action from audit.log where entity_type = 'blood_setting' order by id",
  );
  assert.deepEqual(
    trace.rows.map((r) => r.action),
    ["blood.settings", "blood.product", "blood.screening", "blood.service.on"],
  );
});

test("droits : chaque route refuse les rôles qui n'ont pas à l'utiliser", async () => {
  const id = randomUUID();
  const by: Record<string, { roles: Role[]; routes: [Method, string][] }> = {
    read: {
      roles: ["doctor", "nurse", "lab", "biologist"],
      routes: [
        ["GET", "/requests"],
        ["GET", `/requests/${id}`],
        ["GET", `/patients/${id}`],
        ["GET", "/trace?q=ABC"],
      ],
    },
    work: {
      roles: ["lab", "biologist"],
      routes: [
        ["GET", "/units"],
        ["POST", "/units"],
        ["PUT", `/units/${id}`],
        ["POST", `/units/${id}/discard`],
        ["POST", `/units/${id}/return`],
        ["POST", "/donation-tests"],
        ["GET", "/recalls"],
        ["POST", "/recalls"],
        ["POST", `/patients/${id}/groups`],
        ["GET", `/requests/${id}/candidates`],
        ["POST", `/requests/${id}/units`],
        ["POST", `/requests/${id}/units/${id}/release`],
        ["POST", `/requests/${id}/units/${id}/issue`],
        ["POST", `/requests/${id}/crossmatches`],
      ],
    },
    release: {
      roles: ["biologist"],
      routes: [
        ["POST", `/units/${id}/qualify`],
        ["POST", `/donation-tests/${id}/void`],
        ["POST", `/recalls/${id}/close`],
        ["POST", `/groups/${id}/void`],
        ["POST", `/requests/${id}/unblock`],
        ["POST", `/crossmatches/${id}/void`],
      ],
    },
    prescribe: {
      roles: ["doctor"],
      routes: [
        ["POST", `/patients/${id}/requests`],
        ["POST", `/requests/${id}/vital`],
        ["POST", `/requests/${id}/cancel`],
      ],
    },
    transfuse: {
      roles: ["doctor", "nurse"],
      routes: [
        ["GET", "/bedside"],
        ["POST", "/bedside/check"],
        ["POST", `/transfusions/${id}/confirm`],
        ["POST", `/transfusions/${id}/cancel`],
        ["POST", `/transfusions/${id}/notes`],
        ["POST", `/transfusions/${id}/end`],
        ["POST", `/transfusions/${id}/reactions`],
      ],
    },
    configure: {
      roles: ["admin"],
      routes: [
        ["PUT", "/settings"],
        ["POST", "/service"],
        ["PUT", "/products/CGR"],
        ["PUT", "/screening/EXAM-X"],
        ["PUT", "/compatibility/plasma"],
        ["DELETE", "/compatibility/plasma"],
      ],
    },
  };
  for (const { roles, routes } of Object.values(by))
    for (const role of ROLES)
      for (const [method, path] of routes) {
        // La table du plasma se retire vraiment : inutile de la vider ici avec le bon rôle.
        if (roles.includes(role) && method === "DELETE") continue;
        const res = await call(role, method, `${B}${path}`, method === "GET" ? undefined : {});
        if (roles.includes(role)) assert.notEqual(res.status, 403, `${role} ${method} ${path}`);
        else refused(res, 403, "forbidden");
      }
  const seen = ["doctor", "nurse", "lab", "biologist", "admin"];
  for (const role of ROLES)
    assert.equal(
      (await call(role, "GET", `${B}/settings`)).status,
      seen.includes(role) ? 200 : 403,
      role,
    );
});

/* ------------------------------------------------------------------ poches */

test("réception : étiquette contrôlée, numéro unique, deux poches d'un même don concordantes, correction en quarantaine", async () => {
  const u = await receive({ number: " p 77 ", bloodGroup: "A+" });
  assert.equal(u.number, "P77");
  refused(await lab("POST", "/units", label({ number: "P77" })), 409, "unit_number_taken");
  refused(await lab("POST", "/units", label({ productCode: "RIEN" })), 404, "not_found");
  refused(await lab("POST", "/units", label({ productCode: "PLASMA" })), 409, "shelf_life_missing");
  refused(
    await lab("POST", "/units", label({ expiresOn: addDays(today, 24) })),
    409,
    "expiry_too_late",
  );
  refused(
    await lab(
      "POST",
      "/units",
      label({ collectedOn: addDays(today, -9), expiresOn: addDays(today, -1) }),
    ),
    409,
    "unit_expired",
  );
  refused(
    await lab("POST", "/units", label({ collectedOn: addDays(today, 1) })),
    400,
    "validation_error",
  );
  refused(
    await lab("POST", "/units", label({ donationNumber: u.donationNumber, bloodGroup: "B+" })),
    409,
    "donation_mismatch",
  );
  const fixed = label({ number: "P78", donationNumber: u.donationNumber, bloodGroup: "A-" });
  ok(await lab("PUT", `/units/${u.id}`, fixed));
  refused(await lab("PUT", `/units/${u.id}`, fixed), 409, "nothing_changed");
  refused(await lab("PUT", `/units/${randomUUID()}`, fixed), 404, "not_found");
  const other = await qualified();
  refused(await lab("PUT", `/units/${other.id}`, label()), 409, "label_locked");
  await assert.rejects(
    db.app.query("update blood.units set blood_group = 'AB+' where id = $1", [other.id]),
    /ne se modifie plus/,
  );
  await assert.rejects(
    db.owner.query("delete from blood.units where id = $1", [u.id]),
    /ne se modifie ni ne se supprime/,
  );
  assert.deepEqual(
    ok(await lab("GET", "/units?state=quarantine"))
      .units.filter((x: Unit) => x.id === u.id)
      .map((x: { why: { code: string } }) => x.why.code),
    ["screening_incomplete"],
  );
});

test("sortie de quarantaine : tous les examens conformes, sinon refus de l'API et de la base", async () => {
  const u = await receive();
  const release = "update blood.units set status = 'available' where id = $1";
  refused(await bio("POST", `/units/${u.id}/qualify`), 409, "screening_incomplete");
  await dbRefuses("screening_incomplete", release, [u.id]);
  const result = (r: string, donationNumber = u.donationNumber, testCode = "EXAM-X") =>
    lab("POST", "/donation-tests", { donationNumber, testCode, result: r });
  refused(await result("compliant", "DON-INCONNU"), 404, "not_found");
  refused(await result("compliant", u.donationNumber, "AUTRE"), 404, "not_found");
  const bad = ok(await result("non_compliant"), 201);
  refused(await result("compliant"), 409, "result_exists");
  refused(await bio("POST", `/units/${u.id}/qualify`), 409, "screening_non_compliant");
  await dbRefuses("screening_non_compliant", release, [u.id]);
  const why = { reason: "Tube confondu (essai)" };
  ok(await bio("POST", `/donation-tests/${bad.id}/void`, why));
  refused(await bio("POST", `/donation-tests/${bad.id}/void`, why), 409, "already_voided");
  refused(await bio("POST", `/donation-tests/${randomUUID()}/void`, why), 404, "not_found");
  const good = ok(await result("compliant"), 201);
  ok(await bio("POST", `/units/${u.id}/qualify`));
  refused(await bio("POST", `/units/${u.id}/qualify`), 409, "not_in_quarantine");
  refused(await bio("POST", `/units/${randomUUID()}/qualify`), 404, "not_found");
  // Le résultat qui l'avait libérée est annulé : elle retourne en quarantaine.
  ok(await bio("POST", `/donation-tests/${good.id}/void`, why));
  assert.equal(await statusOf(u), "quarantine");
  // Liste des examens retirée : aucune poche ne sort plus.
  await db.owner.query("update blood.screening_tests set active = false");
  refused(await bio("POST", `/units/${u.id}/qualify`), 409, "screening_list_missing");
  await dbRefuses("screening_list_missing", release, [u.id]);
  await db.owner.query("update blood.screening_tests set active = true");
});

/* ------------------------------------------------------------------ groupe du patient */

test("groupe du patient : deux personnes, deux prélèvements, concordants ; la première valeur reste cachée", async () => {
  const p = await newPatient(call, "Groupe");
  const group = async () => ok(await lab("GET", `/patients/${p.id}`));
  assert.equal((await group()).group.status, "none");
  ok(await determine(lab, p, "A+", "tube 1"), 201);
  const half = await group();
  assert.equal(half.group.status, "partial");
  assert.equal(half.determinations[0].bloodGroup, null);
  refused(await determine(lab, p, "A+", "TUBE2"), 409, "same_person");
  refused(await determine(bio, p, "A+", "TUBE1"), 409, "same_sample");
  await dbRefuses(
    "same_person",
    `insert into blood.patient_groups (patient_id, blood_group, sample_ref, determined_by) values ($1, 'A+', 'T9', 'labo-1')`,
    [p.id],
  );
  const second = ok(await determine(bio, p, "A-", "TUBE2"), 201);
  assert.equal(second.status, "discordant");
  assert.equal(second.bloodGroup, null);
  const r = await ask(p);
  const u = await qualified();
  refused(await reserve(r, u), 409, "group_discordant");
  await dbRefuses(
    "group_discordant",
    "update blood.units set status = 'reserved', request_id = $2 where id = $1",
    [u.id, r.id],
  );
  const why = { reason: "Prélèvement confondu (essai)" };
  ok(await bio("POST", `/groups/${second.id}/void`, why));
  refused(await bio("POST", `/groups/${second.id}/void`, why), 409, "already_voided");
  refused(await bio("POST", `/groups/${randomUUID()}/void`, why), 404, "not_found");
  refused(await reserve(r, u), 409, "group_not_confirmed");
  await dbRefuses(
    "group_not_confirmed",
    "update blood.units set status = 'reserved', request_id = $2 where id = $1",
    [u.id, r.id],
  );
  const third = ok(await determine(bio, p, "A+", "TUBE3"), 201);
  assert.deepEqual([third.status, third.bloodGroup], ["confirmed", "A+"]);
  ok(await reserve(r, u), 201);
  refused(await determine(lab, { id: randomUUID(), identifier: "" }, "A+"), 404, "not_found");
  await assert.rejects(
    db.app.query("update blood.patient_groups set blood_group = 'B+' where patient_id = $1", [
      p.id,
    ]),
    /ne se réécrit pas/,
  );
});

test("fusion : deux dossiers aux groupes différents sont refusés ; aux groupes égaux, l'histoire se rejoint", async () => {
  const a = await patient("A+");
  const b = await patient("B+");
  const merge = (survivorId: string, mergedId: string) =>
    call("admin", "POST", "/api/patients/merge", {
      survivorId,
      mergedId,
      reason: "Doublon d'essai",
    });
  refused(await merge(a.id, b.id), 409, "blood_groups_differ");
  await dbRefuses(
    "blood_groups_differ",
    "update identity.patients set status = 'merged', merged_into = $1 where id = $2",
    [a.id, b.id],
  );
  // Une seule détermination contraire suffit : le doute profite au patient.
  const half = await newPatient(call, "Demi");
  ok(await determine(lab, half, "O+"), 201);
  refused(await merge(a.id, half.id), 409, "blood_groups_differ");
  // Dossier provisoire d'un inconnu, rattaché au mauvais patient : même refus.
  const unknown = ok(
    await call("reception", "POST", "/api/patients/provisional", { sex: "male" }),
    201,
  );
  ok(await determine(lab, unknown, "O+"), 201);
  refused(
    await call("reception", "POST", `/api/patients/${unknown.id}/link`, { patientId: a.id }),
    409,
    "blood_groups_differ",
  );
  // Fusion faite avant que la base ne tienne la règle : le groupe devient discordant, aucune poche ne sort.
  const c = await patient("O-");
  await db.owner.query("alter table identity.patients disable trigger patients_blood_guard");
  ok(await merge(a.id, c.id));
  await db.owner.query("alter table identity.patients enable trigger patients_blood_guard");
  assert.equal(ok(await lab("GET", `/patients/${a.id}`)).group.status, "discordant");
  // Groupes égaux : une détermination dans chaque dossier, deux personnes, deux prélèvements.
  const d = await newPatient(call, "Moitie");
  const e = await newPatient(call, "Moitie");
  ok(await determine(lab, d, "AB-"), 201);
  ok(await determine(bio, e, "AB-"), 201);
  ok(await merge(d.id, e.id));
  const joined = ok(await lab("GET", `/patients/${e.id}`));
  assert.equal(joined.patient.id, d.id);
  assert.deepEqual(joined.group, { status: "confirmed", bloodGroup: "AB-" });
  refused(await determine(lab, d, "AB-"), 409, "same_person");
  refused(await determine(lab, e, "AB-"), 409, "patient_merged");
});

test("fusion pendant une demande : la carte de l'ancien dossier et celle du nouveau servent le même patient", async () => {
  const { p, u } = await issued();
  const kept = await newPatient(call, "Garde");
  ok(
    await call("admin", "POST", "/api/patients/merge", {
      survivorId: kept.id,
      mergedId: p.id,
      reason: "Doublon d'essai",
    }),
  );
  const { id } = ok(await nurse("POST", "/bedside/check", scan(kept, u)), 201);
  ok(await nurse2("POST", `/transfusions/${id}/confirm`, scan(p, u)));
  assert.equal(ok(await nurse("GET", `/patients/${kept.id}`)).transfusions.length, 1);
});

/* ------------------------------------------------------------------ compatibilité */

/** Table écrite à la main, à part du code : pour chaque patient, les poches de globules rouges qu'il peut recevoir. */
const RECEIVES: Record<string, string[]> = {
  "O-": ["O-"],
  "O+": ["O-", "O+"],
  "A-": ["O-", "A-"],
  "A+": ["O-", "O+", "A-", "A+"],
  "B-": ["O-", "B-"],
  "B+": ["O-", "O+", "B-", "B+"],
  "AB-": ["O-", "A-", "B-", "AB-"],
  "AB+": ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"],
};
test("globules rouges : les 64 combinaisons ABO et Rhésus, dans le code, dans la base et par l'API", async () => {
  let tried = 0;
  const units = new Map<string, Unit>();
  for (const donor of GROUPS) units.set(donor, await qualified({ bloodGroup: donor }));
  for (const recipient of GROUPS) {
    const p = await patient(recipient);
    const r = await ask(p);
    for (const donor of GROUPS) {
      const allowed = RECEIVES[recipient]?.includes(donor) ?? false;
      const where = `poche ${donor} pour patient ${recipient}`;
      assert.equal(redCellsAllowed(donor, recipient), allowed, where);
      const sql = await db.app.query("select blood.allowed('red_cells', $1, $2) as ok", [
        donor,
        recipient,
      ]);
      assert.equal(sql.rows[0].ok, allowed, where);
      const u = units.get(donor) as Unit;
      const res = await reserve(r, u);
      if (allowed) {
        ok(res, 201);
        ok(
          await lab("POST", `/requests/${r.id}/units/${u.id}/release`, {
            reason: "Fin de l'essai",
          }),
        );
      } else {
        refused(res, 409, "group_incompatible");
        await dbRefuses(
          "group_incompatible",
          "update blood.units set status = 'reserved', request_id = $2 where id = $1",
          [u.id, r.id],
        );
      }
      tried += 1;
    }
  }
  assert.equal(tried, 64);
});

test("plasma et plaquettes : rien ne sort sans table validée ; ensuite, la table seule décide", async () => {
  ok(
    await admin("PUT", "/products/PLASMA", {
      labelFr: "Plasma",
      labelAr: "بلازما",
      component: "plasma",
      shelfLifeDays: 40,
      ...VALID,
    }),
  );
  const p = await patient("A+");
  const r = await ask(p, { productCode: "PLASMA" });
  const u = await qualified({ productCode: "PLASMA", bloodGroup: "A+" });
  const other = await qualified({ productCode: "PLASMA", bloodGroup: "O+" });
  refused(await reserve(r, u), 409, "compatibility_not_validated");
  await dbRefuses(
    "compatibility_not_validated",
    "update blood.units set status = 'reserved', request_id = $2 where id = $1",
    [u.id, r.id],
  );
  // Table FICTIVE : chaque groupe ne va qu'à lui-même.
  const allowed = Object.fromEntries(GROUPS.map((g) => [g, [g]]));
  refused(
    await admin("PUT", "/compatibility/red_cells", { allowed, ...VALID }),
    400,
    "validation_error",
  );
  refused(await admin("PUT", "/compatibility/plasma", { allowed }), 400, "validation_error");
  const s = ok(await admin("PUT", "/compatibility/plasma", { allowed, ...VALID }));
  assert.deepEqual(s.compatibility.plasma.allowed["A+"], ["A+"]);
  assert.equal(s.compatibility.platelets, null);
  refused(await reserve(r, other), 409, "group_incompatible");
  const offered = ok(await lab("GET", `/requests/${r.id}/candidates`));
  assert.deepEqual(
    offered.units.map((x: Unit) => x.number),
    [u.number],
  );
  assert.deepEqual(
    offered.excluded.map((x: { code: string; count: number }) => [x.code, x.count]),
    [["group_incompatible", 1]],
  );
  const gone = ok(await admin("DELETE", "/compatibility/plasma"));
  assert.equal(gone.compatibility.plasma, null);
  refused(await reserve(r, u), 409, "compatibility_not_validated");
  refused(await lab("GET", `/requests/${randomUUID()}/candidates`), 404, "not_found");
});

/* ------------------------------------------------------------------ demande, réservation, délivrance */

test("demande : patient, service, produit et séjour vérifiés ; annulation qui libère les poches", async () => {
  const p = await patient("O+");
  const q = await newPatient(call, "Autre");
  const send = (over: object, id = p.id) =>
    doctor("POST", `/patients/${id}/requests`, { ...ASK, ...over });
  refused(await send({}, randomUUID()), 404, "not_found");
  refused(await send({ productCode: "RIEN" }), 404, "not_found");
  refused(await send({ quantity: 0 }), 400, "validation_error");
  refused(await send({ urgency: "vital" }), 400, "validation_error");
  refused(await send({ vitalReason: "Raison sans urgence vitale" }), 400, "validation_error");
  refused(await send({ stayId: randomUUID() }), 404, "not_found");
  const adm = await admitPatient(call, q.id);
  const stay = ok(
    await call("doctor", "POST", "/api/stays", {
      patientId: q.id,
      encounterId: adm.encounter.id,
      items: [{ actCode: "HOSP-1J", quantity: 1 }],
    }),
    201,
  );
  refused(await send({ stayId: stay.id }), 409, "stay_mismatch");
  ok(await send({ stayId: stay.id }, q.id), 201);
  await db.owner.query("update blood.products set active = false where code = 'PLAQ'");
  refused(await send({ productCode: "PLAQ" }), 409, "product_inactive");
  await db.owner.query("update blood.products set active = true where code = 'PLAQ'");

  const r = await ask(p);
  const u = await qualified();
  ok(await reserve(r, u), 201);
  const why = { reason: "Le patient va mieux (essai)" };
  ok(await doctor("POST", `/requests/${r.id}/cancel`, why));
  assert.equal(await statusOf(u), "available");
  refused(await doctor("POST", `/requests/${r.id}/cancel`, why), 409, "request_cancelled");
  refused(await doctor("POST", `/requests/${randomUUID()}/cancel`, why), 404, "not_found");
  refused(await reserve(r, u), 409, "request_cancelled");
  refused(
    await doctor("POST", `/requests/${r.id}/vital`, { vitalReason: VITAL.vitalReason }),
    409,
    "request_cancelled",
  );
  const out = await issued();
  refused(await doctor("POST", `/requests/${out.r.id}/cancel`, why), 409, "units_out");
  // Une poche transfusée, l'autre n'est plus utile : la demande s'arrête, la transfusion reste au dossier et une réaction la bloque.
  const half = await running();
  ok(await doctor("POST", `/requests/${half.r.id}/cancel`, why));
  assert.equal(await statusOf(half.u), "transfused");
  ok(
    await nurse("POST", `/transfusions/${half.id}/reactions`, {
      noticedAt: now(),
      signs: ["rash"],
      severity: "minor",
      stopped: true,
    }),
    201,
  );
  assert.equal(ok(await lab("GET", `/requests/${half.r.id}`)).status, "blocked");
  const list = ok(await lab("GET", "/requests"));
  assert.equal(
    list.requests.some((x: { id: string }) => x.id === r.id),
    false,
  );
  assert.equal(
    ok(await lab("GET", "/requests?state=all")).requests.some((x: { id: string }) => x.id === r.id),
    true,
  );
  refused(await lab("GET", `/requests/${randomUUID()}`), 404, "not_found");
});

test("réservation : poche non qualifiée, périmée, d'un autre produit, prise par un autre, ou en trop", async () => {
  const p = await patient("O+");
  const r = await ask(p, { quantity: 1 });
  const raw = "update blood.units set status = 'reserved', request_id = $2 where id = $1";
  const quarantine = await receive();
  refused(await reserve(r, quarantine), 409, "unit_not_qualified");
  await dbRefuses("bad_step", raw, [quarantine.id, r.id]);
  const old = await qualified({ collectedOn: addDays(today, -5) });
  await rewind("update blood.units set expires_on = $2 where id = $1", [
    old.id,
    addDays(today, -1),
  ]);
  refused(await reserve(r, old), 409, "unit_expired");
  await dbRefuses("unit_expired", raw, [old.id, r.id]);
  // Le dernier jour compte encore.
  const last = await qualified({ expiresOn: today });
  ok(await reserve(r, last), 201);
  refused(await reserve(r, last), 409, "already_reserved");
  const extra = await qualified();
  refused(await reserve(r, extra), 409, "request_served");
  await dbRefuses("request_served", raw, [extra.id, r.id]);
  const other = await ask(await patient("O+"));
  refused(await reserve(other, last), 409, "unit_taken");
  await dbRefuses("unit_taken", raw, [last.id, other.id]);
  const plasma = await qualified({ productCode: "PLASMA", bloodGroup: "O+" });
  refused(await reserve(other, plasma), 409, "product_mismatch");
  await dbRefuses("product_mismatch", raw, [plasma.id, other.id]);
  refused(await reserve(other, { id: randomUUID() }), 404, "not_found");
  refused(await reserve({ id: randomUUID() }, extra), 404, "not_found");
  const why = { reason: "Finalement non (essai)" };
  const release = (rr: { id: string }, uu: Unit) =>
    lab("POST", `/requests/${rr.id}/units/${uu.id}/release`, why);
  refused(await release(other, last), 409, "unit_not_reserved");
  ok(await release(r, last));
  const out = await issued();
  refused(await release(out.r, out.u), 409, "unit_already_out");
});

test("deux demandes au même instant pour la même poche : une seule l'obtient (API, puis base)", async () => {
  const requests = await Promise.all(
    [1, 2, 3, 4, 5].map(async () => ask(await patient("O+"), { quantity: 1 })),
  );
  const u = await qualified();
  const answers = await Promise.all(requests.map((r) => reserve(r, u)));
  assert.equal(answers.filter((a) => a.status === 201).length, 1);
  for (const a of answers.filter((x) => x.status !== 201)) refused(a, 409, "unit_taken");
  const v = await qualified();
  const raw = await Promise.allSettled(
    requests
      .slice(0, 5)
      .filter((_, i) => answers[i]?.status !== 201)
      .map((r) =>
        db.app.query("update blood.units set status = 'reserved', request_id = $2 where id = $1", [
          v.id,
          r.id,
        ]),
      ),
  );
  assert.equal(raw.filter((x) => x.status === "fulfilled").length, 1);
  for (const x of raw)
    if (x.status === "rejected")
      assert.equal((x.reason as { detail?: string }).detail, "unit_taken");
  // Dernière place d'une demande : deux poches différentes au même instant, une seule passe.
  const one = await ask(await patient("O+"), { quantity: 1 });
  const pair = [await qualified(), await qualified()];
  const both = await Promise.all(pair.map((x) => reserve(one, x)));
  assert.deepEqual(both.map((x) => x.status).sort(), [201, 409]);
  refused(both.find((x) => x.status === 409) as Res, 409, "request_served");
});

test("délivrance : épreuve absente, périmée, annulée ou incompatible ; la même poche ne sort qu'une fois", async () => {
  const p = await patient("O+");
  const r = await ask(p, { quantity: 3 });
  const u = await qualified();
  const raw = "update blood.units set status = 'issued', issued_by = 'x' where id = $1";
  refused(await issue(r, u), 409, "unit_not_reserved");
  refused(await cross(r, u), 409, "unit_not_reserved");
  ok(await reserve(r, u), 201);
  refused(await issue(r, u), 409, "crossmatch_missing");
  await dbRefuses("crossmatch_missing", raw, [u.id]);
  refused(
    await cross(r, u, "compatible", addDays(today, 2) + "T00:00:00Z"),
    400,
    "validation_error",
  );
  const first = ok(await cross(r, u), 201);
  await rewind(
    "update blood.crossmatches set performed_at = now() - interval '5 hours 1 second', recorded_at = now() where id = $1",
    [first.id],
  );
  refused(await issue(r, u), 409, "crossmatch_expired");
  await dbRefuses("crossmatch_expired", raw, [u.id]);
  const second = ok(await cross(r, u), 201);
  ok(await bio("POST", `/crossmatches/${second.id}/void`, { reason: "Tube confondu (essai)" }));
  refused(
    await bio("POST", `/crossmatches/${second.id}/void`, { reason: "Tube confondu (essai)" }),
    409,
    "already_voided",
  );
  refused(
    await bio("POST", `/crossmatches/${randomUUID()}/void`, { reason: "Tube confondu (essai)" }),
    404,
    "not_found",
  );
  refused(await issue(r, u), 409, "crossmatch_expired");
  // Durée de validité non réglée : l'action bloque et le dit. (Le module actif l'exige : on simule un réglage vidé.)
  await db.owner.query("alter table blood.settings drop constraint settings_ready");
  await db.owner.query("update blood.settings set crossmatch_valid_hours = null");
  refused(await issue(r, u), 409, "crossmatch_validity_missing");
  await dbRefuses("crossmatch_validity_missing", raw, [u.id]);
  await db.owner.query("update blood.settings set crossmatch_valid_hours = 5");
  await db.owner
    .query(`alter table blood.settings add constraint settings_ready check (not enabled or (service_validated_by is not null
    and service_validated_on is not null and crossmatch_valid_hours is not null and start_within_minutes is not null and validated_by is not null))`);

  ok(await cross(r, u), 201);
  const twice = await Promise.all([issue(r, u), issue(r, u)]);
  assert.deepEqual(twice.map((x) => x.status).sort(), [200, 409]);
  refused(twice.find((x) => x.status === 409) as Res, 409, "unit_not_reserved");

  // Incompatible : la poche quitte la demande et ne peut plus revenir à ce patient, même dans une autre demande.
  const v = await qualified();
  ok(await reserve(r, v), 201);
  ok(await cross(r, v, "incompatible"), 201);
  assert.equal(await statusOf(v), "available");
  refused(await reserve(r, v), 409, "crossmatch_incompatible");
  const again = await ask(p, VITAL);
  refused(await reserve(again, v), 409, "crossmatch_incompatible");
  await dbRefuses(
    "crossmatch_incompatible",
    "update blood.units set status = 'reserved', request_id = $2 where id = $1",
    [v.id, again.id],
  );
  ok(await reserve(await ask(await patient("O+")), v), 201);

  // Épreuve d'une AUTRE demande : elle ne vaut pas pour celle-ci.
  await assert.rejects(
    db.app.query(
      `insert into blood.crossmatches (request_id, unit_id, result, sample_ref, performed_at, recorded_by) values ($1, $2, 'compatible', 'X', now(), 'x')`,
      [r.id, v.id],
    ),
    /n'est pas réservée/,
  );
});

test("le groupe est contrôlé de nouveau à la délivrance et au lit, pas seulement à la réservation", async () => {
  const p = await patient("O+");
  const r = await ask(p);
  const u = await qualified();
  ok(await reserve(r, u), 201);
  ok(await cross(r, u), 201);
  const { determinations } = ok(await lab("GET", `/patients/${p.id}`));
  ok(
    await bio("POST", `/groups/${determinations[1].id}/void`, { reason: "Tube confondu (essai)" }),
  );
  refused(await issue(r, u), 409, "group_not_confirmed");
  await dbRefuses(
    "group_not_confirmed",
    "update blood.units set status = 'issued', issued_by = 'x' where id = $1",
    [u.id],
  );
});

/* ------------------------------------------------------------------ urgence vitale */

test("urgence vitale : l'épreuve seule est levée, avec un motif, tracée et comptée au tableau de bord", async () => {
  const count = async () =>
    ok(await call("direction", "GET", "/api/dashboard")).blood.issuedWithoutCrossmatch as number;
  const before = await count();
  const p = await patient("O+");
  const r = await ask(p);
  const u = await qualified();
  ok(await reserve(r, u), 201);
  refused(await issue(r, u), 409, "crossmatch_missing");
  refused(
    await doctor("POST", `/requests/${r.id}/vital`, { vitalReason: "vite" }),
    400,
    "validation_error",
  );
  const why = { vitalReason: VITAL.vitalReason };
  refused(await doctor("POST", `/requests/${randomUUID()}/vital`, why), 404, "not_found");
  ok(await doctor("POST", `/requests/${r.id}/vital`, why));
  refused(await doctor("POST", `/requests/${r.id}/vital`, why), 409, "already_vital");
  assert.equal(ok(await issue(r, u)).withoutCrossmatch, true);
  assert.equal(await count(), before + 1);
  const detail = ok(await lab("GET", `/requests/${r.id}`));
  assert.equal(detail.vitalReason, VITAL.vitalReason);
  assert.equal(detail.units[0].issuedWithoutCrossmatch, true);
  assert.equal(
    detail.events.some((e: { kind: string }) => e.kind === "issued_without_crossmatch"),
    true,
  );
  const trace = await db.owner.query(
    "select actor_id from audit.log where action = 'blood.request.vital' and entity_id = $1",
    [r.id],
  );
  assert.deepEqual(trace.rows, [{ actor_id: "dr-1" }]);
  // Le reste tient toujours : groupe incompatible, et deux personnes au lit.
  refused(await reserve(r, await qualified({ bloodGroup: "A+" })), 409, "group_incompatible");
  const { id } = ok(await nurse("POST", "/bedside/check", scan(p, u)), 201);
  refused(await nurse("POST", `/transfusions/${id}/confirm`, scan(p, u)), 409, "same_person");
  // Épreuve faite après coup, incompatible : la demande se bloque et la poche ne passe plus.
  ok(await cross(r, u, "incompatible"), 201);
  assert.equal(ok(await lab("GET", `/requests/${r.id}`)).status, "blocked");
  refused(await nurse2("POST", `/transfusions/${id}/confirm`, scan(p, u)), 409, "request_blocked");
  // Une urgence vitale avec une épreuve valable n'est pas comptée.
  const q = await ask(await patient("O+"), VITAL);
  const v = await qualified();
  ok(await reserve(q, v), 201);
  ok(await cross(q, v), 201);
  assert.equal(ok(await issue(q, v)).withoutCrossmatch, false);
  assert.equal(await count(), before + 1);
});

test("urgence vitale et groupe non confirmé : refusé tant que la règle n'est pas décidée, puis O négatif seulement", async () => {
  const p = await newPatient(call, "Inconnu");
  const r = await ask(p, { ...VITAL, quantity: 3 });
  const neg = await qualified({ bloodGroup: "O-" });
  const pos = await qualified({ bloodGroup: "O+" });
  const raw = "update blood.units set status = 'reserved', request_id = $2 where id = $1";
  refused(await reserve(r, neg), 409, "emergency_group_rule_missing");
  await dbRefuses("emergency_group_rule_missing", raw, [neg.id, r.id]);
  ok(await admin("PUT", "/settings", { ...RULES, emergencyUnknownGroup: false }));
  refused(await reserve(r, neg), 409, "group_not_confirmed");
  ok(await admin("PUT", "/settings", { ...RULES, emergencyUnknownGroup: true }));
  refused(await reserve(r, pos), 409, "group_not_confirmed");
  await dbRefuses("group_not_confirmed", raw, [pos.id, r.id]);
  ok(await reserve(r, neg), 201);
  ok(await issue(r, neg));
  // Hors urgence vitale, la règle ne s'applique jamais.
  refused(await reserve(await ask(p), await qualified()), 409, "group_not_confirmed");
  ok(await admin("PUT", "/settings", RULES));
});

/* ------------------------------------------------------------------ au lit */

test("au lit : mauvaise carte, mauvaise poche, même personne, poche non délivrée ; tout refus est tracé", async () => {
  const { p, u, r } = await issued();
  const stranger = await patient("O+");
  const check = (body: object, who = nurse) => who("POST", "/bedside/check", body);
  refused(await check(scan(stranger, u)), 409, "wrong_patient");
  refused(await check({ card: "CHU1.000001.99", unitNumber: u.number }), 400, "invalid_card");
  refused(await check({ card: cardPayload("999999"), unitNumber: u.number }), 404, "not_found");
  refused(await check(scan(p, { number: "RIEN-1" })), 404, "not_found");
  refused(await check(scan(p, await qualified())), 409, "unit_not_issued");
  await dbRefuses(
    "wrong_patient",
    "insert into blood.transfusions (unit_id, request_id, patient_id, verified_by) values ($1, $2, $3, 'x')",
    [u.id, r.id, stranger.id],
  );
  const { id } = ok(await check(scan(p, u)), 201);
  refused(await check(scan(p, u), nurse2), 409, "already_checked");
  const confirm = (who: typeof nurse, body: object, on = id) =>
    who("POST", `/transfusions/${on}/confirm`, body);
  refused(await confirm(nurse, scan(p, u)), 409, "same_person");
  await dbRefuses(
    "same_person",
    "update blood.transfusions set second_verified_by = 'inf-1', started_at = now() where id = $1",
    [id],
  );
  await dbRefuses(
    "two_people_required",
    "update blood.units set status = 'transfused' where id = $1",
    [u.id],
  );
  refused(await confirm(nurse2, scan(stranger, u)), 409, "wrong_patient");
  const other = await issued();
  refused(await confirm(nurse2, scan(other.p, other.u)), 409, "wrong_unit");
  refused(await confirm(nurse2, scan(p, u), randomUUID()), 404, "not_found");
  assert.equal(await statusOf(u), "issued");
  // Deux secondes personnes au même instant : la transfusion ne commence qu'une fois.
  const both = await Promise.all([
    confirm(nurse2, scan(p, u)),
    confirm(as("doctor", "dr-2"), scan(p, u)),
  ]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  refused(both.find((x) => x.status === 409) as Res, 409, "already_started");
  assert.equal(await statusOf(u), "transfused");
  refused(await check(scan(p, u)), 409, "unit_used");
  await dbRefuses(
    "unit_used",
    "update blood.units set status = 'available', request_id = null where id = $1",
    [u.id],
  );
  const refusals = await db.owner.query(
    "select detail->>'code' as code from audit.log where action = 'blood.bedside.refused' and entity_id = $1 order by id",
    [u.id],
  );
  assert.equal(refusals.rows[0].code, "wrong_patient");
  assert.ok(refusals.rows.length >= 6);
});

test("au lit : contrôles refaits au démarrage (délai, épreuve, péremption) et vérification annulée", async () => {
  const { p, u, r } = await issued();
  const { id } = ok(await nurse("POST", "/bedside/check", scan(p, u)), 201);
  const confirm = (on = id) => nurse2("POST", `/transfusions/${on}/confirm`, scan(p, u));
  const start =
    "update blood.transfusions set second_verified_by = 'y', started_at = now() where id = $1";
  const spoil = async (sql: string, code: string, restore: string) => {
    await rewind(sql, [u.id]);
    refused(await confirm(), 409, code);
    await dbRefuses(code, start, [id]);
    await rewind(restore, [u.id]);
  };
  await spoil(
    "update blood.units set issued_at = now() - interval '18 minutes' where id = $1",
    "out_too_long",
    "update blood.units set issued_at = now() where id = $1",
  );
  await spoil(
    "update blood.units set collected_on = current_date - 9, expires_on = current_date - 2 where id = $1",
    "unit_expired",
    "update blood.units set expires_on = current_date + 5 where id = $1",
  );
  await spoil(
    "update blood.crossmatches set performed_at = now() - interval '6 hours' where unit_id = $1",
    "crossmatch_expired",
    "update blood.crossmatches set performed_at = recorded_at where unit_id = $1",
  );
  const why = { reason: "Patient parti au bloc (essai)" };
  const cancel = (on = id) => nurse("POST", `/transfusions/${on}/cancel`, why);
  ok(await cancel());
  refused(await cancel(), 409, "check_cancelled");
  refused(await cancel(randomUUID()), 404, "not_found");
  refused(await confirm(), 409, "check_cancelled");
  const again = ok(await nurse2("POST", "/bedside/check", scan(p, u)), 201);
  ok(await nurse("POST", `/transfusions/${again.id}/confirm`, scan(p, u)));
  refused(await cancel(again.id), 409, "already_started");
  assert.equal(ok(await lab("GET", `/requests/${r.id}`)).transfused, 1);
});

test("module éteint en plein travail : rien ne commence, mais une transfusion en cours se termine et une réaction se signale", async () => {
  const live = await running();
  const { p, u } = await issued();
  ok(await admin("POST", "/service", { enabled: false, reason: "Arrêt d'essai" }));
  refused(await nurse("POST", "/bedside/check", scan(p, u)), 409, "module_off");
  await dbRefuses(
    "module_off",
    `insert into blood.transfusions (unit_id, request_id, patient_id, verified_by)
     select id, request_id, $2, 'x' from blood.units where id = $1`,
    [u.id, p.id],
  );
  ok(
    await nurse("POST", `/transfusions/${live.id}/reactions`, {
      noticedAt: now(),
      signs: ["fever"],
      severity: "minor",
      stopped: true,
    }),
    201,
  );
  ok(await lab("POST", `/units/${u.id}/discard`, { reason: "Arrêt du module (essai)" }));
  ok(await admin("POST", "/service", { enabled: true, ...VALID }));
});

test("observations, fin de la transfusion et retours impossibles", async () => {
  const x = await running();
  const note = (id = x.id) =>
    nurse("POST", `/transfusions/${id}/notes`, { note: "Observation fictive" });
  ok(await note(), 201);
  refused(await note(randomUUID()), 404, "not_found");
  const end = (id = x.id) =>
    nurse("POST", `/transfusions/${id}/end`, { outcome: "complete", observations: "RAS (essai)" });
  const waiting = await issued();
  const first = ok(await nurse("POST", "/bedside/check", scan(waiting.p, waiting.u)), 201);
  refused(await note(first.id), 409, "not_started");
  refused(await end(first.id), 409, "not_started");
  ok(await end());
  refused(await end(), 409, "already_ended");
  refused(await end(randomUUID()), 404, "not_found");
  const why = { reason: "Essai de retour" };
  refused(await lab("POST", `/units/${x.u.id}/return`, why), 409, "unit_not_issued");
  refused(await lab("POST", `/units/${x.u.id}/discard`, why), 409, "unit_used");
  await assert.rejects(
    db.app.query("update blood.transfusions set outcome = 'stopped' where id = $1", [x.id]),
    /ne se réécrit pas/,
  );
  await assert.rejects(
    db.app.query("update blood.events set note = 'x' where transfusion_id = $1", [x.id]),
    /permission denied/,
  );
  const board = ok(await nurse("GET", "/bedside"));
  assert.equal(
    board.transfusions.find((b: { id: string }) => b.id === x.id).notes[0].note,
    "Observation fictive",
  );
});

/* ------------------------------------------------------------------ réaction */

test("réaction : déclaration à la cellule qualité, transfusion arrêtée, autres poches de la demande bloquées", async () => {
  const x = await running({ quantity: 4 });
  const reserved = await qualified();
  ok(await reserve(x.r, reserved), 201);
  ok(await cross(x.r, reserved), 201);
  const out = await qualified();
  ok(await reserve(x.r, out), 201);
  ok(await cross(x.r, out), 201);
  ok(await issue(x.r, out));
  const REACTION = {
    noticedAt: now(),
    signs: ["fever", "chills"],
    severity: "serious",
    immediateAction: "Transfusion arrêtée (essai)",
    stopped: true,
  };
  const report = (id: string, over: object = {}) =>
    nurse("POST", `/transfusions/${id}/reactions`, { ...REACTION, ...over });
  refused(await report(x.id, { signs: [] }), 400, "validation_error");
  refused(await report(x.id, { signs: ["other"] }), 400, "validation_error");
  refused(await report(randomUUID()), 404, "not_found");
  refused(await report(x.id, { noticedAt: "2020-01-01T00:00:00Z" }), 409, "before_start");
  const { incidentNumber } = ok(await report(x.id), 201);
  const incident = (
    await db.owner.query("select * from quality.incidents where number = $1", [incidentNumber])
  ).rows[0];
  assert.equal(incident.kind, "transfusion");
  assert.equal(incident.severity, "serious");
  assert.equal(incident.patient_id, x.p.id);
  assert.match(incident.description, new RegExp(x.u.number));
  const detail = ok(await lab("GET", `/requests/${x.r.id}`));
  assert.deepEqual([detail.status, detail.blockedWhy], ["blocked", "reaction"]);
  assert.equal(detail.transfusions[0].outcome, "stopped");
  refused(await issue(x.r, reserved), 409, "request_blocked");
  await dbRefuses(
    "request_blocked",
    "update blood.units set status = 'issued', issued_by = 'x' where id = $1",
    [reserved.id],
  );
  refused(await nurse("POST", "/bedside/check", scan(x.p, out)), 409, "request_blocked");
  refused(await reserve(x.r, await qualified()), 409, "request_blocked");
  refused(
    await doctor("POST", `/requests/${x.r.id}/vital`, { vitalReason: VITAL.vitalReason }),
    409,
    "request_blocked",
  );
  // Réaction tardive, transfusion déjà finie : elle se signale aussi.
  ok(await report(x.id, { noticedAt: now(), stopped: false }), 201);
  const why = { reason: "Enquête terminée (essai)" };
  ok(await bio("POST", `/requests/${x.r.id}/unblock`, why));
  refused(await bio("POST", `/requests/${x.r.id}/unblock`, why), 409, "not_blocked");
  refused(await bio("POST", `/requests/${randomUUID()}/unblock`, why), 404, "not_found");
  ok(await issue(x.r, reserved));
  const waiting = await issued();
  const first = ok(await nurse("POST", "/bedside/check", scan(waiting.p, waiting.u)), 201);
  refused(await report(first.id), 409, "not_started");
  await dbRefuses(
    "not_started",
    `insert into blood.reactions (transfusion_id, noticed_at, signs, severity, incident_number, recorded_by)
     values ($1, now(), '{fever}', 'minor', 'EI-0', 'x')`,
    [first.id],
  );
});

test("réaction et délivrance au même instant : la poche suivante ne part pas après la réaction", async () => {
  for (let i = 0; i < 4; i += 1) {
    const x = await running({ quantity: 2 });
    const u = await qualified();
    ok(await reserve(x.r, u), 201);
    ok(await cross(x.r, u), 201);
    const [reaction, out] = await Promise.all([
      nurse("POST", `/transfusions/${x.id}/reactions`, {
        noticedAt: now(),
        signs: ["pain"],
        severity: "minor",
        stopped: true,
      }),
      issue(x.r, u),
    ]);
    ok(reaction, 201);
    if (out.status !== 200) refused(out, 409, "request_blocked");
    // Partie juste avant : elle est arrêtée au lit.
    else refused(await nurse("POST", "/bedside/check", scan(x.p, u)), 409, "request_blocked");
  }
});

/* ------------------------------------------------------------------ retour, élimination, rappel */

test("retour : en quarantaine dans le délai validé, sinon la poche est éliminée", async () => {
  const why = { reason: "Non utilisée (essai)" };
  const back = (u: Unit) => lab("POST", `/units/${u.id}/return`, why);
  const a = await issued();
  const pending = ok(await nurse("POST", "/bedside/check", scan(a.p, a.u)), 201);
  ok(await back(a.u));
  assert.equal(await statusOf(a.u), "quarantine");
  refused(
    await nurse2("POST", `/transfusions/${pending.id}/confirm`, scan(a.p, a.u)),
    409,
    "unit_not_issued",
  );
  refused(await reserve(a.r, a.u), 409, "unit_not_qualified");
  ok(await bio("POST", `/units/${a.u.id}/qualify`));
  const b = await issued();
  await rewind("update blood.units set issued_at = now() - interval '12 minutes' where id = $1", [
    b.u.id,
  ]);
  refused(await back(b.u), 409, "return_too_late");
  ok(await admin("PUT", "/settings", { ...RULES, returnWithinMinutes: null }));
  refused(await back(b.u), 409, "return_delay_missing");
  ok(await admin("PUT", "/settings", RULES));
  ok(await lab("POST", `/units/${b.u.id}/discard`, why));
  refused(await lab("POST", `/units/${b.u.id}/discard`, why), 409, "unit_discarded");
  refused(await lab("POST", `/units/${randomUUID()}/discard`, why), 404, "not_found");
  refused(await lab("POST", `/units/${randomUUID()}/return`, why), 404, "not_found");
  refused(await reserve(b.r, b.u), 409, "unit_discarded");
  refused(await nurse("POST", "/bedside/check", scan(b.p, b.u)), 409, "unit_discarded");
  await dbRefuses(
    "unit_discarded",
    "update blood.units set status = 'available', discard_reason = null where id = $1",
    [b.u.id],
  );
});

test("rappel d'un don : poches arrêtées partout, patients retrouvés dans les deux sens", async () => {
  const x = await running({ quantity: 3 });
  const don = x.u.donationNumber;
  const same = { donationNumber: don };
  /** Autre poche du même don : ses examens sont déjà faits. */
  const sibling = async () => {
    const u = await receive(same);
    ok(await bio("POST", `/units/${u.id}/qualify`));
    return u;
  };
  const stock = await sibling();
  const out = await sibling();
  ok(await reserve(x.r, out), 201);
  ok(await cross(x.r, out), 201);
  ok(await issue(x.r, out));
  const recall = (donationNumber = don) =>
    lab("POST", "/recalls", { donationNumber, reason: "Information du donneur (essai)" });
  refused(await recall("DON-INCONNU"), 404, "not_found");
  const { id } = ok(await recall(), 201);
  refused(await recall(), 409, "already_recalled");
  assert.equal(await statusOf(stock), "quarantine");
  refused(await bio("POST", `/units/${stock.id}/qualify`), 409, "unit_recalled");
  refused(await nurse("POST", "/bedside/check", scan(x.p, out)), 409, "unit_recalled");
  await dbRefuses(
    "unit_recalled",
    "insert into blood.transfusions (unit_id, request_id, patient_id, verified_by) values ($1, $2, $3, 'x')",
    [out.id, x.r.id, x.p.id],
  );
  refused(await lab("POST", "/units", label(same)), 409, "unit_recalled");
  const row = ok(await lab("GET", "/recalls")).recalls.find((r: { id: string }) => r.id === id);
  assert.deepEqual(
    row.units
      .filter((u: { patient: unknown }) => u.patient)
      .map((u: { number: string; patient: { id: string } }) => [u.number, u.patient.id])
      .sort(),
    [
      [x.u.number, x.p.id],
      [out.number, x.p.id],
    ].sort(),
  );
  const close = (outcome: string, on = id) =>
    bio("POST", `/recalls/${on}/close`, { outcome, note: "Décision d'essai" });
  refused(await close("destroyed", randomUUID()), 404, "not_found");
  refused(await close("destroyed"), 409, "units_out");
  // Une poche rappelée revient toujours, même sans délai validé.
  ok(await admin("PUT", "/settings", { ...RULES, returnWithinMinutes: null }));
  ok(await lab("POST", `/units/${out.id}/return`, { reason: "Rappel du don (essai)" }));
  ok(await admin("PUT", "/settings", RULES));
  ok(await close("destroyed"));
  refused(await close("cleared"), 409, "recall_closed");
  assert.equal(await statusOf(stock), "discarded");
  assert.equal(await statusOf(x.u), "transfused");
  refused(await lab("POST", "/units", label(same)), 409, "unit_recalled");
  // Rappel levé : les poches repassent par le biologiste.
  const kept = await qualified();
  const second = ok(await recall(kept.donationNumber), 201);
  ok(await close("cleared", second.id));
  assert.equal(await statusOf(kept), "quarantine");
  ok(await bio("POST", `/units/${kept.id}/qualify`));
});

test("traçabilité : de la poche au patient, du don à ses poches, du patient à ses poches ; lectures tracées", async () => {
  const x = await running();
  ok(await nurse("POST", `/transfusions/${x.id}/end`, { outcome: "complete" }));
  const [unit] = ok(await nurse("GET", `/trace?q=${x.u.number}`)).units;
  assert.equal(unit.patient.id, x.p.id);
  assert.equal(unit.transfusions[0].secondVerifiedBy !== null, true);
  assert.equal(unit.crossmatches[0].result, "compatible");
  assert.deepEqual(
    unit.events.map((e: { kind: string }) => e.kind),
    [
      "received",
      "test_compliant",
      "qualified",
      "reserved",
      "crossmatch_compatible",
      "issued",
      "first_check",
      "started",
      "ended",
    ],
  );
  const byDonation = ok(await lab("GET", `/trace?q=${x.u.donationNumber}`)).units;
  assert.equal(byDonation[0].id, x.u.id);
  refused(await lab("GET", "/trace?q=INCONNU"), 404, "not_found");
  const record = ok(await nurse("GET", `/patients/${x.p.id}`));
  assert.deepEqual(
    record.transfusions.map((r: { unitNumber: string }) => r.unitNumber),
    [x.u.number],
  );
  assert.equal(record.requests[0].number, x.r.number);
  refused(await nurse("GET", `/patients/${randomUUID()}`), 404, "not_found");
  const reads = await db.owner.query(
    "select distinct action from audit.log where patient_id = $1 and action like 'blood.%read' order by 1",
    [x.p.id],
  );
  assert.deepEqual(
    reads.rows.map((r) => r.action),
    ["blood.patient.read", "blood.trace.read"],
  );
});

test("l'audit ne contient ni groupe, ni résultat, ni raison médicale", async () => {
  const rows = await db.owner.query(
    "select action, detail::text as detail from audit.log where action like 'blood.%' and entity_type <> 'blood_setting'",
  );
  assert.ok(rows.rowCount && rows.rowCount > 50);
  for (const r of rows.rows)
    if (r.action !== "blood.unit.correct")
      assert.doesNotMatch(
        r.detail,
        /compatible|compliant|Hémorragie|Indication|"(A|B|AB|O)[+-]"/,
        r.action,
      );
});

/* ------------------------------------------------------------------ décès du patient */

test("décès : plus aucune poche donnée, les réservées retournent en stock, la poche sortie attend son retour", async () => {
  const { p, r, u } = await issued({ quantity: 3 });
  const kept = await qualified();
  ok(await reserve(r, kept), 201);
  const free = await qualified();
  ok(
    await call("doctor", "POST", "/api/deaths", {
      patientId: p.id,
      diedAt: new Date(Date.now() - 60_000).toISOString(),
      place: "ward",
      medicoLegal: false,
    }),
    201,
  );
  // Tout de suite, avant même que l'annonce du décès ait circulé.
  refused(await reserve(r, free), 409, "patient_deceased");
  refused(await nurse("POST", "/bedside/check", scan(p, u)), 404, "not_found");
  await t.dispatcher.drain();
  assert.deepEqual([await statusOf(kept), await statusOf(u)], ["available", "issued"]);
  const seen = ok(await lab("GET", `/requests/${r.id}`));
  assert.deepEqual([seen.status, seen.cancelReason], ["cancelled", "Décès du patient"]);
  refused(await doctor("POST", `/patients/${p.id}/requests`, ASK), 409, "patient_deceased");
  ok(await lab("POST", `/units/${u.id}/return`, { reason: "Patient décédé (fictif)" }));
  assert.equal(await statusOf(u), "quarantine");
});
