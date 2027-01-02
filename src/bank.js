import { MOVES, TODAY } from './finance.js';
import { Refused } from './inbox.js';
import { fold as plain, parseOfx } from './ofx.js';

const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const shift = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const gap = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
const signed = (m) => (m.kind === 'entrada' ? m.amount : -m.amount);
// O primeiro nome do cliente ou do fornecedor aparece no extrato.
const named = (who, memo) => { const first = plain(who ?? '').split(/[^a-z0-9]+/).find((w) => w.length > 2); return !!first && plain(memo).split(/[^a-z0-9]+/).includes(first); };
// Dinheiro que só muda de lugar: aplicação, resgate e as contas que rendem de cada banco. O rendimento é entrada.
const OWN = /^(?!.*\brend(imento)?s?\b(?! facil)).*(\b(rdb|cdb|rdc|lci|lca|poupanca|aplic|aplicacao)\b|caixinha|cofrinho|porquinho|rende facil|invest facil|contamax|\bresgate\b(?! de emprestimo))/;
// O arquivo lista todos os lançamentos dos dias que cobre. Por isso basta contar: o que passa do que já existe
// com a mesma data e valor é novo, mesmo que o banco mude o identificador ou o texto de um arquivo para outro.
function fresh(lines, known) {
  const key = (l) => `${l.on}|${l.amount}`, groups = Map.groupBy(known, key), out = [];
  for (const [k, group] of Map.groupBy(lines, key)) {
    const old = [...(groups.get(k) ?? [])];
    let rest = group;
    for (const same of [(a, b) => a.memo === b.memo && a.fitid === b.fitid, (a, b) => a.memo === b.memo, (a, b) => a.fitid && a.fitid === b.fitid, () => true])
      rest = rest.filter((l) => { const i = old.findIndex((o) => same(l, o)); if (i >= 0) old.splice(i, 1); return i < 0; });
    out.push(...rest);
  }
  return out;
}
const TABLE = { pedido: 'payments', compra: 'purchases', lancamento: 'entries' };
const DAYS = 5;

