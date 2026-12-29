# Plateforme hospitalière du CHU de Djibouti

Noyau applicatif du système d'information hospitalier : identité patient, admission et facturation, rendez-vous,
consultation, ordonnances, pharmacie, laboratoire. Ce dépôt suit le **plan de réalisation détaillé** (révision n° 1) ;
la décision d'architecture est dans [`docs/adr/0001-noyau-applicatif-leger.md`](docs/adr/0001-noyau-applicatif-leger.md).

> Données fictives uniquement en développement et en test. Jamais de vraies données de patients.

## État d'avancement

| Partie                                                                                                                                                                  | État                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Section 3 : préparation (versions, dépôt, intégration continue, secrets, données fictives)                                                                              | Faite                                                                                        |
| Phase 0 : audit et cadrage                                                                                                                                              | À faire sur le terrain ; modèles prêts dans `docs/audit/`                                    |
| Socle : API, migrations, audit, événements, Keycloak, Nginx (HTTPS), sauvegarde chiffrée et restauration                                                                | Fait et essayé ; reste le certificat réel, la copie hors site et la durée sur le volume réel |
| Supervision (Prometheus, alertes, Grafana)                                                                                                                              | 10 alertes et tableau de bord prêts ; destinataire à fournir (Q38)                           |
| Modules : identité, facturation, rendez-vous, consultation, ordonnances, pharmacie, laboratoire, imagerie, hospitalisation, stocks, personnel, comptes, tableau de bord | Faits et testés avec des données fictives                                                    |
| Portail du personnel et espace patient (`apps/portal`)                                                                                                                  | Faits, français et arabe                                                                     |
| Pont des automates de laboratoire, serveur d'images DICOM                                                                                                               | Faits, essayés avec des appareils simulés seulement                                          |
| Pilote, formation, bascule                                                                                                                                              | À faire ; documents dans `docs/formation` et `docs/bascule`                                  |

La preuve de chaque point, et ce qui n'est **pas** vérifié, sont dans [`docs/verification.md`](docs/verification.md).

## Démarrer

Prérequis : Git, Node.js 22.18 ou plus récent, pnpm (version fixée dans `package.json`), et, pour les tests, PostgreSQL 16 ou plus
**ou** Docker : sans variable d'environnement, `make test` démarre un PostgreSQL temporaire à partir des binaires installés, à
défaut dans un conteneur `postgres:16` supprimé à la fin.

```bash
make install      # dépendances
make check        # contrôle du dépôt, style, types, analyse, tests
make couverture   # part du code exécutée par les tests (docs/tests/couverture.md)
make seed         # 200 patients fictifs dans tools/seed/out/dataset.json
```

Toute l'application en local (Docker, Java 21 et l'archive Keycloak 26.8.1 décompressée) :

```bash
KEYCLOAK_HOME=/chemin/keycloak-26.8.1 make up   # base, Keycloak, API, portail ; mots de passe tirés au hasard
make smoke                                      # l'API répond et joint sa base
make down                                       # arrête tout et efface la base fictive
```

`make migrate` et `make api` utilisent le fichier `.env` ; une base distante est refusée sans `CHU_ALLOW_REMOTE_DB=oui`. Autres commandes : `make help`.

## Organisation

| Dossier                                                               | Contenu                                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `services/api`                                                        | Noyau applicatif (modules, migrations SQL, audit, événements)            |
| `services/lab-bridge`                                                 | Pont entre les automates de laboratoire et l'API                         |
| `apps/portal`                                                         | Portail du personnel et espace patient                                   |
| `packages/events`                                                     | Schémas des événements entre modules                                     |
| `packages/i18n`                                                       | Textes FR et AR (jamais de texte en dur dans le code)                    |
| `packages/design-system`                                              | Règles et valeurs visuelles                                              |
| `infra`, `deploy`                                                     | Nginx, Keycloak, supervision, sauvegarde, Supabase, Fly.io               |
| `tools/dev-stack`                                                     | Pile locale et parcours de bout en bout                                  |
| `tools/backup`                                                        | Sauvegarde, restauration et exercices                                    |
| `tools/seed`                                                          | Générateur de données fictives, reproductible                            |
| `tools/repo-check`                                                    | Refuse les secrets, les liens morts et un `.env.example` incomplet       |
| `tools/test-runner`                                                   | Lance les tests, avec un PostgreSQL temporaire au besoin                 |
| `tools/load`                                                          | Essai de charge : 200 000 patients fictifs, 100 postes, base jetable     |
| `docs`                                                                | Versions, décisions (ADR), procédures, audit, questions ouvertes         |
| `services/notifications`, `services/reporting`, `apps/patient-portal` | Emplacements réservés, sans code (fonctions dans l'API et `apps/portal`) |

## Règles de travail

Reprises du plan, section 2 : code et commits en anglais, interface en français et en arabe, une branche par ticket,
aucune fusion sans relecture et sans tests verts, aucun secret dans le dépôt (`.env.example` ne contient que des noms et des valeurs par défaut).

Les valeurs cliniques (doses, seuils, plages) sont des exemples tant qu'un référent médical ne les a pas validées
(étiquette `A-VALIDER-MEDECIN`). Les questions ouvertes sont dans [`docs/questions.md`](docs/questions.md).

## Tester en ligne

[Ouvrir dans GitHub Codespaces](https://codespaces.new/wilsan007/CHU-DJIBOUTI) : toute l'application démarre avec des données fictives, voir [docs/runbooks/recette-en-ligne.md](docs/runbooks/recette-en-ligne.md).
