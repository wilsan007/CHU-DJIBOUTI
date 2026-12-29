-- Seuils des constantes selon l'âge (P2-09). Table livrée vide : aucune valeur médicale n'est fournie avec le logiciel.
-- Une tranche va de age_min_days (compris) à age_max_days (non compris), pour que deux tranches se suivent sans trou ni double.
-- Sans validation nommée et datée, une tranche est un brouillon : elle ne s'applique jamais.
create table catalog.vital_limits_by_age (
  id bigint generated always as identity primary key,
  kind text not null references catalog.vital_limits (kind),
  age_min_days integer not null check (age_min_days >= 0),
  age_max_days integer not null check (age_max_days <= 54787),
  hard_min numeric not null,
  hard_max numeric not null,
  warn_min numeric not null,
  warn_max numeric not null,
  validated_by text,
  validated_on date,
  check (age_min_days < age_max_days),
  check (hard_min <= warn_min and warn_min < warn_max and warn_max <= hard_max),
  check ((validated_by is null) = (validated_on is null))
);
create index vital_limits_by_age_kind on catalog.vital_limits_by_age (kind, age_min_days);

-- Deux tranches d'une même constante ne se recouvrent jamais, même saisies en même temps par deux personnes : la ligne de la
-- constante sert de verrou. Équivaut à une contrainte d'exclusion, sans l'extension btree_gist à installer sur la base hébergée.
create function catalog.vital_limits_by_age_no_overlap() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  perform 1 from catalog.vital_limits where kind = new.kind for update;
  if exists (
    select 1 from catalog.vital_limits_by_age o
     where o.kind = new.kind and o.id <> new.id
       and o.age_min_days < new.age_max_days and new.age_min_days < o.age_max_days
  ) then
    raise exception 'tranches d''âge qui se recouvrent' using errcode = 'exclusion_violation';
  end if;
  return new;
end $$;
create trigger no_overlap before insert or update on catalog.vital_limits_by_age
  for each row execute function catalog.vital_limits_by_age_no_overlap();

revoke all on catalog.vital_limits_by_age from public;
grant select, insert, update, delete on catalog.vital_limits_by_age to chu_app;
