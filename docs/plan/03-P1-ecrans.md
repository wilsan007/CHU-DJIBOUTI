# P1 : écrans manquants pour des fonctions déjà dans l'API

L'API de ces fonctions existe et elle est testée. Le travail est surtout dans le portail. Pour chaque ticket : relisez le
schéma `zod` de la route avant d'écrire le formulaire, suivez le modèle d'écran de [`01-modeles.md`](01-modeles.md), section 6,
et ajoutez un scénario navigateur.

## P1-01 : patient sans identité et âge estimé (accueil)

**Fichier** : `apps/portal/src/screens/Reception.tsx`. **Droits** : `patient:create`, `patient:link-provisional`.

| Action             | Route                            | Corps                                    |
| ------------------ | -------------------------------- | ---------------------------------------- |
| Dossier provisoire | `POST /api/patients/provisional` | `{ sex?, estimatedAge?, note? }`         |
| Rattacher          | `POST /api/patients/:ref/link`   | `{ patientId }`                          |
| Âge estimé         | `POST /api/patients`             | `estimatedAge` à la place de `birthDate` |

1. Bouton « Patient non identifié » à côté de « Nouveau patient » : trois champs facultatifs, puis l'admission s'ouvre directement.
2. Sur un dossier provisoire, un bandeau « Identité à confirmer » et un bouton « Rattacher à un dossier ».
3. Le rattachement cherche le vrai dossier, montre les deux identités côte à côte et demande confirmation : il est définitif.
4. Dans la création, un choix « date de naissance » ou « âge estimé ». Un seul des deux part à l'API.

**Tests navigateur** : patient inconnu admis aux urgences, puis rattaché ; l'historique du vrai dossier montre la consultation.
**Acceptation** : un patient inconscient est admis en moins de cinq actions.

## P1-02 : rendez-vous et liste d'attente

**Écran** : `Appointments.tsx`, identifiant `appointments`, droit `appointment:book` (accueil et médecin).

| Action     | Route                                             | Corps                                                              |
| ---------- | ------------------------------------------------- | ------------------------------------------------------------------ |
| Praticiens | `GET /api/schedule/practitioners?department=`     |                                                                    |
| Créneaux   | `GET /api/schedule/practitioners/:id/slots?date=` |                                                                    |
| Liste      | `GET /api/appointments`                           | filtres : voir `appointments/routes.ts`                            |
| Réserver   | `POST /api/appointments`                          | `{ patientId, practitionerId, startsAt, reason }`                  |
| Annuler    | `POST /api/appointments/:id/cancel`               | `{ reason }`                                                       |
| Déplacer   | `POST /api/appointments/:id/reschedule`           | `{ startsAt }`                                                     |
| Attendre   | `POST /api/waitlist`                              | `{ patientId, departmentCode, practitionerId?, earliest, latest }` |
| Accepter   | `POST /api/waitlist/:id/accept`                   |                                                                    |

**Route à créer** : `GET /api/waitlist?department=&status=`, droit `appointment:read`. Service `listWaitlist(db, filter)` dans
`appointments/service.ts` : statuts `waiting` et `offered` par défaut, du plus ancien au plus récent, 200 au plus, noms par
`patientSummaries`. Une offre dont `offered_slot` est passé est renvoyée avec `expired: true`.

**Écran**, trois onglets :

1. **Jour** : service, praticien, date ; grille des créneaux libres, pris, absents. Un clic sur un créneau libre ouvre la réservation.
2. **Rendez-vous** : liste avec Déplacer et Annuler (motif obligatoire, confirmation).
3. **Attente** : inscription, offres en cours, Accepter.

Erreurs à traiter à l'écran : créneau pris entre-temps (recharger la grille, garder le patient choisi) et praticien absent.

**Tests d'API** : liste filtrée par service ; offre expirée ; 403 pour `cashier`. **Navigateur** : réserver, déplacer, annuler, puis vérifier
que le créneau libéré est proposé au premier de la liste.

## P1-03 : agendas des praticiens (administration)

**Pourquoi en premier** : sans agenda, ni l'accueil ni le portail patient n'ont de créneau. À livrer **avant ou avec** P1-02.

