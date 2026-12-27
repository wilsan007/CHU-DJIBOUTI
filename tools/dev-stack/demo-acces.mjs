/* global console, setTimeout */
/* eslint-disable no-console */
// Démonstration de la règle d'accès aux résultats d'analyses (D-18), à lancer APRÈS demo-data.mjs : fiches d'agents reliées aux
// comptes de test, et trois patients FICTIFS avec des analyses validées. Valeurs inventées, sans portée médicale.
//   Samia Exemple  : consultation, demandée par dev-doctor     → dev-doctor lit ; dev-doctor2 et dev-nurse voient « résultat réservé ».
//   Daher Exemple  : aux urgences, demandée par dev-doctor     → dev-nurse lit (affectée aux urgences) ; dev-doctor2 : accès d'urgence.
//   Warsan Exemple : aux urgences, demandée par dev-nurse      → alerte critique chez dev-nurse.
// Rejouable : rien n'est créé deux fois. La file de consultation est celle du jour : relancer remet Samia dans la file.
import { call } from "./lib.mjs";

const post = async (user, path, body, allow) =>
  (await call(user, path, { method: "POST", body, ...(allow ? { allow } : {}) })).data;
const get = async (user, path) => (await call(user, path)).data;
const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);

/* 1. Fiches d'agents, reliées aux comptes de test */
const agents = [
  ["dev-doctor", "Un", "physician", "Médecin (exemple)", "CONS"],
  ["dev-doctor2", "Deux", "physician", "Médecin (exemple)", "CONS"],
  ["dev-nurse", "Trois", "nurse", "Infirmier (exemple)", "URG"],
  ["dev-lab", "Quatre", "lab_technician", "Technicien de laboratoire (exemple)", "LAB"],
  ["dev-biologist", "Cinq", "biologist", "Biologiste (exemple)", "LAB"],
];
const { staff } = await get("dev-hr", "/api/staff");
let linked = 0;
for (const [user, givenName, category, jobTitle, departmentCode] of agents) {
  const { id: userId } = await get(user, "/api/me");
  if (staff.some((m) => m.userId === userId)) continue; // compte déjà relié : on ne touche pas à son service
  const member =
    staff.find((m) => m.givenName === givenName && m.familyName === "Agent Exemple") ??
    (await post("dev-hr", "/api/staff", {
      givenName,
      familyName: "Agent Exemple",
      category,
      jobTitle,
      departmentCode,
      hiredOn: today,
    }));
  await post("dev-hr", `/api/staff/${member.id}/link`, { userId });
  linked += 1;
}
console.log(`Agents : ${linked} compte(s) relié(s) à une fiche`);

/* 2. Caisse : ouverte seulement si besoin, et refermée. Prise en charge gratuite : aucune recette inventée. */
const { session } = await get("dev-cashier", "/api/billing/cash-sessions/current");
const opened = session ? null : await post("dev-cashier", "/api/billing/cash-sessions/open");

