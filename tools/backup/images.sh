#!/usr/bin/env bash
# Images d'Orthanc : sauvegarde des seules nouvelles images, et restauration.
#   images.sh sauver                                    variables BACKUP_DIR, BACKUP_AGE_RECIPIENT, ORTHANC_URL, ORTHANC_USER, ORTHANC_PASSWORD
#   images.sh restaurer <dossier> <clé> [--etude <id>]  renvoie les images à Orthanc (ORTHANC_*) ; celles déjà présentes ne changent pas
#   images.sh lister <dossier>                          une ligne par image : image, étude, octets, somme
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/lib.sh"
umask 077
node "$here/src/images-cli.ts" "$@"
if [ "${1:-}" = sauver ]; then
  total=0
  for f in "$BACKUP_DIR"/images-*.tar.age; do if [ -f "$f" ]; then total=$((total + $(size_of "$f"))); fi; done
  if [ "$total" -gt 0 ]; then report images "$total"; fi
fi
