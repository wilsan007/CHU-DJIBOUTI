-- Doublons de patients (P1-05) : décision « ce ne sont pas les mêmes personnes » et corrections d'identité.

-- Deux dossiers ressemblants qu'une personne a déjà comparés : ils ne sont plus proposés à la fusion.
create table identity.distinct_pairs (
  first_id uuid not null references identity.patients (id),
  second_id uuid not null references identity.patients (id),
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now(),
  primary key (first_id, second_id),
  check (first_id < second_id)
);

-- Ancienne identité à chaque correction : ajout seul.
create table identity.corrections (
  id bigint generated always as identity primary key,
  patient_id uuid not null references identity.patients (id),
  -- Champs changés, avec leur ancienne valeur.
  before jsonb not null,
  reason text not null check (length(reason) >= 3),
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index corrections_patient_idx on identity.corrections (patient_id, id desc);

create function identity.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'Cette écriture ne se modifie ni ne se supprime (%).', tg_table_name using errcode = '42501';
end $$;
create trigger corrections_no_change before update or delete on identity.corrections
  for each row execute function identity.refuse_change();

revoke all on identity.distinct_pairs, identity.corrections from public;
grant select, insert on identity.distinct_pairs, identity.corrections to chu_app;
