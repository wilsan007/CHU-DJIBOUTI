import { both, when } from "../../common/document.ts";
import { esc } from "../../common/html.ts";
import { formatLocal } from "../../common/time.ts";

/**
 * Fiches papier de secours (P6-08), en français et en arabe, A4, noir et blanc. La mise en page est dans
 * `apps/portal/public/secours/secours.css` : le même fichier sert aux fiches du serveur et aux fichiers gardés d'avance.
 */
export const BLANK_FORMS = ["admission", "record", "order", "receipt"] as const;
export type BlankForm = (typeof BLANK_FORMS)[number];

/** Nom du fichier préparé d'avance, dans `apps/portal/public/secours/`. */
export const BLANK_FILES: Record<BlankForm, string> = {
  admission: "admission.html",
  record: "releve.html",
  order: "demande.html",
  receipt: "recu.html",
};
const TITLES: Record<BlankForm, readonly [string, string]> = {
  admission: ["Admission", "تسجيل الدخول"],
  record: ["Relevé de soins", "سجل الرعاية"],
  order: ["Demande de prestations", "طلب خدمات"],
  receipt: ["Reçu provisoire", "إيصال مؤقت"],
};
/** Constantes du relevé, dans l'ordre de la feuille de soins à l'écran. */
const VITALS: readonly { kinds: readonly string[]; fr: string; ar: string; unit: string }[] = [
  { kinds: ["temperature"], fr: "Temp.", ar: "الحرارة", unit: "°C" },
  { kinds: ["pulse"], fr: "Pouls", ar: "النبض", unit: "/min" },
  { kinds: ["systolic", "diastolic"], fr: "Tension", ar: "الضغط", unit: "mmHg" },
  { kinds: ["spo2"], fr: "SpO₂", ar: "الأكسجين", unit: "%" },
  { kinds: ["weight"], fr: "Poids", ar: "الوزن", unit: "kg" },
  { kinds: ["height"], fr: "Taille", ar: "الطول", unit: "cm" },
];
const ROUTES: Record<string, readonly [string, string]> = {
  oral: ["par la bouche", "عن طريق الفم"],
  injectable: ["injection", "حقنة"],
  cutaneous: ["sur la peau", "على الجلد"],
  other: ["autre voie", "طريق آخر"],
};

const ltr = (s: string): string => `<bdi dir="ltr">${esc(s)}</bdi>`;
const box = '<span class="box"></span>';
const tick = (fr: string, ar: string): string =>
  `<span class="tick">${box} ${esc(fr)} <span class="ar-in" lang="ar">${esc(ar)}</span></span>`;
const field = (fr: string, ar: string, value = "", wide = false): string =>
  `<div class="field${wide ? " wide" : ""}"><span class="label">${esc(fr)} <span class="ar-in" lang="ar">${esc(ar)}</span></span><span class="value">${value}</span></div>`;
/** Français puis arabe sur la même ligne. */
const inline = (fr: string, ar: string): string =>
  `${esc(fr)} <span class="ar-in" lang="ar">${esc(ar)}</span>`;
const section = (fr: string, ar: string, body: string): string =>
  `<h3>${esc(fr)} <span class="ar-in" lang="ar">${esc(ar)}</span></h3>${body}`;
