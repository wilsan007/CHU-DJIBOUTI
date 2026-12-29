# Sécurité : mise en service, contrôle, incidents

Deux règles : **aucun compte d'essai en production**, et **un second facteur** (code sur téléphone) pour `admin`, `direction`, `hr` et `pharmacy`.

## 1. Première installation

1. Fabriquez le domaine Keycloak de production, sans compte `dev-*` ni client `chu-dev-cli`, avec l'adresse du CHU :

   ```bash
   node tools/security/src/cli.ts domaine https://sih.exemple.dj > chu-realm.json
   ```

   Placez ce fichier dans `data/import/` de Keycloak (`start --import-realm`). `CHU_ADMIN_CLIENT_SECRET` et `CHU_LAB_BRIDGE_SECRET` sont lus au démarrage.

2. Depuis le serveur, posez les réglages. La commande se rejoue sans danger : elle ne refait que ce qui manque.

   ```bash
   export KEYCLOAK_URL=http://localhost:8080/auth KEYCLOAK_ADMIN=… KEYCLOAK_ADMIN_PASSWORD=…
   node tools/security/src/cli.ts appliquer
   ```

3. Donnez `CHU_ENV=prod` à l'API. Elle refuse alors de démarrer avec un réglage d'essai (adresse sans https, secret trop court, détails d'erreurs
   ou codes SMS dans le journal), et refuse tout jeton d'un compte `dev-*`, même oublié dans Keycloak.
4. Créez le premier administrateur dans la console de Keycloak, avec le rôle `admin`, puis **un second** : l'un réinitialise le téléphone de l'autre.
5. Protégez aussi le compte administrateur du domaine `master` : console Keycloak, « Manage account », application de codes.

Un Keycloak **déjà en marche** n'importe plus de fichier : passez directement à l'étape 2. `appliquer` **supprime** alors les comptes `dev-*` ;
`--garder-comptes-de-test` les garde (démonstration seulement).

## 2. Contrôle, avant l'ouverture puis chaque mois

```bash
# Sur le serveur : Keycloak
node tools/security/src/cli.ts controler
# Depuis un poste ORDINAIRE du réseau, jamais depuis le serveur : ce qui est visible de l'extérieur
SITE_URL=https://sih.exemple.dj node tools/security/src/cli.ts controler
```

Rien n'est modifié. Un point faux est marqué ✘ et la commande sort en erreur : ne pas ouvrir le service tant qu'il en reste.

## 3. Console d'administration de Keycloak

Nginx ne laisse passer que la connexion des agents. La console et le domaine `master` répondent 404 par l'adresse publique. Pour y accéder, passez par le serveur :

```bash
ssh -L 8081:localhost:8080 administrateur@serveur
```

Avec `--hostname=https://…/auth`, ajoutez à Keycloak `--hostname-admin=http://localhost:8081/auth`, puis ouvrez cette adresse sur le poste.

## 4. Téléphone perdu, changé ou volé

1. **Vérifiez l'identité** de la personne, de vive voix. C'est le point faible : quelqu'un d'autre peut appeler à sa place.
2. Écran « Comptes » : motif, puis « Réinitialiser le téléphone ». Ses sessions sont fermées et le geste est tracé.
3. À la connexion suivante, elle donne son mot de passe et enregistre le nouveau téléphone. **Volé** : changez aussi le mot de passe.

Pour son propre téléphone, un administrateur demande à un autre administrateur.

## 5. Compte compromis, ou alerte « accès abusif »

1. « Comptes » : **désactiver**. L'accès est coupé à la requête suivante, même avec une session ouverte.
2. Notez l'heure. Écran « Journal d'audit » : choisissez la période et la personne pour voir ce que le compte a fait. À défaut, dans la base
   (lecture seule) :

   ```sql
   select at, action, entity_type, patient_id from audit.log
    where actor_id = '<identifiant du compte>' and at > now() - interval '7 days' order by at;
   ```

3. Prévenez la direction. Elle décide de l'information des patients concernés.
4. Mot de passe et téléphone neufs avant toute réactivation. Si un secret du serveur a pu être lu : [rotation des secrets](rotation-des-secrets.md).

## 6. Lectures inhabituelles

- Toutes les 5 minutes (`SECURITY_SCAN_INTERVAL_MS`), l'API compte les dossiers différents ouverts par chaque agent, en une heure et en 24 heures.
  Au-delà des limites, une alerte s'ouvre dans l'écran « Sécurité ». **Personne n'est bloqué.**
- La recherche de patients est limitée par personne et par minute. Au-delà : réponse 429 et attente d'une minute au plus.
- Supervision : `chu_security_alerts_open`, avec l'alerte `LecturesInhabituelles`.
- La limite de recherche est comptée dans la mémoire de l'API : avec deux API en parallèle, elle est doublée.
- Après un classement, le compte repart de zéro. Limites de départ proposées, à fixer par le CHU (Q40).

## Ce que cela ne fait pas

- Le premier téléphone est enregistré par celui qui a le mot de passe temporaire : remettez ce mot de passe **en main propre**.
- Un médecin ouvre toujours tout dossier, avec trace : la restriction attend une décision (D-18).
- L'audit par une personne extérieure reste à faire avant la mise en service.
