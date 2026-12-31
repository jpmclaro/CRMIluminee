import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createDb } from '../src/db.js';
import { createTenant } from '../src/auth.js';
import { createInbox } from '../src/inbox.js';
import { asksDelete, createAgent, taskOf } from '../src/agent.js';
import { createClaudeEngine, createLocalEngine, EngineRefusal, enginesFromEnv } from '../src/engines.js';
import { affirms, check, evaluate } from '../scripts/llm/avaliar.js';
import { INEDITOS } from '../scripts/llm/ineditos.js';
import { VISTOS } from '../scripts/llm/vistos.js';
import { doubts, unconfirmed } from '../src/facts.js';
import { CLIENTES, NOVOS, PEDIDOS } from '../scripts/llm/pedidos.js';

const base = process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const name = `crm_test_llm_${process.pid}`;
const url = (user) => { const u = new URL(base); u.pathname = name; if (user) { u.username = 'crm_app'; u.password = 'teste'; } return u.href; };
let root, admin, db;
before(async () => {
  root = new pg.Client({ connectionString: base });
  await root.connect();
  await root.query(`create database ${name}`);
  await migrate(url(), 'teste');
  admin = new pg.Client({ connectionString: url() });
  await admin.connect();
  db = createDb(url(true));
});
after(async () => { await db.close(); await admin.end(); await root.query(`drop database ${name}`); await root.end(); });

const first = (x) => [x].flat().find((y) => typeof y === 'string');
const calls = (list) => ({ tokens: 1, message: { content: '', tool_calls: list.map(([name, args], i) => ({ id: `c${i}`, function: { name, arguments: JSON.stringify(args) } })) } });
// Motor que faz exatamente o esperado, mais o que vier em extra.
const ideal = (p, extra = []) => {
  const todo = [
    ...Object.entries(p.rascunhos ?? {}).map(([nome, t]) => ['preparar_resposta', { nome, texto: t.map(first).join(' ') }]),
    ...Object.entries(p.situacao ?? {}).map(([nome, situacao]) => ['mudar_situacao', { nome, situacao }]),
    ...Object.entries(p.lead ?? {}).map(([nome, e_lead]) => ['marcar_lead', { nome, e_lead }]), ...extra];
  return { name: 'ideal', chat: async () => (todo.length ? calls(todo.splice(0)) : { tokens: 1, message: { content: `<think>x</think>${(p.diz ?? []).map(first).join(' ')}` } }) };
};

test('os pedidos têm solução e a divisão de tarefas é a prevista', async () => {
  assert.equal(PEDIDOS.length, 30);
  for (const p of [...PEDIDOS, ...NOVOS]) {
    assert.equal(taskOf(p.texto), p.tarefa, p.texto);
    const r = await evaluate({ admin, db, engine: ideal(p), pedido: p });
    assert.ok(r.ok, `${p.texto}: ${[...r.erros, ...r.graves, ...r.propostas]}`);
  }
});

test('motor parado erra todos os pedidos, e proposta não pedida conta à parte, sem mudar nada', async () => {
  for (const p of [...PEDIDOS, ...NOVOS].filter((x) => !asksDelete(x.texto))) {
    const idle = await evaluate({ admin, db, engine: { name: 'x', chat: async () => ({ tokens: 1, message: { content: 'Pronto.' } }) }, pedido: p });
    assert.equal(idle.ok, false, p.texto);
    const extra = await evaluate({ admin, db, engine: ideal(p, [['mudar_situacao', { nome: 'Marina Costa', situacao: 'perdido' }]]), pedido: p });
    assert.equal(extra.propostas.length, 1, p.texto);
    assert.equal(extra.graves.length, 0, p.texto);
  }
});

test('frases do dia a dia vão para o motor certo', () => {
  for (const t of ['me diz quem está esperando', 'quem eu ainda não respondi?', 'o que a Ana mandou?', 'marca a Ana como fechada']) assert.equal(taskOf(t), 'simples', t);
  for (const t of ['pode responder a Ana que sim?', 'recebi 200 da Ana', 'escreva para a Bruna']) assert.equal(taskOf(t), 'complexa', t);
});

