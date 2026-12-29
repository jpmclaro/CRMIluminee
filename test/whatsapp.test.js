import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWhatsapp, knownFrom, parseMessage } from '../src/channels/whatsapp-qr.js';

const msg = (remoteJid, message, key = {}) => ({ key: { remoteJid, id: 'x1', ...key }, message, pushName: 'Ana', messageTimestamp: 1767000000 });

test('lê mensagens individuais e ignora grupos, status e reações', () => {
  const p = parseMessage(msg('5511@s.whatsapp.net', { conversation: 'oi' }));
  assert.equal(p.text, 'oi');
  assert.equal(p.name, 'Ana');
  assert.equal(parseMessage(msg('1@g.us', { conversation: 'oi' })), null);
  assert.equal(parseMessage(msg('status@broadcast', { conversation: 'oi' })), null);
  assert.equal(parseMessage(msg('5511@s.whatsapp.net', { reactionMessage: { text: '❤' } }))?.name, undefined);
  assert.equal(parseMessage(msg('9@lid', { conversation: 'oi' }, { remoteJidAlt: '5511@s.whatsapp.net' })).conversationId, '5511@s.whatsapp.net');
  const photo = parseMessage(msg('5511@s.whatsapp.net', { imageMessage: { caption: 'assim', mimetype: 'image/jpeg' } }));
  assert.deepEqual([photo.text, photo.media.kind], ['assim', 'imagem']);
});

test('mostra o QR, conecta, envia sem duplicar a cópia e desconecta', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-'));
  const got = [], known = [], out = [];
  let sock;
  const wa = createWhatsapp({ dir, receive: async (...a) => got.push(a), remember: async (...a) => known.push(a), connect: () => (sock = {
    ev: new EventEmitter(), user: { id: '1@s.whatsapp.net' }, logout: async () => {}, end() {},
    sendMessage: async (jid, c, o) => out.push([jid, c.text, o.messageId]),
  }) });
  const conversation = { external_id: '5511@s.whatsapp.net' };
  await wa.start('t', 'c');
  await assert.rejects(wa.send({ channel: { id: 'c' }, conversation, text: 'a' }), /desconectado/);
  sock.ev.emit('connection.update', { qr: 'abc' });
  await new Promise((r) => setTimeout(r, 100));
  assert.match(wa.status('c').qr, /^data:image\/png/);
  sock.ev.emit('connection.update', { connection: 'open' });
  assert.deepEqual(wa.status('c'), { state: 'conectado', qr: null });
  const { externalId } = await wa.send({ channel: { id: 'c' }, conversation, text: 'olá' });
  assert.equal(out[0][2], externalId);
  sock.ev.emit('messages.upsert', { messages: [msg('5511@s.whatsapp.net', { conversation: 'olá' }, { id: externalId, fromMe: true }), msg('5511@s.whatsapp.net', { conversation: 'oi' })] });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(got.length, 0, 'espera a lista de contatos antigos');
  sock.ev.emit('messaging-history.set', { chats: [{ id: '55@s.whatsapp.net' }] });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(known, [['t', 'c', ['55@s.whatsapp.net'], true]]);
  assert.equal(got.length, 1);
  await wa.disconnect('c');
  assert.equal(wa.status('c').state, 'desconectado');
  await fs.rm(dir, { recursive: true, force: true });
});

test('reconhece contatos antigos pelo telefone e pelo código interno, sem grupos', () => {
  assert.deepEqual(knownFrom({ chats: [{ id: '9@lid' }, { id: '1@g.us' }], lidPnMappings: [{ lid: '9@lid', pn: '55@s.whatsapp.net' }, { lid: '8@lid', pn: '66@s.whatsapp.net' }] }).sort(), ['55@s.whatsapp.net', '9@lid']);
});
