alter table channels add column external_id text, add column secret text;
-- Identifica a mesma pessoa no comentário e no direct.
alter table leads add column contact text, add unique (tenant_id, contact);
-- O aviso do Instagram chega sem empresa: esta tabela diz de quem é a conta.
create table channel_routes (
  external_id text primary key,
  tenant_id uuid not null,
  channel_id uuid not null,
  foreign key (tenant_id, channel_id) references channels(tenant_id, id) on delete cascade
);
grant select on channel_routes to crm_app;