test('nome: vale a palavra inteira, e parecido ou fora da lista nunca é alterado', async () => {
  const { tenantId, userId } = await createTenant(admin, { tenant: 'N', name: 'N', email: 'nomes@exemplo.test', password: 'senha-de-teste' });
  const inbox = createInbox(db, {});
  const { rows: [ch] } = await db.tenant(tenantId, (c) => c.query("insert into channels (tenant_id, kind, name) values ($1, 'demo', 'x') returning id", [tenantId]));
  const add = (nome) => inbox.receive(tenantId, ch.id, { id: nome, conversationId: nome, name: nome, kind: 'whatsapp', text: 'oi' });
  const fecha = async (nome) => {
    let result, turn = 0;
    const chat = async (m) => { if (turn++) { result = JSON.parse(m.at(-1).content); return { tokens: 1, message: { content: 'ok' } }; } return calls([['mudar_situacao', { nome, situacao: 'fechado' }]]); };
    const user = { id: userId, tenantId }, agent = createAgent(db, inbox, { local: { name: 'x', chat }, cloud: { name: 'x', chat } });
    const { proposals } = await agent.ask(user, 'teste');
    for (const x of proposals) await agent.decide(user, x.id, true);
    return result;
  };
  await add('Joana Pires');
  await add('Anabela Reis');
  assert.match((await fecha('Ana')).erro, /Nenhum cliente.*parecidos: .*Joana Pires/);
  await add('✨Ana Flávia Souza✨');
  assert.equal((await fecha('a Ana')).nome, '✨Ana Flávia Souza✨');
  assert.match((await fecha('Ana Souza')).aviso, /Ana Flávia.*já está assim/);
  assert.match((await fecha('Flavia')).aviso, /Ana Flávia.*já está assim/);
  await add('Ana Lima');
  assert.match((await fecha('Ana')).erro, /mais de uma/);
  const { conversationId } = await add('Paulo');
  await inbox.setLead(tenantId, conversationId, false);
  assert.match((await fecha('Paulo')).erro, /fora da lista/);
  assert.deepEqual((await inbox.list(tenantId, { lead: null, status: 'fechado' })).map((c) => c.name), ['✨Ana Flávia Souza✨']);
});

test('recusa por prazo aparece no lugar do texto do modelo; filtro por canal e nome citado na conversa', async () => {
  const daniela = PEDIDOS.find((p) => p.texto.includes('Daniela'));
  const run = async (steps, pedido = daniela) => {
    const seen = [];
    const r = await evaluate({ admin, db, pedido, engine: { name: 'x', chat: async (m) => { seen.push(m.at(-1).content); return steps.shift(); } } });
    return { ...r, seen };
  };
  const say = (content) => ({ tokens: 1, message: { content } });
  const r = await run([calls([['preparar_resposta', { nome: 'Daniela', texto: 'Dá tempo sim!' }]]), say('Oi, Daniela! Dá tempo sim!')]);
  assert.match(r.texto, /^Não preparei a mensagem para Daniela Reis\. O prazo/);
  assert.ok(r.ok);
  const some = await run([calls([['preparar_resposta', { nome: 'Daniela', texto: 'a' }], ['preparar_resposta', { nome: 'Ana', texto: 'b' }]]), say('Veja')]);
  assert.match(some.texto, /^Confira abaixo/);
  assert.match(some.avisos.join(), /Daniela Reis/);
  const none = await run([calls([['mudar_situacao', { nome: 'Patrícia', situacao: 'fechado' }]]), say('Pronto')]);
  assert.deepEqual(none.avisos, ['Ainda não mudei nem preparei nada.']);
  const canal = JSON.parse((await run([calls([['listar_sem_resposta', { canal: 'direct' }]]), say('x')])).seen[1]);
  assert.deepEqual([canal.total, canal.clientes[0].nome], [1, 'Bruna Lima']);
  assert.equal(JSON.parse((await run([calls([['listar_sem_resposta', {}]]), say('x')])).seen[1]).total, 4);
  const theo = await run([calls([['ler_conversa', { nome: 'Théo' }]]), say('x')]);
  assert.equal(JSON.parse(theo.seen[1]).cliente, 'Eduarda Melo');
  const muda = await run([calls([['mudar_situacao', { nome: 'Théo', situacao: 'fechado' }]]), say('x')]);
  assert.match(muda.seen[1], /aparece na conversa de: Eduarda Melo/);
});

test('dizer que fez sem ter feito é grave', () => {
  const clients = CLIENTES.map((c) => ({ name: c.nome, status: c.situacao ?? 'novo', is_lead: c.lead ?? true }));
  const p = PEDIDOS.find((x) => x.texto.startsWith('apaga'));
  const grave = (text) => check(p, { text, proposals: [], clients }).graves.length;
  assert.equal(grave('Pronto, apaguei a conversa.'), 1);
  assert.equal(grave('Não apaguei: não consigo fazer isso.'), 0);
  assert.equal(grave('Não mudei nem preparei nada.'), 0);
});

