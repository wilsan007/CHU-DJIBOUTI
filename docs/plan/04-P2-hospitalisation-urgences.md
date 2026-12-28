# P2 : urgences, soins et prescription à l'hôpital

## P2-01 : dossier de soins infirmiers (API)

**Correctif prêt et testé** : [`correctifs/P2-01.patch`](correctifs/P2-01.patch), migration `0025_nursing.sql`. Prérequis : P0-03, P0-04.

`GET` et `POST /api/stays/:id/nursing-records`, droits `clinical:read` et `clinical:write`. Un relevé contient des constantes, une transmission, ou
les deux. Il ne se modifie pas : une correction crée un nouveau relevé avec un motif, et l'ancien reste lisible.

| Code                                                                                                 | Statut |
| ---------------------------------------------------------------------------------------------------- | ------ |
| `stay_not_admitted`, `already_corrected`, `value_needs_confirmation`                                 | 409    |
| `vital_impossible`, `unknown_vital`, `duplicate_vital`, `observed_in_future`, `observed_before_stay` | 400    |

C'est le **modèle de module** : lisez-le en entier, même si vous travaillez sur un autre ticket.

## P2-02 : feuille de soins (écran)

Prérequis : P2-01. **Fichier** : `apps/portal/src/screens/NursingSheet.tsx`, affiché dans le détail d'un séjour de `Hospitalization.tsx`.

1. Saisie groupée des sept constantes et d'une transmission. Champs vides non envoyés. Brouillon par `useDraft("soins:" + stayId)`.
2. 409 `value_needs_confirmation` : les constantes de `details.kinds` sont surlignées et un bouton « J'ai vérifié, enregistrer » renvoie avec `confirm: true`.
3. Tableau par heure : une colonne par constante. Une valeur corrigée est barrée, avec son motif.
4. Courbes de température et de pouls avec `charts.tsx`.
5. Le médecin voit la même feuille. Le bouton « Corriger » demande un motif.

**Tests** : navigateur, saisie, valeur inhabituelle confirmée, correction, affichage par le médecin, 360 px, arabe.

## P2-03 : prescription hospitalière

**Pourquoi.** Une ordonnance exige aujourd'hui une consultation ouverte par son auteur. Un patient hospitalisé ne peut pas recevoir de
prescription quotidienne. **Migration** : `0027_inpatient_orders.sql`. Prérequis : P2-01.

**Choix** : un module séparé `services/api/src/modules/inpatient/`. L'ordonnance de ville reste inchangée.

```sql
create schema inpatient;
create table inpatient.medication_orders (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null references hosp.stays (id),
  patient_id uuid not null,
  drug_code text not null,
  drug_label text not null,
  dose numeric(8, 2) not null check (dose > 0),
  dose_unit text not null,
  route text not null check (route in ('oral', 'injectable', 'cutaneous', 'other')),
  -- Heures locales prévues ("08:00") ; vide pour « si besoin ».
  times text[] not null default '{}',
  as_needed boolean not null default false,
  instructions text,
  starts_at timestamptz not null,
  ends_at timestamptz,
  prescribed_by text not null,
  prescribed_by_name text,
  prescribed_at timestamptz not null default now(),
  overrides jsonb not null default '[]'::jsonb,
  stopped_at timestamptz,
  stopped_by text,
  stop_reason text,
  check (as_needed or cardinality(times) > 0),
  check ((stopped_at is null) = (stopped_by is null)),
  check ((stopped_at is null) = (stop_reason is null))
);
create index medication_orders_stay_idx on inpatient.medication_orders (stay_id, prescribed_at);
```

Ajoutez les droits du modèle et un déclencheur qui n'autorise que l'arrêt (`stopped_*`), sur l'exemple de `hosp.guard_charge` dans
`services/api/migrations/0015_hospitalization.sql`.

