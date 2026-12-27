-- P8-04 : sécurité. Lectures inhabituelles de dossiers, recherches trop nombreuses, relecture des accès d'urgence aux analyses.
-- Ici, jamais un nom de patient ni un résultat : des comptes d'agents, des nombres et des avis.
create schema security;

-- Une seule ligne. Valeurs de départ PROPOSÉES, à fixer par le CHU (Q40).
create table security.settings (
  id boolean primary key default true check (id),
  searches_per_minute integer not null default 60 check (searches_per_minute between 10 and 600),
  patients_per_hour integer not null default 60 check (patients_per_hour between 5 and 1000),
  patients_per_day integer not null default 200 check (patients_per_day between 5 and 5000),
  updated_by text,
  updated_by_name text,
  updated_at timestamptz,
  check (patients_per_day >= patients_per_hour)
);
insert into security.settings default values;

create table security.alerts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('hour_volume', 'day_volume', 'search_rate')),
  user_id text not null,
  user_name text not null,
  user_roles text[] not null default '{}',
  -- Dossiers différents ouverts, ou nombre de fois où la limite de recherche a été atteinte.
  observed integer not null check (observed > 0),
  threshold integer not null check (threshold > 0),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  outcome text check (outcome in ('explained', 'followed_up', 'misuse')),
  note text,
  reviewed_by text,
  reviewed_by_name text,
  reviewed_at timestamptz,
  check ((reviewed_at is null) = (outcome is null)),
  check ((reviewed_at is null) = (reviewed_by is null)),
  check (reviewed_at is null or length(btrim(note)) >= 5),
  -- Personne ne classe une alerte qui le concerne.
  check (reviewed_by is distinct from user_id)
);
-- Une alerte ouverte par personne et par type : elle grandit, elle ne se répète pas.
create unique index alerts_open_idx on security.alerts (user_id, kind) where reviewed_at is null;
create index alerts_reviewed_idx on security.alerts (user_id, kind, reviewed_at desc);
create index alerts_seen_idx on security.alerts (last_seen_at desc);

-- Avis sur un accès d'urgence (`lab.emergency_accesses`). En ajout seul : un avis corrigé est une nouvelle ligne, la dernière compte.
create table security.access_reviews (
  id bigint generated always as identity primary key,
  access_id bigint not null,
  outcome text not null check (outcome in ('justified', 'question', 'misuse')),
  note text,
  reviewed_by text not null,
  reviewed_by_name text,
  reviewed_at timestamptz not null default now(),
  check (outcome = 'justified' or length(btrim(note)) >= 5)
);
create index access_reviews_idx on security.access_reviews (access_id, id desc);

revoke all on schema security from public;
revoke all on all tables in schema security from public;
grant usage on schema security to chu_app;
grant select, update on security.settings to chu_app;
grant select, insert, update on security.alerts to chu_app;
grant select, insert on security.access_reviews to chu_app;
grant usage, select on all sequences in schema security to chu_app;
