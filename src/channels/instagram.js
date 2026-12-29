import crypto from 'node:crypto';
import { seal, unseal } from '../secrets.js';

const HOST = 'https://graph.instagram.com';
const API = `${HOST}/v25.0`;

export async function graph(url, token, data) {
  const res = await fetch(url, {
    method: data ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, ...(data && { 'content-type': 'application/json' }) },
    body: data && JSON.stringify(data),
    signal: AbortSignal.timeout(15000),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Instagram: ${out.error?.message ?? res.status}`);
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
  const names = new Map();
  const token = (tenantId, channelId) => db.tenant(tenantId, async (c) =>
    unseal((await c.query('select secret from channels where id = $1', [channelId])).rows[0].secret));

  async function nameOf(route, person) {
    if (!names.has(person)) {
      const p = await call(`${API}/${person}?fields=name,username`, await token(route.tenant_id, route.channel_id)).catch(() => null);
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
      const r = await call(`${API}/${channel.external_id}/messages`, await token(tenantId, channel.id), { recipient, message: { text } });
      return { externalId: r.message_id };
    },
    // O acesso vence em 60 dias: renovar toda semana evita que o canal pare.
    async refresh() {
      for (const r of (await db.pool.query('select * from channel_routes')).rows) try {
        const old = await token(r.tenant_id, r.channel_id);
        const { access_token } = await call(`${HOST}/refresh_access_token?grant_type=ig_refresh_token`, old);
        if (access_token) await db.tenant(r.tenant_id, (c) => c.query('update channels set secret = $2 where id = $1', [r.channel_id, seal(access_token)]));
      } catch (e) { console.error('Acesso do Instagram não renovado:', e.message); }
    },
  };
}
