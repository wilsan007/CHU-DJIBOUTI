# Portail du personnel

React, Vite, connexion unique par Keycloak (code d'autorisation avec PKCE), français et arabe (de droite à gauche).
Les écrans affichés dépendent des droits de la personne (`GET /api/me`). Écrans actuels :

| Écran            | Rôle                                      | Ce qu'il permet                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Réception        | réception                                 | recherche, création avec alerte de doublon, admission                                                                                                                                                                                                                                                                                                                            |
| Caisse           | caissier                                  | factures à encaisser, remise (plafond de la caisse, direction au-delà), encaissement                                                                                                                                                                                                                                                                                             |
| Médecin          | médecin                                   | file d'attente ; dossier (allergies) ; consultation (brouillon avec contrôle de modification simultanée, constantes avec confirmation des valeurs inhabituelles, diagnostics CIM-10) ; ordonnance avec alertes d'allergie et d'interaction à justifier par écrit ; demande de prestations payées à la caisse d'abord ; résultats validés ; valeurs critiques à accuser ; clôture |
| Laboratoire      | technicien, biologiste                    | demandes à prélever (scan de la carte du patient, étiquette), réception par scan, rejet avec motif, saisie des résultats avec drapeaux, validation technique puis biologique                                                                                                                                                                                                     |
| Pharmacie        | pharmacien                                | ordonnances à servir (allergies et justifications visibles), vérification du code de l'ordonnance, délivrance totale ou partielle, stock par lot, alertes de rupture et de péremption                                                                                                                                                                                            |
| Stocks           | magasinier, pharmacien                    | niveaux et alertes par dépôt, réception avec lot et péremption, transferts entre dépôts, recettes d'actes (ce que chaque acte consomme), manques à régulariser, articles (import CSV)                                                                                                                                                                                            |
| Matériel utilisé | médecin, infirmier, laboratoire, imagerie | utilisation de matériel hors acte, avec motif et patient                                                                                                                                                                                                                                                                                                                         |
| Personnel        | ressources humaines                       | fiches d'agents, diplômes et licences, planning de garde (refus de chevauchement, de repos insuffisant, de licence), congés à décider, licences à renouveler, situation et rattachement du compte                                                                                                                                                                                |
| Mon espace       | tout agent                                | ma fiche, mes gardes, mes congés et ma demande de congé                                                                                                                                                                                                                                                                                                                          |
| Hospitalisation  | médecin, infirmier                        | liste des séjours, plan des lits, nouveau séjour (forfait première nuit + acte initial payés d'abord), admission au lit après paiement, soins courants, acte lourd payé à part, ordre de sortie, facture finale, sortie                                                                                                                                                          |
| Imagerie         | technicien d'imagerie                     | examens payés à réaliser, programmation, réalisation, images téléversées, compte rendu                                                                                                                                                                                                                                                                                           |
| Direction        | direction                                 | tableau de bord de chiffres agrégés (activité, recettes, stocks, attente, hospitalisation, personnel) et évolution sur 14 jours, sans aucune donnée de patient                                                                                                                                                                                                                   |
| Comptes          | administrateur                            | comptes connus, désactivation avec motif (accès coupé partout), réactivation, changement de rôle, création d'un compte Keycloak                                                                                                                                                                                                                                                  |

Les textes viennent de `packages/i18n` (aucun texte en dur ; clé absente = la clé s'affiche). Français et arabe de droite à gauche.
Thèmes, composants, palette de commandes (Ctrl/⌘ K) et règles d'usage : [docs/ux/design-system.md](../../docs/ux/design-system.md).

## Lancer la pile de développement

```bash
KEYCLOAK_HOME=/chemin/keycloak-26.8.1 tools/dev-stack/stack.sh start   # PostgreSQL (Docker), Keycloak, API, portail
tools/dev-stack/stack.sh stop
```

Le portail écoute sur `http://localhost:8080` et relaie `/api` vers l'API (comme le fera Nginx). Les mots de passe des
comptes `dev-*` sont tirés au hasard et écrits dans `/tmp/chu-dev-stack/dev_password` (hors dépôt).

## Tests de bout en bout (vrai navigateur)

```bash
export CHU_DEV_USER_PASSWORD="$(cat /tmp/chu-dev-stack/dev_password)"
node apps/portal/e2e/smoke.mjs          # réception, caisse, médecin, ticket du laboratoire après paiement, arabe
node apps/portal/e2e/lab-pharmacy.mjs   # laboratoire (identité, réception, résultats, validations) et pharmacie
node apps/portal/e2e/consultation.mjs   # consultation, ordonnance avec alerte, valeur critique, clôture
node apps/portal/e2e/stock.mjs          # stocks, recettes, consommation automatique, manque, matériel utilisé
node apps/portal/e2e/staff.mjs          # personnel : fiche, licence, planning, congé, suspension
node apps/portal/e2e/hosp-imaging.mjs   # hospitalisation (forfait, lit, soins, sortie) et imagerie (examen, image, compte rendu)
apps/portal/e2e/run-all.sh [groupe]       # tout rejouer, ou un groupe (lit les secrets de la pile de test)
node apps/portal/e2e/interface.mjs      # palette, raccourcis, thème, session expirée sans perte, coupure réseau, espace patient simulé
node apps/portal/e2e/coupure.mjs        # serveur arrêté, muet, poste débranché : reprise sans rechargement (CHU_API_CONTROL=<script> pour un vrai arrêt)
node apps/portal/e2e/responsive.mjs     # 320 à 1920 px, téléphone couché, zoom 200 %, texte 150 % ; français et arabe (ONLY=dev-doctor, SIZES=320,768, LANGS=fr, SHOTS_DIR=…)
node apps/portal/e2e/pacs.mjs           # imagerie DICOM avec un vrai Orthanc (voir infra/orthanc/README.md pour les variables)
node apps/portal/e2e/lab-bridge.mjs     # automates ASTM/HL7 simulés → pont → API
node apps/portal/e2e/patient-portal.mjs   # espace patient /patient : code SMS, rendez-vous, résultats, factures (variables en tête du script)
node apps/portal/e2e/caisse-qr.mjs        # carte et étiquette : QR photographié et décodé ; avoir et clôture de caisse
node apps/portal/e2e/import-patients.mjs  # reprise de patients depuis le jeu fictif (essai, application, rejeu)
node apps/portal/e2e/audit-ui.mjs         # accessibilité, erreurs, cibles tactiles : tous rôles, 4 modes
node apps/portal/e2e/click-all.mjs        # clique tous les boutons activés de tous les rôles
node apps/portal/e2e/parcours-complet.mjs # parcours patient de A à Z, tous rôles (pile lancée avec PORTAL_JWT_SECRET, SMS_GATEWAY_URL=http://127.0.0.1:4599/sms, SMS_GATEWAY_AUTHORIZATION, PORTAL_RESULT_DELAY_HOURS=0)
node apps/portal/e2e/direction-admin.mjs # tableau de bord de direction et administration des comptes
```

Conteneur PostgreSQL d'un autre nom que `chu-pg` : définir `CHU_PG_CONTAINER`.

Chaque script se rejoue sans nettoyage. Ils ne sont pas dans `pnpm run check` : ils demandent la pile complète.

Pile et scénarios en une commande, comme sur GitHub, sans toucher à une démonstration ouverte (navigateur à installer une fois :
`pnpm --filter @chu/portal exec playwright install chromium`) :

```bash
KEYCLOAK_HOME="$(tools/dev-stack/keycloak.sh)" tools/dev-stack/essais.sh soins   # groupes : run-all.sh --groupes
```
