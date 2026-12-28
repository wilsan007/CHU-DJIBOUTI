-- Changements de lit pendant un séjour. Ajout seul.
create table hosp.bed_moves (
  id bigint generated always as identity primary key,
  stay_id uuid not null references hosp.stays (id),
  from_bed text not null references hosp.beds (code),
  to_bed text not null references hosp.beds (code),
  reason text not null,
  moved_by text not null,
  moved_by_name text,
  moved_at timestamptz not null default now(),
  check (from_bed <> to_bed)
);
create index bed_moves_stay_idx on hosp.bed_moves (stay_id, moved_at);
revoke all on hosp.bed_moves from public;
grant select, insert on hosp.bed_moves to chu_app;
grant usage, select on all sequences in schema hosp to chu_app;
