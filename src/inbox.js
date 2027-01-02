import { can } from './roles.js';

const H = 3600e3;
export class Refused extends Error {}

// Prazos do Instagram: comentário aceita uma única resposta privada em 7 dias;
// direct aceita respostas até 24 h depois da última mensagem do cliente.
export function replyWindow({ kind, last_inbound_at, already_replied }, now = new Date()) {
  if (kind === 'whatsapp') return { open: true, until: null };
  if (kind === 'comentario' && already_replied)
    return { open: false, until: null, reason: 'O comentário já recebeu a única resposta permitida. Aguarde a pessoa responder no direct.' };
  const until = new Date(new Date(last_inbound_at).getTime() + (kind === 'direct' ? 24 : 7 * 24) * H);
  return until > now ? { open: true, until } : { open: false, until, reason: 'O prazo do Instagram para responder por aqui terminou. Se a pessoa escrever de novo, ele reabre.' };
}

const SELECT = `
  select c.id, c.kind, c.external_id, c.channel_id, c.last_inbound_at, c.last_message_at, c.last_direction,
    l.id as lead_id, l.is_lead, l.name, l.status, l.origin, l.origin_ref, l.owner_id, (select name from users u where u.tenant_id = l.tenant_id and u.id = l.owner_id) as owner, ch.kind as channel_kind, ch.external_id as channel_external_id,
    exists (select 1 from messages m where m.tenant_id = c.tenant_id and m.conversation_id = c.id
      and m.direction = 'saida' and m.status <> 'falhou') as already_replied,
    (select coalesce(nullif(body, ''), '[' || (media->>'kind') || ']') from messages m where m.tenant_id = c.tenant_id and m.conversation_id = c.id and m.author <> 'automatica' order by seq desc limit 1) as preview
  from conversations c
  join leads l on l.tenant_id = c.tenant_id and l.id = c.lead_id
  join channels ch on ch.tenant_id = c.tenant_id and ch.id = c.channel_id`;
// Busca sem diferenciar acento: "Flavia" acha "Flávia".
const plain = (x) => `translate(lower(${x}), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')`;
const view = (r) => ({ ...r, waiting: r.last_direction === 'entrada', window: replyWindow(r) });

