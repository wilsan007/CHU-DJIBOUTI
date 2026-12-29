import type { Consumer } from "../../events/dispatcher.ts";
import { stopAllAtExit } from "./treatments.ts";

/** Patient sorti : ses prescriptions s'arrêtent, plus aucune dose n'est attendue. */
export const stopTreatmentsAtExit: Consumer = {
  name: "inpatient.stop-at-exit",
  types: ["StayDischarged"],
  handle: async (event, tx, ctx) => {
    if (event.type === "StayDischarged") await stopAllAtExit(tx, ctx, event.payload.stayId);
  },
};

export const inpatientConsumers: Consumer[] = [stopTreatmentsAtExit];
