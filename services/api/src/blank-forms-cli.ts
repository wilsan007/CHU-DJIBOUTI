import { writeFileSync } from "node:fs";
import { BLANK_FILES, BLANK_FORMS, renderFile } from "./modules/downtime/forms.ts";

/** Réécrit les fiches vierges gardées d'avance dans le portail, après un changement de `modules/downtime/forms.ts`. */
const folder = new URL("../../../apps/portal/public/secours/", import.meta.url);
for (const form of BLANK_FORMS) {
  writeFileSync(new URL(BLANK_FILES[form], folder), renderFile(form));
  console.log(`apps/portal/public/secours/${BLANK_FILES[form]}`);
}
