import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { t } from "../i18n.ts";
import {
  Capped,
  Btn,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  SearchBox,
  Skeleton,
  confirmAction,
  useLive,
} from "../ui.tsx";

const ROLES = [
  "reception",
  "cashier",
  "doctor",
  "nurse",
  "lab",
  "biologist",
  "imaging",
  "pharmacy",
  "storekeeper",
  "hr",
  "biomedical",
  "quality",
  "mortuary",
  "kitchen",
  "direction",
  "admin",
] as const;

interface User {
  id: string;
  username: string;
  roles: string[];
  status: string;
  lastSeen: string;
  disabledReason: string | null;
}

/** Administration des comptes : désactivation immédiate (tous modules), création et changement de rôle par Keycloak. */
export function Admin(): ReactNode {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [form, setForm] = useState({ username: "", email: "", role: "nurse", password: "" });
  const [q, setQ] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");

  const live = useLive(
    useCallback(async () => (await api<{ users: User[] }>("/api/admin/users")).users, []),
  );
  const users = live.data ?? [];
  const load = live.reload;

  const run = async (fn: () => Promise<string | undefined>): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      setNotice((await fn()) ?? "");
      await load();
    } catch (e) {
      setError(e);
    }
  };
  const shown = users.filter((u) => u.username.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <section>
      <PageHead title={t("admin.title")} />
      <ErrorBox error={error ?? live.error} />
      <Capped list="users" count={live.data?.length} />
      <Notice>{notice}</Notice>
      <div className="cols wide-first after-messages">
        <div className="card">
          <h2>
            {t("admin.users")} {live.data && <span className="badge">{users.length}</span>}
          </h2>
          <SearchBox
            aria-label={t("common.search")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {!live.data && !live.error && <Skeleton rows={6} />}
          {live.data && shown.length === 0 && (
            <Empty icon="search">{t("common.noMatch", { q: q.trim() })}</Empty>
          )}
          <ul className="plain users">
            {shown.map((u) => (
              <li key={u.id} data-user={u.username} data-status={u.status}>
                <p className="item user-id">
                  <strong className="grow">{u.username}</strong>
                  <span className={u.status === "active" ? "flag ok" : "flag critical"}>
                    {t(`admin.status.${u.status}`)}
                  </span>
                  <span className="muted">{u.roles.map((r) => t(`role.${r}`)).join(", ")}</span>
                  {u.disabledReason && <span className="muted">· {u.disabledReason}</span>}
                </p>
                <div className="inline">
                  {u.status === "active" ? (
                    <>
                      <input
                        aria-label={t("admin.reason")}
                        placeholder={t("admin.reason")}
                        value={reasons[u.id] ?? ""}
                        onChange={(e) => setReasons({ ...reasons, [u.id]: e.target.value })}
                      />
                      <Btn
                        why={
                          (reasons[u.id] ?? "").trim().length < 3 ? t("why.reason", { n: 3 }) : null
                        }
                        onClick={() =>
                          void run(async () => {
                            if (
                              !(await confirmAction(
                                t("confirm.disableAccount", { username: u.username }),
                                t("admin.disable"),
                              ))
                            )
                              return undefined;
                            await api(`/api/admin/users/${u.id}/disable`, {
                              method: "POST",
                              body: { reason: reasons[u.id]?.trim() },
                            });
                            return t("admin.disabled.done");
                          })
                        }
                      >
                        {t("admin.disable")}
                      </Btn>
                      <Btn
                        why={
                          (reasons[u.id] ?? "").trim().length < 3 ? t("why.reason", { n: 3 }) : null
                        }
                        onClick={() =>
                          void run(async () => {
                            if (
                              !(await confirmAction(
                                t("confirm.resetSecond", { username: u.username }),
                                t("admin.resetSecond"),
                              ))
                            )
                              return undefined;
                            const { removed } = await api<{ removed: number }>(
                              `/api/admin/users/${u.id}/reset-second-factor`,
                              { method: "POST", body: { reason: reasons[u.id]?.trim() } },
                            );
                            return t(
                              removed > 0 ? "admin.resetSecond.done" : "admin.resetSecond.nothing",
                              { username: u.username },
                            );
                          })
                        }
                      >
                        {t("admin.resetSecond")}
                      </Btn>
                    </>
                  ) : (
                    <button
                      onClick={() =>
                        void run(async () => {
                          await api(`/api/admin/users/${u.id}/enable`, {
                            method: "POST",
                            body: {},
                          });
                          return t("admin.enabled.done");
                        })
                      }
                    >
                      {t("admin.enable")}
                    </button>
                  )}
                </div>
                <div className="inline">
                  <select
                    aria-label={t("admin.new.role")}
                    value={roles[u.id] ?? u.roles[0] ?? ""}
                    onChange={(e) => setRoles({ ...roles, [u.id]: e.target.value })}
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {t(`role.${r}`)}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() =>
                      void run(async () => {
                        await api(`/api/admin/users/${u.id}/role`, {
                          method: "PUT",
                          body: { role: roles[u.id] ?? u.roles[0] },
                        });
                        return t("admin.role.done");
                      })
                    }
                  >
                    {t("admin.role.change")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div className="card form">
          <h2>{t("admin.new")}</h2>
          <label>
            {t("admin.new.username")}
            <input
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
            />
          </label>
          <label>
            {t("admin.new.email")}
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </label>
          <label>
            {t("admin.new.role")}
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`role.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("admin.new.password")}
            <input
              type="password"
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          </label>
          <Btn
            className="primary"
            why={
              form.username.trim().length < 3 ||
              !form.email.includes("@") ||
              form.password.length < 12
                ? t("why.fields")
                : null
            }
            onClick={() =>
              void run(async () => {
                await api("/api/admin/users", {
                  method: "POST",
                  body: {
                    username: form.username.trim(),
                    email: form.email.trim(),
                    role: form.role,
                    temporaryPassword: form.password,
                  },
                });
                setForm({ ...form, username: "", email: "", password: "" });
                return t("admin.new.created", { username: form.username.trim() });
              })
            }
          >
            {t("admin.new.create")}
          </Btn>
        </div>
      </div>
    </section>
  );
}
