# CRM Iluminee

Caixa de entrada única com assistente, preparada para várias empresas.

## Rodar no PC (Docker)

1. Copie `.env.exemplo` para `.env` e preencha as duas senhas do banco.
2. `docker compose up -d --build`
3. Crie a empresa: `docker compose run --rm app npm run criar-empresa -- "Empresa" "Nome" email@exemplo.com`
4. Abra http://localhost:3210

Dados de exemplo: `docker compose run --rm -e DEMO_SENHA=escolha-uma-senha app npm run demo`

Para usar a LLM local, ligue o servidor do LM Studio, preencha `LLM_LOCAL_MODEL` no `.env` e repita o passo 2.

O WhatsApp se conecta na aba Canais. Toda pessoa que escrever para esse número vira lead, inclusive contatos pessoais.

## Testes

`npm test`, com um Postgres local em que `postgres` entre sem senha, ou com `TEST_ADMIN_URL`.

## Como está organizado

- `db/`: tabelas. O banco só mostra a cada empresa as linhas dela (row level security). A aplicação entra como `crm_app`, que não pula essa regra.
- `src/inbox.js`: leads, conversas, prazos do Instagram e envio.
- `src/channels/`: um arquivo por canal, todos com `send()`.
- `src/agent.js`: funções do assistente e escolha do motor. Ele nunca envia sem aprovação.
- `public/`: telas, sem etapa de compilação.

## Andamento da etapa 1

Pronto: base, login, caixa de entrada, assistente por texto, WhatsApp por QR code.

Falta:
- testar o WhatsApp com um número real;
- testar a LLM local com pedidos típicos;
- Instagram (comentários e direct), pela API oficial;
- pedidos por áudio e envio de imagens;
- túnel HTTPS (use `HTTPS=1`) e backup diário fora do PC.
