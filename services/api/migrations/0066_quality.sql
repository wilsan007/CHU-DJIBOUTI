-- P5-02 : événements indésirables et hygiène. Déclarations (nommées ou anonymes), analyse, mesures ; infections et isolements des patients hospitalisés.
-- Une déclaration anonyme ne garde AUCUNE trace de son auteur : ni ici, ni dans l'audit, ni dans les clés d'idempotence.
create schema quality;
create table quality.counters (name text primary key, value bigint not null default 0);
insert into quality.counters (name) values ('incident');

create table quality.incidents (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  kind text not null check (kind in ('fall', 'medication', 'identity', 'care', 'transfusion', 'infection', 'equipment', 'blood_exposure',
    'delay', 'violence', 'premises', 'other')),
  -- Conséquence, en mots simples. Ce n'est pas un score médical.
  severity text not null check (severity in ('none', 'minor', 'serious', 'critical')),
  department_code text not null,
  place text,
  happened_on date not null,
  happened_at time,
  description text not null,
  immediate_action text,
  patient_id uuid,
  status text not null default 'reported' check (status in ('reported', 'analysing', 'closed')),
  outcome text check (outcome in ('analysed', 'not_retained', 'duplicate')),
  -- Causes et conclusion : pour l'équipe qualité. La réponse, elle, est lue par la personne qui a déclaré.
  conclusion text,
  answer text,
  anonymous boolean not null,
  reported_by text,
  reported_by_name text,
  reported_at timestamptz not null default now(),
  -- Déclaration anonyme : empreintes du jeton d'envoi (pas de double) et du code de suivi (lire la réponse).
  token_hash text unique,
  code_hash text unique,
  closed_at timestamptz,
  check (anonymous = (reported_by is null)),
  check (not anonymous or reported_by_name is null),
  check (anonymous = (token_hash is not null)),
  check (anonymous = (code_hash is not null)),
  check ((status = 'closed') = (closed_at is not null)),
  check ((status = 'closed') = (outcome is not null)),
  check ((status = 'closed') = (conclusion is not null))
);
create index incidents_status_idx on quality.incidents (status, reported_at desc);
create index incidents_day_idx on quality.incidents (happened_on);
create index incidents_reporter_idx on quality.incidents (reported_by, reported_at desc) where reported_by is not null;

create table quality.incident_events (
  id bigint generated always as identity primary key,
  incident_id uuid not null references quality.incidents (id),
  kind text not null check (kind in ('started', 'qualified', 'note', 'closed', 'reopened')),
  note text,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now()
);
create index incident_events_idx on quality.incident_events (incident_id, id);

create table quality.actions (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references quality.incidents (id),
  label text not null,
  -- Responsable : un agent du registre, ou un nom libre (prestataire, comité).
  owner_member_id uuid,
  owner_name text not null,
  due_on date not null,
  done_on date,
  result text,
  cancelled_reason text,
  closed_by text,
  closed_by_name text,
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now(),
  check (done_on is null or cancelled_reason is null),
  check ((done_on is not null) = (result is not null))
);
create index actions_incident_idx on quality.actions (incident_id);
create index actions_open_idx on quality.actions (due_on) where done_on is null and cancelled_reason is null;
create index actions_owner_idx on quality.actions (owner_member_id) where done_on is null and cancelled_reason is null;

create table quality.infections (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null,
  patient_id uuid not null,
  site text not null check (site in ('urinary', 'respiratory', 'blood', 'surgical', 'skin', 'digestive', 'catheter', 'other')),
  site_note text,
  germ text,
  detected_on date not null,
  -- Vide : pas encore déterminé.
  hospital_acquired boolean,
  isolation text check (isolation in ('contact', 'droplet', 'air', 'protective')),
  isolated_at timestamptz,
  note text,
  resolved_on date,
  voided_at timestamptz,
  void_reason text,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  check ((isolation is null) = (isolated_at is null)),
  check (site <> 'other' or site_note is not null),
  check (resolved_on is null or resolved_on >= detected_on),
  check ((voided_at is null) = (void_reason is null)),
  check (isolation is null or (resolved_on is null and voided_at is null))
);
create index infections_stay_idx on quality.infections (stay_id);
create index infections_day_idx on quality.infections (detected_on);
create index infections_current_idx on quality.infections (stay_id) where voided_at is null and resolved_on is null;

create table quality.infection_events (
  id bigint generated always as identity primary key,
  infection_id uuid not null references quality.infections (id),
  kind text not null check (kind in ('recorded', 'corrected', 'isolated', 'isolation_ended', 'resolved', 'voided')),
  note text,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now()
);
create index infection_events_idx on quality.infection_events (infection_id, id);

create function quality.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'Cette écriture de la qualité ne se modifie ni ne se supprime (%).', tg_table_name using errcode = '42501';
end $$;
create trigger incident_events_no_change before update or delete on quality.incident_events
  for each row execute function quality.refuse_change();
create trigger infection_events_no_change before update or delete on quality.infection_events
  for each row execute function quality.refuse_change();

-- Ce que la personne a déclaré ne se réécrit pas ; seuls le classement et la suite donnée changent.
create function quality.guard_incident() returns trigger language plpgsql as $$
begin
  if (new.number, new.description, new.immediate_action, new.patient_id, new.happened_on, new.happened_at, new.place, new.anonymous,
      new.reported_by, new.reported_by_name, new.reported_at, new.token_hash, new.code_hash)
     is distinct from
     (old.number, old.description, old.immediate_action, old.patient_id, old.happened_on, old.happened_at, old.place, old.anonymous,
      old.reported_by, old.reported_by_name, old.reported_at, old.token_hash, old.code_hash) then
    raise exception 'Une déclaration ne se réécrit pas.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger incidents_guard before update on quality.incidents
  for each row execute function quality.guard_incident();

create function quality.guard_action() returns trigger language plpgsql as $$
begin
  if old.done_on is not null or old.cancelled_reason is not null then
    raise exception 'Une mesure terminée ou annulée n''est plus modifiable.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger actions_guard before update on quality.actions
  for each row execute function quality.guard_action();

create function quality.guard_infection() returns trigger language plpgsql as $$
begin
  if old.voided_at is not null then
    raise exception 'Une fiche annulée n''est plus modifiable.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger infections_guard before update on quality.infections
  for each row execute function quality.guard_infection();

revoke all on all tables in schema quality from public;
grant usage on schema quality to chu_app;
grant select, insert, update on quality.counters, quality.incidents, quality.actions, quality.infections to chu_app;
grant select, insert on quality.incident_events, quality.infection_events to chu_app;
