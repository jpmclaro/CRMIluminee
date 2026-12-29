import fs from 'node:fs/promises';
import path from 'node:path';
import * as baileys from 'baileys';
import QRCode from 'qrcode';
import { MAX } from '../media.js';

const { Browsers, DisconnectReason, getContentType, normalizeMessageContent, generateMessageIDV2 } = baileys;
const silent = { level: 'silent', child: () => silent, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };
const LABEL = { locationMessage: 'Localização', contactMessage: 'Contato' };
const MEDIA = { imageMessage: 'imagem', videoMessage: 'video', audioMessage: 'audio', documentMessage: 'documento', stickerMessage: 'figurinha' };

// Só conversas individuais viram lead: grupos, status e canais ficam de fora.
export function parseMessage(m) {
  const { remoteJid, remoteJidAlt, fromMe, id } = m.key;
  if (!id || !/@(s\.whatsapp\.net|lid)$/.test(remoteJid ?? '')) return null;
  const content = normalizeMessageContent(m.message);
  const type = content && getContentType(content);
  if (!type) return null;
  const c = content[type];
  const written = type === 'conversation' ? c : type === 'extendedTextMessage' ? c.text : c?.caption;
  const media = MEDIA[type] && { kind: MEDIA[type], mime: c.mimetype ?? '', name: c.fileName ?? '' };
  const text = LABEL[type] ? `[${LABEL[type]}: veja no celular]${written ? ` ${written}` : ''}` : written ?? '';
  if (!text && !media) return null;
  // A mesma pessoa pode chegar pelo telefone ou por um código interno: o telefone tem preferência.
  const jid = [remoteJid, remoteJidAlt].find((j) => j?.endsWith('@s.whatsapp.net')) ?? remoteJid;
  return {
    id, conversationId: jid, aliases: [remoteJid, remoteJidAlt].filter(Boolean), kind: 'whatsapp', text, media, size: media ? Number(c.fileLength ?? 0) : 0, fromMe: !!fromMe,
    name: (!fromMe && m.pushName) || jid.split('@')[0],
    at: new Date(Number(m.messageTimestamp) * 1000),
  };
}

const content = (m, file, text) => {
  const source = { url: file };
  const extra = { mimetype: m.mime, ...(text && { caption: text }) };
  if (m.kind === 'imagem') return { image: source, ...extra };
  if (m.kind === 'video') return { video: source, ...extra };
  if (m.kind === 'audio') return { audio: source, mimetype: 'audio/ogg; codecs=opus', ptt: true };
  return { document: source, fileName: m.name || 'arquivo.pdf', ...extra };
};

// Das conversas que o celular envia após o QR code, aproveita só quem são as pessoas.
export function knownFrom({ chats = [], lidPnMappings = [] }) {
  const ids = chats.flatMap((c) => [c.id, c.pnJid, c.lidJid]).filter((j) => /@(s\.whatsapp\.net|lid)$/.test(j ?? ''));
  const set = new Set(ids);
  for (const { lid, pn } of lidPnMappings) if (set.has(lid) || set.has(pn)) set.add(lid).add(pn);
  return [...set];
}

