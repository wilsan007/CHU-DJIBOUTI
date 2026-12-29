#!/usr/bin/env bash
# Pile de développement locale pour les tests de bout en bout : PostgreSQL (Docker), Keycloak (archive), API, portail.
# Mode « même origine » (PUBLIC_URL=https://hote:port) : Keycloak est servi sous /auth du portail (comme en production derrière
# Nginx) ; nécessaire quand le navigateur n'est pas sur la même machine (GitHub Codespaces, serveur de recette).
# Usage : KEYCLOAK_HOME=/chemin/keycloak-26.8.1 tools/dev-stack/stack.sh start|stop|env
#         tools/dev-stack/stack.sh supabase   (pile déjà démarrée : relance la seule API sur la base Supabase de `.env`)
# Les mots de passe sont tirés au hasard à chaque démarrage et écrits dans $STACK_DIR (hors dépôt).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STACK_DIR="${STACK_DIR:-/tmp/chu-dev-stack}"
PG_IMAGE="${PG_IMAGE:-postgres:16}"
PG_PORT="${PG_PORT:-55432}"
API_PORT="${API_PORT:-3100}"
KC_PORT="${KC_PORT:-8081}"
WEB_PORT="${WEB_PORT:-8080}"
PG_CONTAINER="${PG_CONTAINER:-chu-pg}"
PUBLIC_URL="${PUBLIC_URL:-}"
KC_PATH=""; KC_EXTRA=(); ISSUER_BASE="http://localhost:$KC_PORT"; PORTAL_AUTH=""
[ "$KC_PORT" = 8081 ] || PORTAL_AUTH="http://localhost:$KC_PORT/realms/chu"
if [ -n "$PUBLIC_URL" ]; then
  KC_PATH="/auth"; ISSUER_BASE="$PUBLIC_URL/auth"; PORTAL_AUTH="/auth/realms/chu"
  KC_EXTRA=(--http-relative-path=/auth "--hostname=$PUBLIC_URL/auth" --proxy-headers=xforwarded)
