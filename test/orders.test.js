import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createDb } from '../src/db.js';
import { createTenant } from '../src/auth.js';
import { createInbox } from '../src/inbox.js';
import { createAgent } from '../src/agent.js';
import { createServer } from '../src/server.js';
import { yearly } from '../src/revenue.js';
import { kindOf, show } from '../public/documento.js';

const base = process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const name = `crm_pedidos_${process.pid}`;
const url = (app) => { const u = new URL(base); u.pathname = name; if (app) { u.username = 'crm_app'; u.password = 'teste'; } return u.href; };
let root, db, app, a, conv, lead, inbox, channel, broken;
const sent = [];
const cookie = {}, it = {};

const call = (who, method, path, payload) => app.inject({ method, url: `/api${path}`, payload, cookies: { sessao: cookie[who] } });
const ok = async (...args) => { const r = await call(...args); assert.equal(r.statusCode, 200, r.body); return r.json(); };
const refused = async (match, ...args) => { const r = await call(...args); assert.equal(r.statusCode, 409, r.body); assert.match(r.json().error, match); };
const enter = async (who, password) => { cookie[who] = (await app.inject({ method: 'POST', url: '/api/entrar', payload: { email: `${who}@exemplo.test`, password } })).cookies[0].value; };
const stock = async (key) => (await ok('dona', 'GET', '/itens')).find((i) => i.id === it[key]);
const add = async (key, d) => { it[key] = (await ok('dona', 'POST', '/itens', { unit: 'un', supply: 'compra', sells: false, ...d })).id; };
const order = async (lines, d = {}) => (await ok('dona', 'POST', '/pedidos', { customer: 'Bia', lines, extras: [], ...d })).id;
const stage = (id, s, who = 'dona') => ok(who, 'POST', `/pedidos/${id}/etapa`, { stage: s });
const open = (id, who = 'dona') => ok(who, 'GET', `/pedidos/${id}`);
const optionsOf = async (key, ...names) => (await stock(key)).options.filter((o) => names.includes(o.name)).map((o) => o.id);
const needs = (o) => Object.fromEntries(o.needs.map((n) => [n.name, n.qty]));

before(async () => {
  root = new pg.Client({ connectionString: base });
  await root.connect();
  await root.query(`create database ${name}`);
  await migrate(url(), 'teste');
  db = createDb(url(true));
  const c = new pg.Client({ connectionString: url() });
  await c.connect();
  a = await createTenant(c, { tenant: 'A', name: 'Dona', email: 'dona@exemplo.test', password: 'senha-de-teste' });
  await createTenant(c, { tenant: 'B', name: 'Outra', email: 'outra@exemplo.test', password: 'senha-de-teste' });
  await c.end();
  inbox = createInbox(db, { demo: { send: async (m) => { if (broken) throw new Error('fora do ar'); sent.push(m.text); return { externalId: `s${sent.length}` }; } } });
  const { rows: [ch] } = await db.tenant(a.tenantId, (q) => q.query("insert into channels (tenant_id, kind, name) values ($1, 'demo', 'x') returning id", [a.tenantId]));
  channel = ch.id;
  conv = (await inbox.receive(a.tenantId, ch.id, { id: 'm1', conversationId: 'Ana', name: 'Ana', kind: 'whatsapp', text: 'oi' })).conversationId;
  app = await createServer({ db, inbox, agent: createAgent(db, inbox), whatsapp: { status: () => ({}) } });
  await enter('dona', 'senha-de-teste'); await enter('outra', 'senha-de-teste');
  lead = (await ok('dona', 'GET', `/conversas/${conv}`)).conversation.lead_id;
  for (const [who, role] of [['julia', 'atendimento'], ['rafa', 'producao']])
    await enter(who, (await ok('dona', 'POST', '/equipe', { name: who, email: `${who}@exemplo.test`, role })).password);

  await add('cera', { name: 'Cera', unit: 'g', buyUnit: 'kg', buyFactor: 1000 });
  await add('essencia', { name: 'Essência lavanda', unit: 'ml', minStock: 50 });
  await add('base', { name: 'Base líquida', unit: 'ml' });
  await add('pote', { name: 'Pote de vidro' });
  await add('lata', { name: 'Lata' });
  await add('caixa', { name: 'Caixa kraft' });
  await add('fita', { name: 'Fita azul', unit: 'm' });
  await add('frasco', { name: 'Frasco spray' });
  await add('caneca', { name: 'Caneca', sells: true, price: 30 });
  await add('vela', { name: 'Vela aromática', supply: 'encomenda', sells: true, price: 40,
    parts: [{ item: it.cera, qty: 150 }, { item: it.essencia, qty: 12 }],
    options: [{ grp: 'Recipiente', name: 'Vidro', standard: true, parts: [{ item: it.pote, qty: 1 }] }, { grp: 'Recipiente', name: 'Lata', priceAdd: 5, parts: [{ item: it.lata, qty: 1 }] },
      { grp: 'Embalagem', name: 'Caixa kraft', standard: true, parts: [{ item: it.caixa, qty: 1 }] }, { grp: 'Embalagem', name: 'Sem embalagem', parts: [] }] });
  await add('spray', { name: 'Home spray', supply: 'estoque', sells: true, price: 50,
    parts: [{ item: it.base, qty: 190 }, { item: it.essencia, qty: 10 }, { item: it.frasco, qty: 1 }] });
});
after(async () => { await app?.close(); await db?.close(); await root.query(`drop database ${name}`); await root.end(); });

