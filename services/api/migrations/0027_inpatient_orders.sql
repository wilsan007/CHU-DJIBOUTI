-- Traitements prescrits pendant un séjour : médicaments et soins (pansement, surveillance...). L'ordonnance de ville reste à part.
-- Une prescription ne se modifie pas : on l'arrête, avec un motif, et on en crée une autre.
create schema inpatient;

create table inpatient.treatment_orders (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null references hosp.stays (id),
  patient_id uuid not null,
  kind text not null check (kind in ('medication', 'care')),
  -- Médicament du catalogue ; vide pour un soin.
  drug_code text,
  label text not null,
  -- Nombre d'unités délivrées par prise (comprimé, ampoule...), comme sur une ordonnance : c'est ce qui sort du stock.
  dose numeric(8, 2) check (dose > 0),
  route text check (route in ('oral', 'injectable', 'cutaneous', 'other')),
  -- Heures locales prévues (« 08:00 ») ; vide pour « si besoin ».
  times text[] not null default '{}',
  as_needed boolean not null default false,
  instructions text,
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  prescribed_by text not null,
  prescribed_by_name text,
  prescribed_at timestamptz not null default now(),
  overrides jsonb not null default '[]'::jsonb,
  stopped_at timestamptz,
  stopped_by text,
  stop_reason text,
  check (as_needed <> (cardinality(times) > 0)),
  check (ends_at is null or ends_at > starts_at),
  check ((kind = 'medication') = (drug_code is not null and dose is not null and route is not null)),
  check ((stopped_at is null) = (stopped_by is null)),
  check ((stopped_at is null) = (stop_reason is null))
);
create index treatment_orders_stay_idx on inpatient.treatment_orders (stay_id, prescribed_at);
-- Deux médecins en même temps : le même médicament n'est actif qu'une fois par séjour.
create unique index treatment_orders_one_active_drug on inpatient.treatment_orders (stay_id, drug_code)
  where stopped_at is null and drug_code is not null;

revoke all on schema inpatient from public;
revoke all on all tables in schema inpatient from public;
grant usage on schema inpatient to chu_app;
grant select, insert on inpatient.treatment_orders to chu_app;
-- Seul l'arrêt s'écrit après coup : le reste de la prescription est protégé par les droits de la base.
grant update (stopped_at, stopped_by, stop_reason) on inpatient.treatment_orders to chu_app;
