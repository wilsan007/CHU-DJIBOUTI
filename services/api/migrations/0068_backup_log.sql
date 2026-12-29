-- P8-01 : date de chaque sauvegarde réussie, écrite par tools/backup/backup.sh et lue par la supervision.
-- Sans elle, une sauvegarde nocturne qui s'arrête passe inaperçue jusqu'au jour où l'on en a besoin.
create schema ops;
create table ops.backups (
  id bigint generated always as identity primary key,
  name text not null check (name ~ '^[a-z][a-z0-9_-]{0,39}$'),
  size_bytes bigint not null check (size_bytes > 0),
  finished_at timestamptz not null default now()
);
create index backups_name_idx on ops.backups (name, finished_at);
-- L'application lit seulement : elle ne peut pas annoncer une sauvegarde qui n'a pas eu lieu.
grant usage on schema ops to chu_app;
grant select on ops.backups to chu_app;
