-- P4-05 : banque du sang. Livrée ÉTEINTE (décision D-09) : aucune valeur médicale n'est écrite ici, chaque réglage est vide.
-- Les interdits sont tenus par la base elle-même, quel que soit l'écran ou le programme qui écrit. Un refus porte le code CH409 et
-- son nom dans `detail` ; son message est écrit pour l'agent.

/** Interface du module identité : le dossier et tous ceux qui ont été fusionnés avec lui. */
create function identity.related_patients(p uuid) returns setof uuid language sql stable as $$
  with recursive up(id, merged_into) as (
    select id, merged_into from identity.patients where id = p
    union all
    select x.id, x.merged_into from identity.patients x join up on x.id = up.merged_into
  ), down(id) as (
    select id from up where merged_into is null
    union all
    select x.id from identity.patients x join down on x.merged_into = down.id
  )
  select id from down;
$$;

create schema blood;
create table blood.counters (name text primary key, value bigint not null default 0);
insert into blood.counters (name) values ('request');

create domain blood.abo_rh as text check (value in ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'));
create domain blood.component as text check (value in ('red_cells', 'plasma', 'platelets'));

create function blood.today() returns date language sql stable as $$
  select (now() at time zone 'UTC' + interval '3 hours')::date;
$$;
create function blood.refuse(p_code text, p_message text) returns void language plpgsql as $$
begin
  raise exception '%', p_message using errcode = 'CH409', detail = p_code;
end $$;

/* ------------------------------------------------------------------ réglages, tous vides à la livraison */

create table blood.settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  -- Personne qui a validé la mise en service (responsable de la transfusion), et l'administrateur qui l'a faite.
  service_validated_by text,
  service_validated_on date,
  service_changed_by text,
  service_changed_by_name text,
  service_changed_at timestamptz,
  -- Heures pendant lesquelles une épreuve de compatibilité reste valable.
  crossmatch_valid_hours integer check (crossmatch_valid_hours > 0),
  -- Minutes permises entre la sortie de la poche et le début de la transfusion.
  start_within_minutes integer check (start_within_minutes > 0),
  -- Minutes après lesquelles une poche sortie ne revient plus en stock.
  return_within_minutes integer check (return_within_minutes > 0),
  -- Urgence vitale et groupe du patient non confirmé : globules rouges O négatif permis ? Vide : non décidé, donc refusé.
  emergency_unknown_group boolean,
  validated_by text,
  validated_on date,
  constraint settings_ready check (not enabled or (service_validated_by is not null and service_validated_on is not null
    and crossmatch_valid_hours is not null and start_within_minutes is not null and validated_by is not null)),
  check ((validated_by is null) = (validated_on is null)),
  check (validated_by is not null or (crossmatch_valid_hours is null and start_within_minutes is null
    and return_within_minutes is null and emergency_unknown_group is null))
);
insert into blood.settings default values;

create table blood.products (
  code text primary key check (code ~ '^[A-Z0-9-]{2,20}$'),
  label_fr text not null,
  label_ar text not null,
  component blood.component not null,
  -- Durée de conservation après le prélèvement, et consigne de conservation : à valider par le responsable.
  shelf_life_days integer check (shelf_life_days > 0),
  storage text,
  active boolean not null default true,
  validated_by text,
  validated_on date,
  check ((validated_by is null) = (validated_on is null)),
  check ((shelf_life_days is null) = (validated_by is null))
);
insert into blood.products (code, label_fr, label_ar, component) values
  ('CGR', 'Concentré de globules rouges', 'مركّز كريات الدم الحمراء', 'red_cells'),
  ('PLASMA', 'Plasma', 'بلازما', 'plasma'),
  ('PLAQ', 'Plaquettes', 'صفائح دموية', 'platelets');

/** Examens obligatoires d'un don. Liste VIDE à la livraison : sans elle, aucune poche ne sort de quarantaine. */
create table blood.screening_tests (
  code text primary key check (code ~ '^[A-Z0-9-]{2,20}$'),
  label_fr text not null,
  label_ar text not null,
  active boolean not null default true,
  validated_by text not null,
  validated_on date not null
);

/** Plasma et plaquettes : table donneur → receveur, VIDE à la livraison. Les globules rouges n'y sont pas : leur règle est établie. */
create table blood.compatibility (
  component blood.component not null check (component <> 'red_cells'),
  donor blood.abo_rh not null,
  recipient blood.abo_rh not null,
  allowed boolean not null,
  validated_by text not null,
  validated_on date not null,
  primary key (component, donor, recipient)
);

create function blood.require_on() returns void language plpgsql as $$
begin
  if not (select enabled from blood.settings) then
    perform blood.refuse('module_off', 'La banque du sang n''est pas en service : le responsable de la transfusion doit d''abord la valider.');
  end if;
