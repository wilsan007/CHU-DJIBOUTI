# Keycloak

Export JSON du domaine `chu` : rôles des agents, clients et comptes de service. Les droits de chaque rôle sont dans
`services/api/src/auth/permissions.ts`.

`realm-chu.json` est le domaine de **développement** : il contient les comptes `dev-*` et le client `chu-dev-cli`. Ne l'importez jamais en production :
`tools/security` en tire le domaine de production, pose la double authentification et contrôle le résultat
([mode d'emploi](../../docs/runbooks/securite.md)).
