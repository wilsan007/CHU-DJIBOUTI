// Responsive : tous les écrans et sous-onglets de chaque rôle, de 320 à 1920 px, téléphone couché, zoom à 200 % et texte
// agrandi, en français (clair) et en arabe (sombre). Pour aller vite, un processus par groupe de rôles :
// À lancer après les autres scripts (patients, factures, séjours en cours) : un écran vide ne prouve pas grand-chose.
//   ONLY=dev-doctor,dev-nurse node apps/portal/e2e/responsive.mjs
//   ONLY=patient node apps/portal/e2e/responsive.mjs        (espace patient, API simulée)
// SIZES=320,390 et LANGS=fr limitent la passe ; SHOTS_DIR garde une capture par vue et par largeur.
/* global window, innerWidth, innerHeight, getComputedStyle, NodeFilter, URL */
import assert from "node:assert/strict";
import { chromium, login, PORTAL, SHOTS } from "./lib.mjs";

const ALL = [
  { name: "320", width: 320, height: 568 },
  { name: "360", width: 360, height: 740 },
  { name: "390", width: 390, height: 844 },
  { name: "couche", width: 844, height: 390 },
  { name: "zoom200", width: 640, height: 450 },
  { name: "texte150", width: 390, height: 844, text: 150 },
  { name: "768", width: 768, height: 1024 },
  { name: "1024", width: 1024, height: 768 },
  { name: "1280", width: 1280, height: 900 },
  { name: "1440", width: 1440, height: 900 },
  { name: "1920", width: 1920, height: 1080 },
];
const pick = (v) => v?.split(",");
const SIZES = ALL.filter((s) => pick(process.env.SIZES)?.includes(s.name) ?? true);
const LANGS = pick(process.env.LANGS) ?? ["fr", "ar"];
const USERS = pick(process.env.ONLY) ?? [
  "dev-reception",
  "dev-cashier",
  "dev-doctor",
  "dev-nurse",
  "dev-lab",
  "dev-biologist",
  "dev-pharmacy",
  "dev-storekeeper",
  "dev-hr",
  "dev-biomedical",
  "dev-quality",
  "dev-mortuary",
  "dev-kitchen",
  "dev-imaging",
  "dev-direction",
  "dev-admin",
  "patient",
];

