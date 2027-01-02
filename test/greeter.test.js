import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createDb } from '../src/db.js';
import { createTenant } from '../src/auth.js';
import { createInbox } from '../src/inbox.js';
import { createGreeter, working } from '../src/greeter.js';
import { createServer } from '../src/server.js';

const base = process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const name = `crm_saudacao_${process.pid}`;
const url = (app) => { const u = new URL(base); u.pathname = name; if (app) { u.username = 'crm_app'; u.password = 'teste'; } return u.href; };
let root, db, app, t, inbox, greeter, channel, echo, broken, n = 0;
const sent = [], cookies = {};
const rule = { on: true, text: 'Já te respondo!', delay: 2, kinds: ['whatsapp', 'direct'], when: 'sempre', from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5] };
const call = (who, method, payload) => app.inject({ method, url: '/api/canais/primeira-resposta', payload, cookies: { sessao: cookies[who] } });
const save = async (d) => { const r = await call('dona', 'POST', { ...rule, ...d }); assert.equal(r.statusCode, 200, r.body); };
const write = async (who, minutesAgo = 3, d = {}) => (await inbox.receive(t, channel, { id: `m${++n}`, conversationId: who, contact: who, name: who, kind: 'whatsapp', text: 'quanto custa?', at: new Date(Date.now() - minutesAgo * 60e3), ...d })).conversationId;
// Quem ligou há uma hora: as mensagens de teste chegaram depois.
const backdate = () => db.tenant(t, (c) => c.query(`update tenants set settings = jsonb_set(settings, '{greeting,since}', to_jsonb((now() - interval '1 hour')::text)) where id = $1`, [t]));

before(async () => {
  root = new pg.Client({ connectionString: base });
  await root.connect();
  await root.query(`create database ${name}`);
  await migrate(url(), 'teste');
  db = createDb(url(true));
  const c = new pg.Client({ connectionString: url() });
  await c.connect();
  t = (await createTenant(c, { tenant: 'A', name: 'Dona', email: 'dona@exemplo.test', password: 'senha-de-teste' })).tenantId;
  await c.end();
  inbox = createInbox(db, { demo: { send: async (m) => { if (broken) throw new Error('fora do ar'); sent.push(m.conversation.name); const externalId = `s${sent.length}`; await echo?.(m, externalId); return { externalId }; } } });
  channel = (await db.tenant(t, (q) => q.query("insert into channels (tenant_id, kind, name) values ($1, 'demo', 'x') returning id", [t]))).rows[0].id;
  greeter = createGreeter(db, inbox);
  app = await createServer({ db, inbox, greeter, whatsapp: { status: () => ({}) } });
  const enter = async (who, password) => { cookies[who] = (await app.inject({ method: 'POST', url: '/api/entrar', payload: { email: `${who}@exemplo.test`, password } })).cookies[0].value; };
  await enter('dona', 'senha-de-teste');
  const r = await app.inject({ method: 'POST', url: '/api/equipe', cookies: { sessao: cookies.dona }, payload: { name: 'Julia', email: 'julia@exemplo.test', role: 'atendimento' } });
  await enter('julia', r.json().password);
});
after(async () => { await app?.close(); await db?.close(); await root.query(`drop database ${name}`); await root.end(); });

test('começa desligada, só a dona liga, e ligar não responde a quem já escreveu', async () => {
  await write('Antes');
  assert.equal(await greeter.run(), 0);
  assert.equal((await call('dona', 'GET')).json().on, false);
  assert.equal((await call('julia', 'GET')).statusCode, 403);
  assert.equal((await call('julia', 'POST', rule)).statusCode, 403);
  assert.equal((await call('dona', 'POST', { ...rule, text: ' ' })).statusCode, 409);
  await save();
  assert.equal(await greeter.run(), 0);
  await db.tenant(t, (c) => c.query("update leads set status = 'perdido'"));
  await backdate();
});

test('responde uma vez e a conversa continua esperando por ela', async () => {
  const id = await write('Ana');
  await write('Cedo', 1);
  await write('Tarde', 40);
  assert.equal(await greeter.run(), 1);
  assert.equal(await greeter.run(), 0);
  assert.deepEqual(sent.splice(0), ['Ana']);
  const { conversation: c, messages } = await inbox.open(t, id);
  assert.deepEqual([c.waiting, c.status, c.owner, c.preview], [true, 'novo', null, 'quanto custa?']);
  assert.equal(messages.at(-1).author, 'automatica');
  await write('Ana', 0);
  assert.equal(await greeter.run(new Date(Date.now() + 5 * 60e3)), 1, 'só Cedo, que já esperou');
  assert.deepEqual(sent.splice(0), ['Cedo']);
});

test('fica quieta com quem já é atendido, não é lead ou já falou por outro canal', async () => {
  await inbox.reply(t, await write('Respondida'), 'oi');
  await inbox.setStatus(t, await write('Movida'), 'em_conversa');
  await inbox.setLead(t, await write('Familia'), false);
  await write('Celular'); await write('Celular', 1, { fromMe: true });
  await write('Comentou', 3, { kind: 'comentario' });
  await inbox.reply(t, await write('Dois'), 'oi'); await write('Dois-direct', 3, { contact: 'Dois', kind: 'direct' });
  sent.splice(0);
  assert.equal(await greeter.run(), 0);
});

test('cópia do canal antes da confirmação não tira a conversa de Responder; falha não repete', async () => {
  echo = (m, id) => inbox.receive(t, channel, { id, conversationId: m.conversation.external_id, kind: 'direct', text: m.text, fromMe: true, at: new Date() });
  const id = await write('Eco', 3, { kind: 'direct' });
  assert.equal(await greeter.run(), 1);
  echo = null;
  const { conversation: c, messages } = await inbox.open(t, id);
  assert.deepEqual([c.waiting, c.status, messages.length], [true, 'novo', 2]);
  broken = true;
  const lost = await write('Falhou');
  await greeter.run();
  broken = false;
  assert.equal(await greeter.run(), 0);
  assert.equal((await inbox.open(t, lost)).messages.at(-1).status, 'falhou');
});

test('horário de atendimento no fuso do Brasil', async () => {
  const at = (s) => new Date(`${s}-03:00`);
  assert.equal(working(rule, at('2027-01-04T09:00')), true);
  assert.equal(working(rule, at('2027-01-04T18:00')), false);
  assert.equal(working(rule, at('2027-01-03T10:00')), false);
  const night = { from: '20:00', to: '02:00', days: [5] };
  assert.equal(working(night, at('2027-01-08T23:00')), true);
  assert.equal(working(night, at('2027-01-09T01:00')), true);
  assert.equal(working(night, at('2027-01-08T01:00')), false);
  await save({ when: 'fora', from: '00:00', to: '23:59', days: [0, 1, 2, 3, 4, 5, 6] });
  await write('Expediente');
  assert.equal(await greeter.run(), 0);
  await save({ when: 'fora', days: [] });
  assert.equal(await greeter.run(), 1);
});
