# Ce qui a été vérifié, et comment

Chaque ligne indique la preuve obtenue dans l'environnement de travail. « Non vérifié » reste non vérifié.

**Dates** : les preuves du premier tableau ont été enregistrées le **3 novembre 2026** (date donnée par `git log`), sauf « Registre des
patients » (27 décembre 2026) et « Parcours patient de A à Z » (17 novembre 2026). Les nombres (tests, tables, rôles, contrôles) sont ceux
de ce jour-là : le code a grandi depuis. Chaque section suivante porte sa date dans son titre.

| Élément                                                                             | Résultat                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keycloak 26.8.1 réel                                                                | Démarré depuis l'archive officielle (Java 21). `infra/keycloak/realm-chu.json` importé (10 rôles, 11 comptes fictifs). Le jeton de `dev-doctor` porte `iss`, `aud=chu-api` et `realm_access.roles=["doctor"]`, ce que lit `auth/jwt.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Jeton réel accepté par l'API                                                        | 200 avec jeton valide ; 401 sans jeton ; 401 si les rôles du jeton sont modifiés (signature invalide) ; 403 quand le rôle n'a pas le droit (caissier qui crée un patient).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Compose : PostgreSQL, API, Nginx, Prometheus, Grafana                               | `docker compose config` valide. Chaîne complète jeton Keycloak, Nginx, image `chu-api` (construite depuis `services/api/Dockerfile`), PostgreSQL 16.15 : 200. `/metrics` refusé (404) par Nginx.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Bootstrap et migrations                                                             | `bootstrap-cli.ts` et `migrate-cli.ts` exécutés dans l'image sur un PostgreSQL 16.15 officiel : 10 migrations appliquées.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Gestion des comptes (F14)                                                           | Adaptateur Keycloak exécuté contre le vrai Keycloak 26.8.1 : création d'un compte avec un rôle, changement vers un seul autre rôle (l'ancien est retiré), désactivation et réactivation. Le compte de service `chu-admin-api` n'a que les droits de gestion des utilisateurs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Portail du personnel                                                                | Huit scripts dans Chromium contre le vrai Keycloak, l'API et PostgreSQL 16, tous rejoués avec succès sur une pile neuve (`tools/dev-stack/stack.sh`) : `smoke.mjs`, `lab-pharmacy.mjs`, `consultation.mjs`, `stock.mjs` (réception, transfert, recette d'acte, réactifs prélevés à la fin d'une analyse, manque signalé puis régularisé, matériel utilisé par une infirmière retrouvé dans la traçabilité du lot) `staff.mjs` (licence, planning, congé, suspension qui coupe le compte), `hosp-imaging.mjs` (séjour payé d'abord, admission au lit, soin, acte lourd payé à part, facture finale, sortie refusée avant paiement ; examen d'imagerie invisible avant paiement, programmé, réalisé, image PNG, compte rendu) et `direction-admin.mjs` (tuiles égales aux chiffres de l'API, aucun nom de patient, arabe en RTL ; désactivation/réactivation d'un vrai compte Keycloak, changement de rôle, création de compte). `responsive.mjs` (tous les écrans de tous les rôles à 360 px et 768 px, en français et en arabe : aucun défilement horizontal de la page, après correction des tableaux et onglets de Stocks). Le médecin lit les comptes rendus d'imagerie dans le dossier (lecture seule, image ouverte). `run-all.sh` rejoue tout. Un test d'arrêt `stock.mjs` instable a été durci (attente du chargement des lots). Lancés à la main, pas dans `pnpm run check`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Sauvegarde et restauration (`tools/backup`)                                         | `selftest.sh` contre le PostgreSQL de la pile : sauvegarde chiffrée (age, clé publique seule sur le serveur), restauration dans une base vide, mêmes nombres de lignes dans les 89 tables (base restaurée = base d'origine = contenu de la sauvegarde), journal d'audit toujours en ajout seul et droits `chu_app` conservés, fichier altéré / mauvaise clé / base non vide refusés. Ensuite : exercice sur serveur neuf (`drill.sh`, 6 s pour la base de test, API démarrée sur la base restaurée), restauration à un instant précis avec archivage des journaux (`pitr-test.sh`, un `delete` accidentel annulé) et sauvegarde/restauration de la base d'un vrai Keycloak sur PostgreSQL (utilisateur retrouvé, connexion possible). Non fait : durée sur le volume réel, chiffrement des journaux archivés, copie hors site.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Point d'entrée HTTPS (`infra/nginx`)                                                | `selftest.sh` avec un vrai nginx 1.27 dans Docker : 14 contrôles (voir README). Connexion complète du médecin en HTTPS avec parcours de tous ses écrans : aucune violation de la politique CSP. Keycloak servi sous `/auth` derrière le même nginx (`auth-path-test.sh` + `https-auth.mjs`) : connexion, écrans, déconnexion, freinage des tentatives ; deux défauts de configuration trouvés et corrigés. Non fait : certificat réel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Pont d'automates (`services/lab-bridge`)                                            | 12 tests unitaires et `lab-bridge.mjs` contre la vraie API et le vrai Keycloak : automate ASTM et HL7 simulés, résultat sur le bon échantillon (l'autre n'en reçoit pas), coupure de l'API + redémarrage du pont sans perte, valeur critique, échantillon inconnu mis de côté, compte de service limité au rôle `lab`. **Aucun vrai automate essayé** (modèle inconnu).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Imagerie DICOM (`infra/orthanc`, `imaging/pacs.ts`, `dicom.ts`)                     | 6 tests contre un Orthanc simulé (liste de travail écrite puis retirée, accession dès la création, études rattachées, `PatientID` différent signalé et refusé en 409, image d'une autre étude illisible par l'adresse, droits du prescripteur, Orthanc en panne, non configuré → 503) et `pacs.mjs` avec un **vrai Orthanc** : la liste de travail écrite par le noyau est relue par Orthanc via une vraie requête DICOM C-FIND (patient, naissance, sexe, modalité, nom accentué), deux images envoyées comme par un appareil sont rattachées par accession, aperçu réel affiché dans l'écran de l'imagerie et dans le dossier du médecin. **Aucun vrai appareil** (pas de C-STORE réel d'un échographe ou d'une radio) ; aperçus seulement, pas de poste de diagnostic ; stockage d'Orthanc non couvert par la sauvegarde.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Portail patient (`modules/portal`, `/patient`, ADR-0006)                            | 8 tests d'API (réponse identique dossier connu/inconnu, code haché, 5 essais puis code brûlé, limites par patient et par adresse, expiration, jeton falsifié, étanchéité jetons personnel ↔ patient, aucune route ouverte par oubli, annulation du rendez-vous d'un autre refusée, plafond de 3 rendez-vous, annulation trop tardive, résultats après délai, valeur critique retenue, factures des autres invisibles) et `patient-portal.mjs` dans un vrai navigateur : le code passe par la vraie passerelle SMS HTTP du noyau (serveur de test), numéro normalisé +253, mauvais code refusé, rendez-vous pris puis annulé, résultat normal affiché et critique retenu, factures, arabe RTL, téléphone 360 px sans débordement, déconnexion qui révoque la session. **Aucune vraie passerelle SMS** ; modèle « téléphone enregistré = identité » à valider par le CHU.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| QR réels et caisse (`common/qr.ts`, `card-print.ts`, écran de caisse)               | Défaut trouvé en écrivant les guides : les impressions disaient « à encoder en QR » et **aucun QR n'était dessiné** (carte, étiquette, ordonnance) ; l'étiquette insérait en outre des valeurs non échappées. Corrigé : QR vectoriel (SVG, UTF-8, correction M) ; 3 tests décodent le QR avec un vrai lecteur (jsQR) pour la carte, l'échantillon, l'ordonnance et des textes accentués ; `caisse-qr.mjs` dans le navigateur imprime la carte depuis l'accueil, **photographie et décode** le QR de la carte et de l'étiquette, vérifie l'échappement du nom, crée un avoir et clôture la caisse depuis l'écran. **Non vérifié** : lecture avec un vrai lecteur de codes (douchette) sur une étiquette imprimée sur l'imprimante du CHU (taille, contraste), choix de l'imprimante d'étiquettes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Registre des patients (P1-05, `patient-files.ts`, `identity/duplicates.ts`)         | 7 tests d'API (paires proposées et écartées, comparaison sans contenu médical, refus des rappels et téléphone gardés après fusion, mère et enfant refusés, deux séjours en cours refusés, correction motivée avec ancienne valeur, fichier de tableur français) et `patients-doublons.mjs` dans le navigateur (fusion, jumelles, import après essai, rappels, correction, arabe sur téléphone, axe). Défauts trouvés et corrigés : un refus de rappel était perdu après une fusion ; une mère pouvait être fusionnée avec son enfant. **Non essayé** : un vrai registre ancien.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Reprise des patients (`identity/import.ts`, `POST /api/patients/import`)            | 1 test d'API (essai sans écriture, application, rejeu sans doublon, lignes illisibles rendues avec leur numéro de ligne, ressemblance avec un dossier existant **et avec une autre ligne du fichier** rendue pour décision, réservé à l'administrateur, tracé) et `import-patients.mjs` contre la vraie API avec le jeu fictif (60 lignes dont 6 homonymes voulus) : l'essai annonce exactement ce que l'application fait (54 créés / 6 à trancher), le rejeu ne crée rien. Défaut trouvé et corrigé : l'essai ne voyait pas les ressemblances entre lignes du même fichier ; il suit maintenant le même chemin que l'application puis annule. **Non vérifié** : un vrai fichier de l'ancien registre (formats, accents, dates mal écrites), volume réel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Audit des écrans, tous rôles (`audit-ui.mjs`, `click-all.mjs`, `screens-shots.mjs`) | **Audit automatique** : 12 rôles × tous les écrans, onglets, volets et panneaux de détail, en 4 modes (bureau français, bureau arabe RTL, téléphone 360 px, thème sombre) avec axe-core (WCAG 2 A/AA + bonnes pratiques), erreurs de console et de réseau, textes non traduits, cibles tactiles, débordements : **0 constat**. **Clic sur tous les boutons activés** de tous les rôles : 78 boutons, aucune erreur de page, aucune réponse 5xx, toute réponse 4xx expliquée à l'utilisateur. Défauts trouvés et corrigés : case sans étiquette (séjour), appels interdits au rôle infirmier (alertes du laboratoire, résultats, ordonnance), boutons « × » sans nom, tableaux non focalisables au clavier, débordements sur téléphone (transferts, recettes), ordre des titres, **500 au changement de rôle d'un compte supprimé de Keycloak** (message clair maintenant), case « urgence » mal alignée, caisse sans explication quand elle est fermée. Améliorations d'usage : protection contre le double clic (action identique en cours = même requête), barre de progression, confirmation avant les actions graves (désactiver un compte, avoir, clôture de caisse, sortie, clôture de consultation, suspension), défilement vers les messages, lien « aller au contenu », focus à chaque changement d'écran, en-tête fixe, états vides qui disent quoi faire, filtre et total à la caisse, remise repliée, barre compacte sur téléphone, titre de l'onglet par écran. **Limites levées ensuite** : (1) chaque bouton inactif explique pourquoi (composant `Btn` : raison affichée sous le bouton, reliée par `aria-describedby`, 41 boutons convertis, raisons précises par formulaire) et l'audit échoue si un bouton inactif reste muet ; (2) les états normaux « admission sans consultation commencée » et « compte sans fiche du personnel » répondent désormais 204 (réponse vide) au lieu d'un 404 : l'audit ne tolère plus aucune réponse 4xx/5xx. **Reste non vérifiable ici** : lecteur d'écran réel, usage par de vrais agents (tests d'utilisabilité à faire à la formation), vrais téléphones et vraies imprimantes. |
| Passerelle SMS (`common/sms.ts`)                                                    | 5 tests contre une passerelle simulée (numéros de Djibouti, jeton, champs configurables, reprises 5xx, pas de reprise 4xx, numéro jamais en clair dans les erreurs). **Aucune passerelle réelle.** WhatsApp : à venir.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Supervision                                                                         | Prometheus : cibles `api` et `prometheus` à l'état `up`, `chu_api_up = 1`, 3 règles d'alerte chargées. Grafana répond. Tableau de bord ajouté depuis (P8-01, plus bas).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Tests contre un PostgreSQL externe (mode CI)                                        | 132 sur 132 (état du 3 nov. au matin) avec `TEST_DATABASE_ADMIN_URL` vers un conteneur `postgres:16`, comme dans le workflow.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Node 22.23.4 et 26.13.0                                                             | 132 sur 132 (état du 3 nov. au matin) avec chacune (matrice du workflow).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Rendu PDF de l'ordonnance                                                           | Le HTML bilingue est rendu par Chromium (arabe relié et aligné à droite) et converti en PDF. À cet essai, le code de vérification était en texte. L'ordonnance porte un QR depuis le même jour (ligne « QR réels et caisse ») ; **aucun PDF refait avec le QR** n'est noté ici.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Licences                                                                            | Lues dans les artefacts : Keycloak, Prometheus Apache-2.0 ; Nginx BSD-2 ; PostgreSQL (licence PostgreSQL) ; **Grafana AGPL-3.0**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Parcours patient de A à Z (`parcours-complet.mjs`)                                  | **32 étapes réussies** dans le navigateur, 8 rôles enchaînés : accueil (création, doublon, carte QR, admission), caisse (paiement refusé puis encaissé), médecin (allergie, consultation, constantes, diagnostic, ordonnance avec alerte allergie), laboratoire (carte erronée refusée, réception, valeur critique, validation), stocks, pharmacie (délivrance, stock avant/après), imagerie, hospitalisation (lit, soins, sortie refusée avant paiement), direction, espace patient (SMS simulé), puis cohérence (journal d'audit, curseurs d'événements, aucune facture en attente). **Anomalie trouvée et corrigée** : la consultation pouvait démarrer avant paiement ; elle est désormais refusée (409 `consultation_unpaid`, urgences exemptées, réglable par `CONSULTATION_PAYMENT_REQUIRED`). Autres corrections : intégration continue rouge (YAML du workflow Fly invalide), écran d'arrivée de l'imagerie.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## Audit du noyau (24 décembre 2026)

- **Tests** : chaque correction testée l'est dans `services/api/test/regressions.test.ts`, `dispatcher`, `admin`, `pacs` et
  `services/lab-bridge/test/bridge.test.ts`. PostgreSQL 16 dans un conteneur temporaire, Node 24.
- **Parcours de bout en bout** : `tools/dev-stack/e2e.mjs`, 117 étapes sur 117, contre une pile isolée (vrai Keycloak, PostgreSQL 16).
- **Index (`0023_query_indexes.sql`)** : durées mesurées avec `EXPLAIN ANALYZE` avant et après, sur 200 000 lignes fictives par table
  (environ 2,7 ans d'activité à une ligne toutes les 7 minutes) : de 0,8 à 19 ms par recherche avant, moins de 0,1 ms après ; liste des échantillons : 12 ms, puis 0,5 ms.
- **Non vérifié** : la migration 0023 et ce code sur la base Supabase ; les écrans du portail n'ont pas été rejoués par cet audit.

## Phase P9 : examens spécialisés (25 décembre 2026)

- **Tests** : `pnpm run check` vert (format, analyse statique, types, **276 tests sur 276**) sur la base `59c6ced` avec les
  correctifs P0-01 à P0-05, P2-01, P9-01 et P9-02, puis les tickets P9-03 à P9-09.
  - `specialty-forms.test.ts` : moteur, droits, révisions, `result_missing` (409) avant le compte rendu (P9-06).
  - `specialty-form-files.test.ts` : 44 fichiers valides, codes uniques, services et actes présents au catalogue d'exemple ;
    deux chargements successifs laissent la version à 1 (P9-03/P9-04).
  - `specialty-stats.test.ts` : statistiques par service recalculées depuis les tables sources, aucun nom ni identifiant de
    patient, période invalide refusée, accès réservé à `dashboard:read` (P9-08).
  - `clinical.test.ts` : modèles filtrés par service, modèle d'un autre service refusé (`wrong_department`, 400) (P9-07).
  - `portal.test.ts` : seuls les services ouverts en ligne sont proposés ; réserver ailleurs est refusé (`not_bookable`, 400) (P9-05).
- **Navigateur** : `apps/portal/e2e/specialites.mjs` réussi contre une pile isolée (PostgreSQL 16, Keycloak 26.8.1, API,
  portail) : examen des yeux droite/gauche, schéma dentaire, compte rendu d'acte obligatoire (refus API 409 et bouton
  « Terminer » bloqué), compte rendu imprimable en français et en arabe, affichage arabe sur téléphone 360 px sans
  débordement, schéma dentaire resté de gauche à droite en arabe. `responsive.mjs` réussi sur la même pile : tous les
  écrans tiennent sur téléphone (360 px) et tablette (768 px), en français et en arabe.
- **Non vérifié** : validation des 44 formulaires par un médecin référent (D-21, tous livrés non validés).

### Corrections du 25 décembre 2026

Chaque ligne a un test automatique, sauf indication contraire.

| Défaut                                                                | Correction                                                                                | Preuve                                             |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Même numéro d'appel après minuit pour deux patients                   | numéro sauté tant qu'un patient de la veille le porte                                     | `regressions.test.ts`                              |
| Report d'un rendez-vous bloqué par sa propre place                    | place ignorée dans la même transaction                                                    | `appointments.test.ts`                             |
| « Réessayez » alors que l'enregistrement a peut-être abouti           | `outcome_unknown` (503), connexion jetée ; la clé P0-04 empêche le doublon                | `regressions.test.ts` (réponse du serveur simulée) |
| Demandes anciennes du laboratoire et de l'imagerie invisibles         | tout le travail en cours, les plus anciennes d'abord (2 000 au plus, dépassement affiché) | `regressions.test.ts`                              |
| L'administrateur voit quel patient occupe un lit                      | séjour masqué sans `stay:read`                                                            | `hospitalization.test.ts`                          |
| Prestations de pharmacie traitées par le personnel infirmier          | réservées à la pharmacie, qui a l'écran « Prestations »                                   | `orders.test.ts`, navigateur                       |
| Seuils critiques saisis seuls perdus ; code d'analyse existant écrasé | seuils envoyés ; code existant refusé                                                     | navigateur                                         |
| Formulaire validable en un clic au nom de l'administrateur            | nom vide, confirmation, date future refusée                                               | `specialty-forms.test.ts`, navigateur              |
| Limite de 300 inventée pour la fréquence de l'ECG                     | retirée ; un test refuse tout maximum hors d'une échelle définie                          | `specialty-form-files.test.ts`                     |
| Services ouverts en ligne écrits dans le code                         | case par service dans le catalogue (migration 0051)                                       | `portal.test.ts`, navigateur                       |
| `make api` ouvre une base distante sans prévenir                      | refus sans `CHU_ALLOW_REMOTE_DB=oui`                                                      | `migration-target.test.ts` (règle commune)         |
| Client de test Keycloak actif dans l'image publique                   | désactivé à la construction, qui échoue sinon                                             | commande rejouée sous Linux ; image non construite |

### Affichage mobile et tablette joint à P9 (25 décembre 2026)

- `pnpm run check` : **282 tests sur 282**, format, analyse statique, types ; construction du portail.
- `responsive.mjs` : 12 rôles et l'espace patient, de 320 à 1920 px, téléphone couché, zoom à 200 %, texte à 150 %, en français et en
  arabe, écrans P9 compris.
- Rejoués sur la même pile isolée : `parcours-complet`, `patient-portal`, `specialites`, `smoke`, `consultation`, `lab-pharmacy`,
  `stock`, `staff`, `hosp-imaging`, `direction-admin`, `lab-bridge`, `interface`, `caisse-qr`, `audit-ui`, `click-all`.
- **Non rejoués** : `pacs`, `https-auth`, `import-patients`. **Non vérifié** : vrais téléphones et tablettes.

### Maternité, carnet de l'enfant et vaccination, P4-02 à P4-04 (25 décembre 2026)

- Tests de l'API : `maternity.test.ts` et `child-health.test.ts` (cas normaux, refus, jumeaux, mort-né, fusion de dossiers, deux saisies simultanées, stock, droits).
- `maternite-enfant.mjs` : grossesse, travail, jumeaux, prénom, tour de tête, examens, vaccin, réaction, carnet imprimé, réglages ; puis arabe sur téléphone.
- `responsive` (12 rôles et patient, français et arabe), `click-all` (infirmier, médecin, administrateur), `audit-ui` (ces trois rôles dans les 4 modes, les
  autres sur ordinateur en français), et les scénarios `smoke`, `lab-pharmacy`, `consultation`, `stock`, `staff`, `hosp-imaging`, `direction-admin`,
  `lab-bridge`, `interface`, `specialites` rejoués.
- **Non vérifié** : usage par une sage-femme ou un pédiatre, traduction arabe relue, impression sur papier. Calendrier vaccinal, âges des examens et courbes
  de référence : à fournir par le CHU.

### Urgences, rendez-vous, agendas et écran d'appel, P1-01 à P1-04 et P2-07 (26 décembre 2026)

- `pnpm run check` : **323 tests sur 323**, dont `emergency.test.ts` (cas normaux, refus, droits, deux saisies simultanées, annulations).
- `urgences-rendez-vous.mjs` : agenda, absence, rendez-vous pris (créneau perdu entre-temps), reporté, annulé, liste d'attente ; personne
  non identifiée, tri, box, relevé, sept suites possibles, décision annulée, registre ; rattachement d'identité, file, écran d'appel sans nom
  et réseau coupé ; arabe et téléphone.
- `audit-ui` (réception, médecin, infirmier, administrateur : arabe, téléphone et ordinateur), `click-all` (mêmes rôles), `responsive`, et
  `smoke`, `consultation`, `lab-pharmacy`, `stock`, `staff`, `hosp-imaging`, `direction-admin`, `lab-bridge`, `interface`, `caisse-qr`,
  `specialites`, `maternite-enfant` rejoués.
- **Non rejoué** : `patient-portal` (demande une passerelle SMS factice), `pacs`, `https-auth`, `import-patients`. **Non vérifié** : usage réel aux
  urgences, traduction arabe relue, écran d'appel sur un grand écran de salle. L'échelle de tri et ses délais restent à fournir (D-03).

### Accès aux résultats d'analyses, D-18 (26 décembre 2026)

- `pnpm run check` : **327 tests sur 327**, dont `lab.test.ts` (prescripteur, équipe en charge et fin de prise en charge, accès d'urgence, refus par rôle).
- `acces-analyses.mjs` : résultat masqué, accès d'urgence motivé, arabe sur téléphone, alerte critique de l'infirmier.
- Rejoués sur une pile isolée : `smoke`, `lab-pharmacy`, `consultation`, `stock`, `staff`, `hosp-imaging`, `direction-admin`, `lab-bridge`,
  `interface`, `responsive`, `audit-ui`, `click-all`, `specialites`, `maternite-enfant`, `urgences-rendez-vous`.
- `urgences-rendez-vous` échoue sur une base neuve : il importe le service `BLOC` par une adresse qui n'existe pas. Il passe une fois ce service créé.
  (Corrigé depuis : le scénario crée ce service lui-même.)
- **Non rejoués** : `parcours-complet`, `patient-portal`, `caisse-qr`, `pacs`, `https-auth`, `import-patients`. **Non vérifié** : traduction arabe relue,
  usage réel par une équipe de garde.
- Après fusion de `main` (ordonnances, allergies, voie d'administration) : **335 tests sur 335** et les 16 scénarios de `run-all.sh` rejoués
  (`audit-ui` et `click-all` pour le médecin et l'infirmier seulement).

### Pièces jointes et compte rendu de consultation, P1-06 en partie (26 décembre 2026)

- Tests de l'API : `clinical.test.ts` (titre, double envoi simultané, retrait motivé, droits, compte rendu archivé inchangé, HTML neutralisé).
- `consultation.mjs` : refus expliqués, ajout, ouverture, photo de plus de 5 Mo réduite, retrait, compte rendu aperçu et imprimé (appel
  d'impression simulé), ajout après clôture, documents retrouvés après la file ; arabe sur téléphone.
- Aperçu du compte rendu et des images essayé avec la politique de sécurité (CSP) de la production.
- **Non vérifié** : impression sur papier, photo prise avec un vrai téléphone, traduction arabe relue.

### Supervision, P8-01 (27 décembre 2026)

- Tests de l'API : `monitoring.test.ts` (aucun identifiant ni nom dans `/metrics`, format, erreur 500 comptée, tâche en échec, base saturée ou perdue,
  sauvegardes, alertes et tableau de bord limités aux mesures qui existent, conduite à tenir et essai pour chaque alerte).
- Réunion avec P8-04 : `chu_security_alerts_open` est gardée, l'alerte `LecturesInhabituelles` a son essai et sa conduite à tenir, et la recherche des
  lectures inhabituelles est suivie comme les autres tâches (`securite`).
- API réelle : base coupée puis rendue (`chu_api_up` passe à 0 en 3 secondes, puis revient), `backup.sh` réussi, non noté et en échec, dans un
  PostgreSQL 16 (chiffrement remplacé par une simple copie pour cet essai).
- **Non vérifié** : `infra/monitoring/selftest.sh` (essai des alertes par `promtool`, chargement par Grafana) n'a pas encore été lancé ; il le sera par
  GitHub à la première demande de fusion. `tools/backup/selftest.sh` n'a pas été relancé. Aucun envoi d'alerte réel (Q38).

### Lecture du journal d'audit, P7-02 (27 décembre 2026)

- Tests de l'API : `audit.test.ts` (refus de tous les rôles sauf `admin` ; 230 lignes à la même heure lues par pages sans trou ni doublon pendant que
  d'autres s'ajoutent ; dossiers fusionnés ; jour de Djibouti ; aucun résultat ni code médical dans l'écran ou le fichier ; formule neutralisée ;
  index contrôlés avec `explain` sur 60 000 lignes ; chaque action du code a son libellé français et arabe).
- Réunion avec P8-04 : les actions de l'écran « Sécurité » ont leur nom dans le journal . Chercher un patient dans le journal ne compte pas
  comme une ouverture de son dossier ici, mais compte dans les alertes de lecture inhabituelle.
- `audit-journal.mjs` : filtres, lecture d'un dossier retrouvée, fichier sans nom, passage par patient, lecture tracée, direction refusée, arabe sur
  téléphone, axe.
- **À décider par le CHU** : qui lit le journal et combien de temps le garder (Q37). **Non vérifié** : volume réel de plusieurs années, arabe relu.

### Repas, P5-06 (28 décembre 2026)

- Tests de l'API : `meals.test.ts` (droits des 15 rôles, deux validations de la même unité, commande en double, deux préparations et deux distributions
  en même temps, changement de lit, sortie, décès signé, jeûne, opération, allergie ou régime après la préparation, plateau refusé ou non remis,
  dossier fusionné ; la cuisine ne reçoit ni nom, ni motif, ni allergie aux médicaments).
- `repas.mjs` : réglages « à valider », régime et allergie triée dans le séjour, commande de l'unité, feuille et étiquettes sans nom, jeûne après la
  préparation, menu, distribution, arabe sur téléphone, axe. `onglets-sejour` ouvre aussi l'onglet « Repas » (médecin, infirmier).
- **Mise en service** : créer le rôle `kitchen` dans le Keycloak déjà installé et l'ajouter aux rôles que le client `chu-web` reçoit, puis saisir les
  repas, les régimes et les aliments dans « Catalogues », onglet « Repas » (Q48).
- **Non vérifié** : impression des étiquettes sur papier, usage par une vraie cuisine, valeurs du CHU (celles des essais sont fictives), arabe relu.

### Événements indésirables et hygiène, P5-02 (27 décembre 2026)

- Tests de l'API : `quality.test.ts` (droits des 14 rôles ; déclaration sans nom cherchée dans **toutes les tables** : aucune trace du compte, clé
  d'idempotence ignorée, trois envois simultanés pour une seule déclaration ; clôture et mesure simultanées ; mesure faite par la personne chargée
  seulement ; écritures figées ; infections et isolements ; fichier et chiffres sans nom).
- `qualite.mjs` : déclarer avec et sans nom, analyser, mesure, clôture bloquée puis acceptée, réponse lue avec le code, infection dans un séjour,
  isolement dans la liste, registre, direction, arabe sur téléphone, axe.
- Réunion avec le nouveau design (27 décembre 2026) : tests de l'API, `parcours-complet`, `qualite`, `ambulances`, `urgences-rendez-vous`, `smoke`,
  `stock`, `staff`, `hosp-imaging`, `biens`, `direction-admin`, `interface`, `responsive` et `audit-ui` (qualité, infirmier). L'isolement s'affiche sur le
  nouveau plan des lits. La fiche porte maintenant le numéro 18.
- Défaut trouvé et corrigé dans l'essai `tools/dev-stack/e2e.mjs` : il envoyait l'infirmier servir les tickets de la pharmacie.
- **Mise en service** : créer le rôle `quality` dans le Keycloak déjà installé et l'ajouter aux rôles que le client `chu-web` reçoit, puis le donner
  à la cellule qualité dans « Comptes ».
- **Limite** : le journal d'accès du serveur web garde l'adresse du poste et l'heure d'une déclaration sans nom (Q36). **Non vérifié** : arabe relu.

### Séances de dialyse et de chimiothérapie, P5-03 (27 décembre 2026)

- Tests de l'API : `sessions.test.ts` (droits de tous les rôles ; dix demandes simultanées du même créneau ; deux démarrages simultanés pour une seule
  séance payée ; semaines alternées ; autre poste choisi si le premier est pris ; séance sans paiement refusée ; urgence vitale ; avoir après le début ;
  absence, retour, début annulé ; panne et changement de poste ; écritures figées ; stock sorti une seule fois par séance ; fichier et chiffres sans nom).
- `seances.mjs` : postes, prescription, placement, refus sans paiement, caisse, installation, surveillance, changement de poste, compte rendu, absence,
  panne, registre, dossier du médecin, direction, arabe sur téléphone, axe.
- Défaut trouvé en relisant les captures et corrigé : dans le dossier du médecin, les séances à venir cachaient les séances passées.
- **Limites** : aucun temps de nettoyage entre deux patients, aucun blocage selon l'isolement (Q39) ; l'application ne prévient pas le patient.
- **À décider par le CHU** : D-13, D-14 et Q39. **Non vérifié** : usage par une vraie équipe, arabe relu.

### Ambulances, P5-07 (27 décembre 2026)

- Tests de l'API : `ambulance.test.ts` (droits des 13 rôles, dix départs simultanés du même véhicule, étapes dans l'ordre, équipage en congé ou déjà
  parti, relève, plusieurs personnes dans une ambulance, transfert demandé puis retiré, journal figé, audit et fichier sans nom ni motif).
