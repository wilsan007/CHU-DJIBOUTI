-- UNE PERSONNE NE PEUT PAS ÊTRE PRÉVUE À DEUX ENDROITS. Toute activité planifiée (rendez-vous, tournée, intervention, séance de
-- rééducation) réserve le temps de la personne dans une seule table, et la base refuse tout chevauchement, quel que soit
-- l'écran ou le module qui planifie.
-- Une garde est une présence dans un service : une tournée ou une intervention DE CE SERVICE y est permise (une astreinte
-- permet tout service) ; un rendez-vous de consultation, ou l'activité d'un autre service, ne l'est pas.

create table staff.engagements (
  id uuid primary key default gen_random_uuid(),
  -- Compte de connexion : le même identifiant pour l'agenda, le registre du personnel et les signatures.
  user_id text not null,
  kind text not null check (kind in ('appointment', 'round', 'operation', 'rehab')),
  department_code text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  ref_type text not null,
  ref_id text not null,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  unique (ref_type, ref_id, user_id),
  constraint engagements_no_overlap exclude using gist (user_id with =, tstzrange(starts_at, ends_at) with &&)
);
create index engagements_user_idx on staff.engagements (user_id, starts_at);

-- Les rendez-vous à venir déjà pris entrent dans la table. Deux rendez-vous qui se chevauchent déjà : le premier est gardé.
insert into staff.engagements (user_id, kind, department_code, starts_at, ends_at, ref_type, ref_id)
  select practitioner_id, 'appointment', department_code, starts_at, ends_at, 'appointment', id::text
    from appointments.appointments where status in ('booked', 'arrived') and ends_at > now()
   order by created_at
  on conflict do nothing;

/** Une seule planification à la fois par personne : deux écrans qui planifient en même temps s'attendent. */
create function staff.lock_person(p_user text) returns void language sql as $$
  select pg_advisory_xact_lock(hashtextextended('staff:' || p_user, 0));
$$;

-- Première raison qui empêche de planifier cette personne, ou aucune ligne. SEULE définition de la règle : les créneaux
-- affichés, la liste des disponibilités et le refus à l'enregistrement l'utilisent tous.
create function staff.clash(
  p_user text, p_kind text, p_department text, p_from timestamptz, p_to timestamptz, p_ref_type text, p_ref_id text
) returns table (code text, what text, starts_at timestamptz, ends_at timestamptz) language sql stable as $$
  select c.code, c.what, c.s, c.e from (
    select 1 as rank, 'staff_unavailable' as code, m.status as what, null::timestamptz as s, null::timestamptz as e
      from staff.members m where m.user_id = p_user and m.status <> 'active'
    union all
    select 2, 'staff_on_leave', 'leave', (l.starts_on::timestamp - interval '3 hours') at time zone 'UTC',
           ((l.ends_on + 1)::timestamp - interval '3 hours') at time zone 'UTC'
      from staff.leaves l join staff.members m on m.id = l.member_id
     where m.user_id = p_user and l.status = 'approved'
       and (l.starts_on::timestamp - interval '3 hours') at time zone 'UTC' < p_to
       and ((l.ends_on + 1)::timestamp - interval '3 hours') at time zone 'UTC' > p_from
    union all
    select 3, 'staff_busy', g.kind, g.starts_at, g.ends_at
      from staff.engagements g
     where g.user_id = p_user and g.starts_at < p_to and g.ends_at > p_from
       and not (g.ref_type = coalesce(p_ref_type, '') and g.ref_id = coalesce(p_ref_id, ''))
    union all
    select 4, 'staff_on_shift', s.department_code, s.starts_at, s.ends_at
      from staff.shifts s join staff.members m on m.id = s.member_id
     where m.user_id = p_user and s.starts_at < p_to and s.ends_at > p_from
       and (p_kind = 'appointment' or (s.kind <> 'on_call' and s.department_code <> p_department))
  ) c order by c.rank, c.s limit 1;
$$;

create function staff.describe_clash(p_code text, p_what text, p_from timestamptz, p_to timestamptz)
returns text language sql immutable as $$
  select case when p_code is null then null else case p_code
    when 'staff_unavailable' then 'Cette personne n''est pas en activité.'
    when 'staff_on_leave' then 'Cette personne est en congé approuvé.'
    when 'staff_on_shift' then 'Cette personne est de garde (' || p_what || ')'
    else 'Cette personne est déjà prévue : ' || case p_what
      when 'appointment' then 'rendez-vous' when 'round' then 'tournée'
      when 'operation' then 'intervention au bloc' else 'séance de rééducation' end
  end || case when p_code in ('staff_on_shift', 'staff_busy') then
    to_char(p_from at time zone 'UTC' + interval '3 hours', ' "le" DD/MM "de" HH24:MI') ||
    to_char(p_to at time zone 'UTC' + interval '3 hours', ' "à" HH24:MI.') else '' end end;
