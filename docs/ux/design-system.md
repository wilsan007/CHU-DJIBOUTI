# Design system « Isobathe »

Une seule idée visuelle : les **isobathes**, lignes de profondeur du golfe de Tadjourah et du lac Assal. Elles marquent la
structure (menu, bandeau du patient, vue de direction) et les écrans vides, jamais les listes ni les formulaires. Tout le
reste est calme : l'attention va au patient et à l'action suivante.

## Où trouver quoi

| Fichier                                   | Contenu                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| `packages/design-system/tokens.css`       | couleurs, polices, espacements, rayons, durées ; thème clair et sombre      |
| `apps/portal/src/styles/`                 | `base` (éléments HTML), `shell` (cadre), `components`, `screens`            |
| `apps/portal/src/ui.tsx`                  | composants communs                                                          |
| `apps/portal/src/icons.tsx`, `charts.tsx` | icônes SVG, isobathes, graphiques SVG faits main                            |
| `apps/portal/src/theme.ts`                | thème système, clair ou sombre, mémorisé sur le poste ; impression en clair |

Aucune dépendance, police ou image externe : le portail fonctionne avec une connexion lente et la CSP stricte de Nginx.

## Couleurs : chaque famille a un seul sens

- **Abysse** : structure et patient en cours. **Lagon** : action, sélection, graphiques. **Sel** : surfaces.
- **Corail** : critique (allergie, valeur critique, urgence). **Sable** : à surveiller (impayé, seuil, péremption).
  **Mangrove** : correct. Ces trois couleurs ne décorent jamais et sont toujours accompagnées d'un texte.
- Dans une liste, le survol est gris et la sélection est lagon cerclée : on ne doit pas se tromper de patient.
- Utiliser les variables (`var(--crit)`), pas de couleur en dur. Contraste AA dans les deux thèmes (`audit-ui.mjs`).

## Règles d'usage

- **Agir** : une seule action principale (`button.primary`) par zone. Un bouton inactif dit pourquoi (`<Btn why=…>`).
- **Confirmer** : `await confirmAction(message, verbe)` avant une action grave. « Annuler » a le focus, Échap ferme, rien
  n'est envoyé sans confirmation.
- **Informer** : succès par `<Notice>` (message bref), erreur par `<ErrorBox>` (reste affichée, près de l'action).
- **Patient** : `<PatientBand>` reste visible pendant qu'on agit ; `<Allergies>` n'est jamais masqué ni atténué.
- **Attendre, ou ne rien avoir** : `<Skeleton>`, puis `<Empty>` qui dit quoi faire.
- **Saisir** : `useDraft` garde la saisie quand on change d'écran et prévient avant de fermer l'onglet. Elle reste en mémoire
  vive, jamais sur le disque (données de santé).
- **Session expirée** : la page reste en place, la reconnexion se fait dans une petite fenêtre, une écriture n'est jamais
  rejouée toute seule.
- **Listes longues** : `<Split>` (liste et détail), `<ScrollTable>` ; `table.stacked` devient des fiches sur téléphone.

## Clavier

`Ctrl/⌘ K` ouvre la palette (écrans autorisés, thème, langue), `Alt 1` à `9` change d'écran, `Ctrl/⌘ /` affiche l'aide. Les
raccourcis sont ignorés pendant une saisie (sauf `Ctrl/⌘`) et quand les frappes s'enchaînent en moins de 40 ms : c'est une douchette.

## Toutes les largeurs

- 900 px et moins : une liste et sa fiche ne sont plus côte à côte. On voit la liste, puis la fiche avec « Retour à la liste ».
- 760 px et moins : la navigation passe en bas ; les actions et notifications s'arrêtent au-dessus (`--nav`).
- Tableaux au téléphone : cartes (`table.stacked`, avec `data-label`) ou défilement dans un cadre, première colonne figée et
  ombre au bord tant qu'il reste des colonnes.
- Champs à 16 px au moins (sinon l'iPhone zoome) ; écran bas (téléphone couché) : plus aucune barre figée.
- Rien ne disparaît sur petit écran : allergies, valeurs critiques, impayés et urgences restent affichés.

`responsive.mjs` contrôle 11 formats pour chaque rôle et chaque onglet. Le lancer par rôle (`ONLY=dev-doctor`), en parallèle.

## Vérifier

Textes dans `packages/i18n` (français **et** arabe), propriétés CSS logiques (`inline-start`, pas `left`), cibles de 44 px,
mouvement coupé avec `prefers-reduced-motion`. Puis `audit-ui.mjs`, `responsive.mjs`, `interface.mjs`, et les captures de
`screens-shots.mjs` à regarder vraiment : bureau, téléphone, sombre, arabe.
