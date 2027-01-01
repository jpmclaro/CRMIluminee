import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createDb } from '../src/db.js';
import { createTenant } from '../src/auth.js';
import { createInbox } from '../src/inbox.js';
import { createAgent } from '../src/agent.js';
import { createServer } from '../src/server.js';

const base = process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const name = `crm_equipe_${process.pid}`;
const url = (app) => { const u = new URL(base); u.pathname = name; if (app) { u.username = 'crm_app'; u.password = 'teste'; } return u.href; };
let root, db, app, inbox, a, b, conv;
const cookie = {};

const call = (who, method, path, payload) => app.inject({ method, url: `/api${path}`, payload, cookies: cookie[who] && { sessao: cookie[who] } });
const enter = async (who, password) => {
  const r = await app.inject({ method: 'POST', url: '/api/entrar', payload: { email: `${who}@exemplo.test`, password } });
  if (r.statusCode === 200) cookie[who] = r.cookies[0].value;
  return r.statusCode;
};
const idOf = async (who) => (await call('dona', 'GET', '/equipe')).json().people.find((p) => p.email === `${who}@exemplo.test`).id;
const add = async (who, role = 'atendimento') => {
  const r = await call('dona', 'POST', '/equipe', { name: who, email: `${who}@exemplo.test`, role });
  assert.equal(r.statusCode, 200);
  assert.equal(await enter(who, r.json().password), 200);
  return idOf(who);
};

before(async () => {
  root = new pg.Client({ connectionString: base });
  await root.connect();
  await root.query(`create database ${name}`);
  await migrate(url(), 'teste');
  db = createDb(url(true));
  const c = new pg.Client({ connectionString: url() });
  await c.connect();
  a = await createTenant(c, { tenant: 'A', name: 'Dona', email: 'dona@exemplo.test', password: 'senha-de-teste' });
  b = await createTenant(c, { tenant: 'B', name: 'Outra', email: 'outra@exemplo.test', password: 'senha-de-teste' });
  await c.end();
  const { rows: [ch] } = await db.tenant(a.tenantId, (q) => q.query("insert into channels (tenant_id, kind, name) values ($1, 'demo', 'x') returning id", [a.tenantId]));
  inbox = createInbox(db, { demo: { send: async () => ({ externalId: `s${Math.random()}` }) } });
  conv = (await inbox.receive(a.tenantId, ch.id, { id: 'm1', conversationId: 'Ana', name: 'Ana', kind: 'whatsapp', text: 'oi' })).conversationId;
  app = await createServer({ db, inbox, agent: createAgent(db, inbox), whatsapp: { status: () => ({}), disconnect: async () => {}, start: async () => {} } });
  await enter('dona', 'senha-de-teste');
  await enter('outra', 'senha-de-teste');
});
after(async () => { await app?.close(); await db?.close(); await root.query(`drop database ${name}`); await root.end(); });

test('atendimento atende, mas não abre canais nem equipe', async () => {
  await add('julia');
  assert.equal((await call('julia', 'GET', '/conversas')).statusCode, 200);
  assert.deepEqual((await call('julia', 'GET', '/eu')).json().permissions, ['conversas', 'assistente', 'pedidos', 'pedidos-editar', 'valores']);
  const id = a.userId;
  for (const [m, p, d] of [['GET', '/canais'], ['POST', '/canais/whatsapp', {}], ['POST', `/canais/${id}/desconectar`, {}], ['GET', '/equipe'],
    ['GET', '/compras'], ['POST', '/itens', { name: 'X', unit: 'un', supply: 'compra', sells: true }], ['GET', '/empresa'], ['GET', '/financeiro'],
    ['POST', '/equipe', { name: 'X', email: 'x@exemplo.test', role: 'dona' }], ['POST', `/equipe/${id}`, { role: 'atendimento' }], ['POST', `/equipe/${id}/senha`, {}]])
    assert.equal((await call('julia', m, p, d)).statusCode, 403, p);
});

