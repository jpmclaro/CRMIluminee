const H = 3600e3;
export class Refused extends Error {}

// Prazos do Instagram: comentário aceita uma única resposta privada em 7 dias;
// direct aceita respostas até 24 h depois da última mensagem do cliente.
export function replyWindow({ kind, last_inbound_at, already_replied }, now = new Date()) {
  if (kind === 'whatsapp') return { open: true, until: null };
  if (kind === 'comentario' && already_replied)
    return { open: false, until: null, reason: 'O comentário já recebeu a única resposta permitida. Aguarde a pessoa responder no direct.' };
  const until = new Date(new Date(last_inbound_at).getTime() + (kind === 'direct' ? 24 : 7 * 24) * H);
  return until > now ? { open: true, until } : { open: false, until, reason: 'O prazo do Instagram para responder terminou.' };
}

const SELECT = `
  select c.id, c.kind, c.external_id, c.channel_id, c.last_inbound_at, c.last_message_at, c.last_direction,
    l.id as lead_id, l.name, l.status, l.origin, l.origin_ref, ch.kind as channel_kind, ch.external_id as channel_external_id,
    exists (select 1 from messages m where m.tenant_id = c.tenant_id and m.conversation_id = c.id
      and m.direction = 'saida' and m.status <> 'falhou') as already_replied,
    (select body from messages m where m.tenant_id = c.tenant_id and m.conversation_id = c.id order by seq desc limit 1) as preview
  from conversations c
  join leads l on l.tenant_id = c.tenant_id and l.id = c.lead_id
  join channels ch on ch.tenant_id = c.tenant_id and ch.id = c.channel_id`;
const view = (r) => ({ ...r, waiting: r.last_direction === 'entrada', window: replyWindow(r) });

export function createInbox(db, adapters) {
  const one = async (c, id) => {
    const { rows: [r] } = await c.query(`${SELECT} where c.id = $1`, [id]);
    if (!r) throw new Refused('Conversa não encontrada');
    return view(r);
  };
  const inbox = {
    // Chamado pelos canais. Repetir o mesmo aviso não duplica a mensagem.
    receive: (tenantId, channelId, m) => db.tenant(tenantId, async (c) => {
      await c.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${channelId}:${m.conversationId}`]);
      let { rows: [conv] } = await c.query(
        'select id from conversations where channel_id = $1 and external_id = $2', [channelId, m.conversationId]);
      // Resposta dada pelo celular: só entra se o cliente já tiver escrito.
      if (!conv && m.fromMe) return { ignored: true };
      if (!conv) {
        const { rows: [lead] } = await c.query(
          `insert into leads (tenant_id, name, origin, origin_ref, contact) values ($1, $2, $3, $4, $5)
           on conflict (tenant_id, contact) do update set contact = excluded.contact returning id`,
          [tenantId, m.name || 'Sem nome', m.kind, m.originRef ?? null, m.contact ?? null]);
        ({ rows: [conv] } = await c.query(
          `insert into conversations (tenant_id, lead_id, channel_id, kind, external_id)
           values ($1, $2, $3, $4, $5) returning id`, [tenantId, lead.id, channelId, m.kind, m.conversationId]));
      }
      const at = m.at ?? new Date();
      const { rowCount } = await c.query(
        `insert into messages (tenant_id, conversation_id, direction, author, body, external_id, status, created_at)
         values ($1, $2, $6, $7, $3, $4, $8, $5) on conflict do nothing`,
        [tenantId, conv.id, m.text, m.id, at, ...(m.fromMe ? ['saida', 'usuaria', 'enviada'] : ['entrada', 'cliente', 'recebida'])]);
      if (rowCount) await c.query(
        `update conversations set last_direction = case when last_message_at is null or $2 >= last_message_at then $3 else last_direction end,
           last_inbound_at = case when $3 = 'entrada' then greatest(last_inbound_at, $2) else last_inbound_at end,
           last_message_at = greatest(last_message_at, $2) where id = $1`, [conv.id, at, m.fromMe ? 'saida' : 'entrada']);
      if (rowCount && m.fromMe) await c.query(
        "update leads set status = 'em_conversa' where status = 'novo' and id = (select lead_id from conversations where id = $1)", [conv.id]);
      return { conversationId: conv.id, duplicate: !rowCount };
    }),

    list: (tenantId, { status, waiting, search } = {}) => db.tenant(tenantId, async (c) => {
      const { rows } = await c.query(
        `${SELECT} where ($1::text is null or l.status = $1) and (not $2::boolean or (c.last_direction = 'entrada' and l.status <> 'perdido'))
         and ($3::text is null or strpos(lower(l.name), lower($3)) > 0)
         order by c.last_message_at desc nulls last limit 200`, [status ?? null, !!waiting, search || null]);
      return rows.map(view);
    }),

    open: (tenantId, id) => db.tenant(tenantId, async (c) => {
      const conversation = await one(c, id);
      const { rows } = await c.query(
        `select id, direction, author, body, status, error, created_at from
         (select * from messages where conversation_id = $1 order by seq desc limit 200) m order by seq`, [id]);
      return { conversation, messages: rows };
    }),

    setStatus: (tenantId, id, status) => db.tenant(tenantId, async (c) => {
      const conv = await one(c, id);
      await c.query('update leads set status = $2 where id = $1', [conv.lead_id, status]);
      return one(c, id);
    }),

    async reply(tenantId, id, text, author = 'usuaria') {
      if (!text?.trim()) throw new Refused('Escreva a mensagem');
      const { conv, msg } = await db.tenant(tenantId, async (c) => {
        // A trava impede duas respostas simultâneas ao mesmo comentário.
        await c.query('select 1 from conversations where id = $1 for update', [id]);
        const conv = await one(c, id);
        if (!conv.window.open) throw new Refused(conv.window.reason);
        if (conv.kind !== 'whatsapp' && Buffer.byteLength(text.trim()) > 1000)
          throw new Refused('O Instagram aceita no máximo cerca de 1.000 letras por mensagem. Encurte o texto.');
        if (!adapters[conv.channel_kind]) throw new Refused('Este canal ainda não está conectado');
        const { rows: [msg] } = await c.query(
          `insert into messages (tenant_id, conversation_id, direction, author, body, status)
           values ($1, $2, 'saida', $3, $4, 'enviando') returning id`, [tenantId, id, author, text.trim()]);
        return { conv, msg };
      });
      let sent, error;
      try {
        sent = await adapters[conv.channel_kind].send({ tenantId, channel: { id: conv.channel_id, external_id: conv.channel_external_id }, conversation: conv, text: text.trim() });
      } catch (e) { error = e; }
      await db.tenant(tenantId, async (c) => {
        // A cópia que o canal devolve pode chegar antes desta confirmação.
        if (sent?.externalId) await c.query('delete from messages where conversation_id = $1 and external_id = $2 and id <> $3', [id, sent.externalId, msg.id]);
        await c.query('update messages set status = $2, external_id = $3, error = $4 where id = $1',
          [msg.id, error ? 'falhou' : 'enviada', sent?.externalId ?? null, error?.message ?? null]);
        if (error) return;
        await c.query("update conversations set last_direction = 'saida', last_message_at = now() where id = $1", [id]);
        await c.query("update leads set status = 'em_conversa' where id = $1 and status = 'novo'", [conv.lead_id]);
      });
      if (error) throw new Refused('A mensagem não foi enviada. Tente de novo.');
      return inbox.open(tenantId, id);
    },
  };
  return inbox;
}
