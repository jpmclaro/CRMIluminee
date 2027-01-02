-- Conta corrente da empresa. O saldo é o de opening_on, no fim do dia, mais o extrato do banco depois dele.
create table bank_accounts (
  tenant_id uuid primary key references tenants(id),
  opening_on date not null,
  opening numeric(14,2) not null
);
-- Cada arquivo OFX importado.
create table bank_statements (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references bank_accounts(tenant_id) on delete cascade,
  -- Banco e conta do arquivo, para não misturar duas contas. Vazio: o arquivo não diz.
  account text not null,
  starts_on date not null,
  ends_on date not null,
  -- Saldo que o banco informou. Vazio: o arquivo não trouxe o deste período.
  balance numeric(14,2),
  balance_on date,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, user_id) references users(tenant_id, id)
);
create table bank_lines (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null,
  statement_id uuid not null,
  -- Identificador dado pelo banco. Ajuda a reconhecer a linha, mas há banco que o deixa vazio, repete ou muda.
  fitid text not null,
  on_date date not null,
  amount numeric(14,2) not null check (amount <> 0),
  memo text not null,
  -- Só passou pela conta: aplicação, resgate ou transferência entre contas da mesma pessoa. Não entra no Financeiro.
  transfer boolean not null default false,
  seq bigint generated always as identity,
  primary key (tenant_id, id),
  foreign key (tenant_id, statement_id) references bank_statements(tenant_id, id) on delete cascade
);
create index on bank_lines (tenant_id, on_date);

do $$
declare t text;
begin
  foreach t in array array['bank_accounts','bank_statements','bank_lines'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy empresa on %I
      using (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
      with check (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
    execute format('grant select, insert, delete on %I to crm_app', t);
  end loop;
  -- bank_line  a linha do extrato que confirma o movimento
  -- off_bank   não passou por esta conta: dinheiro, cartão ou outra conta
  foreach t in array array['payments','purchases','entries'] loop
    execute format('alter table %I add column bank_line uuid, add column off_bank boolean not null default false,
      add foreign key (tenant_id, bank_line) references bank_lines(tenant_id, id) on delete set null (bank_line)', t);
    execute format('create index on %I (tenant_id, bank_line)', t);
    execute format('grant update (bank_line, off_bank) on %I to crm_app', t);
  end loop;
end $$;
grant update (opening_on, opening) on bank_accounts to crm_app;
grant update (transfer) on bank_lines to crm_app;
-- Criado ao conferir o extrato: desfazer a conferência também o estorna.
alter table payments add column from_bank boolean not null default false;
alter table entries add column from_bank boolean not null default false;