- `ambulances.mjs` : véhicules, appel, départ, lieu corrigé, panne en route, arrivée préremplie aux urgences, transfert depuis les urgences, registre,
  direction, arabe sur téléphone, axe.
- Réunion avec le nouveau design (27 décembre 2026) : tests de l'API, `ambulances`, `urgences-rendez-vous`, `smoke`, `biens`, `lits` et `audit-ui`
  (réception) rejoués. La fiche des ambulances porte maintenant le numéro 17.
- **À décider par le CHU** : qui régule, facturation du transport, équipage minimal (Q35). **Non vérifié** : usage par une vraie équipe, arabe relu.

### Matériel biomédical, P5-04 (27 décembre 2026)

- Tests de l'API : `biomedical.test.ts` (droits des 13 rôles, dix signalements simultanés pour une seule intervention, maintenance lancée une seule fois,
  remise en service refusée si une autre panne reste ouverte, import renvoyé sans doublon, journal, écritures figées, direction sans nom).
- `biomedical.mjs` : inventaire, import d'un fichier de tableur ancien, panne signalée, alerte au laboratoire et à l'imagerie, réparation, maintenance,
  réforme, résumé de la direction, arabe sur téléphone, axe.
- **Mise en service** : créer le rôle `biomedical` dans le Keycloak déjà installé et l'ajouter aux rôles que le client `chu-web` reçoit
  (le fichier `realm-chu.json` ne sert qu'à une première installation), puis donner ce rôle aux agents dans « Comptes ».
- **À fournir par le CHU** : l'inventaire réel et les périodicités des fabricants. **Non vérifié** : arabe relu.

### Dettes des sorties impayées, P3-02 (27 décembre 2026)

- Tests de l'API : `debts.test.ts` (sortie impayée puis payée, urgence, séjour en urgence, ancienneté aux bornes, remise, avoir, fusion de dossiers,
  direction sans nom, relevé et fichier tracés, refus par rôle).
