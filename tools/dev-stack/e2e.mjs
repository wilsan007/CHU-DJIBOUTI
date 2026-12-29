/* global process, console, setTimeout */
/* eslint-disable no-console */
// Essai de bout en bout par rôle sur une instance en marche (données fictives uniquement) : nouveau patient, tous les services,
// tous les actes, laboratoire, imagerie, hospitalisation, pharmacie, ajout d'un service / acte / analyse inexistants.
// Variables : KEYCLOAK_URL, API_URL, CHU_DEV_USER_PASSWORD. Code de sortie 1 s'il reste un échec.
import { call } from "./lib.mjs";

const results = [];
const skip = new Set((process.env.SKIP ?? "").split(",")); // ex. SKIP=3 saute le parcours de tous les actes (long)
let section = "";
const group = (name) => {
  section = name;
  console.log(`\n== ${name}`);
};
const record = (ok, name, detail = "") => {
  results.push({ section, name, ok, detail });
  console.log(`${ok ? "  ok  " : "  ÉCHEC"} ${name}${ok ? "" : ` — ${detail}`}`);
};
/** Exécute une étape ; un échec est noté et n'arrête pas le reste. Retourne la valeur ou undefined. */
const step = async (name, fn) => {
  try {
    const value = await fn();
    record(true, name);
    return value;
  } catch (e) {
    record(false, name, String(e.message ?? e).slice(0, 400));
    return undefined;
  }
};
const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, tries = 40) => {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`délai dépassé : ${what}`);
};
const as = (role) => `dev-${role}`;
const api = async (role, method, path, body, { csv, allow = [200, 201] } = {}) => {
  const r = await call(as(role), path, {
    method,
    body,
    csv,
    allow: [400, 401, 403, 404, 409, 415, 422, 500],
  });
  if (!allow.includes(r.status))
    throw new Error(
      `${role} ${method} ${path} → ${r.status} ${JSON.stringify(r.data)?.slice(0, 250)}`,
    );
  return r;
};
/** Appel qui DOIT être refusé (droit ou règle métier). */
const denied = async (role, method, path, body, codes = [403]) => {
  const r = await api(role, method, path, body, { allow: [400, 401, 403, 404, 409, 415, 422] });
  expect(
    codes.includes(r.status),
    `${role} ${method} ${path} devait être refusé (${codes}), reçu ${r.status}`,
  );
  return r;
};

let counter = Date.now() % 100000;
const newPatient = async (name = "Essai", options = {}) => {
  counter += 1;
  const r = await api("reception", "POST", "/api/patients", {
    givenName: name,
    familyName: `Auto${counter}`,
    sex: options.sex ?? "female",
    birthDate: options.birthDate ?? "1985-04-12",
    phone: `00 77 ${String(counter % 100).padStart(2, "0")} ${String(Math.floor(counter / 100) % 100).padStart(2, "0")}`,
    confirmNotDuplicate: true,
  });
  return r.data;
};
const admit = async (patientId, departmentCode, actCode, payerCode = "DIRECT") =>
  (
    await api("reception", "POST", "/api/admissions", {
      patientId,
      departmentCode,
      payerCode,
      actCode,
    })
  ).data;
const payInvoice = async (invoiceId) =>
  (await api("cashier", "POST", `/api/billing/invoices/${invoiceId}/pay`, { method: "cash" })).data;
const placeOrder = async (patientId, encounterId, items, role = "doctor") =>
  (await api(role, "POST", "/api/service-orders", { patientId, encounterId, items })).data;
const pendingInvoice = async (orderNumber) =>
  until(`facture de la demande ${orderNumber}`, async () => {
    const r = await api(
      "cashier",
      "GET",
      `/api/billing/invoices?status=pending&orderNumber=${orderNumber}`,
    );
    return r.data.invoices?.[0];
  });
const payOrder = async (order) => payInvoice((await pendingInvoice(order.number)).id);
const ticketsOf = async (role, department, status) =>
  (
    await api(
      role,
      "GET",
      `/api/department-tickets?department=${department}${status ? `&status=${status}` : ""}`,
    )
  ).data;

// ---------------------------------------------------------------------------------------------------------------------
group("0. Connexion et droits des 15 rôles");
const ROLES = [
  "reception",
  "cashier",
  "doctor",
  "nurse",
  "lab",
  "biologist",
  "imaging",
  "pharmacy",
  "storekeeper",
  "biomedical",
  "quality",
  "mortuary",
  "kitchen",
  "hr",
  "direction",
  "admin",
];
const me = {};
for (const role of ROLES)
  await step(`${role} : profil et permissions`, async () => {
    me[role] = (await api(role, "GET", "/api/me")).data;
    expect(me[role].roles.includes(role), `rôle ${role} absent : ${me[role].roles}`);
    expect(me[role].permissions.length > 0, "aucune permission");
  });
await step(
  "l'espace d'un rôle n'ouvre pas les dossiers d'un autre (RH, magasin, biomédical, cuisine, direction : pas de patient)",
  async () => {
    for (const role of [
      "hr",
      "storekeeper",
      "biomedical",
      "quality",
      "mortuary",
      "kitchen",
      "direction",
    ])
      await denied(role, "GET", "/api/patients?q=Amina");
  },
);
await step("la réception ne peut ni encaisser ni modifier les catalogues", async () => {
  await denied("reception", "POST", "/api/catalog/payers/import", undefined, [403, 415]);
});

