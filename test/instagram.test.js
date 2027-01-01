import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createDb } from '../src/db.js';
import { createTenant } from '../src/auth.js';
import { createInbox } from '../src/inbox.js';
import { createInstagram } from '../src/channels/instagram.js';
import { createServer } from '../src/server.js';
import { seal } from '../src/secrets.js';

process.env.CHAVE_SEGREDOS = 'chave-de-teste';
const base = process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const name = `crm_ig_${process.pid}`;
const url = (app) => { const u = new URL(base); u.pathname = name; if (app) { u.username = 'crm_app'; u.password = 'teste'; } return u.href; };
let root, db, app, inbox, t, instagram, broken = 0, calls = [];

before(async () => {
  root = new pg.Client({ connectionString: base });
  await root.connect();
  await root.query(`create database ${name}`);
  await migrate(url(), 'teste');
  db = createDb(url(true));
  const c = new pg.Client({ connectionString: url() });
  await c.connect();
  t = (await createTenant(c, { tenant: 'A', name: 'A', email: 'a@exemplo.test', password: 'senha-de-teste' })).tenantId;
  const { rows: [ch] } = await c.query("insert into channels (tenant_id, kind, name, external_id, secret) values ($1, 'instagram', 'loja', '900', $2) returning id", [t, seal('token-x')]);
  await c.query("insert into channel_routes values ('900', $1, $2)", [t, ch.id]);
  await c.end();
  instagram = createInstagram({ db, receive: (...a) => inbox.receive(...a), call: async (u, token, data) => {
    calls.push({ u, token, data });
    if (broken) throw Object.assign(new Error('Instagram: acesso vencido'), { code: broken });
    if (!data) return { name: 'Bruna Lima' };
    // A cópia chega antes da confirmação do envio.
    if (data.recipient.id) await hook({ messaging: [{ sender: { id: '900' }, recipient: { id: '77' }, timestamp: Date.now(), message: { mid: 'out1', text: data.message.text, is_echo: true } }] });
    return { message_id: 'out1' };
  } });
  inbox = createInbox(db, { instagram });
  app = await createServer({ db, inbox, instagram, meta: { appSecret: 's', verifyToken: 'v' } });
});
after(async () => { await app?.close(); await db?.close(); await root.query(`drop database ${name}`); await root.end(); });

const hook = (entry, secret = 's') => {
  const payload = JSON.stringify({ object: 'instagram', entry: [{ id: '900', time: Date.now(), ...entry }] });
  return app.inject({ method: 'POST', url: '/avisos/instagram', payload, headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${crypto.createHmac('sha256', secret).update(payload).digest('hex')}` } });
};
const comment = { changes: [{ field: 'comments', value: { id: 'c1', from: { id: '77', username: 'bruna' }, text: 'Quanto custa?', media: { id: 'm9' } } }] };

test('confere a verificação e a assinatura da Meta', async () => {
  assert.equal((await app.inject('/avisos/instagram?hub.mode=subscribe&hub.verify_token=v&hub.challenge=42')).body, '42');
  assert.equal((await app.inject('/avisos/instagram?hub.mode=subscribe&hub.verify_token=x&hub.challenge=42')).statusCode, 403);
  assert.equal((await hook(comment, 'errado')).statusCode, 403);
  assert.equal((await inbox.list(t)).length, 0);
});

test('comentário e direct da mesma pessoa ficam no mesmo lead, e cada resposta vai pelo caminho certo', async () => {
  assert.equal((await hook(comment)).statusCode, 200);
  await hook(comment);
  const [c] = await inbox.list(t);
  assert.equal(c.origin_ref, 'Post m9');
  await inbox.reply(t, c.id, 'Te chamo no direct');
  assert.deepEqual(calls.at(-1).data.recipient, { comment_id: 'c1' });
  assert.equal(calls.at(-1).token, 'token-x');
  assert.equal(calls.at(-1).u, 'https://graph.facebook.com/v27.0/900/messages');

  await hook({ messaging: [{ sender: { id: '77' }, recipient: { id: '900' }, timestamp: Date.now(), message: { mid: 'in1', text: 'oi' } }] });
  const list = await inbox.list(t);
  assert.equal(list.length, 2);
  assert.equal(new Set(list.map((x) => x.lead_id)).size, 1);
  const d = list.find((x) => x.kind === 'direct');
  const r = await inbox.reply(t, d.id, 'São 90 reais');
  assert.equal(r.messages.filter((m) => m.direction === 'saida').length, 1);
  await assert.rejects(inbox.reply(t, d.id, 'á'.repeat(501)), /Encurte/);
});

test('acesso vencido aparece em Canais e some quando volta a funcionar', async () => {
  const sessao = (await app.inject({ method: 'POST', url: '/api/entrar', payload: { email: 'a@exemplo.test', password: 'senha-de-teste' } })).cookies[0].value;
  const state = async () => (await app.inject({ url: '/api/canais', cookies: { sessao } })).json()[0];
  assert.equal((await state()).state, 'conectado');
  broken = 2; await instagram.verify(); // falha passageira da Meta
  assert.equal((await state()).state, 'conectado');
  broken = 190; await instagram.verify();
  assert.match((await state()).error, /venceu/);
  broken = 0; await instagram.verify();
  assert.equal((await state()).state, 'conectado');
});
