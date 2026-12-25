# Base hébergée sur Supabase

Le noyau applicatif garde son API et ses migrations : Supabase fournit le serveur PostgreSQL. Les tables sont dans la base
`postgres` du projet, un schéma par module (`identity`, `billing`, `lab`…). Dans l'éditeur de tables de Supabase, choisir le
schéma en haut à gauche : `public` ne contient que `schema_migrations`.

**Données** : uniquement des données **fictives** tant que la direction et le cadre légal n'ont pas tranché l'hébergement hors
de Djibouti.

## Connexions

| Variable                | Rôle           | Port du pooler      | Usage                                    |
| ----------------------- | -------------- | ------------------- | ---------------------------------------- |
| `DATABASE_URL`          | `chu_app`      | 6543 (transaction)  | l'API ; droits limités                   |
| `DATABASE_MIGRATOR_URL` | `chu_migrator` | 5432 (mode session) | `make migrate` ; propriétaire des tables |

Le verrou de migration tient sur toute la session : ne pas lancer les migrations sur le port 6543. Les connexions sont chiffrées
et le serveur est vérifié avec `infra/supabase/supabase-ca.crt` (certificat public de Supabase). `.env` contient le chemin
absolu de ce fichier : le corriger si le dépôt est déplacé.

## Préparer un projet vierge

```bash
supabase link --project-ref <ref>
supabase db query --linked -f infra/supabase/roles.sql
node infra/supabase/set-passwords.mjs <ref> <hote-du-pooler>
CHU_ALLOW_REMOTE_DB=oui make migrate
```

Sans `CHU_ALLOW_REMOTE_DB=oui`, `make migrate` et `make api` refusent une base distante lancée depuis un poste.

`bootstrap` ne convient pas à Supabase : il suppose un super-utilisateur et crée une base séparée.

## Utiliser Supabase en local

Avec la pile de développement déjà démarrée :

```bash
tools/dev-stack/stack.sh supabase
```

`stack.sh start` utilise toujours la base Docker locale. Les deux bases sont indépendantes : rien n'est synchronisé.

## À savoir

- Les comptes et mots de passe restent dans Keycloak ; `admin.users` n'est que le registre local. `stack.sh start` recrée le
  domaine Keycloak : les comptes `dev-*` changent d'identifiant et réapparaissent en double dans `admin.users`.
- Les schémas de l'application ne sont pas exposés par l'API REST de Supabase. Ne pas les ajouter à « Exposed schemas » :
  les droits sont contrôlés par l'API du CHU.
