-- P5-01 : décès et morgue. Déclaration, garde du corps, remise à la famille.
-- Rien n'est supprimé : une déclaration faite par erreur est annulée avec son motif et reste lisible.
-- Livrés VIDES, à remplir par le CHU (D-11, Q42, Q43) : places de la morgue, pièces exigées à la remise, texte du certificat.

-- Le dossier porte la date du décès : elle s'affiche partout où le patient est montré ou choisi.
alter table identity.patients add column deceased_at timestamptz;

-- Séjour terminé par un décès : l'état d'avant est gardé pour le rouvrir si la déclaration était une erreur.
-- `earlier_invoice_ids` : factures de sortie émises avant une réouverture ; elles restent dues à la vraie sortie.
alter table hosp.stays
  add column closed_by_death uuid,
  add column status_before_death text check (status_before_death in ('awaiting_payment', 'admitted', 'discharge_pending')),
  add column earlier_invoice_ids uuid[] not null default '{}',
  add constraint stays_death_has_status check ((closed_by_death is null) = (status_before_death is null));

create schema mortuary;
create table mortuary.counters (name text primary key, value bigint not null default 0);
insert into mortuary.counters (name) values ('death');

create table mortuary.deaths (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  kind text not null default 'death' check (kind in ('death', 'stillbirth')),
  patient_id uuid,
  -- Enfant mort-né : il n'a pas de dossier, sa naissance est dans celui de sa mère.
  newborn_id uuid,
  mother_id uuid,
  stay_id uuid,
  encounter_id uuid,
  died_at timestamptz not null,
  -- Faux : heure exacte inconnue (patient arrivé décédé) ; `died_at` est alors l'heure du constat.
  time_known boolean not null default true,
  place text not null check (place in ('ward', 'emergency', 'theatre', 'arrival', 'other')),
  -- Cause : lue par les seuls médecins (droit `death:cause`). Jamais dans l'audit ni dans un événement.
  cause_codes text[] not null default '{}',
  -- Vide : le médecin ne l'a pas encore dit ; le corps ne peut pas être remis.
  medico_legal boolean,
  authorization_reference text,
  authorization_authority text,
  authorized_on date,
  authorization_by text,
  authorization_by_name text,
  authorization_at timestamptz,
  certified_by text not null,
  certified_by_name text,
  certified_at timestamptz not null default now(),
  version integer not null default 1,
  voided_at timestamptz,
  voided_by text,
  voided_by_name text,
  void_reason text,
  check ((kind = 'death') = (patient_id is not null)),
  check ((kind = 'stillbirth') = (newborn_id is not null and mother_id is not null)),
  check ((voided_at is null) = (void_reason is null) and (voided_at is null) = (voided_by is null)),
  check ((authorization_reference is null) = (authorized_on is null)
     and (authorization_reference is null) = (authorization_authority is null)
     and (authorization_reference is null) = (authorization_at is null))
);
-- Deux déclarations en même temps : une seule passe. Une déclaration annulée n'empêche pas d'en refaire une.
create unique index deaths_one_per_patient on mortuary.deaths (patient_id) where voided_at is null and patient_id is not null;
create unique index deaths_one_per_newborn on mortuary.deaths (newborn_id) where voided_at is null and newborn_id is not null;
create index deaths_day_idx on mortuary.deaths (died_at);

create table mortuary.places (
  code text primary key,
  label_fr text not null,
  label_ar text not null,
  active boolean not null default true
);

create table mortuary.custody (
  death_id uuid primary key references mortuary.deaths (id),
  -- Vide : corps reçu sans place attribuée (aucune place créée, ou toutes occupées).
  location text references mortuary.places (code),
  received_by text not null,
  received_by_name text,
  received_at timestamptz not null,
  belongings text,
  released_to text,
  released_to_link text,
  released_document text,
  released_checks text[] not null default '{}',
  released_by text,
  released_by_name text,
  released_at timestamptz,
  -- Déclaration annulée : la garde s'arrête et la place se libère.
  ended_at timestamptz,
  check ((released_at is null) = (released_to is null)),
  check ((released_at is null) = (released_document is null)),
  check ((released_at is null) = (released_by is null))
);
-- Une place, un corps.
create unique index custody_one_per_place on mortuary.custody (location)
  where released_at is null and ended_at is null and location is not null;

-- Vérifications exigées avant la remise. Liste livrée vide (Q43).
create table mortuary.release_checks (
  code text primary key,
  label_fr text not null,
  label_ar text not null,
  active boolean not null default true
);

-- Texte du certificat, livré vide (Q42). Sans validation, l'imprimé est un document interne et le dit.
create table mortuary.settings (
  id boolean primary key default true check (id),
  certificate_fr text,
  certificate_ar text,
  validated_by text,
  validated_on date,
  check ((validated_by is null) = (validated_on is null)),
  check (validated_by is null or (certificate_fr is not null and certificate_ar is not null))
);
insert into mortuary.settings default values;

create table mortuary.death_events (
  id bigint generated always as identity primary key,
  death_id uuid not null references mortuary.deaths (id),
  kind text not null check (kind in ('declared', 'corrected', 'authorized', 'received', 'moved', 'released', 'voided')),
  note text,
  -- Valeurs d'avant une correction. Peut contenir la cause : rendu aux seuls médecins.
  before jsonb,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now()
);
create index death_events_idx on mortuary.death_events (death_id, id);

create function mortuary.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'Une écriture du registre des décès ne se modifie ni ne se supprime (%).', tg_table_name using errcode = '42501';
end $$;
create trigger death_events_no_change before update or delete on mortuary.death_events
  for each row execute function mortuary.refuse_change();
create trigger deaths_no_delete before delete on mortuary.deaths
  for each row execute function mortuary.refuse_change();
create trigger custody_no_delete before delete on mortuary.custody
  for each row execute function mortuary.refuse_change();

create function mortuary.guard_death() returns trigger language plpgsql as $$
begin
  if old.voided_at is not null then
    raise exception 'Une déclaration annulée ne se modifie plus.' using errcode = '42501';
  end if;
  if (new.number, new.kind, new.patient_id, new.newborn_id, new.mother_id, new.certified_by, new.certified_at)
     is distinct from (old.number, old.kind, old.patient_id, old.newborn_id, old.mother_id, old.certified_by, old.certified_at) then
    raise exception 'Le patient et le signataire d''une déclaration ne changent pas : annulez-la.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger deaths_guard before update on mortuary.deaths
  for each row execute function mortuary.guard_death();

-- Dernier rempart : une remise ne se refait pas, et un décès médico-légal attend son autorisation.
create function mortuary.guard_custody() returns trigger language plpgsql as $$
declare
  d mortuary.deaths;
begin
  if old.released_at is not null or old.ended_at is not null then
    raise exception 'Cette garde est terminée.' using errcode = '42501';
  end if;
  if new.released_at is not null then
    select * into d from mortuary.deaths where id = new.death_id;
    if d.voided_at is not null or d.medico_legal is null or (d.medico_legal and d.authorization_reference is null) then
      raise exception 'Ce corps ne peut pas être remis.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
create trigger custody_guard before update on mortuary.custody
  for each row execute function mortuary.guard_custody();

revoke all on schema mortuary from public;
revoke all on all tables in schema mortuary from public;
grant usage on schema mortuary to chu_app;
grant select, insert, update on mortuary.counters, mortuary.deaths, mortuary.places, mortuary.custody, mortuary.release_checks to chu_app;
grant select, update on mortuary.settings to chu_app;
grant select, insert on mortuary.death_events to chu_app;
