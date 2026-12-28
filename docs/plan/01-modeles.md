# Modèles à recopier

Le modèle de référence complet est le ticket **P2-01** : le correctif [`correctifs/P2-01.patch`](correctifs/P2-01.patch)
contient une migration, un schéma, un service, des routes et des tests qui fonctionnent. Quand un ticket dit « comme P2-01 »,
ouvrez ces fichiers et suivez la même structure.

## 1. Migration

Nom : `services/api/migrations/00NN_nom.sql`. Le numéro est réservé dans chaque ticket. S'il est déjà pris à la
fusion, prenez le suivant et corrigez le ticket.

```sql
-- Une phrase en français : à quoi sert ce schéma.
create schema exemple;
create table exemple.counters (name text primary key, value bigint not null default 0);

create table exemple.dossiers (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  patient_id uuid not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index dossiers_patient_idx on exemple.dossiers (patient_id, created_at);

revoke all on schema exemple from public;
revoke all on all tables in schema exemple from public;
grant usage on schema exemple to chu_app;
grant select, insert, update on exemple.counters, exemple.dossiers to chu_app;
grant usage, select on all sequences in schema exemple to chu_app;
```

- `patient_id` n'a pas de clé étrangère vers `identity` : c'est un autre module. On contrôle avec `requireActivePatient`.
- Donnée médicale : ajout seul. Donnez `select, insert` sans `update` ; une correction crée une nouvelle ligne.
- Un numéro lisible (`X-000001`) vient de `nextNumber`. Ajoutez le nom du schéma à l'union de types de
  `services/api/src/common/numbering.ts`.
- « Un seul actif à la fois » se garantit par un index unique partiel, pas seulement par le code.

## 2. Service

Règles : une fonction exportée par action ; `withTransaction` ; contrôles d'abord ; écriture ; `writeAudit` ; `appendEvent`
si un autre module doit réagir. Une erreur attendue est un `DomainError(code, message, statut, détails)`.

```ts
export async function closeDossier(db: Db, ctx: RequestContext, id: string) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<Row>("select * from exemple.dossiers where id = $1 for update", [
      id,
    ]);
    const row = res.rows[0];
    if (!row) throw notFound("Dossier");
    if (row.status !== "open")
      throw new DomainError("dossier_closed", "Ce dossier est déjà clos.", 409);
    await tx.query("update exemple.dossiers set status = 'closed' where id = $1", [id]);
    await writeAudit(tx, ctx, {
      action: "exemple.close",
      entityType: "dossier",
      entityId: id,
      patientId: row.patient_id,
    });
    return { ...toDossier(row), status: "closed" as const };
  });
}
```

| Statut | Usage                                                   |
| ------ | ------------------------------------------------------- |
| 400    | donnée invalide                                         |
| 403    | droit absent, ou action réservée à l'auteur             |
| 404    | `notFound("…")`                                         |
| 409    | l'état ne permet pas l'action, ou confirmation demandée |

`select … for update` avant tout changement d'état : deux personnes peuvent cliquer en même temps.

## 3. Routes et enregistrement

Un fichier `routes.ts` par module, une fonction `registerXxxRoutes(app, db)`, appelée dans `services/api/src/app.ts`. Chaque
route a son `preHandler: requirePermission("…")` et valide l'entrée avec `parseWith(Schema, request.body)`. Création : statut 201.

## 4. Événement

1. `packages/events/src/index.ts` : `define("NomAuPasse", z.object({ … }))`, puis ajout à l'union `EventSchema`.
2. Émission : `await appendEvent(tx, ctx, { type, patientId, payload })`, dans la transaction métier.
3. Réaction : un `Consumer` `{ name, types, handle(event, tx, ctx) }` dans `consumers.ts` du module, ajouté à
   `allConsumers()` de `services/api/src/consumers.ts`.
4. Un consommateur peut recevoir deux fois le même événement : il vérifie d'abord si le travail est déjà fait.
5. Pas de contenu médical dans l'événement : seulement des identifiants, des codes et des dates.

