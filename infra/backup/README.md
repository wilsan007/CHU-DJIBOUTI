# Sauvegardes et restauration

Une nuit de sauvegarde comprend cinq parties. Il les faut toutes pour redémarrer sur un serveur neuf.

| Partie      | Contenu                                            | Fichiers                    | Gardés                               |
| ----------- | -------------------------------------------------- | --------------------------- | ------------------------------------ |
| `chu`       | base de l'application                              | `chu-<date>.dump.age`       | 30 jours, et toujours les 7 derniers |
| `keycloak`  | comptes de connexion                               | `keycloak-<date>.dump.age`  | idem                                 |
| `images`    | images d'Orthanc, seulement les nouvelles          | `images-<date>-<n>.tar.age` | **toujours** (Q41)                   |
| `config`    | mots de passe, clés des cartes, certificats, Nginx | `config-<date>.tar.gz.age`  | 30 jours, et toujours les 7 derniers |
| `hors-site` | copie des quatre autres, relue à destination       | mêmes noms                  | rien n'est effacé là-bas             |

| Outil (`tools/backup/`)                             | Rôle                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------ |
| `nightly.sh`                                        | toute la nuit, lancé par `systemd` ([installation](../onprem/README.md)) |
| `backup.sh`, `images.sh`, `config.sh`, `offsite.sh` | une seule partie                                                         |
| `check.sh`                                          | relit toutes les sauvegardes, chaque semaine                             |
| `restore.sh`, `counts.sh`                           | restaure une base ; compte ses lignes                                    |
| `drill.sh`                                          | exercice sur serveurs neufs, avec procès-verbal                          |
| `selftest.sh`, `pitr-test.sh`, `full-test.sh`       | essais des outils, sur des données fictives                              |

Format : `pg_dump` « custom » compressé, chiffré avec
[age](https://age-encryption.org) pour une **clé publique**. La clé privée reste hors du serveur (coffre, clé USB scellée
chez la direction) : un serveur compromis ne peut ni lire ni déchiffrer les anciennes sauvegardes.

## Mise en place (une fois)

```bash
age-keygen -o chu-backup-key.txt          # sur un poste de confiance, PAS sur le serveur
age-keygen -y chu-backup-key.txt          # affiche la clé publique à mettre sur le serveur
```

Conserver la clé privée en **deux exemplaires** dans deux lieux différents. Sans elle, les sauvegardes sont perdues.

## Sauvegarde quotidienne

```bash
BACKUP_DB_URL='postgres://…' BACKUP_DIR=/var/backups/chu BACKUP_AGE_RECIPIENT='age1…' tools/backup/backup.sh
```

La réussite est notée dans `ops.backups` de la base de l'application : sans nouvelle note pendant 26 heures, la supervision alerte.
Pour la base de Keycloak, donnez en plus `BACKUP_REPORT_URL='postgres://…/chu'`.

Cette commande ne sauvegarde que la base. En service, `nightly.sh` fait les cinq parties. Une partie en échec ou non réglée n'arrête pas les autres, mais
la nuit finit **en erreur** : une sauvegarde incomplète ne passe jamais pour complète. Une copie hors du serveur est indispensable : une sauvegarde sur le
même disque ne protège pas d'une panne de disque. Objectif de perte de données (RPO) : 24 h avec une sauvegarde nocturne ; l'archivage continu
des journaux (WAL) donnerait quelques minutes, à décider avec le CHU.

## Restauration

**Un seul élément perdu**, le service continue :

- **Une image ou un examen effacé d'Orthanc** : `tools/backup/images.sh restaurer <dossier> <clé> --etude <identifiant Orthanc>`, avec `ORTHANC_URL`, `ORTHANC_USER` et
  `ORTHANC_PASSWORD`. L'identifiant est dans `imaging.studies.orthanc_id`. Sans `--etude`, toutes les images manquantes reviennent, **y compris celles
  supprimées volontairement**.
