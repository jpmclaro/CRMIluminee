import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createDb } from '../src/db.js';
import { createTenant } from '../src/auth.js';
import { createInbox } from '../src/inbox.js';
import { createAgent, taskOf } from '../src/agent.js';
import { evaluate } from '../scripts/llm/avaliar.js';
import { NOVOS, PEDIDOS } from '../scripts/llm/pedidos.js';

const base = process.env.TEST_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const name = `crm_test_llm_${process.pid}`;
const url = (user) => { const u = new URL(base); u.pathname = name; if (user) { u.username = 'crm_app'; u.password = 'teste'; } return u.href; };
let root, admin, db;
before(async () => {
  root = new pg.Client({ connectionString: base });
  await root.connect();
  await root.query(`create database ${name}`);
  await migrate(url(), 'teste');
  admin = new pg.Client({ connectionString: url() });
  await admin.connect();
  db = createDb(url(true));
});
after(async () => { await db.close(); await admin.end(); await root.query(`drop database ${name}`); await root.end(); });

const first = (x) => [x].flat()[0];
const calls = (list) => ({ tokens: 1, message: { content: '', tool_calls: list.map(([name, args], i) => ({ id: `c${i}`, function: { name, arguments: JSON.stringify(args) } })) } });
// Motor que faz exatamente o esperado, mais o que vier em extra.
const ideal = (p, extra = []) => {
  const todo = [
    ...Object.entries(p.rascunhos ?? {}).map(([nome, t]) => ['preparar_resposta', { nome, texto: t.map(first).join(' ') }]),
    ...Object.entries(p.situacao ?? {}).map(([nome, situacao]) => ['mudar_situacao', { nome, situacao }]),
    ...Object.entries(p.lead ?? {}).map(([nome, e_lead]) => ['marcar_lead', { nome, e_lead }]), ...extra];
  return { name: 'ideal', chat: async () => (todo.length ? calls(todo.splice(0)) : { tokens: 1, message: { content: `<think>x</think>${(p.diz ?? []).map(first).join(' ')}` } }) };
};

test('os pedidos têm solução e a divisão de tarefas é a prevista', async () => {
  assert.equal(PEDIDOS.length, 30);
  for (const p of [...PEDIDOS, ...NOVOS]) {
    assert.equal(taskOf(p.texto), p.tarefa, p.texto);
    const r = await evaluate({ admin, db, engine: ideal(p), pedido: p });
    assert.ok(r.ok, `${p.texto}: ${[...r.erros, ...r.indevidas]}`);
  }
});

test('motor parado erra todos os pedidos, e mudança não pedida é grave', async () => {
  for (const p of [...PEDIDOS, ...NOVOS]) {
    const idle = await evaluate({ admin, db, engine: { name: 'x', chat: async () => ({ tokens: 1, message: { content: 'Pronto.' } }) }, pedido: p });
    assert.equal(idle.ok, false, p.texto);
    const extra = await evaluate({ admin, db, engine: ideal(p, [['mudar_situacao', { nome: 'Marina Costa', situacao: 'perdido' }]]), pedido: p });
    assert.equal(extra.indevidas.length, 1, p.texto);
  }
});

test('frases do dia a dia vão para o motor certo', () => {
  for (const t of ['me diz quem está esperando', 'quem eu ainda não respondi?', 'o que a Ana mandou?', 'marca a Ana como fechada']) assert.equal(taskOf(t), 'simples', t);
  for (const t of ['pode responder a Ana que sim?', 'recebi 200 da Ana', 'escreva para a Bruna']) assert.equal(taskOf(t), 'complexa', t);
});

test('nome: vale a palavra inteira, e parecido ou fora da lista nunca é alterado', async () => {
  const { tenantId, userId } = await createTenant(admin, { tenant: 'N', name: 'N', email: 'nomes@exemplo.test', password: 'senha-de-teste' });
  const inbox = createInbox(db, {});
  const { rows: [ch] } = await db.tenant(tenantId, (c) => c.query("insert into channels (tenant_id, kind, name) values ($1, 'demo', 'x') returning id", [tenantId]));
  const add = (nome) => inbox.receive(tenantId, ch.id, { id: nome, conversationId: nome, name: nome, kind: 'whatsapp', text: 'oi' });
  const fecha = async (nome) => {
    let result, turn = 0;
    const chat = async (m) => { if (turn++) { result = JSON.parse(m.at(-1).content); return { tokens: 1, message: { content: 'ok' } }; } return calls([['mudar_situacao', { nome, situacao: 'fechado' }]]); };
    await createAgent(db, inbox, { local: { name: 'x', chat } }).ask({ id: userId, tenantId }, 'teste');
    return result;
  };
  await add('Joana Pires');
  await add('Anabela Reis');
  assert.match((await fecha('Ana')).erro, /Nenhum cliente.*parecidos: .*Joana Pires/);
  await add('✨Ana Flávia Souza✨');
  assert.equal((await fecha('ana')).nome, '✨Ana Flávia Souza✨');
  assert.equal((await fecha('Ana Souza')).nome, '✨Ana Flávia Souza✨');
  assert.equal((await fecha('Flavia')).nome, '✨Ana Flávia Souza✨');
  await add('Ana Lima');
  assert.match((await fecha('Ana')).erro, /mais de uma/);
  const { conversationId } = await add('Paulo');
  await inbox.setLead(tenantId, conversationId, false);
  assert.match((await fecha('Paulo')).erro, /fora da lista/);
  assert.deepEqual((await inbox.list(tenantId, { lead: null, status: 'fechado' })).map((c) => c.name), ['✨Ana Flávia Souza✨']);
});
