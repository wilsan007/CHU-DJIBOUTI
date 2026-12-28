import assert from "node:assert/strict";
import { createTestApp, type TestApp } from "./app.ts";
import { createTestDatabase, type TestDatabase } from "./db.ts";
import {
  ACTS_CSV,
  admitPatient,
  importCatalogs,
  importClinicalCatalogs,
  makeCaller,
  newPatient,
  openCash,
  type Caller,
} from "./scenario.ts";

/** Actes FICTIFS du bloc et de la rééducation. */
const EXTRA = `CHIR-X,Intervention d'essai,عملية تجريبية,50000,BLOC,autre,Responsable test,2026-11-01
REEDU-S,Séance de rééducation d'essai,جلسة تجريبية,2000,REEDU,autre,Responsable test,2026-11-01
`;
export const CASHIER = "caissier-w";

export const day = (n: number): string =>
  new Date(Date.now() + 3 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);
/** Instant local (Djibouti) du jour décalé de `n`, à l'heure `hhmm`. */
export const at = (n: number, hhmm: string): string => `${day(n)}T${hhmm}:00+03:00`;

export interface Ward {
  db: TestDatabase;
  t: TestApp;
  call: Caller;
  close(): Promise<void>;
  /** Agent du registre rattaché au compte `sub`. */
  staff(sub: string, category: string): Promise<string>;
  shift(
    memberId: string,
    n: number,
    from: string,
    to: string,
    department: string,
    kind?: string,
  ): ReturnType<Caller>;
  order(
    stayId: string,
    actCode: string,
    quantity?: number,
  ): Promise<{ id: string; number: string }>;
  pay(orderNumber: string): Promise<string>;
  stay(bed: string): Promise<{ id: string; number: string; patientId: string }>;
  receive(itemCode: string, quantity: number, depot?: string): Promise<void>;
  balance(itemCode: string, depot?: string): Promise<number>;
}

export async function createWard(): Promise<Ward> {
  const db = await createTestDatabase();
  const t = await createTestApp(db.app);
  const call = makeCaller(t);
  await importCatalogs(call);
  await importClinicalCatalogs(call);
  for (const [code, nameFr, nameAr] of [
    ["BLOC", "Bloc opératoire", "غرفة العمليات"],
    ["REEDU", "Rééducation", "إعادة التأهيل"],
  ]) {
    const res = await call("admin", "POST", "/api/catalog/departments", { code, nameFr, nameAr });
    assert.equal(res.status, 201, res.raw);
  }
  const acts = await call("admin", "POST", "/api/catalog/acts/import", ACTS_CSV + EXTRA);
  assert.equal(acts.body.rejected.length, 0, acts.raw);
  await openCash(call, CASHIER);
  let lots = 0;

  const pay = async (orderNumber: string) => {
    await t.dispatcher.drain();
    const found = await call(
      "cashier",
      "GET",
      `/api/billing/invoices?status=pending&orderNumber=${orderNumber}`,
      undefined,
      CASHIER,
    );
    const id = found.body.invoices[0].id as string;
    const paid = await call(
      "cashier",
      "POST",
      `/api/billing/invoices/${id}/pay`,
      { method: "cash", receivedAmount: 1_000_000 },
      CASHIER,
    );
    assert.equal(paid.status, 200, paid.raw);
    await t.dispatcher.drain();
    return id;
  };

  return {
    db,
    t,
    call,
    pay,
    close: async () => {
      await t.close();
      await db.drop();
    },
    staff: async (sub, category) => {
      const res = await call("hr", "POST", "/api/staff", {
        givenName: "Agent",
        familyName: sub,
        category,
        jobTitle: "Essai",
        departmentCode: "HOSP",
        hiredOn: "2020-01-15",
      });
      assert.equal(res.status, 201, res.raw);
      await db.owner.query("update staff.members set user_id = $2 where id = $1", [
        res.body.id,
        sub,
      ]);
      return res.body.id as string;
    },
    shift: (memberId, n, from, to, departmentCode, kind = "day") =>
      call("hr", "POST", "/api/staff/shifts", {
        memberId,
        departmentCode,
        kind,
        startsAt: at(n, from),
        endsAt: at(n, to),
      }),
    order: async (stayId, actCode, quantity = 1) => {
      const res = await call("doctor", "POST", `/api/stays/${stayId}/orders`, {
        items: [{ actCode, quantity }],
      });
      assert.equal(res.status, 201, res.raw);
      return res.body;
    },
    stay: async (bed) => {
      const patient = await newPatient(call, "Sejour");
      const adm = await admitPatient(call, patient.id);
      const res = await call("doctor", "POST", "/api/stays", {
        patientId: patient.id,
        encounterId: adm.encounter.id,
        items: [{ actCode: "HOSP-1J", quantity: 1 }],
      });
      assert.equal(res.status, 201, res.raw);
      await pay(res.body.order.number);
      const bedded = await call("nurse", "POST", `/api/stays/${res.body.id}/admit`, {
        bedCode: bed,
      });
      assert.equal(bedded.status, 200, bedded.raw);
      return { id: res.body.id, number: res.body.number, patientId: patient.id };
    },
    receive: async (itemCode, quantity, depot = "HOSP") => {
      lots += 1;
      const role = itemCode.includes("-5") ? "pharmacy" : "storekeeper";
      const res = await call(role, "POST", "/api/stock/receipts", {
        depot,
        lines: [{ itemCode, lotNumber: `W-${lots}`, expiresOn: day(400), quantity }],
      });
      assert.equal(res.status, 201, res.raw);
    },
    balance: async (itemCode, depot = "HOSP") =>
      Number(
        (
          await db.owner.query(
            `select coalesce(sum(s.quantity), 0) n from stock.stock_levels s join stock.lots l on l.id = s.lot_id
              where l.item_code = $1 and s.depot_code = $2`,
            [itemCode, depot],
          )
        ).rows[0].n,
      ),
  };
}
