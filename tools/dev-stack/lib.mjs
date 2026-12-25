/* global process, fetch, URLSearchParams */
// Appels d'API authentifiés (compte de test « chu-dev-cli » de Keycloak), partagés par demo-data.mjs et e2e.mjs.
export const KC = process.env.KEYCLOAK_URL ?? "http://localhost:8081/auth";
export const API = process.env.API_URL ?? "http://localhost:3100";
const PASSWORD = process.env.CHU_DEV_USER_PASSWORD;
if (!PASSWORD) throw new Error("CHU_DEV_USER_PASSWORD est obligatoire");

const tokens = new Map();
export const token = async (user) => {
  const known = tokens.get(user);
  if (known && known.until > Date.now()) return known.value;
  const res = await fetch(`${KC}/realms/chu/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "chu-dev-cli",
      username: user,
      password: PASSWORD,
    }),
  });
  const json = await res.json();
  if (!json.access_token) throw new Error(`connexion de ${user} refusée : ${res.status}`);
  tokens.set(user, { value: json.access_token, until: Date.now() + 120_000 });
  return json.access_token;
};

export const call = async (user, path, { method = "GET", body, csv, allow = [] } = {}) => {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await token(user)}`,
      ...(csv !== undefined
        ? { "content-type": "text/csv" }
        : body
          ? { "content-type": "application/json" }
          : {}),
    },
    body: csv ?? (body ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  if (!res.ok && !allow.includes(res.status))
    throw new Error(`${method} ${path} : ${res.status} ${text.slice(0, 300)}`);
  return { status: res.status, data: text ? JSON.parse(text) : null };
};
