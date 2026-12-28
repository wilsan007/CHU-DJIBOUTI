import { useCallback, useRef, useState, type ReactNode } from "react";
import { ApiError, api } from "./api.ts";
import { VoidDialog, showDate, showTime, type FieldSpec } from "./care.tsx";
import { label, t } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import { Btn, Callout, ErrorBox, ErrorLine, useLive } from "./ui.tsx";

/** Pièces communes de la banque du sang (P4-05). L'écran montre ce que les personnes ont écrit ; il ne conclut jamais lui-même. */

export const GROUPS = ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"] as const;
export const COMPONENTS = ["red_cells", "plasma", "platelets"] as const;
export type Component = (typeof COMPONENTS)[number];

export interface Product {
  code: string;
  labelFr: string;
  labelAr: string;
  component: Component;
  shelfLifeDays: number | null;
  storage: string | null;
  active: boolean;
  validatedBy: string | null;
  validatedOn: string | null;
}
export interface Screening {
  code: string;
  labelFr: string;
  labelAr: string;
  active: boolean;
  validatedBy: string;
  validatedOn: string;
}
export interface CompatibilityTable {
  validatedBy: string;
  validatedOn: string;
  allowed: Record<string, string[]>;
}
export interface BloodSettings {
  enabled: boolean;
  settings: {
    crossmatchValidHours: number | null;
    startWithinMinutes: number | null;
    returnWithinMinutes: number | null;
    emergencyUnknownGroup: boolean | null;
    validatedBy: string | null;
    validatedOn: string | null;
    serviceValidatedBy: string | null;
    serviceValidatedOn: string | null;
  };
  products: Product[];
  screening: Screening[];
  compatibility: { plasma: CompatibilityTable | null; platelets: CompatibilityTable | null };
  missing: { required: string[]; optional: string[] };
}
export interface Who {
  id: string;
  name: string;
  identifier: string;
}
export interface Why {
  code: string;
  message: string;
}
export interface Unit {
  id: string;
  number: string;
  donationNumber: string;
  source: string;
  productCode: string;
  bloodGroup: string;
  collectedOn: string;
  expiresOn: string;
  volumeMl: number | null;
  status: "quarantine" | "available" | "reserved" | "issued" | "transfused" | "discarded";
  labelLocked: boolean;
  issuedTo: string | null;
  issuedAt: string | null;
  issuedWithoutCrossmatch: boolean;
  discardReason: string | null;
}
export interface Crossmatch {
  id: string;
  unitId: string;
  requestNumber: string;
  result: "compatible" | "incompatible";
  sampleRef: string;
  performedAt: string;
  by: string | null;
  voidReason: string | null;
}
export interface EventRow {
  kind: string;
  note: string | null;
  by: string | null;
  at: string;
}
export interface Reaction {
  id: string;
  noticedAt: string;
  signs: string[];
  severity: string;
  description: string | null;
  immediateAction: string | null;
  incidentNumber: string;
  by: string | null;
}
export interface Transfusion {
  id: string;
  unitNumber: string;
  productCode: string;
  bloodGroup: string;
  expiresOn: string;
  verifiedById: string;
  verifiedBy: string | null;
  verifiedAt: string;
  secondVerifiedBy: string | null;
  startedAt: string | null;
  endedAt: string | null;
  outcome: "complete" | "stopped" | null;
  observations: string | null;
  cancelReason: string | null;
  reactions: Reaction[];
  notes: EventRow[];
}
export interface BloodRequest {
  id: string;
  number: string;
  patient: Who | null;
  groupStatus: GroupStatus;
  place: string | null;
  departmentCode: string;
  productCode: string;
  quantity: number;
  reserved: number;
  issued: number;
  transfused: number;
  urgency: "planned" | "urgent" | "vital";
  indication: string;
  neededOn: string | null;
  requestedBy: string | null;
  requestedAt: string;
  vitalReason: string | null;
  vitalBy: string | null;
  status: "open" | "blocked" | "cancelled";
  blockedWhy: string | null;
  cancelReason: string | null;
}
export type GroupStatus = "none" | "partial" | "discordant" | "confirmed";
export interface PatientGroup {
  status: GroupStatus;
  bloodGroup: string | null;
}

