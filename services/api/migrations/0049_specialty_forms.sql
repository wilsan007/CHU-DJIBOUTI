-- Examens spécialisés : formulaires par service ou par acte (données, pas du code) et réponses saisies pour un patient.

create table clinical.specialty_forms (
  code text not null check (code ~ '^[A-Z][A-Z0-9_-]{1,29}$'),
  -- Une version publiée ne change plus : les réponses déjà saisies restent lisibles telles qu'elles ont été posées.
  version integer not null check (version > 0),
  departments text[] not null default '{}',
  acts text[] not null default '{}',
  definition jsonb not null,
  active boolean not null default true,
  validated_by text,
  validated_on date,
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (code, version),
  check (cardinality(departments) + cardinality(acts) > 0),
  check ((validated_by is null) = (validated_on is null))
);

-- Réponses en ajout seul : une correction est une nouvelle révision, l'ancienne reste.
create table clinical.specialty_records (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  consultation_id uuid references clinical.consultations (id),
  -- Ticket d'un autre module : pas de clé étrangère, contrôlé par le service.
  ticket_id uuid,
  form_code text not null,
  form_version integer not null,
  revision integer not null check (revision > 0),
  answers jsonb not null,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  foreign key (form_code, form_version) references clinical.specialty_forms (code, version),
  check (num_nonnulls(consultation_id, ticket_id) = 1)
);
create unique index specialty_records_consultation_idx
  on clinical.specialty_records (consultation_id, form_code, revision) where consultation_id is not null;
create unique index specialty_records_ticket_idx
  on clinical.specialty_records (ticket_id, form_code, revision) where ticket_id is not null;
create index specialty_records_patient_idx on clinical.specialty_records (patient_id, recorded_at desc);

create trigger specialty_records_no_change before update or delete on clinical.specialty_records
  for each row execute function clinical.refuse_change();
create trigger specialty_records_need_draft before insert on clinical.specialty_records
  for each row when (new.consultation_id is not null) execute function clinical.require_draft();

revoke all on clinical.specialty_forms, clinical.specialty_records from public;
grant select, insert on clinical.specialty_forms, clinical.specialty_records to chu_app;
-- Seuls l'activation et la validation changent après publication.
grant update (active, validated_by, validated_on) on clinical.specialty_forms to chu_app;