test('perfil inventado é recusado, e o Financeiro não abre conversas, estoque nem equipe', async () => {
  assert.equal((await call('dona', 'POST', '/equipe', { name: 'X', email: 'x@exemplo.test', role: 'chefe' })).statusCode, 400);
  const id = await add('rafael');
  await db.pool.query("update users set role = 'financeiro' where id = $1", [id]);
  for (const p of ['/conversas', `/conversas/${conv}`, '/atendentes', '/canais', '/equipe', `/midias/${conv}`, '/compras', '/empresa']) assert.equal((await call('rafael', 'GET', p)).statusCode, 403, p);
  assert.equal((await call('rafael', 'POST', '/agente', { text: 'quem chegou?' })).statusCode, 403);
  assert.equal((await call('rafael', 'GET', '/eu')).statusCode, 200);
});

test('bloquear encerra a sessão e impede nova entrada; senha nova derruba a antiga', async () => {
  const id = await add('sonia');
  assert.equal((await call('dona', 'POST', `/equipe/${id}`, { active: false })).statusCode, 200);
  assert.equal((await call('sonia', 'GET', '/eu')).statusCode, 401);
  const { password } = (await call('dona', 'POST', `/equipe/${id}/senha`, {})).json();
  assert.equal(await enter('sonia', password), 401);
  await call('dona', 'POST', `/equipe/${id}`, { active: true });
  assert.equal(await enter('sonia', password), 200);
  await call('dona', 'POST', `/equipe/${id}/senha`, {});
  assert.equal((await call('sonia', 'GET', '/eu')).statusCode, 401);
  assert.equal(await enter('sonia', password), 401);
});

test('ninguém muda o próprio acesso, nem duas donas se bloqueiam ao mesmo tempo', async () => {
  assert.equal((await call('dona', 'POST', `/equipe/${a.userId}`, { role: 'atendimento' })).statusCode, 409);
  const id = await add('socia', 'dona');
  const r = await Promise.all([call('dona', 'POST', `/equipe/${id}`, { active: false }), call('socia', 'POST', `/equipe/${a.userId}`, { active: false })]);
  assert.equal(r.filter((x) => x.statusCode === 200).length, 1);
  const { rows } = await db.pool.query("select id from users where tenant_id = $1 and role = 'dona' and active", [a.tenantId]);
  assert.equal(rows.length, 1);
  await db.pool.query('update users set active = true where tenant_id = $1', [a.tenantId]);
  await enter('dona', 'senha-de-teste');
});

test('uma empresa não mexe na equipe da outra', async () => {
  assert.deepEqual((await call('outra', 'GET', '/equipe')).json().people.map((p) => p.name), ['Outra']);
  assert.equal((await call('outra', 'POST', `/equipe/${a.userId}`, { active: false })).statusCode, 409);
  assert.equal((await call('outra', 'POST', `/equipe/${a.userId}/senha`, {})).statusCode, 409);
  assert.equal((await call('dona', 'POST', `/conversas/${conv}/responsavel`, { user: b.userId })).statusCode, 409);
  assert.equal(await enter('dona', 'senha-de-teste'), 200);
  // E-mail é único entre empresas: a recusa não diz de quem é.
  assert.match((await call('outra', 'POST', '/equipe', { name: 'X', email: 'dona@exemplo.test', role: 'dona' })).json().error, /outro/);
});

test('fica registrado quem respondeu, quem mudou e quem atende', async () => {
  await call('julia', 'POST', `/conversas/${conv}/responder`, { text: 'Oi, Ana!' });
  await call('dona', 'POST', `/conversas/${conv}/situacao`, { status: 'orcamento' });
  await call('dona', 'POST', `/conversas/${conv}/situacao`, { status: 'orcamento' });
  let r = (await call('dona', 'GET', `/conversas/${conv}`)).json();
  assert.equal(r.messages.at(-1).user, 'julia');
  assert.equal(r.conversation.owner, 'julia');
  assert.deepEqual(r.events.map((e) => [e.user, e.kind, e.detail]), [['Dona', 'situacao', { de: 'em_conversa', para: 'orcamento' }]]);
  await call('julia', 'POST', `/conversas/${conv}/responsavel`, { user: a.userId });
  r = (await call('dona', 'GET', `/conversas/${conv}`)).json();
  assert.equal(r.conversation.owner, 'Dona');
  assert.equal(r.events[0].user, 'julia');
  await assert.rejects(db.tenant(a.tenantId, (c) => c.query('delete from events')), /permission denied/);
});