export function createBank(db, { orders, finance }) {
  const tx = (user, fn) => db.tenant(user.tenantId, async (c) => {
    // Duas pessoas conferindo ao mesmo tempo não usam o mesmo movimento em duas linhas.
    await c.query("select pg_advisory_xact_lock(hashtextextended($1, 2))", [user.tenantId]);
    return fn(c);
  });
  const load = async (c) => {
    const { rows: [account] } = await c.query('select opening_on, opening from bank_accounts');
    if (!account) return null;
    const { rows: statements } = await c.query('select id, account, starts_on, ends_on, balance, balance_on, created_at from bank_statements order by starts_on, ends_on');
    const { rows: lines } = await c.query('select id, on_date, amount, memo, transfer from bank_lines where on_date > $1 order by on_date desc, seq', [account.opening_on]);
    const { rows: moves } = await c.query(`with m as (${MOVES}) select id, source, ref, kind, description, who, amount, on_date, bank_line, off_bank from m order by on_date desc, created_at desc`);
    const by = Map.groupBy(moves.filter((m) => m.bank_line), (m) => m.bank_line);
    for (const l of lines) l.moves = by.get(l.id) ?? [];
    return { account, statements, lines, pending: lines.filter((l) => !l.transfer && !l.moves.length), free: moves.filter((m) => !m.bank_line && !m.off_bank), moves };
  };
  const link = async (c, source, id, line) => {
    const { rowCount } = await c.query(`update ${TABLE[source]} set bank_line = $2, off_bank = false where id = $1 and bank_line is null`, [id, line]);
    if (!rowCount) throw new Refused('Este movimento já foi conferido com outra linha');
  };
  // Só liga sozinho quando não há dúvida: um par único de mesmo valor em dias próximos, ou o nome no extrato.
  const match = async (c) => {
    const s = await load(c), free = [...s.free];
    let n = 0;
    for (const l of [...s.pending].reverse()) {
      const near = free.filter((m) => signed(m) === l.amount && gap(m.on_date, l.on_date) <= DAYS), hit = near.filter((m) => named(m.who, l.memo));
      const alone = near.length === 1 && s.pending.filter((o) => o.amount === l.amount && gap(near[0].on_date, o.on_date) <= DAYS).length === 1;
      const m = hit.length === 1 ? hit[0] : alone ? near[0] : null;
      if (!m) continue;
      await link(c, m.source, m.id, l.id);
      free.splice(free.indexOf(m), 1);
      n++;
    }
    return n;
  };
  const lineOf = async (c, id) => {
    const l = (await load(c))?.lines.find((x) => x.id === id);
    if (!l) throw new Refused('Linha do extrato não encontrada');
    return l;
  };

  // O que cada linha pode ser, do mais provável para o menos. first: vale oferecer como resposta pronta.
  const choices = (l, free, due, bills) => {
    const out = [], size = Math.abs(l.amount), kind = l.amount > 0 ? ['entrada'] : ['saida', 'retirada'];
    const near = free.filter((m) => kind.includes(m.kind) && gap(m.on_date, l.on_date) <= 15).sort((a, b) => named(b.who, l.memo) - named(a.who, l.memo) || gap(a.on_date, l.on_date) - gap(b.on_date, l.on_date));
    for (const m of near.filter((x) => x.amount === size)) out.push({ as: 'movimento', source: m.source, ref: m.id, label: m.description, first: true });
    if (l.amount < 0) for (const b of bills.filter((x) => x.kind !== 'entrada' && x.amount === size)) out.push({ as: 'pagar', source: b.source, ref: b.id, label: `Pagar: ${b.description}`, first: true });
    else {
      for (const b of bills.filter((x) => x.kind === 'entrada' && x.amount === size)) out.push({ as: 'pagar', source: b.source, ref: b.id, label: `Recebi: ${b.description}`, first: true });
      const open = due.filter((o) => o.amount >= size).map((o) => ({ ...o, hit: named(o.customer, l.memo), same: o.amount === size }));
      const alone = open.filter((o) => o.same).length === 1;
      const add = (o) => out.push({ as: 'pedido', ref: o.id, label: `Pedido nº ${o.number}, ${o.customer}`, left: o.amount, first: o.hit || (o.same && alone) });
      open.sort((a, b) => b.same - a.same || a.number - b.number);
      open.filter((o) => o.hit).forEach(add);
      // Maquininha e link de pagamento depositam com a taxa descontada.
      for (const m of near.filter((x) => x.amount > size && x.amount - size <= x.amount * 0.2)) out.push({ as: 'movimento', source: m.source, ref: m.id, label: m.description, fee: cents(m.amount - size) });
      open.filter((o) => !o.hit).forEach(add);
    }
    if (OWN.test(plain(l.memo))) out.unshift({ as: 'conta', label: 'Só mudou de lugar', first: true });
    return out;
  };

  return {
    get: (user) => tx(user, async (c) => {
      const s = await load(c);
      if (!s) return { account: null };
      const { account, statements, lines, pending, free } = s, { orders: due, bills } = await finance.open(c, { waiting: true });
      // Até onde o extrato vai, o saldo é o do banco. Depois, soma o que o CRM já sabe.
      const gaps = [];
      let until = account.opening_on;
      for (const t of statements) {
        if (t.starts_on > shift(until, 1)) gaps.push({ from: shift(until, 1), to: shift(t.starts_on, -1) });
        if (t.ends_on > until) until = t.ends_on;
      }
      const upTo = (d) => cents(account.opening + lines.filter((l) => l.on_date <= d).reduce((n, l) => n + l.amount, 0));
      const after = free.filter((m) => m.on_date > until), missing = free.filter((m) => m.on_date > account.opening_on && m.on_date <= until);
      const bank = upTo(until), told = statements.filter((t) => t.balance !== null).sort((a, b) => a.balance_on.localeCompare(b.balance_on)).at(-1);
      const diff = told && told.balance_on >= account.opening_on ? cents(told.balance - upTo(told.balance_on)) : 0;
      // Há banco que começa o arquivo no primeiro lançamento. Se o saldo fecha, não falta nada.
      if (told && !diff && gaps.length && told.balance_on >= gaps.at(-1).to) gaps.length = 0;
      const last = [...statements].sort((a, b) => a.created_at - b.created_at).at(-1);
      return { account, until, bank, balance: cents(bank + after.reduce((n, m) => n + signed(m), 0)), gaps, imported: statements.length, last: last && { from: last.starts_on, to: last.ends_on },
        diff: !diff ? null : { amount: diff, told: told.balance, on: told.balance_on },
        pending: pending.map(({ moves, transfer, ...l }) => ({ ...l, choices: choices(l, free, due, bills) })),
        missing, after, checked: lines.filter((l) => l.transfer || l.moves.length), off: s.moves.filter((m) => m.off_bank && m.on_date > account.opening_on) };
    }),

    start: (user, { on, balance }) => tx(user, async (c) => {
      const { rows: [{ future }] } = await c.query(`select $1::date > ${TODAY} as future`, [on]);
      if (future) throw new Refused('A data do saldo não pode ser no futuro');
      await c.query('insert into bank_accounts (tenant_id, opening_on, opening) values ($1, $2, $3) on conflict (tenant_id) do update set opening_on = $2, opening = $3', [user.tenantId, on, balance]);
      return { ok: true };
    }),

    // said: o saldo que a pessoa confirmou, pedido só no primeiro arquivo, porque nem todo banco informa o certo.
    import: (user, bytes, said) => tx(user, async (c) => {
      const f = parseOfx(bytes), { rows: [{ today }] } = await c.query(`select ${TODAY} as today`);
      if (f.starts > today) throw new Refused('O extrato é de uma data futura');
      const lines = f.lines.filter((l) => l.on <= today), lastLine = lines.map((l) => l.on).sort().at(-1);
      // O mês em andamento vem com a data final no futuro, e o dia de hoje ainda pode mudar.
      let ends = [f.ends, today].sort()[0];
      if (ends === today && lastLine !== today && f.starts < today) ends = shift(today, -1);
      // Saldo de outro dia que não o fim do período não serve para conferir.
      const told = f.balance !== null && f.balanceOn && (gap(f.balanceOn, f.ends) <= 1 || (f.ends >= today && f.balanceOn >= ends));
      const { rows: [account] } = await c.query('select opening_on, opening from bank_accounts');
      if (!account && said === undefined) return { confirm: { on: ends, balance: told ? f.balance : null } };
      const balance = said !== undefined && !account ? said : told ? f.balance : null;
      const balanceOn = balance === null ? null : !account ? ends : [f.balanceOn, ends].sort()[0];
      const { rows: [before] } = await c.query("select account from bank_statements where account <> '' limit 1");
      if (before && f.account && before.account !== f.account) throw new Refused('Este extrato é de outra conta. O CRM acompanha uma conta só.');
      const opening = shift(f.starts, -1), sum = (until) => lines.filter((l) => l.on <= until).reduce((n, l) => n + l.amount, 0);
      if (!account) await c.query('insert into bank_accounts (tenant_id, opening_on, opening) values ($1, $2, $3)', [user.tenantId, opening, cents(balance - sum(balanceOn))]);
      else if (opening < account.opening_on) {
        if (ends < account.opening_on) throw new Refused('Este extrato é antigo demais: falta o período entre ele e o que já está no CRM. Exporte um que chegue até lá.');
        await c.query('update bank_accounts set opening_on = $1, opening = $2', [opening, cents(account.opening - sum(account.opening_on))]);
      }
      const { rows: known } = await c.query('select fitid, on_date as "on", amount, memo from bank_lines where on_date between $1 and $2', [f.starts, ends]);
      const { rows: [{ id }] } = await c.query('insert into bank_statements (tenant_id, account, starts_on, ends_on, balance, balance_on, user_id) values ($1, $2, $3, $4, $5, $6, $7) returning id',
        [user.tenantId, f.account, f.starts, ends, balance, balanceOn, user.id]);
      const { rowCount: added } = await c.query(`insert into bank_lines (tenant_id, statement_id, fitid, on_date, amount, memo)
        select $1, $2, x.fitid, x."on", x.amount, x.memo from jsonb_to_recordset($3) as x(fitid text, "on" date, amount numeric, memo text)`, [user.tenantId, id, JSON.stringify(fresh(lines, known))]);
      return { added, matched: await match(c) };
    }),

    // Para o arquivo errado. O que já foi lançado a partir dele continua no Financeiro.
    undoImport: (user) => tx(user, async (c) => {
      const { rowCount } = await c.query('delete from bank_statements where id = (select id from bank_statements order by created_at desc limit 1)');
      if (!rowCount) throw new Refused('Nenhum extrato para desfazer');
      await c.query('delete from bank_accounts where not exists (select 1 from bank_statements)');
      return { ok: true };
    }),

    settle: (user, id, d) => tx(user, async (c) => {
      const l = await lineOf(c, id), size = Math.abs(l.amount), into = l.amount > 0;
      if (l.transfer || l.moves.length) throw new Refused('Esta linha já foi conferida');
      const put = (kind, description, amount) => finance.record(c, user, { kind, description: description.slice(0, 120), amount, due_on: l.on_date, monthly: false }, l.on_date, l.id);
      if (d.as === 'conta') await c.query('update bank_lines set transfer = true where id = $1', [id]);
      else if (['saida', 'retirada', 'entrada'].includes(d.as)) {
        if (into !== (d.as === 'entrada')) throw new Refused(into ? 'Este valor entrou na conta' : 'Este valor saiu da conta');
        await put(d.as, l.memo, size);
      } else if (!d.ref) throw new Refused('Escolha o que é');
      else if (d.as === 'pedido') {
        if (!into) throw new Refused('Este valor saiu da conta');
        await orders.receive(c, user, d.ref, size, { on: l.on_date, line: id });
      } else if (d.as === 'pagar') {
        const paid = await (d.source === 'compra' ? finance.settlePurchase : finance.settleEntry)(c, user, d.ref, l.on_date);
        if (paid.amount !== size || (paid.kind === 'entrada') !== into) throw new Refused('O valor não é o mesmo do extrato');
        await link(c, d.source === 'compra' ? 'compra' : 'lancamento', d.ref, id);
      } else {
        const m = (await load(c)).free.find((x) => x.id === d.ref && x.source === d.source), fee = m && cents(m.amount - size);
        if (!m || (m.kind === 'entrada') !== into) throw new Refused('Movimento não encontrado');
        if (fee < 0 || (fee > 0 && (!into || fee > m.amount * 0.2))) throw new Refused('O valor não é o mesmo do extrato');
        await link(c, m.source, m.id, id);
        if (fee > 0) await put('saida', `Taxa: ${m.description}`, fee);
      }
      return { ok: true };
    }),
    unsettle: (user, id) => tx(user, async (c) => {
      await lineOf(c, id);
      await c.query('update bank_lines set transfer = false where id = $1', [id]);
      const { rows } = await c.query('select id, order_id from payments where bank_line = $1 and from_bank and voided_at is null', [id]);
      for (const p of rows) await orders.giveBack(c, user, p.order_id, p.id);
      await c.query('update entries set voided_at = now(), voided_by = $2 where bank_line = $1 and from_bank and voided_at is null', [id, user.id]);
      for (const t of Object.values(TABLE)) await c.query(`update ${t} set bank_line = null where bank_line = $1`, [id]);
      return { ok: true };
    }),
    setOff: (user, { source, ref, off }) => tx(user, async (c) => {
      const { rowCount } = await c.query(`update ${TABLE[source]} set off_bank = $2 where id = $1 and bank_line is null`, [ref, off]);
      if (!rowCount) throw new Refused('Movimento não encontrado, ou já conferido com o banco');
      return { ok: true };
    }),
  };
}