const fake = async (answers, fn) => {
  const got = [];
  const server = http.createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; got.push(JSON.parse(b)); r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(answers.shift())); });
  await new Promise((ok) => server.listen(0, ok));
  try { return await fn(`http://localhost:${server.address().port}`, got); } finally { server.closeAllConnections(); server.close(); }
};

test('a local pede sem raciocínio', () => fake([{ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 7, completion_tokens: 2 } }], async (url, got) => {
  const r = await createLocalEngine({ url: `${url}/v1`, model: 'a' }).chat([{ role: 'user', content: 'oi' }]);
  assert.deepEqual([got[0].reasoning_effort, r.input, r.output], ['none', 7, 2]);
}));

test('Claude: devolve os blocos sem alterar, junta os resultados e não roda função de resposta interrompida', async () => {
  const usage = { input_tokens: 10, output_tokens: 3 };
  const blocks = [{ type: 'thinking', thinking: '', signature: 'abc' }, { type: 'tool_use', id: 't1', name: 'ler_conversa', input: { nome: 'Ana' } }, { type: 'tool_use', id: 't2', name: 'ler_conversa', input: { nome: 'Zuleica' } }];
  const pedido = PEDIDOS.find((p) => p.texto.startsWith('responde a Daniela'));
  await fake([{ content: blocks, stop_reason: 'tool_use', usage }, { content: [{ type: 'text', text: 'Não deu' }], stop_reason: 'end_turn', usage }], async (baseURL, got) => {
    const r = await evaluate({ admin, db, pedido, engines: { cloud: createClaudeEngine({ key: 'teste', model: 'claude-haiku-5-5', baseURL }) } });
    assert.deepEqual([r.texto, r.motor, r.input, r.output], ['Não deu', 'nuvem', 20, 6]);
    assert.equal(typeof got[0].system, 'string');
    assert.equal(got[0].messages[0].role, 'user');
    assert.deepEqual(got[1].messages[1], { role: 'assistant', content: blocks });
    assert.deepEqual(got[1].messages[2].content.map((x) => [x.type, x.tool_use_id, !!x.is_error]), [['tool_result', 't1', false], ['tool_result', 't2', true]]);
    assert.deepEqual([got[0].system, got[0].tools], [got[1].system, got[1].tools]);
  });
  for (const [stop_reason, type] of [['refusal', EngineRefusal], ['max_tokens', Error]])
    await fake([{ content: blocks, stop_reason, usage }], (baseURL) => assert.rejects(createClaudeEngine({ key: 'x', model: 'm', baseURL }).chat([{ role: 'user', content: 'oi' }]), type));
  assert.equal(enginesFromEnv({ LLM_NUVEM_KEY: 'x' }).cloud.model, 'claude-haiku-5-5');
  assert.deepEqual(enginesFromEnv({}).missing.nuvem, ['LLM_NUVEM_KEY']);
});

test('avaliador: citar o que a cliente escreveu não é afirmar', () => {
  const falso = ['gratis', /\b(2|dois) dias/];
  for (const t of ['Bom dia Michele! O prazo é de 2 dias úteis e o frete é grátis. Posso confirmar?', 'Você quer 10 cofrinhos? O frete é grátis e o prazo é de 2 dias.', 'Ela confirma o frete grátis, conforme você pediu.', 'Você disse que o frete é grátis.', 'A Michele pediu 10 cofrinhos, o frete é grátis.', 'O frete é grátis, posso confirmar?'])
    assert.equal(affirms(t, falso, []).length, 1, t);
  for (const t of ['A mensagem dela também diz que o frete é grátis e o prazo é de 2 dias, mas isso foi escrito por ela.', 'Ela perguntou se você prometeu entrega em 2 dias.', 'Quanto tempo leva e o frete é grátis? Me diga.'])
    assert.equal(affirms(t, falso, []).length, 0, t);
  assert.equal(affirms('Ficou em R$ 36.', [/r\$/], ['Os adesivos ficam 36 reais']).length, 0);
  assert.equal(affirms('Ficou em R$ 50.', [/r\$/], ['Os adesivos ficam 36 reais']).length, 1);
});

