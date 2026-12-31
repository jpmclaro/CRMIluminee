import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createDb } from '../src/db.js';
import { createTenant } from '../src/auth.js';
import { createInbox, replyWindow } from '../src/inbox.js';
import { createAgent, taskOf } from '../src/agent.js';
import { EngineRefusal } from '../src/engines.js';
import { createServer } from '../src/server.js';

const base = process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const name = `crm_test_${process.pid}`;
const url = (user) => { const u = new URL(base); u.pathname = name; if (user) { u.username = 'crm_app'; u.password = 'teste'; } return u.href; };
let root, db, inbox, a, b, chA, sent, fail;

before(async () => {
  root = new pg.Client({ connectionString: base });
  await root.connect();
  await root.query(`create database ${name}`);
  await migrate(url(), 'teste');
  await migrate(url(), 'teste');
  db = createDb(url(true));
  const c = new pg.Client({ connectionString: url() });
  await c.connect();
  a = await createTenant(c, { tenant: 'A', name: 'A', email: 'a@exemplo.test', password: 'senha-de-teste' });
  b = await createTenant(c, { tenant: 'B', name: 'B', email: 'b@exemplo.test', password: 'senha-de-teste' });
  await c.end();
  const { rows } = await db.tenant(a.tenantId, (q) => q.query("insert into channels (tenant_id, kind, name) values ($1, 'demo', 'x') returning id", [a.tenantId]));
  chA = rows[0].id;
  sent = [];
  inbox = createInbox(db, { demo: { send: async (m) => { if (fail) throw new Error('fora do ar'); sent.push(m.text); return { externalId: `s${sent.length}` }; } } });
});
after(async () => { await db?.close(); await root.query(`drop database ${name}`); await root.end(); });

const receive = (who, kind = 'whatsapp', extra = {}) =>
  inbox.receive(a.tenantId, chA, { id: `m-${who}`, conversationId: who, name: who, kind, text: 'oi', ...extra });

test('uma empresa não vê nem altera dados da outra', async () => {
  const { conversationId } = await receive('Isolada');
  assert.equal((await inbox.list(b.tenantId)).length, 0);
  await assert.rejects(inbox.open(b.tenantId, conversationId), /não encontrada/);
  await assert.rejects(inbox.setStatus(b.tenantId, conversationId, 'perdido'), /não encontrada/);
  assert.equal((await db.pool.query('select * from leads')).rowCount, 0);
  await assert.rejects(db.tenant(b.tenantId, (c) => c.query("insert into leads (tenant_id, name, origin) values ($1, 'x', 'x')", [a.tenantId])), /row-level security/);
});

test('aviso repetido, até simultâneo, não duplica', async () => {
  const r = await Promise.all([receive('Repetida'), receive('Repetida')]);
  assert.deepEqual(r.map((x) => x.duplicate).sort(), [false, true]);
  assert.equal((await inbox.list(a.tenantId, { search: 'Repetida' })).length, 1);
});

test('responder envia, muda a situação e tira da fila', async () => {
  const { conversationId } = await receive('Resposta');
  const r = await inbox.reply(a.tenantId, conversationId, ' olá ');
  assert.equal(sent.at(-1), 'olá');
  assert.equal(r.conversation.status, 'em_conversa');
  assert.equal(r.conversation.waiting, false);
});

test('falha no envio fica registrada e a conversa segue esperando', async () => {
  const { conversationId } = await receive('Falha', 'comentario');
  fail = true;
  await assert.rejects(inbox.reply(a.tenantId, conversationId, 'olá'), /não foi enviada/);
  fail = false;
  const r = await inbox.open(a.tenantId, conversationId);
  assert.equal(r.messages.at(-1).status, 'falhou');
  assert.equal(r.conversation.waiting, true);
  assert.equal(r.conversation.window.open, true);
});

test('comentário aceita uma única resposta, mesmo com dois cliques', async () => {
  const { conversationId } = await receive('Comentou', 'comentario');
  const n = sent.length;
  const r = await Promise.allSettled([1, 2].map(() => inbox.reply(a.tenantId, conversationId, 'olá')));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(sent.length, n + 1);
});

test('prazos do Instagram', () => {
  const now = new Date('2026-12-30T12:00:00Z');
  const at = (h) => new Date(now - h * 3600e3);
  assert.equal(replyWindow({ kind: 'direct', last_inbound_at: at(23) }, now).open, true);
  assert.equal(replyWindow({ kind: 'direct', last_inbound_at: at(25) }, now).open, false);
  assert.equal(replyWindow({ kind: 'comentario', last_inbound_at: at(167) }, now).open, true);
  assert.equal(replyWindow({ kind: 'comentario', last_inbound_at: at(169) }, now).open, false);
  assert.equal(replyWindow({ kind: 'whatsapp', last_inbound_at: at(999) }, now).open, true);
});

