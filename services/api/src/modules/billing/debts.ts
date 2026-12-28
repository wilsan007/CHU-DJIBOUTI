import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { toCsv } from "../../common/csv.ts";
import { daysBetween, localDate } from "../../common/time.ts";
import type { Db } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import { finishedStays } from "../hospitalization/service.ts";
import { patientPhones, patientSummaries, relatedPatientIds } from "../identity/interface.ts";
import { searchPatients } from "../identity/service.ts";
import { emergencyReleases } from "../orders/service.ts";
import { renderDebtStatement } from "./print.ts";
import { unpaidInvoices, type Invoice } from "./service.ts";

/**
 * Dettes des patients (P3-02). Une dette n'est pas une écriture : c'est une facture impayée dont la prestation a déjà été
 * rendue, parce que la direction a autorisé une sortie impayée ou parce que l'urgence vitale a précédé le paiement. Elle
 * disparaît donc d'elle-même quand la caisse encaisse. Une demande ordinaire impayée n'est pas une dette : rien n'a été fait.
 */

export type DebtKind = "exit" | "emergency";
export interface Debt extends Invoice {
  phone: string | null;
  debt: {
    kind: DebtKind;
    /** Jour de la sortie, ou jour où l'urgence a été exécutée. */
    since: string;
    days: number;
    /** Motif écrit par la direction ; la justification médicale d'une urgence n'est jamais donnée ici. */
    reason: string | null;
    stayNumber: string | null;
  };
}
export interface DebtStatement {
  date: string;
  patient: { identifier: string; name: string };
  debts: Debt[];
  total: number;
}

async function debtsOf(db: Db, patientIds?: readonly string[]): Promise<Debt[]> {
  const invoices = await unpaidInvoices(db, patientIds);
  const orderIds = invoices.flatMap((i) => i.orderId ?? []);
  const [stays, urgent] = await Promise.all([
    finishedStays(db, { invoiceIds: invoices.map((i) => i.id), orderIds }),
    emergencyReleases(db, orderIds),
  ]);
  const byInvoice = new Map(stays.flatMap((s) => s.invoiceIds.map((id) => [id, s] as const)));
  const byOrder = new Map(stays.flatMap((s) => s.orderIds.map((id) => [id, s] as const)));
  const today = localDate(new Date());
  return invoices
    .flatMap((i): Debt[] => {
      const released = i.orderId ? urgent.get(i.orderId) : undefined;
      const stay = byInvoice.get(i.id) ?? (released && i.orderId ? byOrder.get(i.orderId) : null);
      const at = stay?.exitedAt ?? released;
      if (!at) return [];
      const since = localDate(at);
      return [
        {
          ...i,
          phone: null,
          debt: {
            kind: stay ? "exit" : "emergency",
            since,
            days: daysBetween(since, today),
            reason: stay?.unpaidReason ?? null,
            stayNumber: stay?.number ?? null,
          },
        },
      ];
    })
    .sort((a, b) => a.debt.since.localeCompare(b.debt.since) || a.number.localeCompare(b.number));
}

const sum = (debts: readonly Debt[]): number => debts.reduce((n, d) => n + d.amountDue, 0);

async function named(db: Db, debts: readonly Debt[]): Promise<Debt[]> {
  const ids = debts.map((d) => d.patientId);
  const [people, phones] = await Promise.all([patientSummaries(db, ids), patientPhones(db, ids)]);
  return debts.map((d) => {
    const patient = people.get(d.patientId);
    return { ...d, phone: phones.get(d.patientId) ?? null, ...(patient ? { patient } : {}) };
  });
}

export interface DebtFilter {
  q?: string | undefined;
  kind?: DebtKind | undefined;
  limit: number;
}