fi
# Lance un service dans sa propre session (macOS n'a pas `setsid` : perl, fourni avec le système, fait la même chose).
detach() {
  if command -v setsid >/dev/null 2>&1; then exec setsid nohup "$@"; fi
  exec perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or die $!' nohup "$@"
}
# Arrête un service lancé par ce script, et lui seul : jamais les autres programmes node ou java du poste.
stop_service() {
  local file="$STACK_DIR/$1.pid" pid
  [ -f "$file" ] || return 0
  pid="$(cat "$file")"
  if ps -o command= -p "$pid" 2>/dev/null | grep -qE 'java|kc\.sh|pnpm|node'; then
    kill -- "-$pid" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 -- "-$pid" 2>/dev/null || break; sleep 1; done
    kill -9 -- "-$pid" 2>/dev/null || true
  fi
  rm -f "$file"
}
# Refuse de démarrer si un port est pris : sinon le script attendrait sans fin, ou parlerait à un autre programme.
require_free_ports() {
  local port
  for port in "$PG_PORT" "$API_PORT" "$KC_PORT" "$WEB_PORT"; do
    if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
      echo "Le port $port est déjà utilisé. Libérez-le, ou lancez « stack.sh stop » si la pile tourne déjà." >&2; exit 1
    fi
  done
}
# Attend qu'une adresse réponde. Au-delà du délai, montre la fin du journal du service au lieu d'attendre sans fin.
wait_for() {
  local name="$1" url="$2" seconds="${3:-180}"
  for _ in $(seq 1 "$seconds"); do curl -fs "$url" >/dev/null 2>&1 && return 0; sleep 1; done
  echo "Le service « $name » ne répond pas après $seconds secondes ($url). Fin de son journal :" >&2
  tail -n 40 "$STACK_DIR/$name.log" >&2 || true
  exit 1
}
rand() { head -c8 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

# Déclare l'adresse publique comme adresse de retour du client « chu-web » (le domaine importé ne connaît que localhost).
allow_public_redirect() {
  local dev="$1" tk cid
  tk="$(curl -s -X POST "http://localhost:$KC_PORT$KC_PATH/realms/master/protocol/openid-connect/token" -d grant_type=password -d client_id=admin-cli -d username=admin -d "password=adm-$dev" | python3 -c 'import sys,json;print(json.load(sys.stdin)["access_token"])')"
  cid="$(curl -s -H "authorization: Bearer $tk" "http://localhost:$KC_PORT$KC_PATH/admin/realms/chu/clients?clientId=chu-web" | python3 -c 'import sys,json;print(json.load(sys.stdin)[0]["id"])')"
  curl -s -H "authorization: Bearer $tk" "http://localhost:$KC_PORT$KC_PATH/admin/realms/chu/clients/$cid" \
    | PU="$PUBLIC_URL" python3 -c 'import sys,json,os;c=json.load(sys.stdin);u=os.environ["PU"];c["redirectUris"]+=[u+"/*"];c["webOrigins"]+=[u];print(json.dumps(c))' > "$STACK_DIR/client.json"
  curl -s -o /dev/null -X PUT -H "authorization: Bearer $tk" -H "content-type: application/json" -d @"$STACK_DIR/client.json" "http://localhost:$KC_PORT$KC_PATH/admin/realms/chu/clients/$cid"
}

start() {
  : "${KEYCLOAK_HOME:?KEYCLOAK_HOME doit pointer vers keycloak-26.x (archive décompressée)}"
  docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
  require_free_ports
  mkdir -p "$STACK_DIR"
  local admin dev kcadmin bridge
  admin="$(rand)"; dev="Dev-$(rand)-Aa1"; kcadmin="adm-$(rand)"; bridge="br-$(rand)"
  printf '%s' "$admin" > "$STACK_DIR/pg_admin"; printf '%s' "$dev" > "$STACK_DIR/dev_password"; printf '%s' "$kcadmin" > "$STACK_DIR/admin_client_secret"; printf '%s' "$bridge" > "$STACK_DIR/lab_bridge_secret"

  docker run -d --name "$PG_CONTAINER" -e POSTGRES_PASSWORD="$admin" -p "127.0.0.1:$PG_PORT:5432" "$PG_IMAGE" >/dev/null
  until docker exec "$PG_CONTAINER" pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
  sleep 2

  export DATABASE_ADMIN_URL="postgres://postgres:$admin@127.0.0.1:$PG_PORT/postgres" CHU_MIGRATOR_PASSWORD="m$admin" CHU_APP_PASSWORD="a$admin"
  # Node directement, sans pnpm : pnpm retire NODE_V8_COVERAGE, et la couverture de l'API serait perdue (docs/tests/couverture.md).
  (cd "$ROOT/services/api" && node src/bootstrap-cli.ts >/dev/null && DATABASE_MIGRATOR_URL="postgres://chu_migrator:m$admin@127.0.0.1:$PG_PORT/chu" node src/migrate-cli.ts >/dev/null)

  rm -rf "$KEYCLOAK_HOME/data/h2" "$KEYCLOAK_HOME/data/transaction-logs"
  mkdir -p "$KEYCLOAK_HOME/data/import"; sed "s#http://localhost:8080#http://localhost:$WEB_PORT#g" "$ROOT/infra/keycloak/realm-chu.json" > "$KEYCLOAK_HOME/data/import/realm-chu.json"
  # `detach` (exec) remplace le sous-shell par le service : aucun processus intermédiaire ne garde la sortie du script ouverte.
  ( cd "$KEYCLOAK_HOME" && CHU_DEV_USER_PASSWORD="$dev" CHU_ADMIN_CLIENT_SECRET="$kcadmin" CHU_LAB_BRIDGE_SECRET="$bridge" KC_BOOTSTRAP_ADMIN_USERNAME=admin KC_BOOTSTRAP_ADMIN_PASSWORD="adm-$dev" \
    detach bin/kc.sh start-dev --import-realm --http-port="$KC_PORT" --http-host=0.0.0.0 ${KC_EXTRA[@]+"${KC_EXTRA[@]}"} > "$STACK_DIR/keycloak.log" 2>&1 < /dev/null ) &
  echo $! > "$STACK_DIR/keycloak.pid"
  wait_for keycloak "http://localhost:$KC_PORT$KC_PATH/realms/chu"
  if [ -n "$PUBLIC_URL" ]; then allow_public_redirect "$dev"; fi

  ( cd "$ROOT/services/api" && DATABASE_URL="postgres://chu_app:a$admin@127.0.0.1:$PG_PORT/chu" AUTH_ISSUER="$ISSUER_BASE/realms/chu" AUTH_AUDIENCE=chu-api \
    AUTH_JWKS_URL="http://localhost:$KC_PORT$KC_PATH/realms/chu/protocol/openid-connect/certs" PORT="$API_PORT" \
    KEYCLOAK_ADMIN_URL="http://localhost:$KC_PORT$KC_PATH" KEYCLOAK_ADMIN_CLIENT_SECRET="$kcadmin" \
    PORTAL_JWT_SECRET="${PORTAL_JWT_SECRET:-$(rand)$(rand)}" \
    detach node src/server.ts > "$STACK_DIR/api.log" 2>&1 < /dev/null ) &
  echo $! > "$STACK_DIR/api.pid"
  ( cd "$ROOT/apps/portal" && API_URL="http://localhost:$API_PORT" KC_URL="http://localhost:$KC_PORT" VITE_OIDC_AUTHORITY="$PORTAL_AUTH" detach pnpm exec vite --port "$WEB_PORT" --strictPort > "$STACK_DIR/portal.log" 2>&1 < /dev/null ) &
  echo $! > "$STACK_DIR/portal.pid"
  wait_for api "http://localhost:$API_PORT/health" 60
  wait_for portal "http://localhost:$WEB_PORT/" 60
  echo "Pile prête. Mot de passe des comptes dev-* : $STACK_DIR/dev_password"
}

# Relance la seule API sur la base Supabase décrite dans `.env` ; Keycloak, le portail et la base Docker ne bougent pas.
use_supabase() {
  [ -f "$ROOT/.env" ] || { echo "Fichier .env absent : voir docs/runbooks/supabase.md" >&2; exit 1; }
  local base="http://localhost:$KC_PORT" issuer
  if curl -fs "$base/auth/realms/chu" >/dev/null 2>&1; then base="$base/auth"; fi
  issuer="$(curl -fs "$base/realms/chu/.well-known/openid-configuration" | python3 -c 'import sys,json;print(json.load(sys.stdin)["issuer"])')" \
    || { echo "Keycloak ne répond pas : lancez d'abord « stack.sh start »." >&2; exit 1; }
  stop_service api
  # Sans DATABASE_URL dans l'environnement, `pnpm start` prend celle de `.env`.
  ( cd "$ROOT" && unset DATABASE_URL && CHU_ALLOW_REMOTE_DB=oui AUTH_ISSUER="$issuer" AUTH_AUDIENCE=chu-api \
    AUTH_JWKS_URL="$base/realms/chu/protocol/openid-connect/certs" PORT="$API_PORT" \
    KEYCLOAK_ADMIN_URL="$base" KEYCLOAK_ADMIN_CLIENT_SECRET="$(cat "$STACK_DIR/admin_client_secret")" \
    PORTAL_JWT_SECRET="${PORTAL_JWT_SECRET:-$(rand)$(rand)}" \
    detach pnpm --filter @chu/api start > "$STACK_DIR/api.log" 2>&1 < /dev/null ) &
  echo $! > "$STACK_DIR/api.pid"
  for _ in $(seq 1 30); do
    if curl -fs "http://localhost:$API_PORT/health" >/dev/null 2>&1; then echo "API reliée à Supabase."; return 0; fi
    sleep 1
  done
  echo "L'API ne répond pas : voir $STACK_DIR/api.log" >&2; exit 1
}

stop() {
  stop_service portal; stop_service api; stop_service keycloak
  docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  supabase) use_supabase ;;
  env) echo "export CHU_DEV_USER_PASSWORD=\$(cat $STACK_DIR/dev_password)" ;;
  *) echo "Usage : stack.sh start|stop|supabase|env" >&2; exit 1 ;;
esac
