import type { Consumer } from "../../events/dispatcher.ts";
import { deceasedFamily } from "../identity/interface.ts";
import { cancelAllAtDeath } from "./service.ts";

export const cancelPrescriptionsOnDeath: Consumer = {
  name: "prescriptions.cancel-on-death",
  types: ["PatientDied"],
  handle: async (event, tx, ctx) => {
    if (event.type === "PatientDied" && event.patientId)
      await cancelAllAtDeath(tx, ctx, await deceasedFamily(tx, event.patientId));
  },
};

export const prescriptionConsumers: Consumer[] = [cancelPrescriptionsOnDeath];