- `dettes.mjs` : sortie autorisée par la direction, signal à l'accueil sans montant, relevé, fichier, encaissement, arabe sur téléphone, axe.
- Défaut trouvé et corrigé : la direction avait le droit d'autoriser une sortie impayée, mais aucun écran ne le lui permettait.
- **À décider par le CHU** : qui autorise et comment relancer (Q25), paiement en plusieurs fois (Q8). **Non vérifié** : impression sur papier, arabe relu.

### Créances des organismes, P3-01 (27 décembre 2026)

- Tests de l'API : `claims.test.ts` (créations et versements simultanés, total égal à la somme des lignes, décisions, solde, écriture inverse, avoir avant et
  après l'envoi, ancienneté aux bornes, direction sans nom, bordereau figé en base, refus par rôle).
- `creances.mjs` : du bordereau au règlement, somme rendue, brouillon annulé, fichier et impression, direction en arabe sur téléphone, axe.
- Défaut trouvé par `caisse.mjs` et corrigé avant livraison : le nouvel écran était devenu l'écran d'ouverture de la direction.
- **Non vérifié** : format attendu par chaque organisme et délais de paiement (D-05), impression sur papier, traduction arabe relue.

### Compléments des catalogues, P1-07 (27 décembre 2026)

- Tests de l'API : `catalog-settings.test.ts` (lit occupé, ordre des seuils, effet sur la mesure suivante, retraits et alertes, droits, journal).
- `catalogues.mjs` : les cinq onglets, les refus expliqués, les valeurs relues après enregistrement, arabe sur téléphone, axe.
- Défauts corrigés : une dose de 0,125 devenait 0,13 sans avertir, sur l'ordonnance comme sur la posologie (elle est maintenant refusée) ;
  certaines paires de classes d'interaction étaient refusées par la base à cause de l'ordre alphabétique ; après un enregistrement, un
  formulaire de réglage pouvait remontrer les anciennes valeurs.
