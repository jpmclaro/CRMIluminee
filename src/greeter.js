import { Refused } from './inbox.js';

// Depois disso a saudação chegaria fora de hora, por exemplo quando o computador ficou desligado.
const LATE = 30;
const OFF = { on: false, text: 'Oi! Recebi a sua mensagem e já vou te responder. Para adiantar, me conta: o que você procura, para que data e quantas unidades?',
  delay: 2, kinds: ['whatsapp', 'direct'], when: 'sempre', from: '09:00', to: '18:00', days: [1, 2, 3, 4, 5] };
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

// Ela está atendendo nessa hora? Aceita expediente que passa da meia-noite.
export function working({ from, to, days }, at) {
  const p = Object.fromEntries(clock.formatToParts(at).map((x) => [x.type, x.value]));
  const time = `${p.hour}:${p.minute}`, today = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  if (from <= to) return days.includes(today) && time >= from && time < to;
  return time >= from ? days.includes(today) : time < to && days.includes((today + 6) % 7);
}

// Primeira resposta a quem nunca falou com a loja: texto fixo, escrito por ela, sem IA.
export function createGreeter(db, inbox) {
  const load = async (c, tenantId) => ({ ...OFF, ...(await c.query('select settings->$2 as g from tenants where id = $1', [tenantId, 'greeting'])).rows[0].g });
  let busy = false;
  return {
    get: (user) => db.tenant(user.tenantId, (c) => load(c, user.tenantId)),
    set: (user, d) => db.tenant(user.tenantId, async (c) => {
      const text = d.text.trim();
      if (d.on && !text) throw new Refused('Escreva a mensagem');
      if (Buffer.byteLength(text) > 1000) throw new Refused('O Instagram aceita no máximo cerca de 1.000 letras por mensagem. Encurte o texto.');
      if (d.on && !d.kinds.length) throw new Refused('Escolha pelo menos um canal');
      if (d.when === 'fora' && d.from === d.to) throw new Refused('O começo e o fim do atendimento estão iguais');
      const old = await load(c, user.tenantId);
      // Ligar não responde a quem já tinha escrito.
      const since = !d.on ? null : old.on ? old.since : new Date().toISOString();
      const next = { ...d, text, since };
      await c.query('update tenants set settings = settings || $2 where id = $1', [user.tenantId, { greeting: next }]);
      return next;
    }),
    async run(now = new Date()) {
      if (busy) return 0;
      busy = true;
      let sent = 0;
      try {
        for (const { id: tenantId } of (await db.pool.query("select id from tenants where (settings->'greeting'->>'on')::boolean")).rows) {
          const { g, rows } = await db.tenant(tenantId, async (c) => {
            const g = await load(c, tenantId);
            // Só quem ninguém atendeu: sem resposta, sem responsável e ainda em Novo.
            const { rows } = await c.query(`
              select distinct on (l.id) v.id, v.kind, f.first from leads l
              join lateral (select min(m.created_at) as first, bool_or(m.direction = 'saida') as replied from messages m
                join conversations x on x.tenant_id = m.tenant_id and x.id = m.conversation_id where x.lead_id = l.id) f on true
              join conversations v on v.tenant_id = l.tenant_id and v.lead_id = l.id
              where l.is_lead and l.status = 'novo' and l.owner_id is null and not f.replied
                and f.first > greatest($1::timestamptz, $2::timestamptz - make_interval(mins => $3)) and f.first <= $2::timestamptz - make_interval(mins => $4)
              order by l.id, v.last_message_at desc nulls last`, [g.since, now, LATE, g.delay]);
            return { g, rows };
          });
          for (const v of rows) {
            if (!g.kinds.includes(v.kind) || (g.when === 'fora' && working(g, v.first))) continue;
            try { await inbox.reply(tenantId, v.id, g.text, 'automatica'); sent++; } catch (e) { console.error('Primeira resposta não enviada:', e.message); }
          }
        }
      } finally { busy = false; }
      return sent;
    },
  };
}
