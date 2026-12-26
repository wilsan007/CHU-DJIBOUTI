-- P1-08 : contrôle qualité et automates du laboratoire.

-- Un lot de contrôle s'épuise : le niveau se retire sans perdre ses mesures.
alter table lab.qc_targets add column lot text, add column active boolean not null default true;
-- La cible en vigueur au moment de la mesure : changer de lot ne réécrit pas l'histoire.
alter table lab.qc_runs add column mean numeric, add column sd numeric, add column lot text, add column run_by_name text;

-- Ce qui a été fait après un contrôle en alerte ou rejeté.
create table lab.qc_actions (
  id bigint generated always as identity primary key,
  run_id bigint not null references lab.qc_runs (id),
  note text not null,
  noted_by text not null,
  noted_by_name text,
  noted_at timestamptz not null default now()
);
create index qc_actions_run_idx on lab.qc_actions (run_id);
create trigger qc_actions_no_change before update or delete on lab.qc_actions
  for each row execute function lab.refuse_change();

-- Journal des messages d'automates : ce qui est entré, ce qui a été refusé et pourquoi. Aucune valeur de résultat.
create table lab.analyzer_messages (
  id bigint generated always as identity primary key,
  analyzer text not null,
  specimen_number text,
  accepted integer not null default 0,
  rejected jsonb not null default '[]',
  received_by text not null,
  received_at timestamptz not null default now()
);
create index analyzer_messages_idx on lab.analyzer_messages (analyzer, received_at desc);
create trigger analyzer_messages_no_change before update or delete on lab.analyzer_messages
  for each row execute function lab.refuse_change();

revoke all on lab.qc_actions, lab.analyzer_messages from public;
grant select, insert on lab.qc_actions, lab.analyzer_messages to chu_app;
grant usage, select on all sequences in schema lab to chu_app;