- **Non vérifié** : toute valeur médicale (Q12, Q13 : seuils, interactions et posologies restent à fournir), traduction arabe relue.

### Stocks : commandes, inventaire et rappel de lot, P1-10 (26 décembre 2026)

- Tests de l'API : `stock-orders.test.ts` (réception partielle, solde, inventaire refusé si le stock a bougé, rappel, retrait, dépôts, droits).
- `stock-commandes.mjs` : commande depuis les seuils, réception partielle, inventaire avec écart puis stock corrigé, rappel vu par le magasin (nombre) et
  la pharmacie (noms), dépôts, arabe sur téléphone.
- Défaut corrigé : le magasinier recevait les noms des patients servis par un lot, alors qu'il n'a pas le droit de lire des patients.
- **Non vérifié** : impression sur papier, traduction arabe relue, volumes réels d'un inventaire de pharmacie.

### Laboratoire, qualité et automates, P1-08 (26 décembre 2026)

- Tests de l'API : `lab-quality.test.ts` (cibles, rejet et action corrective, changement de lot, niveau retiré, correspondances, journal, réglages, droits).
- `laboratoire.mjs` : contrôle conforme, en alerte puis rejeté, graphique, tableau et clavier, automate, compte rendu, réglages, arabe sur téléphone.
- Défauts trouvés et corrigés : un résultat en texte (« Négatif ») et un nombre à virgule ne s'enregistraient pas à l'écran ; une alerte escaladée au
  biologiste n'était affichée nulle part pour lui.
