-- Rééducation : programme prescrit (payé à la caisse comme tout acte), séances planifiées avec un soignant, suivi de chaque séance.
create schema rehab;

-- Le service « REEDU » du catalogue est créé par l'administrateur (écran Catalogue) : ses actes se prescrivent en programme.

create table rehab.programs (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null references hosp.stays (id),
  patient_id uuid not null,
  -- Demande de prestations : les séances se planifient seulement quand la caisse l'a libérée.
  order_id uuid not null unique,
  order_number text not null,
  act_code text not null,
  act_label text not null,
  goals text not null,
  sessions_planned integer not null check (sessions_planned between 1 and 50),
  status text not null default 'active' check (status in ('active', 'done', 'stopped')),
  stop_reason text,
  prescribed_by text not null,
  prescribed_by_name text,
  prescribed_at timestamptz not null default now(),
  check ((status = 'stopped') = (stop_reason is not null))
);
create index programs_stay_idx on rehab.programs (stay_id);
create table rehab.sessions (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references rehab.programs (id),
  patient_id uuid not null,
  therapist_id text not null,
  therapist_name text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'planned' check (status in ('planned', 'done', 'missed', 'cancelled')),
  -- Travail fait et tolérance (séance faite), ou motif (séance manquée ou annulée).
  note text,
  closed_by text,
  closed_by_name text,
  closed_at timestamptz,
  created_by text not null,
  check (ends_at > starts_at),
  check ((status = 'planned') = (closed_at is null)),
  check (status = 'planned' or note is not null),
  constraint sessions_patient_free exclude using gist (patient_id with =, tstzrange(starts_at, ends_at) with &&)
    where (status in ('planned', 'done'))
);
create index sessions_program_idx on rehab.sessions (program_id, starts_at);

revoke all on schema rehab from public;
revoke all on all tables in schema rehab from public;
grant usage on schema rehab to chu_app;
grant select, insert, update on rehab.programs, rehab.sessions to chu_app;
