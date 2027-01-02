import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createDb } from '../src/db.js';
import { createTenant } from '../src/auth.js';
import { createInbox } from '../src/inbox.js';
import { createAgent } from '../src/agent.js';
import { createServer } from '../src/server.js';
import { parseOfx } from '../src/ofx.js';

const base = process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const name = `crm_conta_${process.pid}`;
const url = (app) => { const u = new URL(base); u.pathname = name; if (app) { u.username = 'crm_app'; u.password = 'teste'; } return u.href; };
let root, db, app;
const cookie = {};
const call = (who, method, path, payload, headers) => app.inject({ method, url: `/api${path}`, payload, headers, cookies: { sessao: cookie[who] } });
const ok = async (...args) => { const r = await call(...args); assert.equal(r.statusCode, 200, r.body); return r.json(); };
const refused = async (match, ...args) => { const r = await call(...args); assert.equal(r.statusCode, 409, r.body); assert.match(r.json().error, match); };
const OCTET = { 'content-type': 'application/octet-stream' };
const send = (file, who = 'dona') => ok(who, 'POST', '/conta/extrato', Buffer.from(file), OCTET);
const rejects = (match, file) => refused(match, 'dona', 'POST', '/conta/extrato', Buffer.from(file), OCTET);
const at = (who = 'dona') => ok(who, 'GET', '/conta');
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const raw = (d) => `${d.replaceAll('-', '')}000000[-3:BRT]`;
const pix = (who) => `Transferência recebida pelo Pix - ${who} - •••.123.456-•• - BCO DO BRASIL S.A. (0001) Agência: 1234 Conta: 56789-0`;
const ofx = (from, to, balance, rows, account = '123-4') => `OFXHEADER:100
DATA:OFXSGML
VERSION:102
ENCODING:UTF-8
CHARSET:NONE

<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL</CURDEF>
<BANKACCTFROM><BANKID>0260</BANKID><BRANCHID>1</BRANCHID><ACCTID>${account}</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM>
<BANKTRANLIST><DTSTART>${raw(from)}</DTSTART><DTEND>${raw(to)}</DTEND>
${rows.map(([id, on, amount, memo]) => `<STMTTRN>\n<TRNTYPE>${amount > 0 ? 'CREDIT' : 'DEBIT'}</TRNTYPE>\n<DTPOSTED>${raw(on)}</DTPOSTED>\n<TRNAMT>${amount.toFixed(2)}</TRNAMT>\n<FITID>${id}</FITID>\n<MEMO>${memo}</MEMO>\n</STMTTRN>`).join('\n')}
</BANKTRANLIST>${balance === null ? '' : `<LEDGERBAL><BALAMT>${balance.toFixed(2)}</BALAMT><DTASOF>${raw(to)}</DTASOF></LEDGERBAL>`}</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
const order = async (customer, price) => (await ok('dona', 'POST', '/pedidos', { customer, lines: [{ description: 'Kit', qty: 1, price }], extras: [] })).id;
const put = (d) => ok('dona', 'POST', '/financeiro', { kind: 'saida', description: 'Conta', amount: 1, on: day(-5), paid: true, monthly: false, ...d });
const line = async (memo) => { const r = await at(); return [...r.pending, ...r.checked].find((l) => l.memo.includes(memo)); };
const settle = async (memo, d) => ok('dona', 'POST', `/conta/linhas/${(await line(memo)).id}`, d);

before(async () => {
  root = new pg.Client({ connectionString: base });
  await root.connect();
  await root.query(`create database ${name}`);
  await migrate(url(), 'teste');
  db = createDb(url(true));
  const c = new pg.Client({ connectionString: url() });
  await c.connect();
  for (const who of ['dona', 'outra']) await createTenant(c, { tenant: who, name: who, email: `${who}@exemplo.test`, password: 'senha-de-teste' });
  await c.end();
  const inbox = createInbox(db, {});
  app = await createServer({ db, inbox, agent: createAgent(db, inbox), whatsapp: { status: () => ({}) } });
  for (const who of ['dona', 'outra']) cookie[who] = (await app.inject({ method: 'POST', url: '/api/entrar', payload: { email: `${who}@exemplo.test`, password: 'senha-de-teste' } })).cookies[0].value;
});
after(async () => { await app?.close(); await db?.close(); await root.query(`drop database ${name}`); await root.end(); });

test('lê OFX com marca aberta, vírgula, acento antigo e FITID repetido, e não guarda o CPF do Pix', () => {
  const old = Buffer.from('<OFX><BANKACCTFROM><BANKID>341\r\n<ACCTID>9\r\n</BANKACCTFROM><BANKTRANLIST><DTSTART>20261201\r\n<DTEND>20261231\r\n<STMTTRN><DTPOSTED>20261210120000\r\n<TRNAMT>-1.234,50\r\n<FITID>0\r\n<MEMO>PADARIA PÃO &amp; CIA\r\n</STMTTRN><STMTTRN><DTPOSTED>20261210\r\n<TRNAMT>-1.234,50\r\n<FITID>0\r\n<MEMO>PADARIA\r\n</STMTTRN></BANKTRANLIST></OFX>', 'latin1');
  const f = parseOfx(old);
  assert.deepEqual([f.account, f.starts, f.ends, f.balance, f.lines[0].amount, f.lines[0].memo], ['341/9', '2026-12-01', '2026-12-31', null, -1234.5, 'PADARIA PÃO & CIA']);
  assert.notEqual(f.lines[0].key, f.lines[1].key);
  assert.equal(parseOfx(Buffer.from(ofx('2026-12-01', '2026-12-31', 1, [['a', '2026-12-02', 1, pix('ANA SOUZA')]]))).lines[0].memo, 'Transferência recebida pelo Pix - ANA SOUZA');
  assert.throws(() => parseOfx(Buffer.from('%PDF-1.7')), /não é um extrato OFX/);
  assert.throws(() => parseOfx(Buffer.from('<OFX><CCACCTFROM><ACCTID>1</CCACCTFROM></OFX>')), /cartão/);
});

test('o primeiro extrato define o saldo, liga o que é certo e deixa o resto para ela', async () => {
  assert.equal((await at()).account, null);
  await rejects(/Informe o saldo/, ofx(day(-10), day(-3), null, []));
  const ana = await order('Ana Souza', 100), bia = await order('Bia Lima', 100);
  await put({ description: 'Luz', amount: 90, on: day(-6) });
  await put({ description: 'Internet', amount: 50, on: day(-4), paid: false, monthly: true });
  const file = ofx(day(-10), day(-3), 1000, [
    ['1', day(-8), 100, pix('BIA LIMA')], ['2', day(-6), -90, 'Pagamento de boleto - CEMIG'], ['3', day(-5), -30, 'Compra no débito - PADARIA'],
    ['4', day(-5), -200, 'Aplicação RDB'], ['5', day(-4), -50, 'Pagamento de boleto - VIVO'], ['6', day(-4), 40, pix('ANA SOUZA')]]);
  assert.deepEqual(await send(file), { added: 6, matched: 1 });
  assert.deepEqual(await send(file), { added: 0, matched: 0 }); // repetir não duplica
  let r = await at();
  assert.deepEqual([r.account.opening_on, r.account.opening, r.until, r.bank, r.balance, r.diff, r.gaps.length], [day(-11), 1230, day(-3), 1000, 1000, 0, 0]);
  assert.equal(r.checked[0].moves[0].description, 'Luz');
  const best = (memo) => r.pending.find((l) => l.memo.includes(memo)).choices.find((c) => c.first);
  assert.equal(best('BIA').ref, bia);
  assert.equal(best('ANA').ref, ana);
  assert.equal(best('RDB').as, 'conta');
  assert.equal(best('VIVO').label, 'Pagar: Internet');
  assert.equal(best('PADARIA'), undefined);

  const before = await ok('dona', 'GET', '/financeiro');
  await settle('BIA', best('BIA')); await settle('ANA', best('ANA')); await settle('RDB', { as: 'conta' });
  const vivo = best('VIVO');
  await settle('VIVO', { as: 'pagar', source: vivo.source, ref: vivo.ref });
  await settle('PADARIA', { as: 'retirada' });
  r = await at();
  assert.deepEqual([r.pending.length, r.balance, r.missing.length, r.after.length], [0, 1000, 0, 0]); // conferir não muda o saldo
  const o = await ok('dona', 'GET', `/pedidos/${bia}`);
  assert.equal(o.order.paid, 100);
  assert.equal(new Date(o.payments[0].created_at).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }), day(-8));
  assert.equal((await ok('dona', 'GET', '/financeiro')).bills.filter((b) => b.description === 'Internet').length, before.bills.filter((b) => b.description === 'Internet').length);
  const padaria = await line('PADARIA');
  await refused(/já foi conferida/, 'dona', 'POST', `/conta/linhas/${padaria.id}`, { as: 'saida' });
});

test('desfazer estorna o que nasceu da conferência e só solta o resto', async () => {
  const undo = async (memo) => ok('dona', 'POST', `/conta/linhas/${(await line(memo)).id}/desfazer`);
  for (const memo of ['BIA', 'CEMIG', 'PADARIA', 'RDB']) await undo(memo);
  let r = await at();
  assert.equal(r.pending.length, 4);
  assert.deepEqual(r.missing.map((m) => m.description), ['Luz']); // já existia antes do extrato
  const bia = r.pending.find((l) => l.memo.includes('BIA')).choices.find((c) => c.first);
  assert.equal(bia.left, 100);
  await refused(/saiu da conta/, 'dona', 'POST', `/conta/linhas/${(await line('PADARIA')).id}`, { as: 'entrada' });
  await refused(/maior do que falta/, 'dona', 'POST', `/conta/linhas/${(await line('BIA')).id}`, { as: 'pedido', ref: await order('Curto', 10) });
  await settle('BIA', bia); await settle('PADARIA', { as: 'saida' }); await settle('RDB', { as: 'conta' });
  const luz = r.missing[0];
  await settle('CEMIG', { as: 'movimento', source: luz.source, ref: luz.id });
  assert.equal((await at()).pending.length, 0);
});

test('depois do extrato conta o CRM, e o que foi em dinheiro sai do saldo', async () => {
  const id = await order('Caio', 60);
  await ok('dona', 'POST', `/pedidos/${id}/pagamentos`, { amount: 60 });
  let r = await at();
  assert.deepEqual([r.balance, r.bank], [1060, 1000]);
  const d = { source: 'pedido', ref: r.after[0].id };
  await ok('dona', 'POST', '/conta/fora', { ...d, off: true });
  r = await at();
  assert.deepEqual([r.balance, r.off.length], [1000, 1]);
  await ok('dona', 'POST', '/conta/fora', { ...d, off: false });
  assert.equal((await at()).balance, 1060);
});

test('depósito com taxa de maquininha liga ao pagamento e lança a taxa', async () => {
  const today = day(0);
  await send(ofx(day(-2), today, 1057, [['7', today, 57, 'Crédito em conta']]));
  const r = await at(), l = r.pending[0], c = l.choices.find((x) => x.fee);
  assert.deepEqual([c.fee, r.balance], [3, 1057 ]);
  await settle('Crédito em conta', { as: c.as, source: c.source, ref: c.ref });
  const after = await at();
  assert.deepEqual([after.balance, after.pending.length, after.missing.length, after.diff], [1057, 0, 0, 0]);
  assert.deepEqual(after.checked.find((x) => x.id === l.id).moves.map((m) => m.amount).sort(), [3, 60]);
});

test('avisa período faltando e saldo que não fecha, recusa outra conta e aceita extrato mais antigo', async () => {
  await rejects(/outra conta/, ofx(day(-2), day(-1), 5, [], '999'));
  await rejects(/antigo demais/, ofx(day(-40), day(-30), 5, []));
  await send(ofx(day(-15), day(-9), null, [['0', day(-14), 30, 'Pix antigo']]));
  let r = await at();
  assert.deepEqual([r.account.opening_on, r.account.opening, r.balance, r.diff], [day(-16), 1200, 1057, 0]);
  await ok('dona', 'POST', '/conta/inicio', { on: day(-18), balance: 1190 });
  r = await at();
  assert.deepEqual([r.gaps, r.diff.amount], [[{ from: day(-17), to: day(-16) }], 10]);
  await refused(/futuro/, 'dona', 'POST', '/conta/inicio', { on: day(2), balance: 1 });
  await ok('dona', 'POST', '/conta/extrato/desfazer');
  assert.equal((await at()).pending.some((l) => l.memo === 'Pix antigo'), false);
});

test('conta corrente é fechada a outros perfis e empresas', async () => {
  const { password } = await ok('dona', 'POST', '/equipe', { name: 'rafa', email: 'rafa@exemplo.test', role: 'producao' });
  cookie.rafa = (await app.inject({ method: 'POST', url: '/api/entrar', payload: { email: 'rafa@exemplo.test', password } })).cookies[0].value;
  assert.equal((await call('rafa', 'GET', '/conta')).statusCode, 403);
  assert.equal((await call('rafa', 'POST', '/conta/extrato', Buffer.from('x'), OCTET)).statusCode, 403);
  const l = (await at()).checked[0];
  assert.equal((await at('outra')).account, null);
  await refused(/não encontrada/, 'outra', 'POST', `/conta/linhas/${l.id}/desfazer`);
  await send(ofx(day(-10), day(-3), 7, [['1', day(-8), 100, 'mesmo FITID']]), 'outra'); // a chave é por empresa
  assert.equal((await at('outra')).balance, 7);
});
