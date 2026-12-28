import type { Consumer } from "../../events/dispatcher.ts";
import { deceasedFamily } from "../identity/interface.ts";
import { closeAccessIn } from "./service.ts";

/** Patient décédé : ses connexions au portail sont coupées. Une nouvelle connexion est refusée par le portail lui-même. */
export const closePortalOnDeath: Consumer = {
  name: "portal.close-on-death",
  types: ["PatientDied"],
  handle: async (event, tx) => {
    if (event.type === "PatientDied" && event.patientId)
      await closeAccessIn(tx, await deceasedFamily(tx, event.patientId));
  },
};

export const portalConsumers: Consumer[] = [closePortalOnDeath];
