import { Agent, get } from "node:http";
import type { Ready } from "./server.ts";

/** Un écran : ce qu'il relit tout seul, et à quel rythme (celui de `useLive` dans le portail). */
interface Screen {
  role: string;
  share: number;
  every: number;
  paths: (r: Ready, i: number) => string[];
}
const SEARCHES = ["bade", "figo kale", "djisa", "runo", "wiyo te", "FICTIF-1234", "hukamino"];
const at = <T>(list: readonly T[], i: number): T => list[i % list.length] as T;
/** Répartition des postes : une hypothèse, à remplacer par celle du CHU quand elle sera connue. */
const SCREENS: Screen[] = [
  { role: "nurse", share: 14, every: 5000, paths: () => ["/api/stays", "/api/beds"] },
  {
    role: "nurse",
    share: 22,
    every: 5000,
    paths: (r, i) => [
      `/api/stays/${at(r.stays, i).id}`,
      `/api/stays/${at(r.stays, i).id}/care?date=${r.today}`,
    ],
  },
  {
    role: "doctor",
    share: 22,
    every: 5000,
    paths: (r, i) => [
      "/api/queue?department=CONS",
      "/api/lab/notifications?open=true",
      `/api/lab/patients/${at(r.patients, i)}/results`,
    ],
  },
  { role: "reception", share: 6, every: 5000, paths: () => ["/api/queue?department=CONS"] },
  {
    role: "reception",
    share: 6,
    every: 10_000,
    paths: (_r, i) => [`/api/patients?q=${encodeURIComponent(at(SEARCHES, i))}`],
  },
  {
    role: "cashier",
    share: 9,
    every: 5000,
    paths: () => [
      "/api/billing/cash-sessions/current",
      "/api/billing/invoices?status=pending&limit=200",
    ],
  },
  { role: "lab", share: 7, every: 5000, paths: () => ["/api/lab/requests", "/api/lab/specimens"] },
  {
    role: "pharmacy",
    share: 4,
    every: 5000,
    paths: () => [
      "/api/prescriptions?status=pending",
      "/api/prescriptions?status=partially_dispensed",
    ],
  },
  {
    role: "nurse",
    share: 6,
    every: 5000,
    paths: () => ["/api/emergency/board", "/api/emergency/expected"],
  },
  {
    role: "storekeeper",
    share: 2,
    every: 10_000,
    paths: () => ["/api/stock/orders", "/api/stock/alerts"],
  },
  { role: "direction", share: 2, every: 10_000, paths: (r) => [`/api/dashboard?date=${r.today}`] },
];

export interface Sample {
  route: string;
  ms: number;
  status: number;
  bytes: number;
}
const ID = /[0-9a-f]{8}-[0-9a-f-]{27}/g;
const routeOf = (path: string): string => path.replace(ID, ":id").replace(/=[^&]*(?=&|$)/g, "=…");

const agent = new Agent({ keepAlive: true, maxSockets: 200 });
function read(
  ready: Ready,
  path: string,
  token: string,
  seen: Map<string, string>,
): Promise<Sample> {
  return new Promise((resolve) => {
    const start = performance.now();
    const done = (status: number, bytes: number): void =>
      resolve({ route: routeOf(path), ms: performance.now() - start, status, bytes });
    const etag = seen.get(path);
    const req = get(
      {
        ...{ host: "127.0.0.1", port: ready.port, path, agent },
        headers: { authorization: `Bearer ${token}`, ...(etag ? { "if-none-match": etag } : {}) },
      },
      (res) => {
        let bytes = 0;
        res.on("data", (c: Buffer) => (bytes += c.length));
        res.on("end", () => {
          if (res.headers.etag) seen.set(path, res.headers.etag);
          done(res.statusCode ?? 0, bytes);
        });
      },
    );
    req.on("error", () => done(0, 0));
  });
}

