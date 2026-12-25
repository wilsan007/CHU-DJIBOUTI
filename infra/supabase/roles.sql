-- Prépare un projet Supabase vierge (équivalent de services/api/src/bootstrap.ts, qui suppose un super-utilisateur).
-- À lancer une fois, avec le rôle `postgres` : supabase db query --linked -f infra/supabase/roles.sql
-- Les mots de passe se posent ensuite à part (docs/runbooks/supabase.md) : aucun secret ici.

-- Extensions utilisées par les migrations (le « create extension if not exists » des migrations ne fait alors rien).
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;
create extension if not exists btree_gist with schema extensions;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'chu_migrator') then
    create role chu_migrator login;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'chu_app') then
    create role chu_app login;
  end if;
end $$;

-- chu_migrator possède les tables et applique les migrations.
grant create on database postgres to chu_migrator;
grant usage, create on schema public to chu_migrator;
grant usage on schema extensions to chu_migrator, chu_app;
alter role chu_migrator set search_path = public, extensions;
alter role chu_app set search_path = public, extensions;

-- `postgres` (tableau de bord Supabase) voit les tables de l'application.
grant chu_migrator to postgres;
