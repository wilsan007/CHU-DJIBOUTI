-- Stocks (P1-10) : annulation motivée d'une commande et trace de chaque inventaire appliqué.
-- Le numéro 0057 reste réservé à une demande de fusion ouverte.

alter table stock.purchase_orders
  add column note text,
  add column cancelled_at timestamptz,
  add column cancelled_by_name text,
  add column cancel_reason text;
create index purchase_orders_created_idx on stock.purchase_orders (created_at desc);
create index purchase_order_lines_order_idx on stock.purchase_order_lines (order_id);

create table stock.inventories (
  number text primary key,
  depot_code text not null references stock.depots (code),
  reason text not null check (length(reason) >= 5),
  counted integer not null check (counted > 0),
  -- Lots dont le compte différait : article, lot, théorique, compté, écart.
  gaps jsonb not null,
  created_by text not null,
  created_by_name text,
  created_at timestamptz not null default now()
);

create function stock.refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'Cette écriture du stock ne se modifie ni ne se supprime (%).', tg_table_name using errcode = '42501';
end $$;
create trigger inventories_no_change before update or delete on stock.inventories
  for each row execute function stock.refuse_change();

revoke all on stock.inventories from public;
grant select, insert on stock.inventories to chu_app;
