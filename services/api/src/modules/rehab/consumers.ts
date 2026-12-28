import type { Consumer } from "../../events/dispatcher.ts";
import { ticketsOf } from "../orders/service.ts";
import { stopWhere } from "./service.ts";

export const stopRehab: Consumer = {
  name: "rehab.stop",
  types: ["StayDischarged", "InvoiceCredited"],
  handle: async (event, tx, ctx) => {
    if (event.type === "StayDischarged")
      await stopWhere(tx, ctx, { stayId: event.payload.stayId }, "sortie du patient");
    if (event.type === "InvoiceCredited" && event.payload.orderId) {
      // Des séances déjà faites : la demande est conservée (règle des avoirs), le programme aussi.
      const tickets = await ticketsOf(tx, event.payload.orderId);
      if (!tickets.some((t) => t.status === "in_progress" || t.status === "completed"))
        await stopWhere(tx, ctx, { orderId: event.payload.orderId }, "avoir de la caisse");
    }
  },
};

export const rehabConsumers: Consumer[] = [stopRehab];
