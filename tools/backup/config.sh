#!/usr/bin/env bash
# Sauvegarde chiffrée des fichiers de configuration du serveur (mots de passe, clés des cartes et du portail, certificats, Nginx…).
# Sans eux, une base restaurée ne suffit pas : les cartes déjà imprimées seraient refusées et rien ne se connecterait.
#   Variables : BACKUP_CONFIG_PATHS (chemins absolus séparés par « : »), BACKUP_DIR, BACKUP_AGE_RECIPIENT, BACKUP_KEEP_DAYS.
set -euo pipefail
source "$(cd "$(dirname "$0")" && pwd)/lib.sh"
: "${BACKUP_CONFIG_PATHS:?BACKUP_CONFIG_PATHS est obligatoire}"
: "${BACKUP_DIR:?BACKUP_DIR est obligatoire}"
: "${BACKUP_AGE_RECIPIENT:?BACKUP_AGE_RECIPIENT (clé publique age) est obligatoire}"
umask 077
mkdir -p "$BACKUP_DIR"
IFS=: read -r -a paths <<< "$BACKUP_CONFIG_PATHS"
relative=()
for p in "${paths[@]}"; do
  case "$p" in /?*) ;; *) echo "Chemin absolu attendu : $p" >&2; exit 1 ;; esac
  [ -e "$p" ] || { echo "Introuvable : $p" >&2; exit 1; }
  relative+=("${p#/}")
done
# La clé privée des sauvegardes ne doit pas être sur ce serveur : elle ouvrirait toutes les anciennes sauvegardes à qui le compromet.
if grep -rqs "AGE-SECRET-KEY-" "${paths[@]}"; then
  echo "Clé privée age trouvée dans la configuration : retirez-la de ce serveur (voir infra/backup/README.md)." >&2; exit 1
fi
out="$BACKUP_DIR/config-$(stamp).tar.gz.age"
tmp="$out.partial"
trap 'rm -f "${tmp:?}"' EXIT
tar -C / -czf - "${relative[@]}" | age -r "$BACKUP_AGE_RECIPIENT" -o "$tmp"
seal "$tmp" "$out"
rotate "$BACKUP_DIR" config tar.gz.age "${BACKUP_KEEP_DAYS:-30}"
report config "$(size_of "$out")"
echo "$out"
