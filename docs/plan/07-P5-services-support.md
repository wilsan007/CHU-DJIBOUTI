# P5 : décès, qualité, dialyse, cancérologie et services de support

## P5-01 : décès et morgue

**Migration** : `0039_mortuary.sql`. Module `mortuary`. Décision D-11 (certificat officiel, règles de remise).

```sql
create schema mortuary;
create table mortuary.counters (name text primary key, value bigint not null default 0);
create table mortuary.deaths (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  patient_id uuid not null unique,
  stay_id uuid,
  died_at timestamptz not null,
  place text not null check (place in ('ward', 'emergency', 'theatre', 'arrival', 'other')),
  cause_codes text[] not null default '{}',
  medico_legal boolean not null default false,
  certified_by text not null, certified_by_name text,
  certified_at timestamptz not null default now()
);
create table mortuary.custody (
  death_id uuid primary key references mortuary.deaths (id),
  location text not null,
  received_by text not null, received_at timestamptz not null default now(),
  released_to text, released_document text, released_by text, released_at timestamptz,
  check ((released_at is null) = (released_to is null))
);
```

| Route                                      | Droit                                                                   |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| `POST /api/deaths`                         | `stay:discharge` (médecin), avec confirmation forte à l'écran           |
| `POST /api/deaths/:id/custody`, `/release` | nouveau droit `mortuary:manage`                                         |
| `GET /api/deaths?from=&to=`                | `mortuary:manage` ; `GET /api/deaths/:id/certificate` pour l'impression |

Événement `PatientDied { deathId, diedAt }`. Consommateurs : annuler les rendez-vous à venir, les rappels et l'attente ; arrêter les ordres de médicament ;
désactiver l'accès au portail patient. **Aucun message automatique à la famille.** Une facture impayée ne bloque pas la remise du corps sans décision
écrite du CHU (D-11). Cas médico-légal : remise bloquée tant que l'autorisation n'est pas enregistrée.

Une déclaration par erreur se corrige par une annulation motivée réservée à l'administration, tracée. Elle ne se supprime pas.

**Tests** : aucun rappel envoyé après un décès ; deux déclarations ; décès daté dans le futur ; remise médico-légale bloquée.