**Écran** : `Schedules.tsx`, identifiant `schedules`, droit `schedule:manage`.

| Action    | Route                                              | Corps                                               |
| --------- | -------------------------------------------------- | --------------------------------------------------- |
| Praticien | `PUT /api/schedule/practitioners/:id`              | `{ displayName, departmentCode, active }`           |
| Semaine   | `PUT /api/schedule/practitioners/:id/availability` | `{ rules: [{ weekday, start, end, slotMinutes }] }` |
| Absence   | `POST /api/schedule/practitioners/:id/absences`    | `{ from, to, reason }`                              |

- `:id` est l'identifiant du compte de connexion du médecin. Proposez la liste de `/api/admin/users` filtrée sur le rôle `doctor`,
  si `can("admin:manage")`. Ne faites pas taper un identifiant.
- `weekday` va de 1 (lundi) à 7 (dimanche). La semaine s'affiche en commençant par le dimanche, jour ouvré à Djibouti.
- `PUT availability` **remplace** toute la semaine : chargez l'existant avant d'éditer. Aucune route ne lit les règles aujourd'hui : créez `GET /api/schedule/practitioners/:id/availability`, droit `appointment:read`.
- Avant d'enregistrer une absence, affichez les rendez-vous déjà pris sur la période : ils ne sont pas annulés automatiquement.

**Tests** : la route de lecture rend ce que `PUT` a enregistré ; 403 pour `doctor` et `reception` en écriture.

## P1-04 : file d'attente et écran d'appel

**Accueil** : onglet « File d'attente » dans `Reception.tsx`, droit `queue:manage`. Choix du service avec `DepartmentPicker`, liste
de `/api/queue?department=`, boutons Appeler (`/call`) et Parti sans soins (`/left`, avec confirmation).

**Écran d'appel** : `apps/portal/src/screens/QueueDisplay.tsx`, ouvert par `?affichage=URG`. Il montre `/api/queue/display` en
plein écran, actualisé toutes les 5 secondes : tickets appelés en très grand, cinq suivants en dessous, français et arabe ensemble.

- **Jamais de nom de patient** : la route ne renvoie que des numéros. N'appelez pas `/api/queue`.
- Pas de son automatique. Contraste renforcé, lisible à 5 mètres. L'heure de la dernière mise à jour est visible ; après 30 secondes
  sans réponse, l'écran affiche « Affichage interrompu » au lieu d'un vieux numéro.

**Tests** : navigateur, l'écran d'appel ne contient aucun nom présent dans la file.

## P1-05 : doublons, import et préférences (administration et accueil)

| Action              | Route                                                         | Droit            |
| ------------------- | ------------------------------------------------------------- | ---------------- |
| Fusionner           | `POST /api/patients/merge` `{ survivorId, mergedId, reason }` | `patient:merge`  |
| Importer            | `POST /api/patients/import` (CSV), puis `?apply=true`         | `patient:import` |
| Refuser les rappels | `PUT /api/patients/:ref/preferences` `{ reminderOptOut }`     | `patient:create` |

**Écran** `Patients.tsx`, identifiant `patients`, droit `patient:merge`, deux onglets.

- **Fusion** : deux recherches, comparaison ligne par ligne, choix du dossier conservé, motif, confirmation avec les deux numéros. L'ancien
  numéro reste valable : dites-le.
- **Import** : le fichier part d'abord en **essai**. L'écran affiche les lignes acceptées, invalides et en doublon possible. Le bouton
  « Importer » n'est actif qu'après un essai du même contenu.

La case « Ne pas envoyer de rappel » va dans la fiche patient de l'accueil.

**Tests** : navigateur, l'essai n'écrit rien (nombre de patients identique), la fusion redirige l'ancien numéro.

**Ajouts faits** : liste des dossiers qui se ressemblent (`GET /api/patients/duplicates`), décision « deux personnes »
(`POST /api/patients/distinct`), comparaison (`GET /api/patients/compare`), correction motivée de l'identité
(`PUT /api/patients/:ref`, droit `patient:correct`), fichiers d'un tableur français. Migration 0061.