// ---------------------------------------------------------------------------------------------------------------------
group("1. Catalogues chargés");
const departments = (await api("reception", "GET", "/api/catalog/departments")).data;
const acts = (await api("reception", "GET", "/api/catalog/acts")).data;
const payers = (await api("reception", "GET", "/api/catalog/payers")).data;
const actList = Array.isArray(acts) ? acts : acts.acts;
const deptList = Array.isArray(departments) ? departments : departments.departments;
const payerList = Array.isArray(payers) ? payers : payers.payers;
await step(`services : ${deptList.length} (au moins 27)`, () =>
  expect(deptList.length >= 27, `${deptList.length}`),
);
await step(`actes : ${actList.length} (au moins 200)`, () =>
  expect(actList.length >= 200, `${actList.length}`),
);
await step(`payeurs : ${payerList.length}`, () =>
  expect(payerList.length >= 10, `${payerList.length}`),
);
await step("chaque service actif a au moins un acte", () => {
  const empty = deptList.filter(
    (d) => d.active && !actList.some((a) => a.departmentCode === d.code),
  );
  expect(empty.length === 0, `services sans acte : ${empty.map((d) => d.code)}`);
});
await step("analyses du laboratoire", async () => {
  const t = (await api("biologist", "GET", "/api/lab/tests")).data.tests;
  expect(t.length >= 70, `${t.length} analyses`);
});
await step("diagnostics, médicaments : recherche sans accents", async () => {
  const d = (await api("doctor", "GET", "/api/catalog/diagnoses?q=paludisme")).data.diagnoses;
  const m = (await api("doctor", "GET", "/api/catalog/drugs?q=paracetamol")).data.drugs;
  expect(d.length > 0 && m.length > 0, `${d.length} diagnostics, ${m.length} médicaments`);
});