end $$;

/** Ce groupe peut-il être donné à ce patient ? `null` : règle non validée. */
create function blood.allowed(p_component text, p_donor text, p_recipient text) returns boolean language sql stable as $$
  select case when p_component = 'red_cells' then
    (rtrim(p_donor, '+-') = 'O' or rtrim(p_donor, '+-') = rtrim(p_recipient, '+-') or rtrim(p_recipient, '+-') = 'AB')
    and (right(p_donor, 1) = '-' or right(p_recipient, 1) = '+')
  else (select c.allowed from blood.compatibility c
         where c.component = p_component and c.donor = p_donor and c.recipient = p_recipient) end;
$$;

/* ------------------------------------------------------------------ groupe du patient */

create table blood.patient_groups (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  blood_group blood.abo_rh not null,
  sample_ref text not null check (length(btrim(sample_ref)) between 1 and 40),
  determined_by text not null,
  determined_by_name text,
  determined_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by text,
  voided_by_name text,
  void_reason text,
  check ((voided_at is null) = (void_reason is null)),
  check ((voided_at is null) = (voided_by is null))
);
create index patient_groups_idx on blood.patient_groups (patient_id);
create unique index patient_groups_person_idx on blood.patient_groups (patient_id, determined_by) where voided_at is null;

/**
 * Groupe du patient, dossiers fusionnés compris : `confirmed` seulement si toutes les déterminations concordent et que deux au moins
 * viennent de deux personnes ET de deux prélèvements différents.
 */
create function blood.patient_group(p uuid, out status text, out blood_group text) language plpgsql stable as $$
declare total int; groups int; one text;
begin
  select count(*), count(distinct g.blood_group::text), min(g.blood_group::text) into total, groups, one from blood.patient_groups g
   where g.voided_at is null and g.patient_id in (select identity.related_patients(p));
  status := case when total = 0 then 'none' when groups > 1 then 'discordant'
    when exists (select 1 from blood.patient_groups a join blood.patient_groups b
                   on a.determined_by <> b.determined_by and a.sample_ref <> b.sample_ref
                  where a.voided_at is null and b.voided_at is null
                    and a.patient_id in (select identity.related_patients(p))
                    and b.patient_id in (select identity.related_patients(p))) then 'confirmed'
    else 'partial' end;
  blood_group := case when status = 'confirmed' then one end;
end $$;

create function blood.guard_group() returns trigger language plpgsql as $$
declare same record;
begin
  if tg_op = 'UPDATE' then
    if old.voided_at is not null or (new.patient_id, new.blood_group, new.sample_ref, new.determined_by, new.determined_at)
       is distinct from (old.patient_id, old.blood_group, old.sample_ref, old.determined_by, old.determined_at) then
      raise exception 'Une détermination de groupe ne se réécrit pas : elle s''annule avec un motif.' using errcode = '42501';
    end if;
    return new;
  end if;
  perform blood.require_on();
  select g.determined_by = new.determined_by as person into same from blood.patient_groups g
   where g.voided_at is null and g.patient_id in (select identity.related_patients(new.patient_id))
     and (g.determined_by = new.determined_by or g.sample_ref = new.sample_ref)
   order by (g.determined_by = new.determined_by) desc limit 1;
  if found and same.person then
    perform blood.refuse('same_person', 'Vous avez déjà déterminé le groupe de ce patient : la seconde détermination revient à une autre personne.');
  elsif found then
    perform blood.refuse('same_sample', 'Ce prélèvement a déjà servi : la seconde détermination se fait sur un autre prélèvement.');
  end if;
  return new;
end $$;
create trigger patient_groups_guard before insert or update on blood.patient_groups
  for each row execute function blood.guard_group();

/** Deux dossiers aux groupes différents ne se fusionnent pas : ce sont peut-être deux personnes. */
create function blood.guard_merge() returns trigger language plpgsql as $$
begin
  if exists (select 1 from blood.patient_groups a join blood.patient_groups b on a.blood_group::text <> b.blood_group::text
              where a.voided_at is null and b.voided_at is null
                and a.patient_id in (select identity.related_patients(new.id))
                and b.patient_id in (select identity.related_patients(new.merged_into))) then
    perform blood.refuse('blood_groups_differ', 'Ces deux dossiers portent des groupes sanguins différents : ce sont peut-être deux personnes. La banque du sang doit d''abord refaire le contrôle et annuler le résultat faux.');
  end if;
  return new;
end $$;
create trigger patients_blood_guard before update of merged_into on identity.patients
  for each row when (old.merged_into is null and new.merged_into is not null) execute function blood.guard_merge();

/* ------------------------------------------------------------------ demandes */

