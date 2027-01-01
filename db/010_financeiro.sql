-- O que entra e sai além dos pedidos e das compras, que já têm as próprias tabelas.
--   entrada   outra receita da empresa
--   saida     gasto da empresa
--   retirada  dinheiro que foi para a casa: a dona retirou ou pagou uma conta pessoal
create table entries (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  kind text not null check (kind in ('entrada','saida','retirada')),
  description text not null,
  amount numeric(12,2) not null check (amount > 0),
  due_on date not null,
  -- Vazio: ainda não foi pago ou recebido.
  paid_on date,
  -- Ao pagar, a do mês seguinte é criada.
  monthly boolean not null default false,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid,
  primary key (tenant_id, id),
  foreign key (tenant_id, user_id) references users(tenant_id, id),
  foreign key (tenant_id, voided_by) references users(tenant_id, id)
);
create index on entries (tenant_id, paid_on);
alter table entries enable row level security;
alter table entries force row level security;
create policy empresa on entries
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
-- Lançamento não se apaga nem se reescreve: estorna-se.
grant select, insert, update (paid_on, voided_at, voided_by) on entries to crm_app;

-- Compra pode ser paga depois. As que já existem contam como pagas no dia em que foram registradas.
alter table purchases add column paid_on date, add column due_on date;
update purchases set paid_on = (created_at at time zone 'America/Sao_Paulo')::date;