- **À décider par le CHU** : un contrôle du jour rejeté ou manquant avertit, il ne bloque pas la validation des résultats.
- **Non vérifié** : aucun vrai automate, valeurs réelles des lots de contrôle, impression sur papier, traduction arabe relue.

### Caisse, P1-09 (26 décembre 2026)

- Tests de l'API : `cash-desk.test.ts` (original puis duplicatas numérotés, impressions simultanées, reçu annulé, devis, bon, recherche, fiche
  de clôture, recettes, droits).
- `caisse.mjs` : somme reçue et monnaie, remise en francs, reçu, duplicata, bon, suivi, clôture, devis ; le total du jour est égal à la
  somme des reçus, à l'écran et dans le fichier ; arabe sur téléphone, accessibilité.
- **À décider par le CHU** : un avoir sur une facture payée en espèces n'est pas déduit des espèces attendues à la clôture ; la fiche l'indique.
- **Non vérifié** : impression sur papier, ouverture du fichier dans un tableur, traduction arabe relue.

### Ordonnances et allergies, fin de P1-06 (26 décembre 2026)

- Tests de l'API : `prescriptions.test.ts` (annulation, renouvellement en double, version remplacée, droits, casse de la classe d'allergie) et
  `clinical.test.ts` (retrait motivé d'une allergie).
- `consultation.mjs` : renouvellement bloqué puis justifié, révision, annulation, ordonnance non signée qui bloque la clôture, classe
  inconnue, allergie retirée, ordonnances retrouvées hors consultation ; arabe sur téléphone.
- Défaut trouvé et corrigé : en arabe, « 1 × 3 » s'affichait « 3 × 1 » (écran, ordonnance imprimée, compte rendu) ; écrit en toutes lettres.
- **Non vérifié** : traduction arabe relue par un soignant, impression sur papier.

### Voie d'administration sur l'ordonnance (26 décembre 2026)

- Défaut : l'écran envoyait toujours « voie orale ». Le médecin choisit maintenant la voie de chaque médicament ; elle est imprimée et montrée à la pharmacie.
- `pnpm run check` : **326 tests sur 326**. Navigateur : `consultation`, `lab-pharmacy`, et l'ordonnance en arabe sur téléphone.
- `parcours-complet`, remis à jour, passe jusqu'à l'espace patient, qui demande une passerelle SMS factice. **Non rejoués** : les autres scénarios.
- Les ordonnances signées avant cette correction portent toutes « voie orale » et ne se modifient pas.

### Lits par service, Orthanc et HTTPS (27 décembre 2026)

- **Lits** : `hosp.beds` reçoit l'étage et la chambre (migration `0070_bed_places.sql`, facultatifs). Tests de l'API : plan des lits,
  mêmes totaux au tableau de bord, box des urgences. Navigateur : `lits.mjs` (administrateur, infirmier, direction).
- **Orthanc réel** : `pacs.mjs` rejoué contre `orthancteam/orthanc` (Orthanc 1.13.1) : liste de travail lue par C-FIND, étude rattachée par
  accession, étude d'un autre patient refusée. Les images passent par l'API REST d'Orthanc, pas par un appareil.
- **Défaut corrigé** : quand l'âge est seulement déclaré, l'appareil recevait le 1er juillet comme naissance ; il reçoit maintenant un champ vide.
- **HTTPS** : `https-auth.mjs` rejoué derrière la configuration Nginx de production (`nginx:1.27-alpine`, certificat de test, Keycloak sous
  `/auth`) : connexion, écrans du médecin, déconnexion, aucune violation de la CSP, connexions répétées freinées, TLS 1.1 refusé.
- **Non vérifié** : appareil d'imagerie réel, certificat réel, plan réel des lits du CHU.

### Stock de la pharmacie pendant la prescription (27 décembre 2026)

- Le médecin lit la quantité délivrable sous chaque médicament : recherche, lignes de l'ordonnance, révision et renouvellement. Dépôts de
  pharmacie et lots non périmés seulement. Une rupture ou une lecture impossible n'empêche pas de prescrire.
- `pnpm run test` : **352 tests sur 352**. Navigateur : `consultation`, `lab-pharmacy`, `parcours-complet` ; rendu sombre, téléphone et arabe.

### Réunion avec les stocks, P1-10 (27 décembre 2026)

- `p1/stocks` fusionnée dans le nouveau design : **356 tests sur 356**. Navigateur : `stock-commandes`, `stock`, `lab-pharmacy`, `consultation`,
  `parcours-complet`, `hosp-imaging`, `lits`, `direction-admin`, `caisse`, `smoke`, `interface`, `maternite-enfant`, `staff`, `laboratoire`,
  `specialites`, `acces-analyses`, `urgences-rendez-vous`, `lab-bridge`.
- Pharmacie et magasin : `audit-ui` (4 modes), `responsive` (français, arabe) et `click-all` sans défaut.

### Biens et pannes, et réunion avec `main` (27 décembre 2026)

- Module `assets` (`0042_assets.sql`), écran « Biens et pannes » : mobilier, informatique, véhicules ; panne signalée par tout agent, traitée par le magasin ;
  mise au rebut qui diminue le nombre ; import CSV.
- `main` (PR 13 à 18) intégrée dans le nouveau design. Les **appareils médicaux** restent au module `biomedical` : la famille « appareil » est refusée dans `assets`.
- Les **ambulances** vont au module Ambulances (P5-07) : `assets` refuse un véhicule nommé « ambulance » (saisie, modification, import) et garde les autres.
  Repéré par le nom : une ambulance saisie sous un autre nom n'est pas reconnue.
- `pnpm run test` : **416 tests sur 416**. Navigateur : `biens`, `biomedical`, `catalogues`, `creances`, `dettes`, `patients-doublons`, `import-patients` et 18 autres scénarios.
  `audit-ui` (4 modes) et `responsive` sans défaut pour magasin, biomédical et direction.
- Scénarios ajustés au nouveau design : contraste mesuré après l'animation, lits dépliés par service, ouverture d'un écran par le menu.
- Depuis la réunion : `pacs` avec un vrai Orthanc 1.13.1, `https-auth` derrière la configuration Nginx de production (certificat de test, TLS 1.1 refusé,
  connexions répétées freinées) et `patient-portal`, sans échec ni correction.
- **Non vérifié** : vraie liste des biens du CHU, relecture de l'arabe, appareils d'imagerie et certificat réels.

### Parcours du navigateur sur GitHub, P8-05 (27 décembre 2026)

- `tools/dev-stack/essais.sh`, six groupes rejoués ici sur des piles neuves, deux à la fois : **aucun échec**, de 5 à 10 minutes par groupe. Une
  démonstration ouverte sur le même poste n'a pas été touchée.
- Scénario en échec, scénario oublié et archive Keycloak abîmée : signalés, code de sortie 1. Scripts relus aussi sous Linux (syntaxe, contrôles).
- Playwright est maintenant déclaré dans le projet : avant, les scénarios ne marchaient que sur un poste où il était installé à part.

### Sécurité, P8-04 (27 décembre 2026)

- **Double authentification** sur un vrai Keycloak 26.8.1, dans un vrai navigateur (`double-authentification.mjs`) : téléphone exigé à la première connexion, code faux
  refusé, code demandé à chaque connexion, médecin non concerné, téléphone perdu réinitialisé depuis « Comptes ». L'essai a trouvé un défaut, corrigé et
  désormais contrôlé : le code était demandé deux fois.
- **Répétition d'une installation** : domaine de production importé dans un Keycloak vide, `appliquer`, puis `controler` à travers Nginx en HTTPS. Quinze points en ordre ;
  le seizième (ports internes fermés) a bien signalé un port ouvert sur le poste d'essai par un autre programme.
- **Nginx** : dix-sept adresses internes ou déguisées (`/auth/admin;x/`, `/auth/resources/..%2fadmin/`…) répondent 404. `selftest.sh` s'arrête maintenant sur chaque contrôle faux :
  avant, plusieurs échecs passaient sans message.
- **Écran « Sécurité »** (`securite.mjs`) : limite, recherche en pause, alerte, accès d'urgence, arabe et téléphone, accessibilité automatique.
- **Défaut trouvé à la réception** : sur un réseau lent, une réponse tardive du catalogue remplaçait l'acte ou l'organisme déjà choisi, donc le montant facturé
  (reproduit 22 fois sur 32 avec des réponses retardées en version de développement ; 0 sur 32 après correction). Même protection au devis et aux urgences ; cas ajouté à `smoke.mjs`.
- **Scénario `responsive` corrigé** : il prenait le dernier écran de la barre pour « Comptes » ; « Sécurité » a pris cette place. Il le cherche maintenant par son nom.
- **Non vérifié** : tâche « Dépendances » et Dependabot sur GitHub (actifs après fusion), vrai téléphone, limites sur l'activité réelle du CHU (Q40), audit extérieur, relecture de l'arabe.

### Suivi complet de l'hospitalisé, bloc, stérilisation, rééducation (P2-02 à P2-06, P4-01, P5-05 ; 26 décembre 2026)

- `pnpm run check` : **301 tests sur 301**, format, analyse statique, types ; construction du portail.
- `suivi-hospitalisation.mjs` : tournée, note, prescription, prises, feuille de soins, changement de lit, cycle de stérilisation,
  opération, rééducation, compte rendu et planning, à l'écran. Les quantités sorties du stock sont relues par l'API. Une personne
  en tournée est refusée à l'écran et par la base.
- `onglets-sejour.mjs` : les 8 onglets d'un séjour, médecin et infirmier, ordinateur en français et téléphone (360 px) en arabe.
- Rejoués sur une pile isolée : `hosp-imaging`, `staff`, `responsive` (médecin, infirmier, RH et administrateur ; 360, 390 et
  1280 px), `audit-ui` (12 rôles), `click-all` (12 rôles ; peu de boutons hors médecin, infirmier, RH et administrateur, faute de données).
- **Retouche des écrans (26/12/2026)** : onglets du séjour tous visibles, traitements en cours avant la saisie, feuille de soins
  dans la page, opération en quatre parties, tournée prévue / en cours / à terminer, dates JJ/MM/AAAA, heures sur 24 heures, actes
  signés du nom de l'agent. Rejoués : 301 tests API, `suivi-hospitalisation`, `onglets-sejour`, `staff`, `stock`, `hosp-imaging`,
  `lab-pharmacy`, `audit-ui` (12 rôles), `responsive` (tous les rôles, dont 320 px et texte à 150 %).
- **Non vérifié** : liste de contrôle du bloc (exemple à valider, D-06), lecture par un soignant, relecture de l'arabe.

### Nettoyage de la documentation, P8-08 (28 décembre 2026)

- `pnpm run check:repo` compare maintenant `.env.example` avec les variables lues par les services, les outils, le portail et la pile Compose, et
  refuse tout lien relatif mort dans un fichier Markdown. Essais dans `tools/repo-check/test/rules.test.ts`, dont un sur un dépôt temporaire fautif puis corrigé.
- Les valeurs par défaut écrites dans `.env.example` ont été relues une à une dans le code ; **aucun essai ne les compare**.
- **Non vérifié** : les ancres (`#titre`) des liens, les adresses Internet, et un démarrage de l'API avec un `.env` rempli depuis ce modèle.

### Décès et morgue, P5-01 (28 décembre 2026)

- Tests de l'API : `mortuary.test.ts`, 25 essais (droits de chaque rôle ; séjour, urgences, arrivée décédée, personne inconnue, enfant mort-né ; deux déclarations
  simultanées ; place occupée ; corps remis une seule fois ; médico-légal bloqué ; facture impayée non bloquante ; correction ; annulation qui rouvre le séjour ; fusion ;
  aucun rappel ; accès patient coupé ; chiffres sans nom ; séances de rééducation, opération et rendez-vous annulés, temps des soignants libéré et réutilisé). Tous les tests : 497 sur 497.