test('compra em kg entra em gramas, com frete no custo, e só é recebida uma vez', async () => {
  const d = { supplier: 'Loja', freight: 20, lines: [{ item: it.cera, qty: 5000, amount: 100 }, { item: it.essencia, qty: 500, amount: 100 }] };
  const { id } = await ok('rafa', 'POST', '/compras', d);
  assert.equal((await stock('cera')).on_hand, 0);
  assert.equal((await stock('cera')).coming, 5000);
  const r = await Promise.all([call('rafa', 'POST', `/compras/${id}/receber`), call('dona', 'POST', `/compras/${id}/receber`)]);
  assert.deepEqual(r.map((x) => x.statusCode).sort(), [200, 409]);
  const cera = await stock('cera');
  assert.equal(cera.on_hand, 5000);
  assert.equal(cera.cost, 0.022);
  await refused(/já foi recebida/, 'dona', 'POST', `/compras/${id}/cancelar`);
  await ok('dona', 'POST', '/compras', { received: true, lines: [{ item: it.cera, qty: 5000, amount: 210 }] });
  assert.equal((await stock('cera')).cost, 0.032);
});

test('vela por encomenda: padrão já usado, troca só neste pedido, e o cadastro fica igual', async () => {
  await ok('dona', 'POST', '/compras', { received: true, lines: ['pote', 'lata', 'caixa', 'fita'].map((k) => ({ item: it[k], qty: 20, amount: 20 })) });
  const standard = await order([{ item: it.vela, options: await optionsOf('vela', 'Vidro', 'Caixa kraft'), qty: 10, price: 40 }]);
  const own = await order([{ item: it.vela, options: await optionsOf('vela', 'Vidro'), qty: 2, price: 48,
    custom: [{ grp: 'Embalagem', name: 'Caixa com fita azul', parts: [{ item: it.caixa, qty: 1 }, { item: it.fita, qty: 1.5 }] }] }]);
  assert.deepEqual(needs(await open(standard)), { Cera: 1500, 'Essência lavanda': 120, 'Pote de vidro': 10, 'Caixa kraft': 10 });
  const o = await open(own);
  assert.deepEqual(needs(o), { Cera: 300, 'Essência lavanda': 24, 'Pote de vidro': 2, 'Caixa kraft': 2, 'Fita azul': 3 });
  // 300 g a 0,032 + 24 ml a 0,22 + 2 potes + 2 caixas + 3 m de fita a 1,00
  assert.equal(o.cost, 21.88);
  assert.deepEqual((await stock('vela')).options.map((x) => x.name).sort(), ['Caixa kraft', 'Lata', 'Sem embalagem', 'Vidro']);
  await refused(/Escolha uma opção/, 'dona', 'POST', '/pedidos', { customer: 'X', extras: [], lines: [{ item: it.vela, options: [], qty: 1, price: 40 }] });
  await refused(/Escolha uma opção/, 'dona', 'POST', '/pedidos', { customer: 'X', extras: [], lines: [{ item: it.vela, qty: 1, price: 40,
    options: await optionsOf('vela', 'Vidro', 'Lata', 'Caixa kraft') }] });
  await ok('dona', 'POST', `/pedidos/${standard}/cancelar`, { giveBack: true });
  await ok('dona', 'POST', `/pedidos/${own}/cancelar`, { giveBack: true });
});

test('sem sinal o pedido não anda; ao produzir, os insumos saem; ao voltar, retornam', async () => {
  const id = await order([{ item: it.vela, options: await optionsOf('vela', 'Lata', 'Sem embalagem'), qty: 2, price: 45 }], { extras: [{ item: it.fita, qty: 2 }], freight: 10 });
  await refused(/sinal/, 'dona', 'POST', `/pedidos/${id}/etapa`, { stage: 'comprar' });
  await refused(/maior/, 'dona', 'POST', `/pedidos/${id}/pagamentos`, { amount: 100.01 });
  await ok('julia', 'POST', `/pedidos/${id}/pagamentos`, { amount: 50 });
  await stage(id, 'comprar', 'julia');
  assert.equal((await stock('lata')).reserved, 2);
  const before = (await stock('cera')).on_hand;
  await stage(id, 'produzir', 'rafa');
  assert.equal((await stock('cera')).on_hand, before - 300);
  assert.equal((await stock('fita')).on_hand, 18);
  assert.equal((await stock('lata')).reserved, 0);
  await refused(/volte o pedido/, 'dona', 'POST', `/pedidos/${id}`, { lines: [{ description: 'x', qty: 1, price: 1 }], extras: [] });
  await stage(id, 'pronto'); await stage(id, 'produzir');
  assert.equal((await stock('cera')).on_hand, before - 300);
  await stage(id, 'comprar');
  assert.equal((await stock('cera')).on_hand, before);
  const { payments } = await open(id);
  await ok('dona', 'POST', `/pedidos/${id}/estornar`, { payment: payments[0].id });
  await refused(/não encontrado/, 'dona', 'POST', `/pedidos/${id}/estornar`, { payment: payments[0].id });
  assert.equal((await open(id)).order.paid, 0);
  await ok('dona', 'POST', `/pedidos/${id}/cancelar`, { giveBack: true });
});