## P1-06 : compléments de la consultation

Dans `Consultation.tsx` et `Record.tsx` (P0-06). Chaque ligne peut être une demande de fusion séparée.

| Ajout                | Route                                                                 | Détail                                                               |
| -------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Pièces jointes       | `POST /api/consultations/:id/attachments`, `GET /api/attachments/:id` | PNG, JPEG, PDF ; 5 Mo ; ouverture comme `openImage` de `Imaging.tsx` |
| Compte rendu         | `GET /api/consultations/:id/report`                                   | aperçu et impression, seulement après clôture                        |
| Renouveler           | `POST /api/prescriptions/:id/renew` `{ consultationId, overrides }`   | dans une consultation ouverte                                        |
| Réviser              | `POST /api/prescriptions/:id/revise` `{ lines, overrides, reason }`   | ordonnance non encore délivrée                                       |
| Annuler une allergie | `POST /api/allergies/:id/void`                                        | confirmation ; l'audit garde la trace                                |

**Fait** (migration `0054_attachment_details.sql`) : pièces jointes et compte rendu. Ajouts à la fiche : titre de la pièce, doublon
refusé (409 `already_attached`), retrait motivé `POST /api/attachments/:id/void`, documents de toutes les consultations
`GET /api/patients/:id/documents`, traitement prescrit et pièces jointes dans le compte rendu. Composants dans `Documents.tsx`.
Puis (migration `0055_cancel_reasons.sql`) renouveler, réviser et retirer une allergie. Ajouts à la fiche : annuler une ordonnance
`POST /api/prescriptions/:id/cancel` `{ reason }`, ordonnances du patient `GET /api/patients/:id/prescriptions`, classes d'allergie
`GET /api/catalog/allergy-classes`, motif exigé pour retirer une allergie, choix de la voie. Composants dans `Prescriptions.tsx` et
`AllergyTools.tsx`.

`renew` et `revise` peuvent répondre 409 `alerts_require_justification` : réutilisez le bloc de justification de `Prescription`, sans le
recopier.

**Tests** : navigateur, renouvellement d'une ordonnance qui déclenche une alerte d'allergie ; l'envoi reste impossible sans justification.

## P1-07 : compléments des catalogues

**Fait.** Écrans dans `CatalogSettings.tsx`. En plus du tableau : retrait d'une interaction (`DELETE /api/catalog/interactions/:id`) et d'une
posologie (`DELETE /api/catalog/drugs/:code/standard-dosages/:id`), modèle retiré ou remis (`active`, `?all=true`). Migration 0062.

Dans `Catalog.tsx`, droit `catalog:manage` (les lits demandent `admin:manage`).

| Onglet                  | Lecture                                         | Écriture                                              |
| ----------------------- | ----------------------------------------------- | ----------------------------------------------------- |
| Lits                    | `GET /api/beds`                                 | `POST /api/beds`, `PUT /api/beds/:code` (**à créer**) |
| Modèles de consultation | `GET /api/clinical/templates`                   | `PUT /api/clinical/templates`                         |
| Interactions            | `GET /api/catalog/interactions` (**à créer**)   | `PUT /api/catalog/interactions`                       |
| Posologies              | `GET /api/catalog/drugs/:code/standard-dosages` | `POST` sur la même adresse                            |
| Seuils des constantes   | `GET /api/catalog/vital-limits`                 | `PUT /api/catalog/vital-limits/:kind` (**à créer**)   |

**`PUT /api/beds/:code`** `{ ward?, label?, active? }`. Désactiver un lit occupé : 409 `bed_occupied`. Verrouillez la ligne (`for update`).
Audit `hosp.bed.update` avec les valeurs avant et après.

`GET /api/clinical/templates` exige `clinical:read`, que l'administrateur n'a pas. Acceptez les deux droits avec
`requireAnyPermission("clinical:read", "catalog:manage")` : un modèle ne contient aucune donnée de patient.