- `deces.mjs` : déclaration dans un séjour, lit rendu, mention à l'accueil, corps reçu, remise bloquée puis autorisée, imprimé sans cause, personne inconnue, correction,
  mère décédée et enfant mort-né déclarés depuis la maternité,
  annulation, registre, direction, arabe sur téléphone, axe. `audit-ui`, `responsive` et `click-all` pour le rôle `mortuary`.
  `urgences-rendez-vous.mjs` : décès aux urgences avec le choix médico-légal.
- Défaut trouvé et corrigé : deux déclarations simultanées du même patient se bloquaient l'une l'autre ; la seconde reçoit maintenant un refus clair.
- **Mise en service** : créer le rôle `mortuary` dans le Keycloak déjà installé et l'ajouter aux rôles que le client `chu-web` reçoit, saisir les places, puis faire valider
  le texte imprimé et les vérifications (Q42, Q43).
- **Limites** : une annulation ne rétablit ni les traitements ni les rendez-vous arrêtés ; un compte rendu déjà signé ne se réécrit pas ; une ambulance déjà
  demandée n'est pas annulée. **Non vérifié** :
  impression sur papier ; arabe relu.

### Réanimation, P4-06 (28 décembre 2026)

- API (`icu.test.ts`, 14 essais, valeurs fictives) : bilan exact aux bornes du jour de Djibouti et avec une journée qui commence à une autre heure, volume négatif refusé,
  correction gardée, deux agents à la même heure, retrait simultané d'un dispositif, relève reçue une seule fois, droits de chaque route. Feuille pleine : 18 requêtes SQL, même nombre avec
  plus de 1 400 lignes de chaque sorte.
