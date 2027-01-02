-- Mensagem que o próprio CRM envia no primeiro contato. Não conta como atendimento.
alter table messages drop constraint messages_author_check;
alter table messages add check (author in ('cliente','usuaria','agente','automatica'));