test('a mesma essência serve à vela e ao home spray, e falta para quem envia depois', async () => {
  await ok('dona', 'POST', `/itens/${it.essencia}/contagem`, { qty: 130 });
  const pay = async (id, amount) => { await ok('dona', 'POST', `/pedidos/${id}/pagamentos`, { amount }); await stage(id, 'comprar'); };
  const late = await order([{ item: it.vela, options: await optionsOf('vela', 'Lata', 'Sem embalagem'), qty: 5, price: 45 }], { shipBy: '2027-03-20' });
  const soon = await order([{ item: it.vela, options: await optionsOf('vela', 'Lata', 'Sem embalagem'), qty: 10, price: 45 }], { shipBy: '2027-02-10' });
  await pay(late, 1); await pay(soon, 1);
  assert.deepEqual((await open(soon)).missing, []);
  assert.deepEqual((await open(late)).missing, ['Essência lavanda']);
  const spray = await order([{ item: it.spray, qty: 3, price: 50 }], { shipBy: '2027-04-01' });
  await pay(spray, 1);
  const { buy, make } = await ok('rafa', 'GET', '/compras');
  assert.deepEqual(make.map((i) => [i.name, i.qty]), [['Home spray', 3]]);
  const need = Object.fromEntries(buy.map((i) => [i.name, i.qty]));
  // velas 180 + spray 30 + mínimo 50 - saldo 130
  assert.equal(need['Essência lavanda'], 130);
  assert.equal(need['Base líquida'], 570);
  assert.equal(need['Frasco spray'], 3);
  await ok('rafa', 'POST', '/compras', { received: true, lines: [{ item: it.base, qty: 1000, amount: 20 }, { item: it.frasco, qty: 5, amount: 10 }] });
  await ok('rafa', 'POST', `/itens/${it.spray}/produzir`, { qty: 3 });
  const s = await stock('spray');
  assert.equal(s.on_hand, 3);
  assert.equal(s.cost, 8); // 190 x 0,02 + 10 x 0,22 + 2
  assert.equal((await stock('essencia')).on_hand, 100);
  await stage(spray, 'pronto');
  assert.equal((await stock('spray')).on_hand, 0);
  assert.equal((await open(spray)).cost, 24);
  for (const id of [late, soon]) await ok('dona', 'POST', `/pedidos/${id}/cancelar`, { giveBack: true });
});

test('revenda: sem etapa de produção, avisa saldo negativo e devolve ao cancelar', async () => {
  await ok('dona', 'POST', '/empresa', { mode: 'revenda', deposit: false });
  assert.deepEqual((await ok('dona', 'GET', '/pedidos')).stages.map((s) => s.name), ['Aguardando pagamento', 'Separar', 'Pronto para enviar', 'Enviado']);
  await ok('dona', 'POST', '/compras', { received: true, lines: [{ item: it.caneca, qty: 2, amount: 24 }] });
  const id = await order([{ item: it.caneca, qty: 3, price: 30 }, { description: 'Cartão escrito à mão', qty: 1, price: 0 }]);
  await refused(/Etapa/, 'dona', 'POST', `/pedidos/${id}/etapa`, { stage: 'produzir' });
  assert.deepEqual((await stage(id, 'pronto')).negative, ['Caneca']);
  await stage(id, 'enviado');
  assert.equal((await stock('caneca')).on_hand, -1);
  await ok('dona', 'POST', `/pedidos/${id}/cancelar`, { giveBack: true });
  assert.equal((await stock('caneca')).on_hand, 2);
  await ok('dona', 'POST', '/empresa', { mode: 'producao', deposit: true });
});

