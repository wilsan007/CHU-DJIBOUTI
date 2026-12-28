# Supervision : que faire quand une alerte arrive

Regardez d'abord le tableau de bord « CHU : état du système » dans Grafana. Notez chaque alerte dans le
[registre d'exploitation](../bascule/registre-d-exploitation.md). Pendant une panne, les services continuent sur papier : prévenez-les.

**Critique** : agir tout de suite. **Avertissement** : agir dans la journée.

## Prévenir quelqu'un

Tant qu'aucun destinataire n'est écrit dans `infra/monitoring/alertmanager.yml`, les alertes s'affichent mais **personne n'est averti**
(question Q38). Décommentez `email_configs`, mettez le mot de passe dans un fichier monté sur le serveur, jamais dans le dépôt, puis
redémarrez Alertmanager. Essai : arrêtez l'API de la pile d'essai deux minutes ; le courrier doit arriver, puis celui de la reprise.

## Alertes

### ApiDown

Critique. L'application ne répond plus, ou n'atteint plus sa base.

1. Ouvrez `/health` : pas de réponse, l'API est arrêtée ; `"db":"unavailable"`, c'est la base.
2. API : `docker compose ps`, puis `docker compose logs --tail 200 api`. Relancez-la.
3. Base : place sur le disque (`df -h`), puis journal de PostgreSQL. Ne supprimez jamais de fichier dans son dossier de données.

Tant que l'API est arrêtée, les alertes qui en découlent sont retenues.

### ApiRedemarre

Critique. Plus de deux redémarrages en quinze minutes. Lisez la fin du journal **avant** le redémarrage (`docker compose logs --tail 200 api`) et
la courbe de mémoire. Après une mise à jour, revenez à la version précédente.

### ErreursServeur

Critique. Plus de 2 % des demandes échouent depuis cinq minutes, avec au moins trois erreurs.

1. Le graphique « Réponses en erreur par route » dit quel écran est touché.
2. 502 sur `/api/admin` ou `/api/staff` : Keycloak ne répond pas. 503 : la base est lente ou saturée.
3. 500 : un défaut du logiciel. Cherchez dans le journal l'identifiant de requête montré à la personne, et transmettez-le.

### BaseSaturee

Avertissement. Des demandes attendent une connexion depuis deux minutes. Cherchez une requête longue :
`select pid, now() - query_start as duree, state, left(query, 80) from pg_stat_activity where state <> 'idle' order by 2 desc;`
Une sauvegarde ou un import en cours l'explique souvent. Si cela revient chaque jour, augmentez `DB_POOL_MAX`.

### TacheArretee

Critique. Une tâche de fond n'a plus réussi depuis dix minutes, ou trois passages. Le nom est dans l'alerte :

| Tâche        | Ce qui ne se fait plus                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| `escalades`  | une valeur critique non vue n'est plus transmise au responsable : **prévenez le laboratoire tout de suite** |
| `evenements` | un paiement ne libère plus les actes, une ordonnance n'arrive plus à la pharmacie                           |
| `rappels`    | les rappels de rendez-vous ne partent plus                                                                  |
| `images`     | les examens d'imagerie ne sont plus rattachés : vérifiez Orthanc                                            |
| `securite`   | les lectures inhabituelles de dossiers ne sont plus repérées                                                |
| `purge`      | les réponses gardées 48 heures ne sont plus effacées                                                        |

Cherchez « échec » dans le journal de l'API, corrigez la cause, puis relancez l'API si la tâche ne repart pas seule.

### EvenementAbandonne

Critique. Un événement a échoué trop de fois : une étape manque quelque part (acte non libéré, stock non décompté). Le journal contient
« événement abandonné » avec le nom du traitement et la cause. Corrigez la cause **avant** de le remettre en file (`retryDeadLetter`).

### RetardEvenements

Avertissement. Plus de 500 événements attendent depuis cinq minutes. Si la courbe descend, attendez. Si elle monte, un traitement est
bloqué : même recherche que ci-dessus.

### LecturesInhabituelles

Avertissement. Une personne a ouvert un nombre inhabituel de dossiers, et personne n'a donné d'avis depuis un jour. Ce n'est pas une panne :
prévenez la direction ou l'administrateur, qui ouvre l'écran « Sécurité ». Suite : [Sécurité](securite.md), parties 5 et 6.

### SauvegardeAbsente

Critique. Pas de sauvegarde réussie depuis 26 heures, pour la base nommée dans l'alerte (`chu` ou `keycloak`).

1. Lancez `tools/backup/backup.sh` à la main et lisez l'erreur : disque plein, mot de passe changé, base injoignable.
2. « sauvegarde faite, mais non notée » : la copie existe ; vérifiez `BACKUP_REPORT_URL`.

### SauvegardeJamaisFaite

Critique. Aucune sauvegarde n'a jamais été notée. La sauvegarde de nuit n'est pas installée : [infra/backup](../../infra/backup/README.md).

## Ce que la supervision ne voit pas

- Le serveur entier arrêté, ou le réseau de l'hôpital coupé : Prometheus s'arrête avec lui. Une personne doit regarder chaque matin.
- La place sur les disques et Keycloak lui-même ne sont pas mesurés.
- Une sauvegarde notée n'est pas une sauvegarde **restaurée** : l'exercice trimestriel reste nécessaire.
