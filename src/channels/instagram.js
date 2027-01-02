import crypto from 'node:crypto';
import { unseal } from '../secrets.js';

// Unified Login: o único acesso que a Meta abre para aplicativos novos.
export const API = 'https://graph.facebook.com/v27.0';

export async function graph(url, token, data) {
  const res = await fetch(url, {
    method: data ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, ...(data && { 'content-type': 'application/json' }) },
    body: data && JSON.stringify(data),
    signal: AbortSignal.timeout(15000),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Instagram: ${out.error?.message ?? res.status}`), { code: out.error?.code });
  return out;
}

export function validSignature(raw, header, secret) {
  if (!secret || !header) return false;
  const expected = Buffer.from(`sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`);
  const got = Buffer.from(header);
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

// Traduz o aviso da Meta para o formato da caixa de entrada.
export function parseEvents(payload) {
  const out = [];
  if (payload?.object !== 'instagram') return out;
  for (const entry of payload.entry ?? []) {
    const account = String(entry.id);
    for (const { sender, recipient, timestamp, message } of entry.messaging ?? []) {
      if (!message?.mid || message.is_deleted) continue;
      const fromMe = !!message.is_echo;
      const person = String(fromMe ? recipient.id : sender.id);
      const text = [message.attachments?.length && '[Anexo: veja no Instagram]', message.text].filter(Boolean).join(' ');
      if (text) out.push({ account, id: message.mid, conversationId: person, person, kind: 'direct', text, fromMe, at: new Date(timestamp) });
    }
    for (const { field, value: v } of entry.changes ?? []) {
      if (field !== 'comments' || !v?.text || !v.from || String(v.from.id) === account) continue;
      out.push({ account, id: v.id, conversationId: v.id, person: String(v.from.id), name: v.from.username, kind: 'comentario', text: v.text, originRef: v.media?.id && `Post ${v.media.id}`, at: new Date(entry.time < 1e12 ? entry.time * 1000 : entry.time) });
    }
  }
  return out;
}

export function createInstagram({ db, receive, call = graph }) {
  const names = new Map(), expired = new Set();
  let checked = 0;
  const token = (tenantId, channelId) => db.tenant(tenantId, async (c) =>
    unseal((await c.query('select secret from channels where id = $1', [channelId])).rows[0].secret));
  async function ask(tenantId, channelId, url, data) {
    try {
      const out = await call(url, await token(tenantId, channelId), data);
      expired.delete(channelId);
      return out;
    } catch (e) {
      if (e.code === 190) expired.add(channelId);
      throw e;
    }
  }

  async function nameOf(route, person) {
    if (!names.has(person)) {
      const p = await ask(route.tenant_id, route.channel_id, `${API}/${person}?fields=name,username`).catch(() => null);
      if (!p) return `Instagram ${person.slice(-4)}`;
      if (names.size > 5000) names.clear();
      names.set(person, p.name || p.username);
    }
    return names.get(person);
  }

  return {
    async handle(payload) {
      for (const { account, person, ...m } of parseEvents(payload)) {
        const { rows: [route] } = await db.pool.query('select * from channel_routes where external_id = $1', [account]);
        if (!route) { console.error('Aviso de conta do Instagram não conectada'); continue; }
        await receive(route.tenant_id, route.channel_id, { ...m, contact: `ig:${person}`, name: m.name ?? (m.fromMe ? undefined : await nameOf(route, person)) });
      }
    },
    async send({ tenantId, channel, conversation, text }) {
      const recipient = conversation.kind === 'comentario' ? { comment_id: conversation.external_id } : { id: conversation.external_id };
      const r = await ask(tenantId, channel.id, `${API}/${channel.external_id}/messages`, { recipient, message: { text } });
      return { externalId: r.message_id };
    },
    // Pela configuração do aplicativo, o acesso pode vencer. Conferir toda semana mostra isso em Canais antes de um cliente ficar sem resposta.
    async verify() {
      for (const r of (await db.pool.query('select * from channel_routes')).rows)
        await ask(r.tenant_id, r.channel_id, `${API}/${r.external_id}?fields=username`).catch((e) => console.error('Acesso do Instagram não conferido:', e.message));
    },
    status(channelId) {
      if (!expired.has(channelId)) return { state: 'conectado' };
      // Quem reconecta pelo comando vê a tela se corrigir sozinha.
      if (Date.now() - checked > 60e3) { checked = Date.now(); this.verify().catch(() => {}); }
      return { state: 'desconectado', error: 'O acesso ao Instagram venceu ou foi retirado. Gere outro no painel da Meta e conecte de novo.' };
    },
  };
}