create table blood.requests (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  patient_id uuid not null,
  stay_id uuid,
  department_code text not null,
  product_code text not null references blood.products (code),
  quantity integer not null check (quantity between 1 and 20),
  urgency text not null check (urgency in ('planned', 'urgent', 'vital')),
  indication text not null,
  needed_on date,
  requested_by text not null,
  requested_by_name text,
  requested_at timestamptz not null default now(),
  -- Urgence vitale : décision d'un médecin, avec sa raison.
  vital_reason text,
  vital_by text,
  vital_by_name text,
  vital_at timestamptz,
  status text not null default 'open' check (status in ('open', 'blocked', 'cancelled')),
  blocked_why text check (blocked_why in ('reaction', 'crossmatch')),
  cancel_reason text,
  check ((urgency = 'vital') = (vital_reason is not null)),
  check ((urgency = 'vital') = (vital_by is not null)),
  check (vital_reason is null or length(btrim(vital_reason)) >= 10),
  check ((status = 'blocked') = (blocked_why is not null)),
  check ((status = 'cancelled') = (cancel_reason is not null))
);
create index requests_patient_idx on blood.requests (patient_id);
create index requests_open_idx on blood.requests (requested_at) where status <> 'cancelled';

create function blood.guard_request() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    perform blood.require_on();
  elsif (new.number, new.patient_id, new.product_code, new.quantity, new.requested_by, new.requested_at)
     is distinct from (old.number, old.patient_id, old.product_code, old.quantity, old.requested_by, old.requested_at)
     or (old.urgency = 'vital' and (new.urgency, new.vital_reason, new.vital_by) is distinct from (old.urgency, old.vital_reason, old.vital_by)) then
    raise exception 'Une demande de sang ne se réécrit pas.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger requests_guard before insert or update on blood.requests
  for each row execute function blood.guard_request();

/* ------------------------------------------------------------------ poches */

create table blood.units (
  id uuid primary key default gen_random_uuid(),
  number text not null unique check (number ~ '^[A-Z0-9=&%./-]{3,40}$'),
  donation_number text not null check (donation_number ~ '^[A-Z0-9=&%./-]{3,40}$'),
  source text not null,
  product_code text not null references blood.products (code),
  blood_group blood.abo_rh not null,
  collected_on date not null,
  expires_on date not null,
  volume_ml integer check (volume_ml between 1 and 2000),
  status text not null default 'quarantine'
    check (status in ('quarantine', 'available', 'reserved', 'issued', 'transfused', 'discarded')),
  received_by text not null,
  received_by_name text,
  received_at timestamptz not null default now(),
  qualified_by text,
  qualified_by_name text,
  qualified_at timestamptz,
  -- Qualifiée une première fois : son étiquette ne se corrige plus.
  label_locked boolean not null default false,
  request_id uuid references blood.requests (id),
  issued_by text,
  issued_by_name text,
  issued_to text,
  issued_at timestamptz,
  -- Calculé par la base à la délivrance : urgence vitale servie sans épreuve valable.
  issued_without_crossmatch boolean not null default false,
  discard_reason text,
  check (expires_on >= collected_on),
  check ((status in ('reserved', 'issued', 'transfused')) = (request_id is not null)),
  check (status in ('quarantine', 'discarded') or qualified_at is not null),
  check (status not in ('issued', 'transfused') or (issued_at is not null and issued_by is not null)),
  check ((status = 'discarded') = (discard_reason is not null))
);
create index units_status_idx on blood.units (status, expires_on);
create index units_donation_idx on blood.units (donation_number);
create index units_request_idx on blood.units (request_id) where request_id is not null;

/** Résultats des examens d'un don : ils valent pour toutes ses poches. */
create table blood.donation_tests (
  id uuid primary key default gen_random_uuid(),
  donation_number text not null,
  test_code text not null references blood.screening_tests (code),
  result text not null check (result in ('compliant', 'non_compliant')),
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by text,
  voided_by_name text,
  void_reason text,
  check ((voided_at is null) = (void_reason is null))
);
create unique index donation_tests_live_idx on blood.donation_tests (donation_number, test_code) where voided_at is null;

create table blood.recalls (
  id uuid primary key default gen_random_uuid(),
  donation_number text not null,
  reason text not null,
  opened_by text not null,
  opened_by_name text,
  opened_at timestamptz not null default now(),
  outcome text check (outcome in ('cleared', 'destroyed')),
  close_note text,
  closed_by text,
  closed_by_name text,
  closed_at timestamptz,
  check ((closed_at is null) = (outcome is null)),
  check ((closed_at is null) = (close_note is null))
);
create unique index recalls_open_idx on blood.recalls (donation_number) where closed_at is null;

