-- P4-04 : carnet de vaccination, calendrier et réactions après un vaccin.
create schema vaccination;

-- Liste de NOMS de vaccins, à relire par le CHU. Aucun âge ni délai ici : le calendrier est une donnée à part.
create table vaccination.vaccines (
  code text primary key check (code ~ '^[A-Z0-9-]{2,20}$'),
  label_fr text not null,
  label_ar text not null,
  -- Article du stock (médicament) : s'il est renseigné, chaque dose faite ici sort du stock, lot par lot.
  item_code text,
  active boolean not null default true
);
insert into vaccination.vaccines (code, label_fr, label_ar) values
  ('BCG', 'BCG (tuberculose)', 'بي سي جي (السل)'),
  ('HEPB', 'Hépatite B', 'التهاب الكبد ب'),
  ('VPO', 'Poliomyélite, vaccin oral', 'شلل الأطفال (فموي)'),
  ('VPI', 'Poliomyélite, vaccin injectable', 'شلل الأطفال (حقن)'),
  ('PENTA', 'Pentavalent (diphtérie, tétanos, coqueluche, hépatite B, Hib)', 'الخماسي (الخناق، الكزاز، السعال الديكي، التهاب الكبد ب، المستدمية النزلية)'),
  ('PCV', 'Pneumocoque', 'المكورات الرئوية'),
  ('ROTA', 'Rotavirus', 'فيروس الروتا'),
  ('RR', 'Rougeole et rubéole', 'الحصبة والحصبة الألمانية'),
  ('MEN', 'Méningocoque', 'المكورات السحائية'),
  ('FJ', 'Fièvre jaune', 'الحمى الصفراء'),
  ('TD', 'Tétanos et diphtérie', 'الكزاز والخناق'),
  ('HPV', 'Papillomavirus', 'فيروس الورم الحليمي'),
  ('RAGE', 'Rage', 'داء الكلب');

-- Calendrier : VIDE à la livraison (décision D-08). Aucune dose « à faire » n'est calculée sans calendrier validé.
create table vaccination.schedule (
  vaccine_code text not null references vaccination.vaccines (code),
  dose_no integer not null check (dose_no between 1 and 10),
  min_age_days integer not null check (min_age_days >= 0),
  max_age_days integer check (max_age_days > min_age_days),
  min_interval_days integer check (min_interval_days > 0),
  validated_by text not null,
  validated_on date not null,
  primary key (vaccine_code, dose_no)
);

create table vaccination.doses (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  vaccine_code text not null references vaccination.vaccines (code),
  dose_no integer not null check (dose_no between 1 and 10),
  given_on date not null,
  -- here : faite dans l'établissement ; declared : recopiée d'un carnet ou déclarée par la famille.
  source text not null check (source in ('here', 'declared')),
  lot_number text,
  lot_expires_on date,
  stock_lot_id uuid,
  route text check (route in ('oral', 'intramuscular', 'subcutaneous', 'intradermal')),
  site text check (site in ('left_arm', 'right_arm', 'left_thigh', 'right_thigh', 'mouth')),
  observations text,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  check (source = 'declared' or (lot_number is not null and lot_expires_on is not null)),
  check ((voided_at is null) = (void_reason is null))
);
create unique index doses_once on vaccination.doses (patient_id, vaccine_code, dose_no) where voided_at is null;

create table vaccination.reactions (
  id uuid primary key default gen_random_uuid(),
  dose_id uuid not null references vaccination.doses (id),
  patient_id uuid not null,
  started_on date not null,
  kinds text[] not null check (
    cardinality(kinds) > 0 and kinds <@ array['fever', 'local', 'crying', 'rash', 'vomiting', 'lethargy', 'seizure',
      'breathing', 'anaphylaxis', 'abscess', 'other']),
  severity text not null check (severity in ('mild', 'moderate', 'severe')),
  description text,
  care text,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  -- Suite de la réaction : seuls champs qui évoluent, chaque changement est tracé dans l'audit.
  outcome text not null default 'ongoing' check (outcome in ('ongoing', 'recovered', 'sequelae', 'hospitalised', 'deceased')),
  -- Déclaration à l'autorité sanitaire, faite hors du logiciel : date notée ici.
  reported_on date,
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  check ((voided_at is null) = (void_reason is null))
);
create index reactions_dose_idx on vaccination.reactions (dose_id);
create index reactions_patient_idx on vaccination.reactions (patient_id);

revoke all on schema vaccination from public;
revoke all on all tables in schema vaccination from public;
grant usage on schema vaccination to chu_app;
grant select, insert, update on vaccination.vaccines to chu_app;
grant select, insert, delete on vaccination.schedule to chu_app;
grant select, insert on vaccination.doses, vaccination.reactions to chu_app;
grant update (voided_at, voided_by, void_reason) on vaccination.doses to chu_app;
grant update (outcome, reported_on, voided_at, voided_by, void_reason) on vaccination.reactions to chu_app;