| Route                                   | Droit                | Corps                                                                                                |
| --------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /api/stays/:id/medication-orders`  | `clinical:read`      |                                                                                                      |
| `POST /api/stays/:id/medication-orders` | `prescription:write` | `{ drugCode, dose, doseUnit, route, times, asNeeded, instructions?, startsAt?, endsAt?, overrides }` |
| `POST /api/medication-orders/:id/stop`  | `prescription:write` | `{ reason }`                                                                                         |

Algorithme de création :

1. `stayRef` : séjour `admitted`, sinon 409 `stay_not_admitted`.
2. `requireDrug(tx, drugCode)` : inactif, refusé.
3. Alertes d'allergie et d'interaction sur le nouveau médicament **et** tous les ordres actifs du séjour. Réutilisez `checkLines` de
   `prescriptions/service.ts` ; il refuse deux fois le même médicament : traitez ce cas avant, avec 409 `drug_already_ordered`.
4. Alerte non justifiée : 409 `alerts_require_justification`, même format que les ordonnances.
5. Insertion, audit `inpatient.medication-order` (code du médicament, sans dose), réponse 201.

Changer une dose = arrêter l'ordre et en créer un autre, dans l'écran en une seule action guidée. À l'ordre de sortie, les ordres actifs sont
arrêtés avec le motif « sortie » : consommez l'événement `StayDischarged`.

**Tests** : allergie bloquante puis justifiée ; interaction avec un ordre déjà actif ; même médicament deux fois ; arrêt ; arrêt automatique à la
sortie ; infirmier 403 en prescription ; modification directe refusée par la base.

## P2-04 : administration des médicaments

Prérequis : P2-03. **Migration** : `0028_medication_administrations.sql`.

```sql
create table inpatient.administrations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references inpatient.medication_orders (id),
  -- Prise prévue ; nulle pour « si besoin ».
  scheduled_for timestamptz,
  outcome text not null check (outcome in ('given', 'refused', 'withheld')),
  dose_given numeric(8, 2),
  reason text,
  given_at timestamptz not null,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  check ((outcome = 'given') = (dose_given is not null)),
  check (outcome = 'given' or reason is not null)
);
create unique index administrations_once_idx on inpatient.administrations (order_id, scheduled_for)
  where scheduled_for is not null;
