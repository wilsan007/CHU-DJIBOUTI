-- P5-07 : ambulances. Véhicules, missions (appel, départ, sur place, retour, arrivée), équipage, journal de chaque mission.
-- Rien ne se supprime : un véhicule est retiré, une mission est annulée avec un motif, le journal ne se réécrit pas.
create schema ambulance;
create table ambulance.counters (name text primary key, value bigint not null default 0);
insert into ambulance.counters (name) values ('mission');

create table ambulance.vehicles (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plate text not null,
  equipment text,
  status text not null default 'in_service' check (status in ('in_service', 'out_of_service', 'retired')),
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now()
);
-- Une immatriculation, un véhicule : « 123 D 45 » et « 123D45 » sont la même.
create unique index vehicles_plate_idx on ambulance.vehicles (upper(regexp_replace(plate, '[^[:alnum:]]', '', 'g')));
create unique index vehicles_name_idx on ambulance.vehicles (lower(name)) where status <> 'retired';

create table ambulance.vehicle_states (
  id bigint generated always as identity primary key,
  vehicle_id uuid not null references ambulance.vehicles (id),
  status text not null check (status in ('in_service', 'out_of_service', 'retired')),
  reason text,
  changed_by text not null,
  changed_by_name text,
  changed_at timestamptz not null default now()
);
create index vehicle_states_idx on ambulance.vehicle_states (vehicle_id, id desc);

create table ambulance.missions (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  -- rescue : secours vers le CHU ; incoming : transfert vers le CHU ; outgoing : départ du CHU (autre établissement, domicile).
  kind text not null check (kind in ('rescue', 'incoming', 'outgoing')),
  urgent boolean not null,
  planned_for timestamptz,
  place text not null,
  to_emergency boolean not null,
  destination text,
  reason text not null,
  caller_name text,
  caller_phone text,
  -- Dossier connu, ou ce que l'appelant dit de la personne.
  patient_id uuid,
  sex text check (sex in ('female', 'male')),
  estimated_age integer check (estimated_age between 0 and 120),
  person_note text,
  people integer not null default 1 check (people between 1 and 20),
  -- Transfert décidé aux urgences : le passage qui le demande.
  transfer_encounter_id uuid,
  status text not null default 'called'
    check (status in ('called', 'dispatched', 'on_site', 'transporting', 'arrived', 'no_transport', 'cancelled')),
  vehicle_id uuid references ambulance.vehicles (id),
  called_at timestamptz not null default now(),
  dispatched_at timestamptz,
  on_site_at timestamptz,
  departed_at timestamptz,
  arrived_at timestamptz,
  closed_at timestamptz,
  close_reason text,
  distance_km integer check (distance_km between 0 and 5000),
  created_by text not null,
  created_by_name text,
  check (to_emergency or destination is not null),
  check (kind <> 'outgoing' or not to_emergency),
  check (transfer_encounter_id is null or kind = 'outgoing'),
  check (status in ('called', 'cancelled') or (vehicle_id is not null and dispatched_at is not null)),
  check ((status in ('arrived', 'no_transport', 'cancelled')) = (closed_at is not null)),
  check ((status in ('no_transport', 'cancelled')) = (close_reason is not null)),
  check ((status = 'arrived') = (arrived_at is not null))
);
-- Un véhicule n'a qu'une mission à la fois.
create unique index missions_one_per_vehicle_idx on ambulance.missions (vehicle_id)
  where status in ('dispatched', 'on_site', 'transporting');
-- Un transfert décidé aux urgences ne demande qu'une ambulance.
create unique index missions_one_per_transfer_idx on ambulance.missions (transfer_encounter_id)
  where transfer_encounter_id is not null and status not in ('cancelled', 'no_transport');
create index missions_open_idx on ambulance.missions (called_at) where closed_at is null;
create index missions_called_idx on ambulance.missions (called_at desc);
create index missions_vehicle_idx on ambulance.missions (vehicle_id, called_at desc);

create table ambulance.crew (
  id bigint generated always as identity primary key,
  mission_id uuid not null references ambulance.missions (id),
  -- Vide pour une personne sans fiche au registre du personnel.
  member_id uuid,
  name text not null,
  duty text not null check (duty in ('driver', 'nurse', 'physician', 'attendant')),
  joined_at timestamptz not null default now(),
  released_at timestamptz
);
create index crew_mission_idx on ambulance.crew (mission_id);
create index crew_member_idx on ambulance.crew (member_id) where released_at is null;

create table ambulance.mission_events (
  id bigint generated always as identity primary key,
  mission_id uuid not null references ambulance.missions (id),
  kind text not null check (kind in ('called', 'dispatched', 'reassigned', 'on_site', 'transporting', 'arrived',
    'no_transport', 'cancelled', 'corrected', 'note')),
  note text,
  vehicle_id uuid references ambulance.vehicles (id),
  happened_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now()
);
create index mission_events_idx on ambulance.mission_events (mission_id, id);

-- Personnes amenées et inscrites aux urgences : une ambulance peut en amener plusieurs.
create table ambulance.arrivals (
  encounter_id uuid primary key,
  mission_id uuid not null references ambulance.missions (id),
  patient_id uuid not null,
  linked_by text not null,
  linked_by_name text,
  linked_at timestamptz not null default now()
);
create index arrivals_mission_idx on ambulance.arrivals (mission_id);

create function ambulance.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'Cette écriture des ambulances ne se modifie ni ne se supprime (%).', tg_table_name using errcode = '42501';
end $$;
create trigger vehicle_states_no_change before update or delete on ambulance.vehicle_states
  for each row execute function ambulance.refuse_change();
create trigger mission_events_no_change before update or delete on ambulance.mission_events
  for each row execute function ambulance.refuse_change();
create trigger arrivals_no_change before update or delete on ambulance.arrivals
  for each row execute function ambulance.refuse_change();

create function ambulance.guard_mission() returns trigger language plpgsql as $$
begin
  if old.closed_at is not null then
    raise exception 'Une mission close n''est plus modifiable.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger missions_guard before update on ambulance.missions
  for each row execute function ambulance.guard_mission();

revoke all on all tables in schema ambulance from public;
grant usage on schema ambulance to chu_app;
grant select, insert, update on ambulance.counters, ambulance.vehicles, ambulance.missions, ambulance.crew to chu_app;
grant select, insert on ambulance.vehicle_states, ambulance.mission_events, ambulance.arrivals to chu_app;