export function createWhatsapp({ dir, receive, remember, media, setMedia, download = baileys.downloadMediaMessage, syncWait = 90e3, connect = baileys.makeWASocket }) {
  const live = new Map(); // channelId -> { state, qr, sock, stopped, own }
  const errors = new Map(); // por que a última tentativa parou
  const folder = (id) => path.join(dir, id);

  async function deliver(tenantId, channelId, m) {
    for (let i = 1; ; i++) {
      try { return await receive(tenantId, channelId, m); } catch (e) {
        if (i === 5) return console.error('Mensagem do WhatsApp não gravada:', e.message);
        await new Promise((r) => setTimeout(r, i * 1000));
      }
    }
  }

  // Baixa depois de gravar a mensagem, para um arquivo grande não atrasar as outras.
  async function fetchMedia(tenantId, messageId, raw, m, sock) {
    let done = { state: 'falhou' };
    try {
      if (m.size > MAX) throw new Error('maior que o limite');
      const stream = await download(raw, 'stream', {}, { logger: silent, reuploadRequest: sock.updateMediaMessage });
      done = await media.fromClient(tenantId, stream, m.media);
    } catch (e) { console.error('Mídia do WhatsApp não baixada:', e.message); }
    await setMedia(tenantId, messageId, done);
  }

  async function open(tenantId, channelId, entry) {
    const { state, saveCreds } = await baileys.useMultiFileAuthState(folder(channelId));
    if (entry.stopped) return;
    // Conexão nova: segura as mensagens até saber quem já era contato, por no máximo syncWait.
    if (!state.creds.me && !entry.known) entry.known = new Promise((r) => { entry.release = r; });
    const sock = connect({
      auth: state, logger: silent, markOnlineOnConnect: false,
      browser: Browsers.macOS('Desktop'), syncFullHistory: true, shouldSyncHistoryMessage: () => true,
    });
    entry.sock = sock;
    sock.ev.on('creds.update', saveCreds);
    const learn = async (data, history = false) => {
      const jids = knownFrom(data);
      if (!jids.length) return;
      try { await remember(tenantId, channelId, jids, history); if (history) entry.release?.(); } catch (e) { console.error('Contatos antigos não gravados:', e.message); }
    };
    sock.ev.on('messaging-history.set', (data) => learn(data, true));
    // Agenda do celular: quem está salvo com nome também já é conhecido.
    sock.ev.on('contacts.upsert', (list) => learn({ chats: list.filter((c) => c.name).map((c) => ({ id: c.id, pnJid: c.phoneNumber, lidJid: c.lid })) }));
    sock.ev.on('messages.upsert', async ({ messages }) => {
      await entry.known;
      for (const raw of messages) {
        const m = parseMessage(raw);
        if (!m || entry.own.has(m.id)) continue;
        const r = await deliver(tenantId, channelId, m);
        if (r?.mediaFor) fetchMedia(tenantId, r.mediaFor, raw, m, sock).catch((e) => console.error('Mídia não gravada:', e.message));
      }
    });
    sock.ev.on('connection.update', async ({ connection, qr, lastDisconnect }) => {
      if (entry.stopped || entry.sock !== sock) return;
      if (qr) Object.assign(entry, { state: 'aguardando_qr', qr: await QRCode.toDataURL(qr, { width: 320 }) });
      if (connection === 'open') {
        Object.assign(entry, { state: 'conectado', qr: null, tries: 0 });
        if (entry.release) setTimeout(entry.release, syncWait).unref?.();
      }
      if (connection !== 'close') return;
      const code = lastDisconnect?.error?.output?.statusCode;
      entry.qr = null;
      if (code === DisconnectReason.loggedOut || code === DisconnectReason.connectionReplaced || !state.creds.me) {
        live.delete(channelId);
        errors.set(channelId, code === DisconnectReason.loggedOut ? 'O WhatsApp foi desconectado pelo celular.'
          : code === DisconnectReason.connectionReplaced ? 'O WhatsApp foi aberto em outra conexão.'
          : 'O código venceu ou não consegui falar com o WhatsApp. Tente de novo.');
        // Outra sessão assumiu: as credenciais ainda valem, então não são apagadas.
        if (code !== DisconnectReason.connectionReplaced) await fs.rm(folder(channelId), { recursive: true, force: true });
        return;
      }
      entry.state = 'reconectando';
      const wait = code === DisconnectReason.restartRequired ? 0 : Math.min(60e3, 2000 * 2 ** entry.tries++);
      setTimeout(() => open(tenantId, channelId, entry).catch((e) => {
        console.error('WhatsApp não reconectou:', e.message);
        live.delete(channelId);
      }), wait).unref?.();
    });
  }

  const api = {
    async start(tenantId, channelId) {
      if (live.has(channelId)) return;
      errors.delete(channelId);
      const entry = { state: 'conectando', qr: null, tries: 0, own: new Set() };
      live.set(channelId, entry);
      try { await open(tenantId, channelId, entry); } catch (e) { live.delete(channelId); throw e; }
    },
    // Ao iniciar o sistema, volta só quem já tinha lido o QR code.
    resume: async (tenantId, channelId) => {
      if (await fs.stat(folder(channelId)).catch(() => null)) await api.start(tenantId, channelId);
    },
    status: (channelId) => { const e = live.get(channelId); return { state: e?.state ?? 'desconectado', qr: e?.qr ?? null, ...(errors.has(channelId) && { error: errors.get(channelId) }) }; },
    async disconnect(channelId) {
      const e = live.get(channelId);
      if (e) {
        e.stopped = true;
        live.delete(channelId);
        await e.sock?.logout?.().catch(() => {});
      }
      await fs.rm(folder(channelId), { recursive: true, force: true });
    },
    close() { for (const e of live.values()) { e.stopped = true; e.sock?.end?.(); } live.clear(); },
    media: true,
    async send({ tenantId, channel, conversation, text, media: file }) {
      const e = live.get(channel.id);
      if (e?.state !== 'conectado') throw new Error('WhatsApp desconectado');
      const messageId = generateMessageIDV2(e.sock.user?.id);
      e.own.add(messageId); // o WhatsApp devolve uma cópia do que enviamos
      if (e.own.size > 500) e.own.delete(e.own.values().next().value);
      await e.sock.sendMessage(conversation.external_id, file ? content(file, media.path(tenantId, file.file), text) : { text }, { messageId });
      return { externalId: messageId };
    },
  };
  return api;
}
