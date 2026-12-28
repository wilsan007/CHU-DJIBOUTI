import { useCallback, useState, type ReactNode } from "react";
import { api, can, type Me } from "../api.ts";
import { DepartmentPicker, useDepartment } from "../department.tsx";
import { label, t } from "../i18n.ts";
import { SpecialtyForms } from "../SpecialtyForms.tsx";
import { Btn, Empty, ErrorBox, Notice, PageHead, Skeleton, useLive, Deceased } from "../ui.tsx";
import { EquipmentAlert } from "./EquipmentFaults.tsx";

interface Ticket {
  id: string;
  code: string;
  orderNumber: string;
  status: "sent" | "in_progress" | "completed" | "cancelled";
  patient: { name: string; identifier: string; deceasedAt?: string | null } | null;
  items: { actCode: string; labelFr: string; labelAr: string; quantity: number }[];
}

/** Prestations à réaliser par le service (tickets libérés par la caisse ou urgences vitales). */
export function Tickets({ me }: { me: Me }): ReactNode {
  const department = useDepartment("tickets", "HOSP");
  // La pharmacie ne sert que son service ; le personnel infirmier choisit le sien.
  const nurse = me.roles.includes("nurse");
  const code = nurse ? department.code : "PHARM";
  const [failure, setFailure] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  // P9-06 : une saisie de compte rendu non enregistrée bloque « Terminer ».
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const mark = useCallback((id: string, dirty: boolean) => {
    setUnsaved((old) => {
      if (old.has(id) === dirty) return old;
      const next = new Set(old);
      if (dirty) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const live = useLive(
    useCallback(
      async () =>
        (
          await api<{ tickets: Ticket[] }>(
            `/api/department-tickets?department=${encodeURIComponent(code)}`,
          )
        ).tickets.filter((x) => x.status === "sent" || x.status === "in_progress"),
      [code],
    ),
    5000,
  );
  const move = async (ticket: Ticket, action: "start" | "complete"): Promise<void> => {
    setFailure(null);
    setNotice("");
    try {
      await api(`/api/department-tickets/${ticket.id}/${action}`, { method: "POST" });
      setNotice(t(`tickets.${action}.done`, { code: ticket.code }));
      await live.reload();
    } catch (e) {
      setFailure(e);
    }
  };
  return (
    <section>
      <PageHead title={t("tickets.title")} sub={t("tickets.hint")} />
      <div className="stack">
        <ErrorBox error={failure ?? live.error ?? department.error} />
        <Notice>{notice}</Notice>
        {nurse && (
          <DepartmentPicker
            value={department.code}
            list={department.list}
            onChange={department.choose}
          />
        )}
        <EquipmentAlert department={code} />
        {!live.data && !live.error && <Skeleton />}
        {live.data?.length === 0 && <Empty icon="tickets">{t("tickets.empty")}</Empty>}
        <ul className="list">
          {live.data?.map((x) => (
            <li key={x.id} className="card" data-ticket={x.code}>
              <div className="row-top">
                <strong>{x.patient?.name}</strong>
                <Deceased at={x.patient?.deceasedAt} />
                <span className="code">{x.code}</span>
              </div>
              <ul>
                {x.items.map((i) => (
                  <li key={i.actCode}>
                    {label(i.labelFr, i.labelAr)} × {i.quantity}
                  </li>
                ))}
              </ul>
              {x.status === "in_progress" && can("clinical:read") && (
                <SpecialtyForms
                  path={`/api/department-tickets/${x.id}`}
                  onUnsaved={(dirty) => mark(x.id, dirty)}
                />
              )}
              <div className="actions">
                {x.status === "sent" ? (
                  <button className="primary" onClick={() => void move(x, "start")}>
                    {t("tickets.start")}
                  </button>
                ) : (
                  <Btn
                    className="primary"
                    why={unsaved.has(x.id) ? t("why.formUnsaved") : null}
                    onClick={() => void move(x, "complete")}
                  >
                    {t("tickets.complete")}
                  </Btn>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
