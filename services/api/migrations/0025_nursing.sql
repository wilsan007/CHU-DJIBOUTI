-- Dossier de soins du séjour : relevés de constantes et transmissions infirmières. Ajout seul : on ne réécrit pas un soin.
create schema nursing;

create table nursing.records (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null references hosp.stays (id),
  patient_id uuid not null,
  note text,
  -- Heure du soin (saisie possible après coup) et heure d'enregistrement : les deux sont conservées.
  observed_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  -- Correction : le nouveau relevé remplace l'ancien, qui reste lisible.
  corrects uuid unique references nursing.records (id),
  correction_reason text,
  check ((corrects is null) = (correction_reason is null))
);
create index nursing_records_stay_idx on nursing.records (stay_id, observed_at desc);

create table nursing.vitals (
  record_id uuid not null references nursing.records (id),
  kind text not null,
  value numeric not null,
  unit text not null,
  confirmed_unusual boolean not null default false,
  primary key (record_id, kind)
);

revoke all on schema nursing from public;
revoke all on all tables in schema nursing from public;
grant usage on schema nursing to chu_app;
-- Ni update ni delete : l'ajout seul est garanti par les droits.
grant select, insert on nursing.records, nursing.vitals to chu_app;
