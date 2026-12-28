# Règles de travail (à lire en entier avant le premier ticket)

Ce fichier s'applique à **tous** les tickets. En cas de contradiction, l'ordre de priorité est : consigne écrite d'un
humain, ce fichier, le ticket, vos habitudes.

## 1. Les dix règles absolues

1. **Un ticket = une branche = une demande de fusion.** Ne commencez pas le suivant avant que le précédent soit relu.
2. **Jamais la base en ligne.** Le fichier `.env` du poste vise une base distante. N'exécutez ni `make migrate`, ni
   `make api`, ni `pnpm --filter @chu/api migrate` avec ce fichier. Utilisez `pnpm test` (base jetable créée toute seule) et
   la pile locale (section 3).
3. **Jamais de migration modifiée.** Un fichier de `services/api/migrations/` déjà fusionné ne change plus d'un seul
   caractère : le démarrage s'arrêterait (somme de contrôle). On ajoute un nouveau fichier.
4. **Jamais de donnée réelle de patient** dans un test, une capture, un message de commit ou un exemple.
5. **Jamais de secret dans le dépôt.** `.env.example` ne contient que des noms, sans valeur.
6. **Jamais de valeur médicale inventée** (seuil, dose, délai, score, calendrier vaccinal). La table est livrée vide ou
   avec `validated_by` nul, et l'écran affiche « à valider ». Voir la section 7.
7. **Toute écriture est tracée** : `writeAudit` dans la même transaction. L'audit dit qui a fait quoi, jamais le contenu
   médical.
8. **Un module ne lit jamais les tables d'un autre module.** Il appelle une fonction exportée par cet autre module, ou il
   consomme un événement. Il existe quelques jointures anciennes : n'en ajoutez pas.
9. **La règle de la caisse tient** : un service reçoit un ticket seulement après paiement, sauf urgence vitale justifiée
   par un médecin. Aucun ticket de ce plan ne crée une autre exception.
10. **Ne supprimez pas un test pour le faire passer.** Un test existant qui échoue signale un défaut de votre code, sauf si
    le ticket dit explicitement que ce comportement change.

## 2. Déroulé d'un ticket

```bash
git switch main
```

```bash
git pull --ff-only
```

```bash
git switch -c ticket/P1-02-rendez-vous
```

1. Lisez le ticket **en entier**, puis chaque fichier cité dans « À lire d'abord ».
2. Vérifiez les prérequis dans le tableau de [`README.md`](README.md).
3. Écrivez les tests demandés. Lancez-les : ils doivent **échouer** pour la bonne raison.
4. Écrivez le code dans l'ordre : migration, service, routes, textes FR et AR, écran.
5. Lancez les contrôles (section 4).
6. Relisez votre propre différence (`git diff main`) avec la liste de la section 5.
7. Commitez en français, au format `P1-02 : prise de rendez-vous à l'accueil`.
8. Mettez le statut du ticket à jour dans [`README.md`](README.md), puis demandez la relecture.

## 3. Environnement local

| Besoin                    | Commande                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------- |
| Installer                 | `make install`                                                                                          |
| Un seul fichier de test   | `node tools/test-runner/src/cli.ts services/api/test/nursing.test.ts`                                   |
| Démarrer la pile complète | `KEYCLOAK_HOME=/chemin/keycloak-26.8.1 make up`                                                         |
| Arrêter la pile           | `make down`                                                                                             |
| Un groupe de scénarios    | `KEYCLOAK_HOME=/chemin/keycloak-26.8.1 tools/dev-stack/essais.sh soins` (pile à part, arrêtée à la fin) |
| Un scénario navigateur    | voir `apps/portal/e2e/run-all.sh` : il exporte les secrets puis lance `node apps/portal/e2e/<nom>.mjs`  |

La pile écoute sur `localhost:8080` (portail), `8081` (Keycloak), `3100` (API) et `55432` (PostgreSQL). Les comptes sont
`dev-reception`, `dev-doctor`, etc. Le mot de passe est dans `/tmp/chu-dev-stack/dev_password` : ne le recopiez nulle part.

## 4. Contrôles obligatoires avant toute demande de fusion

```bash
pnpm run format
```

```bash
pnpm run check
```

