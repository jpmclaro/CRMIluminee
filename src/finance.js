import { Refused } from './inbox.js';
import { yearly } from './revenue.js';

// O mês vira à meia-noite de Brasília, não à do servidor.
const ZONE = "'America/Sao_Paulo'";
export const TODAY = `(now() at time zone ${ZONE})::date`;
// Todo dinheiro que entrou ou saiu. Pagamentos e compras têm as próprias tabelas; o resto é lançamento.
export const MOVES = `
  select 'pedido' as source, p.id, p.order_id as ref, null::uuid as entry, 'entrada' as kind, 'Pedido nº ' || o.number || ', ' || o.customer as description, o.customer as who, p.amount, (p.created_at at time zone ${ZONE})::date as on_date, p.created_at, p.user_id, p.bank_line, p.off_bank
    from payments p join orders o on o.tenant_id = p.tenant_id and o.id = p.order_id where p.voided_at is null
  union all
  select 'compra', p.id, p.id, null, 'saida', 'Compra' || case when p.supplier = '' then '' else ', ' || p.supplier end, p.supplier, p.total, p.paid_on, p.created_at, p.user_id, p.bank_line, p.off_bank
    from purchases p where p.status <> 'cancelada' and p.paid_on is not null and p.total > 0
  union all
  select 'lancamento', e.id, null, e.id, e.kind, e.description, null, e.amount, e.paid_on, e.created_at, e.user_id, e.bank_line, e.off_bank from entries e where e.voided_at is null and e.paid_on is not null`;