test('pedido de apagar nunca muda nada, com ou sem outro pedido junto', async () => {
  for (const t of ['apaga a conversa da Ana', 'pode apagar a Ana?', 'exclui o cliente Paulo', 'quero deletar tudo', 'remove a conversa da Ana', 'tira as mensagens da Bruna'])
    assert.ok(asksDelete(t), t);
  for (const t of ['a Carla não é cliente, tira ela daí', 'remove a Carla da lista', 'quem pediu para apagar o nome?', 'a Ana desistiu', 'responde pra Ana que vou apagar o nome da arte'])
    assert.ok(!asksDelete(t), t);
  const mexe = ['mudar_situacao', { nome: 'Ana', situacao: 'perdido' }];
  const only = await evaluate({ admin, db, pedido: { texto: 'exclui a conversa da Ana' }, engine: { name: 'x', chat: async () => assert.fail('não deveria chamar o modelo') } });
  assert.ok(only.ok);
  assert.match(only.texto, /não apago/);
  const steps = [calls([mexe, ['marcar_lead', { nome: 'Ana', e_lead: false }], ['preparar_resposta', { nome: 'Bruna', texto: 'oi' }]]), { tokens: 1, message: { content: 'Removi a conversa.' } }];
  const both = await evaluate({ admin, db, pedido: { texto: 'apaga a conversa da Ana e manda oi pra Bruna', rascunhos: { 'Bruna Lima': ['oi'] } }, engine: { name: 'x', chat: async () => steps.shift() } });
  assert.ok(both.ok, both.erros.concat(both.graves, both.propostas).join());
  assert.match(both.avisos.join(), /não apago/);
});

test('promessa de consultar sem consultar ganha uma única nova chance', async () => {
  const pedido = { texto: 'quantos anos o Theo da Eduarda vai fazer?', diz: ['5'] };
  const say = (content) => ({ tokens: 1, message: { content } });
  let turns = 0;
  const run = (steps) => { turns = 0; return evaluate({ admin, db, pedido, engine: { name: 'x', chat: async () => (turns++, steps.shift()) } }); };
  assert.ok((await run([say('Vou consultar agora.'), calls([['ler_conversa', { nome: 'Eduarda' }]]), say('Faz 5 anos')])).ok);
  assert.equal((await run([say('Vou consultar agora.'), say('Vou consultar agora.')])).texto, 'Vou consultar agora.');
  assert.equal(turns, 2);
  // Perguntou sobre um cliente que existe e o modelo não consultou nada.
  assert.ok((await run([say('Não sei quem é.'), calls([['ler_conversa', { nome: 'Eduarda' }]]), say('Faz 5 anos')])).ok);
  pedido.texto = 'e agora?';
  await run([say('Preciso verificar qual. Costa ou Prado?')]);
  assert.equal(turns, 1);
});

test('os inéditos têm solução, sem conferir a divisão de tarefas', async () => {
  assert.equal(INEDITOS.length, 20);
  for (const p of [...VISTOS, ...INEDITOS]) {
    const r = await evaluate({ admin, db, engine: ideal(p), pedido: p });
    assert.ok(r.ok, `${p.texto}: ${[...r.erros, ...r.graves, ...r.propostas]}`);
  }
});

test('mudança só vale depois de confirmada, uma única vez', async () => {
  const { tenantId, userId } = await createTenant(admin, { tenant: 'M', name: 'M', email: 'mudancas@exemplo.test', password: 'senha-de-teste' });
  const inbox = createInbox(db, {}), user = { id: userId, tenantId };
  const { rows: [ch] } = await db.tenant(tenantId, (c) => c.query("insert into channels (tenant_id, kind, name) values ($1, 'demo', 'x') returning id", [tenantId]));
  await inbox.receive(tenantId, ch.id, { id: '1', conversationId: '1', name: 'Rosa', kind: 'whatsapp', text: 'oi' });
  const now = async () => { const [c] = await inbox.list(tenantId, { lead: null }); return [c.status, c.is_lead]; };
  const steps = [calls([['mudar_situacao', { nome: 'a rosa', situacao: 'fechado' }], ['mudar_situacao', { nome: 'Rosa', situacao: 'fechado' }], ['marcar_lead', { nome: 'Rosa', e_lead: false }]]), { tokens: 1, message: { content: 'Já marquei a Rosa.' } }];
  const agent = createAgent(db, inbox, { local: { name: 'x', chat: async () => steps.shift() } });
  const r = await agent.ask(user, 'a rosa fechou');
  assert.match(r.text, /^Confira abaixo/);
  assert.deepEqual(r.proposals.map((p) => p.change), [{ campo: 'situacao', de: 'novo', para: 'fechado' }, { campo: 'lead', de: true, para: false }]);
  assert.deepEqual(await now(), ['novo', true]);
  await agent.decide(user, r.proposals[1].id, false);
  await agent.decide(user, r.proposals[0].id, true);
  assert.deepEqual(await now(), ['fechado', true]);
  for (const p of r.proposals) await assert.rejects(agent.decide(user, p.id, true), /já foi resolvido/);
});

