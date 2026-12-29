-- { kind, state: baixando | pronta | falhou, mime, name, file }
alter table messages add column media jsonb;
