// Couverture du portail pendant les essais navigateur. Actif seulement si COVERAGE_DIR est défini (voir docs/tests/couverture.md).
//
// Les compteurs de Chromium se perdent dans trois cas, d'où un relevé écrit ici plutôt que celui de Playwright :
// - la page se recharge ou va ailleurs : on relève juste avant ;
// - la page se ferme : on relève juste avant ;
// - deux fenêtres ouvertes l'une par l'autre partagent le même moteur : en arrêter une efface les compteurs de l'autre. On
//   relève donc toutes les pages ensemble, sans jamais arrêter, et on relance celles qui restent.
/* global URL */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const portalPath = (url) => {
  const path = URL.canParse(url) ? new URL(url).pathname : "";
  return path.startsWith("/src/") ? `apps/portal${path}` : null;
};

export function withCoverage(browserType, directory) {
  mkdirSync(directory, { recursive: true });
  const sessions = new Map(); // page → promesse d'une session, ou null si la fenêtre est déjà refermée
  const sources = new Map(); // adresse du module → promesse du code reçu par le navigateur

  const count = (session) =>
    session.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  const open = async (page) => {
    try {
      const session = await page.context().newCDPSession(page);
      session.on("Debugger.scriptParsed", ({ scriptId, url }) => {
        if (portalPath(url) && !sources.has(url))
          sources.set(
            url,
            session.send("Debugger.getScriptSource", { scriptId }).then(
              (r) => r.scriptSource,
              () => void sources.delete(url),
            ),
          );
      });
      await session.send("Profiler.enable");
      await count(session);
      await session.send("Debugger.enable");
      await session.send("Debugger.setSkipAllPauses", { skip: true });
      return session;
    } catch {
      return null;
    }
  };
  const start = (page) => {
    if (!sessions.has(page)) sessions.set(page, open(page));
    return sessions.get(page);
  };
  const collectOne = async (page) => {
    const session = await start(page);
    const taken = await session?.send("Profiler.takePreciseCoverage").catch(() => null);
    const result = [];
    for (const { url, functions } of taken?.result ?? []) {
      const path = portalPath(url);
      const source = path && (await sources.get(url));
      if (!source) continue;
      const code = `${createHash("sha256").update(source).digest("hex")}.js`;
      if (!existsSync(join(directory, code))) writeFileSync(join(directory, code), source);
      result.push({ path, code, functions });
    }
    if (result.length > 0)
      writeFileSync(join(directory, `browser-${randomUUID()}.json`), JSON.stringify({ result }));
  };
  const collect = (context) => Promise.all(context.pages().map(collectOne));
  const restart = (context) =>
    Promise.all(
      context.pages().map(async (page) => {
        const session = await start(page);
        await (session && count(session).catch(() => null));
      }),
    );

  const watchPage = (page) => {
    void start(page);
    page.on("close", () => {
      sessions.delete(page);
      void restart(page.context());
    });
    for (const leave of ["goto", "reload", "close"]) {
      const original = page[leave].bind(page);
      page[leave] = async (...args) => {
        await collect(page.context());
        return original(...args);
      };
    }
  };
  const watchContext = (context) => {
    context.on("page", watchPage);
    const newPage = context.newPage.bind(context);
    context.newPage = async (...args) => {
      const page = await newPage(...args);
      await start(page);
      return page;
    };
    const close = context.close.bind(context);
    context.close = async (...args) => {
      await collect(context);
      return close(...args);
    };
    return context;
  };

  return {
    ...browserType,
    launch: async (...args) => {
      const browser = await browserType.launch(...args);
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (...options) => watchContext(await newContext(...options));
      browser.newPage = async (...options) => (await browser.newContext(...options)).newPage();
      const close = browser.close.bind(browser);
      browser.close = async (...options) => {
        await Promise.all(browser.contexts().map(collect));
        return close(...options);
      };
      return browser;
    },
  };
}
