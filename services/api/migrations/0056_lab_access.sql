-- Accès aux résultats d'analyses (D-18) : le prescripteur et l'équipe en charge les lisent. Tout autre soignant doit ouvrir un
-- accès d'urgence, motivé par écrit, limité dans le temps et conservé ici sans pouvoir être modifié ni effacé.
create table lab.emergency_accesses (
  id bigint generated always as identity primary key,
  patient_id uuid not null,
  user_id text not null,
  user_name text,
  reason text not null check (length(btrim(reason)) >= 10),
  granted_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (expires_at > granted_at)
);
create index emergency_accesses_user_idx on lab.emergency_accesses (user_id, patient_id, expires_at);

revoke all on lab.emergency_accesses from public;
grant select, insert on lab.emergency_accesses to chu_app;
grant usage, select on all sequences in schema lab to chu_app;