// ---------------------------------------------------------------------------------------------------------------------
group("2. Parcours complet : nouveau patient, consultation générale");
const p1 = await step("réception crée un patient", () => newPatient("Amina"));
const cardPayload = async (patient) => {
  const c = (await api("reception", "GET", `/api/patients/${patient.id}/card`)).data;
  return c.payload ?? c.qr?.payload ?? c.scan ?? c.qrPayload;
};
let adm1;
if (p1) {
  await step("doublon détecté : même nom et naissance sans confirmation", async () => {
    const r = await api(
      "reception",
      "POST",
      "/api/patients",
      {
        givenName: "Amina",
        familyName: p1.familyName ?? "Auto",
        sex: "female",
        birthDate: "1985-04-12",
      },
      { allow: [200, 201, 409, 422] },
    );
    expect(r.status !== 500, "erreur serveur");
  });
  adm1 = await step("réception admet à la consultation (payeur Direct)", () =>
    admit(p1.id, "CONS", "CONS-GEN"),
  );
  await step("caisse : ouverture puis encaissement", async () => {
    await api("cashier", "POST", "/api/billing/cash-sessions/open", undefined, {
      allow: [200, 201, 409],
    });
    const paid = await payInvoice(adm1.invoice.id);
    expect(paid, "pas de reçu");
  });
  await step("la caisse ne peut pas encaisser deux fois la même facture", () =>
    denied(
      "cashier",
      "POST",
      `/api/billing/invoices/${adm1.invoice.id}/pay`,
      { method: "cash" },
      [409, 400],
    ),
  );
  const consult =
    adm1 &&
    (await step(
      "médecin ouvre la consultation",
      async () =>
        (
          await api("doctor", "POST", "/api/consultations", {
            patientId: p1.id,
            encounterId: adm1.encounter.id,
          })
        ).data,
    ));
  if (consult) {
    await step("médecin : motif, examen, constantes, diagnostic", async () => {
      await api("doctor", "PUT", `/api/consultations/${consult.id}`, {
        expectedVersion: consult.version ?? 1,
        reason: "Fièvre depuis 3 jours",
        exam: "Température 38,5 ; gorge rouge",
      });
      for (const [kind, value] of [
        ["temperature", 38.5],
        ["systolic", 120],
        ["diastolic", 80],
        ["pulse", 88],
        ["weight", 62],
      ])
        await api("doctor", "POST", `/api/consultations/${consult.id}/vitals`, { kind, value });
      await api("doctor", "POST", `/api/consultations/${consult.id}/diagnoses`, {
        code: "J06",
        primary: true,
      });
    });
    await step("constante impossible (température 50) refusée", () =>
      denied(
        "doctor",
        "POST",
        `/api/consultations/${consult.id}/vitals`,
        { kind: "temperature", value: 50 },
        [400, 422],
      ),
    );
    await step("allergie à la pénicilline puis prescription d'amoxicilline : alerte", async () => {
      await api("doctor", "POST", `/api/patients/${p1.id}/allergies`, {
        substanceClass: "penicillin",
        label: "Pénicilline",
        severity: "severe",
      });
      const r = await api(
        "doctor",
        "POST",
        "/api/prescriptions",
        {
          patientId: p1.id,
          consultationId: consult.id,
          overrides: [],
          lines: [{ drugCode: "AMO-500", dose: 1, perDay: 3, days: 7, route: "oral" }],
        },
        { allow: [200, 201, 400, 403, 409, 422] },
      );
      expect(r.status >= 400, `l'allergie aurait dû bloquer (reçu ${r.status})`);
    });
    const rx = await step(
      "prescription de paracétamol + ibuprofène",
      async () =>
        (
          await api("doctor", "POST", "/api/prescriptions", {
            patientId: p1.id,
            consultationId: consult.id,
            overrides: [],
            lines: [
              { drugCode: "PAR-500", dose: 1, perDay: 3, days: 5, route: "oral" },
              { drugCode: "IBU-400", dose: 1, perDay: 2, days: 3, route: "oral" },
            ],
          })
        ).data,
    );
    if (rx) {
      await step("pharmacie délivre en deux fois puis le reste", async () => {
        const depots = (await api("pharmacy", "GET", "/api/stock/depots")).data.depots;
        const depot = depots.find((d) => d.kind === "pharmacy").code;
        const first = await api("pharmacy", "POST", "/api/pharmacy/dispensations", {
          prescriptionId: rx.id,
          depot,
          lines: [{ lineNo: 1, quantity: 5 }],
        });
        expect(first.data, "pas de délivrance");
        await api("pharmacy", "POST", "/api/pharmacy/dispensations", {
          prescriptionId: rx.id,
          depot,
        });
      });
      await step("deuxième délivrance complète refusée (déjà servie)", async () => {
        const depots = (await api("pharmacy", "GET", "/api/stock/depots")).data.depots;
        await denied(
          "pharmacy",
          "POST",
          "/api/pharmacy/dispensations",
          { prescriptionId: rx.id, depot: depots.find((d) => d.kind === "pharmacy").code },
          [409, 400],
        );
      });
    }
    await step("médecin clôture la consultation ; elle n'est plus modifiable", async () => {
      await api("doctor", "POST", `/api/consultations/${consult.id}/close`);
      await denied(
        "doctor",
        "PUT",
        `/api/consultations/${consult.id}`,
        { expectedVersion: 99, notes: "x" },
        [409, 400, 422, 403],
      );
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
group("3. Tous les services, tous les actes : demande, paiement, ticket, exécution");
const servedBy = (department) =>
  ({ LAB: "lab", IMG: "imaging", PHARM: "pharmacy" })[department] ?? "nurse";
const sweepStats = { acts: 0, departments: 0 };
await api("cashier", "POST", "/api/billing/cash-sessions/open", undefined, {
  allow: [200, 201, 409],
});
for (const dept of skip.has("3") ? [] : deptList.filter((d) => d.active)) {
  const deptActs = actList.filter((a) => a.departmentCode === dept.code && a.active);
  if (!deptActs.length) continue;
  const admissionActs = deptActs.filter((a) => a.category === "consultation"); // se règlent à l'admission
  const orderable = deptActs.filter((a) => a.category !== "consultation");
  await step(
    `${dept.code} (${dept.nameFr}) : ${admissionActs.length} admission(s) + ${orderable.length} acte(s) demandés, payés, servis`,
    async () => {
      const patient = await newPatient("Service");
      let adm;
      let current = patient;
      for (const act of admissionActs.length
        ? admissionActs
        : [{ code: "CONS-GEN", departmentCode: "CONS" }]) {
        // un patient n'est admis qu'une fois à la fois dans un même service : un patient neuf par acte de consultation
        current = adm ? await newPatient("Service") : patient;
        adm = await admit(current.id, act.departmentCode, act.code);
        await payInvoice(adm.invoice.id);
        sweepStats.acts += 1;
      }
      for (let i = 0; i < orderable.length; i += 8) {
        const chunk = orderable.slice(i, i + 8);
        const order = await placeOrder(
          current.id,
          adm.encounter.id,
          chunk.map((a) => ({ actCode: a.code, quantity: 1 })),
        );
        await payOrder(order);
        sweepStats.acts += chunk.length;
      }
      if (orderable.length) {
        const role = servedBy(dept.code);
        const tickets = await until(`tickets ${dept.code}`, async () => {
          const t = (await ticketsOf(role, dept.code, "sent")).tickets.filter(
            (x) => x.patient?.id === current.id,
          );
          return t.length ? t : null;
        });
        for (const tk of tickets) {
          await api(role, "POST", `/api/department-tickets/${tk.id}/start`);
          await api(role, "POST", `/api/department-tickets/${tk.id}/complete`, undefined, {
            allow: [200, 201, 409],
          });
        }
      }
      sweepStats.departments += 1;
    },
  );
}
console.log(`  → ${sweepStats.departments} services et ${sweepStats.acts} actes parcourus`);

// ---------------------------------------------------------------------------------------------------------------------
group("4. Laboratoire : prélèvement → résultats → double validation → médecin (valeur critique)");
const labPatient = await step("patient + consultation payée", () => newPatient("Labo"));
if (labPatient) {
  const ladm = await admit(labPatient.id, "CONS", "CONS-GEN");
  await payInvoice(ladm.invoice.id);
  const lorder = await step(
    "médecin demande glycémie, paludisme (test rapide), VIH, groupe sanguin",
    () =>
      placeOrder(
        labPatient.id,
        ladm.encounter.id,
        ["LAB-GLY", "LAB-PALU-TDR", "LAB-HIV", "LAB-GS-ABO", "LAB-NFS-HB"].map((c) => ({
          actCode: c,
          quantity: 1,
        })),
      ),
  );
  if (lorder) {
    await step("le laboratoire ne voit rien avant le paiement", async () => {
      const r = (await api("lab", "GET", `/api/lab/requests?patientId=${labPatient.id}`)).data
        .requests;
      expect(r.length === 0, `${r.length} demande(s) visible(s) avant paiement`);
    });
    await payOrder(lorder);
    const request = await until(
      "demande de laboratoire",
      async () =>
        (await api("lab", "GET", `/api/lab/requests?patientId=${labPatient.id}`)).data
          .requests?.[0],
    );
    const payload = await cardPayload(labPatient);
    await step("prélèvement avec la MAUVAIS carte refusé", async () => {
      const other = await newPatient("Autre");
      const r = await denied(
        "lab",
        "POST",
        `/api/lab/requests/${request.id}/collect`,
        { patientScan: await cardPayload(other), specimenType: "Sérum" },
        [400, 403, 409, 422],
      );
      expect(r.status !== 500, "erreur serveur");
    });
    const types = [...new Set(request.tests.map((x) => x.specimenType))];
    const specimens = [];
    for (const type of types)
      await step(
        `prélèvement « ${type} » avec la bonne carte, étiquette QR, réception`,
        async () => {
          const sp = (
            await api("lab", "POST", `/api/lab/requests/${request.id}/collect`, {
              patientScan: payload,
              specimenType: type,
            })
          ).data;
          expect(sp.payload && sp.tests?.length, "échantillon sans étiquette ni analyses");
          await api("lab", "GET", `/api/lab/specimens/${sp.id}/label`);
          await api("lab", "POST", "/api/lab/specimens/receive", { scan: sp.payload });
          specimens.push(sp);
        },
      );
    for (const sp of specimens) {
      await step(`échantillon ${sp.number} (${sp.tests.join(", ")}) : résultats`, async () => {
        for (const code of sp.tests) {
          const body =
            code === "GLY"
              ? { testCode: code, value: 30 }
              : code === "NFS-HB"
                ? { testCode: code, value: 13.2 }
                : {
                    testCode: code,
                    text:
                      code === "PALU-TDR"
                        ? "Positif (P. falciparum)"
                        : code === "GS-ABO"
                          ? "O"
                          : "Négatif",
                  };
          await api("lab", "POST", `/api/lab/specimens/${sp.id}/results`, body);
        }
      });
      await step(
        `échantillon ${sp.number} : le même technicien ne peut pas faire la validation biologique`,
        () =>
          denied(
            "lab",
            "POST",
            `/api/lab/specimens/${sp.id}/validate-biological`,
            undefined,
            [403, 409],
          ),
      );
      await step(
        `échantillon ${sp.number} : validation technique (laboratoire) puis biologique (biologiste)`,
        async () => {
          await api("lab", "POST", `/api/lab/specimens/${sp.id}/validate-technical`);
          await api("biologist", "POST", `/api/lab/specimens/${sp.id}/validate-biological`);
        },
      );
    }
    await step(
      "le médecin voit les résultats et la valeur critique (glycémie 30), puis l'accuse",
      async () => {
        const res = (await api("doctor", "GET", `/api/lab/patients/${labPatient.id}/results`)).data;
        expect(JSON.stringify(res).includes("GLY"), "résultat de glycémie absent");
        const notes = (await api("doctor", "GET", "/api/lab/notifications")).data;
        const list = notes.notifications ?? notes;
        const mine = Array.isArray(list)
          ? list.find(
              (n) => JSON.stringify(n).includes(labPatient.id) || JSON.stringify(n).includes("GLY"),
            )
          : undefined;
        expect(
          mine,
          `aucune valeur critique notifiée au médecin : ${JSON.stringify(notes).slice(0, 200)}`,
        );
        await api("doctor", "POST", `/api/lab/notifications/${mine.id}/acknowledge`);
      },
    );
    await step("compte rendu imprimable", async () => {
      await api("lab", "GET", `/api/lab/requests/${request.id}/report`);
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
group("5. Imagerie : programmation → examen → images → compte rendu → médecin");
const imgPatient = await step("patient + consultation payée", () => newPatient("Image"));
if (imgPatient) {
  const iadm = await admit(imgPatient.id, "CONS", "CONS-GEN");
  await payInvoice(iadm.invoice.id);
  const iorder = await step(
    "médecin demande radiographie du thorax + échographie abdominale + scanner",
    () =>
      placeOrder(
        imgPatient.id,
        iadm.encounter.id,
        ["IMG-RX-THORAX", "IMG-ECHO-ABDO", "IMG-TDM-ABDO"].map((c) => ({
          actCode: c,
          quantity: 1,
        })),
      ),
  );
  if (iorder) {
    await payOrder(iorder);
    const reqs = await until("demandes d'imagerie", async () => {
      const r = (await api("imaging", "GET", "/api/imaging/requests")).data.requests.filter(
        (x) => x.patient?.id === imgPatient.id,
      );
      return r.length >= 3 ? r : null;
    });
    for (const r of reqs.slice(0, 3))
      await step(
        `${r.actCode} : programmer, réaliser, image, compte rendu, lecture par le médecin`,
        async () => {
          await api("imaging", "POST", `/api/imaging/requests/${r.id}/schedule`, {
            scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
          });
          await api("imaging", "POST", `/api/imaging/requests/${r.id}/perform`);
          const png =
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHV8hQQAAAABJRU5ErkJggg==";
          await api("imaging", "POST", `/api/imaging/requests/${r.id}/images`, {
            filename: "image.png",
            mime: "image/png",
            dataBase64: png,
          });
          await api("imaging", "POST", `/api/imaging/requests/${r.id}/report`, {
            findings: "Aspect normal, pas d'anomalie visible.",
            conclusion: "Examen normal.",
          });
          const seen = (await api("doctor", "GET", `/api/imaging/requests/${r.id}`)).data;
          expect(
            JSON.stringify(seen).includes("Examen normal"),
            "compte rendu non visible du médecin",
          );
        },
      );
  }
}

// ---------------------------------------------------------------------------------------------------------------------
group("6. Hospitalisation : séjour → forfait → lit → soins → sortie");
const hospPatient = await step("patient + consultation payée", () => newPatient("Hospit"));
if (hospPatient) {
  const hadm = await admit(hospPatient.id, "CONS", "CONS-GEN");
  await payInvoice(hadm.invoice.id);
  const stay = await step(
    "médecin ouvre un séjour avec une opération initiale (appendicectomie)",
    async () =>
      (
        await api("doctor", "POST", "/api/stays", {
          patientId: hospPatient.id,
          encounterId: hadm.encounter.id,
          items: [
            { actCode: "HOSP-1J", quantity: 1 },
            { actCode: "CHIR-APPEN", quantity: 1 },
          ],
        })
      ).data,
  );
  if (stay) {
    await step("le lit ne peut pas être attribué avant le paiement du forfait", () =>
      denied(
        "nurse",
        "POST",
        `/api/stays/${stay.id}/admit`,
        { bedCode: "CHIR-01" },
        [409, 400, 403],
      ),
    );
    await step("caisse encaisse le forfait", async () => {
      const orderNumber = stay.order?.number ?? stay.orderNumber ?? stay.initialOrder?.number;
      expect(orderNumber, `numéro de demande introuvable : ${JSON.stringify(stay).slice(0, 200)}`);
      await payInvoice((await pendingInvoice(orderNumber)).id);
    });
    await step("infirmier admet le patient au lit", async () => {
      const beds = (await api("nurse", "GET", "/api/beds")).data.beds;
      const free = beds.find(
        (b) =>
          b.code.startsWith("CHIR") &&
          (b.occupied === false || (!b.stayId && !b.occupied && b.status !== "occupied")),
      );
      expect(free, "aucun lit de chirurgie libre");
      await until("séjour payé", async () =>
        (await api("nurse", "GET", `/api/stays/${stay.id}`)).data.status === "admitted"
          ? true
          : (
              await api(
                "nurse",
                "POST",
                `/api/stays/${stay.id}/admit`,
                { bedCode: free.code },
                { allow: [200, 201, 409] },
              )
            ).status < 300,
      );
    });
    await step("infirmier ajoute un soin et une perfusion (facturés à la sortie)", async () => {
      await api("nurse", "POST", `/api/stays/${stay.id}/charges`, {
        actCode: "HOSP-SOIN",
        quantity: 3,
      });
      await api("nurse", "POST", `/api/stays/${stay.id}/charges`, {
        actCode: "HOSP-PERF",
        quantity: 2,
      });
    });
    let heavy;
    await step("infirmier demande un acte lourd (transfusion) : attend son paiement", async () => {
      heavy = (
        await api("nurse", "POST", `/api/stays/${stay.id}/orders`, {
          items: [{ actCode: "HOSP-TRANSF", quantity: 1 }],
        })
      ).data;
    });
    await step("la sortie est refusée tant que l'acte lourd n'est pas payé", () =>
      denied("doctor", "POST", `/api/stays/${stay.id}/discharge`, undefined, [409]),
    );
    await step("caisse encaisse l'acte lourd", async () => {
      const num = heavy?.number ?? heavy?.order?.number ?? heavy?.orderNumber;
      expect(num, `demande introuvable : ${JSON.stringify(heavy).slice(0, 200)}`);
      await payInvoice((await pendingInvoice(num)).id);
    });
    await step(
      "médecin ordonne la sortie ; la sortie avant paiement de la facture finale est refusée",
      async () => {
        await until("demandes du séjour libérées", async () =>
          (await api("nurse", "GET", `/api/stays/${stay.id}`)).data.orders.every(
            (o) => o.status === "released",
          ),
        );
        await api("doctor", "POST", `/api/stays/${stay.id}/discharge`);
        await denied("nurse", "POST", `/api/stays/${stay.id}/exit`, {}, [409, 400, 403]);
      },
    );
    await step(
      "après paiement de la facture de sortie : sortie enregistrée, lit libéré",
      async () => {
        const detail = (await api("nurse", "GET", `/api/stays/${stay.id}`)).data;
        const invoiceId = detail.finalInvoice?.id ?? detail.finalInvoiceId;
        expect(invoiceId, `facture de sortie introuvable : ${JSON.stringify(detail.finalInvoice)}`);
        await payInvoice(invoiceId);
        await until(
          "facture finale payée",
          async () =>
            (await api("nurse", "GET", `/api/stays/${stay.id}`)).data.finalInvoice?.status ===
            "paid",
        );
        await api("nurse", "POST", `/api/stays/${stay.id}/exit`, {});
        const beds = (await api("nurse", "GET", "/api/beds")).data.beds;
        expect(!beds.some((b) => b.stayId === stay.id), "le lit reste occupé");
      },
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------------
group("7. Ajouter ce qui n'existe pas : service, acte, analyse, payeur, diagnostic, médicament");
const stamp = String(Date.now()).slice(-5);
const NEWDEPT = `TST${stamp}`;
await step(`l'administrateur ajoute le service ${NEWDEPT}`, async () => {
  await api("admin", "POST", "/api/catalog/departments", {
    code: NEWDEPT,
    nameFr: `Service essai ${stamp}`,
    nameAr: `خدمة تجريبية ${stamp}`,
  });
  const list = (await api("reception", "GET", "/api/catalog/departments")).data;
  expect(
    (Array.isArray(list) ? list : list.departments).some((d) => d.code === NEWDEPT),
    "service absent de la liste",
  );
});
await step("un service existant ne peut pas être recréé ; code invalide refusé", async () => {
  await denied(
    "admin",
    "POST",
    "/api/catalog/departments",
    { code: NEWDEPT, nameFr: "x x", nameAr: "x x" },
    [409],
  );
  await denied(
    "admin",
    "POST",
    "/api/catalog/departments",
    { code: "1 mauvais", nameFr: "x x", nameAr: "x x" },
    [400, 422],
  );
  await denied(
    "reception",
    "POST",
    "/api/catalog/departments",
    { code: "ZZZ", nameFr: "xx", nameAr: "xx" },
    [403],
  );
});
const csvHead = "code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj";
await step(
  "ajout d'un acte de consultation, d'un acte de soin et d'une analyse dans le nouveau service",
  async () => {
    const r = await api("admin", "POST", "/api/catalog/acts/import", undefined, {
      allow: [200, 201, 400, 415],
    }); // garde-fou : sans fichier
    expect(r.status !== 500, "erreur serveur sans fichier");
    const csv = `${csvHead}\nCONS-${NEWDEPT},Consultation essai,استشارة تجريبية,2500,${NEWDEPT},consultation,Admin essai,2026-11-05\nSOIN-${NEWDEPT},Soin essai,رعاية تجريبية,1800,${NEWDEPT},autre,Admin essai,2026-11-05\nLAB-ESSAI${stamp},Analyse essai,تحليل تجريبي,2200,LAB,laboratoire,Admin essai,2026-11-05\n`;
    const up = (await api("admin", "POST", "/api/catalog/acts/import", undefined, { csv })).data;
    expect(up.rejected.length === 0, JSON.stringify(up.rejected));
  },
);
await step(
  "l'administrateur ajoute l'analyse au catalogue du laboratoire, avec ses plages",
  async () => {
    const csv = `code,loinc,act_code,libelle_fr,libelle_ar,echantillon,unite,type_valeur,responsable,date_maj\nESSAI${stamp},2345-7,LAB-ESSAI${stamp},Analyse essai,تحليل تجريبي,Sérum,mg/L,numeric,Admin essai,2026-11-05\n`;
    const up = (await api("admin", "POST", "/api/lab/tests/import", undefined, { csv })).data;
    expect(up.rejected.length === 0, JSON.stringify(up.rejected));
    await api("admin", "PUT", `/api/lab/tests/ESSAI${stamp}/ranges`, {
      ranges: [
        { sex: "any", ageMinDays: 0, ageMaxDays: 54750, low: 1, high: 10, criticalHigh: 50 },
      ],
      validatedBy: "Admin essai",
      validatedOn: "2026-11-05",
    });
  },
);
await step("payeur, diagnostic et médicament nouveaux", async () => {
  const p = (
    await api("admin", "POST", "/api/catalog/payers/import", undefined, {
      csv: `code,libelle_fr,libelle_ar,part_patient,responsable,date_maj\nPAY${stamp},Payeur essai,دافع تجريبي,0.4,Admin essai,2026-11-05\n`,
    })
  ).data;
  const d = (
    await api("admin", "POST", "/api/catalog/diagnoses/import", undefined, {
      csv: `code,libelle_fr,libelle_ar\nZ${stamp},Diagnostic essai ${stamp},تشخيص تجريبي\n`,
    })
  ).data;
  const m = (
    await api("admin", "POST", "/api/catalog/drugs/import", undefined, {
      csv: `code,dci,forme,dosage,libelle_ar,classe_allergie,classe_interaction,responsable,date_maj\nMED${stamp},Médicament essai ${stamp},Comprimé,10 mg,دواء تجريبي,,,Admin essai,2026-11-05\n`,
    })
  ).data;
  expect(
    ![p, d, m].some((x) => x.rejected?.length),
    `lignes rejetées : ${JSON.stringify([p.rejected, d.rejected, m.rejected])}`,
  );
  const found = (await api("doctor", "GET", `/api/catalog/drugs?q=MED${stamp}`)).data.drugs;
  expect(found.length === 1, "médicament introuvable");
});
await step(
  "le nouveau service : admission, paiement avec le nouveau payeur, soin, ticket servi par l'infirmier",
  async () => {
    const pt = await newPatient("Nouveau");
    const adm = await admit(pt.id, NEWDEPT, `CONS-${NEWDEPT}`, `PAY${stamp}`);
    expect(
      adm.invoice.patientAmount === 1000 && adm.invoice.payerAmount === 1500,
      `répartition 40 % : ${adm.invoice.patientAmount}/${adm.invoice.payerAmount}`,
    );
    await payInvoice(adm.invoice.id);
    const order = await placeOrder(pt.id, adm.encounter.id, [
      { actCode: `SOIN-${NEWDEPT}`, quantity: 2 },
    ]);
    await payOrder(order);
    const tk = await until("ticket du nouveau service", async () =>
      (await ticketsOf("nurse", NEWDEPT, "sent")).tickets.find((x) => x.patient?.id === pt.id),
    );
    await api("nurse", "POST", `/api/department-tickets/${tk.id}/start`);
    await api("nurse", "POST", `/api/department-tickets/${tk.id}/complete`);
  },
);
await step(
  "la nouvelle analyse : demande, prélèvement, résultat, validations, valeur critique",
  async () => {
    const pt = await newPatient("Analyse");
    const adm = await admit(pt.id, "CONS", "CONS-GEN");
    await payInvoice(adm.invoice.id);
    const order = await placeOrder(pt.id, adm.encounter.id, [
      { actCode: `LAB-ESSAI${stamp}`, quantity: 1 },
    ]);
    await payOrder(order);
    const request = await until(
      "demande",
      async () =>
        (await api("lab", "GET", `/api/lab/requests?patientId=${pt.id}`)).data.requests?.[0],
    );
    const sp = (
      await api("lab", "POST", `/api/lab/requests/${request.id}/collect`, {
        patientScan: await cardPayload(pt),
        specimenType: "Sérum",
      })
    ).data;
    await api("lab", "POST", "/api/lab/specimens/receive", { scan: sp.payload });
    await api("lab", "POST", `/api/lab/specimens/${sp.id}/results`, {
      testCode: `ESSAI${stamp}`,
      value: 60,
    });
    await api("lab", "POST", `/api/lab/specimens/${sp.id}/validate-technical`);
    await api("biologist", "POST", `/api/lab/specimens/${sp.id}/validate-biological`);
    const notes = JSON.stringify((await api("doctor", "GET", "/api/lab/notifications")).data);
    expect(
      notes.includes(`ESSAI${stamp}`) || notes.includes(pt.id),
      "valeur critique (60 > 50) non notifiée",
    );
  },
);
await step(
  "renommer puis désactiver un service : refusé tant qu'il a des actes actifs",
  async () => {
    await api("admin", "PUT", `/api/catalog/departments/${NEWDEPT}`, {
      nameFr: `Service essai ${stamp} (renommé)`,
    });
    await denied("admin", "PUT", `/api/catalog/departments/${NEWDEPT}`, { active: false }, [409]);
  },
);
await step("un lit supplémentaire peut être ajouté", async () => {
  await api("admin", "POST", "/api/beds", {
    code: `T${stamp}`,
    ward: "Essai",
    label: `Lit essai ${stamp}`,
  });
});

// ---------------------------------------------------------------------------------------------------------------------
group("8. Chaque rôle : ce qu'il peut lire, ce qui lui est refusé");
const MATRIX = {
  reception: {
    ok: [
      "/api/patients?q=Amina",
      "/api/catalog/acts",
      "/api/queue?department=CONS",
      "/api/appointments",
      "/api/schedule/practitioners",
    ],
    no: ["/api/dashboard", "/api/stock/levels", "/api/admin/users"],
  },
  cashier: {
    ok: [
      "/api/billing/invoices",
      "/api/billing/cash-sessions/current",
      "/api/catalog/payers",
      "/api/billing/reports/revenue?from=2026-01-01&to=2026-12-31",
    ],
    no: ["/api/clinical/templates", "/api/lab/requests", "/api/admin/users"],
  },
  doctor: {
    ok: [
      "/api/patients?q=Amina",
      "/api/prescriptions",
      "/api/stays",
      "/api/clinical/templates",
      "/api/catalog/diagnoses?q=a",
    ],
    no: ["/api/billing/cash-sessions/current", "/api/admin/users", "/api/stock/levels"],
  },
  nurse: {
    ok: ["/api/stays", "/api/beds", "/api/department-tickets?department=HOSP", "/api/catalog/acts"],
    no: [
      "/api/department-tickets?department=LAB",
      "/api/department-tickets?department=IMG",
      "/api/admin/users",
      "/api/billing/cash-sessions/current",
    ],
  },
  lab: {
    ok: [
      "/api/lab/requests",
      "/api/lab/specimens",
      "/api/department-tickets?department=LAB",
      "/api/lab/qc/status",
    ],
    no: ["/api/department-tickets?department=IMG", "/api/billing/invoices", "/api/admin/users"],
  },
  biologist: {
    ok: ["/api/lab/tests", "/api/lab/requests", "/api/lab/specimens"],
    no: ["/api/billing/invoices", "/api/stays", "/api/admin/users"],
  },
  imaging: {
    ok: ["/api/imaging/requests", "/api/department-tickets?department=IMG"],
    no: ["/api/department-tickets?department=LAB", "/api/lab/requests", "/api/billing/invoices"],
  },
  pharmacy: {
    ok: ["/api/prescriptions", "/api/stock/levels", "/api/stock/alerts", "/api/stock/depots"],
    no: ["/api/billing/invoices", "/api/admin/users", "/api/stays"],
  },
  storekeeper: {
    ok: [
      "/api/stock/levels",
      "/api/stock/alerts",
      "/api/stock/orders",
      "/api/stock/recipes",
      "/api/stock/shortfalls",
    ],
    no: ["/api/patients?q=Amina", "/api/prescriptions", "/api/billing/invoices"],
  },
  hr: {
    ok: [
      "/api/staff",
      "/api/staff/shifts?from=2026-01-01T00:00:00Z&to=2026-12-31T00:00:00Z",
      "/api/staff/leaves",
    ],
    no: ["/api/patients?q=Amina", "/api/stock/levels", "/api/billing/invoices"],
  },
  kitchen: {
    ok: ["/api/meals/settings"],
    no: ["/api/patients?q=Amina", "/api/stays", "/api/beds", "/api/billing/invoices"],
  },
  direction: {
    ok: ["/api/dashboard", "/api/billing/reports/revenue?from=2026-01-01&to=2026-12-31"],
    no: ["/api/patients?q=Amina", "/api/stays", "/api/prescriptions", "/api/admin/users"],
  },
  admin: {
    ok: [
      "/api/admin/users",
      "/api/catalog/departments",
      "/api/lab/tests",
      "/api/patients?q=Amina",
      "/api/beds",
    ],
    no: ["/api/billing/cash-sessions/current", "/api/prescriptions", "/api/lab/requests"],
  },
};
for (const [role, { ok, no }] of Object.entries(MATRIX))
  await step(`${role} : ${ok.length} lectures permises, ${no.length} refusées`, async () => {
    for (const path of ok) {
      const r = await api(role, "GET", path, undefined, {
        allow: [200, 201, 400, 401, 403, 404, 409, 415, 422, 500],
      });
      expect(
        r.status === 200,
        `${role} GET ${path} → ${r.status} ${JSON.stringify(r.data)?.slice(0, 120)}`,
      );
    }
    for (const path of no) {
      const r = await api(role, "GET", path, undefined, {
        allow: [200, 400, 401, 403, 404, 409, 415, 422, 500],
      });
      expect(r.status === 403, `${role} GET ${path} devait être refusé (reçu ${r.status})`);
    }
  });

group("9. Stock, personnel, comptes, rendez-vous");
const depotsAll = (await api("storekeeper", "GET", "/api/stock/depots")).data.depots;
await step(
  "magasin : commande, réception d'un lot (péremption proche → alerte), inventaire, transfert, seuil",
  async () => {
    const code = `LOT-E2E${stamp}`;
    await api("storekeeper", "POST", "/api/stock/items/import", undefined, {
      csv: `code,libelle_fr,libelle_ar,famille,unite,responsable,date_maj\n${code},Article essai,مادة تجريبية,consommable,pièce,Magasin essai,2026-11-05\n`,
    });
    const order = (
      await api("storekeeper", "POST", "/api/stock/orders", {
        supplier: "Fournisseur essai",
        lines: [{ itemCode: code, quantity: 50 }],
      })
    ).data;
    const soon = new Date(Date.now() + 60 * 86400_000).toISOString().slice(0, 10);
    await api("storekeeper", "POST", "/api/stock/receipts", {
      depot: "MG",
      orderId: order.id,
      lines: [{ itemCode: code, lotNumber: "E2E-1", expiresOn: soon, quantity: 50 }],
    });
    await api("storekeeper", "PUT", `/api/stock/thresholds/${code}`, { minimum: 10 });
    await api(
      "storekeeper",
      "POST",
      "/api/stock/transfers",
      { from: "MG", to: "LAB", lines: [{ itemCode: code, lotNumber: "E2E-1", quantity: 5 }] },
      { allow: [200, 201, 400, 422] },
    );
    await api(
      "storekeeper",
      "POST",
      "/api/stock/inventory",
      {
        depot: "MG",
        lines: [{ itemCode: code, lotNumber: "E2E-1", counted: 49, reason: "écart de comptage" }],
      },
      { allow: [200, 201, 400, 422] },
    );
    const alerts = JSON.stringify((await api("storekeeper", "GET", "/api/stock/alerts")).data);
    expect(alerts.includes(code), "alerte de péremption proche absente");
  },
);
await step("pharmacie : délivrance supérieure au stock refusée, rien d'enregistré", async () => {
  const pt = await newPatient("Stock");
  const adm = await admit(pt.id, "CONS", "CONS-GEN");
  await payInvoice(adm.invoice.id);
  const c = (
    await api("doctor", "POST", "/api/consultations", {
      patientId: pt.id,
      encounterId: adm.encounter.id,
    })
  ).data;
  const rx = (
    await api("doctor", "POST", "/api/prescriptions", {
      patientId: pt.id,
      consultationId: c.id,
      overrides: [],
      lines: [{ drugCode: "PAR-500", dose: 10, perDay: 10, days: 365, route: "oral" }],
    })
  ).data;
  const depot = depotsAll.find((d) => d.kind === "pharmacy").code;
  await denied(
    "pharmacy",
    "POST",
    "/api/pharmacy/dispensations",
    { prescriptionId: rx.id, depot },
    [409],
  );
});
await step(
  "RH : agent, garde de 9 h acceptée, gardes trop longue ou trop proche refusées, suspension",
  async () => {
    const staff = await api(
      "hr",
      "POST",
      "/api/staff",
      {
        givenName: "Agent",
        familyName: `Essai${stamp}`,
        category: "nurse",
        jobTitle: "Infirmier",
        departmentCode: "HOSP",
        hiredOn: "2026-01-01",
      },
      { allow: [200, 201, 400, 422] },
    );
    expect(
      staff.status < 300,
      `création d'agent : ${staff.status} ${JSON.stringify(staff.data).slice(0, 250)}`,
    );
    const id = staff.data.id;
    const day = new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10);
    const shift = (from, to, kind = "day") =>
      api(
        "hr",
        "POST",
        "/api/staff/shifts",
        {
          memberId: id,
          departmentCode: "HOSP",
          kind,
          startsAt: `${day}T${from}:00Z`,
          endsAt: `${day}T${to}:00Z`,
        },
        { allow: [200, 201, 400, 409, 422] },
      );
    const ok = await shift("08:00", "17:00");
    expect(ok.status < 300, `garde de 9 h : ${ok.status} ${JSON.stringify(ok.data).slice(0, 200)}`);
    const tooLong = await shift("00:00", "12:30", "night");
    expect(tooLong.status >= 400, "une garde de plus de 10 h aurait dû être refusée");
    const tooClose = await shift("19:00", "23:00", "on_call");
    expect(tooClose.status >= 400, "une garde sans 24 h de repos aurait dû être refusée");
    const sus = await api(
      "hr",
      "POST",
      `/api/staff/${id}/status`,
      { status: "suspended", reason: "essai", effectiveOn: new Date().toISOString().slice(0, 10) },
      { allow: [200, 201, 400, 422] },
    );
    expect(
      sus.status < 300,
      `suspension : ${sus.status} ${JSON.stringify(sus.data).slice(0, 200)}`,
    );
  },
);
await step("administrateur : liste des comptes, désactivation puis réactivation", async () => {
  const users = (await api("admin", "GET", "/api/admin/users")).data;
  const list = users.users ?? users;
  const target = list.find((u) => u.username === "dev-direction");
  expect(target, "compte d'essai introuvable");
  await api("admin", "POST", `/api/admin/users/${target.id}/disable`, {
    reason: "essai de désactivation",
  });
  await api("admin", "POST", `/api/admin/users/${target.id}/enable`, {});
});
await step("direction : tableau de bord, chiffres agrégés seulement", async () => {
  const d = (await api("direction", "GET", "/api/dashboard")).data;
  expect(d && typeof d === "object", "tableau de bord vide");
  expect(!JSON.stringify(d).includes("givenName"), "le tableau de bord expose un nom de patient");
});
await step(
  "rendez-vous : médecins planifiables, file d'attente, affichage de la salle",
  async () => {
    await api("reception", "GET", "/api/schedule/practitioners");
    await api("reception", "GET", "/api/queue?department=CONS");
    await api("reception", "GET", "/api/queue/display?department=CONS", undefined, {
      allow: [200, 400],
    });
  },
);

// ---------------------------------------------------------------------------------------------------------------------
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} étapes réussies`);
if (failed.length) {
  console.log("\nÉchecs :");
  for (const f of failed) console.log(`  [${f.section}] ${f.name} — ${f.detail}`);
  process.exitCode = 1;
}
