#!/usr/bin/env bash
# Essai complet, avec de vrais PostgreSQL, Keycloak et Orthanc jetables et des données fictives : deux nuits de sauvegarde, copie hors site,
# puis l'accident (une image, un compte et un patient supprimés) et la restauration sur des serveurs neufs.
#   Usage : KEYCLOAK_HOME=/chemin/keycloak-26.x tools/backup/full-test.sh     (Docker, node et age requis ; 2 à 3 minutes)
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${KEYCLOAK_HOME:?KEYCLOAK_HOME doit pointer vers keycloak-26.x (archive décompressée)}"
source tools/backup/bench.sh
W="$(cd "$(mktemp -d)" && pwd -P)"; trap 'bench_stop; rm -rf "${W:?}"' EXIT
sql() { psql "$PG_URL/${DB:-chu}" -qXAt -v ON_ERROR_STOP=1 -c "$1"; }

echo "Un petit hôpital fictif"
admin="$(rand)"; bench_pg "chu-essai-pg-$$" "$admin"; pg_from_container "chu-essai-pg-$$" "$W/bin"
export CHU_MIGRATOR_PASSWORD="$(rand)" CHU_APP_PASSWORD="$(rand)"
DATABASE_ADMIN_URL="$PG_URL/postgres" pnpm --filter @chu/api bootstrap >/dev/null
DATABASE_MIGRATOR_URL="$(pg_as chu_migrator "$CHU_MIGRATOR_PASSWORD")/chu" pnpm --filter @chu/api migrate >/dev/null
kcpw="$(rand)"
DB=postgres sql "create role keycloak login password '$kcpw'"; DB=postgres sql "create database keycloak owner keycloak"
export CHU_DEV_USER_PASSWORD="Dev-$(rand)-Aa1" CHU_ADMIN_CLIENT_SECRET="$(rand)" CHU_LAB_BRIDGE_SECRET="$(rand)"
export KC_BOOTSTRAP_ADMIN_USERNAME=admin KC_BOOTSTRAP_ADMIN_PASSWORD="$(rand)"
KC_REALM_FILE=infra/keycloak/realm-chu.json bench_keycloak "$W/keycloak" "$(pg_as keycloak "$kcpw")/keycloak" --import-realm
bench_orthanc "chu-essai-orthanc-$$" "$(rand)"; orthanc_src="chu-essai-orthanc-$$"
ok "PostgreSQL, Keycloak et Orthanc démarrés"

image() { # image <accession> : envoie une image fictive et écrit « image étude »
  node --input-type=module -e '
    import { buildTestImage } from "./services/api/src/modules/imaging/dicom.ts";
    const { ORTHANC_URL: url, ORTHANC_PASSWORD: pw } = process.env;
    const r = await fetch(`${url}/instances`, { method: "POST", headers: { authorization: "Basic " + Buffer.from("chu:" + pw).toString("base64") },
      body: buildTestImage({ patientId: "FICTIF-1", patientName: "Essai^Fictif", accession: process.argv[1] }) });
    const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); console.log(j.ID, j.ParentStudy);' "$1"
}
picture() { curl -fsu "chu:$ORTHANC_PASSWORD" "$ORTHANC_URL/instances/$1/file" | sha256sum | cut -c1-64; }
login() { curl -fs -o /dev/null -d grant_type=password -d client_id=chu-dev-cli -d username=dev-doctor --data-urlencode "password=$CHU_DEV_USER_PASSWORD" "$KC_URL/realms/chu/protocol/openid-connect/token"; }
login || fail "connexion de dev-doctor impossible avant l'essai"
read -r img study < <(image ACC-1); sum="$(picture "$img")"
patient="$(sql "insert into identity.patients (identifier, kind, given_name, family_name, sex, birth_date, phone, created_by) values ('FICTIF-1', 'regular', 'Essai', 'Fictif', 'female', '1990-01-01', '77000000', 'essai') returning id")"
sql "with r as (insert into imaging.requests (number, ticket_id, ticket_code, order_id, patient_id, prescriber_id, act_code, label_fr, label_ar)
       values ('ESSAI-1', gen_random_uuid(), 'E1', gen_random_uuid(), '$patient', 'essai', 'IMG-RX', 'Radio', 'أشعة') returning id)
     insert into imaging.studies (request_id, orthanc_id, patient_match) select id, '$study', true from r"
