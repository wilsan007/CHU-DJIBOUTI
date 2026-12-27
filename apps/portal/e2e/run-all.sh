#!/usr/bin/env bash
# Rejoue tous les scénarios navigateur contre la pile de test lancée par tools/dev-stack/stack.sh.
set -euo pipefail
cd "$(dirname "$0")/../../.."
STATE="${CHU_STACK_DIR:-/tmp/chu-dev-stack}"
export CHU_DEV_USER_PASSWORD="$(cat "$STATE/dev_password")"
export CHU_ADMIN_CLIENT_SECRET="$(cat "$STATE/admin_client_secret")"
export CHU_LAB_BRIDGE_SECRET="$(cat "$STATE/lab_bridge_secret")"
export SHOTS_DIR="${SHOTS_DIR:-}"
for f in smoke lab-pharmacy consultation stock staff hosp-imaging lits direction-admin lab-bridge interface responsive audit-ui click-all specialites maternite-enfant urgences-rendez-vous acces-analyses caisse laboratoire stock-commandes patients-doublons catalogues creances dettes biomedical biens; do
  echo "== $f"
  node "apps/portal/e2e/$f.mjs"
done
echo "== patient-a-revoir"
node apps/portal/e2e/patient-a-revoir.mjs
echo "Tous les scénarios sont passés."
