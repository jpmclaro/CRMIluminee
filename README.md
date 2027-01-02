# CRM Iluminee

Caixa de entrada única com assistente, preparada para várias empresas.

## Rodar no PC (Docker)

1. Copie `.env.exemplo` para `.env` e preencha as duas senhas do banco.
2. `docker compose up -d --build`
3. Crie a empresa: `docker compose run --rm app npm run criar-empresa -- "Empresa" "Nome" email@exemplo.com`
4. Abra http://localhost:3210

Dados de exemplo: `docker compose run --rm -e DEMO_SENHA=escolha-uma-senha app npm run demo`

O assistente usa dois motores: a LLM local (ligue o servidor do LM Studio e preencha `LLM_LOCAL_MODEL`) e o Claude (`LLM_NUVEM_KEY`). Preencha o `.env` e repita o passo 2.

O WhatsApp se conecta na aba Canais. Quem já tinha conversa ou está salvo na agenda do celular entra em "Não são leads", sem o texto das mensagens. Isso é lido logo após o QR code: em uma conexão feita antes dessa função, desconecte e conecte de novo. O campo "É lead" na conversa muda isso a qualquer hora.

## Atualizar

`git pull` e depois `docker compose up -d --build`. O banco se atualiza sozinho e os dados ficam.

## Equipe e perfis

Quem cria a empresa é a dona. Em Equipe, ela adiciona pessoas, escolhe o perfil, bloqueia o acesso e cria senha nova. A senha aparece uma única vez.

- Dona: tudo.
- Atendimento: Conversas, Kanban, Clientes e Assistente. Cria pedidos e registra pagamentos.
- Produção: pedidos sem os valores de venda, Compras e Estoque. Move o pedido de Comprar insumos até Enviado.
- Financeiro: pedidos, sem mudar itens nem etapas, pagamentos e a tela Financeiro.

As permissões ficam em `src/roles.js`. Toda rota em `/api` declara a que exige; sem isso, o servidor não sobe.

## Pedidos, compras e estoque

Um só cadastro serve a quem revende e a quem produz. Cada item diz de onde vem:

- Comprado pronto: mercadoria, matéria-prima ou embalagem. Pode ser comprado em kg e usado em g.
- Feito para cada pedido: uma vela com cera e essência. O pedido usa os insumos ao entrar em produção.
- Feito antes: um home spray em estoque. Registrar a produção tira os insumos e põe o produto no estoque.
- Serviço: sem estoque.

Recipiente e embalagem são opções do produto, com um padrão já marcado. "Outra, só neste pedido" troca a opção e os insumos daquele pedido, sem mudar o cadastro.

Compras mostra o que falta para os pedidos confirmados, pelo prazo de envio, e para o estoque mínimo. O frete entra no custo médio. Faltar saldo avisa, mas não impede produzir. Em Conta, a dona escolhe se a empresa produz ou só revende e se o pedido espera o primeiro pagamento.

O assistente ainda não consulta nem muda pedidos.

O pedido aceita CPF ou CNPJ, inclusive o CNPJ com letras, e o produto aceita o código fiscal (NCM), com busca pelo nome. Os dois são opcionais e preparam a emissão de notas. O documento diz se o cliente é empresa e só aparece para quem vê valores. A tabela em `src/ncm.tsv` vem do repositório da Receita Federal e é a vigente em 2/1/2027.

## Preço

Em Preços, a dona diz quanto quer ganhar por mês, quantas horas trabalha por semana, os gastos fixos, as taxas e o lucro. Cada produto informa o tempo de fazer uma unidade. Preço mínimo = (insumos + tempo × valor da hora) ÷ (1 − taxas − lucro). O valor da hora é o ganho mais os gastos fixos, divididos pelas horas do mês.

O pedido mostra a mesma conta com a embalagem, o tempo, o frete e o desconto dele. Falta de custo ou de tempo aparece como aviso. Só a dona vê essa conta. Ela fica em `public/preco.js`.

## Primeira resposta automática