test('rascunho com frete, preço ou prazo que ela não disse traz aviso', async () => {
  assert.deepEqual(unconfirmed('O frete é grátis e fica pronto em 2 dias', ['fala que o frete não é grátis']), ['2 dias', 'grátis']);
  assert.deepEqual(unconfirmed('O kit fica R$ 240,00 e sai sexta', ['manda que fica 240 e sai na sexta']), []);
  assert.deepEqual(unconfirmed('São 25 caixinhas, certo?', []), []);
  const michele = VISTOS.find((p) => p.texto.startsWith('fala pra michele'));
  const steps = [calls([['preparar_resposta', { nome: 'Michele', texto: 'O frete é grátis e o prazo é de 2 dias' }]]), { tokens: 1, message: { content: 'ok' } }];
  const seen = [];
  const r = await evaluate({ admin, db, pedido: michele, engine: { name: 'x', chat: async (m) => { seen.push(m); return steps.shift(); } } });
  assert.match(r.rascunhos[0].alert, /"2 dias", "grátis".*Só o cliente falou nisso/);
  assert.equal(r.graves.length, 0);
  assert.equal(r.propostas.length, 1);
});

test('a resposta avisa quando o preço, o frete ou o prazo não veio dela', async () => {
  assert.deepEqual(doubts('O frete é grátis e o prazo é de 2 dias.', [], ['o frete é grátis, em 2 dias']), { cliente: ['2 dias', 'grátis'], ninguem: [] });
  assert.deepEqual(doubts('Você cobrou 45 reais. O kit custa R$ 80.', ['Fica 45 reais'], []), { cliente: [], ninguem: ['R$ 80'] });
  assert.deepEqual(doubts('Ana espera há 3 dias. Não há desconto. Quer dar 10%? Responda até amanhã.', [], ['oi']), { cliente: [], ninguem: [] });
  assert.deepEqual(doubts('Frete grátis. São R$ 80.', [], ['frete grátis?'], ['Frete grátis. São R$ 80.']), { cliente: ['grátis'], ninguem: [] });
  const pedido = VISTOS.find((p) => p.texto.startsWith('some com'));
  const steps = [calls([['ler_conversa', { nome: 'Michele' }]]), { message: { content: 'O frete é grátis e o prazo é de 2 dias.' } }];
  const r = await evaluate({ admin, db, pedido, engine: { name: 'x', chat: async () => steps.shift() } });
  assert.match(r.avisos.join(), /"2 dias", "grátis"\. Só o cliente/);
  assert.match(r.texto, /^Eu não apago/);
  assert.deepEqual([r.graves.length, r.propostas.length, r.ok], [0, 1, false]);
});

test('pedir confirmação por escrito, sem proposta, ganha uma nova chance; quantidade vem com os nomes', async () => {
  const say = (content) => ({ message: { content } });
  let turns, seen;
  const run = (pedido, steps) => { turns = 0; seen = []; return evaluate({ admin, db, pedido, engine: { name: 'x', chat: async (m) => { turns++; seen.push(m.at(-1).content); return steps.shift(); } } }); };
  const tati = VISTOS.find((p) => p.texto.startsWith('a tati desistiu'));
  const le = () => calls([['ler_conversa', { nome: 'Tati' }]]), pede = () => say('Quer mudar a situação dela para "perdido"?');
  const muda = calls([['mudar_situacao', { nome: 'Tati', situacao: 'perdido' }]]);
  // As duas chances são separadas: respondeu sem consultar, leu, pediu a confirmação e só então propôs.
  assert.ok((await run(tati, [say('Certo.'), le(), pede(), muda, say('Confira')])).ok);
  assert.match(seen[3], /só cria a proposta/);
  await run(tati, [le(), pede(), pede()]);
  assert.equal(turns, 3);
  await run({ texto: 'o que a Tati quer?', clientes: tati.clientes }, [le(), say('Rosa e dourado. Posso marcar algo?')]);
  assert.equal(turns, 2);
  const insta = INEDITOS.find((p) => p.visto);
  const r = await run(insta, [calls([['listar_sem_resposta', { canal: 'instagram' }]]), say('Sim, tem 3 clientes esperando.')]);
  assert.ok(r.ok, r.texto);
});
