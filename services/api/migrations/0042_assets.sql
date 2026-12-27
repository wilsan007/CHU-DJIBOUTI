-- Inventaire des biens durables ordinaires : mobilier, informatique, véhicules. Les appareils médicaux sont dans le module
-- biomédical (0064), les produits qui se consomment dans Stocks, les lits dans l'hospitalisation. L'état d'un bien n'est jamais saisi : il vient de ses pannes.
create schema assets;
create table assets.counters (name text primary key, value bigint not null default 0);

create table assets.items (
  code text primary key,
  label text not null,
  category text not null check (category in ('furniture', 'it', 'vehicle', 'other')),
  -- Nul : parties communes ou bien pas encore affecté.
  department_code text references catalog.departments (code),
  floor integer check (floor between -5 and 50),
  room text,
  -- Des chaises identiques forment une ligne ; un bien avec un numéro de série est toujours seul.
  quantity integer not null check (quantity between 0 and 100000),
  brand text,
  serial_number text,
  acquired_on date,
  note text,
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  check (serial_number is null or quantity <= 1),
  check ((quantity = 0) = (retired_at is not null))
);
create index items_department_idx on assets.items (department_code) where retired_at is null;

create table assets.faults (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  asset_code text not null references assets.items (code),
  quantity integer not null check (quantity > 0),
  -- Vrai : hors service. Faux : utilisable avec un défaut.
  blocking boolean not null,
  description text not null,
  status text not null default 'open' check (status in ('open', 'in_progress', 'closed')),
  reported_by text not null,
  reported_by_name text,
  reported_at timestamptz not null default now(),
  started_by_name text,
  started_at timestamptz,
  outcome text check (outcome in ('repaired', 'scrapped', 'unfounded')),
  closing_note text,
  closed_by text,
  closed_by_name text,
  closed_at timestamptz,
  check ((status = 'closed') = (outcome is not null)),
  check ((status = 'closed') = (closed_at is not null))
);
create index faults_asset_idx on assets.faults (asset_code, reported_at desc);
create index faults_open_idx on assets.faults (reported_at) where status <> 'closed';

-- Sorties d'inventaire (rebut, perte, don) : ajout seul, avec le motif.
create table assets.removals (
  id bigint generated always as identity primary key,
  asset_code text not null references assets.items (code),
  quantity integer not null check (quantity > 0),
  reason text not null check (length(reason) >= 5),
  fault_id uuid references assets.faults (id),
  removed_by text not null,
  removed_by_name text,
  removed_at timestamptz not null default now()
);
create index removals_asset_idx on assets.removals (asset_code);

revoke all on schema assets from public;
revoke all on all tables in schema assets from public;
grant usage on schema assets to chu_app;
grant select, insert, update on assets.counters, assets.items, assets.faults to chu_app;
grant select, insert on assets.removals to chu_app;
grant usage, select on all sequences in schema assets to chu_app;
