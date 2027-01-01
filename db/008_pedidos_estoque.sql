-- Serve a quem revende, a quem produz por encomenda, a quem produz para o estoque e a quem presta serviço.
-- supply diz de onde o item vem:
--   compra     comprado pronto: mercadoria de revenda ou insumo. Tem estoque.
--   estoque    produzido antes da venda. Tem estoque, e produzir consome a composição.
--   encomenda  produzido para cada pedido. Não tem estoque: o pedido consome a composição.
--   servico    sem estoque.
create table items (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  name text not null,
  unit text not null default 'un',
  -- Como se compra: cera usada em g e comprada em kg tem buy_unit 'kg' e buy_factor 1000. O saldo é sempre em unit.
  buy_unit text,
  buy_factor numeric(14,3) not null default 1 check (buy_factor > 0),
  supply text not null check (supply in ('compra','estoque','encomenda','servico')),
  sells boolean not null,
  price numeric(12,2) check (price >= 0),
  min_stock numeric(14,3) not null default 0 check (min_stock >= 0),
  -- Saldo e custo médio saem de stock_moves. Só src/stock.js os altera, junto com o movimento.
  on_hand numeric(14,3) not null default 0,
  cost numeric(14,4) not null default 0,
  active boolean not null default true,
  primary key (tenant_id, id)
);
create unique index on items (tenant_id, lower(name)) where active;
-- Composição: quanto de cada item entra em uma unidade do produto.
create table item_parts (
  tenant_id uuid not null,
  item_id uuid not null,
  part_id uuid not null,
  qty numeric(14,3) not null check (qty > 0),
  primary key (tenant_id, item_id, part_id),
  check (item_id <> part_id),
  foreign key (tenant_id, item_id) references items(tenant_id, id),
  foreign key (tenant_id, part_id) references items(tenant_id, id)
);

-- Escolhas do cliente que mudam os insumos ou o preço, como o pote e a embalagem de uma vela.
-- Evitam cadastrar um produto para cada combinação. standard é o padrão do grupo, já marcado em um pedido novo.
create table item_options (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null,
  item_id uuid not null,
  grp text not null,
  name text not null,
  price_add numeric(12,2) not null default 0,
  standard boolean not null default false,
  primary key (tenant_id, id),
  unique (tenant_id, item_id, grp, name),
  foreign key (tenant_id, item_id) references items(tenant_id, id)
);
create unique index on item_options (tenant_id, item_id, grp) where standard;
create table option_parts (
  tenant_id uuid not null,
  option_id uuid not null,
  part_id uuid not null,
  qty numeric(14,3) not null check (qty > 0),
  primary key (tenant_id, option_id, part_id),
  foreign key (tenant_id, option_id) references item_options(tenant_id, id) on delete cascade,
  foreign key (tenant_id, part_id) references items(tenant_id, id)
);

