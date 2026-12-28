import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, untilLoaded } from "../api.ts";
import fr from "../../../../packages/i18n/src/fr.json";
import ar from "../../../../packages/i18n/src/ar.json";
import { showTime } from "../care.tsx";
import { label } from "../i18n.ts";
import { useLive } from "../ui.tsx";

const REFRESH_MS = 5000;
const SILENT_MS = 30_000;
type Key =
  "display.called" | "display.next" | "display.none" | "display.stopped" | "display.updated";

/** Les deux langues ensemble : personne ne touche cet écran pour en changer. */
function Both({ k }: { k: Key }): ReactNode {
  return (
    <>
      <span lang="fr" dir="ltr">
        {fr[k]}
      </span>
      <span lang="ar" dir="rtl">
        {ar[k]}
      </span>
    </>
  );
}

/** Écran de la salle d'attente : seulement des numéros, jamais de nom. */
export function QueueDisplay({ department }: { department: string }): ReactNode {
  const live = useLive(
    useCallback(
      () =>
        api<{ called: string[]; next: string[] }>(
          `/api/queue/display?department=${encodeURIComponent(department)}`,
        ),
      [department],
    ),
    REFRESH_MS,
  );
  const [names, setNames] = useState<{ nameFr: string; nameAr: string } | null>(null);
  useEffect(() => {
    return untilLoaded(() =>
      api<{ code: string; nameFr: string; nameAr: string }[]>("/api/catalog/departments").then(
        (d) => setNames(d.find((x) => x.code === department) ?? null),
      ),
    );
  }, [department]);
  const [now, setNow] = useState(Date.now);
  const [opened] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  // Des numéros figés tromperaient la salle : au-delà de 30 secondes sans réponse, ils disparaissent.
  const stopped = now - (live.at?.getTime() ?? opened) > SILENT_MS;
  const { called = [], next = [] } = live.data ?? {};
  useEffect(() => {
    document.title = label(names?.nameFr ?? department, names?.nameAr);
  }, [names, department]);
  return (
    <main className="queue-display" data-display={stopped ? "stopped" : "live"}>
      <h1>
        <span lang="fr" dir="ltr">
          {names?.nameFr ?? department}
        </span>
        {names && (
          <span lang="ar" dir="rtl">
            {names.nameAr}
          </span>
        )}
      </h1>
      {stopped ? (
        <p role="alert" className="stopped">
          <Both k="display.stopped" />
        </p>
      ) : (
        <>
          <section aria-live="polite">
            <h2>
              <Both k="display.called" />
            </h2>
            {called.length === 0 ? (
              <p>
                <Both k="display.none" />
              </p>
            ) : (
              <ul className="called">
                {called.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            )}
          </section>
          {next.length > 0 && (
            <section>
              <h2>
                <Both k="display.next" />
              </h2>
              <ul className="next">
                {next.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {live.at && (
        <p className="updated">
          <Both k="display.updated" />
          <time>{showTime(live.at.toISOString()).slice(11)}</time>
        </p>
      )}
    </main>
  );
}
