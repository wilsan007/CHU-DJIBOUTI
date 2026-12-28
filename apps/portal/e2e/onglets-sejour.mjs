/* global axe, innerWidth */
// Chaque sous-onglet d'un séjour, avec ses boutons, pour le médecin et l'infirmier : ordinateur et téléphone, français et
// arabe. Vérifie l'accessibilité (axe), le débordement, les textes non traduits, l'explication des boutons inactifs et la
// présence des boutons attendus. À lancer après suivi-hospitalisation.mjs (il faut un séjour en cours).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium, login, shot } from "./lib.mjs";

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const TABS = [
  "file",
  "nursing",
  "icu",
  "notes",
  "treatments",
  "meals",
  "operations",
  "transfusion",
  "rehab",
  "results",
  "summary",
];
/** Ce que chaque rôle doit trouver, ou ne pas trouver, dans l'onglet. */
const EXPECTED = {
  "dev-doctor": {
    notes: ["[data-save-note]"],
    treatments: ["[data-open-prescribe]", "[data-tab='today']"],
    meals: ["[data-stay-diet]", "[data-stay-fast]", "[data-stay-allergies]"],
    rehab: ["[data-new-rehab]"],
    summary: ["[data-summary]"],
  },
  "dev-nurse": {
    file: ["[data-move-bed]"],
    nursing: ["[data-save-nursing]", "[data-vital='spo2']"],
    icu: ["[data-not-validated]", "[data-icu-grid]", "[data-save-icu]"],
    treatments: ["[data-doses]"],
  },
};
const FORBIDDEN = { "dev-nurse": ["[data-save-note]", "[data-prescribe]", "[data-sign-summary]"] };

const browser = await chromium.launch();
const problems = [];
let views = 0;
async function pass(user, lang, width) {
  const page = await login(browser, user, lang, { width, height: 800 });
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => problems.push(`${user} ${lang} ${width} : ${e.message}`));
  await page.locator("nav[aria-label='principal'] button:has(.icon-hosp)").click();
  await page.locator("[data-stay]").first().click();
  await page.locator("[data-stay-panel]").waitFor();
  for (const tab of TABS) {
    await page.locator(`[data-stay-panel] [data-tab='${tab}']`).click();
    await page.waitForFunction(() => !document.querySelector("[data-stay-panel] .skeleton"));
    await page.waitForTimeout(300);
    const where = `${user} ${lang} ${width} [${tab}]`;
    views += 1;
    for (const s of EXPECTED[user][tab] ?? [])
      if (!(await page.locator(s).first().isVisible())) problems.push(`${where} absent : ${s}`);
    for (const s of FORBIDDEN[user] ?? [])
      if (await page.locator(s).count()) problems.push(`${where} ne devrait pas voir : ${s}`);
    if (!(await page.evaluate(() => "axe" in globalThis)))
      await page.addScriptTag({ content: AXE });
    const found = await page.evaluate(async () => {
      const out = [];
      for (const b of document.querySelectorAll("[data-stay-panel] .subtabs.all .tab")) {
        const r = b.getBoundingClientRect();
        if (r.left < 0 || r.right > innerWidth || b.scrollWidth > b.clientWidth + 1)
          out.push(`onglet coupé : ${b.textContent}`);
      }
      for (const box of document.querySelectorAll("[data-nursing] .scroll"))
        if (innerWidth > 900 && box.scrollWidth > box.clientWidth + 1)
          out.push(`feuille de soins trop large de ${box.scrollWidth - box.clientWidth} px`);
      const over = document.documentElement.scrollWidth - innerWidth;
      if (over > 1) out.push(`déborde de ${over} px`);
      const raw = document.body.innerText.match(
        /\b(undefined|NaN|\[object Object\]|(?:stay|icu|rehab|round|theatre|steri|plan|hosp|meals|blood)\.[a-zA-Z.]+)\b/g,
      );
      if (raw) out.push(`texte brut : ${[...new Set(raw)].join(", ")}`);
      for (const b of document.querySelectorAll("main button:disabled"))
        if (!b.getAttribute("aria-describedby") && !b.title)
          out.push(`bouton inactif sans explication : ${b.textContent}`);
      const r = await axe.run(document.querySelector("main"), {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
      });
      for (const v of r.violations) out.push(`axe ${v.id} : ${v.nodes[0]?.html.slice(0, 120)}`);
      return out;
    });
    for (const f of found) problems.push(`${where} ${f}`);
    await shot(page, `onglet-${user}-${lang}-${width}-${tab}`);
  }
  await page.context().close();
}
try {
  await Promise.all(
    ["dev-doctor", "dev-nurse"].flatMap((user) => [pass(user, "fr", 1280), pass(user, "ar", 360)]),
  );
} finally {
  await browser.close();
}
assert.equal(problems.length, 0, `${problems.length} défauts :\n${problems.join("\n")}`);
console.log(`OK : ${views} vues du séjour, aucun défaut.`);
