import type { Consumer } from "./events/dispatcher.ts";
import { appointmentConsumers } from "./modules/appointments/consumers.ts";
import { billingConsumers } from "./modules/billing/consumers.ts";
import { bloodConsumers } from "./modules/blood/consumers.ts";
import { emergencyConsumers } from "./modules/emergency/consumers.ts";
import { imagingConsumers } from "./modules/imaging/consumers.ts";
import { stockConsumers } from "./modules/stock/consumers.ts";
import { labConsumers } from "./modules/lab/consumers.ts";
import { ordersConsumers } from "./modules/orders/consumers.ts";
import { hospitalizationConsumers } from "./modules/hospitalization/consumers.ts";
import { inpatientConsumers } from "./modules/inpatient/consumers.ts";
import { rehabConsumers } from "./modules/rehab/consumers.ts";
import { theatreConsumers } from "./modules/theatre/consumers.ts";
import { mortuaryConsumers } from "./modules/mortuary/consumers.ts";
import { sessionConsumers } from "./modules/sessions/consumers.ts";
import { portalConsumers } from "./modules/portal/consumers.ts";
import { prescriptionConsumers } from "./modules/prescriptions/consumers.ts";

/** Tous les consommateurs d'événements de l'application, enregistrés auprès du distributeur. */
export function allConsumers(): Consumer[] {
  return [
    ...billingConsumers,
    ...ordersConsumers,
    ...appointmentConsumers,
    ...labConsumers,
    ...imagingConsumers,
    ...stockConsumers,
    ...emergencyConsumers,
    ...hospitalizationConsumers,
    ...inpatientConsumers,
    ...theatreConsumers,
    ...rehabConsumers,
    ...mortuaryConsumers,
    ...portalConsumers,
    ...prescriptionConsumers,
    ...bloodConsumers,
    ...sessionConsumers,
  ];
}