**Fait** (mise en service : D-11, Q42 et Q43). Module `mortuary`, écran `Deaths.tsx`, pièces communes dans `deaths.tsx`. Les tables de la migration font foi : elles
diffèrent du bloc ci-dessus (médico-légal « pas encore dit », enfant mort-né, places, vérifications, annulation, registre qui ne s'efface pas). En plus du ticket :

- décès aux urgences sans séjour, personne arrivée décédée ou non identifiée, enfant mort-né inscrit depuis l'accouchement ;
- séjour fermé, lit rendu, facture due gardée, opérations et ordonnances arrêtées ; mention « Décédé le … » là où le patient est montré ou choisi, tout nouvel acte refusé ;
- correction motivée par un médecin ; annulation motivée par l'administration, qui rouvre le séjour ou le passage aux urgences ;
- cause lue des seuls médecins ; direction : des nombres sans nom ; deux dossiers déclarés décédés ne se fusionnent pas ;
- imprimé marqué « document interne, à valider » et liste des vérifications livrée vide, tant que le CHU n'a pas répondu.

## P5-02 : événements indésirables et hygiène

**Migration** : `0066_quality.sql`. Module `quality`. Décision D-12.

- `quality.incidents` : numéro, type, gravité, service, date, description, patient **facultatif**, déclarant **facultatif** (déclaration anonyme possible),
  statut (`reported`, `analysing`, `closed`). `quality.actions` : mesure, responsable, échéance, date de réalisation.
- `quality.infections` : séjour, site, germe en texte, date, acquise à l'hôpital ou non, isolement.
- Tout agent connecté déclare (`incident:report`). Un nouveau rôle ou droit `quality:manage` analyse. Si la déclaration est anonyme, **l'audit n'enregistre pas
  l'identité** : utilisez un auteur technique `anonyme` et testez-le.
- Indicateurs sans nom pour la direction.

**Tests** : déclaration anonyme introuvable par l'audit et par la clé d'idempotence (n'envoyez pas l'en-tête pour cette route, et ne journalisez pas l'auteur) ; droits.

## P5-03 : séances (dialyse et chimiothérapie)

**Migration** : `0072_sessions.sql`. Module `sessions`, commun aux deux activités. Décisions D-13 (dialyse) et D-14 (cancérologie).

- `sessions.stations` (poste ou fauteuil), `sessions.programmes` (patient, type, fréquence, médecin), `sessions.sessions` (programme, poste, début, fin, statut, poids
  avant et après, observations), avec la même contrainte d'exclusion que P4-01 pour éviter deux patients sur un poste.
- Chaque séance correspond à un acte payé à la caisse, ou pris en charge.
- **Chimiothérapie : planification et compte rendu seulement.** Aucune dose, aucun protocole et aucun calcul de surface corporelle dans ce plan. La
  prescription de chimiothérapie demande un projet séparé, avec double validation par un pharmacien et un médecin.

**Tests** : chevauchement ; absence ; séance sans paiement refusée ; statuts.

**Réalisé** (27 décembre 2026), sans attendre P4-01 : la contrainte d'exclusion existait déjà pour les rendez-vous.

- Droits `session:read`, `session:prescribe` (médecin), `session:plan` (médecin, infirmier), `session:run` (infirmier). Écran « Dialyse et chimiothérapie ».
- La base refuse deux séances en même temps sur un poste **et** pour un patient ; une séance terminée ou annulée ne change plus.
- Le médecin choisit l'acte du catalogue (catégorie « autre »). Une demande peut porter plusieurs séances : chaque séance commencée utilise une unité
  payée, et le ticket se termine avec la dernière. Il ne se termine plus à la main tant qu'il reste des séances à faire dans un programme en cours.
- Le stock sort à la fin de **chaque** séance (événement `TreatmentSessionCompleted`), pas en une fois à la fin du ticket.
- Les autres modules passent par `modules/sessions/interface.ts` ; ce fichier n'importe aucun module, sinon les tickets et les séances s'appelleraient en rond.

## P5-04 à P5-07 : supports

Ces quatre tickets ont la même forme : une migration, un module, un écran, un droit de gestion. Les agents des services déclarent, le gestionnaire traite.

| Ticket              | Migration                | Tables principales                                                                              | Droit                  | Points d'attention                                                                                 |
| ------------------- | ------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------- |
| P5-04 Biomédical    | `0064_biomedical.sql`    | `assets` (inventaire, service, état), `maintenance_plans` (périodicité saisie), `interventions` | `biomedical:manage`    | tout agent signale une panne ; un appareil hors service est visible à l'imagerie et au laboratoire |
| P5-05 Stérilisation | `0043_sterilization.sql` | `trays` (plateaux), `cycles` (machine, numéro, résultat), `cycle_trays`                         | `sterilization:manage` | un cycle non conforme retire tous ses plateaux ; lien plateau et intervention (P4-01)              |
| P5-06 Repas         | `0044_meals.sql`         | `diets` (régimes), `stay_diets` (historique), `meal_services`                                   | `meals:manage`         | la cuisine voit le lit et le régime, **pas** le diagnostic ; nom selon décision D-15               |
| P5-07 Ambulances    | `0065_ambulance.sql`     | `vehicles`, `missions` (appel, départ, arrivée, équipe)                                         | `ambulance:manage`     | un véhicule a une seule mission active (index partiel) ; l'arrivée préremplit P2-07                |

**Biens durables ordinaires** (27 décembre 2026, `0042_assets.sql`, module `assets`, écran « Biens et pannes ») : mobilier, informatique, véhicules, hors ticket.
Les appareils médicaux restent dans P5-04 : un appareil n'est jamais dans les deux inventaires. Droits : `asset:read` et `asset:report` pour tout agent sauf la
direction, `asset:manage` pour le magasinier et l'administrateur. **P5-07** : les ambulances sont
seulement dans `ambulance.vehicles` ; `assets` les refuse et garde les autres véhicules.

**P5-06, fait** (28 décembre 2026, module `meals`, écran « Cuisine », onglets « Repas » de l'hospitalisation, du séjour et des catalogues). Le lit, le régime,
les allergies, le jeûne et les opérations sont relus à chaque affichage : la commande ne garde que la décision. À la préparation, la cuisine fige ce
qu'elle a lu ; tout écart ensuite s'affiche comme un changement à prendre en compte. Rôle nouveau `kitchen` (`meals:manage`), droit `meals:order` pour
médecins et infirmiers. Régimes, textures, aliments, repas, heures et menus sont livrés **vides** (D-15, Q48, Q49).

Pour chacun : liste, création, changement d'état avec `for update`, audit, tests des droits, de la concurrence et des transitions interdites.

## P5-08 : congés et bloc de garde du personnel

Prérequis : réponse à **Q30** et **Q32**. **Migration** : `0046_leave_balances.sql`.

- `staff.leave_entitlements (staff_id, year, kind, days)` et `staff.holidays (day, label_fr, label_ar)`, saisis par les ressources humaines.
- Le solde est **calculé** : droit moins jours approuvés, hors jours fériés et repos. Il n'est pas stocké.
- Une demande qui dépasse le solde reste possible ; l'écran avertit et la personne qui approuve décide.

**Tests** : congé à cheval sur deux années ; jour férié ; annulation qui rend les jours.
