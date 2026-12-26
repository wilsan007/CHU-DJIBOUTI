-- P1-09 : impressions des reçus. La première est l'original, les suivantes portent « DUPLICATA » et leur rang.
-- Table en ajout seul : on ne peut pas faire repasser un duplicata pour un original.
create table billing.receipt_prints (
  id bigint generated always as identity primary key,
  payment_id uuid not null references billing.payments (id),
  copy integer not null check (copy >= 0),
  printed_by text not null,
  printed_by_name text,
  printed_at timestamptz not null default now(),
  unique (payment_id, copy)
);
create trigger receipt_prints_no_change before update or delete on billing.receipt_prints
  for each row execute function billing.refuse_change();

revoke all on billing.receipt_prints from public;
grant select, insert on billing.receipt_prints to chu_app;
grant usage, select on all sequences in schema billing to chu_app;

create index payments_session_idx on billing.payments (cash_session_id);
create index invoices_credit_issued_idx on billing.invoices (issued_at) where kind = 'credit_note';
