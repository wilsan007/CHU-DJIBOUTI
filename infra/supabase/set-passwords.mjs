/* global process, console */
// Pose des mots de passe aléatoires pour chu_migrator et chu_app sur le projet Supabase relié, et écrit les deux
// adresses de connexion dans `.env` (ignoré par Git). Rien n'est affiché. Refuse de toucher un `.env` existant.
// Usage, depuis la racine du dépôt : node infra/supabase/set-passwords.mjs <ref-du-projet> <hote-du-pooler>
import { execFileSync } from "node:child_process";
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const [ref, host] = process.argv.slice(2);
if (!ref || !host) {
  console.error("Usage : node infra/supabase/set-passwords.mjs <ref-du-projet> <hote-du-pooler>");
  process.exit(1);
}
if (existsSync(".env")) {
  console.error("`.env` existe déjà : renommez-le d'abord, il ne sera pas remplacé.");
  process.exit(1);
}

/** Empreinte SCRAM : le mot de passe en clair n'est jamais envoyé, ni écrit dans les journaux du serveur. */
function scram(password) {
  const salt = randomBytes(16);
  const iterations = 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const hmac = (text) => createHmac("sha256", salted).update(text).digest();
  const stored = createHash("sha256").update(hmac("Client Key")).digest("base64");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${stored}:${hmac("Server Key").toString("base64")}`;
}

const migrator = randomBytes(24).toString("hex");
const app = randomBytes(24).toString("hex");
const tls = `sslmode=verify-full&sslrootcert=${encodeURIComponent(resolve("infra/supabase/supabase-ca.crt"))}`;

writeFileSync(
  ".env",
  `# Base Supabase. Fichier ignoré par Git : ne pas partager.
# Application : pooler en mode transaction (6543), rôle à droits limités.
DATABASE_URL="postgres://chu_app.${ref}:${app}@${host}:6543/postgres?${tls}"
# Migrations : pooler en mode session (5432), nécessaire au verrou de migration.
DATABASE_MIGRATOR_URL="postgres://chu_migrator.${ref}:${migrator}@${host}:5432/postgres?${tls}"
`,
  { mode: 0o600, flag: "wx" },
);
const sql = `alter role chu_migrator password '${scram(migrator)}'; alter role chu_app password '${scram(app)}';`;
execFileSync("supabase", ["db", "query", "--linked", sql], {
  stdio: ["ignore", "ignore", "inherit"],
});
process.stdout.write("Mots de passe posés ; adresses de connexion écrites dans .env.\n");
