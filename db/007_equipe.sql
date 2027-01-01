-- Quem já tinha acesso é a dona da empresa.
alter table users add column role text not null default 'dona' check (role in ('dona','atendimento','producao','financeiro'));
alter table users alter column role drop default;
alter table users add column active boolean not null default true;
alter table users add unique (tenant_id, id);
-- users fica fora da separação por linha, porque o login vem antes de se saber a empresa: src/team.js filtra por empresa.
grant insert (tenant_id, email, name, password_hash, role), update (role, active) on users to crm_app;

-- A chave composta impede ligar a pessoa de uma empresa aos dados de outra.
alter table leads add column owner_id uuid, add foreign key (tenant_id, owner_id) references users(tenant_id, id);
alter table messages add column user_id uuid, add foreign key (tenant_id, user_id) references users(tenant_id, id);

-- Quem mudou o quê. detail: {"de":"novo","para":"fechado"}
create table events (
  id bigint generated always as identity,
  tenant_id uuid not null references tenants(id),
  user_id uuid not null,
  lead_id uuid,
  kind text not null check (kind in ('situacao','lead','responsavel','equipe')),
  detail jsonb not null default '{}',
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, user_id) references users(tenant_id, id),
  foreign key (tenant_id, lead_id) references leads(tenant_id, id)
);
create index on events (tenant_id, lead_id, id);
alter table events enable row level security;
alter table events force row level security;
create policy empresa on events
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
-- Sem update nem delete: o registro não se altera.
grant select, insert on events to crm_app;