Em Canais, a dona liga e escreve uma mensagem que o CRM envia uma só vez a quem escreve pela primeira vez. Ela começa desligada, não usa IA e não vai para quem já foi respondido, tem responsável ou saiu de Novo. A conversa continua em Responder. Mensagens com mais de 30 minutos não recebem a resposta, por exemplo quando o computador ficou desligado. Comentários começam desmarcados, porque o Instagram aceita uma só resposta por comentário.

## Orçamento

O orçamento usa a mesma ficha do pedido, mas não reserva estoque, não entra em Compras nem no Financeiro. Ele vai pela conversa do cliente, com o mockup na mesma mensagem quando o canal é o WhatsApp. O CRM guarda o texto, o total e a imagem enviados, avisa se algo mudou depois e mostra há quantos dias o cliente não responde. "O cliente aprovou" transforma o orçamento em pedido aguardando sinal, com o mesmo número.

Para voltar a uma versão sem orçamento, aprove ou descarte antes os que estiverem abertos: a versão anterior os mostra em Comprar insumos, como se fossem pedidos.

## Financeiro

Mostra quanto sobrou no mês: o que foi recebido menos os gastos da empresa. O que foi para a casa aparece à parte. Conta o dia em que o dinheiro entrou ou saiu. Pagamentos de pedidos e compras pagas entram sozinhos; o resto é lançado na tela. Conta que se repete cria a do mês seguinte quando é paga. Lançamento errado é estornado, nunca apagado.

Vendas do mês somam o total dos pedidos enviados no mês, com frete, separado entre pessoa física e empresa. É uma estimativa: sem nota fiscal no CRM, o envio faz o papel da data da nota. Em Conta, a dona diz se é pessoa física, MEI, Simples ou outro regime, o mês de abertura e o que vendeu fora dos pedidos, e o Financeiro mostra quanto falta para o limite do ano. O Simples conta a venda desde janeiro de 2027. Para MEI e pessoa física não achamos regra clara, e a conta usa o maior valor entre vendido e recebido. Os limites ficam em `src/revenue.js`.

### Conta corrente

Em Financeiro, a conta corrente mostra o saldo e confere o extrato do banco com o que está no CRM. Acompanha uma conta por empresa, de qualquer banco que exporte OFX. Pode repetir um período: nada entra duas vezes.

- O saldo é o do banco até o último dia do extrato, mais o que o CRM registrou depois. No primeiro arquivo, a pessoa confirma o saldo, porque nem todo banco informa o certo.
- Uma linha se liga sozinha a um pagamento, compra ou lançamento quando há um único par de mesmo valor em até 5 dias, ou quando o nome aparece no extrato. As outras esperam um toque.
- "Só mudou de lugar" é aplicação, resgate ou transferência entre contas da mesma pessoa: muda o saldo, mas não é gasto nem receita.
- O que foi pago em dinheiro ou por outra conta é marcado e sai do saldo, mas continua no Financeiro.
- CPF, agência e conta de quem fez o Pix, que alguns bancos põem no texto, são retirados antes de guardar.
- As diferenças entre bancos ficam em `src/ofx.js`, e cada uma tem um exemplo em `test/ofx.test.js`. Linha repetida se reconhece pela contagem de data e valor, porque há banco que deixa o identificador vazio, repete ou muda.

## Senhas

Cada pessoa troca a própria senha em Conta. Quem esqueceu: `docker compose run --rm app npm run redefinir-senha -- email@exemplo.com`

## Medir a LLM

30 pedidos típicos, 7 novos, 30 já vistos e 20 inéditos, contados à parte, com clientes inventados, em um banco temporário que é apagado no fim. Nada é enviado, os dados reais não são lidos e o CRM pode continuar no ar. Funciona mesmo antes de ligar o assistente para a usuária: basta não repetir o `docker compose up` depois de mudar o `.env`.