/** Contrôles dans la page : renvoie des phrases, une par défaut. */
function inspect(touch) {
  const out = [];
  const say = (kind, el, more = "") =>
    out.push(
      `${kind} <${el.tagName.toLowerCase()}${typeof el.className === "string" && el.className ? `.${el.className.trim().replace(/\s+/g, ".")}` : ""}> « ${(el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || "").trim().replace(/\s+/g, " ").slice(0, 40)} » ${more}`,
    );
  if (document.documentElement.scrollWidth > innerWidth + 1)
    out.push(`page plus large que l'écran : ${document.documentElement.scrollWidth}`);
  const root = document.querySelector("dialog[open]") ?? document.body;
  const hiddenOnPurpose = (el) => {
    if (!el.checkVisibility()) return true; // volet replié
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.clipPath !== "none" || s.visibility === "hidden" || e.classList.contains("skip"))
        return true;
    }
    return false;
  };
  /** Dans un cadre qui défile en largeur : on peut l'atteindre. */
  const scroller = (el) => {
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement)
      if (/auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1)
        return e;
    return null;
  };
  const scrollerY = (el) => {
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement)
      if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1)
        return e;
    return null;
  };
  // Textes : dans l'écran, dans leur carte ou leur bouton, pas coupés.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    if (!walker.currentNode.data.trim() || !el || el.closest("svg, option, script, style"))
      continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    const r = range.getBoundingClientRect();
    if (r.width === 0 || seen.has(el) || hiddenOnPurpose(el)) continue;
    seen.add(el);
    if (!scroller(el)) {
      if (r.right > innerWidth + 1 || r.left < -1) say("texte hors écran", el);
      const box = el.closest("button, .badge, .flag, .card, .pane, .toast, dialog, .tile, .bed");
      const b = box?.getBoundingClientRect();
      if (b && (r.right > b.right + 1 || r.left < b.left - 1)) say("texte qui déborde", el);
    }
    for (let e = el; e && e !== root; e = e.parentElement) {
      const s = getComputedStyle(e);
      const c = e.getBoundingClientRect();
      if (/hidden|clip/.test(s.overflowX) && (r.right > c.right + 1 || r.left < c.left - 1)) {
        say("texte coupé en largeur", el);
        break;
      }
      if (/hidden|clip/.test(s.overflowY) && (r.bottom > c.bottom + 3 || r.top < c.top - 3)) {
        say("texte coupé en hauteur", el);
        break;
      }
      if (/auto|scroll/.test(s.overflow)) break;
    }
  }
  // Commandes : dans l'écran, assez grandes au doigt, sans chevauchement.
  const controls = [
    ...root.querySelectorAll("button, a[href], select, input, textarea, summary, [role=option]"),
  ].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && !hiddenOnPurpose(el);
  });
  const boxes = [];
  for (const el of controls) {
    const choice = el.matches("input[type=checkbox], input[type=radio]");
    const target = choice ? (el.closest("label") ?? el) : el;
    const r = target.getBoundingClientRect();
    const inScroller = scroller(el);
    if (!inScroller && (r.right > innerWidth + 1 || r.left < -1)) say("commande hors écran", el);
    if (touch) {
      const min = choice ? 38 : 43.5;
      if (r.height < min || r.width < min)
        say("cible trop petite", el, `${Math.round(r.width)}x${Math.round(r.height)}`);
      if (
        el.matches("input:not([type=checkbox], [type=radio]), select, textarea") &&
        Number.parseFloat(getComputedStyle(el).fontSize) < 16
      )
        say("champ sous 16 px (zoom iOS)", el);
    }
    if (el.closest("main") && !choice && !el.closest(".sticky-actions")) {
      // Dans un cadre qui défile, seule la partie visible peut recouvrir une autre commande.
      const f = inScroller?.getBoundingClientRect();
      const left = Math.max(r.left, f?.left ?? r.left);
      const right = Math.min(r.right, f?.right ?? r.right);
      const v = scrollerY(el)?.getBoundingClientRect();
      const top = Math.max(r.top, v?.top ?? r.top);
      const bottom = Math.min(r.bottom, v?.bottom ?? r.bottom);
      if (right > left && bottom > top) boxes.push([el, { left, right, top, bottom }]);
    }
  }
  for (let i = 0; i < boxes.length; i += 1)
    for (let j = i + 1; j < Math.min(boxes.length, i + 12); j += 1) {
      const [a, ra] = boxes[i];
      const [b, rb] = boxes[j];
      if (a.contains(b) || b.contains(a)) continue;
      if (
        Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left) > 2 &&
        Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top) > 2
      )
        say("commandes superposées", a, `et « ${(b.textContent || "").trim().slice(0, 30)} »`);
    }
  // En bas de page, le dernier contenu reste au-dessus de la navigation.
  const main = document.querySelector("main");
  const nav = document.querySelector(".dock");
  if (root === document.body && main && nav && getComputedStyle(nav).position === "fixed") {
    const y = window.scrollY;
    window.scrollTo(0, document.documentElement.scrollHeight);
    const last = Math.max(
      ...[...main.querySelectorAll("*")]
        .filter((e) => e.childElementCount === 0 && !hiddenOnPurpose(e) && !e.closest(".empty"))
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.bottom < innerHeight * 3)
        .map((r) => r.bottom),
      0,
    );
    if (!main.querySelector(".scroll, .order-scroll") && last > nav.getBoundingClientRect().top + 1)
      out.push("fin de page cachée par la navigation");
    // Chaque action principale peut être touchée : rien ne la recouvre une fois amenée à l'écran.
    for (const el of [...main.querySelectorAll("button.primary")].slice(0, 6)) {
      if (hiddenOnPurpose(el) || el.getBoundingClientRect().width === 0) continue;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!el.contains(hit) && !hit?.contains(el)) say("action recouverte", el);
    }
    window.scrollTo(0, y);
  }
  return out;
}

const browser = await chromium.launch();
const problems = [];
const checks = {};
const views = [];

/** Données affichées : contrôler des lignes grises d'attente ne prouverait rien. */
const loaded = (page) =>
  page.waitForFunction(
    () => !document.querySelector("main .skeleton, dialog .skeleton, main [data-unread]"),
    null,
    {
      timeout: 20_000,
    },
  );

