import type { Consumer } from "../../events/dispatcher.ts";
import { deceasedFamily } from "../identity/interface.ts";
import { stopAtDeath } from "./programmes.ts";

export const stopSessionsOnDeath: Consumer = {
  name: "sessions.stop-on-death",
  types: ["PatientDied"],
  handle: async (event, tx, ctx) => {
    if (event.type === "PatientDied" && event.patientId)
      await stopAtDeath(tx, ctx, await deceasedFamily(tx, event.patientId));
  },
};

export const sessionConsumers: Consumer[] = [stopSessionsOnDeath];
