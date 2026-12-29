#!/usr/bin/env bash
# Sauvegarde complète de la nuit : base du CHU, comptes (Keycloak), images (Orthanc), configuration, copie hors site.
# Une étape en échec n'arrête pas les suivantes, mais le script finit en erreur : systemd et la supervision le voient.
#   Variables : voir infra/onprem/sauvegarde.env.example. Une partie non réglée est une ERREUR, sauf si elle est nommée dans
#   BACKUP_SKIP (« keycloak images config hors-site ») : une sauvegarde incomplète ne doit jamais passer pour complète.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/lib.sh"
: "${BACKUP_DIR:?BACKUP_DIR est obligatoire}"
: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT (clé publique age) est obligatoire}"
umask 077
mkdir -p "$BACKUP_DIR" || exit 1

# Une seule exécution à la fois : la première nuit d'images peut durer plus de 24 heures.
lock="$BACKUP_DIR/.en-cours"
if ! (set -C; echo $$ > "$lock") 2>/dev/null; then
  other="$(cat "$lock" 2>/dev/null)"
  if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then echo "Une sauvegarde est déjà en cours (processus $other)." >&2; exit 1; fi
  echo $$ > "$lock" # laissé par une coupure de courant
fi
trap 'rm -f "${lock:?}"' EXIT
# Restes d'une coupure de courant : jamais comptés comme des sauvegardes, ils prennent seulement de la place.
rm -f "${BACKUP_DIR:?}"/*.partial

failed=0; summary=""
line() { summary="$summary$(printf '%-10s %s' "$1" "$2")"$'\n'; }
step() {
  local name="$1" setting="$2" t; shift 2
  case " ${BACKUP_SKIP:-} " in *" $name "*) line "$name" "NON SAUVEGARDÉ (choix écrit dans BACKUP_SKIP)"; return ;; esac
  if [ -z "$setting" ]; then line "$name" "ÉCHEC : pas réglé"; failed=1; return; fi
  t=$SECONDS
  if "$@"; then line "$name" "réussi en $((SECONDS - t)) s"; else line "$name" "ÉCHEC"; failed=1; fi
}
export BACKUP_REPORT_URL="${BACKUP_REPORT_URL:-${BACKUP_DB_URL:-}}"

# La base d'abord : toute image citée par un dossier sauvegardé est alors dans les paquets de la même nuit.
step chu "${BACKUP_DB_URL:-}" "$here/backup.sh"
step keycloak "${BACKUP_KEYCLOAK_DB_URL:-}" env BACKUP_NAME=keycloak BACKUP_DB_URL="${BACKUP_KEYCLOAK_DB_URL:-}" "$here/backup.sh"
step images "${ORTHANC_URL:-}" "$here/images.sh" sauver
step config "${BACKUP_CONFIG_PATHS:-}" "$here/config.sh"
step hors-site "${BACKUP_OFFSITE:-}" "$here/offsite.sh"

{ echo "Sauvegarde du $(date '+%Y-%m-%d %H:%M')"; printf '%s' "$summary"; } | tee "$BACKUP_DIR/dernier-bilan.txt"
[ "$failed" = 0 ] || { echo "Sauvegarde INCOMPLÈTE." >&2; exit 1; }
echo "Sauvegarde complète."
