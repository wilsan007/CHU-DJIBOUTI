-- P6-08 : fiches papier de secours et ressaisie après une panne.
-- Une fiche a un numéro et des lignes numérotées : une ligne se ressaisit une seule fois, quelle que soit la personne.
-- Aucune valeur de soin n'est gardée ici : le soin est dans le module concerné, cette table dit seulement d'où il vient.
create schema downtime;
create table downtime.counters (name text primary key, value bigint not null default 0);
-- Les reçus ont leur propre suite, sans mélange avec les autres fiches : un reçu manquant se voit.
insert into downtime.counters (name) values ('sheet'), ('receipt');

create table downtime.outages (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null,
  ended_at timestamptz not null,
  note text,
  declared_by text not null,
  declared_by_name text,
  declared_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by text,
  closed_by_name text,
  closing_note text,
  check (ended_at > started_at),
  check ((closed_at is null) = (closed_by is null)),
  -- Deux personnes qui déclarent la même panne : une seule déclaration passe.
  constraint outages_no_overlap exclude using gist (tstzrange(started_at, ended_at) with &&)
);

-- Fiches imprimées par le système. Ajout seul.
create table downtime.sheets (
  number text primary key,
  form text not null check (form in ('ward', 'admission', 'record', 'order', 'receipt')),
  ward text,
  stay_id uuid references hosp.stays (id),
  patient_id uuid,
  printed_by text not null,
  printed_by_name text,
  printed_at timestamptz not null default now(),
  check ((form = 'ward') = (stay_id is not null)),
  check ((stay_id is null) = (patient_id is null)),
  check ((stay_id is null) = (ward is null))
);
create index downtime_sheets_ward_idx on downtime.sheets (ward, printed_at desc) where ward is not null;

create table downtime.entries (
  id uuid primary key default gen_random_uuid(),
  outage_id uuid not null references downtime.outages (id),
  -- Numéro imprimé, ou numéro « M-… » écrit à la main sur une fiche sans numéro.
  sheet_number text not null,
  line smallint not null check (line between 1 and 999),
  kind text not null check (kind in ('record', 'administration', 'prescription', 'note', 'bed', 'admission', 'order', 'payment', 'void')),
  -- « started » : la fiche est prise par une personne, qui fait la saisie dans l'écran habituel puis donne son numéro.
  status text not null check (status in ('started', 'done', 'abandoned')),
  -- Heure réelle, écrite sur le papier. `recorded_at` est l'heure de la ressaisie.
  occurred_at timestamptz not null,
  paper_amount integer check (paper_amount >= 0),
  entity_type text,
  entity_id text,
  reference text,
  stay_id uuid references hosp.stays (id),
  patient_id uuid,
  note text,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  finished_at timestamptz,
  finished_by text,
  finished_by_name text,
  check ((entity_id is null) = (entity_type is null)),
  check (kind = 'void' or (status = 'done') = (entity_id is not null)),
  check ((status = 'started') = (finished_at is null)),
  check ((kind = 'payment') = (paper_amount is not null))
);
create unique index entries_line_idx on downtime.entries (sheet_number, line) where status <> 'abandoned';
create unique index entries_entity_idx on downtime.entries (entity_type, entity_id) where entity_id is not null;
create index entries_outage_idx on downtime.entries (outage_id, recorded_at);
create index entries_stay_idx on downtime.entries (stay_id) where stay_id is not null;

revoke all on schema downtime from public;
revoke all on all tables in schema downtime from public;
grant usage on schema downtime to chu_app;
grant select, update on downtime.counters to chu_app;
grant select, insert on downtime.sheets, downtime.outages, downtime.entries to chu_app;
grant update (started_at, ended_at, closed_at, closed_by, closed_by_name, closing_note) on downtime.outages to chu_app;
grant update (status, entity_type, entity_id, reference, stay_id, patient_id, note, finished_at, finished_by, finished_by_name)
  on downtime.entries to chu_app;
