import type { Consumer } from "../../events/dispatcher.ts";
import { deceasedFamily } from "../identity/interface.ts";
import { cancelOfOrder, cancelOfPatient, createFromTicket } from "./service.ts";

/** Quand la caisse a libéré une demande (ou en urgence vitale), le ticket du bloc devient une intervention à programmer. */
export const createOperations: Consumer = {
  name: "theatre.create-operations",
  types: ["ServiceOrderReleased"],
  handle: async (event, tx, ctx) => {
    if (event.type !== "ServiceOrderReleased") return;
    for (const ticket of event.payload.tickets)
      if (ticket.departmentCode === "BLOC") await createFromTicket(tx, ctx, ticket.ticketId);
  },
};
export const cancelOperationsOnCredit: Consumer = {
  name: "theatre.cancel-on-credit",
  types: ["InvoiceCredited"],
  handle: async (event, tx, ctx) => {
    if (event.type === "InvoiceCredited" && event.payload.orderId)
      await cancelOfOrder(tx, ctx, event.payload.orderId);
  },
};

export const cancelOperationsOnDeath: Consumer = {
  name: "theatre.cancel-on-death",
  types: ["PatientDied"],
  handle: async (event, tx, ctx) => {
    if (event.type === "PatientDied" && event.patientId)
      await cancelOfPatient(tx, ctx, await deceasedFamily(tx, event.patientId));
  },
};

export const theatreConsumers: Consumer[] = [
  createOperations,
  cancelOperationsOnCredit,
  cancelOperationsOnDeath,
];
