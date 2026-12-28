-- P4-06 : réanimation. Niveau de soins des lits, liste de surveillance configurable (rien n'est validé à la livraison, D-10),
-- entrées et sorties, réglages des appareils, dispositifs posés, relève. Dans `nursing`, tout est en ajout seul.

/* ------------------------------------------------------------------ lits et passages en réanimation */

alter table hosp.beds add column level text not null default 'ward' check (level in ('ward', 'intermediate', 'icu'));
-- Niveau du lit AU MOMENT de l'entrée ou du changement de lit : reclasser un lit plus tard ne réécrit pas l'histoire du patient.
-- Avant cette migration, aucun lit n'était classé : tous valent « ward ».
alter table hosp.stays add column admitted_level text not null default 'ward'
  check (admitted_level in ('ward', 'intermediate', 'icu'));
alter table hosp.bed_moves
  add column from_level text not null default 'ward' check (from_level in ('ward', 'intermediate', 'icu')),
  add column to_level text not null default 'ward' check (to_level in ('ward', 'intermediate', 'icu'));

/* ------------------------------------------------------------------ liste de surveillance */

create table catalog.icu_items (
  code text primary key check (code ~ '^[A-Z0-9-]{2,30}$'),
  section text not null check (section in ('fluid_in', 'fluid_out', 'ventilation', 'monitoring', 'score', 'device')),
  position integer generated always as identity,
  label_fr text not null,
  label_ar text not null,
  -- Un mode de ventilation s'écrit, une pression se mesure.
  value_type text not null default 'number' check (value_type in ('number', 'text')),
  unit text,
  -- Bornes : aucune à la livraison. Hors des bornes « possibles » : refus ; hors des bornes « habituelles » : à confirmer.
  hard_min numeric,
  hard_max numeric,
  warn_min numeric,
  warn_max numeric,
  validated_by text,
  validated_on date,
  active boolean not null default true,
  check ((validated_by is null) = (validated_on is null)),
  constraint icu_items_bounds_validated
    check (validated_by is not null or coalesce(hard_min, hard_max, warn_min, warn_max) is null),
  check (section in ('ventilation', 'monitoring', 'score') or (value_type = 'number' and unit is null)),
  check (coalesce(hard_min, hard_max, warn_min, warn_max) is null
    or (value_type = 'number' and section in ('ventilation', 'monitoring', 'score')))
);
-- Des NOMS seulement, à valider par le service. Aucun score, aucune borne.
insert into catalog.icu_items (code, section, label_fr, label_ar, value_type, unit) values
  ('IN-IV', 'fluid_in', 'Perfusion', 'تسريب وريدي', 'number', null),
  ('IN-DRUG', 'fluid_in', 'Médicaments injectés', 'أدوية محقونة', 'number', null),
  ('IN-BLOOD', 'fluid_in', 'Transfusion', 'نقل دم', 'number', null),
  ('IN-TUBE', 'fluid_in', 'Alimentation par sonde', 'تغذية بالأنبوب', 'number', null),
  ('IN-ORAL', 'fluid_in', 'Boissons', 'مشروبات', 'number', null),
  ('OUT-URINE', 'fluid_out', 'Urines', 'بول', 'number', null),
  ('OUT-DRAIN', 'fluid_out', 'Drains', 'مفجرات', 'number', null),
  ('OUT-GASTRIC', 'fluid_out', 'Aspiration gastrique, vomissements', 'شفط معدي وقيء', 'number', null),
  ('OUT-STOOL', 'fluid_out', 'Selles liquides', 'براز سائل', 'number', null),
  ('OUT-OTHER', 'fluid_out', 'Autres pertes', 'خسائر أخرى', 'number', null),
  ('VENT-MODE', 'ventilation', 'Mode de ventilation', 'نمط التهوية', 'text', null),
  ('VENT-FIO2', 'ventilation', 'FiO₂', 'نسبة الأكسجين المستنشق', 'number', '%'),
  ('VENT-PEEP', 'ventilation', 'PEP', 'الضغط الإيجابي آخر الزفير', 'number', 'cmH₂O'),
  ('VENT-VT', 'ventilation', 'Volume courant', 'الحجم الجاري', 'number', 'ml'),
  ('VENT-RATE', 'ventilation', 'Fréquence réglée', 'التردد المضبوط', 'number', '/min'),
  ('VENT-PPLAT', 'ventilation', 'Pression de plateau', 'ضغط الهضبة', 'number', 'cmH₂O'),
  ('O2-FLOW', 'ventilation', 'Débit d''oxygène', 'تدفق الأكسجين', 'number', 'l/min'),
  ('MON-RR', 'monitoring', 'Fréquence respiratoire', 'معدل التنفس', 'number', '/min'),
  ('DEV-TUBE', 'device', 'Sonde d''intubation', 'أنبوب رغامي', 'number', null),
  ('DEV-TRACH', 'device', 'Canule de trachéotomie', 'قنية فغر الرغامى', 'number', null),
  ('DEV-CVC', 'device', 'Cathéter veineux central', 'قسطرة وريدية مركزية', 'number', null),
  ('DEV-ART', 'device', 'Cathéter artériel', 'قسطرة شريانية', 'number', null),
  ('DEV-PIV', 'device', 'Voie veineuse périphérique', 'خط وريدي محيطي', 'number', null),
  ('DEV-URINE', 'device', 'Sonde urinaire', 'قسطرة بولية', 'number', null),
  ('DEV-GASTRIC', 'device', 'Sonde gastrique', 'أنبوب معدي', 'number', null),
  ('DEV-DRAIN', 'device', 'Drain', 'مفجر', 'number', null);

-- Une seule ligne : heure de début de la journée de surveillance et validation de TOUTE la liste. Changer la liste retire la validation.
create table catalog.icu_settings (
  id boolean primary key default true check (id),
  day_start_hour integer not null default 0 check (day_start_hour between 0 and 23),
  version integer not null default 1,
  validated_by text,
  validated_on date,
  check ((validated_by is null) = (validated_on is null))
);
insert into catalog.icu_settings default values;

/* ------------------------------------------------------------------ surveillance : ajout seul */

-- Une ligne sans volume annule la ligne qu'elle corrige (saisie sur le mauvais patient, par exemple). Zéro est une vraie mesure.
create table nursing.fluid_balance (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null references hosp.stays (id),
  patient_id uuid not null,
  direction text not null check (direction in ('in', 'out')),
  item_code text not null references catalog.icu_items (code),
  volume_ml integer check (volume_ml >= 0),
  observed_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  corrects uuid constraint fluid_balance_corrected_once unique references nursing.fluid_balance (id),
  correction_reason text,
  check ((corrects is null) = (correction_reason is null)),
  check (volume_ml is not null or corrects is not null)
);
create index fluid_balance_stay_idx on nursing.fluid_balance (stay_id, observed_at);

-- Réglages et mesures des appareils, scores lus et saisis par l'agent (jamais calculés).
create table nursing.device_settings (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null references hosp.stays (id),
  patient_id uuid not null,
  device text not null check (device in ('ventilation', 'monitoring', 'score')),
  item_code text not null references catalog.icu_items (code),
  value_number numeric,
  value_text text,
  unit text,
  confirmed_unusual boolean not null default false,
  observed_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  corrects uuid constraint device_settings_corrected_once unique references nursing.device_settings (id),
  correction_reason text,
  check ((corrects is null) = (correction_reason is null)),
  check (value_number is null or value_text is null),
  check (value_number is not null or value_text is not null or corrects is not null)
);
create index device_settings_stay_idx on nursing.device_settings (stay_id, observed_at);

-- Dispositifs posés : chaque ligne donne l'état du dispositif après l'action ; la dernière fait foi, les autres restent lisibles.
create table nursing.device_events (
  id bigint generated always as identity primary key,
  device_id uuid not null,
  seq integer not null check (seq >= 1),
  stay_id uuid not null references hosp.stays (id),
  patient_id uuid not null,
  action text not null check (action in ('placed', 'removed', 'corrected', 'voided')),
  item_code text not null references catalog.icu_items (code),
  site text,
  placed_at timestamptz not null,
  removed_at timestamptz,
  reason text,
  recorded_at timestamptz not null default now(),
  recorded_by text not null,
  recorded_by_name text,
  constraint device_events_once unique (device_id, seq),
  check ((seq = 1) = (action = 'placed')),
  check (removed_at is null or removed_at >= placed_at),
  check (action <> 'removed' or removed_at is not null),
  check (action not in ('corrected', 'voided') or reason is not null)
);
create index device_events_stay_idx on nursing.device_events (stay_id);

-- Relève : écrite par l'équipe qui part, reçue par une autre personne.
create table nursing.handovers (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null references hosp.stays (id),
  patient_id uuid not null,
  situation text not null,
  watch text,
  todo text,
  given_at timestamptz not null default now(),
  given_by text not null,
  given_by_name text,
  corrects uuid constraint handovers_corrected_once unique references nursing.handovers (id),
  correction_reason text,
  check ((corrects is null) = (correction_reason is null))
);
create index handovers_stay_idx on nursing.handovers (stay_id, given_at desc);
create table nursing.handover_receipts (
  handover_id uuid constraint handover_received_once primary key references nursing.handovers (id),
  received_at timestamptz not null default now(),
  received_by text not null,
  received_by_name text
);

revoke all on catalog.icu_items, catalog.icu_settings from public;
revoke all on nursing.fluid_balance, nursing.device_settings, nursing.device_events, nursing.handovers,
  nursing.handover_receipts from public;
grant select, insert, update on catalog.icu_items to chu_app;
grant select, update on catalog.icu_settings to chu_app;
grant usage, select on all sequences in schema catalog to chu_app;
-- Ni update ni delete : l'ajout seul est garanti par les droits.
grant select, insert on nursing.fluid_balance, nursing.device_settings, nursing.device_events, nursing.handovers,
  nursing.handover_receipts to chu_app;
grant usage, select on all sequences in schema nursing to chu_app;