$$;

create function staff.guard_engagement() returns trigger language plpgsql as $$
declare c record;
begin
  perform staff.lock_person(new.user_id);
  select * into c from staff.clash(new.user_id, new.kind, new.department_code, new.starts_at, new.ends_at, new.ref_type, new.ref_id);
  if found then
    raise exception '%', staff.describe_clash(c.code, c.what, c.starts_at, c.ends_at) using errcode = 'CH409', detail = c.code;
  end if;
  return new;
end $$;
create trigger engagements_guard before insert on staff.engagements
  for each row execute function staff.guard_engagement();

-- Garde ajoutée, ou compte rattaché à un agent : même règle, dans l'autre sens.
create function staff.shift_clash(p_user text, p_kind text, p_department text, p_from timestamptz, p_to timestamptz)
returns text language sql stable as $$
  select staff.describe_clash('staff_busy', g.kind, g.starts_at, g.ends_at) from staff.engagements g
   where g.user_id = p_user and g.starts_at < p_to and g.ends_at > p_from and g.ends_at > now()
     and (g.kind = 'appointment' or (p_kind <> 'on_call' and g.department_code <> p_department))
   order by g.starts_at limit 1;
$$;
create function staff.guard_shift() returns trigger language plpgsql as $$
declare u text; m text;
begin
  select user_id into u from staff.members where id = new.member_id;
  if u is null then return new; end if;
  perform staff.lock_person(u);
  m := staff.shift_clash(u, new.kind, new.department_code, new.starts_at, new.ends_at);
  if m is not null then raise exception '%', m using errcode = 'CH409', detail = 'staff_busy'; end if;
  return new;
end $$;
create trigger shifts_guard before insert on staff.shifts for each row execute function staff.guard_shift();

create function staff.guard_link() returns trigger language plpgsql as $$
declare m text;
begin
  if new.user_id is null or new.user_id is not distinct from old.user_id then return new; end if;
  perform staff.lock_person(new.user_id);
  select staff.shift_clash(new.user_id, s.kind, s.department_code, s.starts_at, s.ends_at) into m
    from staff.shifts s where s.member_id = new.id and s.ends_at > now()
     and staff.shift_clash(new.user_id, s.kind, s.department_code, s.starts_at, s.ends_at) is not null limit 1;
  if m is not null then raise exception '%', m using errcode = 'CH409', detail = 'staff_busy'; end if;
  return new;
end $$;
create trigger members_link_guard before update of user_id on staff.members
  for each row execute function staff.guard_link();

-- Congé approuvé : les activités prévues doivent d'abord être déplacées (les gardes sont déjà contrôlées par le module).
create function staff.guard_leave() returns trigger language plpgsql as $$
declare u text; m text;
begin
  if new.status <> 'approved' or old.status = 'approved' then return new; end if;
  select user_id into u from staff.members where id = new.member_id;
  if u is null then return new; end if;
  perform staff.lock_person(u);
  select staff.describe_clash('staff_busy', g.kind, g.starts_at, g.ends_at) into m from staff.engagements g
   where g.user_id = u and g.ends_at > now()
     and g.starts_at < ((new.ends_on + 1)::timestamp - interval '3 hours') at time zone 'UTC'
     and g.ends_at > (new.starts_on::timestamp - interval '3 hours') at time zone 'UTC'
   order by g.starts_at limit 1;
  if m is not null then
    raise exception '% Déplacez d''abord cette activité.', m using errcode = 'CH409', detail = 'engagements_in_period';
  end if;
  return new;
end $$;
create trigger leaves_guard before update of status on staff.leaves
  for each row execute function staff.guard_leave();

-- Un rendez-vous réserve le temps du praticien, quel que soit le chemin (accueil, portail patient, liste d'attente, report).
create function staff.sync_appointment() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' and new.rescheduled_from is not null then
    -- Report : l'ancien rendez-vous est annulé dans la même transaction.
    delete from staff.engagements where ref_type = 'appointment' and ref_id = new.rescheduled_from::text;
  end if;
  if tg_op = 'INSERT' and new.status in ('booked', 'arrived') then
    insert into staff.engagements (user_id, kind, department_code, starts_at, ends_at, ref_type, ref_id)
    values (new.practitioner_id, 'appointment', new.department_code, new.starts_at, new.ends_at, 'appointment', new.id::text);
  elsif new.status in ('cancelled', 'no_show') then
    delete from staff.engagements where ref_type = 'appointment' and ref_id = new.id::text;
  end if;
  return new;
end $$;
create trigger appointments_to_engagements after insert or update of status on appointments.appointments
  for each row execute function staff.sync_appointment();

revoke all on staff.engagements from public;
grant select, insert, delete on staff.engagements to chu_app;
grant update (ends_at) on staff.engagements to chu_app;