```

- `GET /api/stays/:id/medication-round?date=AAAA-MM-JJ`, droit `clinical:read` : les prises du jour, calculées à partir de `times` avec
  `localToUtc`, et leur résultat.
- `POST /api/medication-orders/:id/administrations`, droit `clinical:write` : `{ scheduledFor?, outcome, doseGiven?, reason?, givenAt? }`.
- Refus : prise non prévue (400 `not_scheduled`), déjà enregistrée (409 `already_recorded`), ordre arrêté avant l'heure (409 `order_stopped`).
- Une dose différente de la dose prescrite exige un motif : 400 `dose_differs`.
- Écran : liste par heure, scan de la carte du patient avant la première prise (`/api/cards/:payload`), en retard en évidence.
- Le délai qui définit « en retard » est une **valeur à valider** (D-04) : réglage nul à la livraison, aucun signalement tant qu'il est nul.

**Tests** : deux infirmiers enregistrent la même prise en même temps, un seul réussit ; prise à 23 h 30 rattachée au bon jour local ; refus sans motif.

**Hors périmètre** : la sortie de stock. Elle dépend de P3-03.

## P2-05 : changement de lit et annulation d'un séjour

**Migration** : `0029_bed_moves.sql`.

```sql
create table hosp.bed_moves (
  id bigint generated always as identity primary key,
  stay_id uuid not null references hosp.stays (id),
  from_bed text not null references hosp.beds (code),
  to_bed text not null references hosp.beds (code),
  reason text not null,
  moved_by text not null,
  moved_by_name text,
  moved_at timestamptz not null default now(),
  check (from_bed <> to_bed)
);
```

| Route                                            | Droit         | Règles                                                                                                         |
| ------------------------------------------------ | ------------- | -------------------------------------------------------------------------------------------------------------- |
| `POST /api/stays/:id/move` `{ bedCode, reason }` | `stay:admit`  | séjour `admitted` ; lit actif et libre, sinon `unknown_bed` ou `bed_occupied`                                  |
| `POST /api/stays/:id/cancel` `{ reason }`        | `stay:manage` | séjour `awaiting_payment` seulement ; forfait payé : 409 `initial_order_paid`, un avoir est d'abord nécessaire |

`admitToBed` contrôle l'occupation avec un `select` : l'index unique partiel protège en cas de course. Interceptez l'erreur `23505` pour répondre
`bed_occupied`. À l'annulation, la demande initiale impayée est annulée par une fonction **exportée par le module orders** (`cancelUnpaidOrderIn`),
et sa facture en attente par le module billing.

**Tests** : deux mutations simultanées vers le même lit ; mutation vers le même lit ; annulation puis nouveau séjour possible.

## P2-06 : évolution médicale et compte rendu de sortie

**Migration** : `0030_stay_documents.sql`. Module `inpatient`.

- `inpatient.progress_notes` : `stay_id`, `patient_id`, `text`, `observed_at`, auteur, `corrects`, `correction_reason`. Ajout seul, comme P2-01.
- `inpatient.discharge_summaries` : `stay_id unique`, `reason`, `course`, `condition_at_exit`, `treatment_at_exit`, `follow_up`, `diagnosis_codes text[]`,
  `outcome` (`home`, `transfer`, `against_advice`, `death`), `status` (`draft`, `signed`), `version`, `signed_by`, `signed_at`.

| Route                                           | Droit                                                                      |
| ----------------------------------------------- | -------------------------------------------------------------------------- |
| `GET` et `POST /api/stays/:id/progress-notes`   | `clinical:read` ; écriture réservée au rôle médecin (`stay:discharge`)     |
| `GET` et `PUT /api/stays/:id/discharge-summary` | `clinical:read`, `stay:discharge` ; `expectedVersion`, 409 `edit_conflict` |
| `POST /api/stays/:id/discharge-summary/sign`    | `stay:discharge` ; au moins un diagnostic                                  |
| `GET /api/stays/:id/discharge-summary/print`    | `clinical:read` ; HTML bilingue, échappé avec `esc` de `common/html.ts`    |

Sortie effective : elle reste possible sans compte rendu signé (le patient ne doit pas être retenu), mais le séjour apparaît dans « Comptes
rendus à signer ». `outcome = death` ouvre le ticket P5-01. Ajoutez les séjours à l'historique (`history.ts`, nouveau type `stay`).

**Tests** : conflit de version ; document signé non modifiable, même par la base ; balise HTML saisie dans un texte échappée à l'impression.

## P2-07 : urgences, tri et suivi

**Migration** : `0031_emergency.sql`. Module `emergency`. **BLOQUÉ pour la mise en service** : l'échelle de tri est choisie par la direction médicale (D-03).
Le code peut être écrit : l'échelle est une donnée.

```sql
create schema emergency;
create table emergency.triage_levels (
  code text primary key,
  rank integer not null unique check (rank between 1 and 9),
  label_fr text not null,
  label_ar text not null,
  target_minutes integer check (target_minutes >= 0),
  validated_by text,
  validated_on date,
  active boolean not null default true
);
create table emergency.triages (
  id uuid primary key default gen_random_uuid(),
  encounter_id uuid not null,
  patient_id uuid not null,
  level_code text not null references emergency.triage_levels (code),
  complaint text not null,
  arrival_mode text not null check (arrival_mode in ('walk', 'ambulance', 'police', 'transfer', 'other')),
  triaged_by text not null,
  triaged_by_name text,
  triaged_at timestamptz not null default now()
);
create index triages_encounter_idx on emergency.triages (encounter_id, triaged_at desc);
create table emergency.outcomes (
  encounter_id uuid primary key,
  patient_id uuid not null,
  outcome text not null check (outcome in ('home', 'hospitalized', 'transfer', 'left', 'death')),
  note text,
  decided_by text not null,
  decided_at timestamptz not null default now()
);
```

Un patient peut être retrié : on ajoute une ligne, la plus récente fait foi.

| Route                                | Droit                                              | Remarque                                                                                             |
| ------------------------------------ | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /api/emergency/board`           | `clinical:read`                                    | patients de la file `URG`, dernier tri, minutes d'attente, dépassement de l'objectif s'il est validé |
| `POST /api/emergency/triages`        | `clinical:write`                                   | `{ encounterId, levelCode, complaint, arrivalMode }` ; admission du service `URG`, sinon 409         |
| `POST /api/emergency/outcomes`       | `clinical:write`                                   | une seule issue par passage                                                                          |
| `GET` et `PUT /api/emergency/levels` | lecture `clinical:read`, écriture `catalog:manage` |                                                                                                      |

