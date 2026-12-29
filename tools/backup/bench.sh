#!/usr/bin/env bash
# Serveurs jetables pour les essais de sauvegarde (à charger avec `source`) : PostgreSQL, Orthanc, Keycloak. Jamais utilisé en service.
# Ports choisis par Docker, noms uniques : un essai ne touche ni une autre pile, ni une démonstration ouverte sur le poste.
PG_IMAGE="${PG_IMAGE:-postgres:16}"
ORTHANC_IMAGE="${ORTHANC_IMAGE:-orthancteam/orthanc@sha256:50c85939a9b4f5755d09f298e54cba420ec208cd21a5d95e1cb8adc76f181d86}"
BENCH_CONTAINERS=(); BENCH_PIDS=()
ok() { echo "  ✔ $*"; }
fail() { echo "  ✘ $*" >&2; exit 1; }
rand() { head -c12 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
bench_stop() {
  local x
  for x in ${BENCH_PIDS[@]+"${BENCH_PIDS[@]}"}; do kill "$x" 2>/dev/null || true; done
  for x in ${BENCH_CONTAINERS[@]+"${BENCH_CONTAINERS[@]}"}; do docker rm -fv "$x" >/dev/null 2>&1 || true; done
  return 0
}
port_of() { docker port "$1" "$2" | head -1 | sed 's/.*://'; }
free_port() { node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
wait_url() { # wait_url <secondes> <arguments de curl…>
  local n="$1"; shift
  for _ in $(seq "$((n * 4))"); do curl -fs -o /dev/null --max-time 5 "$@" && return 0; sleep 0.25; done
  return 1
}
# bench_pg <nom> <mot de passe> : PG_URL = adresse de l'administrateur, sans nom de base.
bench_pg() {
  BENCH_CONTAINERS+=("$1")
  docker run -d --name "$1" -e POSTGRES_PASSWORD="$2" -p 127.0.0.1::5432 "$PG_IMAGE" >/dev/null
  # Par le réseau : pendant sa préparation, PostgreSQL n'écoute que sur son accès interne.
  for _ in $(seq 240); do docker exec "$1" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 0.25; done
  PG_URL="postgres://postgres:$2@127.0.0.1:$(port_of "$1" 5432)"
}
# pg_as <rôle> <mot de passe> : même serveur, autre compte.
pg_as() { echo "postgres://$1:$2@${PG_URL##*@}"; }
# bench_orthanc <nom> <mot de passe> : ORTHANC_URL, ORTHANC_USER, ORTHANC_PASSWORD.
bench_orthanc() {
  BENCH_CONTAINERS+=("$1")
  docker run -d --name "$1" -p 127.0.0.1::8042 -e ORTHANC__AUTHENTICATION_ENABLED=true \
    -e ORTHANC__REGISTERED_USERS="{\"chu\":\"$2\"}" "$ORTHANC_IMAGE" >/dev/null
  export ORTHANC_URL ORTHANC_USER=chu ORTHANC_PASSWORD="$2"
  ORTHANC_URL="http://127.0.0.1:$(port_of "$1" 8042)"
  wait_url 90 -u "chu:$2" "$ORTHANC_URL/system" || fail "Orthanc ne démarre pas : $(docker logs "$1" 2>&1 | tail -5)"
}
# bench_keycloak <dossier de travail> <adresse PostgreSQL> [options de kc.sh] : KC_URL. Travaille sur une COPIE de KEYCLOAK_HOME.
bench_keycloak() {
  local work="$1" pg="$2" port auth; shift 2
  port="$(free_port)"; auth="${pg#postgres://}"; auth="${auth%@*}"
  mkdir -p "$work"
  (cd "$KEYCLOAK_HOME" && tar --exclude ./data -cf - .) | tar -xf - -C "$work"
  mkdir -p "$work/data/import"; [ -z "${KC_REALM_FILE:-}" ] || cp "$KC_REALM_FILE" "$work/data/import/"
  (cd "$work" && KC_DB_USERNAME="${auth%%:*}" KC_DB_PASSWORD="${auth#*:}" KC_HTTP_MANAGEMENT_PORT="$(free_port)" \
    exec bin/kc.sh start-dev --db=postgres --db-url="jdbc:postgresql://${pg##*@}" --http-host=127.0.0.1 --http-port="$port" "$@" \
    > "$work/keycloak.log" 2>&1 < /dev/null) &
  BENCH_PIDS+=("$!")
  KC_URL="http://127.0.0.1:$port"
  wait_url 240 "$KC_URL/realms/chu" || fail "Keycloak ne démarre pas : $(tail -15 "$work/keycloak.log")"
}
# Un poste d'essai sans client PostgreSQL (macOS) se sert de celui d'un conteneur déjà lancé. Jamais utilisé sur le serveur.
#   pg_from_container <conteneur> <dossier où écrire les commandes>
pg_from_container() {
  if command -v pg_dump >/dev/null 2>&1 && command -v psql >/dev/null 2>&1; then return 0; fi
  local c
  mkdir -p "$2"
  for c in psql pg_dump pg_restore; do
    cat > "$2/$c" <<SH
#!/usr/bin/env bash
a=(); for x in "\$@"; do a+=("\${x//@127.0.0.1:/@host.docker.internal:}"); done
exec docker exec -i $1 $c "\${a[@]}"
SH
    chmod +x "$2/$c"
  done
  export PATH="$2:$PATH"
}