- Navigateur (`reanimation.mjs`, groupe `soins`) : lit classé en réanimation, entrée et sortie par changement de lit, bilan, correction barrée, ventilation, score saisi, dispositif, relève par
  deux personnes ; 24 heures sans défiler à 820 et 1720 px, défilement dans le cadre à 360 px en arabe. `onglets-sejour.mjs` contrôle aussi le nouvel onglet (accessibilité, débordement).
- **Défauts trouvés et corrigés** : la page débordait de 858 px sur téléphone, et l'heure en cours était en partie cachée en arabe.
- **Non vérifié** : lecture par un soignant de réanimation, liste, bornes et scores (D-10, Q46, Q47), tablette réelle, relecture de l'arabe.

### Banque du sang, P4-05 (28 décembre 2026)

**Livrée éteinte.** Aucun soignant ni responsable de la transfusion n'a encore relu ces règles : ne pas mettre en service avant (D-09, Q44, Q45).

- Tests de l'API : `blood.test.ts`, valeurs médicales fictives. Les **64 combinaisons** ABO et rhésus des globules rouges sont comparées à une table écrite à part,
  dans le code, dans la base et par l'API. Interdits essayés par l'API **et** par une écriture directe dans la base : module éteint, poche non
  qualifiée, périmée, déjà utilisée, prise par un autre, groupe interdit, non confirmé ou discordant, épreuve absente, trop ancienne ou incompatible,
  mauvais patient, même personne deux fois, sortie depuis trop longtemps, don rappelé.
- Demandes au même instant : cinq pour une poche (une seule gagne), deux délivrances, deux secondes vérifications, réaction pendant une délivrance.
- Fusion et rattachement de deux dossiers aux groupes différents refusés ; urgence vitale tracée et comptée pour la direction ; réaction reliée à la
  cellule qualité ; rappel d'un don ; traçabilité dans les deux sens ; droits de chaque rôle sur chaque route.
- `sang.mjs` : tout le parcours à l'écran avec six comptes, mauvaise carte arrêtée, arabe et 360 px, accessibilité automatique. Il éteint le module à la fin.
- Tous les essais de l'API : 498 sur 498. Navigateur, pile neuve : groupe `soins` et les quatre groupes `ecrans`.
- `click-all.mjs` corrigé : après avoir fermé une fenêtre par sa croix, il cliquait dans l'écran d'à côté. Il rouvre maintenant l'écran prévu.
- Défaut trouvé en relisant l'écran : une demande servie en partie restait ouverte pour toujours. Elle peut maintenant être arrêtée.
- **Non vérifié** : règles relues par un médecin, étiquettes réelles et douchette, arabe relu, organisation de nuit avec deux comptes.

### Export FHIR en lecture, P7-03 (28 décembre 2026)

- `fhir.test.ts` (16 tests, patients et valeurs fictifs) : éteint par défaut ; chaque rôle du personnel refusé, ainsi qu'un compte qui a un autre rôle en plus ;
  chaque ressource contrôlée par les schémas zod ; résultat invisible avant la validation biologique ; dossier fusionné ; âge estimé sans fausse date ;
  psychiatrie retenue avec la même réponse qu'une donnée inexistante ; décès jamais dit ; pages sans trou ni doublon ; rien ne sort si la trace échoue.
- **Vrai Keycloak 26.8.1**, domaine livré importé dans une pile neuve : client désactivé (jeton refusé, 401), secret fabriqué par Keycloak ; après activation à la main,
  le jeton ne porte que le rôle `fhir`, lit `/api/fhir/metadata` et une recherche, et reçoit 403 sur la recherche de patients du portail. Un médecin reçoit 403.
- **Non vérifié** : le **validateur officiel de HL7 n'a pas été lancé** (le contrôle est le nôtre, `packages/fhir-types`) ; aucun logiciel partenaire ; restriction par
  adresse dans Nginx ; temps de réponse sur un dossier très chargé ; relecture de l'arabe ; réponses du CHU à Q52 et Q53.

### Fiches papier de secours et ressaisie, P6-08 (28 décembre 2026)

