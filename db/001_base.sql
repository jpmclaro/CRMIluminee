-- Tabelas globais: usadas só pelo login, antes de se saber a empresa.
create table tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  settings jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create table users (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  email text not null unique check (email = lower(email)),
  name text not null,
  password_hash text not null
);
create table sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null
);

-- Tabelas de cada empresa. As chaves compostas impedem ligar registros de empresas diferentes.
create table channels (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  kind text not null check (kind in ('demo','whatsapp_qr','whatsapp_cloud','instagram')),
  name text not null,
  primary key (tenant_id, id)
);
create table leads (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  name text not null,
  status text not null default 'novo'
    check (status in ('novo','em_conversa','orcamento','fechado','perdido')),
  origin text not null,
  origin_ref text,
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create table conversations (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  lead_id uuid not null,
  channel_id uuid not null,
  kind text not null check (kind in ('whatsapp','direct','comentario')),
  external_id text not null,
  last_inbound_at timestamptz,
  last_message_at timestamptz,
  last_direction text check (last_direction in ('entrada','saida')),
  primary key (tenant_id, id),
  unique (tenant_id, channel_id, external_id),
  foreign key (tenant_id, lead_id) references leads(tenant_id, id),
  foreign key (tenant_id, channel_id) references channels(tenant_id, id)
);
create table messages (
  id uuid not null default gen_random_uuid(),
  seq bigint generated always as identity,
  tenant_id uuid not null references tenants(id),
  conversation_id uuid not null,
  direction text not null check (direction in ('entrada','saida')),
  author text not null check (author in ('cliente','usuaria','agente')),
  body text not null,
  external_id text,
  status text not null check (status in ('recebida','enviando','enviada','falhou')),
  error text,
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, conversation_id, external_id),
  foreign key (tenant_id, conversation_id) references conversations(tenant_id, id)
);
create table agent_actions (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  user_id uuid not null references users(id),
  conversation_id uuid not null,
  body text not null,
  status text not null default 'proposta' check (status in ('proposta','aprovada','cancelada')),
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, conversation_id) references conversations(tenant_id, id)
);
create table agent_runs (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  engine text not null,
  task text not null,
  ok boolean not null,
  tokens int,
  ms int not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index on conversations (tenant_id, last_message_at desc);
create index on messages (tenant_id, conversation_id, seq);

do $$
declare t text;
begin
  foreach t in array array['channels','leads','conversations','messages','agent_actions','agent_runs'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy empresa on %I
      using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
      with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
    execute format('grant select, insert, update, delete on %I to crm_app', t);
  end loop;
end $$;
grant select on tenants, users to crm_app;
grant select, insert, delete on sessions to crm_app;
