import { Refused } from './inbox.js';
import { can } from './roles.js';

export const STOCKED = ['compra', 'estoque'];
const round = (n, d = 3) => Math.round((n + Number.EPSILON) * 10 ** d) / 10 ** d;
const unique = (ids) => new Set(ids).size === ids.length;

// Único lugar que muda saldo e custo médio. list: [{ item, qty, unitCost? }], qty negativa sai do estoque.
// O saldo pode ficar negativo: quem trabalha esquece de lançar compra, e travar a produção seria pior. A tela avisa.
export async function move(c, user, kind, list, { order = null, purchase = null } = {}) {
  const ids = [...new Set(list.map((m) => m.item))];
  // Sempre na mesma ordem, para duas mudanças simultâneas não se travarem.
  const { rows } = await c.query('select id, on_hand, cost from items where id = any($1) order by id for update', [ids]);
  const items = new Map(rows.map((r) => [r.id, r]));
  for (const m of list) {
    const i = items.get(m.item);
    if (!i) throw new Refused('Item não encontrado');
    if (!round(m.qty)) continue;
    const unitCost = m.unitCost ?? i.cost;
    if (m.qty > 0 && m.unitCost !== undefined)
      i.cost = round(i.on_hand > 0 ? (i.on_hand * i.cost + m.qty * unitCost) / (i.on_hand + m.qty) : unitCost, 4);
    i.on_hand = round(i.on_hand + m.qty);
    await c.query('insert into stock_moves (tenant_id, item_id, qty, kind, unit_cost, order_id, purchase_id, user_id) values ($1, $2, $3, $4, $5, $6, $7, $8)',
      [user.tenantId, m.item, round(m.qty), kind, round(unitCost, 4), order, purchase, user.id]);
  }
  for (const i of items.values()) await c.query('update items set on_hand = $2, cost = $3 where id = $1', [i.id, i.on_hand, i.cost]);
}

// Quanto falta, olhando os pedidos confirmados pelo prazo de envio. Quem posta antes usa o saldo antes.
export async function plan(c) {
  const { rows: items } = await c.query(`select i.id, i.name, i.unit, i.buy_unit, i.buy_factor, i.supply, i.on_hand, i.min_stock, i.active,
    (select coalesce(sum(l.qty), 0) from purchase_lines l join purchases p on p.tenant_id = l.tenant_id and p.id = l.purchase_id where l.item_id = i.id and p.status = 'pedida') as coming
    from items i where i.supply in ('compra','estoque')`);
  const { rows: needs } = await c.query(`select n.item_id, n.order_id, sum(n.qty) as qty, o.number, o.customer, o.ship_by from order_needs n
    join orders o on o.tenant_id = n.tenant_id and o.id = n.order_id
    where o.consumed_at is null and o.stage not in ('orcamento','sinal','cancelado')
    group by n.item_id, n.order_id, o.number, o.customer, o.ship_by order by o.ship_by nulls last, o.number`);
  const all = new Map(items.map((i) => [i.id, { ...i, left: i.on_hand, reserved: 0, orders: [] }]));
  const missing = new Map();
  for (const n of needs) {
    const i = all.get(n.item_id);
    if (!i) continue;
    i.reserved = round(i.reserved + n.qty);
    i.orders.push({ id: n.order_id, number: n.number, customer: n.customer, ship_by: n.ship_by, qty: n.qty });
    i.left = round(i.left - n.qty);
    if (i.left < 0) missing.set(n.order_id, [...(missing.get(n.order_id) ?? []), i.name]);
  }
  const short = (i) => Math.max(0, round(i.reserved + (i.active ? i.min_stock : 0) - i.on_hand - i.coming));
  // O que falta produzir para o estoque também pede insumos.
  const make = [...all.values()].filter((i) => i.supply === 'estoque' && short(i) > 0).map((i) => ({ ...i, qty: short(i) }));
  if (make.length) {
    const { rows: parts } = await c.query('select item_id, part_id, qty from item_parts where item_id = any($1)', [make.map((i) => i.id)]);
    for (const p of parts) {
      const part = all.get(p.part_id), m = make.find((x) => x.id === p.item_id);
      if (part?.supply === 'compra') { part.reserved = round(part.reserved + p.qty * m.qty); part.making = [...(part.making ?? []), m.name]; }
    }
  }
  const buy = [...all.values()].filter((i) => i.supply === 'compra' && short(i) > 0).map((i) => ({ ...i, qty: short(i) }));
  const first = (i) => i.orders[0]?.ship_by ?? '9999';
  const sorted = (list) => list.sort((a, b) => first(a).localeCompare(first(b)) || a.name.localeCompare(b.name));
  return { items: all, missing, buy: sorted(buy), make: sorted(make) };
}