create table orders (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  number int not null,
  lead_id uuid,
  customer text not null,
  stage text not null default 'sinal' check (stage in ('sinal','comprar','produzir','pronto','enviado','cancelado')),
  event_on date,
  ship_by date,
  address text not null default '',
  notes text not null default '',
  freight numeric(12,2) not null default 0 check (freight >= 0),
  discount numeric(12,2) not null default 0 check (discount >= 0),
  total numeric(12,2) not null check (total >= 0),
  -- Quando os itens saíram do estoque. Vazio: ainda não saíram.
  consumed_at timestamptz,
  sent_at timestamptz,
  image_id uuid,
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, number),
  foreign key (tenant_id, lead_id) references leads(tenant_id, id),
  foreign key (tenant_id, image_id) references messages(tenant_id, id)
);
create table order_lines (
  id bigint generated always as identity,
  tenant_id uuid not null,
  order_id uuid not null,
  item_id uuid,
  description text not null,
  -- Cópia do que foi escolhido, como [{"grp":"Pote","name":"Vidro"}]: mudar o cadastro não muda o pedido.
  -- Feita só para este pedido, no lugar do padrão: {"grp":"Embalagem","name":"Caixa azul","custom":true,"parts":[{"item":"…","qty":1}]}.
  options jsonb not null default '[]',
  qty numeric(14,3) not null check (qty > 0),
  price numeric(12,2) not null check (price >= 0),
  primary key (tenant_id, id),
  foreign key (tenant_id, order_id) references orders(tenant_id, id),
  foreign key (tenant_id, item_id) references items(tenant_id, id)
);
-- O que o pedido tira do estoque. extra: acrescentado à mão, além da composição.
create table order_needs (
  tenant_id uuid not null,
  order_id uuid not null,
  item_id uuid not null,
  extra boolean not null,
  qty numeric(14,3) not null check (qty > 0),
  primary key (tenant_id, order_id, item_id, extra),
  foreign key (tenant_id, order_id) references orders(tenant_id, id),
  foreign key (tenant_id, item_id) references items(tenant_id, id)
);
create table payments (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null,
  order_id uuid not null,
  amount numeric(12,2) not null check (amount > 0),
  user_id uuid not null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, order_id) references orders(tenant_id, id),
  foreign key (tenant_id, user_id) references users(tenant_id, id)
);

create table purchases (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  supplier text not null default '',
  status text not null default 'pedida' check (status in ('pedida','recebida','cancelada')),
  expected_on date,
  freight numeric(12,2) not null default 0 check (freight >= 0),
  total numeric(12,2) not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  received_at timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, user_id) references users(tenant_id, id)
);
create table purchase_lines (
  tenant_id uuid not null,
  purchase_id uuid not null,
  item_id uuid not null,
  qty numeric(14,3) not null check (qty > 0),
  -- Valor pago pela linha inteira, como aparece na nota.
  amount numeric(12,2) not null check (amount >= 0),
  primary key (tenant_id, purchase_id, item_id),
  foreign key (tenant_id, purchase_id) references purchases(tenant_id, id),
  foreign key (tenant_id, item_id) references items(tenant_id, id)
);

create table stock_moves (
  id bigint generated always as identity,
  tenant_id uuid not null references tenants(id),
  item_id uuid not null,
  qty numeric(14,3) not null check (qty <> 0),
  kind text not null check (kind in ('compra','producao','consumo','pedido','devolucao','contagem')),
  unit_cost numeric(14,4) not null,
  order_id uuid,
  purchase_id uuid,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, item_id) references items(tenant_id, id),
  foreign key (tenant_id, order_id) references orders(tenant_id, id),
  foreign key (tenant_id, purchase_id) references purchases(tenant_id, id),
  foreign key (tenant_id, user_id) references users(tenant_id, id)
);
create index on orders (tenant_id, stage);
create index on orders (tenant_id, lead_id);
create index on order_lines (tenant_id, order_id);
create index on payments (tenant_id, order_id);
create index on stock_moves (tenant_id, item_id, id);
create index on stock_moves (tenant_id, order_id);

alter table events add column order_id uuid, add foreign key (tenant_id, order_id) references orders(tenant_id, id);
alter table events drop constraint events_kind_check;
alter table events add check (kind in ('situacao','lead','responsavel','equipe','pedido','empresa'));
create index on events (tenant_id, order_id, id);

do $$
declare t text;
begin
  foreach t in array array['items','item_parts','item_options','option_parts','orders','order_lines','order_needs','payments','purchases','purchase_lines','stock_moves'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy empresa on %I
      using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
      with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
    execute format('grant select, insert on %I to crm_app', t);
  end loop;
end $$;
-- Pedido, compra, pagamento e movimento nunca são apagados: cancelam-se ou estornam-se.
grant update on items, orders, purchases to crm_app;
grant delete on item_parts, item_options, option_parts, order_lines, order_needs to crm_app;
grant update (voided_at) on payments to crm_app;
grant update (settings) on tenants to crm_app;
