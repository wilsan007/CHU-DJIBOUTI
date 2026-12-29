#!/usr/bin/env bash
# Fonctions communes aux scripts de sauvegarde (à charger avec `source`).
# Un fichier n'est « terminé » que lorsque sa somme `.sha256` existe : elle est toujours écrite en dernier.

stamp() { date -u +%Y%m%dT%H%M%SZ; }

# seal <partiel> <définitif> : refuse un fichier vide, lui donne son nom, puis écrit sa somme.
seal() {
  [ -s "$1" ] || { echo "Sauvegarde vide : abandon." >&2; return 1; }
  mv "$1" "$2"
  (cd "$(dirname "$2")" && sha256sum "$(basename "$2")" > "$(basename "$2").sha256")
}

# rotate <dossier> <nom> <extension> <jours> : garde toujours les 7 plus récentes, d'après la date écrite dans leur nom.
# Les images ne passent jamais ici : chaque paquet contient des images qu'aucun autre ne contient.
rotate() {
  local f
  find "$1" -maxdepth 1 -name "$2-[0-9]*.$3" -print | sort -r | tail -n +8 | while IFS= read -r f; do
    if [ -n "$(find "$f" -mtime +"$4" -print)" ]; then rm -f "${f:?}" "${f:?}.sha256"; fi
  done
}

# report <nom> <octets> : note une réussite pour la supervision (P8-01, table ops.backups). Une note impossible n'annule pas
# la sauvegarde, déjà complète ; l'alerte « aucune sauvegarde depuis 26 heures » se déclenche alors, ce qui est voulu.
report() {
  local url="${BACKUP_REPORT_URL:-}"
  if [ -z "$url" ]; then
    echo "Attention : BACKUP_REPORT_URL absent, la supervision ne verra pas « $1 »." >&2; return 0
  fi
  if [ "$(psql "$url" -qXAtc "select to_regclass('ops.backups') is not null" 2>/dev/null)" != "t" ]; then
    echo "Attention : table ops.backups absente ou base injoignable, « $1 » n'est pas noté pour la supervision." >&2; return 0
  fi
  psql "$url" -qX -v ON_ERROR_STOP=1 -v name="$1" -v size="$2" >&2 <<'SQL' || echo "Attention : « $1 » n'est pas noté pour la supervision." >&2
insert into ops.backups (name, size_bytes) values (:'name', :'size');
SQL
}

size_of() { wc -c < "$1" | tr -d ' '; }