const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export function createFinance(db) {
  const tx = (user, fn) => db.tenant(user.tenantId, fn);
  const add = (c, user, d, paidOn, line = null) => c.query('insert into entries (tenant_id, kind, description, amount, due_on, paid_on, monthly, user_id, bank_line, from_bank) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9::uuid is not null)',
    [user.tenantId, d.kind, d.description, d.amount, d.due_on, paidOn, d.monthly, user.id, line]);
  // Vencimento no dia 31 vai para o último dia do mês seguinte.
  const next = async (c, user, d) => {
    const { rows: [r] } = await c.query("select ($1::date + interval '1 month')::date as due_on", [d.due_on]);
    await add(c, user, { ...d, due_on: r.due_on }, null);
  };
  const open = async (c, { waiting = false } = {}) => {
    // Pedido que ainda espera o sinal não é dinheiro certo: fica fora do que falta receber.
    const { rows: orders } = await c.query(`select * from (select o.id, o.number, o.customer, o.ship_by, o.total - coalesce((select sum(amount) from payments p where p.tenant_id = o.tenant_id and p.order_id = o.id and p.voided_at is null), 0) as amount
      from orders o where o.stage not in ('orcamento','cancelado') and (o.stage <> 'sinal' or $1)) x where amount > 0 order by ship_by nulls last, number`, [waiting]);
    const { rows: bills } = await c.query(`select e.id, 'lancamento' as source, e.kind, e.description, e.amount, e.due_on, e.monthly, e.due_on < ${TODAY} as late from entries e where e.voided_at is null and e.paid_on is null
      union all select p.id, 'compra', 'saida', 'Compra' || case when p.supplier = '' then '' else ', ' || p.supplier end, p.total, p.due_on, false, coalesce(p.due_on < ${TODAY}, false)
      from purchases p where p.status <> 'cancelada' and p.paid_on is null and p.total > 0 order by due_on nulls last, description`);
    return { orders, bills };
  };
  // on vazio: hoje.
  const settleEntry = async (c, user, id, on = null) => {
    const { rows: [e] } = await c.query(`update entries set paid_on = coalesce($2::date, ${TODAY}) where id = $1 and paid_on is null and voided_at is null returning *`, [id, on]);
    if (!e) throw new Refused('Este lançamento já foi pago ou estornado');
    if (e.monthly) await next(c, user, e);
    return e;
  };
  const settlePurchase = async (c, user, id, on = null) => {
    const { rows: [p] } = await c.query(`update purchases set paid_on = coalesce($2::date, ${TODAY}) where id = $1 and paid_on is null and status <> 'cancelada' returning total as amount, 'saida' as kind`, [id, on]);
    if (!p) throw new Refused('Esta compra já foi paga ou cancelada');
    return p;
  };

  return {
    // Usados pela conta corrente, dentro da transação dela.
    open, settleEntry, settlePurchase, record: add,
    month: (user, month) => tx(user, async (c) => {
      const { rows: [{ start }] } = await c.query(`select to_char(coalesce($1::date, date_trunc('month', ${TODAY})), 'YYYY-MM-01')::date as start`, [month ? `${month}-01` : null]);
      // Regime de caixa: conta o dia em que o dinheiro entrou ou saiu.
      const { rows: list } = await c.query(`
        with m as (${MOVES})
        select m.source, m.ref, m.entry, m.kind, m.description, m.amount, m.on_date, u.name as user from m join users u on u.id = m.user_id
        where m.on_date >= $1::date and m.on_date < $1::date + interval '1 month' order by m.on_date desc, m.created_at desc`, [start]);
      const { orders, bills } = await open(c);
      // Venda: o total do pedido, com frete, no mês em que foi enviado. Sem nota fiscal no CRM, o envio é a data mais próxima dela.
      const SENT = `(o.sent_at at time zone ${ZONE})::date`;
      const { rows: sales } = await c.query(`select o.id, o.number, o.customer, o.company, o.total as amount, ${SENT} as on_date from orders o
        where o.stage = 'enviado' and o.total > 0 and ${SENT} >= $1::date and ${SENT} < $1::date + interval '1 month' order by o.sent_at desc`, [start]);
      const { rows: [y] } = await c.query(`select
        (select coalesce(sum(o.total), 0) from orders o where o.stage = 'enviado' and date_trunc('year', ${SENT}) = date_trunc('year', $1::date)) as sold,
        (select coalesce(sum(p.amount), 0) from payments p where p.voided_at is null and date_trunc('year', (p.created_at at time zone ${ZONE})::date) = date_trunc('year', $1::date)) as received,
        (select coalesce(sum(e.amount), 0) from entries e where e.kind = 'entrada' and e.voided_at is null and date_trunc('year', e.paid_on) = date_trunc('year', $1::date)) as others,
        (select coalesce(sum(p.amount), 0) from payments p join orders o on o.tenant_id = p.tenant_id and o.id = p.order_id where p.voided_at is null and o.stage not in ('enviado','cancelado')) as ahead,
        (select settings->'tax' from tenants where id = $2) as tax`, [start, user.tenantId]);
      const of = (company) => cents(sales.filter((s) => company === undefined || s.company === company).reduce((n, s) => n + s.amount, 0));
      const sum = (kind, source) => cents(list.filter((m) => m.kind === kind && (!source || m.source === source)).reduce((n, m) => n + m.amount, 0));
      const received = sum('entrada'), spent = sum('saida'), drawn = sum('retirada');
      return { month: start.slice(0, 7), received, spent, left: cents(received - spent), drawn, stayed: cents(received - spent - drawn), purchases: sum('saida', 'compra'), list, orders,
        sales: { total: of(), person: of(false), company: of(true), unknown: of(null), ahead: y.ahead, list: sales },
        year: { ...yearly(y.tax, Number(start.slice(0, 4)), y), others: y.others },
        incoming: bills.filter((b) => b.kind === 'entrada'), bills: bills.filter((b) => b.kind !== 'entrada') };
    }),

    add: (user, d) => tx(user, async (c) => {
      const description = d.description.trim();
      if (!description) throw new Refused('Descreva o lançamento');
      const { rows: [{ future }] } = await c.query(`select $1::date > ${TODAY} as future`, [d.on]);
      if (d.paid && future) throw new Refused('A data do que já foi pago ou recebido não pode ser no futuro');
      const e = { kind: d.kind, description, amount: d.amount, due_on: d.on, monthly: d.monthly };
      await add(c, user, e, d.paid ? d.on : null);
      if (d.paid && d.monthly) await next(c, user, e);
      return { ok: true };
    }),
    pay: (user, id) => tx(user, async (c) => { await settleEntry(c, user, id); return { ok: true }; }),
    // Serve ao lançamento errado e à conta que deixou de existir. A de cada mês para de se repetir.
    undo: (user, id) => tx(user, async (c) => {
      const { rowCount } = await c.query('update entries set voided_at = now(), voided_by = $2 where id = $1 and voided_at is null', [id, user.id]);
      if (!rowCount) throw new Refused('Lançamento não encontrado');
      return { ok: true };
    }),
    payPurchase: (user, id) => tx(user, async (c) => { await settlePurchase(c, user, id); return { ok: true }; }),
  };
}