create table blood.crossmatches (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references blood.requests (id),
  unit_id uuid not null references blood.units (id),
  result text not null check (result in ('compatible', 'incompatible')),
  sample_ref text not null,
  performed_at timestamptz not null,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by text,
  voided_by_name text,
  void_reason text,
  check (performed_at <= recorded_at + interval '5 minutes'),
  check ((voided_at is null) = (void_reason is null))
);
create index crossmatches_unit_idx on blood.crossmatches (unit_id, request_id);

/**
 * Première raison qui empêche cette poche d'aller à ce patient, ou aucune ligne. SEULE définition des interdits : la liste des poches
 * proposées, l'API et les garde-fous ci-dessous l'utilisent. `p_step` : reserve, issue, transfuse.
 */
create function blood.refusal(p_unit uuid, p_request uuid, p_step text, out code text, out message text)
returns setof record language plpgsql stable as $$
declare u blood.units; r blood.requests; s blood.settings; component text; g record; ok boolean; at timestamptz;
begin
  select * into s from blood.settings;
  select * into u from blood.units where id = p_unit;
  select * into r from blood.requests where id = p_request;
  select p.component into component from blood.products p where p.code = u.product_code;
  g := blood.patient_group(r.patient_id);
  ok := blood.allowed(component, u.blood_group, g.blood_group);

  if not s.enabled then code := 'module_off'; message := 'La banque du sang n''est pas en service.';
  elsif u.status = 'transfused' then code := 'unit_used'; message := 'Cette poche a déjà été utilisée.';
  elsif u.status = 'discarded' then code := 'unit_discarded'; message := 'Cette poche a été éliminée.';
  elsif exists (select 1 from blood.recalls x where x.donation_number = u.donation_number and x.outcome is distinct from 'cleared') then
    code := 'unit_recalled'; message := 'Le don de cette poche est rappelé : elle ne doit pas être utilisée.';
  elsif u.status = 'quarantine' or u.qualified_at is null
     or exists (select 1 from blood.donation_tests x where x.donation_number = u.donation_number and x.voided_at is null and x.result <> 'compliant') then
    code := 'unit_not_qualified'; message := 'Cette poche n''est pas qualifiée : elle est encore en quarantaine.';
  elsif u.request_id is not null and u.request_id <> r.id then
    code := 'unit_taken'; message := 'Cette poche est réservée ou délivrée pour une autre demande.';
  elsif p_step = 'reserve' and u.status <> 'available' then
    code := 'already_reserved'; message := 'Cette poche est déjà réservée pour cette demande.';
  elsif p_step = 'issue' and u.status <> 'reserved' then
    code := 'unit_not_reserved'; message := 'Cette poche n''est pas réservée pour cette demande.';
  elsif p_step = 'transfuse' and u.status <> 'issued' then
    code := 'unit_not_issued'; message := 'Cette poche n''a pas été délivrée.';
  elsif u.expires_on < blood.today() then code := 'unit_expired'; message := 'Cette poche est périmée.';
  elsif r.status = 'blocked' then
    code := 'request_blocked'; message := 'Cette demande est bloquée après une réaction ou une épreuve incompatible : aucune autre poche ne peut être donnée.';
  elsif r.status = 'cancelled' then code := 'request_cancelled'; message := 'Cette demande est annulée.';
  elsif u.product_code <> r.product_code then
    code := 'product_mismatch'; message := 'Cette poche ne contient pas le produit demandé.';
  elsif p_step = 'reserve' and (select count(*) from blood.units x where x.request_id = r.id) >= r.quantity then
    code := 'request_served'; message := 'Le nombre de poches demandé est déjà atteint.';
  elsif g.status = 'discordant' and not (r.urgency = 'vital' and coalesce(s.emergency_unknown_group, false) and component = 'red_cells' and u.blood_group = 'O-') then
    code := 'group_discordant'; message := 'Les déterminations du groupe de ce patient ne concordent pas : refaites le contrôle.';
  elsif g.status <> 'confirmed' and r.urgency = 'vital' and s.emergency_unknown_group is null then
    code := 'emergency_group_rule_missing'; message := 'Groupe du patient non confirmé. La règle pour ce cas, en urgence vitale, n''est pas encore validée par le responsable de la transfusion.';
  elsif g.status <> 'confirmed' and not (r.urgency = 'vital' and s.emergency_unknown_group and component = 'red_cells' and u.blood_group = 'O-') then
    code := 'group_not_confirmed'; message := 'Le groupe de ce patient n''est pas confirmé : il faut deux déterminations concordantes, par deux personnes, sur deux prélèvements.';
  elsif g.status = 'confirmed' and ok is null then
    code := 'compatibility_not_validated'; message := 'La table des groupes permis pour ce produit n''est pas encore validée par le responsable de la transfusion.';
  elsif g.status = 'confirmed' and not ok then
    code := 'group_incompatible'; message := 'Le groupe de cette poche ne convient pas au groupe du patient.';
  elsif exists (select 1 from blood.crossmatches x join blood.requests q on q.id = x.request_id
                 where x.unit_id = u.id and x.voided_at is null and x.result = 'incompatible'
                   and q.patient_id in (select identity.related_patients(r.patient_id))) then
    code := 'crossmatch_incompatible'; message := 'Le laboratoire a trouvé cette poche incompatible avec ce patient.';
  end if;
  if code is not null then return next; return; end if;
  if p_step = 'reserve' then return; end if;

  -- L'urgence vitale décidée par un médecin lève l'épreuve, et elle seule.
  if r.urgency <> 'vital' then
    select max(x.performed_at) into at from blood.crossmatches x
     where x.unit_id = u.id and x.request_id = r.id and x.voided_at is null and x.result = 'compatible';
    if at is null then
      code := 'crossmatch_missing'; message := 'Aucune épreuve de compatibilité n''est enregistrée pour cette poche et ce patient.';
    elsif s.crossmatch_valid_hours is null then
      code := 'crossmatch_validity_missing'; message := 'La durée de validité de l''épreuve de compatibilité n''est pas encore validée.';
    elsif at + make_interval(hours => s.crossmatch_valid_hours) <= now() then
      code := 'crossmatch_expired'; message := 'L''épreuve de compatibilité n''est plus valable : elle doit être refaite.';
    end if;
  end if;
  if code is null and p_step = 'transfuse' then
    if s.start_within_minutes is null then
      code := 'start_delay_missing'; message := 'Le délai permis entre la sortie de la poche et la transfusion n''est pas encore validé.';
    elsif u.issued_at + make_interval(mins => s.start_within_minutes) <= now() then
      code := 'out_too_long'; message := 'Cette poche est sortie depuis trop longtemps : rendez-la à la banque du sang.';
    end if;
  end if;
  if code is not null then return next; end if;
