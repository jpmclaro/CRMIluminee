import { Refused } from './inbox.js';
import { can, moves } from './roles.js';
import { move, plan, STOCKED } from './stock.js';

const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
// Etapas por tipo de empresa. Quem só revende não tem a etapa de produção.
const FLOWS = { producao: ['sinal', 'comprar', 'produzir', 'pronto', 'enviado'], revenda: ['sinal', 'comprar', 'pronto', 'enviado'] };
const LABELS = {
  producao: { sinal: 'Aguardando sinal', comprar: 'Comprar insumos', produzir: 'Em produção', pronto: 'Pronto para enviar', enviado: 'Enviado' },
  revenda: { sinal: 'Aguardando pagamento', comprar: 'Separar', pronto: 'Pronto para enviar', enviado: 'Enviado' },
};
const settingsOf = async (c, tenantId) => {
  const { rows: [t] } = await c.query('select settings from tenants where id = $1', [tenantId]);
  return { mode: 'producao', deposit: true, ...t.settings };
};

export function createOrders(db) {
  const tx = (user, fn) => db.tenant(user.tenantId, fn);
  const log = (c, user, id, detail) => c.query("insert into events (tenant_id, user_id, order_id, kind, detail) values ($1, $2, $3, 'pedido', $4)", [user.tenantId, user.id, id, detail]);
  const paid = '(select coalesce(sum(amount), 0) from payments p where p.tenant_id = o.tenant_id and p.order_id = o.id and p.voided_at is null)';
  const locked = async (c, id) => {
    const { rows: [o] } = await c.query(`select o.*, ${paid} as paid from orders o where o.id = $1 for update of o`, [id]);
    if (!o) throw new Refused('Pedido não encontrado');
    return o;
  };
  const hide = (user, o) => {
    if (can(user.role, 'valores')) return o;
    const { total, paid: _, freight, discount, ...rest } = o;
    return rest;
  };

  // Linhas e o que elas tiram do estoque. O preço vem da tela: cada pedido pode ter o seu.
  async function setLines(c, user, id, d) {
    const made = d.lines.flatMap((l) => l.custom ?? []);
    const ids = [...new Set([...d.lines.map((l) => l.item).filter(Boolean), ...d.extras.map((e) => e.item), ...made.flatMap((m) => m.parts.map((p) => p.item))])];
    const items = new Map((await c.query('select id, name, supply, minutes from items where id = any($1)', [ids])).rows.map((i) => [i.id, i]));
    const needs = new Map();
    const need = (item, qty) => needs.set(item, (needs.get(item) ?? 0) + qty);
    await c.query('delete from order_lines where order_id = $1', [id]);
    await c.query('delete from order_needs where order_id = $1', [id]);
    for (const l of d.lines) {
      const item = l.item ? items.get(l.item) : null;
      if (l.item && !item) throw new Refused('Produto não encontrado');
      const description = (l.description?.trim() || item?.name) ?? '';
      if (!description) throw new Refused('Descreva cada item do pedido');
      let options = [];
      if (item && STOCKED.includes(item.supply)) need(item.id, l.qty);
      if (item?.supply === 'encomenda')
        for (const p of (await c.query('select part_id, qty from item_parts where item_id = $1', [item.id])).rows) need(p.part_id, p.qty * l.qty);
      if (item) {
        const all = (await c.query('select id, grp, name from item_options where item_id = $1 order by grp, name', [item.id])).rows;
        const picked = all.filter((o) => l.options?.includes(o.id));
        for (const p of (await c.query('select part_id, qty from option_parts where option_id = any($1)', [picked.map((o) => o.id)])).rows) need(p.part_id, p.qty * l.qty);
        // Fora do padrão: vale só para este pedido e não muda o cadastro.
        const custom = (l.custom ?? []).map((m) => ({ grp: m.grp, name: m.name.trim(), custom: true, parts: m.parts }));
        for (const m of custom) {
          if (!m.name) throw new Refused(`Descreva a opção de ${m.grp} deste pedido`);
          for (const p of m.parts) {
            if (!STOCKED.includes(items.get(p.item)?.supply)) throw new Refused('Escolha insumos que têm estoque');
            need(p.item, p.qty * l.qty);
          }
        }
        options = [...picked.map(({ grp, name }) => ({ grp, name })), ...custom];
        const groups = new Set(all.map((o) => o.grp)), chosen = new Set(options.map((o) => o.grp));
        if (options.length !== groups.size || chosen.size !== groups.size || [...chosen].some((g) => !groups.has(g)))
          throw new Refused(`Escolha uma opção de ${[...groups].join(' e ')} para ${item.name}`);
      }
      await c.query('insert into order_lines (tenant_id, order_id, item_id, description, options, qty, price, minutes) values ($1, $2, $3, $4, $5, $6, $7, $8)',
        [user.tenantId, id, l.item || null, description, JSON.stringify(options), l.qty, l.price, l.minutes ?? item?.minutes ?? null]);
    }
    for (const [item, qty] of needs) await c.query('insert into order_needs values ($1, $2, $3, false, $4)', [user.tenantId, id, item, qty]);
    const extras = new Map();
    for (const e of d.extras) {
      if (!STOCKED.includes(items.get(e.item)?.supply)) throw new Refused('Escolha insumos que têm estoque');
      extras.set(e.item, (extras.get(e.item) ?? 0) + e.qty);
    }
    for (const [item, qty] of extras) await c.query('insert into order_needs values ($1, $2, $3, true, $4)', [user.tenantId, id, item, qty]);
  }
  const totalOf = (d) => {
    const total = cents(d.lines.reduce((n, l) => n + cents(l.qty * cents(l.price)), 0) + (d.freight ?? 0) - (d.discount ?? 0));
    if (total < 0) throw new Refused('O desconto é maior que o pedido');
    return total;
  };
  const fields = (d) => [d.eventOn || null, d.shipBy || null, d.address?.trim() ?? '', d.notes?.trim() ?? '', d.freight ?? 0, d.discount ?? 0];

  async function detail(c, user, id) {
    const { rows: [o] } = await c.query(`select o.*, ${paid} as paid from orders o where o.id = $1`, [id]);
    if (!o) throw new Refused('Pedido não encontrado');
    const money = can(user.role, 'valores');
    const { rows: lines } = await c.query('select l.item_id as item, l.description, l.options, l.qty, l.price, l.minutes, i.supply from order_lines l left join items i on i.tenant_id = l.tenant_id and i.id = l.item_id where l.order_id = $1 order by l.id', [id]);
    const { rows: needs } = await c.query('select n.item_id as item, i.name, i.unit, n.qty, n.extra, i.on_hand from order_needs n join items i on i.tenant_id = n.tenant_id and i.id = n.item_id where n.order_id = $1 order by i.name, n.extra', [id]);
    const { rows: events } = await c.query('select e.detail, e.created_at, u.name as user from events e join users u on u.tenant_id = e.tenant_id and u.id = e.user_id where e.order_id = $1 order by e.id desc limit 50', [id]);
    const { missing } = await plan(c);
    const out = { order: hide(user, o), lines: money ? lines : lines.map(({ price, ...l }) => l), needs, events, missing: missing.get(id) ?? [], stages: FLOWS[(await settingsOf(c, user.tenantId)).mode] };
    // Custo dos insumos: o que saiu de fato ou, antes disso, o custo médio de hoje.
    if (money && can(user.role, 'estoque')) out.cost = cents((await c.query(o.consumed_at
      ? 'select coalesce(-sum(qty * unit_cost), 0) as cost from stock_moves where order_id = $1'
      : 'select coalesce(sum(n.qty * i.cost), 0) as cost from order_needs n join items i on i.tenant_id = n.tenant_id and i.id = n.item_id where n.order_id = $1', [id])).rows[0].cost);
    if (out.cost !== undefined) out.costless = (await c.query('select distinct i.name from order_needs n join items i on i.tenant_id = n.tenant_id and i.id = n.item_id where n.order_id = $1 and i.cost = 0 order by i.name', [id])).rows.map((r) => r.name);
    if (money) out.payments = (await c.query('select p.id, p.amount, p.created_at, u.name as user from payments p join users u on u.tenant_id = p.tenant_id and u.id = p.user_id where p.order_id = $1 and p.voided_at is null order by p.created_at', [id])).rows;
    if (can(user.role, 'conversas') && o.lead_id) {
      out.conversation = (await c.query('select id from conversations where lead_id = $1 order by last_message_at desc nulls last limit 1', [o.lead_id])).rows[0]?.id;
      // Imagens da conversa, para escolher a que a produção deve seguir.
      out.photos = (await c.query(`select m.id from messages m join conversations v on v.tenant_id = m.tenant_id and v.id = m.conversation_id
        where v.lead_id = $1 and m.media->>'kind' = 'imagem' and m.media->>'state' = 'pronta' order by m.seq desc limit 12`, [o.lead_id])).rows.map((m) => m.id);
    }
    return out;
  }

  return {
    board: (user) => tx(user, async (c) => {
      const { mode } = await settingsOf(c, user.tenantId);
      const { missing } = await plan(c);
      const { rows } = await c.query(`select o.id, o.number, o.customer, o.lead_id, o.stage, o.event_on, o.ship_by, o.total, o.sent_at, ${paid} as paid,
        (select string_agg(case when qty = 1 then '' else trim_scale(qty)::text || ' × ' end || description, ', ' order by l.id) from order_lines l where l.order_id = o.id) as title
        from orders o where o.stage <> 'cancelado' and (o.stage <> 'enviado' or o.sent_at > now() - interval '30 days')
        order by o.ship_by nulls last, o.number`);
      // Pedido parado em produção quando a empresa passou a só revender continua à vista, em Separar.
      const flow = FLOWS[mode];
      return { stages: flow.map((id) => ({ id, name: LABELS[mode][id] })),
        // Quem já tem pedido não aparece de novo como negócio fechado.
        leads: (await c.query("select distinct lead_id from orders where lead_id is not null and stage <> 'cancelado'")).rows.map((r) => r.lead_id),
        orders: rows.map((o) => hide(user, { ...o, column: flow.includes(o.stage) ? o.stage : 'comprar', missing: missing.get(o.id)?.length ?? 0 })) };
    }),
    get: (user, id) => tx(user, (c) => detail(c, user, id)),

    create: (user, d) => tx(user, async (c) => {
      let customer = d.customer?.trim();
      if (d.lead) {
        const { rows: [l] } = await c.query('select name from leads where id = $1', [d.lead]);
        if (!l) throw new Refused('Cliente não encontrado');
        customer ||= l.name;
      }
      if (!customer) throw new Refused('Diga o nome do cliente');
      await c.query('select pg_advisory_xact_lock(hashtextextended($1, 3))', [user.tenantId]);
      const { rows: [o] } = await c.query(
        `insert into orders (tenant_id, number, lead_id, customer, event_on, ship_by, address, notes, freight, discount, total)
         values ($1, (select coalesce(max(number), 0) + 1 from orders), $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id, number`,
        [user.tenantId, d.lead || null, customer, ...fields(d), totalOf(d)]);
      await setLines(c, user, o.id, d);
      await log(c, user, o.id, { acao: 'criou' });
      if (d.lead) {
        const { rows: [old] } = await c.query('select status from leads where id = $1 for update', [d.lead]);
        await c.query("update leads set status = 'fechado' where id = $1", [d.lead]);
        if (old.status !== 'fechado') await c.query("insert into events (tenant_id, user_id, lead_id, kind, detail) values ($1, $2, $3, 'situacao', $4)", [user.tenantId, user.id, d.lead, { de: old.status, para: 'fechado' }]);
      }
      return { id: o.id };
    }),

    update: (user, id, d) => tx(user, async (c) => {
      const o = await locked(c, id);
      if (!['sinal', 'comprar'].includes(o.stage) || o.consumed_at) throw new Refused('Para mudar os itens, volte o pedido para antes da produção ou do envio');
      const total = totalOf(d);
      if (total < o.paid) throw new Refused('O total ficaria menor que o valor já recebido');
      await c.query('update orders set customer = coalesce($2, customer), event_on = $3, ship_by = $4, address = $5, notes = $6, freight = $7, discount = $8, total = $9 where id = $1',
        [id, d.customer?.trim() || null, ...fields(d), total]);
      await setLines(c, user, id, d);
      await log(c, user, id, { acao: 'alterou', ...(total !== o.total && { de: o.total, para: total }) });
      return { ok: true };
    }),

    move: (user, id, to) => tx(user, async (c) => {
      const o = await locked(c, id);
      const { mode, deposit } = await settingsOf(c, user.tenantId);
      const mine = moves(user.role);
      if (o.stage === to) return { ok: true };
      if (!FLOWS[mode].includes(to)) throw new Refused('Etapa não encontrada');
      if (!mine.includes(o.stage) || !mine.includes(to)) throw new Refused('O seu perfil não pode fazer essa mudança');
      if (deposit && to !== 'sinal' && o.total > 0 && !o.paid) throw new Refused('Registre o pagamento do sinal antes de passar o pedido adiante');
      const out = !['sinal', 'comprar'].includes(to);
      const { rows: needs } = await c.query('select item_id, sum(qty) as qty from order_needs where order_id = $1 group by item_id', [id]);
      if (out && !o.consumed_at) await move(c, user, 'pedido', needs.map((n) => ({ item: n.item_id, qty: -n.qty })), { order: id });
      if (!out && o.consumed_at) await move(c, user, 'devolucao', needs.map((n) => ({ item: n.item_id, qty: n.qty })), { order: id });
      await c.query(`update orders set stage = $2, consumed_at = case when $3 then coalesce(consumed_at, now()) end, sent_at = case when $2 = 'enviado' then now() end where id = $1`, [id, to, out]);
      await log(c, user, id, { acao: 'moveu', de: o.stage, para: to });
      // Avisa sem travar: o saldo pode estar desatualizado.
      const { rows: negative } = out && !o.consumed_at ? await c.query('select name from items where id = any($1) and on_hand < 0 order by name', [needs.map((n) => n.item_id)]) : { rows: [] };
      return { ok: true, negative: negative.map((n) => n.name) };
    }),

    // giveBack: o que já tinha saído do estoque volta, como em uma revenda devolvida.
    cancel: (user, id, giveBack) => tx(user, async (c) => {
      const o = await locked(c, id);
      if (o.stage === 'cancelado') throw new Refused('Este pedido já foi cancelado');
      if (o.consumed_at && giveBack) {
        const { rows: needs } = await c.query('select item_id, sum(qty) as qty from order_needs where order_id = $1 group by item_id', [id]);
        await move(c, user, 'devolucao', needs.map((n) => ({ item: n.item_id, qty: n.qty })), { order: id });
      }
      await c.query("update orders set stage = 'cancelado' where id = $1", [id]);
      await log(c, user, id, { acao: 'cancelou' });
      return { ok: true, paid: o.paid };
    }),

    pay: (user, id, amount) => tx(user, async (c) => {
      const o = await locked(c, id);
      if (o.stage === 'cancelado') throw new Refused('Este pedido foi cancelado');
      if (cents(o.paid + amount) > o.total) throw new Refused('O valor é maior do que falta receber');
      await c.query('insert into payments (tenant_id, order_id, amount, user_id) values ($1, $2, $3, $4)', [user.tenantId, id, amount, user.id]);
      await log(c, user, id, { acao: 'recebeu', valor: amount });
      return { ok: true };
    }),
    unpay: (user, id, payment) => tx(user, async (c) => {
      await locked(c, id);
      const { rows: [p] } = await c.query('update payments set voided_at = now() where id = $1 and order_id = $2 and voided_at is null returning amount', [payment, id]);
      if (!p) throw new Refused('Pagamento não encontrado');
      await log(c, user, id, { acao: 'estornou', valor: p.amount });
      return { ok: true };
    }),

    setImage: (user, id, message) => tx(user, async (c) => {
      const o = await locked(c, id);
      const ok = message === null || (await c.query(`select 1 from messages m join conversations v on v.tenant_id = m.tenant_id and v.id = m.conversation_id
        where m.id = $1 and v.lead_id = $2 and m.media->>'kind' = 'imagem' and m.media->>'state' = 'pronta'`, [message, o.lead_id])).rowCount;
      if (!ok) throw new Refused('Escolha uma imagem da conversa com este cliente');
      await c.query('update orders set image_id = $2 where id = $1', [id, message]);
      return { ok: true };
    }),
    // A produção vê a imagem do pedido sem ter acesso à conversa.
    image: (user, id) => tx(user, async (c) => {
      const { rows: [m] } = await c.query('select m.media from orders o join messages m on m.tenant_id = o.tenant_id and m.id = o.image_id where o.id = $1', [id]);
      if (!m) throw new Refused('Este pedido não tem imagem');
      return m.media;
    }),

    settings: (user) => tx(user, (c) => settingsOf(c, user.tenantId)),
    // O ganho desejado é pessoal: fica fora do histórico.
    setPricing: (user, d) => tx(user, async (c) => {
      if (d.fee + d.profit > 90) throw new Refused('Taxas e lucro, somados, podem ir até 90% do preço');
      await c.query('update tenants set settings = settings || $2 where id = $1', [user.tenantId, { pricing: d }]);
      return { ok: true };
    }),
    setSettings: (user, d) => tx(user, async (c) => {
      await c.query('update tenants set settings = settings || $2 where id = $1', [user.tenantId, { mode: d.mode, deposit: d.deposit }]);
      await c.query("insert into events (tenant_id, user_id, kind, detail) values ($1, $2, 'empresa', $3)", [user.tenantId, user.id, d]);
      return { ok: true };
    }),
  };
}
