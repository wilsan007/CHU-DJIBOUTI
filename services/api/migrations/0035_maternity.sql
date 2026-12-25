-- P4-02 : grossesse, travail, accouchement, naissance et suites de couches.
-- Donnée médicale : ajout seul. Une ligne fausse est annulée avec un motif (elle reste lisible), puis ressaisie.

-- Lien entre un enfant et sa mère ; nom provisoire d'un nouveau-né (« Bébé de … ») jusqu'à la déclaration du prénom.
alter table identity.patients add column name_provisional boolean not null default false;
create table identity.relations (
  patient_id uuid not null references identity.patients (id),
  related_id uuid not null references identity.patients (id),
  kind text not null check (kind in ('mother')),
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (patient_id, kind),
  check (patient_id <> related_id)
);
create index relations_related_idx on identity.relations (related_id, kind);
grant select, insert on identity.relations to chu_app;

create schema maternity;

create table maternity.pregnancies (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  status text not null default 'ongoing' check (status in ('ongoing', 'delivered', 'ended')),
  opened_at timestamptz not null default now(),
  opened_by text not null,
  opened_by_name text,
  -- Fin sans accouchement (fausse couche, grossesse suivie ailleurs, dossier ouvert par erreur…).
  ended_on date,
  end_reason text check (end_reason in ('miscarriage', 'ectopic', 'termination', 'transferred', 'error')),
  end_note text,
  check ((status = 'ended') = (end_reason is not null and ended_on is not null))
);
create unique index pregnancies_one_ongoing on maternity.pregnancies (patient_id) where status = 'ongoing';
create index pregnancies_patient_idx on maternity.pregnancies (patient_id, opened_at desc);

-- Renseignements de la grossesse : une modification crée une nouvelle version, l'ancienne reste lisible.
create table maternity.pregnancy_versions (
  pregnancy_id uuid not null references maternity.pregnancies (id),
  version integer not null,
  last_period_on date,
  -- Terme prévu SAISI par la sage-femme ou le médecin : jamais calculé par le logiciel (décision D-07).
  due_on date,
  gravidity integer check (gravidity between 1 and 30),
  parity integer check (parity between 0 and 30),
  blood_group text check (blood_group in ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')),
  history text,
  risks text,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  primary key (pregnancy_id, version)
);

create table maternity.antenatal_visits (
  id uuid primary key default gen_random_uuid(),
  pregnancy_id uuid not null references maternity.pregnancies (id),
  visited_on date not null,
  weeks integer,
  weight_g integer,
  systolic integer,
  diastolic integer,
  fundal_height_cm numeric(4, 1),
  fetal_heart_rate integer,
  fetal_movements boolean,
  presentation text check (presentation in ('cephalic', 'breech', 'transverse', 'unknown')),
  oedema boolean,
  urine_protein text check (urine_protein in ('negative', 'trace', 'positive')),
  urine_sugar text check (urine_sugar in ('negative', 'trace', 'positive')),
  observations text,
  next_visit_on date,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  check ((voided_at is null) = (void_reason is null))
);
create index antenatal_visits_idx on maternity.antenatal_visits (pregnancy_id, visited_on);

create table maternity.labour_records (
  id uuid primary key default gen_random_uuid(),
  pregnancy_id uuid not null references maternity.pregnancies (id),
  observed_at timestamptz not null,
  dilatation_cm numeric(3, 1),
  contractions integer,
  fetal_heart_rate integer,
  systolic integer,
  diastolic integer,
  pulse integer,
  temperature numeric(3, 1),
  waters text check (waters in ('intact', 'clear', 'stained', 'bloody')),
  observations text,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  check ((voided_at is null) = (void_reason is null))
);
create index labour_records_idx on maternity.labour_records (pregnancy_id, observed_at);

create table maternity.deliveries (
  id uuid primary key default gen_random_uuid(),
  pregnancy_id uuid not null unique references maternity.pregnancies (id),
  labour_started_at timestamptz,
  delivered_at timestamptz not null,
  mode text not null check (mode in ('vaginal', 'assisted', 'caesarean')),
  mother_outcome text not null check (mother_outcome in ('well', 'complication', 'transferred', 'deceased')),
  practitioner text not null,
  blood_loss_ml integer,
  placenta_complete boolean,
  perineum text,
  observations text,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text
);
create index deliveries_date_idx on maternity.deliveries (delivered_at desc);

create table maternity.newborns (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references maternity.deliveries (id),
  rank integer not null check (rank between 1 and 9),
  -- Dossier de l'enfant : créé pour une naissance vivante seulement.
  patient_id uuid unique,
  vital_status text not null check (vital_status in ('alive', 'stillborn')),
  sex text not null check (sex in ('female', 'male', 'undetermined')),
  weight_g integer,
  length_cm numeric(4, 1),
  head_cm numeric(4, 1),
  apgar1 integer check (apgar1 between 0 and 10),
  apgar5 integer check (apgar5 between 0 and 10),
  apgar10 integer check (apgar10 between 0 and 10),
  resuscitated boolean,
  observations text,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  unique (delivery_id, rank),
  check ((vital_status = 'alive') = (patient_id is not null))
);

create table maternity.postnatal_visits (
  id uuid primary key default gen_random_uuid(),
  pregnancy_id uuid not null references maternity.pregnancies (id),
  visited_on date not null,
  temperature numeric(3, 1),
  systolic integer,
  diastolic integer,
  pulse integer,
  uterus text check (uterus in ('firm', 'soft')),
  bleeding text check (bleeding in ('normal', 'heavy')),
  wound text check (wound in ('none', 'clean', 'infected')),
  breastfeeding text check (breastfeeding in ('exclusive', 'mixed', 'none', 'difficult')),
  mood text check (mood in ('good', 'sad', 'worrying')),
  observations text,
  next_visit_on date,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  check ((voided_at is null) = (void_reason is null))
);
create index postnatal_visits_idx on maternity.postnatal_visits (pregnancy_id, visited_on);

-- Rectification d'un accouchement ou d'une naissance : une note datée et signée, sans toucher à la ligne d'origine.
create table maternity.amendments (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references maternity.deliveries (id),
  note text not null,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text
);
create index amendments_idx on maternity.amendments (delivery_id, recorded_at);

revoke all on schema maternity from public;
revoke all on all tables in schema maternity from public;
grant usage on schema maternity to chu_app;
grant select, insert on all tables in schema maternity to chu_app;
grant update (status, ended_on, end_reason, end_note) on maternity.pregnancies to chu_app;
grant update (voided_at, voided_by, void_reason)
  on maternity.antenatal_visits, maternity.labour_records, maternity.postnatal_visits to chu_app;
