-- Prises et soins réalisés (ou non, avec un motif). Ajout seul. La sortie de stock porte le numéro du séjour.
create table inpatient.administrations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references inpatient.treatment_orders (id),
  -- Prise prévue ; nulle pour « si besoin ».
  scheduled_for timestamptz,
  outcome text not null check (outcome in ('given', 'refused', 'withheld')),
  dose_given numeric(8, 2) check (dose_given > 0),
  reason text,
  given_at timestamptz not null,
  -- Unités sorties du stock, et unités que le stock n'a pas pu couvrir (signalées à la pharmacie).
  stock_used integer not null default 0,
  stock_missing integer not null default 0,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  check (dose_given is null or outcome = 'given'),
  check (outcome = 'given' or reason is not null)
);
create unique index administrations_once_idx on inpatient.administrations (order_id, scheduled_for)
  where scheduled_for is not null;
create index administrations_order_idx on inpatient.administrations (order_id, given_at);
revoke all on inpatient.administrations from public;
grant select, insert on inpatient.administrations to chu_app;