# Table de la supervision (P8-01), si ses migrations ne sont pas encore là : la note de réussite est essayée quand même.
sql "create schema if not exists ops; create table if not exists ops.backups (id bigint generated always as identity primary key, name text not null, size_bytes bigint not null check (size_bytes > 0), finished_at timestamptz not null default now())"

echo "Sauvegardes de base (selftest.sh)"
mkdir "$W/etat"; printf '%s' "$admin" > "$W/etat/pg_admin"
CHU_STACK_DIR="$W/etat" PG_PORT="$(port_of "chu-essai-pg-$$" 5432)" PG_CONTAINER="chu-essai-pg-$$" tools/backup/selftest.sh
sql "truncate ops.backups"
# Le compte de la nuit lit tout et n'écrit que la note de réussite (infra/onprem/README.md).
nightpw="$(rand)"
sql "create role chu_sauvegarde login password '$nightpw' in role pg_read_all_data; grant usage on schema ops to chu_sauvegarde; grant insert on ops.backups to chu_sauvegarde"
night_url="$(pg_as chu_sauvegarde "$nightpw")"
psql "$night_url/chu" -qc "update identity.patients set note = 'x'" >/dev/null 2>&1 && fail "le compte de sauvegarde peut modifier un dossier"

echo "Deux nuits"
age-keygen -o "$W/cle.txt" 2>/dev/null
mkdir -p "$W/etc" "$W/loin"; echo "CARTE_SECRET=fictif" > "$W/etc/chu.env"
export BACKUP_DIR="$W/sauvegardes" BACKUP_AGE_RECIPIENT="$(age-keygen -y "$W/cle.txt")" BACKUP_DB_URL="$night_url/chu" \
  BACKUP_KEYCLOAK_DB_URL="$night_url/keycloak" BACKUP_CONFIG_PATHS="$W/etc" BACKUP_OFFSITE="$W/loin"
night() { tools/backup/nightly.sh > "$W/nuit.log" 2>&1; }
night && fail "copie acceptée vers un disque non préparé"
grep -q "chu-hors-site introuvable" "$W/nuit.log" && [ "$(grep -c "réussi" "$W/nuit.log")" = 4 ] || fail "$(cat "$W/nuit.log")"
ok "disque hors site débranché : signalé en erreur, les quatre autres parties sont sauvegardées"
touch "$W/loin/.chu-hors-site"
night || fail "$(cat "$W/nuit.log")"
image ACC-2 >/dev/null
night || fail "$(cat "$W/nuit.log")"
grep -q "Images : 1 ajoutées en 1 paquets, 1 déjà sauvegardées" "$W/nuit.log" || fail "$(cat "$W/nuit.log")"
ok "nuit suivante : seule la nouvelle image est ajoutée"
[ "$(sql "select string_agg(distinct name, ' ' order by name) from ops.backups")" = "chu config hors-site images keycloak" ] || fail "réussites non notées"
ok "les cinq réussites sont notées pour la supervision"
diff <(cd "$BACKUP_DIR" && ls -- *.age* | sort) <(cd "$W/loin" && ls -- *.age* | sort) >&2 || fail "copie hors site incomplète"
tools/backup/check.sh >/dev/null; ok "copie hors site complète et relue"
if grep -rlaE "FICTIF-1|CARTE_SECRET|PGDMP|DICM" "$W/loin"; then fail "contenu lisible sans la clé"; fi
ok "rien n'est lisible sans la clé privée"

