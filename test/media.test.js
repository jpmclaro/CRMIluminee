import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createDb } from '../src/db.js';
import { createTenant } from '../src/auth.js';
import { createInbox } from '../src/inbox.js';
import { createMedia } from '../src/media.js';
import { createWhatsapp } from '../src/channels/whatsapp-qr.js';
import { createServer } from '../src/server.js';

const base = process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const name = `crm_midia_${process.pid}`;
const url = (app) => { const u = new URL(base); u.pathname = name; if (app) { u.username = 'crm_app'; u.password = 'teste'; } return u.href; };
let root, db, app, inbox, t, dir, wa, sock, out = [], cookies = {}, id;
const make = (file, ...args) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', ...args, path.join(dir, file)]);

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'midia-'));
  root = new pg.Client({ connectionString: base });
  await root.connect();
  await root.query(`create database ${name}`);
  await migrate(url(), 'teste');
  db = createDb(url(true));
  const c = new pg.Client({ connectionString: url() });
  await c.connect();
  t = (await createTenant(c, { tenant: 'A', name: 'A', email: 'a@exemplo.test', password: 'senha-de-teste' })).tenantId;
  await createTenant(c, { tenant: 'B', name: 'B', email: 'b@exemplo.test', password: 'senha-de-teste' });
  const { rows: [ch] } = await c.query("insert into channels (tenant_id, kind, name) values ($1, 'whatsapp_qr', 'x') returning id", [t]);
  await c.end();
  const media = createMedia(path.join(dir, 'm'));
  wa = createWhatsapp({
    dir: path.join(dir, 'wa'), media, syncWait: 1,
    receive: (...a) => inbox.receive(...a), remember: async () => {}, setMedia: (...a) => inbox.setMedia(...a),
    download: async () => Readable.from([Buffer.from('foto')]),
    connect: () => (sock = { ev: new EventEmitter(), user: { id: '1@s.whatsapp.net' }, logout: async () => {}, end() {}, sendMessage: async (jid, m) => out.push(m) }),
  });
  inbox = createInbox(db, { whatsapp_qr: wa });
  app = await createServer({ db, inbox, whatsapp: wa, media });
  for (const e of ['a', 'b']) cookies[e] = { sessao: (await app.inject({ method: 'POST', url: '/api/entrar', payload: { email: `${e}@exemplo.test`, password: 'senha-de-teste' } })).cookies[0].value };
  await wa.start(t, ch.id);
  sock.ev.emit('connection.update', { connection: 'open' });
  await new Promise((r) => setTimeout(r, 20));
  sock.ev.emit('messages.upsert', { messages: [{ key: { remoteJid: '55@s.whatsapp.net', id: 'f1' }, pushName: 'Ana', messageTimestamp: Date.now() / 1000, message: { imageMessage: { mimetype: 'image/jpeg', caption: 'assim' } } }] });
  for (let i = 0; i < 50 && !id; i++) { await new Promise((r) => setTimeout(r, 40)); const [c] = await inbox.list(t); if (c && (await inbox.open(t, c.id)).messages[0].media.state === 'pronta') id = c.id; }
});
after(async () => { await app?.close(); wa?.close(); await db?.close(); await root.query(`drop database ${name}`); await root.end(); await fs.rm(dir, { recursive: true, force: true }); });

const get = (mid, who = 'a', headers = {}) => app.inject({ url: `/api/midias/${mid}`, cookies: cookies[who], headers });
const send = async (file, type, extra = {}) => app.inject({ method: 'POST', url: `/api/conversas/${id}/midia`, cookies: cookies.a, payload: Buffer.isBuffer(file) ? file : await fs.readFile(path.join(dir, file)), headers: { 'content-type': type, ...extra } });

test('foto do cliente é guardada e só a empresa dela abre', async () => {
  const [m] = (await inbox.open(t, id)).messages;
  assert.equal(m.body, 'assim');
  assert.equal(m.media.file, undefined);
  const r = await get(m.id);
  assert.equal(r.body, 'foto');
  assert.match(r.headers['content-type'], /image\/jpeg/);
  assert.equal((await get(m.id, 'a', { range: 'bytes=0-1' })).statusCode, 206);
  assert.equal((await get(m.id, 'b')).statusCode, 409);
});

test('envia foto com legenda e áudio como mensagem de voz', async () => {
  make('a.png', '-i', 'color=red:s=16x16', '-frames:v', '1');
  make('a.webm', '-i', 'sine=d=0.3', '-c:a', 'libopus');
  assert.equal((await send('a.png', 'image/png', { 'x-legenda': encodeURIComponent('é assim') })).statusCode, 200);
  assert.equal(out.at(-1).caption, 'é assim');
  assert.ok(await fs.stat(out.at(-1).image.url));
  assert.equal((await send('a.webm', 'audio/webm;codecs=opus')).statusCode, 200);
  assert.equal(out.at(-1).ptt, true);
  assert.match(out.at(-1).audio.url, /\.ogg$/);
});

test('vídeo fora do padrão é convertido para mp4', async () => {
  make('a.mov', '-i', 'testsrc=s=64x64:d=0.3', '-c:v', 'mpeg4');
  assert.equal((await send('a.mov', 'video/quicktime')).statusCode, 200);
  assert.match(out.at(-1).video.url, /\.mp4$/);
});

test('recusa tipo não aceito, arquivo quebrado e vazio, sem enviar', async () => {
  const n = out.length;
  for (const [data, type] of [['<script>', 'text/html'], ['quebrado', 'audio/mpeg'], ['', 'image/png']])
    assert.ok((await send(Buffer.from(data), type)).statusCode >= 400);
  assert.equal(out.length, n);
});

test('orçamento leva o mockup na mesma mensagem, e a imagem fica no pedido', async () => {
  make('mockup.png', '-i', 'color=c=red:s=32x32', '-frames:v', '1');
  const call = (method, url, payload, headers) => app.inject({ method, url: `/api${url}`, cookies: cookies.a, payload, headers });
  const lead = (await inbox.open(t, id)).conversation.lead_id;
  const item = (await call('POST', '/itens', { name: 'Caneca', unit: 'un', supply: 'servico', sells: true, price: 30 })).json().id;
  const o = (await call('POST', '/pedidos', { lead, quote: true, lines: [{ item, qty: 2, price: 30, options: [] }], extras: [] })).json().id;
  const n = out.length;
  const text = encodeURIComponent('Orçamento nº 1\nTotal: R$ 60,00');
  const bad = await call('POST', `/pedidos/${o}/orcamento/imagem`, Buffer.from('%PDF-1.4'), { 'content-type': 'application/pdf', 'x-texto': text });
  assert.equal(bad.statusCode, 409);
  const r = await call('POST', `/pedidos/${o}/orcamento/imagem`, await fs.readFile(path.join(dir, 'mockup.png')), { 'content-type': 'image/png', 'x-texto': text, 'x-validade': '2030-01-10' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(out.length, n + 1);
  assert.ok(out.at(-1).image && out.at(-1).caption === 'Orçamento nº 1\nTotal: R$ 60,00');
  const { order } = (await call('GET', `/pedidos/${o}`)).json();
  assert.ok(order.image_id && order.quote.image === order.image_id && order.quote.until === '2030-01-10');
  assert.equal((await call('GET', `/pedidos/${o}/imagem`)).statusCode, 200);
});
