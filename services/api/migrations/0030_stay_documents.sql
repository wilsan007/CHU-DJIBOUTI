-- Tournées, notes d'évolution du médecin et compte rendu d'hospitalisation.
create table inpatient.rounds (
  id uuid primary key default gen_random_uuid(),
  ward text not null,
  doctor_id text not null,
  doctor_name text not null,
  nurse_id text,
  nurse_name text,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'planned' check (status in ('planned', 'done', 'cancelled')),
  -- Patients non vus à la fin, ou motif d'annulation.
  closing_note text,
  closed_by text,
  closed_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (nurse_id is null or nurse_id <> doctor_id),
  check ((status = 'planned') = (closed_at is null))
);
create index rounds_time_idx on inpatient.rounds (starts_at);

create table inpatient.progress_notes (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null references hosp.stays (id),
  patient_id uuid not null,
  round_id uuid references inpatient.rounds (id),
  text text not null,
  observed_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  corrects uuid unique references inpatient.progress_notes (id),
  correction_reason text,
  check ((corrects is null) = (correction_reason is null))
);
create index progress_notes_stay_idx on inpatient.progress_notes (stay_id, observed_at desc);
create index progress_notes_round_idx on inpatient.progress_notes (round_id) where round_id is not null;

create table inpatient.discharge_summaries (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null unique references hosp.stays (id),
  patient_id uuid not null,
  reason text not null default '',
  course text not null default '',
  condition_at_exit text not null default '',
  treatment_at_exit text not null default '',
  follow_up text not null default '',
  diagnosis_codes text[] not null default '{}',
  outcome text check (outcome in ('home', 'transfer', 'against_advice', 'death')),
  status text not null default 'draft' check (status in ('draft', 'signed')),
  version integer not null default 1,
  updated_by text not null,
  updated_at timestamptz not null default now(),
  signed_by text,
  signed_by_name text,
  signed_at timestamptz,
  check ((status = 'signed') = (signed_at is not null and signed_by is not null)),
  check (status = 'draft' or (outcome is not null and cardinality(diagnosis_codes) > 0))
);
create function inpatient.guard_summary() returns trigger language plpgsql as $$
begin
  if old.status = 'signed' then
    raise exception 'Un compte rendu signé ne se modifie pas.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger summaries_guard before update on inpatient.discharge_summaries
  for each row execute function inpatient.guard_summary();

revoke all on inpatient.rounds, inpatient.progress_notes, inpatient.discharge_summaries from public;
grant select, insert on inpatient.progress_notes to chu_app;
grant select, insert, update on inpatient.rounds, inpatient.discharge_summaries to chu_app;