export function createInbox(db, adapters) {
  const one = async (c, id) => {
    const { rows: [r] } = await c.query(`${SELECT} where c.id = $1`, [id]);
    if (!r) throw new Refused('Conversa não encontrada');
    return view(r);
  };
  const log = (c, tenantId, userId, leadId, kind, detail) => userId && c.query(
    'insert into events (tenant_id, user_id, lead_id, kind, detail) values ($1, $2, $3, $4, $5)', [tenantId, userId, leadId, kind, detail]);
  const inbox = {
    // Chamado pelos canais. Repetir o mesmo aviso não duplica a mensagem.
    receive: (tenantId, channelId, m) => db.tenant(tenantId, async (c) => {
      await c.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${channelId}:${m.conversationId}`]);
      let { rows: [conv] } = await c.query(
        `select c.id, l.is_lead from conversations c join leads l on l.tenant_id = c.tenant_id and l.id = c.lead_id
         where c.channel_id = $1 and c.external_id = $2`, [channelId, m.conversationId]);
      // Resposta dada pelo celular: só entra se o cliente já tiver escrito.
      if (!conv && m.fromMe) return { ignored: true };
      if (!conv) {
        const { rows: [lead] } = await c.query(
          // Quem já conversava antes da conexão começa fora dos leads; ela pode mudar isso.
          `insert into leads (tenant_id, name, origin, origin_ref, contact, is_lead) values ($1, $2, $3, $4, $5,
             not exists (select 1 from known_contacts where channel_id = $6 and jid = any($7)))
           on conflict (tenant_id, contact) do update set contact = excluded.contact returning id, is_lead`,
          [tenantId, m.name || 'Sem nome', m.kind, m.originRef ?? null, m.contact ?? null, channelId, m.aliases ?? [m.conversationId]]);
        ({ rows: [conv] } = await c.query(
          `insert into conversations (tenant_id, lead_id, channel_id, kind, external_id)
           values ($1, $2, $3, $4, $5) returning id`, [tenantId, lead.id, channelId, m.kind, m.conversationId]));
        conv.is_lead = lead.is_lead;
      }
      const at = m.at ?? new Date();
      // De quem não é lead, o CRM guarda só quando escreveu, nunca o texto.
      const { rowCount, rows: [saved] = [] } = !conv.is_lead ? { rowCount: 1 } : await c.query(
        `insert into messages (tenant_id, conversation_id, direction, author, body, external_id, status, created_at, media)
         values ($1, $2, $6, $7, $3, $4, $8, $5, $9) on conflict do nothing returning id`,
        [tenantId, conv.id, m.text, m.id, at, ...(m.fromMe ? ['saida', 'usuaria', 'enviada'] : ['entrada', 'cliente', 'recebida']), m.media ? { ...m.media, state: 'baixando' } : null]);
      if (rowCount) await c.query(
        `update conversations set last_direction = case when last_message_at is null or $2 >= last_message_at then $3 else last_direction end,
           last_inbound_at = case when $3 = 'entrada' then greatest(last_inbound_at, $2) else last_inbound_at end,
           last_message_at = greatest(last_message_at, $2) where id = $1`, [conv.id, at, m.fromMe ? 'saida' : 'entrada']);
      if (rowCount && m.fromMe && conv.is_lead) await c.query(
        "update leads set status = 'em_conversa' where status = 'novo' and id = (select lead_id from conversations where id = $1)", [conv.id]);
      return { conversationId: conv.id, duplicate: !rowCount, ...(m.media && saved && { mediaFor: saved.id }) };
    }),

    list: (tenantId, { status, waiting, search, lead = true } = {}) => db.tenant(tenantId, async (c) => {
      const { rows } = await c.query(
        `${SELECT} where ($1::text is null or l.status = $1) and (not $2::boolean or (c.last_direction = 'entrada' and l.status <> 'perdido'))
         and ($3::text is null or strpos(${plain('l.name')}, ${plain('$3')}) > 0)
         and ($4::boolean is null or l.is_lead = $4)
         order by c.last_message_at desc nulls last limit 1000`, [status ?? null, !!waiting, search || null, lead]);
      // Com o prazo vencido não há o que responder por aqui: fica só em todos os leads.
      return rows.map(view).filter((c) => !waiting || c.window.open);
    }),

    // Conversas de leads que têm a palavra em alguma mensagem; match confere a palavra inteira.
    mentions: (tenantId, word, match) => db.tenant(tenantId, async (c) => {
      const { rows } = await c.query(
        `select l.name, c.id, m.body from messages m join conversations c on c.tenant_id = m.tenant_id and c.id = m.conversation_id
         join leads l on l.tenant_id = c.tenant_id and l.id = c.lead_id
         where l.is_lead and strpos(${plain('m.body')}, ${plain('$1')}) > 0 order by m.seq desc limit 200`, [word]);
      return [...new Map(rows.filter((r) => match(r.body)).map(({ id, name }) => [id, { id, name }])).values()];
    }),

    open: (tenantId, id) => db.tenant(tenantId, async (c) => {
      const conversation = await one(c, id);
      const { rows } = await c.query(
        `select m.id, direction, author, body, status, error, created_at, media - 'file' as media, u.name as user from
         (select * from messages where conversation_id = $1 order by seq desc limit 200) m
         left join users u on u.tenant_id = m.tenant_id and u.id = m.user_id order by seq`, [id]);
      const { rows: events } = await c.query(
        `select e.kind, e.detail, e.created_at, u.name as user from events e join users u on u.tenant_id = e.tenant_id and u.id = e.user_id
         where e.lead_id = $1 order by e.id desc limit 20`, [conversation.lead_id]);
      const { rows: orders } = await c.query("select id, number, stage = 'orcamento' as quote from orders where lead_id = $1 and stage <> 'cancelado' order by number desc limit 5", [conversation.lead_id]);
      return { conversation, messages: rows, events, orders };
    }),

    setMedia: (tenantId, messageId, media) => db.tenant(tenantId, (c) =>
      c.query('update messages set media = media || $2 where id = $1', [messageId, media])),
    media: (tenantId, messageId) => db.tenant(tenantId, async (c) => {
      const { rows: [r] } = await c.query("select media from messages where id = $1 and media->>'state' = 'pronta'", [messageId]);
      if (!r) throw new Refused('Arquivo não encontrado');
      return r.media;
    }),

    setLead: (tenantId, id, lead, userId = null) => db.tenant(tenantId, async (c) => {
      const conv = await one(c, id);
      await c.query('update leads set is_lead = $2 where id = $1', [conv.lead_id, lead]);
      if (conv.is_lead !== lead) await log(c, tenantId, userId, conv.lead_id, 'lead', { para: lead });
      return one(c, id);
    }),

    // Lista vinda do WhatsApp logo depois do QR code.
    remember: (tenantId, channelId, jids, history = true) => db.tenant(tenantId, async (c) => {
      await c.query('insert into known_contacts select $1, $2, unnest($3::text[]) on conflict do nothing', [tenantId, channelId, jids]);
      if (history) await c.query('update channels set known_at = now() where id = $1', [channelId]);
    }),

    setStatus: (tenantId, id, status, userId = null) => db.tenant(tenantId, async (c) => {
      const conv = await one(c, id);
      await c.query('update leads set status = $2 where id = $1', [conv.lead_id, status]);
      if (conv.status !== status) await log(c, tenantId, userId, conv.lead_id, 'situacao', { de: conv.status, para: status });
      return one(c, id);
    }),

    setOwner: (tenantId, id, ownerId, userId) => db.tenant(tenantId, async (c) => {
      const conv = await one(c, id);
      const { rows: [o] } = ownerId ? await c.query('select name, role from users where tenant_id = $1 and id = $2 and active', [tenantId, ownerId]) : { rows: [] };
      if (ownerId && !(o && can(o.role, 'conversas'))) throw new Refused('Escolha alguém que atende clientes');
      await c.query('update leads set owner_id = $2 where id = $1', [conv.lead_id, ownerId]);
      if (conv.owner_id !== ownerId) await log(c, tenantId, userId, conv.lead_id, 'responsavel', { para: o?.name ?? null });
      return one(c, id);
    }),

    async reply(tenantId, id, text, author = 'usuaria', media = null, userId = null) {
      text = text?.trim() ?? '';
      const auto = author === 'automatica';
      if (!text && !media) throw new Refused('Escreva a mensagem');
      const { conv, msg } = await db.tenant(tenantId, async (c) => {
        // A trava impede duas respostas simultâneas ao mesmo comentário.
        await c.query('select 1 from conversations where id = $1 for update', [id]);
        const conv = await one(c, id);
        if (!conv.is_lead) throw new Refused('Marque o contato como lead para responder pelo CRM');
        if (auto && (await c.query("select 1 from messages where conversation_id = $1 and direction = 'saida' limit 1", [id])).rowCount) throw new Refused('A conversa já foi respondida');
        if (!conv.window.open) throw new Refused(conv.window.reason);
        if (conv.kind !== 'whatsapp' && Buffer.byteLength(text) > 1000)
          throw new Refused('O Instagram aceita no máximo cerca de 1.000 letras por mensagem. Encurte o texto.');
        if (!adapters[conv.channel_kind]) throw new Refused('Este canal ainda não está conectado');
        if (media && conv.channel_kind !== 'demo' && !adapters[conv.channel_kind].media)
          throw new Refused('O envio de arquivos ainda não funciona neste canal');
        const { rows: [msg] } = await c.query(
          `insert into messages (tenant_id, conversation_id, direction, author, body, status, media, user_id)
           values ($1, $2, 'saida', $3, $4, 'enviando', $5, $6) returning id`, [tenantId, id, author, text, media, userId]);
        return { conv, msg };
      });
      let sent, error;
      try {
        sent = await adapters[conv.channel_kind].send({ tenantId, channel: { id: conv.channel_id, external_id: conv.channel_external_id }, conversation: conv, text, media });
      } catch (e) { error = e; }
      await db.tenant(tenantId, async (c) => {
        // A cópia que o canal devolve pode chegar antes desta confirmação.
        const copy = sent?.externalId && (await c.query('delete from messages where conversation_id = $1 and external_id = $2 and id <> $3', [id, sent.externalId, msg.id])).rowCount;
        // O cliente continua esperando: a mensagem automática não tira a conversa de Responder.
        if (auto && copy) {
          await c.query("update conversations set last_direction = 'entrada' where id = $1", [id]);
          await c.query("update leads set status = 'novo' where id = $1 and status = 'em_conversa'", [conv.lead_id]);
        }
        await c.query('update messages set status = $2, external_id = $3, error = $4 where id = $1',
          [msg.id, error ? 'falhou' : 'enviada', sent?.externalId ?? null, error?.message ?? null]);
        if (error || auto) return;
        await c.query("update conversations set last_direction = 'saida', last_message_at = now() where id = $1", [id]);
        await c.query("update leads set status = 'em_conversa' where id = $1 and status = 'novo'", [conv.lead_id]);
        // Quem responde primeiro fica responsável, até alguém mudar.
        if (userId) await c.query('update leads set owner_id = $2 where id = $1 and owner_id is null', [conv.lead_id, userId]);
      });
      if (error) throw new Refused('A mensagem não foi enviada. Tente de novo.');
      return { ...await inbox.open(tenantId, id), sent: msg.id };
    },
  };
  return inbox;
}