**`PUT /api/catalog/vital-limits/:kind`** `{ hardMin, hardMax, warnMin, warnMax, validatedBy, validatedOn }`. Refus 400 si l'ordre
`hardMin <= warnMin < warnMax <= hardMax` n'est pas respecté. Migration `0062_vital_limits_write.sql` : `grant update on
catalog.vital_limits to chu_app;` et la colonne `validated_on date` si elle n'existe pas. Le type `kind` ne se crée pas à l'écran.

**Tests** : lit occupé non désactivable ; ordre des seuils ; 403 hors administration ; un seuil non validé s'affiche comme tel.

## P1-08 : laboratoire, qualité et automates

Dans `Lab.tsx`.

| Onglet           | Routes                                                                                       | Droit           |
| ---------------- | -------------------------------------------------------------------------------------------- | --------------- |
| Contrôle qualité | `GET /api/lab/qc/status`, `GET /api/lab/qc/series?testCode=&level=`, `POST /api/lab/qc/runs` | `lab:write`     |
| Cibles           | `PUT /api/lab/qc/targets`                                                                    | `lab:configure` |
| Réglages         | `PUT /api/lab/settings`                                                                      | `lab:configure` |
| Automates        | `PUT /api/lab/analyzers/:analyzer/mappings`                                                  | `lab:configure` |
| Compte rendu     | `GET /api/lab/requests/:id/report`                                                           | voir la route   |

- Le graphique de contrôle (Levey-Jennings) utilise `apps/portal/src/charts.tsx` : moyenne et lignes à 1, 2 et 3 écarts types. Un tableau
  donne les mêmes valeurs pour les lecteurs d'écran.
- Les lectures des réglages et des correspondances n'existent pas : créez `GET /api/lab/settings` et
  `GET /api/lab/analyzers/:analyzer/mappings`, droit `lab:configure`.

**Tests** : une valeur hors cible apparaît comme rejetée ; un technicien ne modifie pas les cibles.

## P1-09 : caisse, devis et rapports

| Ajout               | Écran                            | Route                                                         |
| ------------------- | -------------------------------- | ------------------------------------------------------------- |
| Devis imprimable    | `Reception.tsx`                  | `POST /api/billing/quotes` `{ payerCode, items }`             |
| Duplicata de reçu   | `Cashier.tsx`                    | `GET /api/billing/invoices/:id/receipt`                       |
| Rapport de recettes | `Direction.tsx` et `Cashier.tsx` | `GET /api/billing/reports/revenue?from=&to=&groupBy=&format=` |
| Suivi d'une demande | `Cashier.tsx`                    | `GET /api/service-orders`, `/:id/trace`, `/:id/voucher`       |

- Le duplicata porte la mention « DUPLICATA ». Le devis porte « Ce devis n'est pas une facture ».
- L'export CSV exige le jeton : ne faites pas un simple lien. Lisez la réponse, créez un `Blob`, puis `URL.createObjectURL` et
  `URL.revokeObjectURL`.
- `api()` lit du JSON : ajoutez une fonction `apiText()` dans `api.ts`, sans dupliquer la gestion des erreurs.

**Tests** : navigateur, le total du rapport du jour est égal à la somme des reçus du scénario.

## P1-10 : stocks, commandes et inventaire

Dans `Stock.tsx`, droit `stock:manage`.

| Onglet      | Routes                                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| Commandes   | `GET` et `POST /api/stock/orders`, `GET /api/stock/orders/:id`, réception par `POST /api/stock/receipts` avec `orderId` |
| Inventaire  | `POST /api/stock/inventory` `{ depot, counts, reason?, apply }`                                                         |
| Traçabilité | `GET /api/stock/lots/:id/patients`                                                                                      |
| Dépôts      | `POST /api/stock/depots`                                                                                                |

- **Inventaire en deux temps** : `apply: false` calcule les écarts ; l'écran les montre ; puis `apply: true` avec un motif d'au moins 5 caractères.
  Pendant le comptage, n'affichez pas la quantité théorique : elle influence la personne qui compte.
- **Rappel de lot** : liste des patients servis, imprimable. L'accès est tracé. Si le magasinier n'a pas le droit de lire des patients, il voit le
  nombre seulement.

**Tests** : navigateur, commande, réception partielle, inventaire avec écart, puis niveau de stock corrigé.
