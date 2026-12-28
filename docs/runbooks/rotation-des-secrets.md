# Rotation des secrets

**Quand** : une fois par an ; **le jour même** au départ d'une personne qui les connaissait, ou si l'un d'eux a pu être lu (message, capture, ordinateur volé).

**Fabriquer un secret** : `openssl rand -base64 32`. Rangez-le dans le coffre du CHU, jamais dans un message ni dans le dépôt. Notez la date dans le
[registre d'exploitation](../bascule/registre-d-exploitation.md), sans la valeur.

**Ordre** : changez **un seul** secret à la fois, vérifiez, puis passez au suivant. Prévenez les services : l'API redémarre en quelques secondes.

| Secret                                                   | Où le changer                                                                                                                         | Puis                                   | Effet pour les agents                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------ |
| Mot de passe de `chu_app` (`DATABASE_URL`)               | `psql` en administrateur : `\password chu_app`                                                                                        | variable de l'API, redémarrage         | coupure de quelques secondes                                 |
| Mot de passe de `chu_migrator` (`DATABASE_MIGRATOR_URL`) | `\password chu_migrator`                                                                                                              | variable de l'outil de migration       | aucun                                                        |
| Administrateur PostgreSQL                                | `\password postgres`                                                                                                                  | coffre                                 | aucun                                                        |
| Base de Keycloak                                         | `\password` sur son rôle                                                                                                              | variable `KC_DB_PASSWORD`, redémarrage | connexions impossibles pendant le redémarrage                |
| `KEYCLOAK_ADMIN_CLIENT_SECRET`                           | console Keycloak : client `chu-admin-api`, « Credentials », « Regenerate »                                                            | variable de l'API, redémarrage         | création et désactivation de comptes en pause entre les deux |
| Secret du pont d'automates (`BRIDGE_CLIENT_SECRET`)      | même endroit : client `chu-lab-bridge`                                                                                                | variable du pont, redémarrage          | résultats des automates retardés, pas perdus                 |
| Secret de l'export FHIR                                  | même endroit : client `chu-fhir-export`                                                                                               | logiciel du partenaire                 | export refusé entre les deux                                 |
| `PORTAL_JWT_SECRET`                                      | variable de l'API, 32 caractères au moins                                                                                             | redémarrage                            | les patients connectés redemandent un code                   |
| `ORTHANC_PASSWORD`                                       | `ORTHANC__REGISTERED_USERS` d'Orthanc                                                                                                 | variable de l'API, redémarrer les deux | images indisponibles quelques secondes                       |
| `SMS_GATEWAY_AUTHORIZATION`                              | chez le fournisseur                                                                                                                   | variable de l'API, redémarrage         | codes et rappels en pause entre les deux                     |
| Administrateur de Keycloak (`master`)                    | console, « Manage account »                                                                                                           | coffre                                 | aucun                                                        |
| Clés de signature des connexions                         | console : « Realm settings », « Keys », ajouter un fournisseur `rsa-generated` de priorité plus haute ; retirer l'ancien le lendemain | rien                                   | aucun                                                        |
| Certificat HTTPS                                         | `/etc/nginx/tls/`                                                                                                                     | `nginx -s reload`                      | aucun                                                        |
| Clé des sauvegardes (`age`)                              | nouvelle paire, voir [sauvegardes](../../infra/backup/README.md)                                                                      | clé publique sur le serveur            | aucun                                                        |

**Clé des sauvegardes** : gardez l'ancienne clé privée tant qu'il reste une sauvegarde faite avec elle, sinon ces sauvegardes sont perdues.

**Vérifier** après chaque changement : `make smoke`, une connexion d'agent, puis l'essai qui correspond au secret (créer un compte, recevoir un résultat d'automate,
ouvrir une image, recevoir un code). En production, l'API ne démarre pas si le mot de passe de sa base ou `KEYCLOAK_ADMIN_CLIENT_SECRET` fait moins de 16 caractères.

**En cas d'échec** : remettez l'ancienne valeur, redémarrez, cherchez la cause ensuite.
