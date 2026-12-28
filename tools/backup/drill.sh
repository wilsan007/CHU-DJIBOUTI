#!/usr/bin/env bash
# Exercice de restauration sur des serveurs NEUFS (conteneurs vierges, comme une autre machine), à partir des seules sauvegardes et de la
# clé privée : base du CHU, comptes, images. Compare le contenu, démarre les services dessus, mesure la durée et écrit le procès-verbal.
#   Usage : drill.sh <dossier de sauvegardes | chu-….dump.age> <clé-privée-age>
# Variables : DRILL_REPORT (procès-verbal ; défaut exercice-<date>.md dans le dossier courant), KEYCLOAK_HOME (démarre Keycloak sur les
#   comptes restaurés ; sans lui, seul leur contenu est comparé), DRILL_CHECK (commande lancée avant l'arrêt, avec KC_URL et ORTHANC_*).
# Rien n'est écrit dans les vraies bases : l'exercice peut se faire pendant le service, sur une autre machine que le serveur.
set -euo pipefail
source_path="${1:?dossier de sauvegardes ou fichier chu-….dump.age}"; key="$(cd "$(dirname "${2:?clé privée}")" && pwd)/$(basename "$2")"
report="${DRILL_REPORT:-exercice-$(date +%Y%m%d-%H%M).md}"
case "$report" in /*) ;; *) report="$PWD/$report" ;; esac
if [ -d "$source_path" ]; then dir="$(cd "$source_path" && pwd)"; else dir="$(cd "$(dirname "$source_path")" && pwd)"; fi
cd "$(dirname "$0")/../.."
source tools/backup/bench.sh
W="$(mktemp -d)"; trap 'bench_stop; rm -rf "${W:?}"' EXIT
latest() { find "$dir" -maxdepth 1 -name "$1-[0-9]*.dump.age" | sort | tail -1; }
if [ -d "$source_path" ]; then db="$(latest chu)"; kc="$(latest keycloak)"; packs="$(find "$dir" -maxdepth 1 -name 'images-*.tar.age' | wc -l | tr -d ' ')"
else db="$dir/$(basename "$source_path")"; kc=""; packs=0; fi
[ -f "$db" ] || fail "aucune sauvegarde « chu » dans $dir"
start=$SECONDS; rows=""
row() { rows="$rows| $1 | $2 | $3 | $4 |"$'\n'; }

bench_pg "chu-exercice-pg-$$" "$(rand)"
pg_from_container "chu-exercice-pg-$$" "$W/bin"
export CHU_MIGRATOR_PASSWORD="${CHU_MIGRATOR_PASSWORD:-$(rand)}" CHU_APP_PASSWORD="${CHU_APP_PASSWORD:-$(rand)}"
DATABASE_ADMIN_URL="$PG_URL/postgres" pnpm --filter @chu/api bootstrap >/dev/null
ok "serveur PostgreSQL neuf : rôles et base vide créés"

# restore <nom> <fichier> : restaure, puis compare table par table avec le contenu du fichier. Écrit LINES et une ligne du procès-verbal.
restore() {
  local t=$SECONDS tables
  RESTORE_DB_URL="$PG_URL/$1" tools/backup/restore.sh "$2" "$key" >/dev/null
  tools/backup/counts.sh dump "$2" "$key" > "$W/$1.fichier"
  tools/backup/counts.sh db "$PG_URL/$1" > "$W/$1.base"
  [ -s "$W/$1.base" ] || fail "$1 : base restaurée vide"
  diff "$W/$1.fichier" "$W/$1.base" >&2 || fail "$1 : contenu différent de la sauvegarde"
  LINES="$(awk '{s+=$2} END {print s}' "$W/$1.base")"; tables="$(wc -l < "$W/$1.base" | tr -d ' ')"
  row "$3" "$(basename "$2")" "$LINES lignes, $tables tables, identiques à la sauvegarde" "$((SECONDS - t)) s"
  ok "$3 : $LINES lignes dans $tables tables, identiques à la sauvegarde"
}
restore chu "$db" "Base du CHU"
out="$(DATABASE_MIGRATOR_URL="$(pg_as chu_migrator "$CHU_MIGRATOR_PASSWORD")/chu" pnpm --filter @chu/api migrate 2>&1)" || fail "migrations : $out"
ok "migrations : $(tail -1 <<<"$out")"
api_port="$(free_port)"
(cd services/api && DATABASE_URL="$(pg_as chu_app "$CHU_APP_PASSWORD")/chu" AUTH_ISSUER=http://localhost:1/realms/x AUTH_AUDIENCE=chu-api \
  AUTH_JWKS_URL=http://localhost:1/jwks PORTAL_JWT_SECRET="$(rand)$(rand)" PORT="$api_port" exec env -u ORTHANC_URL node src/server.ts > "$W/api.log" 2>&1) &
BENCH_PIDS+=("$!")
wait_url 40 "http://127.0.0.1:$api_port/health" && curl -fs "http://127.0.0.1:$api_port/health" | grep -q '"db":"ok"' \
  || fail "l'API ne démarre pas sur la base restaurée : $(grep -m1 -iE "error|obligatoire" "$W/api.log" || tail -5 "$W/api.log")"
ok "API démarrée sur la base restaurée"

if [ -n "$kc" ]; then
  psql "$PG_URL/postgres" -qc "create database keycloak" >/dev/null
  restore keycloak "$kc" "Comptes (Keycloak)"
  if [ -n "${KEYCLOAK_HOME:-}" ]; then
    t=$SECONDS
    bench_keycloak "$W/keycloak" "$PG_URL/keycloak"
    ok "Keycloak démarré sur les comptes restaurés"
    row "Keycloak démarré" "—" "domaine « chu » ouvert" "$((SECONDS - t)) s"
  fi
else row "Comptes (Keycloak)" "—" "**aucune sauvegarde dans ce dossier**" "—"; fi

if [ "$packs" -gt 0 ]; then
  t=$SECONDS
  bench_orthanc "chu-exercice-orthanc-$$" "$(rand)"
  tools/backup/images.sh restaurer "$dir" "$key" >/dev/null
  tools/backup/images.sh lister "$dir" | cut -d' ' -f1 | sort -u > "$W/liste"
  curl -fsu "chu:$ORTHANC_PASSWORD" "$ORTHANC_URL/instances" | tr -d '[]" ,' | grep . | sort > "$W/orthanc"
  diff "$W/liste" "$W/orthanc" >&2 || fail "les images restaurées ne sont pas celles des sauvegardes"
  # Aucun dossier restauré ne doit citer une étude absente du serveur d'images restauré.
  psql "$PG_URL/chu" -Atc "select orthanc_id from imaging.studies" | sort -u > "$W/citees"
  curl -fsu "chu:$ORTHANC_PASSWORD" "$ORTHANC_URL/studies" | tr -d '[]" ,' | grep . | sort > "$W/etudes"
  [ -z "$(comm -23 "$W/citees" "$W/etudes")" ] || fail "études citées par des dossiers mais absentes des sauvegardes : $(comm -23 "$W/citees" "$W/etudes" | wc -l)"
  n="$(wc -l < "$W/liste" | tr -d ' ')"; cited="$(wc -l < "$W/citees" | tr -d ' ')"
  row "Images (Orthanc)" "$packs paquets" "$n images identiques ; $cited études citées par les dossiers, toutes présentes" "$((SECONDS - t)) s"
  ok "images : $n restaurées à l'identique, $cited études citées par les dossiers, toutes présentes"
else row "Images (Orthanc)" "—" "**aucune sauvegarde dans ce dossier**" "—"; fi

if [ -n "${DRILL_CHECK:-}" ]; then export KC_URL PG_URL; $DRILL_CHECK || fail "contrôle DRILL_CHECK en échec"; fi
took=$((SECONDS - start))
cat > "$report" <<MD
# Procès-verbal d'exercice de restauration

- **Date** : $(date '+%Y-%m-%d %H:%M')
- **Machine** : $(uname -sm), serveurs vierges
- **Sauvegardes** : $dir
- **Version du logiciel** : $(git rev-parse --short HEAD 2>/dev/null || echo inconnue)
- **Résultat** : réussi en $took secondes

| Élément | Fichier | Contenu retrouvé | Durée |
| ------- | ------- | ---------------- | ----- |
$rows
Exercice fait par : ______________________ Relu par : ______________________

À recopier dans le registre d'exploitation.
MD
echo "Exercice réussi en $took s. Procès-verbal : $report"
