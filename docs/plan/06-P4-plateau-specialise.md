# P4 : bloc, maternité, sang, réanimation, vaccination

Chaque module suit P2-01 pour la structure et [`01-modeles.md`](01-modeles.md) pour les droits et les écrans. Avant de commencer un ticket, faites relire le
parcours décrit ici par un professionnel du service : c'est une proposition de conception, pas un protocole médical.

## P4-01 : bloc opératoire et anesthésie

**Migration** : `0034_theatre.sql`. Module `theatre`. Décision D-06 (contenu exact des fiches) avant la mise en service.

```sql
create schema theatre;
create table theatre.counters (name text primary key, value bigint not null default 0);
create extension if not exists btree_gist;
create table theatre.rooms (
  code text primary key, label_fr text not null, label_ar text not null, active boolean not null default true
);
create table theatre.operations (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  patient_id uuid not null,
  stay_id uuid,
  -- Ticket libéré par la caisse (ou urgence vitale) : sans lui, pas d'intervention.
  ticket_id uuid not null unique,
  act_code text not null,
  room_code text references theatre.rooms (code),
  starts_at timestamptz,
  ends_at timestamptz,
  status text not null default 'to_schedule'
    check (status in ('to_schedule', 'scheduled', 'in_progress', 'done', 'cancelled')),
  surgeon_id text, surgeon_name text, anaesthetist_id text, anaesthetist_name text,
  started_at timestamptz, finished_at timestamptz, cancel_reason text,
  check ((starts_at is null) = (ends_at is null)),
  check (ends_at is null or ends_at > starts_at),
  -- Une salle ne reçoit qu'une intervention à la fois, garanti par la base.
  exclude using gist (room_code with =, tstzrange(starts_at, ends_at) with &&)
    where (status in ('scheduled', 'in_progress'))
);
create table theatre.checklists (
  operation_id uuid not null references theatre.operations (id),
  phase text not null check (phase in ('sign_in', 'time_out', 'sign_out')),
  answers jsonb not null,
  completed_by text not null, completed_by_name text,
  completed_at timestamptz not null default now(),
  primary key (operation_id, phase)
);
create table theatre.reports (
  operation_id uuid not null references theatre.operations (id),
  kind text not null check (kind in ('surgery', 'anaesthesia')),
  text text not null,
  signed_by text not null, signed_by_name text,
  signed_at timestamptz not null default now(),
  primary key (operation_id, kind)
);
```

`btree_gist` doit être disponible sur la base hébergée : vérifiez avant. Sinon, verrouillez la salle avec `for update` et contrôlez le chevauchement.

**Alimentation** : un consommateur de `ServiceOrderReleased` crée l'intervention quand le ticket vise un service de bloc (code configurable, `BLOC` par
défaut ; créez-le au catalogue). Suivez l'exemple d'`imaging/consumers.ts`.

| Route                               | Droit                      | Règles                                                                     |
| ----------------------------------- | -------------------------- | -------------------------------------------------------------------------- |
| `GET /api/theatre/operations?date=` | `theatre:read`             | programme par salle                                                        |
| `POST /:id/schedule`                | `theatre:manage`           | chevauchement : 409 `room_busy`                                            |
| `PUT /:id/checklist/:phase`         | `theatre:manage`           | ordre imposé ; une phase validée ne change plus                            |
| `POST /:id/start`                   | `theatre:manage`           | phases `sign_in` et `time_out` complètes, sinon 409 `checklist_incomplete` |
| `POST /:id/finish`                  | `theatre:manage`           | phase `sign_out` ; termine le ticket par `completeTicketIn`                |
| `POST /:id/reports`                 | `clinical:write` (médecin) | signé, non modifiable                                                      |
| `POST /:id/cancel`                  | `theatre:manage`           | motif ; l'avoir se fait à la caisse                                        |

Droits : `theatre:read` et `theatre:manage` pour `doctor` et `nurse`. La liste de contrôle est une **liste d'éléments configurable**
(`theatre.checklist_items`), à remplir par le CHU à partir de la liste de l'OMS qu'il aura adoptée. En urgence vitale, l'intervention démarre avec une
liste incomplète si un motif est écrit ; ce cas est tracé.

**Tests** : ticket payé crée une intervention, une seule fois si l'événement est rejoué ; chevauchement refusé, y compris en simultané ; démarrage bloqué ;
consommation de stock à la fin par la recette de l'acte ; compte rendu protégé par la base.

## P4-02 : maternité, grossesse et accouchement

**Migration** : `0035_maternity.sql`. Module `maternity`. Décision D-07.

