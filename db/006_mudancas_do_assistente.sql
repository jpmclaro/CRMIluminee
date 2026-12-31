-- Mudança proposta pelo assistente, como {"campo":"situacao","de":"novo","para":"fechado"}. Vazio quando é rascunho de mensagem.
alter table agent_actions add column change jsonb;
