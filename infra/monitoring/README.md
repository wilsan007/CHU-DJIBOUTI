# Supervision

Prometheus lit les mesures de l'API, Alertmanager prévient, Grafana montre le tableau de bord « CHU : état du système ».
Que faire quand une alerte arrive : [docs/runbooks/supervision.md](../../docs/runbooks/supervision.md).

| Fichier                       | Rôle                                                                |
| ----------------------------- | ------------------------------------------------------------------- |
| `alerts.yml`                  | les alertes                                                         |
| `alerts.test.yml`             | un essai par alerte, dans les deux sens                             |
| `alertmanager.yml`            | qui prévenir (**à compléter**, question Q38)                        |
| `grafana/dashboards/chu.json` | le tableau de bord, chargé automatiquement ; ce fichier fait foi    |
| `grafana/provisioning/`       | source de données et chargement                                     |
| `selftest.sh`                 | essai avec les vrais outils (Docker), rejoué par GitHub à chaque PR |

Adresses, depuis le serveur seulement : Grafana `http://localhost:3001`, Prometheus `http://localhost:9090`, Alertmanager
`http://localhost:9093`.

## Mesures de l'API (`/metrics`)

| Mesure                                                                         | Sens                                                                     |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `chu_api_up`                                                                   | 1 si l'API atteint sa base                                               |
| `chu_http_requests_total{method,route,status}`                                 | réponses                                                                 |
| `chu_http_duration_seconds{method,route}`                                      | durée (histogramme)                                                      |
| `chu_http_server_errors_total`                                                 | réponses 5xx de `/api/`, présente dès le démarrage                       |
| `chu_db_pool_waiting`, `_connections`, `_idle`                                 | connexions à la base                                                     |
| `chu_job_last_success_timestamp{task}`, `_interval_seconds`, `_failures_total` | tâches de fond : événements, rappels, escalades, images, sécurité, purge |
| `chu_events_dead`, `chu_events_backlog`                                        | circulation des événements entre modules                                 |
| `chu_security_alerts_open`                                                     | lectures inhabituelles qui attendent un avis (écran « Sécurité »)        |
| `chu_backup_last_success_timestamp{name}`, `chu_backup_size_bytes{name}`       | sauvegardes notées par `tools/backup/backup.sh`                          |

- `route` est le modèle (`/api/patients/:ref`), **jamais** l'adresse réelle, qui contient des identifiants.
- `/metrics` ne sort pas du réseau interne : Nginx répond 404.
- L'étiquette s'appelle `task` et non `job` : Prometheus réserve `job` au nom du service lu.
- Une API redémarrée repart de zéro ; Prometheus en tient compte. Avec plusieurs API, chacune donne ses propres mesures.
