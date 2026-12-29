#!/usr/bin/env bash
# Test de bout en bout de la sauvegarde / restauration contre la pile de test (PostgreSQL de tools/dev-stack).
# Prouve : sauvegarde chiffrée, restauration complète (mêmes nombres de lignes), droits et journal d'audit en
# lecture seule conservés, altération détectée, mauvaise clé refusée, écrasement d'une base non vide refusé.
set -euo pipefail
cd "$(dirname "$0")/../.."
STATE="${CHU_STACK_DIR:-/tmp/chu-dev-stack}"; PORT="${PG_PORT:-55432}"
ADMIN="postgres://postgres:$(cat "$STATE/pg_admin")@127.0.0.1:$PORT"
source tools/backup/bench.sh
W="$(mktemp -d)"; trap 'rm -rf "$W"; psql "$ADMIN/postgres" -qc "drop database if exists chu_restore_test" >/dev/null' EXIT
pg_from_container "${PG_CONTAINER:-chu-pg}" "$W/bin"

age-keygen -o "$W/key.txt" 2>/dev/null; REC="$(age-keygen -y "$W/key.txt")"
age-keygen -o "$W/other.txt" 2>/dev/null

# 1. Sauvegarde
file="$(BACKUP_DB_URL="$ADMIN/chu" BACKUP_DIR="$W/b" BACKUP_AGE_RECIPIENT="$REC" tools/backup/backup.sh)"
[ -s "$file" ] || fail "sauvegarde vide"; ok "sauvegarde chiffrée créée ($(du -h "$file" | cut -f1))"
if grep -qa "PGDMP" "$file"; then fail "sauvegarde lisible sans la clé"; fi; ok "le fichier n'est pas lisible sans la clé"

# 2. Restauration dans une base vide
psql "$ADMIN/postgres" -qc "drop database if exists chu_restore_test" -c "create database chu_restore_test"
RESTORE_DB_URL="$ADMIN/chu_restore_test" tools/backup/restore.sh "$file" "$W/key.txt" >/dev/null
psql "$ADMIN/chu" -Atc "select count(*) from ops.backups where name = 'chu' and size_bytes = $(wc -c < "$file")" | grep -qx 1 \
  && ok "réussite notée pour la supervision" || fail "sauvegarde non notée dans ops.backups"
# Cette note est écrite après la sauvegarde : elle n'est donc pas dans la copie.
# La réussite est notée dans ops.backups après la sauvegarde : cette table est la seule à différer.
tools/backup/counts.sh db "$ADMIN/chu" | grep -v '^ops.backups ' > "$W/live.txt"
tools/backup/counts.sh db "$ADMIN/chu_restore_test" | grep -v '^ops.backups ' > "$W/restored.txt"
tools/backup/counts.sh dump "$file" "$W/key.txt" | grep -v '^ops.backups ' > "$W/dump.txt"
[ -s "$W/live.txt" ] || fail "aucun comptage"
diff "$W/live.txt" "$W/restored.txt" >&2 || fail "base restaurée différente de l'origine"; ok "base restaurée : mêmes nombres de lignes dans les $(wc -l < "$W/live.txt") tables"
diff "$W/dump.txt" "$W/restored.txt" >&2 || fail "base restaurée différente de la sauvegarde"; ok "contenu de la sauvegarde = base restaurée"
echo "     $(awk '{s+=$2} END {print s}' "$W/restored.txt") lignes au total"

# 3. Les protections survivent à la restauration : journal d'audit en ajout seul, droits de chu_app
out="$(psql "$ADMIN/chu_restore_test" -qc "set role chu_app; update audit.log set action = 'x'" 2>&1 || true)"
if grep -qi "permission denied" <<<"$out"; then
  ok "journal d'audit toujours en ajout seul après restauration"
else fail "le journal d'audit est modifiable après restauration : $out"; fi
psql "$ADMIN/chu_restore_test" -Atc "select count(*) from information_schema.table_privileges where grantee='chu_app'" | grep -qv '^0$' \
  || fail "droits de chu_app perdus"; ok "droits de chu_app conservés"

# 4. Garde-fous
RESTORE_DB_URL="$ADMIN/chu_restore_test" tools/backup/restore.sh "$file" "$W/key.txt" >/dev/null 2>&1 \
  && fail "écrasement d'une base non vide accepté" || ok "restauration sur une base non vide refusée"
psql "$ADMIN/postgres" -qc "drop database chu_restore_test" -c "create database chu_restore_test"
RESTORE_DB_URL="$ADMIN/chu_restore_test" tools/backup/restore.sh "$file" "$W/other.txt" >/dev/null 2>&1 \
  && fail "mauvaise clé acceptée" || ok "mauvaise clé refusée"
cp "$file" "$W/b/copy.dump.age"; sed "s/$(basename "$file")/copy.dump.age/" "$file.sha256" > "$W/b/copy.dump.age.sha256"
printf 'x' >> "$W/b/copy.dump.age"
RESTORE_DB_URL="$ADMIN/chu_restore_test" tools/backup/restore.sh "$W/b/copy.dump.age" "$W/key.txt" >/dev/null 2>&1 \
  && fail "fichier altéré accepté" || ok "fichier altéré détecté avant restauration"
# 5. Deuxième base (celle de Keycloak en production) : mêmes outils, fichiers séparés par nom, rotation indépendante.
psql "$ADMIN/postgres" -qc "drop database if exists kc_standin" -c "create database kc_standin"
psql "$ADMIN/kc_standin" -qc "create table user_entity (id int primary key, username text); insert into user_entity values (1,'dev-a'),(2,'dev-b')"
kcfile="$(BACKUP_NAME=keycloak BACKUP_DB_URL="$ADMIN/kc_standin" BACKUP_DIR="$W/b" BACKUP_AGE_RECIPIENT="$REC" tools/backup/backup.sh)"
[[ "$kcfile" == *"/keycloak-"* ]] && ls "$W"/b/chu-*.dump.age >/dev/null || fail "fichiers mal nommés"; ok "base des comptes sauvegardée à part (fichier $(basename "$kcfile"))"
psql "$ADMIN/postgres" -qc "drop database if exists kc_restore" -c "create database kc_restore"
RESTORE_DB_URL="$ADMIN/kc_restore" tools/backup/restore.sh "$kcfile" "$W/key.txt" >/dev/null
[ "$(psql "$ADMIN/kc_restore" -Atc "select count(*) from user_entity")" = "2" ] || fail "base des comptes non restaurée"; ok "base des comptes restaurée"
psql "$ADMIN/postgres" -qc "drop database kc_standin" -c "drop database kc_restore"
echo "Sauvegarde / restauration : tout est vérifié."