const settle = async (patientId) => {
  const { invoices } = await get(
    "dev-cashier",
    `/api/billing/invoices?status=pending&patientId=${patientId}`,
  );
  for (const i of invoices)
    await post("dev-cashier", `/api/billing/invoices/${i.id}/pay`, { method: "exempt" });
};
const until = async (fn, what) => {
  for (let i = 0; i < 60; i += 1) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Délai dépassé : ${what}`);
};
const person = async (givenName, sex, birthDate) => {
  const { results } = await get("dev-reception", `/api/patients?q=${givenName}%20Exemple`);
  return (
    results.find((p) => p.givenName === givenName && p.familyName === "Exemple") ??
    (await post("dev-reception", "/api/patients", {
      givenName,
      familyName: "Exemple",
      sex,
      birthDate,
      confirmNotDuplicate: true,
    }))
  );
};
/** Analyse demandée, prélevée, saisie et validée ; reprend là où un chargement interrompu s'était arrêté. */
const analysis = async (patient, encounterId, prescriber, testCode, value) => {
  const find = async () =>
    (await get("dev-lab", `/api/lab/requests?patientId=${patient.id}`)).requests.find((r) =>
      r.tests.some((x) => x.testCode === testCode),
    );
  if (!(await find())) {
    await settle(patient.id);
    // Une demande déjà faite mais pas encore arrivée au laboratoire y parvient après la caisse : laisser ce temps avant d'en créer une.
    await new Promise((r) => setTimeout(r, 1500));
    if (!(await find()))
      await post(prescriber, "/api/service-orders", {
        patientId: patient.id,
        encounterId,
        items: [{ actCode: `LAB-${testCode}`, quantity: 1 }],
      });
  }
  const request = await until(async () => {
    await settle(patient.id);
    return find();
  }, "demande au laboratoire");
  const line = async () => (await find()).tests.find((x) => x.testCode === testCode);
  let state = await line();
  if (!state.specimenId) {
    const card = await get("dev-reception", `/api/patients/${patient.id}/card`);
    await post("dev-lab", `/api/lab/requests/${request.id}/collect`, {
      patientScan: card.payload,
      specimenType: state.specimenType,
    });
    state = await line();
  }
  const specimen = `/api/lab/specimens/${state.specimenId}`;
  if (!state.resultStatus) {
    const { payload } = await get("dev-lab", `${specimen}/label`);
    await post("dev-lab", "/api/lab/specimens/receive", { scan: payload }, [409]);
    await post("dev-lab", `${specimen}/results`, { testCode, value });
    state = await line();
  }
  if (state.resultStatus === "entered") {
    await post("dev-lab", `${specimen}/validate-technical`);
    state = await line();
  }
  if (state.resultStatus === "tech_validated")
    await post("dev-biologist", `${specimen}/validate-biological`);
};
const PAYER = "GRATUIT";

try {
  /* 3. Consultation : le médecin prescripteur a déjà appelé la patiente, un autre médecin peut ouvrir la même ligne. */
  const samia = await person("Samia", "female", "1994-03-08");
  const inQueue = async () =>
    (await get("dev-doctor", "/api/queue?department=CONS")).queue.find(
      (e) =>
        e.patientId === samia.id && ["waiting", "called", "in_consultation"].includes(e.status),
    );
  let entry = await inQueue();
  if (!entry) {
    await post("dev-reception", "/api/admissions", {
      patientId: samia.id,
      departmentCode: "CONS",
      payerCode: PAYER,
      actCode: "CONS-GEN",
    });
    await settle(samia.id);
    entry = await until(inQueue, "file de consultation");
  }
  if (entry.status === "waiting") await post("dev-doctor", `/api/queue/${entry.id}/call`);
  await analysis(samia, entry.encounterId, "dev-doctor", "GLY", 7.3);

  /* 4. Urgences : l'équipe du service lit, un médecin d'un autre service passe par l'accès d'urgence. */
  const emergency = async (patient) => {
    const present = (await get("dev-nurse", "/api/emergency/board")).patients.find(
      (p) => p.patient.id === patient.id,
    );
    if (present) return present.encounterId;
    const { encounterId } = await post("dev-nurse", "/api/emergency/arrivals", {
      patientId: patient.id,
      payerCode: PAYER,
      actCode: "URG-ACC",
    });
    await settle(patient.id);
    return encounterId;
  };
  const daher = await person("Daher", "male", "1968-09-17");
  await analysis(daher, await emergency(daher), "dev-doctor", "CREAT", 95);
  const warsan = await person("Warsan", "female", "1981-12-02");
  await analysis(warsan, await emergency(warsan), "dev-nurse", "GLY", 30);
} finally {
  // Même après un échec, la caisse ouverte ici ne reste pas ouverte.
  if (opened)
    await post("dev-cashier", `/api/billing/cash-sessions/${opened.id}/close`, { countedCash: 0 });
}
console.log("Règle d'accès aux analyses : Samia, Daher et Warsan Exemple sont prêts.");