async function check(page, who, lang, view) {
  if (view !== "hors ligne" && view !== "session expirée") await loaded(page);
  views.push(`${who.replace("dev-", "")} ${view}`);
  for (const size of SIZES) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.evaluate((v) => {
      document.documentElement.style.fontSize = v ? `${v}%` : "";
    }, size.text ?? 0);
    await page.waitForTimeout(90);
    const touch = size.width <= 1024 && size.name !== "zoom200";
    checks[size.name] ??= { vues: 0, defauts: 0 };
    checks[size.name].vues += 1;
    for (const p of new Set(await page.evaluate(inspect, touch))) {
      checks[size.name].defauts += 1;
      problems.push(`${size.name} ${lang} ${who} [${view}] ${p}`);
    }
    // L'onglet actif doit rester visible dans sa barre, même après une rotation. La barre se recale à l'image suivante :
    // sur une machine chargée, cela peut dépasser l'attente ci-dessus. Un onglet vraiment perdu l'est encore après 2 secondes.
    const lostTab = () =>
      page.evaluate(() => {
        const bar = document.querySelector("main .subtabs");
        const tab = bar?.querySelector(".active");
        if (!bar || !tab) return null;
        const a = bar.getBoundingClientRect();
        const b = tab.getBoundingClientRect();
        return b.left < a.left - 1 || b.right > a.right + 1 ? tab.textContent : null;
      });
    let lost = await lostTab();
    for (let i = 0; lost && i < 20; i += 1) {
      await page.waitForTimeout(100);
      lost = await lostTab();
    }
    if (lost) {
      checks[size.name].defauts += 1;
      problems.push(`${size.name} ${lang} ${who} [${view}] onglet actif hors de vue : ${lost}`);
    }
    if (SHOTS) await page.evaluate(() => window.scrollTo(0, 0));
    if (SHOTS)
      await page.screenshot({
        path: `${SHOTS}/r-${size.name}-${lang}-${who.replace("dev-", "")}-${view.replace(/[^\p{L}\d]+/gu, "_")}.png`,
        fullPage: size.height > 500,
      });
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize({ width: 390, height: 844 });
}

async function staff(user, lang) {
  const page = await login(
    browser,
    user,
    lang,
    { width: 390, height: 844 },
    lang === "ar" ? "dark" : "light",
  );
  const nav = page.locator("nav[aria-label='principal'] button");
  const many = await nav.count();
  for (let i = 0; i < many; i += 1) {
    await nav.nth(i).click();
    await page.waitForTimeout(600);
    const tabs = page.locator("main .subtabs button");
    const count = await tabs.count();
    for (let j = 0; j < Math.max(1, count); j += 1) {
      if (count) {
        await tabs.nth(j).click();
        await page.waitForTimeout(450);
      }
      const view = count ? `${i}.${j}` : `${i}`;
      // Volets repliables ouverts : leur contenu doit tenir aussi.
      await page.evaluate(() =>
        document.querySelectorAll("main details").forEach((d, k) => k < 8 && (d.open = true)),
      );
      await check(page, user, lang, view);
      const create = page.locator(".list-pane button.primary").first();
      if (await create.count()) {
        await create.click();
        await page.waitForTimeout(250);
        await check(page, user, lang, `${view} création`);
        const back = page.locator(".back-to-list");
        if (await back.isVisible()) await back.click();
      }
      const rows = page.locator(".list-pane button.row, .list-pane [data-stay]");
      const total = await rows.count();
      if (total) {
        // Une autre passe peut avoir appelé le même patient (refus normal) : on essaie le suivant.
        for (let k = 0; k < Math.min(total, 6); k += 1) {
          if (await page.locator(".split[data-view=detail] .back-to-list").count()) break;
          await rows.nth(k).click();
          await page
            .locator(".split[data-view=detail] .back-to-list")
            .waitFor({ timeout: 2500 })
            .catch(() => {});
        }
        assert.equal(
          await page.locator(".split[data-view=detail] .back-to-list").count(),
          1,
          "une fiche doit s'ouvrir",
        );
        await page.waitForTimeout(500);
        assert.equal(
          await page.locator(".list-pane").isVisible(),
          false,
          "détail seul au téléphone",
        );
        await check(page, user, lang, `${view} détail`);
        await page.click(".back-to-list");
        assert.equal(await page.locator(".list-pane").isVisible(), true, "retour à la liste");
        await page.click(".open-detail");
        assert.equal(await page.locator(".detail-pane").isVisible(), true, "dossier retrouvé");
        await page.click(".back-to-list");
      }
    }
  }
  // Boîtes communes.
  await page.click(".palette-open");
  await page.locator("dialog[data-palette]").waitFor();
  await check(page, user, lang, "palette");
  await page.locator("[data-command='shortcuts']").click();
  await page.locator("dialog[data-shortcuts]").waitFor();
  await check(page, user, lang, "raccourcis");
  await page.keyboard.press("Escape");
  if (user === "dev-admin") {
    // Confirmation : ouverte, contrôlée, annulée. Rien n'est désactivé.
    await nav
      .filter({ hasText: lang === "ar" ? "الحسابات" : "Comptes" })
      .first()
      .click();
    const line = page.locator("main li, main [data-user]").filter({ hasText: "dev-nurse" }).first();
    await line.locator("input").first().fill("Essai d'affichage");
    await line.locator("button").first().click();
    const box = page.locator("dialog[data-confirm]");
    await box.waitFor();
    await check(page, user, lang, "confirmation");
    await box.locator("[data-confirm-no]").click();
  }
  if (user === "dev-reception") {
    await page.evaluate(() => {
      const key = Object.keys(window.sessionStorage).find((k) => k.startsWith("oidc.user:"));
      const value = JSON.parse(window.sessionStorage.getItem(key));
      delete value.refresh_token;
      value.expires_at = 1;
      window.sessionStorage.setItem(key, JSON.stringify(value));
    });
    await page.context().setOffline(true);
    await check(page, user, lang, "hors ligne");
    await page.context().setOffline(false);
    await nav.first().click();
    await page.locator(".search input").first().fill("Essai");
    await page.locator("dialog[data-session]").waitFor();
    await check(page, user, lang, "session expirée");
  }
  await page.context().close();
}