export const useBloodSettings = () =>
  useLive(
    useCallback(() => api<BloodSettings>("/api/blood/settings"), []),
    60_000,
  );

/** Signe moins long et sens de lecture fixe : « O− » ne doit pas se lire « −O » dans une phrase en arabe. */
export const groupText = (g: string): string => `\u2066${g.replace("-", "\u2212")}\u2069`;
export function GroupTag({ group }: { group: string }): ReactNode {
  return (
    <strong className="blood-group" data-group={group}>
      {groupText(group)}
    </strong>
  );
}
export const productName = (s: BloodSettings | null, code: string): string => {
  const p = s?.products.find((x) => x.code === code);
  return p ? label(p.labelFr, p.labelAr) : code;
};
/** Raison d'un refus dans la langue de l'écran ; à défaut, celle de l'API. */
export const whyText = (w: Why | null | undefined): string | null => {
  if (!w) return null;
  const key = `blood.why.${w.code}`;
  const text = t(key);
  return text === key ? w.message : text;
};

/** Le module n'est pas en service : dit pourquoi, et ce qui manque. */
export function OffNotice({ settings }: { settings: BloodSettings }): ReactNode {
  return (
    <div data-blood-off>
      <Callout tone="warn">
        <p>
          <strong>{t("blood.off")}</strong>
        </p>
        <p>{t("blood.off.help")}</p>
        {settings.missing.required.length > 0 && (
          <p>
            {t("blood.off.missing", {
              list: settings.missing.required.map((m) => t(`blood.missing.${m}`)).join(", "),
            })}
          </p>
        )}
      </Callout>
    </div>
  );
}

export function GroupState({ group }: { group: PatientGroup }): ReactNode {
  return (
    <p
      className={group.status === "confirmed" ? "callout info" : "callout warn"}
      data-group-status={group.status}
    >
      <Icon name={group.status === "confirmed" ? "info" : "alert"} />
      <span>
        {t(`blood.group.${group.status}`)}
        {group.bloodGroup && (
          <>
            {" "}
            <GroupTag group={group.bloodGroup} />
          </>
        )}
      </span>
    </p>
  );
}

/** Résultat saisi par le laboratoire, avec son auteur et son heure. */
export function CrossmatchLine({
  x,
}: {
  x: { result: string; performedAt: string; by: string | null } | null | undefined;
}): ReactNode {
  if (!x)
    return (
      <span className="flag" data-crossmatch="none">
        {t("blood.cross.none")}
      </span>
    );
  return (
    <span
      className={x.result === "compatible" ? "badge" : "badge unpaid"}
      data-crossmatch={x.result}
    >
      {t(`blood.cross.said.${x.result}`, { by: x.by ?? "—", at: showTime(x.performedAt) })}
    </span>
  );
}

