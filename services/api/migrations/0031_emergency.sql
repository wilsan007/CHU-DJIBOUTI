-- Urgences (P2-07) : arrivée, tri, box, surveillance et décision de sortie. Un patient reste au tableau jusqu'à une décision :
-- ni minuit ni la clôture de la consultation ne le font disparaître.
create schema emergency;

-- Échelle de tri : exemple à cinq niveaux SANS délai, à valider ou à remplacer par la direction médicale (décision D-03).
create table emergency.triage_levels (
  code text primary key,
  rank integer not null check (rank between 1 and 9),
  label_fr text not null,
  label_ar text not null,
  -- Délai avant l'examen par un médecin. Aucun retard n'est signalé tant que le niveau n'est pas validé.
  target_minutes integer check (target_minutes between 0 and 1440),
  validated_by text,
  validated_on date,
  active boolean not null default true,
  check ((validated_by is null) = (validated_on is null))
);
create unique index triage_levels_rank_idx on emergency.triage_levels (rank) where active;
insert into emergency.triage_levels (code, rank, label_fr, label_ar) values
  ('N1', 1, 'Niveau 1 : immédiat', 'المستوى 1: فوري'),
  ('N2', 2, 'Niveau 2 : très urgent', 'المستوى 2: عاجل جدًا'),
  ('N3', 3, 'Niveau 3 : urgent', 'المستوى 3: عاجل'),
  ('N4', 4, 'Niveau 4 : peu urgent', 'المستوى 4: قليل الاستعجال'),
  ('N5', 5, 'Niveau 5 : non urgent', 'المستوى 5: غير عاجل');

-- Box d'exemple, à remplacer par ceux du CHU.
create table emergency.boxes (
  code text primary key,
  label_fr text not null,
  label_ar text not null,
  active boolean not null default true
);
insert into emergency.boxes (code, label_fr, label_ar) values
  ('DECHOC', 'Déchocage', 'غرفة الإنعاش الأولي'),
  ('BOX-1', 'Box 1', 'غرفة 1'), ('BOX-2', 'Box 2', 'غرفة 2'), ('BOX-3', 'Box 3', 'غرفة 3');

create table emergency.visits (
  encounter_id uuid primary key,
  patient_id uuid not null,
  arrived_at timestamptz not null default now(),
  arrival_mode text check (arrival_mode in ('walk', 'ambulance', 'police', 'transfer', 'other')),
  box_code text references emergency.boxes (code),
  closed_at timestamptz,
  check (closed_at is null or box_code is null)
);
create unique index visits_one_patient_per_box on emergency.visits (box_code) where closed_at is null;
create index visits_open_idx on emergency.visits (arrived_at) where closed_at is null;
create index visits_closed_idx on emergency.visits (closed_at desc) where closed_at is not null;
create index visits_patient_idx on emergency.visits (patient_id);

-- Un patient peut être retrié : on ajoute une ligne, la plus récente fait foi. `level_code` nul : aucune échelle active ce jour-là.
create table emergency.triages (
  id uuid primary key default gen_random_uuid(),
  encounter_id uuid not null references emergency.visits (encounter_id),
  level_code text references emergency.triage_levels (code),
  complaint text not null,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text
);
create index triages_encounter_idx on emergency.triages (encounter_id, recorded_at desc);

create table emergency.observations (
  id uuid primary key default gen_random_uuid(),
  encounter_id uuid not null references emergency.visits (encounter_id),
  note text,
  observed_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  check ((voided_at is null) = (void_reason is null) and (voided_at is null) = (voided_by is null))
);
create index observations_encounter_idx on emergency.observations (encounter_id, observed_at desc);
create table emergency.observation_vitals (
  observation_id uuid not null references emergency.observations (id),
  kind text not null,
  value numeric not null,
  unit text not null,
  confirmed_unusual boolean not null default false,
  primary key (observation_id, kind)
);

create table emergency.decisions (
  id uuid primary key default gen_random_uuid(),
  encounter_id uuid not null references emergency.visits (encounter_id),
  outcome text not null check (outcome in ('home', 'appointment', 'hospitalized', 'theatre', 'transfer', 'left', 'death')),
  note text,
  destination text,
  happened_at timestamptz not null default now(),
  appointment_id uuid,
  stay_id uuid,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  check ((outcome = 'appointment') = (appointment_id is not null)),
  check ((outcome in ('hospitalized', 'theatre')) = (stay_id is not null)),
  check (outcome <> 'transfer' or destination is not null),
  check ((voided_at is null) = (void_reason is null) and (voided_at is null) = (voided_by is null))
);
create unique index decisions_one_active on emergency.decisions (encounter_id) where voided_at is null;
create index decisions_stay_idx on emergency.decisions (stay_id) where stay_id is not null;

revoke all on schema emergency from public;
revoke all on all tables in schema emergency from public;
grant usage on schema emergency to chu_app;
grant select, insert, update on emergency.triage_levels, emergency.boxes to chu_app;
grant select, insert on emergency.visits, emergency.triages, emergency.observations, emergency.observation_vitals,
  emergency.decisions to chu_app;
-- Un relevé ne se réécrit pas : seules son annulation, la place du patient et sa sortie s'écrivent après coup.
grant update (arrival_mode, box_code, closed_at) on emergency.visits to chu_app;
grant update (voided_at, voided_by, void_reason) on emergency.observations, emergency.decisions to chu_app;