test('produção não vê valores de venda nem mexe no que é do atendimento', async () => {
  const id = await order([{ item: it.caneca, qty: 1, price: 30 }], { lead, notes: 'Nome: Theo' });
  assert.equal((await ok('dona', 'GET', `/conversas/${conv}`)).conversation.status, 'fechado');
  for (const body of [await open(id, 'rafa'), await ok('rafa', 'GET', '/pedidos'), await ok('rafa', 'GET', '/itens')])
    assert.doesNotMatch(JSON.stringify(body), /"(price|priceAdd|total|paid|payments|discount|freight|conversation)"/);
  assert.equal((await call('rafa', 'POST', `/pedidos/${id}/pagamentos`, { amount: 1 })).statusCode, 403);
  await refused(/perfil/, 'rafa', 'POST', `/pedidos/${id}/etapa`, { stage: 'comprar' });
  await ok('dona', 'POST', `/pedidos/${id}/pagamentos`, { amount: 30 });
  await refused(/perfil/, 'julia', 'POST', `/pedidos/${id}/etapa`, { stage: 'enviado' });
  // Quem não vê o preço edita a ficha sem apagá-lo.
  const { parts, options, supply, unit, sells } = await stock('vela');
  await ok('rafa', 'POST', `/itens/${it.vela}`, { name: 'Vela aromática 150 g', supply, unit, sells, parts, options: options.map(({ grp, name: n, standard, parts: p }) => ({ grp, name: n, standard, parts: p })) });
  const v = await stock('vela');
  assert.equal(v.price, 40);
  assert.equal(v.options.find((o) => o.name === 'Lata').priceAdd, 5);
  await refused(/menor que o valor já recebido/, 'dona', 'POST', `/pedidos/${id}`, { lines: [{ item: it.caneca, qty: 1, price: 20 }], extras: [] });
});

test('cadastro: item em uso não some nem muda de unidade', async () => {
  await refused(/saldo/, 'dona', 'POST', `/itens/${it.cera}/arquivar`);
  await add('selo', { name: 'Selo' });
  await add('kit', { name: 'Kit', supply: 'encomenda', sells: true, parts: [{ item: it.selo, qty: 1 }] });
  await refused(/faz parte de Kit/, 'dona', 'POST', `/itens/${it.selo}/arquivar`);
  await ok('dona', 'POST', `/itens/${it.kit}/arquivar`);
  await ok('dona', 'POST', `/itens/${it.selo}/arquivar`);
  await refused(/unidade/, 'dona', 'POST', `/itens/${it.cera}`, { name: 'Cera', unit: 'kg', supply: 'compra', sells: false });
  await refused(/Já existe/, 'dona', 'POST', '/itens', { name: 'cera', unit: 'g', supply: 'compra', sells: false });
  await refused(/só padrão/, 'dona', 'POST', '/itens', { name: 'Outro', unit: 'un', supply: 'encomenda', sells: true, options: [{ grp: 'Cor', name: 'A', standard: true, parts: [] }, { grp: 'Cor', name: 'B', standard: true, parts: [] }] });
});

test('uma empresa não vê nem usa nada da outra', async () => {
  const id = await order([{ item: it.caneca, qty: 1, price: 30 }]);
  assert.deepEqual(await ok('outra', 'GET', '/itens'), []);
  assert.deepEqual((await ok('outra', 'GET', '/pedidos')).orders, []);
  await refused(/não encontrado/, 'outra', 'GET', `/pedidos/${id}`);
  await refused(/não encontrado/, 'outra', 'POST', '/pedidos', { customer: 'X', extras: [], lines: [{ item: it.caneca, qty: 1, price: 1 }] });
  await refused(/Escolha/, 'outra', 'POST', '/compras', { lines: [{ item: it.cera, qty: 1, amount: 1 }] });
  await refused(/não encontrad/, 'outra', 'POST', '/pedidos', { lead, extras: [], lines: [{ description: 'x', qty: 1, price: 1 }] });
  await assert.rejects(db.tenant(a.tenantId, (c) => c.query('delete from stock_moves')), /permission denied/);
  await assert.rejects(db.tenant(a.tenantId, (c) => c.query('update payments set amount = 1')), /permission denied/);
});