export function Events({ rows }: { rows: EventRow[] }): ReactNode {
  return (
    <ul className="plain" data-blood-events>
      {rows.map((e, i) => (
        <li key={i}>
          {t(`blood.event.${e.kind}`)}
          {e.note &&
            ` : ${e.kind === "bedside_refused" ? whyText({ code: e.note, message: e.note }) : e.note}`}{" "}
          <span className="muted">
            {showTime(e.at)} · {e.by}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Transfusion lue dans un dossier : qui a vérifié, quand, et ce qui s'est passé. */
export function TransfusionLine({
  x,
  settings,
}: {
  x: Transfusion;
  settings: BloodSettings | null;
}): ReactNode {
  return (
    <>
      <div className="row-top">
        <strong>
          <span className="code">{x.unitNumber}</span> · {productName(settings, x.productCode)}{" "}
          <GroupTag group={x.bloodGroup} />
        </strong>
        <span className={x.startedAt && !x.endedAt ? "badge go" : "badge"}>
          {t(
            `blood.tx.${x.cancelReason ? "cancelled" : x.outcome ? x.outcome : x.startedAt ? "running" : "pending"}`,
          )}
        </span>
      </div>
      <p className="muted">
        {[
          t("blood.tx.first", { by: x.verifiedBy ?? "—" }),
          x.secondVerifiedBy && t("blood.tx.second", { by: x.secondVerifiedBy }),
          x.startedAt && t("blood.tx.started", { at: showTime(x.startedAt) }),
          x.endedAt && t("blood.tx.ended", { at: showTime(x.endedAt) }),
          x.cancelReason && t("blood.tx.why", { why: x.cancelReason }),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {x.observations && <p>{x.observations}</p>}
      {x.notes.map((n) => (
        <p key={n.at}>
          {n.note}{" "}
          <span className="muted">
            {showTime(n.at)} · {n.by}
          </span>
        </p>
      ))}
      {x.reactions.map((r) => (
        <div className="callout warn" key={r.id} data-reaction={r.incidentNumber}>
          <Icon name="alert" />
          <div>
            <strong>
              {t("blood.reaction")} · {t(`qual.severity.${r.severity}`)} ·{" "}
              <span className="code">{r.incidentNumber}</span>
            </strong>
            <p>
              {r.signs.map((s) => t(`blood.sign.${s}`)).join(", ")} · {showTime(r.noticedAt)}
              {r.by ? ` · ${r.by}` : ""}
            </p>
            {r.description && <p>{r.description}</p>}
            {r.immediateAction && <p>{r.immediateAction}</p>}
          </div>
        </div>
      ))}
    </>
  );
}

export const expiryText = (d: string): string => t("blood.expires", { day: showDate(d) });

/** Action qui demande un motif, dans une boîte unique par écran. */
export function useAsk(onDone: () => Promise<unknown>): {
  box: ReactNode;
  ask: (path: string, key: string) => void;
} {
  const [at, setAt] = useState<{ path: string; key: string } | null>(null);
  return {
    ask: (path, key) => setAt({ path, key }),
    box: (
      <VoidDialog
        path={at && `/api/blood${at.path}`}
        {...(at
          ? {
              title: t(`blood.ask.${at.key}`),
              help: t(`blood.ask.${at.key}.help`),
              action: t(`blood.ask.${at.key}`),
            }
          : {})}
        onClose={() => setAt(null)}
        onDone={async () => {
          await onDone();
        }}
      />
    ),
  };
}

export const groupField = (key = "bloodGroup", name = "blood.unit.group"): FieldSpec => ({
  key,
  label: name,
  type: "choice",
  options: GROUPS,
  optionLabel: groupText,
  required: true,
});

/** Refus de l'API, dans la langue de l'écran quand la raison est connue. Un refus au lit doit être compris par tous. */
export function BloodError({ error }: { error: unknown }): ReactNode {
  if (!(error instanceof ApiError)) return <ErrorBox error={error} />;
  return (
    <ErrorLine message={whyText({ code: error.code, message: error.message }) ?? error.message} />
  );
}

/** Lecture à la douchette : la touche Entrée passe au champ suivant, puis envoie. */
export function ScanForm({
  submit,
  why,
  onScan,
}: {
  submit: string;
  why?: string | null;
  onScan: (body: { card: string; unitNumber: string }) => Promise<boolean>;
}): ReactNode {
  const [card, setCard] = useState("");
  const [unit, setUnit] = useState("");
  const first = useRef<HTMLInputElement>(null);
  const bag = useRef<HTMLInputElement>(null);
  const stop = why ?? (card.trim() && unit.trim() ? null : t("blood.scan.why"));
  return (
    <form
      className="form"
      data-scan-form
      onSubmit={(e) => {
        e.preventDefault();
        if (!card.trim()) return;
        if (!unit.trim()) bag.current?.focus();
        else if (!stop)
          void onScan({ card: card.trim(), unitNumber: unit.trim() }).then((ok) => {
            // Refusé : les deux lectures sont à refaire, jamais à corriger à la main.
            setCard("");
            setUnit("");
            first.current?.focus();
            return ok;
          });
      }}
    >
      <div className="care-fields">
        <label>
          {t("blood.scan.card")}
          <input
            ref={first}
            value={card}
            onChange={(e) => setCard(e.target.value)}
            data-scan-card
            autoComplete="off"
          />
        </label>
        <label>
          {t("blood.scan.unit")}
          <input
            ref={bag}
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            data-scan-unit
            autoComplete="off"
          />
        </label>
      </div>
      <div className="actions">
        <Btn className="primary" type="submit" why={stop}>
          {submit}
        </Btn>
      </div>
    </form>
  );
}