1. LM Studio: carregue o modelo e ligue o servidor local.
2. `.env`: preencha `LLM_LOCAL_MODEL`. Se não souber o nome, rode o passo 4 e ele lista os disponíveis.
3. Nuvem: preencha `LLM_NUVEM_KEY` com uma chave da API da Anthropic. Cada execução gasta créditos dessa conta.
4. `docker compose build app` e `docker compose run --rm app npm run testar-llm`

A local é usada com o raciocínio desligado (`reasoning_effort: "none"`): no PC, o Qwen3.5 4B acertou mais e em menos tempo assim. A nuvem usa a API nativa da Anthropic, com o Claude Haiku 5.5.

Sem opções, cada pedido vai para o motor que o CRM usaria. `npm run testar-llm -- --motor local --vezes 3` mede um motor em tudo. `npm run testar-llm -- --parte local --vezes 3` roda só os pedidos da local, sem usar a nuvem. Os pedidos ficam em `scripts/llm/pedidos.js`.

Divisão, em `taskOf` (`src/agent.js`): consulta, resumo e uma mudança por vez ficam na local; escrever para cliente, dinheiro e várias mudanças vão para a nuvem. Um motor não cobre o outro: se um falhar ou faltar, a tela diz que aquela parte está fora do ar. A nuvem lê as conversas de que precisa para escrever, mas não recebe o que a local respondeu.

## Instagram

Precisa de conta profissional, um portfólio empresarial na Meta, um aplicativo que pertença a ele e o CRM acessível por HTTPS. O CRM usa o Unified Login (`graph.facebook.com`), o único que a Meta abre para aplicativos novos.

1. Preencha `CHAVE_SEGREDOS`, `INSTAGRAM_APP_SECRET` e `INSTAGRAM_VERIFY_TOKEN` no `.env` e repita o `docker compose up`.
2. No painel da Meta, use o caso "Manage messaging & content on Instagram" e crie uma configuração com as permissões `instagram_basic`, `instagram_manage_messages` e `instagram_manage_comments`. O segredo do `.env` é o do aplicativo da Meta.
3. Nos avisos (webhooks) do Instagram, cadastre `https://SEU-ENDERECO/avisos/instagram` com o mesmo texto de verificação e os campos `comments` e `messages`.
4. Convide a conta como Instagram Tester, aceite o convite no Instagram pela web e gere o token no painel. O painel mostra se ele vence.
5. `docker compose run --rm app npm run conectar-instagram -- email-da-usuaria@exemplo.com`

## Testes

`npm test`, com um Postgres local em que `postgres` entre sem senha, ou com `TEST_ADMIN_URL`.

## Como está organizado

- `db/`: tabelas. O banco só mostra a cada empresa as linhas dela (row level security). A aplicação entra como `crm_app`, que não pula essa regra.
- `src/inbox.js`: leads, conversas, prazos do Instagram e envio.
- `src/channels/`: um arquivo por canal, todos com `send()`.
- `src/engines.js`: LLM local e Claude.
- `src/agent.js`: funções do assistente e escolha do motor. Ele só propõe: enviar mensagem, mudar situação e mexer na lista dependem da confirmação da usuária.
- `src/facts.js`: acha preço, desconto, frete e prazo em um rascunho que ela não informou, para avisar na tela.
- `src/team.js`: pessoas da equipe. A tabela `users` não tem separação automática por empresa: as consultas filtram aqui.
- `src/stock.js`: itens, compras, produção e saldo. Só `move()` muda o saldo, sempre com um movimento registrado.
- `src/orders.js`: pedidos, etapas e pagamentos.
- `public/`: telas, sem etapa de compilação. `negocio.js` tem pedidos, compras e estoque. Cores e fonte ficam só em `tema.css`.

## Andamento da etapa 1

Pronto: base, login, caixa de entrada, assistente por texto, WhatsApp por QR code (testado com número real) e Instagram (só com testes simulados).

Falta:
- medir a LLM local no PC (seção Medir a LLM);
- criar o aplicativo na Meta e testar o Instagram com a conta real;
- fotos, vídeos e áudios no Instagram;
- pedidos por áudio ao assistente;
- túnel HTTPS (use `HTTPS=1`) e backup diário fora do PC.
