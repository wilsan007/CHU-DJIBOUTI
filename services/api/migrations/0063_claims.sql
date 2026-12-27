-- P3-01 : créances des organismes payeurs. Un bordereau réclame la part de l'organisme sur des factures déjà réglées par le
-- patient ; chaque ligne reçoit une décision, et chaque versement est une écriture en ajout seul.
insert into billing.counters (name) values ('claim_batch');

create table billing.claim_batches (
  id uuid primary key default gen_random_uuid(),
  number text not null unique,
  payer_code text not null,
  period_from date not null,
  period_to date not null,
  status text not null default 'draft' check (status in ('draft', 'sent', 'settled', 'cancelled')),
  total integer not null default 0 check (total >= 0),
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now(),
  -- Jour d'envoi à l'organisme : l'ancienneté de la créance part de là.
  sent_on date,
  sent_by text,
  sent_by_name text,
  cancel_reason text,
  check (period_to >= period_from),
  check ((status in ('sent', 'settled')) = (sent_on is not null)),
  check ((status = 'cancelled') = (cancel_reason is not null))
);
create index claim_batches_payer_idx on billing.claim_batches (payer_code, created_at);

create table billing.claims (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references billing.claim_batches (id),
  -- Une facture n'est réclamée qu'une fois.
  invoice_id uuid not null unique references billing.invoices (id),
  amount integer not null check (amount > 0),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'partial', 'rejected')),
  accepted_amount integer,
  reject_reason text,
  decided_by text,
  decided_by_name text,
  decided_at timestamptz,
  -- Facture annulée par un avoir après l'envoi : la ligne reste au bordereau, à régulariser avec l'organisme.
  credited_at timestamptz,
  constraint decision_matches_amount check (case status
    when 'pending' then accepted_amount is null
    when 'accepted' then accepted_amount is not null and accepted_amount = amount
    when 'partial' then accepted_amount is not null and accepted_amount > 0 and accepted_amount < amount
    else accepted_amount is not null and accepted_amount = 0 end),
  constraint refusal_has_reason check (status not in ('partial', 'rejected') or reject_reason is not null)
);
create index claims_batch_idx on billing.claims (batch_id);

create table billing.payer_payments (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references billing.claim_batches (id),
  -- Positif : reçu de l'organisme. Négatif : rendu à l'organisme, ou annulation d'une écriture (`reverses`).
  amount integer not null check (amount <> 0),
  reference text not null,
  received_on date not null,
  reverses uuid unique references billing.payer_payments (id),
  reason text,
  recorded_by text not null,
  recorded_by_name text,
  recorded_at timestamptz not null default now(),
  check ((reverses is null) = (reason is null))
);
create index payer_payments_batch_idx on billing.payer_payments (batch_id);
create trigger payer_payments_no_change before update or delete on billing.payer_payments
  for each row execute function billing.refuse_change();

-- Un bordereau envoyé est figé : ni son organisme, ni sa période, ni son total ne changent.
create function billing.guard_claim_batch() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Un bordereau ne se supprime pas.' using errcode = '42501';
  end if;
  if (old.id, old.number, old.payer_code, old.period_from, old.period_to, old.created_by, old.created_at)
     is distinct from (new.id, new.number, new.payer_code, new.period_from, new.period_to, new.created_by, new.created_at)
     or (old.status <> 'draft' and (old.total, old.sent_on, old.sent_by) is distinct from (new.total, new.sent_on, new.sent_by)) then
    raise exception 'Un bordereau envoyé n''est plus modifiable.' using errcode = '42501';
  end if;
  if old.status <> new.status and not (
       (old.status = 'draft' and new.status in ('sent', 'cancelled'))
    or (old.status = 'sent' and new.status = 'settled')
    or (old.status = 'settled' and new.status = 'sent')) then
    raise exception 'Changement de statut interdit : % vers %.', old.status, new.status using errcode = '42501';
  end if;
  return new;
end $$;
create trigger claim_batches_guard before update or delete on billing.claim_batches
  for each row execute function billing.guard_claim_batch();

create function billing.guard_claim() returns trigger language plpgsql as $$
declare batch_status text;
begin
  if tg_op = 'UPDATE' then
    if (old.id, old.batch_id, old.invoice_id, old.amount) is distinct from (new.id, new.batch_id, new.invoice_id, new.amount) then
      raise exception 'Une ligne de bordereau ne change ni de facture ni de montant.' using errcode = '42501';
    end if;
    return new;
  end if;
  select status into batch_status from billing.claim_batches
   where id = case when tg_op = 'DELETE' then old.batch_id else new.batch_id end;
  if batch_status is distinct from 'draft' then
    raise exception 'Les lignes d''un bordereau envoyé ne changent plus.' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger claims_guard before insert or update or delete on billing.claims
  for each row execute function billing.guard_claim();

-- Factures dont la part de l'organisme peut être réclamée.
create index invoices_claimable_idx on billing.invoices (payer_code, paid_at)
  where kind = 'invoice' and status = 'paid' and payer_amount > 0;

revoke all on billing.claim_batches, billing.claims, billing.payer_payments from public;
grant select, insert, update on billing.claim_batches to chu_app;
grant select, insert, update, delete on billing.claims to chu_app;
grant select, insert on billing.payer_payments to chu_app;