test('preço: tempo copiado para o pedido, custo inicial até a primeira compra e conta só da dona', async () => {
  const rule = { earn: 2600, fixed: 650, hours: 30, fee: 5, profit: 10 };
  for (const who of ['julia', 'rafa']) {
    assert.equal((await call(who, 'POST', '/empresa/precos', rule)).statusCode, 403);
    assert.equal((await call(who, 'GET', '/empresa')).statusCode, 403);
    assert.equal((await call(who, 'POST', `/itens/${it.caneca}/preco`, { price: 1 })).statusCode, 403);
  }
  await refused(/90%/, 'dona', 'POST', '/empresa/precos', { ...rule, fee: 50, profit: 50 });
  await ok('dona', 'POST', '/empresa/precos', rule);
  const s = await ok('dona', 'GET', '/empresa');
  assert.deepEqual(s.pricing, rule);
  assert.equal(s.mode, 'producao');
  await ok('dona', 'POST', '/empresa', { mode: 'producao', deposit: true });
  assert.deepEqual((await ok('dona', 'GET', '/empresa')).pricing, rule);

  const gift = { name: 'Papel de seda', unit: 'un', supply: 'compra', sells: false };
  await add('papel', { ...gift, cost: 0.4 });
  assert.equal((await stock('papel')).cost, 0.4);
  await ok('dona', 'POST', '/compras', { received: true, lines: [{ item: it.papel, qty: 10, amount: 5 }] });
  await ok('dona', 'POST', `/itens/${it.papel}`, { ...gift, cost: 9 });
  assert.equal((await stock('papel')).cost, 0.5);

  await add('topo', { name: 'Topo de bolo', supply: 'encomenda', sells: true, price: 20, minutes: 40, parts: [{ item: it.papel, qty: 2 }] });
  const id = await order([{ item: it.topo, qty: 2, price: 20 }, { item: it.topo, qty: 1, price: 30, minutes: 90 }, { description: 'Extra', qty: 1, price: 5 }]);
  const o = await open(id);
  assert.deepEqual(o.lines.map((l) => l.minutes), [40, 90, null]);
  assert.equal(o.cost, 3);
  assert.deepEqual(o.costless, []);
  assert.equal((await open(id, 'julia')).cost, undefined);
  await ok('dona', 'POST', `/itens/${it.topo}/preco`, { price: 25 });
  assert.equal((await stock('topo')).price, 25);
  assert.equal((await call('outra', 'POST', `/itens/${it.topo}/preco`, { price: 1 })).statusCode, 409);
  assert.equal((await ok('outra', 'GET', '/empresa')).pricing, undefined);
});

test('financeiro: o mês soma pedidos, compras e lançamentos, e separa a casa', async () => {
  await enter('fabi', (await ok('dona', 'POST', '/equipe', { name: 'fabi', email: 'fabi@exemplo.test', role: 'financeiro' })).password);
  const now = (await ok('fabi', 'GET', '/financeiro')).month, day = `${now}-01`;
  const at = () => ok('fabi', 'GET', '/financeiro');
  const put = (d) => ok('fabi', 'POST', '/financeiro', { kind: 'saida', description: 'Conta', amount: 1, on: day, paid: true, monthly: false, ...d });
  const a0 = await at();
  const id = await order([{ description: 'Kit', qty: 1, price: 100 }]);
  assert.equal((await at()).orders.some((o) => o.id === id), false); // espera o sinal
  await ok('fabi', 'POST', `/pedidos/${id}/pagamentos`, { amount: 40 });
  await stage(id, 'comprar');
  assert.equal((await at()).orders.find((o) => o.id === id).amount, 60);
  await ok('rafa', 'POST', '/compras', { lines: [{ item: it.fita, qty: 1, amount: 10 }] });
  const { id: later } = await ok('rafa', 'POST', '/compras', { paid: false, dueOn: '2020-01-10', lines: [{ item: it.fita, qty: 1, amount: 7 }] });
  await put({ amount: 15.5, description: 'Luz' });
  await put({ kind: 'retirada', amount: 20, description: 'Mercado' });
  await put({ kind: 'entrada', amount: 5, description: 'Venda de caixa' });
  let a1 = await at();
  const diff = (k) => Math.round((a1[k] - a0[k]) * 100) / 100;
  assert.deepEqual(['received', 'spent', 'left', 'drawn', 'stayed'].map(diff), [45, 25.5, 19.5, 20, -0.5]);
  assert.equal(a1.bills.find((b) => b.id === later).late, true);
  await ok('fabi', 'POST', `/financeiro/compras/${later}/pagar`);
  await refused(/já foi paga/, 'fabi', 'POST', `/financeiro/compras/${later}/pagar`);
  a1 = await at();
  assert.equal(diff('spent'), 32.5);
  const luz = a1.list.find((m) => m.description === 'Luz');
  await ok('fabi', 'POST', `/financeiro/${luz.entry}/estornar`);
  await refused(/não encontrado/, 'fabi', 'POST', `/financeiro/${luz.entry}/estornar`);
  a1 = await at();
  assert.equal(diff('spent'), 17);
  assert.equal((await ok('fabi', 'GET', '/financeiro?month=2020-01')).list.length, 0);
});

test('conta de todo mês cria a seguinte uma só vez, e dia 31 não pula mês', async () => {
  const bills = async () => (await ok('fabi', 'GET', '/financeiro')).bills.filter((b) => b.description === 'Aluguel');
  await ok('fabi', 'POST', '/financeiro', { kind: 'saida', description: 'Aluguel', amount: 500, on: '2026-01-31', paid: false, monthly: true });
  const [first] = await bills();
  const r = await Promise.all([call('fabi', 'POST', `/financeiro/${first.id}/pagar`), call('dona', 'POST', `/financeiro/${first.id}/pagar`)]);
  assert.deepEqual(r.map((x) => x.statusCode).sort(), [200, 409]);
  const next = await bills();
  assert.deepEqual(next.map((b) => b.due_on), ['2026-02-28']);
  await ok('fabi', 'POST', `/financeiro/${next[0].id}/estornar`);
  assert.equal((await bills()).length, 0);
  await refused(/futuro/, 'fabi', 'POST', '/financeiro', { kind: 'saida', description: 'X', amount: 1, on: '2099-01-01', paid: true, monthly: false });
});