async function patient(lang) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: lang === "ar" ? "dark" : "light",
  });
  await context.addInitScript((l) => localStorage.setItem("lang", l), lang);
  const page = await context.newPage();
  const at = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const long = "Dr Abdourahman Mohamed-Ali Houssein Guelleh";
  const appt = (id, status) => ({ id, startsAt: at, status, practitionerName: long });
  const test = (labelFr, labelAr, value, flag) => ({
    requestNumber: "R-1",
    labelFr,
    labelAr,
    value,
    unit: "mmol/L",
    flag,
    validatedAt: at,
  });
  const bill = (number, status) => ({
    number,
    issuedAt: at,
    status,
    total: 1_250_000,
    patientAmount: 1_250_000,
    amountDue: status === "paid" ? 0 : 1_250_000,
  });
  const answers = {
    "/api/portal/otp/request": {},
    "/api/portal/otp/verify": { token: "essai" },
    "/api/portal/me": { name: "Fatouma-Zahra Abdourahman Houssein", identifier: "000123" },
    "/api/portal/me/appointments": {
      appointments: [appt("1", "booked"), appt("2", "no_show"), appt("3", "cancelled")],
    },
    "/api/portal/practitioners": {
      practitioners: [
        {
          id: "p",
          name: long,
          departmentCode: "A",
          departmentNameFr: long,
          departmentNameAr: long,
        },
        { id: "q", name: "Dr", departmentCode: "B", departmentNameFr: "B", departmentNameAr: "B" },
      ],
    },
    "/api/portal/practitioners/p/slots": {
      slots: Array.from({ length: 14 }, (_, i) => ({
        startsAt: new Date(Date.UTC(2030, 0, 7, 5, i * 20)).toISOString(),
      })),
    },
    "/api/portal/me/results": {
      results: [
        test("Glycémie", "سكر الدم", 7.7, "high"),
        test(
          "Recherche de bacilles acido-alcoolo-résistants",
          "البحث عن عصيات السل",
          "négatif",
          "normal",
        ),
      ],
      withheld: 1,
      pendingCount: 2,
    },
    "/api/portal/me/invoices": {
      invoices: [bill("F-000001", "pending"), bill("F-000002", "paid")],
    },
  };
  await page.route("**/api/portal/**", (r) => {
    const json = answers[new URL(r.request().url()).pathname];
    return r.fulfill(json ? { json } : { status: 404, json: {} });
  });
  await page.goto(`${PORTAL}/patient`);
  await page.locator("[data-patient-login] input").fill("000123");
  await check(page, "patient", lang, "connexion");
  await page.locator("[data-patient-login] button[type=submit]").click();
  await page.locator("input.otp").fill("123456");
  await check(page, "patient", lang, "code");
  await page.locator("[data-patient-login] button[type=submit]").click();
  await page.locator("[data-appointment='1']").waitFor();
  await page.locator("select").first().selectOption("A");
  await page.locator("select").last().selectOption("p");
  await page.locator("input[type=date]").fill("2030-01-07");
  await page.locator("[data-slot]").first().waitFor();
  for (const [i, name] of ["rendez-vous", "résultats", "factures"].entries()) {
    await page.locator(".subtabs button").nth(i).click();
    await page.waitForTimeout(200);
    await check(page, "patient", lang, name);
  }
  // Écran d'attente du portail du personnel, puis échec de connexion.
  const boot = await context.newPage();
  await boot.route("**/realms/chu/**", () => {});
  await boot.goto(PORTAL);
  await boot.locator(".boot").waitFor();
  await check(boot, "patient", lang, "attente");
  const failed = await context.newPage();
  await failed.route("**/realms/chu/**", (r) => r.abort());
  await failed.goto(PORTAL);
  await failed.locator(".boot [role=alert]").waitFor();
  await check(failed, "patient", lang, "échec de connexion");
  await context.close();
}

try {
  await Promise.all(
    LANGS.map(async (lang) => {
      for (const user of USERS) await (user === "patient" ? patient(lang) : staff(user, lang));
    }),
  );
} finally {
  await browser.close();
}
console.log(`Vues : ${[...new Set(views)].join(", ")}`);
for (const [size, c] of Object.entries(checks))
  console.log(`  ${size.padEnd(9)}${c.vues} vues, ${c.defauts} défauts`);
assert.equal(problems.length, 0, `${problems.length} défauts :\n${problems.join("\n")}`);
