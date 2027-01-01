// A conta do preço. Usada pelas telas e pelos testes; não depende de nada.
// rule: o que a dona informou. earn (quanto quer ganhar por mês), fixed (gastos fixos por mês),
// hours (horas de trabalho por semana), fee e profit (% do preço).
const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const WEEKS = 52 / 12;

export const ready = (rule) => !!rule && rule.hours > 0;
// Cada hora de trabalho paga o ganho dela e uma parte dos gastos fixos.
export function hourly(rule) {
  const hours = rule.hours * WEEKS;
  return { work: rule.earn / hours, fixed: rule.fixed / hours };
}

// Sobe para o próximo múltiplo de R$ 0,50; em preço baixo, de R$ 0,05, para não inflar lembrancinhas.
const round = (n) => { const step = n < 10 ? 20 : 2; return Math.ceil(cents(n) * step - 1e-9) / step; };

export function suggest(rule, { materials, minutes, freight = 0 }) {
  const h = hourly(rule), time = minutes / 60;
  const work = time * h.work, fixed = time * h.fixed;
  // Taxas e lucro são parte do preço, por isso dividem em vez de somar. O frete é repassado: paga taxa, mas não dá lucro.
  const goods = (materials + work + fixed + freight * (rule.fee / 100)) / (1 - (rule.fee + rule.profit) / 100);
  return { materials, work, fixed, price: round(goods) };
}

// O que sobra de um preço já definido. total inclui o frete e já tem o desconto.
export function check(rule, { total, freight = 0, materials, minutes }) {
  const h = hourly(rule), time = minutes / 60, work = time * h.work, fixed = time * h.fixed;
  const fee = total * (rule.fee / 100), after = total - freight - fee - materials;
  const left = after - fixed - work, goal = (total - freight) * (rule.profit / 100);
  return { fee: cents(fee), fixed: cents(fixed), work: cents(work), left: cents(left),
    // Quanto ela recebe por hora, depois de tudo pago.
    perHour: time ? cents((after - fixed) / time) : null, wanted: cents(h.work),
    level: after < -0.005 ? 'perda' : left < -0.005 ? 'pouco' : left < goal - 0.005 ? 'justo' : 'bom' };
}