end $$;

/** Première raison qui empêche de sortir cette poche de quarantaine, ou aucune ligne. */
create function blood.qualification_refusal(p_unit uuid, out code text, out message text)
returns setof record language plpgsql stable as $$
declare u blood.units;
begin
  select * into u from blood.units where id = p_unit;
  if not (select enabled from blood.settings) then code := 'module_off'; message := 'La banque du sang n''est pas en service.';
  elsif u.status <> 'quarantine' then code := 'not_in_quarantine'; message := 'Cette poche n''est pas en quarantaine.';
  elsif exists (select 1 from blood.recalls x where x.donation_number = u.donation_number and x.outcome is distinct from 'cleared') then
    code := 'unit_recalled'; message := 'Le don de cette poche est rappelé : elle ne doit pas être utilisée.';
  elsif u.expires_on < blood.today() then code := 'unit_expired'; message := 'Cette poche est périmée.';
  elsif not exists (select 1 from blood.screening_tests where active) then
    code := 'screening_list_missing'; message := 'La liste des examens obligatoires d''un don n''est pas encore validée.';
  elsif exists (select 1 from blood.donation_tests x where x.donation_number = u.donation_number and x.voided_at is null and x.result <> 'compliant') then
    code := 'screening_non_compliant'; message := 'Un examen de ce don n''est pas conforme : ses poches doivent être éliminées.';
  elsif exists (select 1 from blood.screening_tests s where s.active and not exists
                  (select 1 from blood.donation_tests x where x.donation_number = u.donation_number and x.test_code = s.code and x.voided_at is null)) then
    code := 'screening_incomplete'; message := 'Il manque un résultat parmi les examens obligatoires de ce don.';
  else return;
  end if;
  return next;
end $$;

