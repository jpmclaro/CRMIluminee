-- O que a nota fiscal vai pedir. Tudo opcional: nunca impede um pedido nem um cadastro.
-- document: CPF ou CNPJ só com letras e números. O CNPJ pode ter letras.
alter table orders add column document text check (document ~ '^(\d{11}|[0-9A-Z]{12}\d{2})$');
alter table items add column ncm text check (ncm ~ '^\d{8}$');