Si le ticket touche un écran, lancez aussi le scénario navigateur du ticket, puis `audit-ui` (accessibilité), `responsive`
(largeur de 360 px) et `click-all`. Écrivez dans la demande de fusion **ce que vous avez réellement lancé** et le résultat. Si vous
n'avez pas pu lancer un contrôle, dites-le. GitHub rejoue ensuite tous les groupes (tâche `navigateur`).

État de référence au 24 décembre 2026, avant tout ticket : 252 tests sur 252 réussis.

## 5. Un ticket est terminé quand

- [ ] tous les critères d'acceptation du ticket sont vrais, chacun prouvé par un test ou une capture ;
- [ ] `pnpm run check` réussit ;
- [ ] chaque nouvelle route a un test du cas normal, un test par code d'erreur et un test de refus par rôle ;
- [ ] chaque écriture a son `writeAudit` dans la même transaction ;
- [ ] les textes existent en français **et** en arabe, avec les mêmes clés ;
- [ ] un bouton désactivé explique pourquoi (`Btn why=…`) ;
- [ ] le guide de `docs/user-guides/` du rôle concerné décrit la nouveauté ;
- [ ] aucune ligne sans rapport avec le ticket n'a changé.

## 6. Arrêtez-vous et demandez à un humain si

- le ticket dépend d'une décision marquée **BLOQUÉ** dans [`README.md`](README.md) ;
- un fichier ou une fonction cité n'existe plus ou a changé de forme ;
- il faudrait modifier une migration existante, retirer un droit à un rôle ou affaiblir un contrôle ;
- un test existant échoue et vous pensez que c'est le test qui a tort ;
- il faudrait ajouter une dépendance `npm` ;
- vous avez échoué trois fois sur le même problème : décrivez ce que vous avez essayé, sans contourner.

N'inventez pas une réponse à la place du CHU. Ajoutez la question dans `docs/questions.md` (prochain numéro libre).

## 7. Valeurs médicales et réglementaires

Tout seuil clinique est une **donnée**, jamais une constante du code :

- table du catalogue avec `validated_by text` et `validated_on date`, nuls à la livraison ;
- l'API renvoie `validated: false` et l'écran affiche « valeur non validée par un médecin » ;
- la saisie de ces valeurs passe par un écran réservé à `catalog:manage`, tracé ;
- les tests utilisent des valeurs fictives, dans un commentaire qui le dit.

## 8. Pièges connus de ce dépôt

| Piège                        | Ce qu'il faut faire                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Imports                      | Toujours l'extension `.ts` ou `.tsx`. Node exécute le TypeScript directement, sans compilation.             |
| Syntaxe TypeScript           | Pas d'`enum`, pas de `namespace`, pas de propriété dans un constructeur (`erasableSyntaxOnly`).             |
| `exactOptionalPropertyTypes` | Une option s'écrit `...(x ? { x } : {})`, ou son type accepte `undefined`.                                  |
| `numeric` et `bigint`        | `pg` les renvoie en **texte** : convertissez avec `Number(…)`.                                              |
| `date`                       | Renvoyée en texte `AAAA-MM-JJ`. N'en faites pas un `Date`.                                                  |
| Jour local                   | Djibouti est à UTC+3. Utilisez `localDate`, `localToUtc`, `localDays` de `services/api/src/common/time.ts`. |
| Argent                       | Entiers en francs Djibouti. Répartition avec `splitAmount` et `allocate` de `common/money.ts`.              |
| Événements                   | Traités après coup. Dans un test, appelez `await t.dispatcher.drain()`.                                     |
| Boucle de requêtes           | La base peut être distante : une requête avec `any($1::uuid[])`, pas une requête par ligne.                 |
| Droits en base               | `chu_app` n'a que les droits donnés par la migration. Un oubli donne « permission denied ».                 |
| `t.token` des tests          | L'utilisateur vaut `sub-<rôle>` par défaut ; passez `sub` pour deux personnes du même rôle.                 |
| Noms de fichiers             | Le chemin du projet contient une espace : mettez-le entre guillemets dans le shell.                         |
| zsh                          | Mettez les motifs entre guillemets : `--include="*.ts"`.                                                    |
