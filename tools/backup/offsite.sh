#!/usr/bin/env bash
# Copie hors site des sauvegardes déjà chiffrées, vers un disque monté ou une autre machine (SSH).
#   Variables : BACKUP_DIR, BACKUP_OFFSITE (« /mnt/disque/chu » ou « compte@machine:/chemin »), BACKUP_OFFSITE_SSH_KEY (facultatif).
# La destination doit contenir un fichier `.chu-hors-site`, créé à la main une fois : un disque débranché laisse un dossier vide sur le
# serveur, et la copie « réussirait » sur le même disque. Rien n'est jamais effacé à destination.
set -euo pipefail
source "$(cd "$(dirname "$0")" && pwd)/lib.sh"
: "${BACKUP_DIR:?BACKUP_DIR est obligatoire}"
: "${BACKUP_OFFSITE:?BACKUP_OFFSITE est obligatoire}"
dest="${BACKUP_OFFSITE%/}"
ssh="ssh -o BatchMode=yes -o ConnectTimeout=20"
[ -z "${BACKUP_OFFSITE_SSH_KEY:-}" ] || ssh="$ssh -o IdentitiesOnly=yes -i $BACKUP_OFFSITE_SSH_KEY"
case "$dest" in
  /?*) host=""; path="$dest" ;;
  ?*:/?*) host="${dest%%:*}"; path="${dest#*:}" ;;
  *) echo "BACKUP_OFFSITE : chemin absolu ou « compte@machine:/chemin » attendu." >&2; exit 1 ;;
esac
# Le chemin est écrit dans une commande envoyée à l'autre machine : seulement des caractères sans effet.
case "$path" in *[!A-Za-z0-9._/-]*) echo "BACKUP_OFFSITE : lettres, chiffres, « . », « _ » et « - » seulement." >&2; exit 1 ;; esac
# shellcheck disable=SC2086 # $ssh contient volontairement plusieurs mots
there() { if [ -n "$host" ]; then $ssh "$host" "cd '$path' && $1"; else (cd "$path" && sh -c "$1"); fi; }

there "test -f .chu-hors-site" 2>/dev/null || {
  echo "Destination hors site absente ou non préparée : $dest (fichier .chu-hors-site introuvable). Rien n'est copié." >&2; exit 1; }

work="$(mktemp -d)"; trap 'rm -rf "${work:?}"' EXIT
cd "$BACKUP_DIR"
# Seulement les sauvegardes terminées (elles ont leur somme) et qui ne le sont pas encore à destination.
find . -maxdepth 1 -name '*.sha256' | sed 's#^\./##' | sort > "$work/ici"
there "find . -maxdepth 1 -name '*.sha256'" | sed 's#^\./##' | sort > "$work/la"
comm -23 "$work/ici" "$work/la" > "$work/sommes"
if [ -s "$work/sommes" ]; then
  while IFS= read -r s; do cat "$s"; done < "$work/sommes" > "$work/controle"
  sed 's/^[0-9a-f]*  *\**//' "$work/controle" > "$work/fichiers"
  # -c : un fichier laissé abîmé par un essai précédent a la même taille et la même date, mais doit être recopié.
  rsync -tc --files-from="$work/fichiers" -e "$ssh" ./ "$dest/"
  # Relus À DESTINATION avant d'y déposer leur somme : une copie abîmée n'est jamais marquée terminée.
  there "sha256sum --check --quiet -" < "$work/controle" >&2 || {
    echo "Copie hors site abîmée (fichiers ci-dessus) : ils seront recopiés à la prochaine exécution. Contrôlez le disque de destination." >&2; exit 1; }
  rsync -t --files-from="$work/sommes" -e "$ssh" ./ "$dest/"
fi
total=0; for f in *.age; do total=$((total + $(size_of "$f"))); done
report hors-site "$total"
echo "Copie hors site : $(wc -l < "$work/sommes" | tr -d ' ') sauvegardes ajoutées et relues à destination."
