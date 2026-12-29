-- Bloc opératoire : programme par salle, équipe, liste de contrôle, médicaments et matériel utilisés, comptes rendus.
create schema theatre;
create table theatre.counters (name text primary key, value bigint not null default 0);

-- Le service « BLOC » du catalogue est créé par l'administrateur (écran Catalogue) : ses actes payés deviennent des interventions.

-- Salles d'exemple, à remplacer par celles du CHU.
create table theatre.rooms (
  code text primary key,
  label_fr text not null,
  label_ar text not null,
  active boolean not null default true
);
insert into theatre.rooms (code, label_fr, label_ar) values
  ('SALLE-1', 'Salle 1', 'القاعة 1'), ('SALLE-2', 'Salle 2', 'القاعة 2');

create table theatre.operations (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  patient_id uuid not null,
  -- Ticket libéré par la caisse (ou urgence vitale) : sans lui, pas d'intervention.
  ticket_id uuid not null unique,
  order_id uuid not null,
  emergency boolean not null default false,
  room_code text references theatre.rooms (code),
  starts_at timestamptz,
  ends_at timestamptz,
  status text not null default 'to_schedule'
    check (status in ('to_schedule', 'scheduled', 'in_progress', 'done', 'cancelled')),
  -- Urgence vitale : démarrage malgré une liste incomplète ou une personne déjà prise, motif obligatoire.
  override_reason text,
  no_tray_reason text,
  started_at timestamptz,
  finished_at timestamptz,
  materials_confirmed_by text,
  cancel_reason text,
  created_at timestamptz not null default now(),
  check ((starts_at is null) = (ends_at is null)),
  check (ends_at is null or ends_at > starts_at),
  check (status not in ('scheduled', 'in_progress', 'done') or (room_code is not null and starts_at is not null)),
  -- Une salle, comme un patient, ne reçoit qu'une intervention à la fois : garanti par la base.
  constraint operations_room_free exclude using gist (room_code with =, tstzrange(starts_at, ends_at) with &&)
    where (status in ('scheduled', 'in_progress')),
  constraint operations_patient_free exclude using gist (patient_id with =, tstzrange(starts_at, ends_at) with &&)
    where (status in ('scheduled', 'in_progress'))
);
create index operations_time_idx on theatre.operations (starts_at);

create table theatre.team (
  operation_id uuid not null references theatre.operations (id),
  user_id text not null,
  name text not null,
  role text not null check (role in ('surgeon', 'anaesthetist', 'assistant', 'scrub_nurse', 'circulating_nurse')),
  -- Urgence vitale : la personne était déjà prévue ailleurs ; le texte dit où, pour la réorganiser.
  conflict text,
  primary key (operation_id, user_id)
);

-- Liste de contrôle : éléments généraux inspirés de la liste de l'OMS. À VALIDER par le CHU (décision D-06) avant l'usage réel.
create table theatre.checklist_items (
  code text primary key,
  phase text not null check (phase in ('sign_in', 'time_out', 'sign_out')),
  position integer not null,
  label_fr text not null,
  label_ar text not null,
  active boolean not null default true,
  validated_by text,
  validated_on date,
  check ((validated_by is null) = (validated_on is null))
);
insert into theatre.checklist_items (code, phase, position, label_fr, label_ar) values
  ('IN-IDENTITY', 'sign_in', 1, 'Identité, intervention et consentement confirmés', 'تأكيد الهوية والعملية والموافقة'),
  ('IN-SITE', 'sign_in', 2, 'Site opératoire marqué, ou sans objet', 'تعليم موضع العملية أو لا ينطبق'),
  ('IN-ANAESTHESIA', 'sign_in', 3, 'Matériel et médicaments d''anesthésie vérifiés', 'التحقق من معدات وأدوية التخدير'),
  ('IN-ALLERGY', 'sign_in', 4, 'Allergies du patient vérifiées', 'التحقق من حساسية المريض'),
  ('IN-STERILE', 'sign_in', 5, 'Stérilité des instruments vérifiée', 'التحقق من تعقيم الأدوات'),
  ('TO-TEAM', 'time_out', 1, 'Toute l''équipe s''est présentée', 'قدّم جميع أعضاء الفريق أنفسهم'),
  ('TO-PATIENT', 'time_out', 2, 'Patient, site et intervention confirmés à voix haute', 'تأكيد المريض والموضع والعملية بصوت عالٍ'),
  ('TO-IMAGING', 'time_out', 3, 'Imagerie nécessaire affichée, ou sans objet', 'عرض الصور اللازمة أو لا ينطبق'),
  ('OUT-COUNT', 'sign_out', 1, 'Compte des instruments, compresses et aiguilles correct', 'صحة عدّ الأدوات والكمادات والإبر'),
  ('OUT-SPECIMEN', 'sign_out', 2, 'Prélèvements étiquetés, ou sans objet', 'وسم العينات أو لا ينطبق'),
  ('OUT-CARE', 'sign_out', 3, 'Consignes de réveil transmises à l''équipe', 'تسليم تعليمات الإفاقة للفريق');

create table theatre.checklists (
  operation_id uuid not null references theatre.operations (id),
  phase text not null check (phase in ('sign_in', 'time_out', 'sign_out')),
  -- Codes cochés et libellés tels qu'affichés ce jour-là.
  answers jsonb not null,
  completed_by text not null,
  completed_by_name text,
  completed_at timestamptz not null default now(),
  -- Intervention reportée : la liste signée reste au dossier, mais elle est à refaire pour la nouvelle date.
  voided_at timestamptz
);
create unique index checklists_once_idx on theatre.checklists (operation_id, phase) where voided_at is null;

-- Médicaments et matériel réellement utilisés, en plus de la recette de l'acte. Déduits du stock à la saisie.
create table theatre.materials (
  id uuid primary key default gen_random_uuid(),
  operation_id uuid not null references theatre.operations (id),
  item_code text not null,
  label text not null,
  quantity integer not null check (quantity > 0),
  usage text not null check (usage in ('anaesthesia', 'surgery')),
  -- Lots prélevés : [{"lotId": ..., "quantity": ...}]
  depot_code text not null,
  lots jsonb not null,
  missing integer not null default 0,
  shortfall_id bigint,
  added_by text not null,
  added_by_name text,
  added_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by text,
  void_reason text,
  check ((voided_at is null) = (void_reason is null))
);
create index materials_operation_idx on theatre.materials (operation_id, added_at);

create table theatre.reports (
  operation_id uuid not null references theatre.operations (id),
  kind text not null check (kind in ('surgery', 'anaesthesia')),
  text text not null,
  signed_by text not null,
  signed_by_name text,
  signed_at timestamptz not null default now(),
  primary key (operation_id, kind)
);

revoke all on schema theatre from public;
revoke all on all tables in schema theatre from public;
grant usage on schema theatre to chu_app;
grant select, insert, update on theatre.counters, theatre.rooms, theatre.operations, theatre.checklist_items to chu_app;
grant select, insert, delete on theatre.team to chu_app;
grant update (voided_at) on theatre.checklists to chu_app;
grant select, insert on theatre.checklists, theatre.reports, theatre.materials to chu_app;
grant update (voided_at, voided_by, void_reason) on theatre.materials to chu_app;