test('financeiro fica fechado a outros perfis e empresas', async () => {
  const d = { kind: 'saida', description: 'Conta', amount: 1, on: '2026-01-01', paid: true, monthly: false };
  for (const who of ['julia', 'rafa']) {
    assert.equal((await call(who, 'GET', '/financeiro')).statusCode, 403);
    assert.equal((await call(who, 'POST', '/financeiro', d)).statusCode, 403);
  }
  const mine = (await ok('fabi', 'GET', '/financeiro')).list.find((m) => m.entry);
  const o = await ok('outra', 'GET', '/financeiro');
  assert.deepEqual([o.list, o.orders, o.bills, o.received], [[], [], [], 0]);
  await refused(/não encontrado/, 'outra', 'POST', `/financeiro/${mine.entry}/estornar`);
  const id = await order([{ description: 'Kit', qty: 1, price: 100 }]);
  assert.equal((await call('fabi', 'POST', `/pedidos/${id}/etapa`, { stage: 'comprar' })).statusCode, 409);
  assert.equal((await call('fabi', 'POST', `/pedidos/${id}/cancelar`, { giveBack: true })).statusCode, 403);
  await assert.rejects(db.tenant(a.tenantId, (c) => c.query('update entries set amount = 1')), /permission denied/);
});

test('orçamento: não conta como pedido até o cliente aprovar o que recebeu', async () => {
  const { conversationId } = await inbox.receive(a.tenantId, channel, { id: 'q1', conversationId: 'Nina', name: 'Nina', kind: 'whatsapp', text: 'quanto fica?', at: new Date(Date.now() - 6e4) });
  const nina = (await ok('dona', 'GET', `/conversas/${conversationId}`)).conversation.lead_id;
  const status = async () => (await ok('dona', 'GET', `/conversas/${conversationId}`)).conversation.status;
  const board = (who = 'dona') => ok(who, 'GET', '/pedidos');
  const inQuotes = async (id) => (await board()).quotes.find((q) => q.id === id);
  const shopping = async () => JSON.stringify(await ok('dona', 'GET', '/compras'));
  const before = await shopping();
  const lines = [{ item: it.vela, qty: 10, price: 40, options: await optionsOf('vela', 'Vidro', 'Caixa kraft') }];
  const id = await order(lines, { quote: true, lead: nina, customer: undefined });
  assert.equal(await shopping(), before, 'orçamento não pede compra');
  assert.equal(await status(), 'orcamento');
  const b = await board();
  assert.ok(!b.orders.some((o) => o.id === id) && !b.leads.includes(nina));
  assert.equal((await inQuotes(id)).sent_at, null);
  assert.deepEqual((await board('rafa')).quotes, []);
  await refused(/não encontrado/, 'rafa', 'GET', `/pedidos/${id}`);
  for (const p of ['orcamento', 'aprovar']) assert.equal((await call('rafa', 'POST', `/pedidos/${id}/${p}`, { text: 'x' })).statusCode, 403);
  await refused(/não encontrado/i, 'outra', 'POST', `/pedidos/${id}/aprovar`);
  await refused(/aprovou/, 'dona', 'POST', `/pedidos/${id}/pagamentos`, { amount: 10 });
  await refused(/aprovou/, 'dona', 'POST', `/pedidos/${id}/etapa`, { stage: 'comprar' });
  // Se o envio falha, nada fica marcado como enviado.
  broken = true;
  await refused(/não foi enviada/, 'julia', 'POST', `/pedidos/${id}/orcamento`, { text: 'Total: 400' });
  broken = false;
  assert.equal((await inQuotes(id)).sent_at, null);
  await ok('julia', 'POST', `/pedidos/${id}/orcamento`, { text: 'Total: 400', until: '2030-01-10' });
  assert.equal(sent.at(-1), 'Total: 400');
  let o = await open(id);
  assert.deepEqual([o.order.quote.total, o.order.quote.until, o.answered], [400, '2030-01-10', false]);
  await inbox.receive(a.tenantId, channel, { id: 'q2', conversationId: 'Nina', name: 'Nina', kind: 'whatsapp', text: 'pode ser', at: new Date(Date.now() + 1000) });
  assert.equal((await inQuotes(id)).answered, true);
  await ok('dona', 'POST', `/pedidos/${id}`, { lines, extras: [], freight: 20 });
  assert.equal((await inQuotes(id)).changed, true);
  await ok('dona', 'POST', `/pedidos/${id}/orcamento`, { text: 'Total: 420' });
  assert.equal((await inQuotes(id)).changed, false);
  const r = await Promise.all([1, 2].map(() => call('julia', 'POST', `/pedidos/${id}/aprovar`)));
  assert.deepEqual(r.map((x) => x.statusCode).sort(), [200, 409]);
  assert.equal(await status(), 'fechado');
  o = await open(id);
  assert.ok(o.order.stage === 'sinal' && o.order.approved_at && o.order.quote.text === 'Total: 420');
  const seen = await open(id, 'rafa');
  assert.ok(!JSON.stringify(seen).includes('420') && seen.events.some((e) => e.detail.acao === 'aprovou'));
  await refused(/já foi aprovado/, 'dona', 'POST', `/pedidos/${id}/orcamento`, { text: 'de novo' });
  const gone = await order(lines, { quote: true });
  await refused(/não tem uma conversa/, 'dona', 'POST', `/pedidos/${gone}/orcamento`, { text: 'oi' });
  await ok('dona', 'POST', `/pedidos/${gone}/cancelar`, { giveBack: false });
  assert.equal(await inQuotes(gone), undefined);
});