- **Un compte ou un dossier effacé** : restaurez la base à côté (étapes 1 et 2 dans une base d'un autre nom), lisez-y ce qui manque, puis recréez-le par l'écran prévu.
  Ne restaurez jamais toute la base pour une seule ligne : le travail fait depuis serait perdu.

**Serveur perdu**, sur une machine neuve :

1. Déchiffrez la configuration : `age -d -i <clé> config-….tar.gz.age | sudo tar -xzf - -C /`. Elle contient les mots de passe et les clés des cartes.
2. Créez les rôles et la base vide (`pnpm --filter @chu/api bootstrap`), et une base vide `keycloak`. Jamais par-dessus une base en service.
3. `RESTORE_DB_URL='postgres://…/chu' tools/backup/restore.sh chu-….dump.age <clé>`, puis la même commande pour `keycloak`, avec un compte **administrateur** de
   PostgreSQL. Un compte cité par la sauvegarde et absent est créé sans connexion : rendez-la-lui avec son mot de passe (`alter role keycloak login`, puis
   `\password keycloak`).
4. Contrôlez : `counts.sh db <url>` doit donner les mêmes nombres que `counts.sh dump <fichier> <clé>`.
5. Démarrez Orthanc vide, puis `images.sh restaurer <dossier> <clé>`. En cas de coupure, relancez : les images déjà là ne changent pas.
6. Appliquez les migrations restantes, démarrez Keycloak, l'API et Nginx.

`restore.sh` refuse un fichier altéré (somme SHA-256), une mauvaise clé et une base cible non vide.

## Exercice de restauration

**Une sauvegarde jamais restaurée n'est pas une sauvegarde.** Une fois par trimestre, sur une autre machine que le serveur (Docker requis) :

```bash
KEYCLOAK_HOME=/chemin/keycloak-26.8.1 tools/backup/drill.sh <dossier de sauvegardes> <clé privée>
```

L'exercice part de serveurs vierges, restaure les bases, les comptes et les images, les compare aux sauvegardes, démarre l'API et Keycloak dessus, vérifie que
chaque étude citée par un dossier existe, puis écrit un **procès-verbal** (nombre de lignes, durées) à recopier dans le registre d'exploitation. La vraie base n'est pas
touchée. Mesuré : 25 secondes avec quelques centaines de lignes et deux images ; **le temps réel dépendra du volume du CHU**.

`full-test.sh` (`make backup-test`) essaie les outils eux-mêmes : deux nuits, des pannes, une image, un compte et un patient supprimés puis retrouvés. GitHub le rejoue à
chaque demande.

## Archivage continu (PITR) : perte de données de quelques secondes

Avec l'archivage des journaux (WAL), on peut revenir à **n'importe quel instant** (par exemple juste avant une
suppression accidentelle) au lieu du dernier cliché nocturne. Réglages du serveur PostgreSQL :

```
wal_level = replica
archive_mode = on
archive_command = 'test ! -f /archive/%f && cp %p /archive/%f'   # /archive = disque ou partage SÉPARÉ du serveur
archive_timeout = 60
```

Cliché de base hebdomadaire : `pg_basebackup -D <dossier> -Fp -X stream -c fast`. Restauration : ce cliché devient le
répertoire de données, `recovery.signal` y est créé, et `restore_command = 'cp /archive/%f %p'`,
`recovery_target_time = '<instant>'`, `recovery_target_action = 'promote'` sont ajoutés. `pitr-test.sh` le prouve sur un
PostgreSQL jetable (200 lignes retrouvées après un `delete` accidentel). Les journaux archivés contiennent des données de
patients : ils sont à protéger et à chiffrer comme les sauvegardes (non fait par le script de test).

## Base des comptes (Keycloak)

En production Keycloak utilise PostgreSQL (`KC_DB=postgres`) : `BACKUP_NAME=keycloak BACKUP_DB_URL=… backup.sh` produit
`keycloak-….dump.age`, rotation séparée. Vérifié avec un vrai Keycloak 26.8.1 sur PostgreSQL : un utilisateur créé avant la
sauvegarde existe après restauration dans une autre base, et `dev-doctor` obtient un jeton sur le Keycloak démarré sur la
base restaurée.

## Limites connues

- Orthanc : seules les images et leur rattachement sont sauvegardés, pas ses réglages internes (les mettre dans `BACKUP_CONFIG_PATHS`). Une image **remplacée** sous le même identifiant
  n'est pas sauvegardée de nouveau : ne pas activer `OverwriteInstances`.
- Quelqu'un qui prend le contrôle du serveur peut aussi atteindre la destination hors site. Gardez en plus un disque débranché, changé chaque semaine.
- Rien n'est effacé hors site : surveillez la place restante. La durée de conservation est à décider (Q41).
- La perte possible reste de 24 heures : le chiffrement et la copie des journaux WAL (retour à la minute près) restent à mettre en place si le CHU le demande (Q41).