export function createStock(db) {
  const tx = (user, fn) => db.tenant(user.tenantId, fn);
  async function checkParts(c, parts, self) {
    if (!unique(parts.map((p) => p.item))) throw new Refused('O mesmo insumo aparece duas vezes');
    if (parts.some((p) => p.item === self)) throw new Refused('Um produto não pode ser feito dele mesmo');
    const { rows } = await c.query("select id from items where id = any($1) and active and supply in ('compra','estoque')", [parts.map((p) => p.item)]);
    if (rows.length !== parts.length) throw new Refused('Escolha insumos que têm estoque');
  }
  async function save(c, user, id, d) {
    const name = d.name.trim(), unit = d.unit.trim();
    if (!name || !unit) throw new Refused('Preencha o nome e a unidade');
    const makes = ['estoque', 'encomenda'].includes(d.supply), sells = d.supply === 'compra' ? d.sells : true;
    // A composição sai do estoque ao produzir; a opção escolhida, só com o pedido. Por isso qualquer item vendido pode ter opções.
    const parts = makes ? d.parts ?? [] : [], options = sells ? d.options ?? [] : [];
    for (const o of options) { o.grp = o.grp.trim(); o.name = o.name.trim(); if (!o.grp || !o.name) throw new Refused('Dê um nome a cada opção'); }
    if (!unique(options.map((o) => `${o.grp}\n${o.name}`))) throw new Refused('Há duas opções iguais');
    if (!unique(options.filter((o) => o.standard).map((o) => o.grp))) throw new Refused('Cada grupo de opções tem um só padrão');
    await checkParts(c, parts, id);
    for (const o of options) await checkParts(c, o.parts, id);
    const stocked = STOCKED.includes(d.supply);
    const buyUnit = d.supply === 'compra' ? d.buyUnit?.trim() || null : null;
    const values = [name, unit, buyUnit, buyUnit ? d.buyFactor ?? 1 : 1, d.supply, sells, stocked ? d.minStock ?? 0 : 0];
    try {
      if (id) {
        const { rows: [old] } = await c.query('select unit, supply, on_hand from items where id = $1 and active for update', [id]);
        if (!old) throw new Refused('Item não encontrado');
        // Trocar g por kg mudaria o sentido do saldo e das composições.
        const used = (await c.query('select 1 from stock_moves where item_id = $1 union all select 1 from item_parts where part_id = $1 union all select 1 from option_parts where part_id = $1 union all select 1 from order_needs where item_id = $1 limit 1', [id])).rowCount;
        if (used && (old.unit !== unit || (STOCKED.includes(old.supply) && !stocked))) throw new Refused('Este item já foi usado. Para mudar a unidade ou o tipo, cadastre outro.');
        await c.query('update items set name = $2, unit = $3, buy_unit = $4, buy_factor = $5, supply = $6, sells = $7, min_stock = $8 where id = $1', [id, ...values]);
      } else ({ rows: [{ id }] } = await c.query(
        'insert into items (tenant_id, name, unit, buy_unit, buy_factor, supply, sells, min_stock) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id', [user.tenantId, ...values]));
    } catch (e) {
      if (e.code === '23505') throw new Refused('Já existe um item com esse nome');
      throw e;
    }
    await c.query('update items set minutes = $2 where id = $1', [id, d.minutes ?? null]);
    if (!sells || d.supply === 'servico') await c.query('update items set ncm = null where id = $1', [id]);
    else if (d.ncm !== undefined) await c.query('update items set ncm = $2 where id = $1', [id, d.ncm || null]);
    // Custo de quem já tinha o item antes do CRM. Depois da primeira compra, ele sai das compras.
    if (d.supply === 'compra' && d.cost !== undefined) await c.query("update items set cost = $2 where id = $1 and not exists (select 1 from stock_moves where item_id = $1 and kind = 'compra')", [id, d.cost]);
    // Quem não vê valores não os altera, nem por engano.
    const money = can(user.role, 'valores');
    if (money) await c.query('update items set price = $2 where id = $1', [id, d.price ?? null]);
    const old = new Map((await c.query('select grp, name, price_add from item_options where item_id = $1', [id])).rows.map((o) => [`${o.grp}\n${o.name}`, o.price_add]));
    await c.query('delete from item_parts where item_id = $1', [id]);
    await c.query('delete from item_options where item_id = $1', [id]);
    for (const p of parts) await c.query('insert into item_parts values ($1, $2, $3, $4)', [user.tenantId, id, p.item, p.qty]);
    for (const o of options) {
      const { rows: [r] } = await c.query('insert into item_options (tenant_id, item_id, grp, name, standard, price_add) values ($1, $2, $3, $4, $5, $6) returning id',
        [user.tenantId, id, o.grp, o.name, !!o.standard, money ? o.priceAdd ?? 0 : old.get(`${o.grp}\n${o.name}`) ?? 0]);
      for (const p of o.parts) await c.query('insert into option_parts values ($1, $2, $3, $4)', [user.tenantId, r.id, p.item, p.qty]);
    }
    return { id };
  }

  return {
    list: (user) => tx(user, async (c) => {
      const { rows } = await c.query(`select i.id, i.name, i.unit, i.buy_unit, i.buy_factor, i.supply, i.sells, i.price, i.min_stock, i.on_hand, i.cost, i.minutes, i.ncm,
        exists(select 1 from stock_moves m where m.item_id = i.id and m.kind = 'compra') as bought,
        (select coalesce(json_agg(json_build_object('item', p.part_id, 'qty', p.qty)), '[]') from item_parts p where p.item_id = i.id) as parts,
        (select coalesce(json_agg(json_build_object('id', o.id, 'grp', o.grp, 'name', o.name, 'standard', o.standard, 'priceAdd', o.price_add,
          'parts', (select coalesce(json_agg(json_build_object('item', q.part_id, 'qty', q.qty)), '[]') from option_parts q where q.option_id = o.id)) order by o.grp, o.standard desc, o.name), '[]') from item_options o where o.item_id = i.id) as options
        from items i where i.active order by lower(i.name)`);
      const { items } = await plan(c);
      const money = can(user.role, 'valores'), stock = can(user.role, 'estoque');
      return rows.map((r) => {
        const { price, cost, ...rest } = r;
        if (!money) for (const o of rest.options) delete o.priceAdd;
        const p = items.get(r.id);
        return { ...rest, ...(p && { reserved: p.reserved, coming: p.coming }), ...(money && { price }), ...(stock && { cost }) };
      });
    }),
    create: (user, d) => tx(user, (c) => save(c, user, null, d)),
    update: (user, id, d) => tx(user, (c) => save(c, user, id, d)),

    setPrice: (user, id, price) => tx(user, async (c) => {
      const { rowCount } = await c.query('update items set price = $2 where id = $1 and active and sells', [id, price]);
      if (!rowCount) throw new Refused('Item não encontrado');
      return { ok: true };
    }),

    archive: (user, id) => tx(user, async (c) => {
      const { rows: [i] } = await c.query('select on_hand from items where id = $1 and active for update', [id]);
      if (!i) throw new Refused('Item não encontrado');
      if (i.on_hand) throw new Refused('Ainda há saldo. Corrija a contagem para zero antes de tirar do cadastro.');
      const { rows: [u] } = await c.query(`select i.name from item_parts p join items i on i.tenant_id = p.tenant_id and i.id = p.item_id where p.part_id = $1 and i.active
        union all select i.name from option_parts q join item_options o on o.tenant_id = q.tenant_id and o.id = q.option_id join items i on i.tenant_id = o.tenant_id and i.id = o.item_id where q.part_id = $1 and i.active limit 1`, [id]);
      if (u) throw new Refused(`Este item faz parte de ${u.name}`);
      const open = await c.query(`select 1 from order_needs n join orders o on o.tenant_id = n.tenant_id and o.id = n.order_id where n.item_id = $1 and o.consumed_at is null and o.stage <> 'cancelado'
        union all select 1 from purchase_lines l join purchases p on p.tenant_id = l.tenant_id and p.id = l.purchase_id where l.item_id = $1 and p.status = 'pedida' limit 1`, [id]);
      if (open.rowCount) throw new Refused('Há orçamento, pedido ou compra em aberto com este item');
      await c.query('update items set active = false where id = $1', [id]);
      return { ok: true };
    }),

    // Contagem: a pessoa diz quanto há, e o CRM calcula a diferença.
    count: (user, id, qty) => tx(user, async (c) => {
      const { rows: [i] } = await c.query("select on_hand from items where id = $1 and active and supply in ('compra','estoque') for update", [id]);
      if (!i) throw new Refused('Este item não tem estoque');
      await move(c, user, 'contagem', [{ item: id, qty: qty - i.on_hand }]);
      return { ok: true };
    }),

    produce: (user, id, qty) => tx(user, async (c) => {
      const { rows: [i] } = await c.query("select id from items where id = $1 and active and supply = 'estoque'", [id]);
      if (!i) throw new Refused('Este item não é produzido para o estoque');
      const { rows: parts } = await c.query('select p.part_id, p.qty, i.cost from item_parts p join items i on i.tenant_id = p.tenant_id and i.id = p.part_id where p.item_id = $1', [id]);
      await move(c, user, 'consumo', parts.map((p) => ({ item: p.part_id, qty: -p.qty * qty })));
      await move(c, user, 'producao', [{ item: id, qty, unitCost: parts.reduce((n, p) => n + p.qty * p.cost, 0) }]);
      return { ok: true };
    }),

    history: (user, id) => tx(user, async (c) => (await c.query(
      `select m.id, m.qty, m.kind, m.created_at, u.name as user, o.number as order, p.supplier from stock_moves m
       join users u on u.tenant_id = m.tenant_id and u.id = m.user_id
       left join orders o on o.tenant_id = m.tenant_id and o.id = m.order_id
       left join purchases p on p.tenant_id = m.tenant_id and p.id = m.purchase_id
       where m.item_id = $1 order by m.id desc limit 50`, [id])).rows),

    shopping: (user) => tx(user, async (c) => {
      const { buy, make } = await plan(c);
      const pick = ({ id, name, unit, buy_unit, buy_factor, qty, on_hand, min_stock, orders, making }) => ({ id, name, unit, buy_unit, buy_factor, qty, on_hand, min_stock, orders, making });
      const { rows: purchases } = await c.query(`select p.id, p.supplier, p.status, p.expected_on, p.freight, p.total, p.created_at, p.received_at, u.name as user,
        (select json_agg(json_build_object('item', l.item_id, 'name', i.name, 'unit', i.unit, 'qty', l.qty, 'amount', l.amount) order by i.name) from purchase_lines l join items i on i.tenant_id = l.tenant_id and i.id = l.item_id where l.purchase_id = p.id) as lines
        from purchases p join users u on u.tenant_id = p.tenant_id and u.id = p.user_id where p.status <> 'cancelada' order by p.status, p.created_at desc limit 60`);
      return { buy: buy.map(pick), make: make.map(pick), purchases };
    }),

    buy: (user, d) => tx(user, async (c) => {
      if (!unique(d.lines.map((l) => l.item))) throw new Refused('O mesmo item aparece duas vezes');
      const { rows } = await c.query("select id from items where id = any($1) and active and supply = 'compra'", [d.lines.map((l) => l.item)]);
      if (rows.length !== d.lines.length) throw new Refused('Escolha itens que são comprados');
      const freight = d.freight ?? 0;
      const { rows: [p] } = await c.query('insert into purchases (tenant_id, supplier, expected_on, freight, total, user_id, due_on, paid_on) values ($1, $2, $3, $4, $5, $6, $7, case when $8 then (now() at time zone \'America/Sao_Paulo\')::date end) returning id',
        [user.tenantId, d.supplier?.trim() ?? '', d.expectedOn || null, freight, round(freight + d.lines.reduce((n, l) => n + l.amount, 0), 2), user.id, d.paid === false ? d.dueOn || null : null, d.paid !== false]);
      for (const l of d.lines) await c.query('insert into purchase_lines values ($1, $2, $3, $4, $5)', [user.tenantId, p.id, l.item, l.qty, l.amount]);
      if (d.received) await receive(c, user, p.id);
      return { id: p.id };
    }),
    receive: (user, id) => tx(user, async (c) => { await receive(c, user, id); return { ok: true }; }),
    cancel: (user, id) => tx(user, async (c) => {
      const { rowCount } = await c.query("update purchases set status = 'cancelada' where id = $1 and status = 'pedida'", [id]);
      if (!rowCount) throw new Refused('Esta compra já foi recebida ou cancelada');
      return { ok: true };
    }),
  };

  async function receive(c, user, id) {
    const { rows: [p] } = await c.query("update purchases set status = 'recebida', received_at = now() where id = $1 and status = 'pedida' returning freight", [id]);
    if (!p) throw new Refused('Esta compra já foi recebida ou cancelada');
    const { rows: lines } = await c.query('select item_id, qty, amount from purchase_lines where purchase_id = $1', [id]);
    const goods = lines.reduce((n, l) => n + l.amount, 0);
    // O frete entra no custo na proporção do valor de cada linha.
    await move(c, user, 'compra', lines.map((l) => ({ item: l.item_id, qty: l.qty,
      unitCost: (l.amount + p.freight * (goods ? l.amount / goods : 1 / lines.length)) / l.qty })), { purchase: id });
  }
}