create function blood.guard_unit() returns trigger language plpgsql as $$
declare p blood.products; why record;
begin
  if tg_op = 'INSERT' or (old.status = 'quarantine' and new.status = 'quarantine') then
    if tg_op = 'INSERT' and new.status <> 'quarantine' then
      perform blood.refuse('unit_not_qualified', 'Une poche entre toujours en quarantaine.');
    end if;
    if tg_op = 'UPDATE' and (old.label_locked or new.label_locked) then
      perform blood.refuse('label_locked', 'L''étiquette d''une poche déjà qualifiée ne se corrige plus : éliminez la poche.');
    end if;
    perform blood.require_on();
    -- Un don à la fois : une poche qui arrive et un rappel du même don s'attendent.
    perform pg_advisory_xact_lock(hashtextextended('blood:' || new.donation_number, 0));
    select * into p from blood.products where code = new.product_code;
    if not p.active then perform blood.refuse('product_inactive', 'Ce produit n''est plus utilisé.'); end if;
    if p.shelf_life_days is null then
      perform blood.refuse('shelf_life_missing', 'La durée de conservation de ce produit n''est pas encore validée.');
    end if;
    if new.expires_on > new.collected_on + p.shelf_life_days then
      perform blood.refuse('expiry_too_late', 'La date de péremption dépasse la durée de conservation validée pour ce produit.');
    end if;
    if new.collected_on > blood.today() then perform blood.refuse('collected_in_future', 'Le prélèvement est daté dans le futur.'); end if;
    if new.expires_on < blood.today() then perform blood.refuse('unit_expired', 'Cette poche est périmée.'); end if;
    if exists (select 1 from blood.recalls x where x.donation_number = new.donation_number and x.outcome is distinct from 'cleared') then
      perform blood.refuse('unit_recalled', 'Ce don est rappelé : aucune de ses poches ne doit être utilisée.');
    end if;
    if exists (select 1 from blood.units x where x.donation_number = new.donation_number and x.id <> new.id and x.status <> 'discarded'
                and (x.blood_group::text <> new.blood_group::text or x.collected_on <> new.collected_on)) then
      perform blood.refuse('donation_mismatch', 'Une autre poche de ce don porte un autre groupe ou une autre date de prélèvement : vérifiez les étiquettes.');
    end if;
    return new;
  end if;

  if (new.number, new.donation_number, new.source, new.product_code, new.blood_group, new.collected_on, new.expires_on, new.received_by, new.received_at)
     is distinct from
     (old.number, old.donation_number, old.source, old.product_code, old.blood_group, old.collected_on, old.expires_on, old.received_by, old.received_at) then
    raise exception 'L''étiquette d''une poche ne se modifie plus après la quarantaine.' using errcode = '42501';
  end if;
  if new.status = old.status then
    if new.request_id is distinct from old.request_id then
      perform blood.refuse('unit_taken', 'Cette poche est réservée ou délivrée pour une autre demande.');
    end if;
    if (new.issued_at, new.issued_without_crossmatch, new.discard_reason, new.qualified_at)
       is distinct from (old.issued_at, old.issued_without_crossmatch, old.discard_reason, old.qualified_at) then
      raise exception 'Ces informations ne changent qu''avec l''état de la poche.' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.status = 'transfused' then perform blood.refuse('unit_used', 'Cette poche a déjà été utilisée.'); end if;
  if old.status = 'discarded' then perform blood.refuse('unit_discarded', 'Cette poche a été éliminée.'); end if;
  if not ((old.status, new.status) in (('quarantine', 'available'), ('available', 'reserved'), ('reserved', 'available'), ('reserved', 'issued'),
      ('issued', 'transfused'), ('available', 'quarantine'), ('reserved', 'quarantine'), ('issued', 'quarantine')) or new.status = 'discarded') then
    perform blood.refuse('bad_step', 'Cette poche ne peut pas passer directement à cet état.');
  end if;

  if old.status = 'quarantine' and new.status = 'available' then
    select * into why from blood.qualification_refusal(old.id);
    if found then perform blood.refuse(why.code, why.message); end if;
    new.qualified_at := now();
    new.label_locked := true;
  elsif new.status = 'quarantine' then
    -- Retour ou rappel : la poche devra être qualifiée de nouveau. Une poche rappelée revient toujours.
    if old.status = 'issued' and not exists
       (select 1 from blood.recalls x where x.donation_number = old.donation_number and x.outcome is distinct from 'cleared') then
      if (select return_within_minutes from blood.settings) is null then
        perform blood.refuse('return_delay_missing', 'Le délai de retour d''une poche sortie n''est pas encore validé : éliminez la poche.');
      elsif old.issued_at + make_interval(mins => (select return_within_minutes from blood.settings)) <= now() then
        perform blood.refuse('return_too_late', 'Cette poche est sortie depuis trop longtemps pour revenir en stock : éliminez-la.');
      end if;
    end if;
    new.qualified_at := null; new.qualified_by := null; new.qualified_by_name := null;
  elsif new.status in ('reserved', 'issued') then
    -- Une demande à la fois : ni réservation de trop, ni délivrance pendant qu'une réaction la bloque.
    perform 1 from blood.requests where id = new.request_id for update;
    if new.status = 'issued' and new.request_id is distinct from old.request_id then
      perform blood.refuse('unit_taken', 'Cette poche est réservée ou délivrée pour une autre demande.');
    end if;
    select * into why from blood.refusal(old.id, new.request_id, case new.status when 'reserved' then 'reserve' else 'issue' end);
    if found then perform blood.refuse(why.code, why.message); end if;
    if new.status = 'issued' then
      new.issued_at := now();
      new.issued_without_crossmatch := not exists (
        select 1 from blood.crossmatches x cross join blood.settings s
         where x.unit_id = old.id and x.request_id = new.request_id and x.voided_at is null and x.result = 'compatible'
           and x.performed_at + make_interval(hours => s.crossmatch_valid_hours) > now());
    end if;
  elsif new.status = 'transfused' then
    if new.request_id is distinct from old.request_id or not exists
       (select 1 from blood.transfusions x where x.unit_id = old.id and x.request_id = old.request_id and x.started_at is not null) then
      perform blood.refuse('two_people_required', 'Deux personnes doivent d''abord confirmer la poche et le patient, au lit.');
    end if;
  end if;
  return new;
