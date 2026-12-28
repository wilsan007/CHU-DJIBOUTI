import type { Consumer } from "../../events/dispatcher.ts";
import { appendEvent } from "../../events/outbox.ts";
import { deceasedFamily } from "../identity/interface.ts";
import { activeDeathOf } from "./service.ts";

/**
 * Un dossier décédé vient d'être réuni à un autre (inconnu identifié, doublon) : les rendez-vous, ordonnances et accès au portail
 * de l'autre dossier doivent s'arrêter aussi. Le décès est annoncé de nouveau, pour le dossier conservé.
 */
export const announceAfterMerge: Consumer = {
  name: "mortuary.announce-after-merge",
  types: ["PatientMerged"],
  handle: async (event, tx, ctx) => {
    if (event.type !== "PatientMerged") return;
    const death = await activeDeathOf(tx, await deceasedFamily(tx, event.payload.survivorId));
    if (!death) return;
    await appendEvent(tx, ctx, {
      type: "PatientDied",
      patientId: event.payload.survivorId,
      payload: { deathId: death.id, diedAt: death.diedAt.toISOString() },
    });
  },
};

export const mortuaryConsumers: Consumer[] = [announceAfterMerge];