test('faturamento: conta o pedido no envio, separa empresa e respeita o limite de cada tipo', async () => {
  const at = async (q = '') => ok('fabi', 'GET', `/financeiro${q}`);
  const first = await at(), year = Number(first.month.slice(0, 4));
  assert.deepEqual([first.year.regime, first.year.limit], [null, null]);
  const make = async (price, d) => { const id = await order([{ description: 'Kit', qty: 1, price }], d); await ok('dona', 'POST', `/pedidos/${id}/pagamentos`, { amount: 10 }); return id; };
  const person = await make(100, { company: false, freight: 15 }), firm = await make(300, { company: true }), old = await make(50);
  const waiting = await at();
  assert.deepEqual([waiting.sales.total, waiting.sales.ahead], [first.sales.total, first.sales.ahead + 30], 'sinal não é venda');
  for (const id of [person, firm, old]) await stage(id, 'enviado');
  const r = await at();
  const diff = (k) => Math.round((r.sales[k] - first.sales[k]) * 100) / 100;
  assert.deepEqual(['total', 'person', 'company', 'unknown', 'ahead'].map(diff), [465, 115, 300, 50, 0]);
  assert.equal(r.received, first.received + 30);
  // O financeiro corrige quem comprou, mesmo depois do envio. A produção, não.
  await ok('fabi', 'POST', `/pedidos/${old}/comprador`, { company: true });
  assert.equal((await at()).sales.company, first.sales.company + 350);
  assert.equal((await call('rafa', 'POST', `/pedidos/${old}/comprador`, { company: true })).statusCode, 403);
  await refused(/não encontrado/i, 'outra', 'POST', `/pedidos/${old}/comprador`, { company: true });
  // À meia-noite e meia UTC do dia 1º ainda é o mês anterior em Brasília.
  await db.tenant(a.tenantId, (c) => c.query("update orders set sent_at = '2026-03-01T00:30:00Z' where id = $1", [old]));
  assert.deepEqual([(await at('?month=2026-02')).sales.company, (await at('?month=2026-03')).sales.company], [50, 0]);
  await ok('dona', 'POST', `/pedidos/${firm}/cancelar`, { giveBack: false });
  assert.equal((await at()).sales.company, first.sales.company);

  for (const who of ['fabi', 'julia']) assert.equal((await call(who, 'POST', '/empresa/faturamento', { regime: 'mei', outside: 0, year })).statusCode, 403);
  await ok('dona', 'POST', '/empresa/faturamento', { regime: 'mei', outside: 1000, year });
  const y = (await at()).year;
  assert.equal(y.counted, Math.round((Math.max(y.sold, y.received) + 1000) * 100) / 100);
  assert.equal((await at(`?month=${year - 1}-05`)).year.outside, 0, 'o valor informado vale só para o ano dele');
  assert.equal((await ok('dona', 'GET', '/empresa')).pricing.fee !== undefined, true, 'não apaga as outras configurações');
  assert.equal((await ok('outra', 'GET', '/financeiro')).year.regime, null);
});

test('limites do ano por tipo de empresa', () => {
  const of = (tax, year, sold, received = 0) => yearly({ outside: 0, year, ...tax }, year, { sold, received });
  assert.deepEqual([2026, 2027, 2028].map((y) => of({ regime: 'mei' }, y, 0).limit), [81_000, 110_000, 140_000]);
  assert.deepEqual([2026, 2027, 2028].map((y) => of({ regime: 'cpf' }, y, 0).limit), [null, 55_000, 70_000]);
  assert.deepEqual([54_999.99, 55_000].map((n) => of({ regime: 'cpf' }, 2027, n).level), ['perto', 'passou']);
  assert.deepEqual([87_999, 88_000, 110_000, 110_000.01].map((n) => of({ regime: 'mei' }, 2027, n).level), ['dentro', 'perto', 'perto', 'passou']);
  assert.equal(of({ regime: 'mei', opened: '2027-10' }, 2027, 0).limit, 27_500);
  assert.equal(of({ regime: 'mei', opened: '2027-10' }, 2028, 0).limit, 140_000);
  // No Simples, o recebido a mais não conta. No MEI, sem regra clara, vale o maior.
  assert.equal(of({ regime: 'simples' }, 2027, 100, 900).counted, 100);
  assert.equal(of({ regime: 'mei' }, 2027, 100, 900).counted, 900);
  assert.equal(of({ regime: 'outro' }, 2027, 100).limit, null);
});

