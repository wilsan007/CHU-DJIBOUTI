# P0 : corrections urgentes

Ces tickets corrigent des défauts constatés dans le code. Cinq d'entre eux sont livrés avec un **correctif prêt à
appliquer**, dans [`correctifs/`](correctifs/). Ils se suivent : appliquez-les dans l'ordre.

Ce qui a été vérifié sur une copie du dépôt : format, analyse statique, types, construction du portail et 265 tests (dont les nouveaux).
Ce qui **n'a pas** été vérifié : les écrans dans un vrai navigateur. C'est à faire dans chaque ticket.

Application d'un correctif, depuis la racine du dépôt :

```bash
git apply --3way docs/plan/correctifs/P0-01.patch
```

Si la commande échoue, le fichier a changé depuis : ouvrez le correctif, reportez les lignes `+` à la main, n'écrasez rien.

---

## P0-00 : enregistrer le travail en cours (humain seulement)

Le dépôt contient plus de cent fichiers modifiés ou nouveaux, non enregistrés, sur la branche `fix/fly-deploy`. Les
correctifs s'appuient sur **cet état**. Un humain doit relire ce travail, le committer et le fusionner dans `main`.

- L'agent ne committe pas, n'annule pas et ne range pas (`git stash`) ces fichiers.
- Terminé quand : `git status --short` est vide sur `main` et `pnpm run check` réussit.

---

## P0-01 : tous les services visibles par le médecin

**Pourquoi.** `Doctor.tsx` et `NewStay` (dans `Hospitalization.tsx`) demandent toujours la file `CONS`. Un patient admis aux
urgences ou en maternité n'apparaît sur l'écran d'aucun médecin. De plus, les actes de catégorie « autre » (bloc, dialyse) ne
peuvent pas être demandés depuis la consultation.

**Correctif** : [`correctifs/P0-01.patch`](correctifs/P0-01.patch).

- `apps/portal/src/department.tsx` : `useDepartment` (service choisi, retenu sur le poste) et `DepartmentPicker`.
- `Doctor.tsx` : file du service choisi ; changer de service referme le dossier ouvert ; groupe d'actes « autres ».
- `Hospitalization.tsx` : même choix pour un nouveau séjour.

**À ajouter vous-même** : le scénario `apps/portal/e2e/services.mjs`.

1. Importer un acte `URG-CONS` (service `URG`, catégorie `consultation`), comme dans `services/api/test/appointments.test.ts`.
2. Admettre un patient fictif en `URG` par l'API.
3. En `dev-doctor`, choisir « Urgences » dans `[data-department]` : le ticket `URG-…` apparaît avec la mention « Urgence ».
4. Recharger la page : le service choisi est conservé. Revenir en `CONS` : le ticket `URG-…` n'est plus visible.

**Acceptation** : un patient admis dans n'importe quel service qui a un acte de consultation est visible par un médecin.

---

## P0-02 : écran « Prestations » pour les services

**Pourquoi.** Les routes `/api/department-tickets*` existent, mais aucun écran ne les utilise. Les tickets des urgences, de la
maternité, de l'hospitalisation et des services créés plus tard ne peuvent pas être traités.

**Correctif** : [`correctifs/P0-02.patch`](correctifs/P0-02.patch). Prérequis : P0-01.

L'écran `Tickets.tsx` liste les tickets à commencer et en cours, avec « Commencer » et « Terminer ». Il est visible pour le
rôle infirmier : le laboratoire et l'imagerie ont déjà leur écran.

**À ajouter vous-même** : dans `services.mjs`, demander un acte « autre » payé à la caisse, puis le commencer et le terminer
en `dev-nurse` ; vérifier que le ticket quitte la liste. Compléter `docs/user-guides/04-infirmier.md`.

**Attention** : le ticket du forfait initial d'un séjour (service `HOSP`) est commencé et terminé par l'entrée au lit et la sortie. Ajoutez
une phrase à l'aide de l'écran pour que l'infirmier ne le termine pas à la main.

---

## P0-03 : hospitalisation en urgence vitale

**Pourquoi.** `createStay` ne transmet jamais l'urgence à `placeOrderIn` et `admitToBed` exige un forfait payé. Un patient en
danger ne peut pas entrer au lit avant le passage à la caisse.

**Correctif** : [`correctifs/P0-03.patch`](correctifs/P0-03.patch). Prérequis : P0-01.

| Élément                      | Comportement                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `POST /api/stays`            | champ facultatif `emergency: { justification }`, de 10 à 500 caractères                 |
| `POST /api/stays/:id/orders` | même champ, pour un acte urgent pendant le séjour                                       |
| Droit                        | `order:emergency`, médecin seulement ; sinon 403                                        |
| Sortie                       | 409 `emergency_unpaid` avec la liste des demandes tant que la caisse n'a pas régularisé |
| Direction                    | peut autoriser la sortie avec un motif d'au moins 5 caractères (`stay:exit-unpaid`)     |

