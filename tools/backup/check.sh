#!/usr/bin/env bash
# Relit toutes les sauvegardes et compare leurs sommes : un disque s'use en silence. À lancer chaque semaine.
#   Usage : check.sh [dossier]
# Sans dossier : BACKUP_DIR, puis BACKUP_OFFSITE si c'est un disque monté. Sur une autre machine, lancez ce script là-bas.
set -euo pipefail
check() (
  cd "$1"
  bad=0; n=0
  for s in *.sha256; do
    [ -f "$s" ] || break
    n=$((n + 1))
    sha256sum --check --quiet "$s" >&2 || { echo "✘ abîmé ou absent : ${s%.sha256}" >&2; bad=$((bad + 1)); }
  done
  for f in *.age; do
    if [ -f "$f" ] && [ ! -f "$f.sha256" ]; then echo "✘ sans somme de contrôle : $f" >&2; bad=$((bad + 1)); fi
  done
  [ "$n" -gt 0 ] || { echo "Aucune sauvegarde dans $PWD." >&2; exit 1; }
  [ "$bad" = 0 ] || { echo "$bad problème(s) sur $n sauvegardes dans $PWD." >&2; exit 1; }
  echo "$PWD : $n sauvegardes relues, toutes intactes."
)
if [ $# -gt 0 ]; then check "$1"; exit; fi
failed=0
check "${BACKUP_DIR:?dossier ou BACKUP_DIR obligatoire}" || failed=1
case "${BACKUP_OFFSITE:-}" in /*) check "$BACKUP_OFFSITE" || failed=1 ;; esac
exit "$failed"