end $$;
create trigger units_guard before insert or update on blood.units
  for each row execute function blood.guard_unit();

create function blood.guard_donation_test() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if old.voided_at is not null or (new.donation_number, new.test_code, new.result, new.recorded_by, new.recorded_at)
       is distinct from (old.donation_number, old.test_code, old.result, old.recorded_by, old.recorded_at) then
      raise exception 'Un résultat ne se réécrit pas : il s''annule avec un motif.' using errcode = '42501';
    end if;
  else
    perform blood.require_on();
  end if;
  return new;
end $$;
create trigger donation_tests_guard before insert or update on blood.donation_tests
  for each row execute function blood.guard_donation_test();

create function blood.guard_crossmatch() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if old.voided_at is not null or (new.request_id, new.unit_id, new.result, new.sample_ref, new.performed_at, new.recorded_by, new.recorded_at)
       is distinct from (old.request_id, old.unit_id, old.result, old.sample_ref, old.performed_at, old.recorded_by, old.recorded_at) then
      raise exception 'Une épreuve ne se réécrit pas : elle s''annule avec un motif.' using errcode = '42501';
    end if;
    return new;
  end if;
  perform blood.require_on();
  if not exists (select 1 from blood.units u where u.id = new.unit_id and u.request_id = new.request_id) then
    perform blood.refuse('unit_not_reserved', 'Cette poche n''est pas réservée pour cette demande.');
  end if;
  return new;
end $$;
create trigger crossmatches_guard before insert or update on blood.crossmatches
  for each row execute function blood.guard_crossmatch();

create function blood.guard_recall() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('blood:' || new.donation_number, 0));
  elsif old.closed_at is not null or (new.donation_number, new.reason, new.opened_by, new.opened_at)
     is distinct from (old.donation_number, old.reason, old.opened_by, old.opened_at) then
    raise exception 'Un rappel ne se réécrit pas.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger recalls_guard before insert or update on blood.recalls
  for each row execute function blood.guard_recall();

/* ------------------------------------------------------------------ au lit du patient */

create table blood.transfusions (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references blood.units (id),
  request_id uuid not null references blood.requests (id),
  -- Patient de la carte lue au lit.
  patient_id uuid not null,
  verified_by text not null,
  verified_by_name text,
  verified_at timestamptz not null default now(),
  second_verified_by text,
  second_verified_by_name text,
  started_at timestamptz,
  ended_at timestamptz,
  ended_by text,
  ended_by_name text,
  outcome text check (outcome in ('complete', 'stopped')),
  observations text,
  cancelled_at timestamptz,
  cancelled_by text,
  cancelled_by_name text,
  cancel_reason text,
  constraint two_different_people check (verified_by <> second_verified_by),
  check ((started_at is null) = (second_verified_by is null)),
  check (ended_at is null or started_at is not null),
  check ((ended_at is null) = (outcome is null)),
  check ((ended_at is null) = (ended_by is null)),
  check (cancelled_at is null or started_at is null),
  check ((cancelled_at is null) = (cancel_reason is null))
);
-- Une poche ne va qu'à un seul patient, une seule fois.
create unique index transfusions_unit_idx on blood.transfusions (unit_id) where cancelled_at is null;
create index transfusions_patient_idx on blood.transfusions (patient_id);
create index transfusions_request_idx on blood.transfusions (request_id);

