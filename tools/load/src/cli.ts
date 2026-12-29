import { fork } from "node:child_process";
import { parseArgs } from "node:util";
import { startTempPostgres } from "../../test-runner/src/temp-postgres.ts";
import { report, run } from "./run.ts";
import type { Ready } from "./server.ts";

/**
 * Essai de charge (P8-03). Il fabrique sa propre base, la remplit de patients FICTIFS, puis la détruit : aucune adresse ne se
 * donne, il ne peut donc pas viser un vrai serveur. Code de sortie 1 si une lecture échoue ou si l'objectif n'est pas tenu.
 */
const { values } = parseArgs({
  options: {
    patients: { type: "string", default: "200000" },
    postes: { type: "string", default: "100" },
    secondes: { type: "string", default: "60" },
    objectif: { type: "string", default: "300" },
    json: { type: "boolean", default: false },
  },
});
const whole = (name: keyof typeof values, min: number, max: number): number => {
  const n = Number(values[name]);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`--${name} : nombre entier de ${min} à ${max}`);
  return n;
};
const patients = whole("patients", 1000, 1_000_000);
const posts = whole("postes", 1, 1000);
const seconds = whole("secondes", 5, 900);
const target = whole("objectif", 10, 60_000);

const temp = await startTempPostgres();
// L'API tourne à part : les mesures ne comptent pas le travail de l'essai lui-même.
const server = fork(new URL("./server.ts", import.meta.url), [String(patients)], {
  env: {
    ...process.env,
    TEST_DATABASE_ADMIN_URL: temp.adminUrl,
  },
});
const stop = (): void => {
  server.kill();
  temp.stop();
};
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    stop();
    process.exit(130);
  });

try {
  const ready = await new Promise<Ready>((resolve, reject) => {
    server.once("message", (m) => resolve(m as Ready));
    server.once("exit", (code) => reject(new Error(`API d'essai arrêtée (code ${code})`)));
  });
  console.error(`Base prête : ${patients} patients fictifs. ${posts} postes, ${seconds} s…`);
  const result = report(await run(ready, posts, seconds), seconds);
  const failed = result.errors > 0 || result.p95 > target;
  console.log(values.json ? JSON.stringify(result, null, 2) : result.text);
  if (!values.json)
    console.log(
      `Objectif : 95 % des lectures en moins de ${target} ms, sans erreur → ${failed ? "NON TENU" : "tenu"}.`,
    );
  process.exitCode = failed ? 1 : 0;
} finally {
  stop();
}