test('CPF e CNPJ: confere os dígitos, com e sem letras', () => {
  const ok = { '529.982.247-25': 'cpf', '11.222.333/0001-81': 'cnpj', '12.ABC.345/01DE-35': 'cnpj', '12abc34501de35': 'cnpj' };
  for (const [n, kind] of Object.entries(ok)) assert.equal(kindOf(n), kind, n);
  for (const n of ['', '529.982.247-24', '111.111.111-11', '00000000000000', '11.222.333/0001-80', '12ABC34501DE36', '123']) assert.equal(kindOf(n), null, n);
  assert.deepEqual(['52998224725', '12ABC34501DE35'].map(show), ['529.982.247-25', '12.ABC.345/01DE-35']);
});

test('documento do cliente: opcional, decide se é empresa e não aparece para a produção', async () => {
  const { conversationId } = await inbox.receive(a.tenantId, channel, { id: 'd1', conversationId: 'Duda', name: 'Duda', kind: 'whatsapp', text: 'oi' });
  const duda = (await ok('dona', 'GET', `/conversas/${conversationId}`)).conversation.lead_id;
  const lines = [{ description: 'Kit', qty: 1, price: 100 }];
  assert.deepEqual(await ok('julia', 'GET', `/clientes/${duda}/comprador`), {});
  await refused(/não é válido/, 'dona', 'POST', '/pedidos', { lead: duda, lines, extras: [], document: '123' });
  const id = await order(lines, { lead: duda, document: '12.abc.345/01de-35', company: false });
  const { order: o } = await open(id);
  assert.deepEqual([o.document, o.company], ['12ABC34501DE35', true]);
  assert.deepEqual(await ok('julia', 'GET', `/clientes/${duda}/comprador`), { document: '12ABC34501DE35', company: true });
  assert.deepEqual(await ok('outra', 'GET', `/clientes/${duda}/comprador`), {});
  const set = (who, d) => call(who, 'POST', `/pedidos/${id}/comprador`, d);
  await refused(/outra coisa/, 'dona', 'POST', `/pedidos/${id}/comprador`, { company: false });
  assert.equal((await set('dona', {})).statusCode, 400);
  assert.equal((await set('fabi', { document: '529.982.247-25' })).statusCode, 200);
  assert.equal((await open(id)).order.company, false);
  const seen = JSON.stringify(await open(id, 'rafa')) + JSON.stringify(await ok('rafa', 'GET', '/pedidos'));
  assert.ok(!seen.includes('52998224725') && !seen.includes('12ABC34501DE35'));
  assert.equal((await call('rafa', 'GET', `/clientes/${duda}/comprador`)).statusCode, 403);
  // Apagar o número mantém o que se sabia sobre o cliente.
  assert.equal((await set('dona', { document: '' })).statusCode, 200);
  assert.deepEqual([(await open(id)).order.document, (await open(id)).order.company], [null, false]);
  const plainOrder = await order(lines);
  assert.deepEqual([(await open(plainOrder)).order.document, (await open(plainOrder)).order.company], [null, null]);
});

test('NCM: opcional, com busca pelo nome, e só no que é vendido', async () => {
  const find = async (q, who = 'rafa') => (await ok(who, 'GET', `/ncm?q=${encodeURIComponent(q)}`)).map((r) => r.code);
  assert.ok((await find('vela')).slice(0, 3).includes('34060000'));
  assert.deepEqual(await find('velas'), await find('vela'));
  assert.ok((await find('perfumar ambientes')).includes('33074900'));
  assert.deepEqual(await find('3406.00.00'), ['34060000']);
  assert.deepEqual(await find('xyzabc'), []);
  assert.equal((await call('julia', 'GET', '/ncm?q=vela')).statusCode, 403);
  const d = { name: 'Vela com NCM', unit: 'un', supply: 'estoque', sells: true };
  const { id } = await ok('dona', 'POST', '/itens', { ...d, ncm: '34060000' });
  const ncm = async () => (await ok('dona', 'GET', '/itens')).find((i) => i.id === id).ncm;
  await ok('dona', 'POST', `/itens/${id}`, d);
  assert.equal(await ncm(), '34060000', 'tela antiga, sem o campo, não apaga o código');
  assert.equal((await call('dona', 'POST', `/itens/${id}`, { ...d, ncm: '3406' })).statusCode, 400);
  await ok('dona', 'POST', `/itens/${id}`, { ...d, ncm: '' });
  assert.equal(await ncm(), null);
  const { id: wax } = await ok('dona', 'POST', '/itens', { ...d, name: 'Insumo com NCM', supply: 'compra', sells: false, ncm: '34060000' });
  assert.equal((await ok('dona', 'GET', '/itens')).find((i) => i.id === wax).ncm, null);
});
