-- Tempo de trabalho por unidade, em minutos. Vazio: ainda não informado, diferente de zero.
alter table items add column minutes numeric(10,2) check (minutes >= 0);
alter table order_lines add column minutes numeric(10,2) check (minutes >= 0);