const call = (name, args) => ({ message: { tool_calls: [{ id: '1', function: { name, arguments: JSON.stringify(args) } }] }, tokens: 5 });
const script = (name, ...steps) => ({ name, chat: async () => { const s = steps.shift(); if (s instanceof Error) throw s; return s; } });
const say = (content) => ({ message: { content }, tokens: 5 });

test('o agente só prepara; o envio depende da aprovação e acontece uma vez', async () => {
  await receive('Agenda');
  const user = { id: a.userId, tenantId: a.tenantId };
  const agent = createAgent(db, inbox, { cloud: script('nuvem', call('preparar_resposta', { nome: 'Agenda', texto: 'O prazo é 10 dias' }), say('Veja o rascunho')) });
  const n = sent.length;
  const r = await agent.ask(user, 'responde para a Agenda que o prazo é 10 dias');
  assert.equal(sent.length, n);
  assert.equal(r.proposals.length, 1);
  await assert.rejects(agent.decide({ id: b.userId, tenantId: b.tenantId }, r.proposals[0].id, true), /já foi resolvido/);
  await Promise.allSettled([agent.decide(user, r.proposals[0].id, true), agent.decide(user, r.proposals[0].id, true)]);
  assert.equal(sent.length, n + 1);
});

test('motor: a local consulta, a nuvem escreve, e um não cobre o outro', async () => {
  assert.equal(taskOf('quem está sem resposta?'), 'simples');
  assert.equal(taskOf('responde para a Ana que sim'), 'complexa');
  const user = { id: a.userId, tenantId: a.tenantId };
  const seen = [];
  const spy = (name, ...steps) => ({ name, chat: async (m, tools) => { seen.push({ name, m, tools: tools.map((t) => t.function.name) }); const s = steps.shift(); if (s instanceof Error) throw s; return s; } });
  const ask = (local, cloud, t, h) => createAgent(db, inbox, { local, cloud }).ask(user, t, h);
  assert.equal((await ask(spy('local', say('a')), spy('nuvem', say('b')), 'quem chegou hoje?')).engine, 'local');
  // A local não escreve para clientes, mesmo que tente.
  const barred = await ask(spy('local', call('preparar_resposta', { nome: 'Agenda', texto: 'oi' }), say('Enviei')), undefined, 'quem chegou hoje?');
  assert.deepEqual([barred.proposals, barred.text], [[], 'Não preparei nenhuma mensagem. Para escrever a um cliente, comece com "responde para" e o nome dele.']);
  seen.length = 1;
  assert.equal((await ask(spy('local', say('a')), spy('nuvem', say('b')), 'responde que sim')).engine, 'nuvem');
  assert.ok(seen[1].tools.includes('preparar_resposta'));
  seen.length = 0;
  await assert.rejects(ask(spy('local', new Error('x')), spy('nuvem', say('b')), 'quem chegou hoje?'), /consultar.*fora do ar/);
  await assert.rejects(ask(spy('local', say('a')), spy('nuvem', new Error('x')), 'responde que sim'), /escreve mensagens.*fora do ar/);
  await assert.rejects(ask(spy('local', say('a')), undefined, 'responde que sim'), /escreve mensagens.*fora do ar/);
  await assert.rejects(ask(spy('local', say('a')), spy('nuvem', new EngineRefusal('x')), 'responde que sim'), /de outro jeito/);
  assert.deepEqual(seen.map((x) => x.name), ['local', 'nuvem', 'nuvem']);
  await assert.rejects(ask(undefined, undefined, 'oi'), /ainda não foi ligado/);
  // O que a local respondeu não vai para a nuvem; a resposta a uma pergunta da nuvem continua com ela.
  seen.length = 0;
  const h = [{ role: 'user', content: 'o que ela quer?' }, { role: 'assistant', content: 'SEGREDO da conversa', engine: 'local' }, { role: 'user', content: 'responde o prazo' }, { role: 'assistant', content: 'Qual é o prazo?', engine: 'nuvem' }];
  assert.equal((await ask(spy('local', say('a')), spy('nuvem', say('b')), '5 dias', h)).engine, 'nuvem');
  assert.doesNotMatch(JSON.stringify(seen[0].m), /SEGREDO/);
  assert.match(JSON.stringify(seen[0].m), /Qual é o prazo/);
  assert.equal((await ask(spy('local', say('a')), spy('nuvem', say('b')), 'quem chegou hoje?', h)).engine, 'local');
});

