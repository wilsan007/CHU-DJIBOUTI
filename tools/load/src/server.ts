import type { AddressInfo } from "node:net";
import type { Role } from "../../../services/api/src/auth/permissions.ts";
import { day, createWard } from "../../../services/api/test/support/ward.ts";
import { admitPatient, newPatient } from "../../../services/api/test/support/scenario.ts";
import { fillRegistry } from "./fill.ts";

/** API d'essai : une activité du jour créée par l'API, une longue histoire écrite en masse, puis l'écoute en HTTP local. */

export interface Ready {
  port: number;
  stays: { id: string; patientId: string }[];
  patients: string[];
  /** Patients sans admission : ils arrivent pendant la mesure. */
  newcomers: string[];
  /** Un compte par poste : la limite de recherche est comptée par personne. */
  tokens: Record<string, string[]>;
  today: string;
}
const ROLES = [
  "reception",
  "doctor",
  "nurse",
  "cashier",
  "lab",
  "pharmacy",
  "direction",
  "storekeeper",
] as const satisfies readonly Role[];
const STAYS = 120;

const ward = await createWard();
const { call, db } = ward;
const patients: string[] = [];
for (let i = 0; i < 60; i += 1) {
  const p = await newPatient(call, "Attente");
  await admitPatient(call, p.id);
  patients.push(p.id);
}
const newcomers: string[] = [];
for (let i = 0; i < 200; i += 1) newcomers.push((await newPatient(call, "Arrivée")).id);
const stays: Ready["stays"] = [];
for (let i = 1; i <= STAYS; i += 1) {
  const bed = `L-${i}`;
  await call("admin", "POST", "/api/beds", {
    code: bed,
    ward: `Unité ${(i % 6) + 1}`,
    label: `Lit ${i}`,
  });
  const stay = await ward.stay(bed);
  for (let k = 0; k < 6; k += 1) await ward.order(stay.id, "REEDU-S");
  for (let k = 0; k < 4; k += 1)
    await call("nurse", "POST", `/api/stays/${stay.id}/nursing-records`, {
      vitals: [{ kind: "pulse", value: 70 + k }],
      note: "Relevé fictif",
    });
  stays.push({ id: stay.id, patientId: stay.patientId });
}
await ward.t.dispatcher.drain();
await fillRegistry(db, Number(process.argv[2]));

const tokens: Ready["tokens"] = {};
for (const role of ROLES)
  tokens[role] = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      ward.t.token([role], { sub: `poste-${role}-${i}`, expiresIn: "1h" }),
    ),
  );
ward.t.dispatcher.start(500);
await ward.t.app.listen({ host: "127.0.0.1", port: 0 });
const ready: Ready = {
  port: (ward.t.app.server.address() as AddressInfo).port,
  stays,
  patients,
  newcomers,
  tokens,
  today: day(0),
};
process.send?.(ready);
