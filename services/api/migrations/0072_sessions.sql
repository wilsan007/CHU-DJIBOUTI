-- P5-03 : séances de dialyse et de chimiothérapie. Postes, programmes par patient, séances et surveillance.
-- Aucune dose, aucun protocole : pour la chimiothérapie, planification et compte rendu seulement (décision D-14).
-- Rien ne se supprime : un poste est retiré, un programme se termine, une séance est annulée avec un motif.
create schema sessions;
create table sessions.counters (name text primary key, value bigint not null default 0);
insert into sessions.counters (name) values ('programme'), ('session');

create table sessions.stations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('dialysis', 'chemotherapy')),
  name text not null,
  note text,
  status text not null default 'in_service' check (status in ('in_service', 'out_of_service', 'retired')),
  status_reason text,
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now()
);
create unique index stations_name_idx on sessions.stations (lower(name)) where status <> 'retired';

create table sessions.programmes (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  patient_id uuid not null,
  kind text not null check (kind in ('dialysis', 'chemotherapy')),
  -- Acte du catalogue facturé pour UNE séance.
  act_code text not null,
  indication text not null,
  -- 1 = lundi … 7 = dimanche ; toutes les `every_weeks` semaines à partir de celle de `starts_on`.
  weekdays smallint[] not null check (cardinality(weekdays) between 1 and 7 and weekdays <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  every_weeks smallint not null default 1 check (every_weeks between 1 and 12),
  start_time text not null check (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  duration_minutes integer not null check (duration_minutes between 15 and 720),
  station_id uuid references sessions.stations (id),
  -- Poids visé, écrit par le médecin ; l'application n'en déduit rien.
  target_weight numeric(4, 1) check (target_weight between 1 and 400),
  instructions text,
  starts_on date not null,
  status text not null default 'active' check (status in ('active', 'ended')),
  end_reason text,
  ended_at timestamptz,
  prescribed_by text not null,
  prescribed_by_name text,
  created_at timestamptz not null default now(),
  check (target_weight is null or kind = 'dialysis'),
  check ((status = 'ended') = (ended_at is not null)),
  check ((ended_at is null) = (end_reason is null))
);
create unique index programmes_one_active_idx on sessions.programmes (patient_id, kind) where status = 'active';
create index programmes_patient_idx on sessions.programmes (patient_id, created_at desc);

create table sessions.sessions (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  programme_id uuid not null references sessions.programmes (id),
  patient_id uuid not null,
  act_code text not null,
  station_id uuid not null references sessions.stations (id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'planned' check (status in ('planned', 'in_progress', 'done', 'absent', 'cancelled')),
  -- Ticket de caisse dont cette séance utilise une unité : sans lui, pas de séance.
  ticket_id uuid,
  started_at timestamptz,
  started_by text,
  started_by_name text,
  finished_at timestamptz,
  finished_by text,
  finished_by_name text,
  weight_before numeric(4, 1) check (weight_before between 1 and 400),
  weight_after numeric(4, 1) check (weight_after between 1 and 400),
  report text,
  interrupt_reason text,
  close_reason text,
  -- Jour du programme que cette séance remplit : déplacée du lundi au mardi, elle ne laisse pas un lundi « à placer ».
  programme_day date,
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check ((status in ('in_progress', 'done')) = (ticket_id is not null)),
  check ((ticket_id is null) = (started_at is null)),
  check ((status = 'done') = (finished_at is not null)),
  check (finished_at is null or finished_at >= started_at),
  check ((status in ('absent', 'cancelled')) = (close_reason is not null)),
  -- Deux patients sur un poste, ou un patient sur deux postes : refusé par la base elle-même.
  constraint sessions_station_free exclude using gist (station_id with =, tstzrange(starts_at, ends_at) with &&)
    where (status in ('planned', 'in_progress')),
  constraint sessions_patient_free exclude using gist (patient_id with =, tstzrange(starts_at, ends_at) with &&)
    where (status in ('planned', 'in_progress'))
);
-- Une séance qui déborde de son horaire occupe toujours son poste.
create unique index sessions_running_station_idx on sessions.sessions (station_id) where status = 'in_progress';
create unique index sessions_running_patient_idx on sessions.sessions (patient_id) where status = 'in_progress';
create index sessions_day_idx on sessions.sessions (starts_at);
create index sessions_programme_idx on sessions.sessions (programme_id, starts_at);
create index sessions_ticket_idx on sessions.sessions (ticket_id) where ticket_id is not null;

create table sessions.measures (
  id bigint generated always as identity primary key,
  session_id uuid not null references sessions.sessions (id),
  measured_at timestamptz not null,
  systolic integer check (systolic between 20 and 350),
  diastolic integer check (diastolic between 10 and 250),
  pulse integer check (pulse between 10 and 350),
  temperature numeric(3, 1) check (temperature between 25 and 45),
  note text,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  check ((systolic is null) = (diastolic is null)),
  check (diastolic is null or diastolic < systolic),
  check (coalesce(systolic, pulse, temperature) is not null or note is not null)
);
create index measures_session_idx on sessions.measures (session_id, measured_at);

-- Journal unique des postes, des programmes et des séances.
create table sessions.log (
  id bigint generated always as identity primary key,
  entity text not null check (entity in ('station', 'programme', 'session')),
  entity_id uuid not null,
  kind text not null,
  note text,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now()
);
create index log_entity_idx on sessions.log (entity, entity_id, id);

create function sessions.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'Cette écriture des séances ne se modifie ni ne se supprime (%).', tg_table_name using errcode = '42501';
end $$;
create trigger measures_no_change before update or delete on sessions.measures
  for each row execute function sessions.refuse_change();
create trigger log_no_change before update or delete on sessions.log
  for each row execute function sessions.refuse_change();

create function sessions.guard_session() returns trigger language plpgsql as $$
begin
  if old.status in ('done', 'cancelled') or (old.status = 'absent' and new.status not in ('planned', 'absent')) then
    raise exception 'Une séance close n''est plus modifiable.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger sessions_guard before update on sessions.sessions
  for each row execute function sessions.guard_session();

revoke all on all tables in schema sessions from public;
grant usage on schema sessions to chu_app;
grant select, insert, update on sessions.counters, sessions.stations, sessions.programmes, sessions.sessions to chu_app;
grant select, insert on sessions.measures, sessions.log to chu_app;
