# Design system « Azure Bloom »

Le langage visuel de **SchoolPro**, adapté à l'hôpital : un espace de travail à fenêtres, un dock de tuiles colorées, une brume
azur et violette. Le reste est calme : l'attention va au patient et à l'action suivante.

## Fenêtres et dock

- **Fenêtre** (`shell/windows.tsx`) : chaque écran s'ouvre dans la sienne. `PageHead` pose le titre et les actions dans la barre
  de titre. Une fenêtre qui n'est pas à l'écran est démontée (elle n'interroge plus le serveur) ; `useDraft` garde ses saisies et
  `useChoice` son dossier, en mémoire vive.
- **Dock** : les écrans autorisés, chacun une seule fois. Un trait sous l'icône : fenêtre à l'écran ; un point : ouverte derrière.
  On ferme une fenêtre depuis sa barre de titre. Fermer une fenêtre oublie son dossier, pas ses saisies.
- **Dispositions** : une fenêtre, deux colonnes, deux lignes ou quatre, à partir de 1100 × 600 px. Une fenêtre ne change pas de
  place quand on travaille dedans, et chacune garde sa bande patient avec les allergies.
- **Seuils** : le contenu suit la largeur de **sa fenêtre** (`@container page`), jamais celle de l'écran (`@media`). La hauteur
  visible du cadre est `--view`.
- **Mouvement** : une fenêtre ou un écran arrive en 300 ms. Aucun mouvement décoratif continu, et les chiffres ne défilent jamais :
  une valeur intermédiaire serait fausse. Flou seulement derrière les dialogues (postes modestes).

## Où trouver quoi

| Fichier                                   | Contenu                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| `packages/design-system/tokens.css`       | couleurs, espacements, rayons, durées ; thème clair et sombre               |
| `packages/design-system/fonts.css`        | Plus Jakarta Sans et Geist (licence SIL OFL 1.1), servies par le portail    |
| `apps/portal/src/styles/`                 | `base` (éléments HTML), `shell` (cadre), `components`, `screens`            |
| `apps/portal/src/ui.tsx`                  | composants communs                                                          |
| `apps/portal/src/icons.tsx`, `charts.tsx` | icônes et graphiques SVG faits main                                         |
| `apps/portal/src/theme.ts`                | thème système, clair ou sombre, mémorisé sur le poste ; impression en clair |

Aucune dépendance ni image externe, polices servies par le portail lui-même : le portail fonctionne avec une connexion lente et la CSP stricte de Nginx.

## Couleurs : chaque famille a un seul sens

- **Azur** : action, sélection, graphiques. **Dégradé azur-violet** : marque, patient en cours, chiffres clés.
- **Teinte d'écran** (`tint()`, classe `tinted`) : icône, barre de titre et fenêtre d'un écran. Jamais rouge, ambre ni verte.
- **Rouge** : critique (allergie, valeur critique, urgence). **Ambre** : à surveiller (impayé, seuil, péremption).
  **Vert** : correct. Ces trois couleurs ne décorent jamais et sont toujours accompagnées d'un texte.
- Dans une liste, le survol est gris et la sélection est azur cerclée : on ne doit pas se tromper de patient.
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
- **Action principale d'un dossier** : dans la bande du patient (`.band-action`), jamais au milieu du dossier.
- **Âge déclaré** : « ≈ 1986 », « ≈ 40 ans » (`showBirth`, `showAge` ; `birthText` sur le papier), jamais une date précise.
- **Session expirée** : la page reste en place, la reconnexion se fait dans une petite fenêtre, une écriture n'est jamais
  rejouée toute seule.
- **Listes longues** : `<Split>` (liste et détail), `<ScrollTable>` ; `table.stacked` devient des fiches sur téléphone.

## Liste dépliable (`beds.tsx`)

`BedTree` range des lits par service, étage et chambre. Repliée, une ligne dit déjà l'essentiel (« 2 / 4 occupés, 2 libres ») ;
dépliée, elle montre le détail. Un total est toujours calculé à partir de ce que la ligne contient. Les lignes ouvertes sont gardées
en mémoire, par écran. La direction ne reçoit que des nombres ; l'infirmier voit le patient et ouvre son séjour.

## Clavier

`Ctrl/⌘ K` ouvre la palette (écrans autorisés, thème, langue), `Alt 1` à `9` change d'écran (rappelé au survol du dock), `Ctrl/⌘ /` affiche l'aide. Les
raccourcis sont ignorés pendant une saisie (sauf `Ctrl/⌘`) et quand les frappes s'enchaînent en moins de 40 ms : c'est une douchette.

## Toutes les largeurs

- Fenêtre de 900 px et moins : une liste et sa fiche ne sont plus côte à côte. On voit la liste, puis la fiche avec « Retour à la liste ».
- Petite fenêtre (1100 × 560 px et moins, quatre fenêtres à l'écran) : même règle dès qu'un dossier est ouvert.
- Écran de 760 px et moins : une seule fenêtre, la page défile et le dock reste sous le pouce ; les actions et notifications s'arrêtent au-dessus (`--nav`).
- Tableaux au téléphone : cartes (`table.stacked`, avec `data-label`) ou défilement dans un cadre, première colonne figée et
  ombre au bord tant qu'il reste des colonnes.
- Champs à 16 px au moins (sinon l'iPhone zoome) ; écran bas (téléphone couché) : plus aucune barre figée.
- Rien ne disparaît sur petit écran : allergies, valeurs critiques, impayés et urgences restent affichés.

`responsive.mjs` contrôle 11 formats pour chaque rôle et chaque onglet. Le lancer par rôle (`ONLY=dev-doctor`), en parallèle.

## Vérifier

Textes dans `packages/i18n` (français **et** arabe), propriétés CSS logiques (`inline-start`, pas `left`), cibles de 44 px,
mouvement coupé avec `prefers-reduced-motion`. Puis `audit-ui.mjs`, `responsive.mjs`, `interface.mjs`, et les captures de
`screens-shots.mjs` à regarder vraiment : bureau, téléphone, sombre, arabe.
