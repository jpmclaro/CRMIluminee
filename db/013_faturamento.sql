-- Quem compra: true empresa, com CNPJ; false pessoa física. Vazio: pedido de antes desta coluna, ainda não informado.
alter table orders add column company boolean;
create index on orders (tenant_id, sent_at);
