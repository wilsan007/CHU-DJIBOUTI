import type { Consumer } from "../../events/dispatcher.ts";
import { DEPARTMENT, leaveForBed, startVisitIn } from "./service.ts";

const DAY_MS = 24 * 3_600_000;

/** Un patient admis aux urgences par la réception apparaît au tableau, à trier. */
export const visitOnAdmission: Consumer = {
  name: "emergency.visit-on-admission",
  types: ["EncounterStarted"],
  handle: async (event, tx) => {
    if (event.type !== "EncounterStarted" || !event.patientId) return;
    if (event.payload.departmentCode !== DEPARTMENT) return;
    const arrivedAt = new Date(event.occurredAt);
    // À la mise en service, le distributeur relit toutes les admissions passées : elles ne sont plus aux urgences.
    if (Date.now() - arrivedAt.getTime() > DAY_MS) return;
    await startVisitIn(tx, {
      encounterId: event.payload.encounterId,
      patientId: event.patientId,
      arrivedAt,
    });
  },
};

export const leaveOnBed: Consumer = {
  name: "emergency.leave-on-bed",
  types: ["StayAdmitted"],
  handle: async (event, tx, ctx) => {
    if (event.type !== "StayAdmitted") return;
    await leaveForBed(tx, ctx, event.payload.stayId, new Date(event.occurredAt));
  },
};

export const emergencyConsumers: Consumer[] = [visitOnAdmission, leaveOnBed];
