#!/usr/bin/env bash
# Sauvegarde chiffrée de la base PostgreSQL du CHU.
#   Variables : BACKUP_DB_URL (compte propriétaire ou superutilisateur), BACKUP_DIR, BACKUP_AGE_RECIPIENT (clé PUBLIQUE age),
#               BACKUP_NAME (défaut chu), BACKUP_KEEP_DAYS (défaut 30 ; les 7 plus récentes sont toujours gardées),
#               BACKUP_REPORT_URL (base où noter la réussite pour la supervision ; défaut : BACKUP_DB_URL pour « chu »).
# La clé privée n'est JAMAIS sur le serveur : un serveur compromis ne peut pas lire les anciennes sauvegardes.
set -euo pipefail
source "$(cd "$(dirname "$0")" && pwd)/lib.sh"
: "${BACKUP_DB_URL:?BACKUP_DB_URL est obligatoire}"
: "${BACKUP_DIR:?BACKUP_DIR est obligatoire}"
: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT (clé publique age) est obligatoire}"
NAME="${BACKUP_NAME:-chu}" # « chu » pour la base de l'application, « keycloak » pour celle des comptes de connexion
[ "$NAME" = chu ] && BACKUP_REPORT_URL="${BACKUP_REPORT_URL:-$BACKUP_DB_URL}"
umask 077
mkdir -p "$BACKUP_DIR"
out="$BACKUP_DIR/$NAME-$(stamp).dump.age"
tmp="$out.partial"
trap 'rm -f "${tmp:?}"' EXIT

# Format « custom » (compressé, restauration sélective possible), propriétaires et droits conservés.
pg_dump --format=custom --compress=6 --dbname="$BACKUP_DB_URL" | age -r "$BACKUP_AGE_RECIPIENT" -o "$tmp"
seal "$tmp" "$out"
rotate "$BACKUP_DIR" "$NAME" dump.age "${BACKUP_KEEP_DAYS:-30}"
report "$NAME" "$(size_of "$out")"
echo "$out"
