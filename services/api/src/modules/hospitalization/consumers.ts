import type { Consumer } from "../../events/dispatcher.ts";
import { cancelStayOfOrder } from "./service.ts";

/** La caisse annule le forfait par un avoir : le séjour en attente quitte la liste. */
export const cancelStayOnCredit: Consumer = {
  name: "hosp.cancel-on-credit",
  types: ["InvoiceCredited"],
  handle: async (event, tx, ctx) => {
    if (event.type === "InvoiceCredited" && event.payload.orderId)
      await cancelStayOfOrder(tx, ctx, event.payload.orderId);
  },
};

export const hospitalizationConsumers: Consumer[] = [cancelStayOnCredit];
