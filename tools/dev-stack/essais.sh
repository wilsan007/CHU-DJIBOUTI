#!/usr/bin/env bash
# Essais navigateur d'un bout à l'autre, comme sur GitHub : pile neuve (données fictives), scénarios, arrêt.
#   KEYCLOAK_HOME=/chemin/keycloak-26.8.1 tools/dev-stack/essais.sh soins
# La pile a son conteneur, ses ports et son dossier : elle ne touche ni à une démonstration ouverte sur le poste, ni à ses données.
# GARDER=1 laisse la pile ouverte à la fin (« essais.sh --arreter » pour la fermer).
set -euo pipefail
cd "$(dirname "$0")/../.."
export STACK_DIR="${STACK_DIR:-${TMPDIR:-/tmp}/chu-essais}"
STACK_DIR="${STACK_DIR%/}"
export PG_CONTAINER="${PG_CONTAINER:-chu-essais-pg}" PG_PORT="${PG_PORT:-55460}" API_PORT="${API_PORT:-3160}" KC_PORT="${KC_PORT:-8160}" WEB_PORT="${WEB_PORT:-8170}"
export KC_HTTP_MANAGEMENT_PORT="${KC_HTTP_MANAGEMENT_PORT:-9160}"
export PORTAL_URL="http://localhost:$WEB_PORT" KEYCLOAK_URL="http://localhost:$KC_PORT" CHU_STACK_DIR="$STACK_DIR" CHU_PG_CONTAINER="$PG_CONTAINER"
# Passerelle SMS d'essai tenue par les scénarios ; résultats visibles tout de suite dans l'espace patient.
export SMS_GATEWAY_URL="http://127.0.0.1:4599/sms" SMS_GATEWAY_AUTHORIZATION="Bearer passerelle-essai" PORTAL_RESULT_DELAY_HOURS=0
# La surveillance des lectures passe toutes les 2 secondes au lieu de 5 minutes.
export SECURITY_SCAN_INTERVAL_MS=2000
# Jamais une autre base que celle de la pile, même si le poste en a une dans son environnement.
unset DATABASE_URL DATABASE_ADMIN_URL DATABASE_MIGRATOR_URL PUBLIC_URL
# COVERAGE_DIR=dossier : relève le code exécuté par le portail, l'API et le pont du laboratoire (docs/tests/couverture.md).
if [ -n "${COVERAGE_DIR:-}" ]; then
  mkdir -p "$COVERAGE_DIR"; COVERAGE_DIR="$(cd "$COVERAGE_DIR" && pwd)"
  export COVERAGE_DIR NODE_V8_COVERAGE="$COVERAGE_DIR"
fi
if [ "${1:-}" = --arreter ]; then tools/dev-stack/stack.sh stop; exit 0; fi

apps/portal/e2e/run-all.sh --verifier
: "${KEYCLOAK_HOME:?KEYCLOAK_HOME doit pointer vers keycloak-26.x : voir tools/dev-stack/keycloak.sh}"
mkdir -p "$STACK_DIR"
fin() {
  local code=$?
  [ -n "${GARDER:-}" ] || { tools/dev-stack/stack.sh stop || true; rm -rf "$STACK_DIR/keycloak"; }
  exit "$code"
}
tools/dev-stack/stack.sh stop
trap fin EXIT
# Copie de travail : Keycloak écrit dans son dossier, et celui du poste peut servir ailleurs en ce moment.
rm -rf "$STACK_DIR/keycloak"
mkdir -p "$STACK_DIR/keycloak"
tar -C "$KEYCLOAK_HOME" --exclude ./data -cf - . | tar -C "$STACK_DIR/keycloak" -xf -
KEYCLOAK_HOME="$STACK_DIR/keycloak" tools/dev-stack/stack.sh start
CHU_DEV_USER_PASSWORD="$(cat "$STACK_DIR/dev_password")" API_URL="http://localhost:$API_PORT" node tools/dev-stack/demo-data.mjs | tail -n 1
apps/portal/e2e/run-all.sh "$@"
