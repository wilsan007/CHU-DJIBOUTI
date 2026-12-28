-- Stérilisation : plateaux d'instruments, cycles d'autoclave et lien avec les interventions (traçabilité dans les deux sens).
create schema sterilization;
create table sterilization.counters (name text primary key, value bigint not null default 0);

create table sterilization.cycles (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  machine text not null,
  program text not null,
  status text not null default 'running' check (status in ('running', 'released', 'rejected')),
  started_by text not null,
  started_by_name text,
  started_at timestamptz not null default now(),
  -- Contrôles lus à la fin du cycle.
  physical_ok boolean,
  chemical_ok boolean,
  biological text check (biological in ('ok', 'failed', 'not_done')),
  note text,
  finished_by text,
  finished_by_name text,
  finished_at timestamptz,
  check ((status = 'running') = (finished_at is null)),
  check (status <> 'released' or (physical_ok and chemical_ok and biological <> 'failed'))
);
create unique index cycles_one_running_per_machine on sterilization.cycles (lower(machine)) where status = 'running';

create table sterilization.trays (
  code text primary key,
  label_fr text not null,
  label_ar text not null,
  status text not null default 'dirty' check (status in ('dirty', 'in_cycle', 'sterile', 'in_use', 'retired')),
  cycle_id uuid references sterilization.cycles (id),
  -- Date limite d'utilisation, donnée par la personne qui libère le cycle (aucune durée n'est supposée par le système).
  sterile_until date,
  created_by text not null,
  created_at timestamptz not null default now(),
  check (status <> 'sterile' or (cycle_id is not null and sterile_until is not null))
);

create table sterilization.cycle_trays (
  cycle_id uuid not null references sterilization.cycles (id),
  tray_code text not null references sterilization.trays (code),
  primary key (cycle_id, tray_code)
);
create table sterilization.operation_trays (
  operation_id uuid not null references theatre.operations (id),
  tray_code text not null references sterilization.trays (code),
  -- Cycle qui a stérilisé le plateau, figé au début de l'intervention.
  cycle_id uuid references sterilization.cycles (id),
  primary key (operation_id, tray_code)
);
create index operation_trays_cycle_idx on sterilization.operation_trays (cycle_id);

revoke all on schema sterilization from public;
revoke all on all tables in schema sterilization from public;
grant usage on schema sterilization to chu_app;
grant select, insert, update on sterilization.counters, sterilization.cycles, sterilization.trays to chu_app;
grant select, insert on sterilization.cycle_trays to chu_app;
grant select, insert, update, delete on sterilization.operation_trays to chu_app;
