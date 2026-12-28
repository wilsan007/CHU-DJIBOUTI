import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ApiError, untilLoaded } from "../api.ts";
import { label, t, useLang } from "../i18n.ts";
import { Icon, Mark, type IconName } from "../icons.tsx";
import { tint } from "../shell/windows.tsx";
import { NetBanner } from "../shell/NetBanner.tsx";
import { EnvBanner, LanguageButton, ThemeButton } from "../shell/parts.tsx";
import {
  Btn,
  ConfirmHost,
  Empty,
  ErrorBox,
  Guard,
  Notice,
  ProgressBar,
  Skeleton,
  Tabs,
  confirmAction,
  fdj,
} from "../ui.tsx";
import { getToken, papi, setToken } from "./patientApi.ts";

interface Appt {
  id: string;
  startsAt: string;
  status: string;
  practitionerName: string | null;
}
interface Practitioner {
  id: string;
  name: string;
  departmentCode: string;
  departmentNameFr: string;
  departmentNameAr: string;
}
interface Result {
  requestNumber: string;
  labelFr: string;
  labelAr: string;
  value: number | string | null;
  unit: string | null;
  flag: string;
  validatedAt: string;
}
interface Invoice {
  number: string;
  issuedAt: string;
  status: string;
  total: number;
  patientAmount: number;
  amountDue: number;
}
type Tab = "appointments" | "results" | "invoices";

export function PatientApp(): ReactNode {
  useLang();
  const [signedIn, setSignedIn] = useState(getToken() !== null);
  useEffect(() => {
    document.title = t("patient.brand");
  });
  const signOut = useCallback(() => {
    setToken(null);
    setSignedIn(false);
  }, []);
  return (
    <div className="patient">
      <a className="skip" href="#contenu">
        {t("common.skip")}
      </a>
      <EnvBanner />
      <NetBanner />
      <header className="bar">
        <Mark size={34} />
        <strong className="patient-brand">{t("patient.brand")}</strong>
        <span className="spacer" />
        <LanguageButton />
        <ThemeButton />
        {signedIn && (
          <button
            className="ghost logout"
            title={t("nav.logout")}
            onClick={() => {
              void papi("/api/portal/logout", { method: "POST", body: {} }).catch(() => {});
              signOut();
            }}
          >
            <Icon name="logout" />
            <span className="logout-label">{t("nav.logout")}</span>
          </button>
        )}
        <ProgressBar />
      </header>
      <main id="contenu" tabIndex={-1}>
        <Guard>
          {signedIn ? (
            <Home onExpired={signOut} />
          ) : (
            <div className="login">
              <Login onDone={() => setSignedIn(true)} />
            </div>
          )}
        </Guard>
      </main>
      <ConfirmHost />
    </div>
  );
}

const TABS: Tab[] = ["appointments", "results", "invoices"];
const TAB_ICONS: Record<Tab, IconName> = {
  appointments: "appointments",
  results: "lab",
  invoices: "cashier",
};