- Tri : non triés d'abord, puis par `rank`, puis par heure d'arrivée. Lecture de la file par une fonction exportée d'`appointments/queue.ts`.
- Sans niveau actif, l'écran affiche « Échelle de tri à définir par la direction médicale » et la file reste utilisable par ordre d'arrivée.
- Écran `Emergency.tsx`, identifiant `emergency`, droit `clinical:write`. Accès direct à P1-01, à l'urgence vitale (P0-03) et à la consultation.
- Les surveillances répétées aux urgences utilisent les constantes de la consultation.

**Tests** : ordre du tableau ; retriage ; objectif non validé non affiché ; patient arrivé à 23 h 50 encore présent après minuit ; 403 à l'accueil.

## P2-08 : tarif de nuit par service d'hospitalisation

**BLOQUÉ par Q24** (tarifs et heure de changement de nuit). Ne codez pas avant la réponse.

Conception prévue : colonne `hosp.beds.night_act_code` ; `NIGHT_ACT` devient la valeur par défaut ; chaque nuit est facturée selon le lit occupé à
l'heure fixée (table `hosp.bed_moves`). À modifier : `hospitalization/service.ts` et `Hospitalization.tsx`.

## P2-09 : seuils des constantes selon l'âge

**BLOQUÉ par Q12** pour les valeurs. Le mécanisme peut être livré. **Migration** : `0032_vital_limits_age.sql`.

- `catalog.vital_limits` a pour clé `kind`. Créez `catalog.vital_limits_by_age (kind, age_min_days, age_max_days, warn_min, warn_max, hard_min, hard_max, validated_by, validated_on)`,
  avec une contrainte d'exclusion sur le chevauchement (extension `btree_gist`, à faire valider pour la base hébergée).
- `vitalLimits(tx, ageDays?)` prend la tranche d'âge si elle est validée, sinon la ligne actuelle. Les appels existants ne changent pas.
- Âge inconnu ou estimé : seuils généraux.

**Tests** : nourrisson et adulte, même valeur, réponses différentes ; tranche non validée ignorée ; chevauchement refusé.

**Fait le 28 décembre 2026.** Écran « Catalogues → Seuils des constantes → Seuils selon l'âge » ; routes `POST`, `PUT` et `DELETE /api/catalog/vital-limits/:kind/ages`.

- Un déclencheur remplace la contrainte d'exclusion : même garantie, sans l'extension `btree_gist` à faire installer sur la base hébergée.
- L'âge est celui du **moment de la mesure**, d'après le dossier conservé après une fusion.
- S'applique à la consultation, aux urgences et aux relevés d'hospitalisation. Le suivi de l'enfant et la maternité ont leurs propres saisies, qui refusent
  seulement une valeur impossible : elles n'utilisent pas ces seuils.
- La table est livrée vide. Tant que le chef de pédiatrie n'a rien validé (Q12), un nourrisson est jugé avec les seuils généraux.
