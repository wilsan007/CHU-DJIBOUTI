import type { Consumer } from "../../events/dispatcher.ts";
import { ticketContext } from "../orders/service.ts";
import { usedUnits } from "../sessions/interface.ts";
import { consumeForAct } from "./service.ts";

/**
 * Quand un service a terminé les prestations d'un ticket (analyse, examen d'imagerie, acte d'hospitalisation ou de bloc),
 * la recette de chaque acte est prélevée dans le dépôt du service : réactifs, seringues, produit de contraste, kit...
 * Le manque éventuel est enregistré à régulariser, il ne bloque jamais le service déjà rendu.
 */
export const consumeOnServiceCompleted: Consumer = {
  name: "stock.consume-on-service-completed",
  types: ["DepartmentServiceCompleted"],
  handle: async (event, tx, ctx) => {
    if (event.type !== "DepartmentServiceCompleted") return;
    const c = await ticketContext(tx, event.payload.ticketId);
    // Dix séances payées ensemble : chacune a déjà prélevé son matériel le jour où elle a eu lieu.
    const bySession = await usedUnits(tx, [c.ticket.id]);
    for (const item of c.items) {
      if (bySession.has(`${c.ticket.id} ${item.actCode}`)) continue;
      await consumeForAct(tx, ctx, {
        actCode: item.actCode,
        times: item.quantity,
        department: c.ticket.departmentCode,
        patientId: event.patientId,
        refType: "ticket",
        refId: c.ticket.code,
      });
    }
  },
};

/** Une séance terminée prélève la recette de son acte une fois, sans attendre la fin du ticket. */
export const consumeOnSessionCompleted: Consumer = {
  name: "stock.consume-on-session-completed",
  types: ["TreatmentSessionCompleted"],
  handle: async (event, tx, ctx) => {
    if (event.type !== "TreatmentSessionCompleted") return;
    await consumeForAct(tx, ctx, {
      actCode: event.payload.actCode,
      times: 1,
      department: event.payload.departmentCode,
      patientId: event.patientId,
      refType: "session",
      refId: event.payload.sessionNumber,
    });
  },
};

export const stockConsumers: Consumer[] = [consumeOnServiceCompleted, consumeOnSessionCompleted];