function Login({ onDone }: { onDone: () => void }): ReactNode {
  const [identifier, setIdentifier] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"id" | "code">("id");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card form" data-patient-login>
      <Mark size={56} />
      <h1>{t("patient.login.title")}</h1>
      <ErrorBox error={error} />
      {step === "id" ? (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await papi("/api/portal/otp/request", {
                body: { identifier: identifier.trim() },
                auth: false,
              });
              setStep("code");
            });
          }}
        >
          <label>
            {t("patient.login.identifier")}
            <input
              inputMode="numeric"
              autoComplete="off"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
            />
          </label>
          <p className="muted">{t("patient.login.hint")}</p>
          <Btn
            className="primary"
            type="submit"
            why={busy ? null : identifier.trim().length < 3 ? t("why.id") : null}
          >
            {t("patient.login.send")}
          </Btn>
        </form>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await papi<{ token: string }>("/api/portal/otp/verify", {
                body: { identifier: identifier.trim(), code },
                auth: false,
              });
              setToken(r.token);
              onDone();
            });
          }}
        >
          <Notice keep>{t("patient.login.sent")}</Notice>
          <label>
            {t("patient.login.code")}
            <input
              className="otp"
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
          </label>
          <div className="actions">
            <Btn
              className="primary"
              type="submit"
              why={busy ? null : code.length !== 6 ? t("why.code6") : null}
            >
              {t("patient.login.verify")}
            </Btn>
            <button type="button" onClick={() => (setStep("id"), setCode(""), setError(null))}>
              {t("patient.login.back")}
            </button>
          </div>
        </form>
      )}
      {/* Ce que l'on trouve une fois connecté. */}
      <ul className="login-tabs">
        {TABS.map((x) => (
          <li key={x}>
            <span className="tile-icon tinted" style={tint(TAB_ICONS[x])}>
              <Icon name={TAB_ICONS[x]} />
            </span>
            {t(`patient.tab.${x}`)}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Home({ onExpired }: { onExpired: () => void }): ReactNode {
  const [tab, setTab] = useState<Tab>("appointments");
  const [me, setMe] = useState<{ name: string; identifier: string } | null>(null);
  useEffect(() => {
    return untilLoaded(
      () => papi<{ name: string; identifier: string }>("/api/portal/me").then(setMe),
      (e) => {
        if (e instanceof ApiError && e.status === 401) onExpired();
      },
    );
  }, [onExpired]);
  return (
    <>
      <div className="patient-hello">
        <h1 data-patient-name>{me ? t("patient.hello", { name: me.name }) : ""}</h1>
        {me && <p className="muted code">{me.identifier}</p>}
      </div>
      <Tabs
        name={t("patient.brand")}
        tabs={TABS}
        current={tab}
        onPick={setTab}
        label={(x) => t(`patient.tab.${x}`)}
      />
      {tab === "appointments" && <Appointments onExpired={onExpired} />}
      {tab === "results" && <Results onExpired={onExpired} />}
      {tab === "invoices" && <Invoices onExpired={onExpired} />}
    </>
  );
}

const useLoad = <T,>(path: string, onExpired: () => void) => {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const read = useCallback(async () => setData(await papi<T>(path)), [path]);
  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) onExpired();
      else setError(e);
    },
    [onExpired],
  );
  const load = useCallback(() => read().catch(fail), [read, fail]);
  useEffect(() => untilLoaded(read, fail), [read, fail]);
  return { data, error, reload: load };
};

const when = (iso: string): string =>
  new Date(iso).toLocaleString(
    document.documentElement.lang === "ar" ? "ar-DJ-u-nu-latn" : "fr-FR",
    {
      dateStyle: "medium",
      timeStyle: "short",
    },
  );

