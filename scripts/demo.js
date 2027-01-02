// Cria uma empresa de exemplo. Uso: DEMO_SENHA=... npm run demo
import pg from 'pg';
import { createTenant } from '../src/auth.js';
import { createDb } from '../src/db.js';
import { createInbox } from '../src/inbox.js';
import { createFinance } from '../src/finance.js';
import { createOrders } from '../src/orders.js';
import { createStock } from '../src/stock.js';

const { ADMIN_DATABASE_URL, DATABASE_URL, DEMO_SENHA } = process.env;
if (!DEMO_SENHA) { console.error('Defina DEMO_SENHA'); process.exit(1); }
const admin = new pg.Client({ connectionString: ADMIN_DATABASE_URL });
await admin.connect();
const { tenantId, userId } = await createTenant(admin, { tenant: 'Empresa de exemplo', name: 'Demo', email: 'demo@exemplo.test', password: DEMO_SENHA });
await admin.end();
const db = createDb(DATABASE_URL);
const inbox = createInbox(db, {});
const { rows: [ch] } = await db.tenant(tenantId, (c) => c.query(
  "insert into channels (tenant_id, kind, name) values ($1, 'demo', 'Exemplo') returning id", [tenantId]));
const ago = (h) => new Date(Date.now() - h * 3600e3);
for (const [name, kind, h, text, originRef] of [
  ['Ana Souza', 'whatsapp', 1, 'Oi! Vocês fazem topo de bolo de safári? É para 14 de fevereiro.'],
  ['Bruna Lima', 'direct', 20, 'Quanto fica um kit com 30 lembrancinhas de fundo do mar?'],
  ['Carla Dias', 'comentario', 50, 'Amei! Como faço para encomendar?', 'Post: kit jardim encantado'],
  ['Daniela Reis', 'direct', 30, 'Ainda dá tempo de encomendar para sábado?'],
]) await inbox.receive(tenantId, ch.id, { id: `m-${name}`, conversationId: name, name, kind, text, originRef, at: ago(h) });
// Vela por encomenda, home spray para estoque e uma revenda, com a mesma essência nos dois primeiros.
const user = { id: userId, tenantId, role: 'dona' }, stock = createStock(db), orders = createOrders(db);
const item = async (name, unit, supply, more = {}) => (await stock.create(user, { name, unit, supply, sells: supply !== 'compra', ...more })).id;
const wax = await item('Cera vegetal', 'g', 'compra', { buyUnit: 'kg', buyFactor: 1000, minStock: 1000 });
const scent = await item('Essência de lavanda', 'ml', 'compra', { buyUnit: 'frasco', buyFactor: 100, minStock: 50 });
const base = await item('Base para home spray', 'ml', 'compra', { buyUnit: 'litro', buyFactor: 1000 });
const [glass, tin, box, bottle, ribbon] = [await item('Pote de vidro', 'un', 'compra'), await item('Lata dourada', 'un', 'compra'), await item('Caixa kraft', 'un', 'compra', { minStock: 10 }), await item('Frasco spray 200 ml', 'un', 'compra'), await item('Fita de cetim', 'm', 'compra')];
await orders.setPricing(user, { earn: 2600, fixed: 650, hours: 30, fee: 5, profit: 10 });
const holder = await item('Porta-velas de cerâmica', 'un', 'compra', { sells: true, price: 35, minStock: 4, minutes: 5 });
const candle = await item('Vela aromática', 'un', 'encomenda', { price: 42, minutes: 25, parts: [{ item: wax, qty: 150 }, { item: scent, qty: 12 }], options: [
  { grp: 'Recipiente', name: 'Pote de vidro', standard: true, parts: [{ item: glass, qty: 1 }] }, { grp: 'Recipiente', name: 'Lata dourada', priceAdd: 4, parts: [{ item: tin, qty: 1 }] },
  { grp: 'Embalagem', name: 'Caixa kraft', standard: true, parts: [{ item: box, qty: 1 }] }, { grp: 'Embalagem', name: 'Sem embalagem', parts: [] }] });
const spray = await item('Home spray lavanda', 'un', 'estoque', { price: 22, minStock: 5, minutes: 15, parts: [{ item: base, qty: 190 }, { item: scent, qty: 10 }, { item: bottle, qty: 1 }] });
await stock.buy(user, { supplier: 'Casa das Essências', freight: 25, received: true, lines: [{ item: wax, qty: 5000, amount: 140 }, { item: scent, qty: 300, amount: 90 }, { item: base, qty: 2000, amount: 60 }] });
await stock.buy(user, { supplier: 'Embalagens do Centro', received: true, lines: [{ item: glass, qty: 24, amount: 96 }, { item: tin, qty: 10, amount: 55 }, { item: box, qty: 30, amount: 45 }, { item: bottle, qty: 12, amount: 42 }, { item: holder, qty: 8, amount: 120 }] });
await stock.produce(user, spray, 6);
// No dia de Brasília: à noite, o dia em UTC já é o seguinte, e o Financeiro recusa data futura.
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const pick = (await stock.list(user)).find((i) => i.id === candle).options;
const option = (...names) => pick.filter((o) => names.includes(o.name)).map((o) => o.id);
const sell = async (customer, ship, lines, more, pay, ...stages) => {
  const { id } = await orders.create(user, { customer, shipBy: day(ship), lines, extras: [], ...more });
  if (pay) await orders.pay(user, id, pay);
  for (const s of stages) await orders.move(user, id, s);
};
await sell('Elisa Prado', 2, [{ item: spray, qty: 2, price: 55 }, { item: holder, qty: 1, price: 35 }], { freight: 18 }, 163, 'comprar', 'produzir', 'pronto');
await sell('Fábio Nunes', 6, [{ item: candle, qty: 10, price: 42, options: option('Pote de vidro', 'Caixa kraft') }], { notes: 'Etiqueta com o nome Alice' }, 210, 'comprar', 'produzir');
await sell('Gabriela Rocha', 12, [{ item: candle, qty: 20, price: 46, options: option('Lata dourada'), custom: [{ grp: 'Embalagem', name: 'Caixa com fita de cetim', parts: [{ item: box, qty: 1 }, { item: ribbon, qty: 0.5 }] }] }], { eventOn: day(16), notes: 'Chá de bebê, fita verde' }, 400, 'comprar');
const finance = createFinance(db), put = (kind, description, amount, on, paid = true, monthly = false) => finance.add(user, { kind, description, amount, on: day(on), paid, monthly });
await put('saida', 'Internet', 99.9, 0, true, true);
await put('saida', 'MEI', 81, 12, false, true);
await put('retirada', 'Supermercado', 180, 0);
await sell('Helena Costa', 20, [{ item: holder, qty: 6, price: 35 }], {}, 0);
// Vendas já enviadas, para a tela de faturamento.
await sell('Ivo Martins', -3, [{ item: spray, qty: 1, price: 55 }], { company: false }, 55, 'comprar', 'produzir', 'pronto', 'enviado');
await sell('Buffet Jardim', -2, [{ item: holder, qty: 1, price: 480, description: 'Kit de centros de mesa' }], { company: true }, 240, 'comprar', 'produzir', 'pronto', 'enviado');
await orders.setTax(user, { regime: 'mei', outside: 1500, year: Number(day(0).slice(0, 4)) });
await db.close();
console.log('Entre com demo@exemplo.test e a senha de DEMO_SENHA');
