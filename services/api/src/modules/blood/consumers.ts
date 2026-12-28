import type { Consumer } from "../../events/dispatcher.ts";
import { deceasedFamily } from "../identity/interface.ts";
import { stopAtDeath } from "./requests.ts";

export const stopBloodOnDeath: Consumer = {
  name: "blood.stop-on-death",
  types: ["PatientDied"],
  handle: async (event, tx, ctx) => {
    if (event.type === "PatientDied" && event.patientId)
      await stopAtDeath(tx, ctx, await deceasedFamily(tx, event.patientId));
  },
};

export const bloodConsumers: Consumer[] = [stopBloodOnDeath];
