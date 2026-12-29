# Couverture du code par les tests

Un seul chiffre pour **tout le projet** : services, outils et portail, y compris les fichiers qu'aucun test ne charge.

## Mesurer

| But                                                  | Commande                                                 |
| ---------------------------------------------------- | -------------------------------------------------------- |
| Tests Node seuls (le portail compte alors pour zéro) | `make couverture`                                        |
| Tout, navigateur compris                             | `KEYCLOAK_HOME=/chemin/keycloak make couverture`         |
| Relire le dernier relevé                             | `pnpm run coverage:report`                               |
| Lignes jamais exécutées d'un fichier                 | `node tools/coverage/src/cli.ts --manques=screens/Stock` |
| Échouer sous un taux                                 | `node tools/coverage/src/cli.ts --minimum=96`            |

Le rapport par dossier s'affiche ; le détail est dans `coverage/lcov.info`, lisible par la plupart des éditeurs. Le dossier
`coverage/` n'est jamais enregistré dans Git.

## Ce qui est compté

- Une ligne est **couverte** si au moins une partie de cette ligne a été exécutée. Les lignes vides, les commentaires et les
  types ne comptent pas.
- Un fichier jamais chargé compte pour **zéro** : il n'est pas oublié du total.
- Pour le portail, seules comptent les lignes présentes dans le code livré au navigateur.
- Exclus : les tests, les scénarios `apps/portal/e2e`, les fichiers de réglage. Non mesurés : SQL, scripts shell, JSON.

Une ligne couverte a été **exécutée**, pas forcément **vérifiée** : le taux montre ce qu'aucun essai ne touche, il ne prouve pas
que le reste est juste.

## Comment c'est relevé

- **Services et outils** : Node écrit ses compteurs (`NODE_V8_COVERAGE`) dans `coverage/raw`, y compris pour les programmes
  lancés par les tests et pour l'API de la pile d'essai, qui les écrit en s'arrêtant. `pnpm` retire cette variable à ce qu'il lance :
  appeler `node` directement.
- **Portail** : avec `COVERAGE_DIR`, `apps/portal/e2e/lib.mjs` relève les compteurs de Chromium. Ils disparaissent quand une page
  est rechargée ou fermée, et deux fenêtres d'une même page les partagent : `tools/coverage/src/browser.mjs` relève donc toutes les
  pages avant chaque départ.
- **Ne pas modifier le portail pendant un relevé** : les numéros de lignes changent et les relevés précédents deviennent faux.

## Scénarios ajoutés pour la couverture

| Scénario                | Groupe de `run-all.sh` | Contenu                                                                                      |
| ----------------------- | ---------------------- | -------------------------------------------------------------------------------------------- |
| `catalogues-fiches.mjs` | `complements`          | fiches du catalogue créées, corrigées, retirées                                              |
| `cas-gestion.mjs`       | `complements`          | réglages, inventaires, exports, caisse, session renouvelée, images DICOM (réponses simulées) |
| `cas-soins.mjs`         | `complements`          | grossesse, enfant, infections, qualité, ambulance, liste d'attente, urgences                 |
| `pannes.mjs`            | `pannes`               | serveur en panne : chaque écran et chaque bouton de chaque rôle doit le dire                 |

Dans `cas-*.mjs`, les étapes sont indépendantes ; `STEP="caisse" node apps/portal/e2e/cas-gestion.mjs` n'en joue qu'une. Un nouveau
scénario doit être inscrit dans un groupe : `apps/portal/e2e/run-all.sh --verifier` le contrôle.

## Sur GitHub

Chaque groupe du navigateur dépose son relevé ; le travail `couverture` les réunit avec les tests Node et **échoue sous le
minimum** écrit dans `.github/workflows/ci.yml`. Relever ce minimum quand le taux monte, ne pas le baisser pour faire passer un
changement : ajouter l'essai qui manque.