const table = (heads: readonly (readonly [string, string, string?])[], rows: string): string =>
  `<table class="grid"><thead><tr>${heads.map(([fr, ar, c]) => `<th${c ? ` class="${c}"` : ""}>${both(fr, ar)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
const row = (line: number, cells: readonly string[], cls = ""): string =>
  `<tr${cls ? ` class="${cls}"` : ""} data-line="${line}"><td class="line">${line}</td>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;

/** Compte les lignes d'une fiche : chaque ligne porte un numéro, et se ressaisit une seule fois. */
const counter = (): (() => number) => {
  let n = 0;
  return () => (n += 1);
};
const LINE = ["N°", "رقم", "line"] as const;
const REAL_TIME = ["Date et heure réelles", "التاريخ والساعة الفعليان", "time"] as const;
const SIGN = ["Nom et signature", "الاسم والتوقيع", "who"] as const;

const vitalRows = (next: () => number, n: number): string =>
  table(
    [
      LINE,
      REAL_TIME,
      ...VITALS.map((v) => [`${v.fr} (${v.unit})`, v.ar] as const),
      ["Nom et signature", "الاسم والتوقيع"],
    ],
    Array.from({ length: n }, () =>
      row(
        next(),
        ["", ...VITALS.map((v) => (v.kinds.length > 1 ? '<span class="slash">/</span>' : "")), ""],
        "write",
      ),
    ).join(""),
  );
const doseHeads = [
  LINE,
  ["Heure réelle", "الساعة الفعلية", "time"],
  ["Médicament ou soin, dose, voie", "الدواء أو العناية، الجرعة، الطريق"],
  ["Résultat", "النتيجة", "result"],
  ["Motif si pas fait ou autre dose", "السبب إن لم يُنفّذ أو تغيّرت الجرعة"],
  SIGN,
] as const;
const RESULT = `${tick("Fait", "تم")}${tick("Refusé", "رُفض")}${tick("Pas fait", "لم يتم")}`;
const doseRows = (next: () => number, n: number): string =>
  table(
    doseHeads,
    Array.from({ length: n }, () => row(next(), ["", "", RESULT, "", ""], "write")).join(""),
  );
const noteRows = (next: () => number, n: number): string =>
  table(
    [LINE, REAL_TIME, ["Texte", "النص"], SIGN],
    Array.from({ length: n }, () => row(next(), ["", "", ""], "write tall")).join(""),
  );
const prescriptionRows = (next: () => number, n: number): string =>
  table(
    [
      LINE,
      REAL_TIME,
      ["Médicament ou soin", "الدواء أو العناية"],
      ["Dose et voie", "الجرعة والطريق"],
      ["Heures, ou « si besoin »", "الساعات أو «عند الحاجة»"],
      ["Allergies relues", "رُوجعت الحساسية"],
      ["Médecin", "الطبيب", "who"],
    ],
    Array.from({ length: n }, () => row(next(), ["", "", "", "", box, ""], "write")).join(""),
  );

const html = (title: string, css: string, body: string): string =>
  `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${css}">
</head>
<body>
${body}
</body>
</html>
`;
const SERVED = "/secours/secours.css";

const headline = (title: readonly [string, string], number: string): string =>
  `<div class="top"><div><strong>CHU Djibouti</strong> <span class="ar-in" lang="ar">مستشفى جيبوتي الجامعي</span><h1>${both(title[0], title[1])}</h1></div>
<div class="number">${number}</div></div>`;
/** Sans numéro imprimé : le service, le jour et le rang, écrits à la main, font un numéro que personne d'autre n'aura. */
const numberBox = (number: string | null): string =>
  number
    ? `<span class="label">${both("Fiche n°", "رقم الورقة")}</span><strong data-number>${esc(number)}</strong>`
    : `<span class="label">${both("Fiche n° (à écrire) : M-service-jour et mois-rang", "رقم الورقة (يُكتب): M-القسم-اليوم والشهر-الترتيب")}</span><strong>${ltr("M - ________ - ______ - ____")}</strong><small>${ltr("M-HOSP-2812-01")}</small>`;

const patientFields = (): string =>
  field("Nom et prénom", "الاسم واللقب", "", true) +
  field("N° de dossier, si connu", "رقم الملف إن عُرف") +
  field("Né(e) le, ou âge", "تاريخ الميلاد أو العمر");

function receiptHalf(number: string | null, copy: readonly [string, string]): string {
  return `<div class="half">${headline(TITLES.receipt, numberBox(number))}<p class="copy">${inline(copy[0], copy[1])}</p>
<div class="fields">${patientFields()}${field("Date et heure du paiement", "تاريخ وساعة الدفع")}${field("Demande ou admission, fiche n°", "الطلب أو الدخول، ورقة رقم")}</div>
${table(
  [
    ["Prestation", "الخدمة"],
    ["Quantité", "الكمية", "time"],
    ["Montant (FDJ)", "المبلغ (فرنك)", "who"],
  ],
  '<tr class="write"><td></td><td></td><td></td></tr>'.repeat(3),
)}
<div class="fields">${field("Total reçu (FDJ)", "المبلغ المقبوض (فرنك)")}${field("En toutes lettres", "كتابةً", "", true)}</div>
<p>${tick("Espèces", "نقدًا")}${tick("Mobile", "عبر الهاتف")}${tick("Carte", "بطاقة")}${tick("Exonéré", "معفى")}</p>
<div class="sign"><div>${both("Caisse : nom et signature", "الصندوق: الاسم والتوقيع")}</div><div>${both("Patient ou famille", "المريض أو العائلة")}</div></div></div>`;
}

/** Une fiche vierge : une page, un numéro. */
function blank(form: BlankForm, number: string | null): string {
  const next = counter();
  if (form === "receipt")
    return `<section class="page" data-form="receipt">${receiptHalf(number, ["Exemplaire du patient", "نسخة المريض"])}<hr>${receiptHalf(number, ["Exemplaire de la caisse : à ressaisir", "نسخة الصندوق: للإدخال لاحقًا"])}</section>`;
  const head = headline(TITLES[form], numberBox(number));
  const bodies: Record<Exclude<BlankForm, "receipt">, () => string> = {
    admission: () =>
      `<div class="fields">${patientFields()}${field("Sexe", "الجنس", tick("Femme", "أنثى") + tick("Homme", "ذكر"))}${field("Téléphone", "الهاتف")}${field("Personne à prévenir et téléphone", "شخص يمكن الاتصال به وهاتفه", "", true)}${field("Allergies connues (écrire « aucune connue » si on a demandé)", "الحساسية المعروفة (اكتب «لا شيء معروف» بعد السؤال)", "", true)}</div>
${section(
  "Entrées à ressaisir",
  "بيانات تُدخل لاحقًا",
  table(
    [LINE, ["Quoi", "ماذا"], REAL_TIME, ["Détail", "التفاصيل"], SIGN],
    row(
      next(),
      [
        both("Admission", "الدخول"),
        "",
        both("Service, motif, qui paie :", "القسم، السبب، جهة الدفع:"),
        "",
      ],
      "write big",
    ) +
      row(
        next(),
        [
          both("Entrée au lit", "الدخول إلى السرير"),
          "",
          both("Unité, lit, médecin qui hospitalise :", "الوحدة، السرير، الطبيب:"),
          "",
        ],
        "write big",
      ),
  ),
)}
<p class="note">${both("On paie d'abord à la caisse. Seule exception : l'urgence vitale, écrite et signée par un médecin.", "الدفع أولًا في الصندوق. الاستثناء الوحيد: حالة تهدد الحياة، يكتبها ويوقعها طبيب.")}</p>
<div class="fields">${field("Reçu provisoire n°", "رقم الإيصال المؤقت")}${field("Urgence vitale", "حالة تهدد الحياة", box)}${field("Justification et signature du médecin", "تبرير الطبيب وتوقيعه", "", true)}${field("Remarques", "ملاحظات", "", true)}</div>`,
    record: () =>
      `<div class="fields">${patientFields()}${field("Unité et lit", "الوحدة والسرير")}${field("Séjour n°, si connu", "رقم الإقامة إن عُرف")}${field("Allergies connues", "الحساسية المعروفة", "", true)}</div>
${section("Constantes", "القياسات", vitalRows(next, 6))}
${section("Médicaments et soins donnés", "الأدوية والعناية المقدمة", doseRows(next, 5))}
${section("Transmissions", "ملاحظات التسليم", noteRows(next, 2))}`,
    order: () =>
      `<div class="fields">${patientFields()}${field("Service, ou unité et lit", "القسم أو الوحدة والسرير")}${field("Date et heure de la demande", "تاريخ وساعة الطلب")}${field("Allergies connues", "الحساسية المعروفة", "", true)}</div>
${section(
  "Prestations demandées (une fiche = une demande)",
  "الخدمات المطلوبة (ورقة واحدة = طلب واحد)",
  table(
    [
      ["Analyse, examen ou acte", "التحليل أو الفحص أو العمل"],
      ["Service", "القسم"],
      ["Quantité", "الكمية", "time"],
      ["Fait le, à, par", "أُنجز في، الساعة، بواسطة"],
    ],
    '<tr class="write"><td></td><td></td><td></td><td></td></tr>'.repeat(7),
  ),
)}
<div class="fields">${field("Renseignements utiles", "معلومات مفيدة", "", true)}${field("Médecin : nom et signature", "الطبيب: الاسم والتوقيع", "", true)}</div>
<p class="note">${both("Le service commence après le paiement. Seule exception : l'urgence vitale, écrite et signée par un médecin.", "يبدأ القسم بعد الدفع. الاستثناء الوحيد: حالة تهدد الحياة، يكتبها ويوقعها طبيب.")}</p>
<div class="fields">${field("Payé, reçu provisoire n°", "مدفوع، رقم الإيصال المؤقت")}${field("Urgence vitale", "حالة تهدد الحياة", box)}${field("Justification et signature du médecin", "تبرير الطبيب وتوقيعه", "", true)}${field("Résultat important, dit à (nom, heure)", "نتيجة مهمة أُبلغت إلى (الاسم، الساعة)", "", true)}</div>`,
  };
  return `<section class="page" data-form="${form}">${head}${bodies[form]()}
<p class="foot">${both("Écrivez l'heure réelle sur 24 heures. Gardez la fiche : elle sera ressaisie, puis rangée dans le dossier papier.", "اكتب الساعة الفعلية بنظام 24 ساعة. احتفظ بالورقة: ستُدخل في النظام ثم تُحفظ في الملف الورقي.")}</p></section>`;
}

/** Lot de fiches numérotées, préparé tant que le serveur répond. */
export const renderBlanks = (form: BlankForm, numbers: readonly string[]): string =>
  html(
    `${TITLES[form][0]} ${numbers[0] ?? ""}`,
    SERVED,
    numbers.map((n) => blank(form, n)).join("\n"),
  );
/** Fichier gardé d'avance sur les postes : il s'ouvre et s'imprime sans serveur ni réseau. */
export const renderFile = (form: BlankForm): string =>
  html(`${TITLES[form][0]} (fiche de secours)`, "secours.css", blank(form, null));

/* ------------------------------------------------------------------ fiches de l'unité */

interface PaperOrder {
  label: string;
  dose: number | null;
  route: string | null;
  times: string[];
  asNeeded: boolean;
  instructions: string | null;
}
export interface WardSheet {
  number: string;
  stayNumber: string;
  bed: string;
  patient: string;
  identifier: string;
  birth: string;
  sex: "female" | "male" | null;
  allergies: { label: string }[];
  vitals: { kind: string; value: number; observedAt: Date }[];
  doses: { order: PaperOrder; at: Date; late: boolean }[];
  asNeeded: { order: PaperOrder; lastGivenAt: Date | null }[];
  orders: { number: string; status: string; items: { labelFr: string; labelAr: string }[] }[];
}

const stamp = (d: Date): string => ltr(when(d.toISOString()));
const orderText = (o: PaperOrder): string => {
  const route = o.route ? ROUTES[o.route] : undefined;
  return `<strong dir="auto">${esc(o.label)}</strong>${
    o.dose === null
      ? ""
      : `<br>${both(`${String(o.dose).replace(".", ",")} unité(s)${route ? `, ${route[0]}` : ""}`, `${o.dose} وحدة${route ? `، ${route[1]}` : ""}`)}`
  }${o.instructions ? `<br><em dir="auto">${esc(o.instructions)}</em>` : ""}`;
};
/** Jamais « aucune allergie » : le système sait seulement que rien n'a été enregistré. */
const allergyText = (list: WardSheet["allergies"]): string =>
  list.length > 0
    ? `<strong class="danger" dir="auto">${list.map((a) => esc(a.label)).join(", ")}</strong>`
    : inline("Rien d'enregistré : demandez au patient", "لا شيء مسجل: اسأل المريض");

function lastVitals(s: WardSheet): string {
  const cells = VITALS.flatMap((v) => {
    const found = v.kinds.map((k) => s.vitals.find((x) => x.kind === k));
    const at = found.find(Boolean)?.observedAt;
    if (!at) return [];
    // Haute et basse prises à deux moments différents ne font pas une tension : chacune garde alors son heure.
    const parts = found.every((f) => f?.observedAt.getTime() === at.getTime())
      ? [[found.map((f) => f?.value).join("/"), at] as const]
      : found.flatMap((f, i) =>
          f ? [[i === 0 ? `${f.value}/—` : `—/${f.value}`, f.observedAt] as const] : [],
        );
    return parts.map(
      ([value, when]) =>
        `<span class="vital">${esc(v.fr)} <span class="ar-in" lang="ar">${v.ar}</span> <strong>${ltr(`${value} ${v.unit}`)}</strong> <small>${stamp(when)}</small></span>`,
    );
  });
  return cells.length > 0
    ? `<p>${cells.join(" ")}</p>`
    : `<p>${both("Aucune constante enregistrée.", "لا توجد قياسات مسجلة.")}</p>`;
}

function patientSheet(s: WardSheet, ward: string, at: Date, until: Date): string {
  const next = counter();
  const sex = s.sex === "female" ? "F" : s.sex === "male" ? "M" : "";
  const parts = [
    section("Dernières constantes", "آخر القياسات", lastVitals(s)),
    section(
      "Prises et soins à faire",
      "الأدوية والعناية المطلوبة",
      s.doses.length > 0
        ? table(
            [LINE, ["Prévue", "الموعد", "time"], doseHeads[2], doseHeads[1], ...doseHeads.slice(3)],
            s.doses
              .map((d) =>
                row(next(), [
                  `${stamp(d.at)}${d.late ? `<br><strong class="danger">${both("Pas enregistrée : vérifier avant de donner", "غير مسجلة: تحقق قبل الإعطاء")}</strong>` : ""}`,
                  orderText(d.order),
                  "",
                  RESULT,
                  "",
                  "",
                ]),
              )
              .join(""),
          )
        : `<p>${both("Aucune prise prévue jusqu'à cette limite.", "لا توجد جرعات مقررة حتى هذا الموعد.")}</p>`,
    ),
    s.asNeeded.length > 0
      ? section(
          "Si besoin",
          "عند الحاجة",
          table(
            [
              LINE,
              doseHeads[2],
              ["Dernière prise connue", "آخر جرعة معروفة", "time"],
              doseHeads[1],
              ...doseHeads.slice(3),
            ],
            s.asNeeded
              .flatMap((x) =>
                [1, 2].map(() =>
                  row(next(), [
                    orderText(x.order),
                    x.lastGivenAt ? stamp(x.lastGivenAt) : both("aucune", "لا توجد"),
                    "",
                    RESULT,
                    "",
                    "",
                  ]),
                ),
              )
              .join(""),
          ),
        )
      : "",
    s.orders.length > 0
      ? section(
          "Demandes en cours",
          "الطلبات الجارية",
          `<ul>${s.orders.map((o) => `<li>${ltr(o.number)} : ${o.items.map((i) => `${esc(i.labelFr)} <span class="ar-in" lang="ar">${esc(i.labelAr)}</span>`).join(" ; ")} (${o.status === "awaiting_payment" ? inline("à payer à la caisse", "للدفع في الصندوق") : inline("envoyée au service", "أُرسلت إلى القسم")})</li>`).join("")}</ul>`,
        )
      : "",
    section("Constantes pendant la panne", "القياسات أثناء العطل", vitalRows(next, 6)),
    section(
      "Nouvelles prescriptions du médecin",
      "وصفات جديدة من الطبيب",
      prescriptionRows(next, 3),
    ),
    section("Autres prises et soins", "أدوية وعناية أخرى", doseRows(next, 4)),
    section("Notes et transmissions", "ملاحظات وتسليم", noteRows(next, 4)),
  ].filter(Boolean);
  return `<table class="sheet" data-sheet="${esc(s.number)}"><thead><tr><td>
<div class="top"><div><strong>CHU Djibouti</strong> · ${esc(ward)} · <strong>${inline(`Lit ${s.bed}`, `السرير ${s.bed}`)}</strong><h1 dir="auto">${esc(s.patient)}</h1>${ltr([s.identifier, sex, s.birth, s.stayNumber].filter(Boolean).join(" · "))}</div>
<div class="number">${numberBox(s.number)}</div></div>
<p class="limits">${inline("Allergies", "الحساسية")} : ${allergyText(s.allergies)}</p>
<p class="limits">${both(`État à l'édition : ${when(at.toISOString())}. Prises prévues jusqu'au ${when(until.toISOString())}.`, `الحالة عند الطباعة: ${when(at.toISOString())}. الجرعات المقررة حتى ${when(until.toISOString())}.`)}</p>
</td></tr></thead><tbody>${parts.map((p) => `<tr><td>${p}</td></tr>`).join("\n")}</tbody></table>`;
}

const RULES: readonly (readonly [string, string])[] = [
  [
    "Ces fiches montrent l'état à l'heure d'édition. Ce qui a été prescrit, arrêté ou donné ensuite n'y est pas.",
    "تعرض هذه الأوراق الحالة عند الطباعة. ما وُصف أو أُوقف أو أُعطي بعدها غير موجود فيها.",
  ],
  [
    "Après la limite écrite en haut, ne suivez plus la liste des prises : le médecin réécrit les traitements.",
    "بعد الموعد المكتوب أعلاه لا تتبع قائمة الجرعات: يعيد الطبيب كتابة العلاجات.",
  ],
  [
    "Écrivez l'heure réelle, sur 24 heures, au moment du soin, avec votre nom.",
    "اكتب الساعة الفعلية بنظام 24 ساعة عند تقديم الرعاية، مع اسمك.",
  ],
  [
    "Après la panne, chaque ligne écrite est ressaisie une seule fois avec le numéro de la fiche et celui de la ligne.",
    "بعد العطل يُدخل كل سطر مكتوب مرة واحدة فقط برقم الورقة ورقم السطر.",
  ],
  [
    "À la fiche suivante, détruisez l'ancienne si rien n'y est écrit : elle porte des données de santé.",
    "عند طباعة ورقة جديدة أتلف القديمة إن لم يُكتب عليها شيء: فهي تحمل بيانات صحية.",
  ],
];

/** Une page de garde, puis une fiche par patient. L'en-tête de chaque fiche se répète sur toutes ses pages. */
export function renderWard(input: {
  ward: string;
  at: Date;
  until: Date;
  by: string;
  sheets: readonly WardSheet[];
}): string {
  const { ward, at, until, sheets } = input;
  const { date, time } = formatLocal(at);
  const cover = `<section class="page" data-cover>${headline(["Fiches de secours de l'unité", "أوراق الطوارئ للوحدة"], `<strong>${esc(ward)}</strong>`)}
<p class="limits">${both(`Édition : ${when(at.toISOString())}, par ${input.by}`, `الطباعة: ${when(at.toISOString())}، بواسطة ${input.by}`)}<strong>${both(`Prises prévues jusqu'au ${when(until.toISOString())}`, `الجرعات المقررة حتى ${when(until.toISOString())}`)}</strong></p>
<ol>${RULES.map(([fr, ar]) => `<li>${both(fr, ar)}</li>`).join("")}</ol>
<div class="fields">${field("Panne constatée le, à", "اكتُشف العطل في، الساعة")}${field("Système revenu le, à", "عاد النظام في، الساعة")}</div>
${table(
  [
    ["Lit", "السرير", "time"],
    ["Patient", "المريض"],
    ["Allergies", "الحساسية"],
    ["Prises prévues", "الجرعات المقررة", "time"],
    ["Fiche n°", "رقم الورقة", "who"],
  ],
  sheets
    .map(
      (s) =>
        `<tr><td>${esc(s.bed)}</td><td><strong dir="auto">${esc(s.patient)}</strong><br>${ltr(s.identifier)}</td><td>${allergyText(s.allergies)}</td><td>${s.doses.length}</td><td>${ltr(s.number)}</td></tr>`,
    )
    .join(""),
)}</section>`;
  return html(
    `Fiches de secours ${ward} ${date} ${time}`,
    SERVED,
    [cover, ...sheets.map((s) => patientSheet(s, ward, at, until))].join("\n"),
  );
}
