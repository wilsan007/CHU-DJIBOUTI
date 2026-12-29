/* global URL */
// Serveur en panne : chaque écran de chaque rôle le dit au lieu de rester vide ou de se figer, et le menu reste utilisable.
// Puis chaque bouton est essayé pendant que le serveur refuse d'enregistrer : il doit expliquer son échec (click-all.mjs avec
// PANNE=1, rien n'est écrit). Les rôles sont partagés entre quatre navigateurs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium, login } from "./lib.mjs";

const AT_ONCE = 4;
const USERS = process.env.ONLY?.split(",") ?? [
  "dev-reception",
  "dev-cashier",
  "dev-doctor",
  "dev-nurse",
  "dev-lab",
  "dev-biologist",
  "dev-pharmacy",
  "dev-storekeeper",
  "dev-imaging",
  "dev-hr",
  "dev-biomedical",
  "dev-quality",
  "dev-direction",
  "dev-admin",
  "dev-kitchen",
  "dev-mortuary",
];
const down = (route) =>
  route.fulfill({ status: 503, contentType: "text/html", body: "<html>503</html>" });
const silent = [];
let seen = 0;

async function outage(browser, user) {
  const page = await login(browser, user);
  page.setDefaultTimeout(10_000);
  const crashes = [];
  page.on("pageerror", (e) => crashes.push(e.message.slice(0, 200)));
  let asked = 0;
  const isApi = (url) => url.pathname.startsWith("/api/") && url.pathname !== "/api/me";
  await page.route(isApi, (route) => {
    asked += 1;
    return down(route);
  });
  const nav = page.locator("nav[aria-label='principal'] button");
  const tabs = page.locator("main .subtabs button");
  const count = await nav.count();
  for (let i = count - 1; i >= 0; i -= 1) {
    await nav.nth(i).click();
    await page.waitForTimeout(400);
    const tabCount = Math.max(1, await tabs.count());
    for (let j = 0; j < tabCount; j += 1) {
      asked = 0;
      if ((await tabs.count()) > j) await tabs.nth(j).click();
      await page.waitForTimeout(400);
      const where = `${user} › ${(await nav.nth(i).textContent())?.trim()} › ${j}`;
      seen += 1;
      if (asked > 0 && (await page.locator("main [role=alert]").count()) === 0) silent.push(where);
      assert.equal(await nav.count(), count, `${where} : le menu a disparu`);
    }
  }
  assert.deepEqual(crashes, [], `${user} : une panne ne casse pas la page`);
  await page.unroute(isApi);
  await page.context().close();
}
/** Joue `run` sur chaque rôle, AT_ONCE à la fois. */
const share = async (run) => {
  const waiting = [...USERS];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let user = waiting.shift(); user; user = waiting.shift()) await run(user);
    }),
  );
};
const buttons = (user) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("click-all.mjs", import.meta.url))],
      {
        env: { ...process.env, PANNE: "1", ONLY: user, AUDIT_OUT: "" },
        stdio: "inherit",
      },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${user} : un bouton n'explique pas son échec`)),
    );
  });

const browser = await chromium.launch();
try {
  await share((user) => outage(browser, user));
} finally {
  await browser.close();
}
assert.deepEqual(silent, [], "écrans muets pendant une panne");
console.log(`${seen} vues ouvertes pendant une panne : chacune l'annonce.`);
await share(buttons);
console.log(`Boutons essayés pour ${USERS.length} rôles : chacun explique son échec.`);
