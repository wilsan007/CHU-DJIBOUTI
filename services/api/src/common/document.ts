import { esc } from "./html.ts";
import { formatLocal } from "./time.ts";

/** Présentation commune des documents remis par la caisse, en français et en arabe. */
export const money = (n: number): string =>
  `${String(Math.abs(n)).replace(/\B(?=(\d{3})+$)/g, " ")} FDJ`.replace(/^/, n < 0 ? "-" : "");
export const amount = (n: number): string => `<bdi dir="ltr">${money(n)}</bdi>`;
export const when = (iso: string): string => {
  const { date, time } = formatLocal(new Date(iso));
  return `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)} ${time}`;
};

const STYLE = `body{font:14px/1.45 system-ui,sans-serif;margin:24px;color:#111}
h1{font-size:20px;margin:0}h2{font-size:16px;margin:0 0 12px}table{width:100%;border-collapse:collapse;margin:12px 0}
th,td{border-bottom:1px solid #bbb;padding:6px 4px;text-align:left;vertical-align:top}.n{text-align:right;white-space:nowrap}
.ar{display:block;direction:rtl;text-align:right;color:#333}.mark{border:3px solid #111;padding:8px;font-size:18px;font-weight:700;text-align:center;margin:12px 0}
.sum td{font-weight:700}.note{border:1px solid #111;padding:8px;margin:12px 0}.sign{display:flex;gap:40px;margin-top:40px}.sign div{flex:1;border-top:1px solid #111;padding-top:6px}`;

export const page = (title: string, titleAr: string, body: string): string =>
  `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${STYLE}</style></head><body>
<h1>CHU Djibouti <span class="ar" lang="ar">مستشفى جيبوتي الجامعي</span></h1>
<h2>${esc(title)} <span class="ar" lang="ar">${esc(titleAr)}</span></h2>
${body}</body></html>`;

export const both = (fr: string, ar: string): string =>
  `${esc(fr)}<span class="ar" lang="ar">${esc(ar)}</span>`;
export const row = (fr: string, ar: string, value: string, strong = false): string =>
  `<tr${strong ? ' class="sum"' : ""}><td>${both(fr, ar)}</td><td class="n">${value}</td></tr>`;
