-- Orçamento é o pedido antes da aprovação: não reserva estoque nem conta como valor a receber.
alter table orders drop constraint orders_stage_check;
alter table orders add check (stage in ('orcamento','sinal','comprar','produzir','pronto','enviado','cancelado'));
-- O que foi enviado ao cliente: {"sent_at","text","total","image","until","changed"}. changed: alterado depois do envio.
alter table orders add column quote jsonb, add column approved_at timestamptz;