**À ajouter vous-même** : la case d'urgence dans la demande d'acte lourd pendant le séjour (l'API est prête), sur le modèle de
`NewStay` ; un scénario navigateur ; un paragraphe dans `docs/adr/0003-facturation-hospitalisation.md`.

**Acceptation** : le test « urgence vitale : entrée au lit avant paiement » réussit, et les anciens tests de séjour aussi.

---

## P0-04 : écritures sans doublon après une coupure

**Pourquoi.** Si le réseau coupe après l'enregistrement mais avant la réponse, la personne recommence et crée un deuxième
dossier, une deuxième demande ou une deuxième charge. C'est aussi le **préalable du mode hors ligne** (P6).

**Correctif** : [`correctifs/P0-04.patch`](correctifs/P0-04.patch). Migration `0024_idempotency.sql`.

1. Le portail envoie `Idempotency-Key` (UUID) avec chaque écriture. Après une issue inconnue (réseau, erreur 5xx), il garde la
   clé et la renvoie si la personne refait **la même** action. Il ne renvoie jamais rien tout seul.
2. `withTransaction` appelle `claimKey` juste avant la validation : la clé et la donnée sont enregistrées ensemble, ou pas du tout.
3. Même clé et même contenu : l'API rend la première réponse, avec l'en-tête `idempotency-replayed: true`.

| Code                      | Statut | Sens                                                           |
| ------------------------- | ------ | -------------------------------------------------------------- |
| `invalid_idempotency_key` | 400    | ce n'est pas un UUID                                           |
| `idempotency_key_reused`  | 422    | la clé a servi pour un autre contenu                           |
| `already_done`            | 409    | action enregistrée, réponse non conservée : actualiser l'écran |

**Limite à connaître** : une route qui écrit avec `db.query` hors de `withTransaction` n'est pas protégée. Toute nouvelle écriture
utilise donc `withTransaction`.

**À ajouter vous-même** : un scénario navigateur qui laisse la requête atteindre l'API puis coupe la réponse
(`page.route` avec `route.fetch()` suivi de `route.abort()`), refait l'action et vérifie qu'un seul dossier existe.

---

## P0-05 : deux protections d'exploitation

**Pourquoi.** Sans passerelle SMS, le code de connexion d'un patient est écrit dans le journal du service. Et un `.env` oublié
peut lancer une migration sur la base en ligne depuis un poste.

**Correctif** : [`correctifs/P0-05.patch`](correctifs/P0-05.patch).

- Le contenu d'un message n'est journalisé que si `SMS_LOG_CONTENT=oui`. Réservé à la démonstration.
- `migrate-cli.ts` refuse une base distante, sauf avec `CHU_ALLOW_REMOTE_DB=oui`, ou dans l'image de production.

**À ajouter vous-même** : `SMS_LOG_CONTENT=` et `CHU_ALLOW_REMOTE_DB=` dans `.env.example` ; `SMS_LOG_CONTENT=oui` dans
`tools/dev-stack/stack.sh`, aux deux endroits où l'API est lancée ; la même information dans `docs/runbooks/sms.md`,
`docs/runbooks/supabase.md` et `docs/runbooks/recette-en-ligne.md`.

**Acceptation** : `grep -rn "SMS_LOG_CONTENT" deploy/` ne renvoie rien.

---

## P0-06 : retrouver un dossier après la consultation

**Fait** (28 décembre 2026). Écran « Dossiers patients », fiche 3. Différences avec le texte ci-dessous : migration
`0077_recent_consultations.sql` (index par praticien), onglet **Documents** en plus, compte rendu dans une fenêtre à imprimer,
demande impossible pour un patient décédé. Les résultats suivent les règles d'accès du laboratoire (D-18).

**Pourquoi.** À la clôture, `closeQueueOnConsultation` retire le patient de la file. Le médecin n'a plus d'écran pour relire
le dossier, voir un résultat arrivé plus tard, demander un examen oublié ou hospitaliser.

**À lire d'abord** : `services/api/src/history.ts`, `services/api/src/modules/clinical/service.ts` (`consultationSummaries`,
`patientBanner`), `apps/portal/src/screens/Doctor.tsx`. Prérequis : P0-01.

### API

`GET /api/consultations/recent?days=7`, droit `clinical:write`. `days` de 1 à 30, 7 par défaut.

Réponse : `{ consultations: [{ id, patientId, encounterId, encounterOpen, openedAt, status, patient }] }`.

Algorithme :

1. Consultations où `practitioner_id = ctx.user.id` et `opened_at` dans la période, de la plus récente à la plus ancienne, 100 au plus.
2. `patientSummaries` pour les noms.
3. État des admissions par une **nouvelle** fonction exportée de `billing/service.ts` :
   `openEncounterIds(tx, ids: string[]): Promise<Set<string>>` (une seule requête avec `any($1::uuid[])`).
4. Une ligne d'audit `consultation.recent`, avec le nombre de lignes et sans contenu.

### Écran `apps/portal/src/screens/Record.tsx`

Identifiant `record`, droit `clinical:read`. Deux entrées : « Mes patients récents » (si `can("clinical:write")`) et une
recherche (`/api/patients?q=`, comme dans `Material.tsx`). Pour le patient choisi :

- bandeau : `/api/patients/:id/banner`, avec `PatientBand` et `Allergies` ;
- onglet **Historique** : `/api/patients/:id/history`, filtres consultation, ordonnance et demande ;
- onglet **Résultats** : composant `Results` de `Doctor.tsx` (à exporter), seulement si `can("lab:read")` ;
- onglet **Imagerie** : composant `ImagingReports` (à exporter), seulement si `can("imaging:read")` ;
- bouton **Compte rendu** d'une consultation close : `/api/consultations/:id/report` ;
- bloc **Demander des prestations** : `OrderForm` (à exporter), seulement si `encounterOpen` est vrai ; sinon, « Admission
  terminée : le patient doit repasser à l'accueil. »

Dans `NewStay`, ajoutez aux patients de la file ceux de `recent` dont `encounterOpen` est vrai, sans doublon.

### Tests

- la liste ne contient que les consultations du praticien connecté (deux `sub` différents) ;
- une consultation close avec admission ouverte renvoie `encounterOpen: true` ; après une nouvelle admission dans le même service, `false` ;
- 403 pour `cashier`, `reception`, `lab` ;
- navigateur : clore une consultation, rouvrir le dossier, demander une analyse, voir la facture à la caisse.

**Hors périmètre** : modifier une consultation close. On ne réécrit pas un document signé.