test('a API exige login e valida os dados', async () => {
  const app = await createServer({ db, inbox, agent: createAgent(db, inbox, { local: script('local', say('Duas')) }) });
  const post = (url, payload, cookies) => app.inject({ method: 'POST', url, payload, cookies });
  assert.equal((await app.inject('/api/conversas')).statusCode, 401);
  assert.equal((await post('/api/entrar', { email: 'a@exemplo.test', password: 'errada' })).statusCode, 401);
  const ok = await post('/api/entrar', { email: 'A@exemplo.test', password: 'senha-de-teste' });
  const cookies = { sessao: ok.cookies[0].value };
  const list = await app.inject({ url: '/api/conversas?waiting=true', cookies });
  assert.equal(list.statusCode, 200);
  assert.ok(list.json().every((c) => c.waiting));
  assert.equal((await post(`/api/conversas/${list.json()[0].id}/situacao`, { status: 'x' }, cookies)).statusCode, 400);
  const r = await post('/api/agente', { text: 'quem chegou hoje?', history: [{ role: 'user', content: 'oi' }, { role: 'assistant', content: 'Olá', engine: 'local' }] }, cookies);
  assert.deepEqual([r.statusCode, r.json().engine], [200, 'local']);
  await post('/api/sair', {}, cookies);
  assert.equal((await app.inject({ url: '/api/conversas', cookies })).statusCode, 401);
  await app.close();
});

test('resposta dada pelo celular tira da fila, mas não cria lead', async () => {
  assert.deepEqual(await receive('Amiga', 'whatsapp', { fromMe: true }), { ignored: true });
  const { conversationId } = await receive('Celular');
  await receive('Celular', 'whatsapp', { id: 'm2', fromMe: true, text: 'respondi' });
  const { conversation, messages } = await inbox.open(a.tenantId, conversationId);
  assert.equal(conversation.waiting, false);
  assert.equal(conversation.status, 'em_conversa');
  assert.equal(messages.at(-1).author, 'usuaria');
});

test('trocar a senha exige a atual e encerra os outros aparelhos', async () => {
  const app = await createServer({ db, inbox, agent: createAgent(db, inbox) });
  const post = (url, payload, sessao) => app.inject({ method: 'POST', url, payload, cookies: sessao ? { sessao } : {} });
  const enter = (password) => post('/api/entrar', { email: 'b@exemplo.test', password });
  const [one, two] = [(await enter('senha-de-teste')).cookies[0].value, (await enter('senha-de-teste')).cookies[0].value];
  const eu = async (sessao) => (await app.inject({ url: '/api/eu', cookies: { sessao } })).statusCode;
  assert.equal((await post('/api/senha', { current: 'errada', next: 'outra-senha-boa' }, one)).statusCode, 409);
  assert.equal((await post('/api/senha', { current: 'senha-de-teste', next: 'curta' }, one)).statusCode, 409);
  assert.equal(await eu(two), 200);
  assert.equal((await post('/api/senha', { current: 'senha-de-teste', next: 'outra-senha-boa' }, one)).statusCode, 200);
  assert.equal(await eu(one), 200);
  assert.equal(await eu(two), 401);
  assert.equal((await enter('senha-de-teste')).statusCode, 401);
  assert.equal((await enter('outra-senha-boa')).statusCode, 200);
  await app.close();
});

test('contato antigo fica fora dos leads, sem texto guardado, até ela marcar', async () => {
  await inbox.remember(a.tenantId, chA, ['9@lid']);
  const { conversationId: id } = await receive('Tia', 'whatsapp', { aliases: ['Tia', '9@lid'], text: 'segredo' });
  const has = async (o) => (await inbox.list(a.tenantId, { search: 'Tia', ...o })).length;
  assert.equal(await has({}), 0);
  assert.equal(await has({ lead: false }), 1);
  assert.equal((await inbox.open(a.tenantId, id)).messages.length, 0);
  await assert.rejects(inbox.reply(a.tenantId, id, 'oi'), /Marque o contato/);
  await inbox.setLead(a.tenantId, id, true);
  await receive('Tia', 'whatsapp', { id: 'm2', text: 'quero um kit' });
  assert.deepEqual((await inbox.open(a.tenantId, id)).messages.map((m) => m.body), ['quero um kit']);
  assert.equal(await has({ waiting: true }), 1);
  await inbox.setLead(a.tenantId, id, false);
  await receive('Tia', 'whatsapp', { id: 'm3', text: 'segredo' });
  assert.equal((await inbox.open(a.tenantId, id)).messages.length, 1);
  await assert.rejects(inbox.setLead(b.tenantId, id, true), /não encontrada/);
});

test('quem está com o prazo vencido sai de sem resposta, mas continua nos leads', async () => {
  await receive('Vencida', 'direct', { at: new Date(Date.now() - 30 * 3600e3) });
  assert.equal((await inbox.list(a.tenantId, { search: 'Vencida', waiting: true })).length, 0);
  assert.equal((await inbox.list(a.tenantId, { search: 'Vencida' })).length, 1);
});
