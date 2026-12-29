alter table leads add column is_lead boolean not null default true;
alter table channels add column known_at timestamptz;
-- Quem já tinha conversa antes da conexão. Guarda só o identificador, sem mensagens.
create table known_contacts (
  tenant_id uuid not null references tenants(id),
  channel_id uuid not null,
  jid text not null,
  primary key (tenant_id, channel_id, jid),
  foreign key (tenant_id, channel_id) references channels(tenant_id, id) on delete cascade
);
alter table known_contacts enable row level security;
alter table known_contacts force row level security;
create policy empresa on known_contacts
  using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
grant select, insert, delete on known_contacts to crm_app;
