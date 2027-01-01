import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, hourly, ready, suggest } from '../public/preco.js';

// R$ 2.600 por mês em 30 h por semana (130 h por mês) e R$ 650 fixos: R$ 20 + R$ 5 por hora.
const rule = { earn: 2600, fixed: 650, hours: 30, fee: 5, profit: 10 };

test('a hora paga o ganho dela e os gastos fixos', () => {
  const h = hourly(rule);
  assert.equal(Math.round(h.work * 100) / 100, 20);
  assert.equal(Math.round(h.fixed * 100) / 100, 5);
  assert.equal(ready({ ...rule, hours: 0 }), false);
  assert.equal(ready({}), false);
});

test('o preço sugerido cobre tudo e deixa o lucro pedido', () => {
  // 9 de insumos + 24 min a R$ 25/h = 19; 19 / 0,85 = 22,35, que sobe para 22,50
  const s = suggest(rule, { materials: 9, minutes: 24 });
  assert.equal(s.price, 22.5);
  assert.equal(check(rule, { total: 22.5, materials: 9, minutes: 24 }).level, 'bom');
  for (const materials of [0.3, 2, 9, 77.77, 400]) for (const minutes of [0, 1, 12, 95]) for (const freight of [0, 18]) {
    const { price } = suggest(rule, { materials, minutes, freight });
    assert.equal(check(rule, { total: price + freight, freight, materials, minutes }).level, 'bom', `${materials} ${minutes} ${freight}`);
  }
  assert.equal(suggest({ ...rule, fee: 0, profit: 0 }, { materials: 0.3, minutes: 0 }).price, 0.3);
});

test('separa prejuízo, tempo mal pago e lucro menor', () => {
  const at = (total) => check(rule, { total, materials: 9, minutes: 24 });
  assert.equal(at(9).level, 'perda');
  assert.equal(at(15).level, 'pouco');
  // 15 - 0,75 de taxa - 9 - 2 de fixos = 3,25 por 24 min
  assert.equal(at(15).perHour, 8.13);
  assert.equal(at(21).level, 'justo');
  assert.equal(check(rule, { total: 20, materials: 10, minutes: 0 }).perHour, null);
});
