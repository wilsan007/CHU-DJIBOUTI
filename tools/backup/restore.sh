#!/usr/bin/env bash
# Restauration d'une sauvegarde chiffrée dans une base VIDE (jamais par-dessus la base en service).
#   Usage : restore.sh <fichier.dump.age> <fichier-clé-privée-age>
#   Variables : RESTORE_DB_URL (base cible, vide, créée à l'avance ; rôles chu_migrator/chu_app déjà présents ;
#   compte administrateur du serveur PostgreSQL, comme pour l'installation).
set -euo pipefail
file="${1:?fichier de sauvegarde}"; key="${2:?fichier de clé privée age}"
: "${RESTORE_DB_URL:?RESTORE_DB_URL est obligatoire}"
# 1. Intégrité du fichier AVANT toute opération.
(cd "$(dirname "$file")" && sha256sum --check --quiet "$(basename "$file").sha256") \
  || { echo "Somme de contrôle invalide : fichier altéré ou incomplet." >&2; exit 2; }
# 2. La cible doit être vide : on refuse d'écraser des données.
n="$(psql "$RESTORE_DB_URL" -Atc "select count(*) from pg_tables where schemaname not in ('pg_catalog','information_schema')")"
[ "$n" = "0" ] || { echo "Base cible non vide ($n tables) : restauration refusée." >&2; exit 3; }
# 3. Les comptes PostgreSQL ne sont pas dans la sauvegarde d'une base. Ceux qu'elle cite (propriétaires, droits) et qui manquent sur un
#    serveur neuf sont créés SANS connexion ; donnez-leur ensuite leur mot de passe : alter role … login ; \password …
roles="$(age -d -i "$key" "$file" | pg_restore --schema-only -f - \
  | sed -nE 's/^ALTER .* OWNER TO "?([A-Za-z0-9_-]+)"?;$/\1/p; s/^GRANT .* TO "?([A-Za-z0-9_-]+)"?( WITH GRANT OPTION)?;$/\1/p; s/^REVOKE .* FROM "?([A-Za-z0-9_-]+)"?;$/\1/p; s/^ALTER DEFAULT PRIVILEGES FOR ROLE "?([A-Za-z0-9_-]+)"? .*/\1/p' | sort -u)"
for r in $roles; do
  [ "$r" = PUBLIC ] && continue
  [ "$(psql "$RESTORE_DB_URL" -Atc "select count(*) from pg_roles where rolname = '$r'")" = 1 ] && continue
  psql "$RESTORE_DB_URL" -qc "create role \"$r\" nologin"
  echo "Compte PostgreSQL absent, créé sans connexion : $r"
done
# 4. Déchiffrement et restauration en une seule transaction logique (arrêt à la première erreur).
age -d -i "$key" "$file" | pg_restore --dbname="$RESTORE_DB_URL" --exit-on-error --no-comments
echo "Restauration terminée."
