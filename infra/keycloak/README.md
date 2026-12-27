# Keycloak

Phase 1, étape 5.4 : export JSON du domaine `chu` et de ses rôles (reception, doctor, nurse, lab, pharmacy, cashier, direction, admin).

`realm-chu.json` est le domaine de **développement** : il contient les comptes `dev-*` et le client `chu-dev-cli`. Ne l'importez jamais en production :
`tools/security` en tire le domaine de production, pose la double authentification et contrôle le résultat
([mode d'emploi](../../docs/runbooks/securite.md)).
