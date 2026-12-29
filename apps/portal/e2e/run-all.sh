#!/usr/bin/env bash
# Rejoue les scénarios navigateur contre une pile de test déjà lancée (tools/dev-stack/stack.sh), tous ou par groupe.
#   run-all.sh                  tous les groupes, l'un après l'autre
#   run-all.sh soins gestion    ces groupes seulement
#   run-all.sh --groupes        la liste des groupes
#   run-all.sh --verifier       contrôle que chaque scénario et chaque rôle est bien dans un groupe
# Un échec n'arrête pas le groupe : le tableau final dit tout ce qui ne va pas en une seule fois.
# Pour lancer aussi la pile, avec ses propres ports : tools/dev-stack/essais.sh.
set -euo pipefail
cd "$(dirname "$0")/../../.."
E2E=apps/portal/e2e

GROUPES="soins gestion complements pannes ecrans-1 ecrans-2 ecrans-3 ecrans-4"
soins="smoke lab-pharmacy consultation seuils-age hosp-imaging suivi-hospitalisation onglets-sejour fiches-secours repas reanimation lits specialites maternite-enfant urgences-rendez-vous acces-analyses laboratoire ambulances qualite seances sang deces lab-bridge"
gestion="parcours-complet patient-portal caisse caisse-qr stock staff stock-commandes patients-doublons import-patients catalogues creances dettes biomedical biens direction-admin securite audit-journal double-authentification interface coupure"
# Écrans et cas que les parcours ci-dessus ne touchent pas (docs/tests/couverture.md).
complements="catalogues-fiches cas-gestion cas-soins"
pannes="pannes"
# Ces trois-là parcourent tous les écrans d'un rôle : ils se partagent les rôles, après quelques scénarios qui remplissent les écrans.
REMPLIR="smoke lab-pharmacy hosp-imaging"
ECRANS="audit-ui responsive click-all"
roles_1="dev-doctor dev-cashier dev-hr"
roles_2="dev-nurse dev-direction dev-quality dev-kitchen dev-mortuary"
roles_3="dev-reception dev-lab dev-biologist dev-imaging"
roles_4="dev-pharmacy dev-storekeeper dev-biomedical dev-admin patient"
# Hors des groupes : outils communs, captures, et scénarios qui demandent un autre serveur (Orthanc, Nginx en HTTPS).
HORS="lib screens-shots pacs https-auth"

verifier() {
  local bon=0 f nom r tous
  tous=" $soins $gestion $complements $pannes $REMPLIR $ECRANS $HORS "
  for f in "$E2E"/*.mjs; do
    nom="$(basename "$f" .mjs)"
    case "$tous" in *" $nom "*) ;; *) echo "Scénario absent des groupes de run-all.sh : $nom" >&2; bon=1 ;; esac
  done
  for nom in $tous; do [ -f "$E2E/$nom.mjs" ] || { echo "Scénario introuvable : $nom" >&2; bon=1; }; done
  tous=" $roles_1 $roles_2 $roles_3 $roles_4 "
  # dev-doctor2 et dev-hr2 ont les mêmes écrans que dev-doctor et dev-hr.
  for r in $(grep -o '"username": "dev-[a-z]*"' infra/keycloak/realm-chu.json | cut -d'"' -f4); do
    case "$tous" in *" $r "*) ;; *) echo "Rôle dont personne ne parcourt les écrans : $r" >&2; bon=1 ;; esac
    for f in $ECRANS; do grep -q "\"$r\"" "$E2E/$f.mjs" || { echo "$f.mjs ne connaît pas $r" >&2; bon=1; }; done
  done
  return "$bon"
}

case "${1:-}" in
  --groupes) echo "$GROUPES" | tr ' ' '\n'; exit 0 ;;
  --verifier) verifier; echo "Chaque scénario et chaque rôle est dans un groupe."; exit 0 ;;
esac
verifier

STATE="${CHU_STACK_DIR:-/tmp/chu-dev-stack}"
LOGS="${LOGS_DIR:-$STATE/essais}"
mkdir -p "$LOGS"
export CHU_DEV_USER_PASSWORD="$(cat "$STATE/dev_password")"
export CHU_ADMIN_CLIENT_SECRET="$(cat "$STATE/admin_client_secret")"
export CHU_LAB_BRIDGE_SECRET="$(cat "$STATE/lab_bridge_secret")"
export SHOTS_DIR="${SHOTS_DIR:-}"
RESUME="| Scénario | Résultat | Durée |
| --- | --- | --- |"
RATES=""

jouer() { # nom du scénario, puis rôles éventuels séparés par des virgules
  local nom="$1" roles="${2:-}" debut code=0 journal duree
  journal="$LOGS/$nom.log"; debut="$(date +%s)"
  if [ -n "$roles" ]; then ONLY="$roles" AUDIT_OUT="$LOGS/$nom.json" node "$E2E/$nom.mjs" >"$journal" 2>&1 || code=$?
  else node "$E2E/$nom.mjs" >"$journal" 2>&1 || code=$?; fi
  duree="$(( $(date +%s) - debut )) s"
  if [ "$code" = 0 ]; then
    echo "ok     $nom ($duree)"; RESUME="$RESUME
| $nom | réussi | $duree |"
  else
    echo "ÉCHEC  $nom ($duree)"; tail -n 60 "$journal" | sed 's/^/       /'
    RATES="$RATES $nom"; RESUME="$RESUME
| $nom | **échec** | $duree |"
  fi
}

for groupe in ${*:-$GROUPES}; do
  echo "== Groupe $groupe"
  case "$groupe" in
    soins) for f in $soins; do jouer "$f"; done ;;
    gestion) for f in $gestion; do jouer "$f"; done ;;
    complements) for f in $complements; do jouer "$f"; done ;;
    pannes) for f in $pannes; do jouer "$f"; done ;;
    ecrans-[1-4])
      eval "roles=\$roles_${groupe#ecrans-}"
      for f in $REMPLIR; do jouer "$f"; done
      for f in $ECRANS; do
        # L'espace patient (API simulée) n'a de passe que dans responsive.mjs.
        liste="$roles"; [ "$f" = responsive ] || liste="${roles% patient}"
        jouer "$f" "$(echo "$liste" | tr ' ' ',')"
      done ;;
    *) echo "Groupe inconnu : $groupe (voir run-all.sh --groupes)" >&2; exit 2 ;;
  esac
done
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || printf '%s\n' "$RESUME" >>"$GITHUB_STEP_SUMMARY"
if [ -n "$RATES" ]; then echo "Scénarios en échec :$RATES. Journaux : $LOGS" >&2; exit 1; fi
echo "Tous les scénarios sont passés."
