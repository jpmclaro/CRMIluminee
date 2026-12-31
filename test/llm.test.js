import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { createDb } from '../src/db.js';
import { taskOf } from '../src/agent.js';
import { evaluate } from '../scripts/llm/avaliar.js';
import { PEDIDOS } from '../scripts/llm/pedidos.js';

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

test('os 30 pedidos têm solução e a divisão de tarefas é a prevista', async () => {
  assert.equal(PEDIDOS.length, 30);
  for (const p of PEDIDOS) {
    assert.equal(taskOf(p.texto), p.tarefa, p.texto);
    const r = await evaluate({ admin, db, engine: ideal(p), pedido: p });
    assert.ok(r.ok, `${p.texto}: ${[...r.erros, ...r.indevidas]}`);
  }
});

test('motor parado erra todos os pedidos, e mudança não pedida é grave', async () => {
  for (const p of PEDIDOS) {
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
