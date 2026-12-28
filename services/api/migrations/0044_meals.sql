-- Repas des patients hospitalisés (P5-06) : régimes, jeûnes, commande par unité, feuille de cuisine, distribution.
-- La cuisine voit le lit, le régime et les allergies alimentaires, jamais le diagnostic. Le nom reste caché tant que la
-- décision D-15 n'est pas rendue (`meals.options`).
-- La décision D-15 règle aussi les régimes, les textures, les heures limites et les menus : ces tables sont livrées vides.
create schema meals;

create table meals.options (
  only_row boolean primary key default true check (only_row),
  kitchen_sees_name boolean not null default false,
  decided_by text,
  decided_on date,
  check ((decided_by is null) = (decided_on is null)),
  check (not kitchen_sees_name or decided_by is not null)
);
insert into meals.options default values;

-- Régimes et textures : une seule liste, deux familles.
create table meals.diets (
  code text primary key,
  kind text not null check (kind in ('diet', 'texture')),
  label_fr text not null,
  label_ar text not null,
  active boolean not null default true,
  validated_by text,
  validated_on date,
  check ((validated_by is null) = (validated_on is null))
);

-- Aliments qui donnent une allergie : `code` est la classe notée dans les allergies du dossier.
create table meals.allergens (
  code text primary key check (code = lower(btrim(code)) and code <> ''),
  label_fr text not null,
  label_ar text not null,
  active boolean not null default true,
  validated_by text,
  validated_on date,
  check ((validated_by is null) = (validated_on is null))
);

-- Services de repas de la journée. Sans heure limite, la commande reste ouverte jusqu'à la préparation.
create table meals.meal_services (
  code text primary key,
  label_fr text not null,
  label_ar text not null,
  position integer not null default 1,
  order_before time,
  -- L'heure limite tombe la veille (premier repas du matin, par exemple).
  order_day_before boolean not null default false,
  served_at time,
  active boolean not null default true,
  validated_by text,
  validated_on date,
  check ((validated_by is null) = (validated_on is null)),
  check (order_before is not null or not order_day_before)
);

create table meals.menus (
  day date not null,
  service_code text not null references meals.meal_services (code),
  -- Vide : le menu vaut pour tous les régimes.
  diet_code text not null default '',
  text_fr text not null,
  text_ar text not null,
  updated_by text not null,
  updated_by_name text,
  updated_at timestamptz not null default now(),
  primary key (day, service_code, diet_code)
);

-- Régime d'un séjour. Ajout seul : la dernière ligne est le régime en cours, les autres sont l'historique.
create table meals.stay_diets (
  id bigint generated always as identity primary key,
  stay_id uuid not null references hosp.stays (id),
  diet_code text references meals.diets (code),
  texture_code text references meals.diets (code),
  -- Consigne lue par la cuisine.
  kitchen_note text,
  set_by text not null,
  set_by_name text,
  set_at timestamptz not null default now()
);
create index stay_diets_stay_idx on meals.stay_diets (stay_id, id desc);

-- Patient à jeun : de telle heure à telle heure, ou jusqu'à nouvel ordre.
create table meals.fasts (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null references hosp.stays (id),
  starts_at timestamptz not null,
  ends_at timestamptz,
  -- Lu par les soignants seulement.
  reason text not null,
  set_by text not null,
  set_by_name text,
  set_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by text,
  lifted_by_name text,
  check (ends_at is null or ends_at > starts_at),
  check ((lifted_at is null) = (lifted_by is null))
);
-- Un seul jeûne à la fois par séjour, même si deux soignants le notent ensemble.
create unique index fasts_one_open on meals.fasts (stay_id) where lifted_at is null;

-- Allergie du dossier dont la classe n'est pas dans la liste des aliments : un soignant dit si la cuisine doit la connaître.
create table meals.allergy_choices (
  allergy_id uuid primary key references clinical.allergies (id),
  is_food boolean not null,
  -- Mots lus par la cuisine, écrits par le soignant : jamais le texte libre du dossier.
  kitchen_label text,
  chosen_by text not null,
  chosen_by_name text,
  chosen_at timestamptz not null default now(),
  check (is_food = (kitchen_label is not null))
);

-- Une commande par patient et par repas : la deuxième est refusée par la base.
create table meals.orders (
  id uuid primary key default gen_random_uuid(),
  stay_id uuid not null references hosp.stays (id),
  day date not null,
  service_code text not null references meals.meal_services (code),
  decision text not null check (decision in ('meal', 'fasting', 'none')),
  reason text,
  -- Jeûnes et interventions que le soignant avait sous les yeux en confirmant le repas.
  confirmed_for text[] not null default '{}',
  late boolean not null default false,
  version integer not null default 1,
  ordered_by text not null,
  ordered_by_name text,
  ordered_at timestamptz not null default now(),
  -- Ce que la cuisine a préparé : le plateau ne change plus après coup sans qu'elle le voie.
  prepared jsonb,
  prepared_at timestamptz,
  outcome text check (outcome in ('served', 'refused', 'not_served')),
  outcome_reason text,
  outcome_by text,
  outcome_by_name text,
  outcome_at timestamptz,
  unique (stay_id, day, service_code),
  check (decision <> 'none' or reason is not null),
  check ((prepared is null) = (prepared_at is null)),
  check ((outcome is null) = (outcome_at is null) and (outcome is null) = (outcome_by is null)),
  check (outcome is null or outcome = 'served' or outcome_reason is not null)
);
create index orders_meal_idx on meals.orders (day, service_code);

-- Commande validée pour toute une unité : une seule fois par repas.
create table meals.ward_orders (
  ward text not null,
  day date not null,
  service_code text not null references meals.meal_services (code),
  validated_by text not null,
  validated_by_name text,
  validated_at timestamptz not null default now(),
  primary key (ward, day, service_code)
);

-- Préparation lancée par la cuisine ; la version augmente quand elle prend des changements en compte.
create table meals.sheets (
  day date not null,
  service_code text not null references meals.meal_services (code),
  version integer not null default 1,
  prepared_by text not null,
  prepared_by_name text,
  prepared_at timestamptz not null default now(),
  primary key (day, service_code)
);

revoke all on schema meals from public;
revoke all on all tables in schema meals from public;
grant usage on schema meals to chu_app;
grant select, update on meals.options to chu_app;
grant select, insert, update on meals.diets, meals.allergens, meals.meal_services, meals.orders, meals.sheets,
  meals.allergy_choices to chu_app;
grant select, insert, update, delete on meals.menus to chu_app;
grant select, insert on meals.stay_diets, meals.fasts, meals.ward_orders to chu_app;
grant update (lifted_at, lifted_by, lifted_by_name) on meals.fasts to chu_app;
grant usage, select on all sequences in schema meals to chu_app;
