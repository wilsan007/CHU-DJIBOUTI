import { readFileSync } from "node:fs";
import { checkKeycloak, connect, harden, type Check } from "./keycloak.ts";
import { productionRealm, type Realm } from "./realm.ts";
import { checkSite } from "./site.ts";

const USAGE = `Usage :
  node tools/security/src/cli.ts domaine https://nom.du.chu > domaine.json   domaine Keycloak sans compte d'essai (première installation)
  node tools/security/src/cli.ts appliquer                      réglages de sécurité d'un Keycloak en marche (rejouable)
        --garder-comptes-de-test   démonstration : garde dev-* et chu-dev-cli
  node tools/security/src/cli.ts controler                      vérifie sans rien modifier ; code de sortie 1 si un point est faux
Variables : KEYCLOAK_URL, KEYCLOAK_ADMIN, KEYCLOAK_ADMIN_PASSWORD (domaine master) ; SITE_URL pour contrôler aussi le site vu de l'extérieur.`;

const env = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} est obligatoire.`);
  return v;
};
const keycloak = () =>
  connect({
    url: env("KEYCLOAK_URL"),
    username: env("KEYCLOAK_ADMIN"),
    password: env("KEYCLOAK_ADMIN_PASSWORD"),
    realm: process.env.KEYCLOAK_REALM ?? "chu",
  });

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "domaine" && args[0]) {
    const source = new URL("../../../infra/keycloak/realm-chu.json", import.meta.url);
    const realm = productionRealm(JSON.parse(readFileSync(source, "utf8")) as Realm, args[0]);
    console.log(JSON.stringify(realm, null, 2));
  } else if (command === "appliquer") {
    await harden(keycloak(), {
      keepTestAccounts: args.includes("--garder-comptes-de-test"),
      log: (m) => console.log(`  ${m}`),
    });
    console.log("Réglages appliqués. Lancez « controler » pour vérifier.");
  } else if (command === "controler") {
    // Sans Keycloak dans l'environnement, le site seul peut être contrôlé depuis un poste extérieur.
    const checks: Check[] = [];
    if (process.env.KEYCLOAK_URL || !process.env.SITE_URL)
      checks.push(...(await checkKeycloak(keycloak())));
    if (process.env.SITE_URL) checks.push(...(await checkSite(process.env.SITE_URL)));
    for (const c of checks)
      console.log(`  ${c.ok ? "✔" : "✘"} ${c.name}${c.detail ? ` : ${c.detail}` : ""}`);
    const bad = checks.filter((c) => !c.ok).length;
    console.log(
      bad ? `${bad} point(s) à corriger avant la mise en service.` : "Tout est en ordre.",
    );
    if (bad) process.exitCode = 1;
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
