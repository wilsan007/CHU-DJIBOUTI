-- P5-04 : matériel biomédical. Inventaire des appareils, pannes signalées par les agents, maintenance à échéance.
-- Aucune donnée de patient. Rien ne se supprime : un appareil est réformé, une intervention est annulée avec un motif.
create schema biomedical;
create table biomedical.counters (name text primary key, value bigint not null default 0);
insert into biomedical.counters (name) values ('asset'), ('intervention');

create table biomedical.assets (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  name text not null,
  department_code text not null,
  location text,
  brand text,
  model text,
  serial_number text,
  supplier text,
  commissioned_on date,
  warranty_until date,
  note text,
  status text not null default 'in_service' check (status in ('in_service', 'out_of_service', 'retired')),
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index assets_department_idx on biomedical.assets (department_code);
create unique index assets_serial_idx on biomedical.assets (lower(coalesce(brand, '')), lower(serial_number))
  where serial_number is not null;

-- La périodicité est saisie par le service biomédical (notice du fabricant) : aucune valeur n'est livrée.
create table biomedical.maintenance_plans (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null references biomedical.assets (id),
  label text not null,
  every integer not null check (every between 1 and 3650),
  unit text not null check (unit in ('day', 'month')),
  next_due_on date not null,
  active boolean not null default true,
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index maintenance_plans_asset_idx on biomedical.maintenance_plans (asset_id);
create index maintenance_plans_due_idx on biomedical.maintenance_plans (next_due_on) where active;

create table biomedical.interventions (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  kind text not null check (kind in ('breakdown', 'maintenance')),
  -- Vide tant que l'appareil signalé n'est pas retrouvé à l'inventaire : `equipment` porte alors son nom.
  asset_id uuid references biomedical.assets (id),
  equipment text,
  department_code text not null,
  plan_id uuid references biomedical.maintenance_plans (id),
  description text not null,
  -- L'appareil ne peut pas servir tant que l'intervention est ouverte.
  unusable boolean not null default false,
  status text not null default 'open' check (status in ('open', 'in_progress', 'waiting', 'done', 'cancelled')),
  reported_by text not null,
  reported_by_name text,
  reported_at timestamptz not null default now(),
  started_at timestamptz,
  closed_by text,
  closed_by_name text,
  closed_at timestamptz,
  work_done text,
  provider text,
  cost integer check (cost >= 0),
  cancel_reason text,
  check (asset_id is not null or equipment is not null),
  check ((kind = 'maintenance') = (plan_id is not null)),
  check ((status in ('done', 'cancelled')) = (closed_at is not null)),
  check ((status = 'done') = (work_done is not null)),
  check ((status = 'cancelled') = (cancel_reason is not null))
);
create index interventions_asset_idx on biomedical.interventions (asset_id);
create index interventions_reporter_idx on biomedical.interventions (reported_by, reported_at desc);
create index interventions_reported_idx on biomedical.interventions (reported_at desc);
-- Une seule panne ouverte par appareil, une seule intervention ouverte par maintenance.
create unique index interventions_one_breakdown_idx on biomedical.interventions (asset_id)
  where kind = 'breakdown' and status in ('open', 'in_progress', 'waiting');
create unique index interventions_one_per_plan_idx on biomedical.interventions (plan_id)
  where status in ('open', 'in_progress', 'waiting');

create table biomedical.intervention_notes (
  id bigint generated always as identity primary key,
  intervention_id uuid not null references biomedical.interventions (id),
  note text not null,
  author text not null,
  author_name text,
  written_at timestamptz not null default now()
);
create index intervention_notes_idx on biomedical.intervention_notes (intervention_id);
create index intervention_notes_author_idx on biomedical.intervention_notes (author);

-- Chaque changement d'état, pour connaître la durée d'une immobilisation.
create table biomedical.asset_states (
  id bigint generated always as identity primary key,
  asset_id uuid not null references biomedical.assets (id),
  status text not null check (status in ('in_service', 'out_of_service', 'retired')),
  reason text,
  intervention_id uuid references biomedical.interventions (id),
  changed_by text not null,
  changed_by_name text,
  changed_at timestamptz not null default now()
);
create index asset_states_asset_idx on biomedical.asset_states (asset_id, id desc);

create function biomedical.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'Cette écriture du matériel biomédical ne se modifie ni ne se supprime (%).', tg_table_name using errcode = '42501';
end $$;
create trigger intervention_notes_no_change before update or delete on biomedical.intervention_notes
  for each row execute function biomedical.refuse_change();
create trigger asset_states_no_change before update or delete on biomedical.asset_states
  for each row execute function biomedical.refuse_change();

-- Une intervention terminée ou annulée est figée.
create function biomedical.guard_intervention() returns trigger language plpgsql as $$
begin
  if old.status in ('done', 'cancelled') then
    raise exception 'Une intervention close n''est plus modifiable.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger interventions_guard before update on biomedical.interventions
  for each row execute function biomedical.guard_intervention();

revoke all on all tables in schema biomedical from public;
grant usage on schema biomedical to chu_app;
grant select, insert, update on biomedical.counters, biomedical.assets, biomedical.maintenance_plans, biomedical.interventions to chu_app;
grant select, insert on biomedical.intervention_notes, biomedical.asset_states to chu_app;