- **Serveur** : `services/api/test/downtime.test.ts`, 12 essais (cas normaux, codes d'erreur, refus par rôle, même ligne ressaisie par deux personnes, deux pannes déclarées ensemble, clôture pendant une ressaisie, heure réelle distincte de l'heure de saisie, fichiers gardés d'avance à jour). Valeurs fictives.
- **Navigateur** : scénario `fiches-secours` (groupe `soins`) : fiches vierges et fiches de l'unité rendues en PDF A4, quatre fichiers enregistrés puis ouverts **sans réseau** et rendus sur une page chacun, panne d'une heure ressaisie (entrée au lit, constantes, prescription, soin, reçu avec écart), reçu manquant signalé, clôture, arabe et 360 px.
- **Impression** : en-têtes répétés et numéro de page vus sur les PDF de Chromium. Firefox et Safari n'impriment pas forcément le numéro de page.
- **Non vérifié** : impression sur une vraie imprimante, relecture de l'arabe par un agent du CHU, exercice réel dans un service, ouverture des fichiers sur les postes du CHU, impression d'une unité pleine.

### Seuils des constantes selon l'âge, P2-09 (28 décembre 2026)

- **API** (`vital-ages.test.ts`) : même pouls accepté chez l'adulte et à confirmer chez le nourrisson ; début compris, fin non comprise ; brouillon, âge estimé : seuils
  généraux ; recouvrement refusé, y compris pour deux saisies simultanées et par la base seule ; âge pris au moment de la mesure.
- **Navigateur** (`seuils-age.mjs`) : réglage, urgences, consultation, retrait, arabe et téléphone, accessibilité automatique.
- **Générateur de patients fictifs corrigé** : il pouvait faire naître un homonyme dans le futur, et `import-patients.mjs` échouait alors, rarement, selon le tirage.
- **Non vérifié** : toute valeur médicale (les essais utilisent des valeurs fictives, Q12) ; l'écran des relevés d'hospitalisation n'existe pas encore sur cette branche, seule
  son API a été essayée ; relecture de l'arabe.

### Sauvegardes complètes, P8-02 (28 décembre 2026)

- **Essai complet** (`full-test.sh`, vrais PostgreSQL 16, Keycloak 26.8.1 et Orthanc jetables, données fictives) : deux nuits, seule la nouvelle image ajoutée ; copie hors site relue ;
  une image, un compte et un patient supprimés, puis retrouvés sur des serveurs neufs. Le compte se connecte avec son mot de passe, l'image est identique octet pour octet.
- **Pannes essayées** : disque hors site débranché, Orthanc arrêté, partie non réglée, clé privée oubliée sur le serveur, fichier abîmé ou copie interrompue.
- **Images** (`images.test.ts`, 7 tests, Orthanc simulé) : reprise après coupure, paquets, altération, mauvaise clé, une seule étude.
- **Défauts trouvés et corrigés** : `restore.sh` échouait sur un serveur neuf si la base citait un compte PostgreSQL absent ; `selftest.sh` taisait une comparaison ratée au lieu d'échouer.
- **Non vérifié** : minuteries `systemd` sur une vraie machine et copie par un vrai SSH (la commande est remplacée par une exécution locale) ; tâche `sauvegardes` sur GitHub (pas encore lancée) ;
  volume réel ; matériel du CHU.

### Pertes de réseau courtes, P6-07 (27 décembre 2026)

- `coupure.mjs`, avec un vrai arrêt puis une vraie relance de l'API : réception (saisie en cours), médecin, infirmier en arabe sur téléphone en sombre.
  Bandeau sur chaque poste, essais espacés, reprise sans rechargement, un seul dossier créé. Aussi : serveur muet, poste débranché, une seule adresse
  en panne (pas de bandeau), espace patient. Accessibilité et débordements contrôlés pendant la panne.
- Base de données seule arrêtée puis relancée : bandeau, puis reprise sans erreur restante.
- Défaut corrigé au passage : des écrans pouvaient annoncer « personne de garde », « aucun créneau » ou « aucun résultat » alors que rien n'avait
  pu être lu, et les gardes d'une autre semaine restaient affichées pendant le chargement.
- Scénarios du navigateur rejoués, sauf ceux qui demandent un matériel ou une pile à part (`pacs`, `https-auth`, `import-patients`, `caisse-qr`, `patient-portal`).
- **Non vérifié** : vrai Wi-Fi de l'hôpital, dizaines de postes qui reviennent ensemble, relecture de l'arabe.

### Performances mesurées, P8-03 (28 décembre 2026)

`tools/load` : 200 000 patients fictifs et leur historique, 120 séjours ouverts, 100 postes qui relisent leurs écrans pendant 60 secondes en HTTP, des relevés et des admissions
en même temps. Même essai, même Mac, avant puis après les corrections ; 2 424 lectures, aucune erreur.

| Mesure                                     |  Avant |  Après |
| ------------------------------------------ | -----: | -----: |
| 95 % des lectures sous                     |  31 ms |  28 ms |
| Lecture la plus lente                      | 316 ms | 154 ms |
| Fiche de séjour (7 demandes), médiane      |  17 ms |   9 ms |
| Fiche de séjour, 95 % sous                 |  43 ms |  15 ms |
| Données envoyées en une minute             |  73 Mo |  36 Mo |
| Lectures « sans changement » (réponse 304) |      0 |  1 902 |

- L'objectif (95 % sous 300 ms) était déjà tenu avant. Une seule mesure de chaque côté : les écarts de quelques millisecondes ne veulent rien dire.
- La file d'attente reste la lecture la plus lourde (100 Ko pour environ 180 patients), car elle change à chaque arrivée. Nginx compresse maintenant les réponses.
- `infra/nginx/selftest.sh` rejoué avec un vrai Nginx, fichiers compressés compris ; réponses 304 et listes compressées lues à travers Nginx avec un compte d'essai.
- Navigateur (`interface.mjs`) : relecture sans changement, onglet caché sans appel, reprise au retour, mention d'une liste pleine.
- **Non vérifié** : serveur et réseau du CHU, vraie répartition des postes, compression sur Fly.io.

### Couverture de tout le projet (29 décembre 2026)

- **97,2 %** des lignes exécutées (79 345 sur 81 671) ; portail 96,4 %, API 98,9 %. Avant réunion avec les lots du 28 décembre : 98,2 %, contre 51,4 % au départ, quand
  le portail n'était pas mesuré.
  Règle de calcul et commandes : [`tests/couverture.md`](tests/couverture.md). 719 tests Node : 718 réussis du premier coup, le dernier
  corrigé puis rejoué seul (le contrôle du dépôt est devenu plus strict).
- Les huit groupes du navigateur ont été joués sur des piles neuves. Deux essais trop fragiles (`smoke`, `cas-gestion`) et un ancien format de date ont été corrigés,
  puis rejoués avec succès.
- **Défaut trouvé et corrigé** : aux stocks, « Réception » et « Transferts » restaient muets quand la liste des dépôts ne se chargeait pas.
- **Reste à couvrir** : `tools/load` (0 %), l'outil de sauvegarde (83 %), des réglages de la réanimation, des repas et du bloc.
- **Non vérifié** : la tâche `couverture` sur GitHub ; les images DICOM sont essayées ici avec des réponses simulées. Une ligne exécutée n'est pas forcément contrôlée.

## Toujours non vérifié

- **Tâche `navigateur` de GitHub Actions** : les six groupes passent sur GitHub (27 décembre 2026, 6 à 10 minutes chacun). L'envoi des journaux et captures après un échec n'y a pas encore servi.
- **Image Keycloak dans Docker** : le service `keycloak` du compose (26.8.1) n'a pas été lancé tel quel. Le déploiement Fly.io utilise une autre version de l'image (26.0).
- **HTTPS de Nginx** : configuration de production essayée avec un certificat de test ; pas avec le certificat réel.
- **Sauvegarde et restauration** : scripts essayés sur la pile de test (voir plus haut) ; jamais sur le volume réel, ni avec une copie hors site.
- **Déploiement Fly.io** : fait une première fois à la main le 4 novembre 2026, avec des données fictives ; corrections et leçons dans
  [`deploy/fly/README.md`](../deploy/fly/README.md) (enregistrées le 5 novembre). **Non vérifié** : le déploiement par GitHub (`deploy-fly.yml`), et la
  version actuelle du code sur Fly.io.
- **Codespaces réel** : préparé, jamais essayé.
- **Sauvegarde et restauration** : essayées sur des serveurs jetables (voir plus haut) ; jamais sur le volume réel, ni avec le matériel et le lieu hors site du CHU.
- **Déploiement Fly.io, Codespaces réel** : préparés mais jamais exécutés (réseau de l'environnement bloqué).
- **Lecteur d'écran réel, imprimantes, lecteurs de codes, automates, appareils DICOM** : non testés avec du matériel réel.
- **Fournisseur SMS** : non choisi, aucun envoi réel (Q10).
- **Seuils de constantes, interactions, posologies standard** : valeurs d'exemple à valider par un référent médical (Q12, Q13) ; non vérifiable techniquement.
- **Charge réelle** sur le matériel du CHU : non mesurée.
