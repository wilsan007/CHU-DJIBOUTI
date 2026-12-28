#!/usr/bin/env bash
# Essai de la supervision avec les vrais outils : configuration, chaque alerte dans les deux sens, tableau de bord chargé par
# Grafana, mesures d'une API réelle lues par Prometheus si API_METRICS_URL est donnée. Versions lues dans docker-compose.dev.yml.
set -euo pipefail
cd "$(dirname "$0")"
image() { sed -n "s|^ *image: \(.*/$1:.*\)$|\1|p" ../compose/docker-compose.dev.yml; }
PROM="$(image prometheus)"; AM="$(image alertmanager)"; GRAF="$(image grafana)"
NAME="chu-supervision-essai-$$"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
ok() { echo "  ✔ $*"; }
promtool() { docker run --rm -i -v "$PWD:/etc/prometheus:ro" -w /etc/prometheus --entrypoint promtool "$PROM" "$@"; }

promtool check config prometheus.yml >/dev/null && ok "configuration de Prometheus et règles valides"
promtool test rules alerts.test.yml && ok "chaque alerte part quand il faut, et se tait sinon"
docker run --rm -v "$PWD:/c:ro" --entrypoint amtool "$AM" check-config /c/alertmanager.yml >/dev/null && ok "configuration d'Alertmanager valide"
if [ -n "${API_METRICS_URL:-}" ]; then
  curl -fsS "$API_METRICS_URL" | promtool check metrics && ok "mesures de l'API au bon format"
fi

docker run -d --name "$NAME" -p 127.0.0.1::3000 -e GF_AUTH_ANONYMOUS_ENABLED=true -e GF_AUTH_ANONYMOUS_ORG_ROLE=Admin \
  -v "$PWD/grafana/provisioning:/etc/grafana/provisioning:ro" -v "$PWD/grafana/dashboards:/var/lib/grafana/dashboards:ro" "$GRAF" >/dev/null
url="http://$(docker port "$NAME" 3000/tcp | head -1)"
for _ in $(seq 60); do curl -fs "$url/api/dashboards/uid/chu-supervision" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "$url/api/dashboards/uid/chu-supervision" | grep -q '"provisioned":true' && ok "tableau de bord chargé par Grafana"
curl -fsS "$url/api/datasources/uid/chu-prometheus" | grep -q '"type":"prometheus"' && ok "source de données chargée"
echo "Supervision : tout est vérifié."