/** Un hôpital qui travaille : des admissions et des relevés arrivent pendant la mesure, donc des listes changent. */
async function activity(ready: Ready, end: number): Promise<number> {
  const send = (role: string, path: string, body: unknown): Promise<Response> =>
    fetch(`http://127.0.0.1:${ready.port}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${at(ready.tokens[role] as string[], 0)}`,
      },
      body: JSON.stringify(body),
    });
  let refused = 0;
  for (let n = 0; performance.now() < end; n += 1) {
    const done = await Promise.all([
      send("nurse", `/api/stays/${at(ready.stays, n * 7).id}/nursing-records`, {
        vitals: [{ kind: "pulse", value: 60 + (n % 40) }],
      }),
      ...(n % 5 === 0
        ? [
            send("reception", "/api/admissions", {
              patientId: at(ready.newcomers, n / 5),
              departmentCode: "CONS",
              payerCode: "DIRECT",
              actCode: "CONS-GEN",
            }),
          ]
        : []),
    ]);
    for (const res of done) {
      if (!res.ok) refused += 1;
      await res.arrayBuffer();
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return refused;
}

export async function run(ready: Ready, posts: number, seconds: number): Promise<Sample[]> {
  const total = SCREENS.reduce((n, s) => n + s.share, 0);
  const end = performance.now() + seconds * 1000;
  const samples: Sample[] = [];
  const poste = async (i: number): Promise<void> => {
    let rank = Math.floor(((i * 37) % 100) * (total / 100));
    const screen = SCREENS.find((s) => (rank -= s.share) < 0) ?? (SCREENS[0] as Screen);
    const token = at(ready.tokens[screen.role] as string[], i);
    const seen = new Map<string, string>();
    // Les postes ne commencent pas tous à la même seconde.
    await new Promise((r) => setTimeout(r, (screen.every * ((i * 61) % 100)) / 100));
    while (performance.now() < end) {
      const from = performance.now();
      samples.push(
        ...(await Promise.all(screen.paths(ready, i).map((p) => read(ready, p, token, seen)))),
      );
      await new Promise((r) =>
        setTimeout(r, Math.max(0, screen.every - (performance.now() - from))),
      );
    }
  };
  const [refused] = await Promise.all([
    activity(ready, end),
    ...Array.from({ length: posts }, (_, i) => poste(i)),
  ]);
  if (refused) throw new Error(`${refused} saisie(s) d'essai refusée(s) : la mesure ne vaut rien.`);
  agent.destroy();
  return samples;
}

/** Valeur sous laquelle se trouvent `share` des mesures (rang le plus proche). */
export function percentile(sorted: readonly number[], share: number): number {
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}
const isError = (s: Sample): boolean => s.status !== 200 && s.status !== 304;

export function report(samples: readonly Sample[], seconds: number) {
  const line = (list: readonly Sample[]) => {
    const ms = list.map((s) => s.ms).sort((a, b) => a - b);
    return {
      reads: list.length,
      p50: Math.round(percentile(ms, 0.5)),
      p95: Math.round(percentile(ms, 0.95)),
      max: Math.round(ms.at(-1) ?? 0),
      kb: Math.round(list.reduce((n, s) => n + s.bytes, 0) / 1024),
      unchanged: list.filter((s) => s.status === 304).length,
      errors: list.filter(isError).length,
    };
  };
  const all = line(samples);
  const routes = [...new Set(samples.map((s) => s.route))]
    .map((route) => ({ route, ...line(samples.filter((s) => s.route === route)) }))
    .sort((a, b) => b.p95 - a.p95);
  const row = (name: string, l: typeof all): string =>
    `| ${name} | ${l.reads} | ${l.p50} | ${l.p95} | ${l.max} | ${l.kb} | ${l.unchanged} | ${l.errors} |`;
  const text = [
    "| Lecture | Nombre | Médiane (ms) | 95 % sous (ms) | Maximum (ms) | Envoyé (Ko) | Sans changement | Erreurs |",
    "| --- | --: | --: | --: | --: | --: | --: | --: |",
    ...routes.map((r) => row(`\`${r.route}\``, r)),
    row(`**Total** (${Math.round(all.reads / seconds)} par seconde)`, all),
  ].join("\n");
  return { ...all, routes, text };
}