function Appointments({ onExpired }: { onExpired: () => void }): ReactNode {
  const list = useLoad<{ appointments: Appt[] }>("/api/portal/me/appointments", onExpired);
  const [practitioners, setPractitioners] = useState<Practitioner[]>([]);
  const [dep, setDep] = useState("");
  const [pid, setPid] = useState("");
  const [date, setDate] = useState("");
  const [slots, setSlots] = useState<{ startsAt: string }[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    return untilLoaded(() =>
      papi<{ practitioners: Practitioner[] }>("/api/portal/practitioners").then((r) =>
        setPractitioners(r.practitioners),
      ),
    );
  }, []);
  // P9-05 : choisir le service avant le médecin ; seuls les services ouverts en ligne sont proposés (un seul : pas de choix à faire).
  const departments = [...new Map(practitioners.map((p) => [p.departmentCode, p])).values()];
  const service = departments.length === 1 ? departments[0]?.departmentCode : dep;
  const doctors = practitioners.filter((p) => p.departmentCode === service);
  useEffect(() => {
    setSlots(null);
    if (!pid || !date) return undefined;
    let stale = false;
    const stop = untilLoaded(
      () =>
        papi<{ slots: { startsAt: string }[] }>(
          `/api/portal/practitioners/${pid}/slots?date=${date}`,
        ).then((r) => {
          if (!stale) setSlots(r.slots);
        }),
      setError,
    );
    return () => {
      stale = true;
      stop();
    };
  }, [pid, date]);
  const act = async (fn: () => Promise<unknown>, message: string): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      await fn();
      setNotice(message);
      await list.reload();
      setSlots(null);
      setDate("");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onExpired();
      else setError(e);
    }
  };
  return (
    <div className="cols">
      <div className="card" data-appointments>
        <h2>{t("patient.appointments.mine")}</h2>
        <ErrorBox error={list.error} />
        {!list.data && !list.error && <Skeleton rows={2} />}
        {list.data?.appointments.length === 0 && (
          <Empty icon="mySpace">{t("patient.appointments.empty")}</Empty>
        )}
        <ul className="plain">
          {list.data?.appointments.map((a) => (
            <li key={a.id} className="item" data-appointment={a.id}>
              <span className="grow">
                <strong>{when(a.startsAt)}</strong>
                <br />
                <span className="muted">{a.practitionerName}</span>
              </span>
              <span className={a.status === "booked" ? "badge go" : "badge"}>
                {t(`patient.appt.${a.status}`)}
              </span>
              {a.status === "booked" && (
                <button
                  onClick={() =>
                    void confirmAction(
                      t("confirm.cancelAppt"),
                      t("patient.appointments.cancel"),
                    ).then((ok) =>
                      ok
                        ? act(
                            () => papi(`/api/portal/me/appointments/${a.id}/cancel`, { body: {} }),
                            t("patient.appointments.cancelled"),
                          )
                        : undefined,
                    )
                  }
                >
                  {t("patient.appointments.cancel")}
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="card form">
        <h2>{t("patient.appointments.book")}</h2>
        <ErrorBox error={error} />
        <Notice>{notice}</Notice>
        {departments.length > 1 && (
          <label>
            {t("patient.appointments.service")}
            <select
              value={dep}
              onChange={(e) => {
                setDep(e.target.value);
                setPid("");
                setDate("");
                setSlots(null);
              }}
            >
              <option value="">{t("patient.appointments.chooseService")}</option>
              {departments.map((d) => (
                <option key={d.departmentCode} value={d.departmentCode}>
                  {label(d.departmentNameFr, d.departmentNameAr)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t("patient.appointments.doctor")}
          <select value={pid} onChange={(e) => setPid(e.target.value)}>
            <option value="">{t("patient.appointments.choose")}</option>
            {doctors.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("patient.appointments.date")}
          <input
            type="date"
            min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        {pid && date && slots?.length === 0 && (
          <p className="muted">{t("patient.appointments.noslot")}</p>
        )}
        <div className="slots">
          {slots?.map((s) => (
            <button
              key={s.startsAt}
              data-slot={s.startsAt}
              onClick={() =>
                void act(
                  () =>
                    papi("/api/portal/me/appointments", {
                      body: { practitionerId: pid, startsAt: s.startsAt },
                    }),
                  t("patient.appointments.booked"),
                )
              }
            >
              {new Date(s.startsAt).toLocaleTimeString(
                document.documentElement.lang === "ar" ? "ar-DJ-u-nu-latn" : "fr-FR",
                {
                  hour: "2-digit",
                  minute: "2-digit",
                },
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function Results({ onExpired }: { onExpired: () => void }): ReactNode {
  const r = useLoad<{ results: Result[]; withheld: number; pendingCount: number }>(
    "/api/portal/me/results",
    onExpired,
  );
  return (
    <div className="card" data-results>
      <h2>{t("patient.results.title")}</h2>
      <ErrorBox error={r.error} />
      <p className="muted">{t("patient.results.policy")}</p>
      {r.data && r.data.withheld > 0 && (
        <p role="status" className="warn" data-withheld>
          <Icon name="info" />
          {t("patient.results.withheld", { n: r.data.withheld })}
        </p>
      )}
      {r.data && r.data.pendingCount > 0 && (
        <p className="muted">{t("patient.results.pending", { n: r.data.pendingCount })}</p>
      )}
      {!r.data && !r.error && <Skeleton rows={3} />}
      {r.data?.results.length === 0 && r.data.withheld === 0 && r.data.pendingCount === 0 && (
        <Empty icon="lab">{t("patient.results.empty")}</Empty>
      )}
      <ul className="plain">
        {r.data?.results.map((x, i) => (
          <li key={i} className="item">
            <span className="grow">
              {label(x.labelFr, x.labelAr)}
              <br />
              <span className="muted">{when(x.validatedAt)}</span>
            </span>
            <span>
              <strong className="reading">{x.value}</strong> {x.unit}
            </span>
            <span className={x.flag === "normal" ? "flag ok" : "flag abnormal"}>
              {t(`lab.flag.${x.flag}`)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Invoices({ onExpired }: { onExpired: () => void }): ReactNode {
  const r = useLoad<{ invoices: Invoice[] }>("/api/portal/me/invoices", onExpired);
  return (
    <div className="card" data-invoices>
      <h2>{t("patient.invoices.title")}</h2>
      <ErrorBox error={r.error} />
      {!r.data && !r.error && <Skeleton rows={3} />}
      {r.data?.invoices.length === 0 && <Empty icon="cashier">{t("patient.invoices.empty")}</Empty>}
      <ul className="plain">
        {r.data?.invoices.map((i) => (
          <li key={i.number} className="item">
            <span className="grow">
              <span className="code">{i.number}</span>
              <br />
              <span className="muted">{when(i.issuedAt)}</span>
            </span>
            <strong>{fdj(i.patientAmount)}</strong>
            <span className={i.status === "paid" ? "flag ok" : "flag abnormal"}>
              {t(`patient.invoice.${i.status}`)}
            </span>
          </li>
        ))}
      </ul>
      <p className="muted">{t("patient.invoices.pay")}</p>
    </div>
  );
}