/** `count` et `total` portent sur toute la recherche, même quand la liste est coupée à `limit`. */
export async function listDebts(db: Db, filter: DebtFilter) {
  const q = filter.q?.trim() ?? "";
  // Un numéro de facture, de demande ou de séjour désigne une pièce, jamais un patient.
  const piece = /^([foh])-?0*(\d+)$/i.exec(q);
  let patientIds: string[] | undefined;
  if (q && !piece)
    patientIds = (
      await Promise.all(
        (await searchPatients(db, q, 200)).map((h) => relatedPatientIds(db, h.patient.id)),
      )
    ).flat();
  const like = piece ? new RegExp(`^${piece[1]}-0*${piece[2]}`, "i") : null;
  const found = (await debtsOf(db, patientIds)).filter(
    (d) =>
      (!filter.kind || d.debt.kind === filter.kind) &&
      (!like || [d.number, d.orderNumber, d.debt.stayNumber].some((n) => n && like.test(n))),
  );
  return {
    count: found.length,
    total: sum(found),
    debts: await named(db, found.slice(0, filter.limit)),
  };
}

const KINDS: Record<DebtKind, string> = {
  exit: "sortie impayée",
  emergency: "urgence non réglée",
};

/** Le fichier sort du CHU avec des noms de patients : il est tracé. */
export async function exportDebts(
  db: Db,
  ctx: RequestContext,
  filter: Omit<DebtFilter, "limit">,
): Promise<string> {
  const { debts, total } = await listDebts(db, { ...filter, limit: Number.MAX_SAFE_INTEGER });
  await writeAudit(db, ctx, {
    action: "debt.export",
    entityType: "invoice",
    detail: { count: debts.length, total },
  });
  return toCsv([
    [
      "facture",
      "identifiant",
      "patient",
      "telephone",
      "origine",
      "sejour",
      "depuis",
      "jours",
      "montant_du",
      "motif",
    ],
    ...debts.map((d) => [
      d.number,
      d.patient?.identifier ?? "",
      d.patient?.name ?? "",
      d.phone ?? "",
      KINDS[d.debt.kind],
      d.debt.stayNumber ?? "",
      d.debt.since,
      d.debt.days,
      d.amountDue,
      d.debt.reason ?? "",
    ]),
  ]);
}

/** Relevé d'un patient, dossiers fusionnés compris. */
export async function printStatement(
  db: Db,
  ctx: RequestContext,
  patientId: string,
): Promise<string> {
  const debts = await named(db, await debtsOf(db, await relatedPatientIds(db, patientId)));
  const patient = debts[0]?.patient;
  if (!patient) throw new DomainError("no_debt", "Ce patient n'a pas de somme due.", 409);
  const total = sum(debts);
  await writeAudit(db, ctx, {
    action: "debt.statement",
    entityType: "patient",
    entityId: patient.id,
    patientId: patient.id,
    detail: { invoices: debts.map((d) => d.number), total },
  });
  return renderDebtStatement({ date: localDate(new Date()), patient, debts, total });
}

/** Pour l'accueil : oui ou non, sans montant. L'admission n'est jamais bloquée. */
export async function hasDebt(db: Db, patientId: string): Promise<boolean> {
  return (await debtsOf(db, await relatedPatientIds(db, patientId))).length > 0;
}

/** Pour la direction : des nombres et des montants, aucun nom ni numéro de dossier. */
export async function debtSummary(db: Db) {
  const debts = await debtsOf(db);
  const people = await patientSummaries(
    db,
    debts.map((d) => d.patientId),
  );
  const part = (list: readonly Debt[]) => ({ count: list.length, total: sum(list) });
  const aged = (from: number, to: number) =>
    part(debts.filter((d) => d.debt.days >= from && d.debt.days <= to));
  return {
    ...part(debts),
    patients: new Set(debts.map((d) => people.get(d.patientId)?.id ?? d.patientId)).size,
    exits: part(debts.filter((d) => d.debt.kind === "exit")),
    emergencies: part(debts.filter((d) => d.debt.kind === "emergency")),
    ages: { d30: aged(0, 30), d90: aged(31, 90), older: aged(91, Infinity) },
  };
}