create function blood.guard_transfusion() returns trigger language plpgsql as $$
declare why record; r blood.requests;
begin
  if tg_op = 'UPDATE' then
    if old.cancelled_at is not null or old.ended_at is not null
       or (new.unit_id, new.request_id, new.patient_id, new.verified_by, new.verified_at)
          is distinct from (old.unit_id, old.request_id, old.patient_id, old.verified_by, old.verified_at)
       or (old.started_at is not null and (new.second_verified_by, new.started_at) is distinct from (old.second_verified_by, old.started_at)) then
      raise exception 'Une transfusion enregistrée ne se réécrit pas.' using errcode = '42501';
    end if;
    if old.started_at is not null or new.started_at is null then return new; end if;
    if new.second_verified_by = new.verified_by then
      perform blood.refuse('same_person', 'La seconde vérification revient à une autre personne.');
    end if;
  elsif new.started_at is not null then
    perform blood.refuse('two_people_required', 'Deux personnes doivent confirmer la poche et le patient, l''une après l''autre.');
  end if;
  select * into r from blood.requests where id = new.request_id for update;
  perform 1 from blood.units where id = new.unit_id for update;
  if new.patient_id not in (select identity.related_patients(r.patient_id)) then
    perform blood.refuse('wrong_patient', 'ARRÊTEZ : cette poche n''est pas destinée à ce patient.');
  end if;
  select * into why from blood.refusal(new.unit_id, new.request_id, 'transfuse');
  if found then perform blood.refuse(why.code, why.message); end if;
  if new.started_at is not null then new.started_at := now(); end if;
  return new;
end $$;
create trigger transfusions_guard before insert or update on blood.transfusions
  for each row execute function blood.guard_transfusion();

create function blood.mark_transfused() returns trigger language plpgsql as $$
begin
  update blood.units set status = 'transfused' where id = new.unit_id;
  return null;
end $$;
create trigger transfusions_started after update on blood.transfusions
  for each row when (old.started_at is null and new.started_at is not null) execute function blood.mark_transfused();

create table blood.reactions (
  id uuid primary key default gen_random_uuid(),
  transfusion_id uuid not null references blood.transfusions (id),
  noticed_at timestamptz not null,
  signs text[] not null check (cardinality(signs) > 0 and signs <@ array['fever', 'chills', 'rash', 'breathing', 'pressure', 'pain', 'vomiting', 'dark_urine', 'bleeding', 'other']),
  severity text not null check (severity in ('minor', 'serious', 'critical')),
  description text,
  immediate_action text,
  incident_number text not null,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  check (not ('other' = any(signs)) or description is not null)
);
create index reactions_idx on blood.reactions (transfusion_id);

/** Une réaction bloque les autres poches de la demande ; une épreuve incompatible trouvée après la délivrance aussi. */
create function blood.block_request() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'reactions' then
    if not exists (select 1 from blood.transfusions x where x.id = new.transfusion_id and x.started_at is not null) then
      perform blood.refuse('not_started', 'Cette transfusion n''a pas commencé.');
    end if;
    update blood.requests set status = 'blocked', blocked_why = 'reaction', cancel_reason = null
     where id = (select request_id from blood.transfusions where id = new.transfusion_id);
  elsif exists (select 1 from blood.units u where u.id = new.unit_id and u.status in ('issued', 'transfused')) then
    update blood.requests set status = 'blocked', blocked_why = 'crossmatch' where id = new.request_id and status = 'open';
  end if;
  return null;
end $$;
create trigger reactions_block after insert on blood.reactions for each row execute function blood.block_request();
create trigger crossmatches_block after insert on blood.crossmatches
  for each row when (new.result = 'incompatible') execute function blood.block_request();

/* ------------------------------------------------------------------ histoire de chaque poche et de chaque demande, en ajout seul */

create table blood.events (
  id bigint generated always as identity primary key,
  unit_id uuid references blood.units (id),
  request_id uuid references blood.requests (id),
  transfusion_id uuid references blood.transfusions (id),
  kind text not null,
  note text,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  check (unit_id is not null or request_id is not null)
);
create index events_unit_idx on blood.events (unit_id, id);
create index events_request_idx on blood.events (request_id, id);
create index events_vital_idx on blood.events (recorded_at) where kind = 'issued_without_crossmatch';
create index events_transfusion_idx on blood.events (transfusion_id, id) where transfusion_id is not null;

create function blood.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'Cette écriture de la banque du sang ne se modifie ni ne se supprime (%).', tg_table_name using errcode = '42501';
end $$;
create trigger events_no_change before update or delete on blood.events for each row execute function blood.refuse_change();
create trigger reactions_no_change before update or delete on blood.reactions for each row execute function blood.refuse_change();
create trigger units_no_delete before delete on blood.units for each row execute function blood.refuse_change();
create trigger transfusions_no_delete before delete on blood.transfusions for each row execute function blood.refuse_change();

revoke all on schema blood from public;
revoke all on all tables in schema blood from public;
grant usage on schema blood to chu_app;
grant select, insert, update on blood.counters, blood.products, blood.screening_tests, blood.patient_groups, blood.requests, blood.units,
  blood.donation_tests, blood.recalls, blood.crossmatches, blood.transfusions to chu_app;
grant select, update on blood.settings to chu_app;
grant select, insert, delete on blood.compatibility to chu_app;
grant select, insert on blood.reactions, blood.events to chu_app;