echo "Copie par SSH (commande ssh remplacée par une exécution locale)"
mkdir "$W/faux" "$W/distant"; touch "$W/distant/.chu-hors-site"
cat > "$W/faux/ssh" <<'SH'
#!/bin/sh
while [ $# -gt 0 ]; do case "$1" in -o|-i|-l) shift 2 ;; -*) shift ;; *) break ;; esac; done
shift; exec sh -c "$*"
SH
chmod +x "$W/faux/ssh"
PATH="$W/faux:$PATH" BACKUP_OFFSITE="sauvegarde@autre-machine:$W/distant" tools/backup/offsite.sh >/dev/null
tools/backup/check.sh "$W/distant" >/dev/null; ok "autre machine : tout est copié et relu à destination"

echo "Pannes"
docker stop "$orthanc_src" >/dev/null
night && fail "Orthanc arrêté : la nuit se dit complète"
[ "$(grep -c "réussi" "$W/nuit.log")" = 4 ] && grep -q "images  *ÉCHEC" "$W/nuit.log" || fail "$(cat "$W/nuit.log")"
ok "Orthanc arrêté : signalé en erreur, le reste est sauvegardé"
docker start "$orthanc_src" >/dev/null; ORTHANC_URL="http://127.0.0.1:$(port_of "$orthanc_src" 8042)"
wait_url 60 -u "chu:$ORTHANC_PASSWORD" "$ORTHANC_URL/system" || fail "Orthanc ne redémarre pas"
cp "$W/cle.txt" "$W/etc/"; night && fail "clé privée acceptée dans la configuration"; rm "$W/etc/cle.txt"
grep -q "Clé privée age trouvée" "$W/nuit.log" && ok "clé privée oubliée sur le serveur : refusée"
(unset BACKUP_KEYCLOAK_DB_URL; night) && fail "partie non réglée passée sous silence"
grep -q "keycloak  *ÉCHEC : pas réglé" "$W/nuit.log" && ok "partie non réglée : signalée en erreur"
f="$(ls "$W"/distant/images-*.tar.age | head -1)"; cp -p "$f" "$W/bon"; printf 'x' | dd of="$f" bs=1 seek=300 conv=notrunc 2>/dev/null; touch -r "$W/bon" "$f"
tools/backup/check.sh "$W/distant" >/dev/null 2>&1 && fail "fichier abîmé non vu"; ok "fichier abîmé trouvé par le contrôle de la semaine"
rm "$f.sha256"; PATH="$W/faux:$PATH" BACKUP_OFFSITE="sauvegarde@autre-machine:$W/distant" tools/backup/offsite.sh >/dev/null
cmp -s "$f" "$W/bon" || fail "fichier abîmé non recopié"; ok "copie interrompue ou abîmée : le fichier est recopié, même s'il a gardé sa taille et sa date"

echo "L'accident"
curl -fsu "chu:$ORTHANC_PASSWORD" -X DELETE "$ORTHANC_URL/instances/$img" >/dev/null
tk="$(curl -fs -d grant_type=password -d client_id=admin-cli -d username=admin -d "password=$KC_BOOTSTRAP_ADMIN_PASSWORD" "$KC_URL/realms/master/protocol/openid-connect/token" | sed 's/.*"access_token":"\([^"]*\)".*/\1/')"
uid="$(curl -fs -H "authorization: Bearer $tk" "$KC_URL/admin/realms/chu/users?username=dev-doctor&exact=true" | sed 's/^\[{"id":"\([^"]*\)".*/\1/')"
curl -fs -X DELETE -H "authorization: Bearer $tk" "$KC_URL/admin/realms/chu/users/$uid"
sql "delete from imaging.studies; delete from imaging.requests; delete from identity.patients where id = '$patient'"
picture "$img" >/dev/null 2>&1 && fail "image encore là"
login && fail "compte encore là"
ok "une image, un compte et un patient supprimés"
tools/backup/images.sh restaurer "$W/loin" "$W/cle.txt" --etude "$study" | grep -q "1 restaurées" && [ "$(picture "$img")" = "$sum" ] \
  || fail "image non retrouvée sur le serveur en service"
ok "l'image seule est remise sur le serveur en service, à l'identique"

echo "Serveurs neufs, à partir de la copie hors site"
export img sum patient
after_restore() {
  [ "$(picture "$img")" = "$sum" ] || fail "image supprimée non retrouvée"; ok "l'image supprimée est retrouvée à l'identique"
  login || fail "compte supprimé non retrouvé"; ok "le compte supprimé se connecte avec son mot de passe"
  [ "$(sql "select count(*) from identity.patients where id = '$patient'")" = 1 ] || fail "patient non retrouvé"; ok "le patient supprimé est retrouvé"
}
export -f after_restore picture login sql ok fail
DRILL_CHECK=after_restore DRILL_REPORT="${DRILL_REPORT:-$W/pv.md}" tools/backup/drill.sh "$W/loin" "$W/cle.txt"
age -d -i "$W/cle.txt" "$(ls "$W"/loin/config-*.tar.gz.age | tail -1)" | tar -tzf - | grep -q "etc/chu.env" || fail "configuration non retrouvée"
ok "la configuration est retrouvée"
echo "Sauvegarde complète et restauration : tout est vérifié."