## 5. Nouveau droit ou nouveau rôle

**Droit** : `services/api/src/auth/permissions.ts` (`PERMISSIONS`, puis `BASE_ROLE_PERMISSIONS`), et une assertion dans la
matrice de `services/api/test/auth.test.ts` qui dit quels rôles l'ont.

**Rôle** : préférez réutiliser un rôle existant. S'il en faut un, modifiez **tous** ces endroits :

- `services/api/src/auth/permissions.ts` (`ROLES`, `BASE_ROLE_PERMISSIONS`, `DEPARTMENT_ACCESS`) ;
- `infra/keycloak/realm-chu.json` (rôle, et compte fictif `dev-<rôle>` pour les tests) ;
- `apps/portal/src/screens/Admin.tsx` et `apps/portal/src/screens/Staff.tsx` ;
- `services/api/src/modules/staff/service.ts` ;
- `packages/i18n/src/fr.json` et `ar.json` : `role.<rôle>` ;
- `apps/portal/e2e/` : `audit-ui.mjs`, `click-all.mjs`, `responsive.mjs`, `screens-shots.mjs` ;
- `tools/dev-stack/` : `demo-data.mjs`, `codespaces.sh`, `e2e.mjs` ;
- `services/api/test/auth.test.ts`.

Vérifiez ensuite avec `grep -rln "storekeeper" --include="*.ts" --include="*.tsx" --include="*.json" --include="*.mjs" .` : le
nouveau rôle doit apparaître partout où `storekeeper` sert de liste de rôles.

## 6. Écran du portail

Exemple complet et court : `apps/portal/src/screens/Tickets.tsx` dans [`correctifs/P0-02.patch`](correctifs/P0-02.patch).

1. Fichier `apps/portal/src/screens/Nom.tsx`, fonction exportée du même nom.
2. Entrée dans `SCREENS` de `apps/portal/src/App.tsx` : `id`, `permission`, `load`, `visible` si besoin.
3. Icône du même `id` dans `apps/portal/src/icons.tsx` (tracé dans une grille de 24).
4. Textes `nav.<id>` et `<id>.*` dans les deux fichiers de langue.
5. Lecture avec `useLive(useCallback(…), 5000)` ; écriture dans une fonction `async` avec `try` et `setError`.
6. Composants de `apps/portal/src/ui.tsx` seulement : `PageHead`, `Tabs`, `Split`, `Btn`, `ErrorBox`, `Notice`, `Empty`,
   `Skeleton`, `Modal`, `ScrollTable`, `PatientBand`, `Allergies`, `confirmAction`.
7. Action grave (annuler, fusionner, sortie) : `await confirmAction(…)` avant l'appel.
8. Saisie longue : `useDraft("clé")`, qui la garde en mémoire. **Jamais** de donnée de santé dans `localStorage`.
9. `can("droit")` avant d'afficher un bloc ou d'appeler une route que le rôle ne peut pas lire.

## 7. Test d'API

Recopiez la structure de `services/api/test/nursing.test.ts` (P2-01). Aides utiles de
`services/api/test/support/scenario.ts` : `importCatalogs`, `importClinicalCatalogs`, `newPatient`, `admitPatient`, `openCash`,
`startConsultation`. Pour un acte absent des catalogues de test, importez `ACTS_CSV` suivi de vos lignes, comme `EXTRA_ACTS` de
`services/api/test/hospitalization.test.ts`.

Test de concurrence quand une ressource est unique (lit, salle, poche de sang) : lancez deux appels avec `Promise.all` et vérifiez
qu'un seul réussit.

## 8. Test navigateur

Recopiez `apps/portal/e2e/hosp-imaging.mjs` : préparation par `api(…)`, puis `login(browser, "dev-…")`, puis des actions
réelles. Ajoutez le nom du fichier à un groupe de `apps/portal/e2e/run-all.sh` (contrôle : `run-all.sh --verifier`).