> **Fait.** Écran « Maternité ». Différences avec le texte ci-dessous : le dossier de grossesse est versionné (`maternity.pregnancy_versions`) ; les visites après la
> naissance (`maternity.postnatal_visits`) et les corrections d'accouchement (`maternity.amendments`) sont ajoutées ; une ligne fausse s'annule avec un motif
> et reste visible. P4-02 n'attend pas P2-07 : la maternité ne dépend pas du tri des urgences. **Reste à fournir par le CHU (D-07)** : fiches relues, ligne
> d'alerte du travail, texte officiel du certificat de naissance (non réalisé).

| Table                        | Contenu                                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maternity.pregnancies`      | `patient_id`, `status` (`ongoing`, `delivered`, `ended`), dernières règles, terme prévu **saisi**, gestité, parité, groupe sanguin déclaré ; une seule grossesse `ongoing` par patiente (index partiel) |
| `maternity.antenatal_visits` | grossesse, consultation, semaine, poids, tension, hauteur utérine, bruits du cœur, observations ; ajout seul                                                                                            |
| `maternity.labour_records`   | heure, dilatation, contractions, bruits du cœur, tension, pouls, auteur ; ajout seul                                                                                                                    |
| `maternity.deliveries`       | grossesse, début, mode (`vaginal`, `assisted`, `caesarean`), issue maternelle, praticien, observations                                                                                                  |
| `maternity.newborns`         | accouchement, rang, `patient_id` du bébé, sexe, poids, Apgar à 1, 5 et 10 minutes, `vital_status` (`alive`, `stillborn`)                                                                                |

- **Le terme prévu n'est pas calculé** sans formule validée. Il est saisi par la sage-femme.
- Naissance vivante : le dossier du bébé est créé par une nouvelle fonction du module identity, `createNewbornIn(tx, ctx, { motherId, sex, birthDate })`,
  dans la même transaction. Nom provisoire « Bébé de … ». Lien mère et enfant dans `identity.relations (patient_id, related_id, kind)`.
- Jumeaux : plusieurs lignes, rang unique par accouchement.
- Droits : `maternity:read` et `maternity:write` pour `doctor` et `nurse`. Si le CHU veut un rôle de sage-femme, suivez la section 5 des modèles.
- Le partogramme affiche les mesures en fonction du temps. Aucune ligne d'alerte tant que la direction médicale ne l'a pas validée.
- Certificat de naissance imprimable : texte officiel à fournir par le CHU.

| Route                                                      | Rôle                         |
| ---------------------------------------------------------- | ---------------------------- |
| `GET` et `POST /api/patients/:id/pregnancies`              | ouvrir et consulter          |
| `POST /api/pregnancies/:id/visits`, `/labour`, `/delivery` | suivi, travail, accouchement |
| `POST /api/deliveries/:id/newborns`                        | déclarer un enfant           |

**Tests** : deux grossesses en cours refusées ; accouchement de jumeaux ; échec au second enfant annule tout si envoyé ensemble ; mort-né sans dossier
patient actif ; dossier du bébé retrouvé depuis la mère ; 403 pour `reception`, `cashier`, `direction`.

## P4-03 : nouveau-né et pédiatrie

**Migration** : `0052_child_health.sql`. Module `childhealth`. Prérequis : P4-02. Décision D-07.

> **Fait.** Écran « Carnet de l'enfant » (`Child.tsx`), de la naissance à la veille des 6 ans.

- `childhealth.visits` : poids, taille, **tour de tête**, tour de bras, température, alimentation, prochain rendez-vous. Une taille ou un tour de tête plus petit
  que le précédent demande une confirmation (409 `value_needs_confirmation`) : c'est une faute de frappe probable, pas un seuil médical.
- `childhealth.items` : 68 examens (naissance, dépistages, examen du corps, développement, prévention), **sans âge**. Un âge s'ajoute avec le nom de la personne
  qui le valide ; le rappel apparaît alors dans le carnet.
- `childhealth.results` : résultats, avec historique et annulation motivée.
- `childhealth.growth_references` : courbes **importées** par CSV (source à choisir par le CHU), tout ou rien. Sans elles, seules les mesures de l'enfant s'affichent.
- Carnet imprimable en français et en arabe. Prénom posé une seule fois ; mère reliée à la naissance ou à la main.
- **Aucun calcul automatique de dose.** L'affichage du dernier poids dans une prescription reste à faire avec P2-03.

## P4-04 : vaccination

**Migration** : `0036_vaccination.sql`. Module `vaccination`. Décision D-08 (calendrier national).

> **Fait.** 13 noms de vaccins sont livrés, **sans calendrier**. En plus du texte ci-dessous : `vaccination.reactions` (signes, gravité, soins, suite, déclaration à
> l'autorité sanitaire), avertissement avant une dose qui suit une réaction grave, choix du lot par l'agent, et carnet aussi disponible pour la femme enceinte.

- `vaccination.vaccines (code, label_fr, label_ar, drug_code, active)`.
- `vaccination.schedule (vaccine_code, dose_no, min_age_days, max_age_days, min_interval_days, validated_by, validated_on)`, **vide** à la livraison.
- `vaccination.doses` : patient, vaccin, rang, date, lot, voie, site, administré par, `source` (`here`, `declared`). Ajout seul, correction par nouvelle ligne.
- `GET` et `POST /api/patients/:id/vaccinations`, droits `clinical:read` et `clinical:write`. Avec `source = here`, le lot est obligatoire et sort du
  stock du service par `consumeIn`, dans la même transaction. Lot périmé : 409 `lot_expired`.
- Doses dues calculées seulement avec un calendrier validé.

**Tests** : lot périmé ; stock insuffisant ; dose déclarée sans lot ; carnet imprimable ; calendrier vide sans erreur.

## P4-05 : banque du sang

**Migration** : `0037_blood_bank.sql`. Module `blood`. Décision D-09. **Relecture obligatoire par le responsable de la transfusion avant tout usage.**

> **Fait, livré éteint.** Écran « Banque du sang », onglet « Transfusion » du séjour, réglages dans « Catalogues ». En plus du texte ci-dessous : examens du don et
> sortie de quarantaine par le biologiste, retour et élimination d'une poche, rappel d'un don, blocage et déblocage d'une demande, histoire de chaque poche.
> Choix faits : les deux déterminations du groupe viennent de **deux prélèvements** ; la première reste cachée ; l'épreuve est exigée pour tous les produits ; la
> seconde personne confirme avec **son propre compte** ; l'urgence vitale lève l'épreuve **et rien d'autre** ; deux dossiers aux groupes différents ne se fusionnent
> pas ; un groupe déclaré ailleurs (maternité) n'est jamais utilisé. Les globules rouges suivent la règle ABO et rhésus, écrite dans la base ; le plasma et les
> plaquettes attendent une table validée. Aucune durée, aucun délai, aucun examen n'est fourni : sans eux, l'action bloque et le dit. Questions : Q44 et Q45.

| Table                  | Contenu                                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `blood.units`          | numéro de poche **unique**, produit, groupe et rhésus, date de péremption, statut (`quarantine`, `available`, `reserved`, `issued`, `transfused`, `discarded`) |
| `blood.patient_groups` | deux déterminations indépendantes, par deux personnes différentes                                                                                              |
| `blood.requests`       | patient, produit, quantité, urgence, prescripteur                                                                                                              |
| `blood.crossmatches`   | demande, poche, résultat (`compatible`, `incompatible`), auteur                                                                                                |
| `blood.transfusions`   | poche, patient, début, fin, deux vérificateurs, réaction, observations                                                                                         |

Règles garanties par le code **et** par la base quand c'est possible :

1. Une poche ne va qu'à un seul patient ; changement d'état avec `for update`.
2. Délivrance seulement avec deux déterminations de groupe concordantes et une épreuve compatible datée. La durée de validité de l'épreuve est une valeur à valider.
3. Au lit : scan de la carte du patient et de la poche ; deux personnes différentes confirment. `verified_by <> second_verified_by` est une contrainte de la table.
4. Urgence absolue sans épreuve : possible sur décision d'un médecin, avec justification, et signalée au tableau de bord.
5. Une réaction ouvre un incident (P5-02) et bloque les autres poches de la même demande.
6. **Le logiciel n'affiche pas « compatible » de lui-même** : il montre le résultat saisi par le laboratoire.

**Tests** : poche délivrée deux fois en même temps ; même personne pour les deux contrôles ; mauvaise carte scannée ; poche périmée ; traçabilité de la
poche au patient et du patient aux poches.

## P4-06 : réanimation

Prérequis : P2-02, P2-04. **Migration** : `0038_icu.sql`. Décision D-10.

> **Fait.** Onglet « Surveillance 24 h » du séjour. En plus du texte ci-dessous : liste de surveillance réglable (`catalog.icu_items`), livrée avec des
> noms seulement, sans borne ni score, « à valider » ; dispositifs posés et retirés (`nursing.device_events`) ; relève à recevoir par une autre personne
> (`nursing.handovers`). L'entrée et la sortie de réanimation se lisent sur les changements de lit : rien n'est saisi à part. Le niveau d'un lit occupé ne
> change pas. Une correction est une ligne de plus ; une annulation est une correction sans valeur. Un score éventuel est saisi, jamais calculé.

- Lits : colonne `hosp.beds.level` (`ward`, `intermediate`, `icu`).
- `nursing.fluid_balance` : entrée ou sortie, type, volume en ml, heure ; ajout seul. Bilan par 24 heures, à partir d'une heure réglable.
- `nursing.device_settings` : appareil, paramètre, valeur, unité, heure ; ajout seul.
- Écran : la feuille de soins en vue par heure sur 24 heures. Il **réutilise** P2-02.
- Aucun score calculé (D-10). Aucune connexion aux moniteurs dans ce ticket.

**Tests** : bilan sur un changement de jour ; volume négatif refusé ; correction conservée.
