import { api, attempt, can, current, frame, go, h, toast, view } from './app.js';
import { box, brl, day, field, number, select, text, today } from './negocio.js';

const KIND = { saida: ['Gasto da empresa', 'Aluguel, luz, transporte, ferramenta. Insumos entram em Compras.'], retirada: ['Casa ou retirada', 'Dinheiro que você tirou para si ou conta pessoal paga com o dinheiro da empresa.'], entrada: ['Outra entrada', 'Recebimento que não veio de um pedido.'] };
const shift = (m, n) => { const [y, k] = m.split('-').map(Number), d = new Date(y, k - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const nameOf = (m) => new Date(`${m}-15T12:00`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
const line = (label, value, { strong, className = '' } = {}) => h('div', { className: 'line' }, h(strong ? 'strong' : 'span', {}, label), h(strong ? 'strong' : 'span', { className }, value));

export async function moneyView() {
  const asked = current;
  const r = await api(`/financeiro${asked ? `?month=${asked}` : ''}`);
  if (view !== 'money' || current !== asked) return;
  const reload = async () => { if (view === 'money' && current === asked) await moneyView(); };
  const act = (fn) => attempt(async () => { try { await fn(); } finally { await reload(); } });
  const d = { kind: 'saida', description: '', amount: undefined, on: today(), paid: true, monthly: false };
  const form = h('form', {});
  const drawForm = () => form.replaceChildren(
    field('O que é', select(d.kind, Object.entries(KIND).map(([k, [label]]) => [k, label]), (v) => { d.kind = v; drawForm(); }), KIND[d.kind][1]),
    h('div', { className: 'pair' }, field('Descrição', text(d.description, (v) => { d.description = v; }, { required: true, maxLength: 120 })), field('Valor', number(d.amount, (v) => { d.amount = v; }, { min: 0.01, step: 0.01, required: true }))),
    h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: d.paid, onchange: (e) => { d.paid = e.target.checked; drawForm(); } }), d.kind === 'entrada' ? 'Já recebi' : 'Já foi pago'),
    field(d.paid ? 'Data' : d.kind === 'entrada' ? 'Recebo em' : 'Vence em', h('input', { type: 'date', required: true, value: d.on, onchange: (e) => { d.on = e.target.value; } })),
    h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: d.monthly, onchange: (e) => { d.monthly = e.target.checked; } }), 'Repete todo mês'),
    h('button', { className: 'pri' }, 'Lançar'));
  drawForm();
  form.onsubmit = act(async () => { await api('/financeiro', { ...d, on: d.on }); toast('Lançado'); });
  const bill = (b) => h('div', { className: 'line' }, h('span', { className: 'grow' }, h('strong', {}, b.description), h('div', { className: b.late ? 'warn' : 'mut' }, [b.due_on ? `${b.late ? 'Venceu' : b.kind === 'entrada' ? 'Previsto para' : 'Vence'} em ${day(b.due_on)}`.replace('para em', 'para') : 'Sem vencimento', b.monthly && 'todo mês', b.kind === 'retirada' && 'casa'].filter(Boolean).join(', '))),
    h('span', {}, brl(b.amount), ' ', h('button', { className: 'link', 'aria-label': `${b.kind === 'entrada' ? 'Recebi' : 'Paguei'}: ${b.description}`, onclick: act(async () => {
      await api(b.source === 'compra' ? `/financeiro/compras/${b.id}/pagar` : `/financeiro/${b.id}/pagar`, {}); toast(b.kind === 'entrada' ? 'Recebimento registrado' : 'Pagamento registrado'); }) }, b.kind === 'entrada' ? 'Recebi' : 'Paguei'),
      b.source !== 'compra' && h('button', { className: 'link', 'aria-label': `Tirar ${b.description}`, onclick: act(async () => { if (confirm(`Tirar "${b.description}"?${b.monthly ? ' Ela deixa de se repetir.' : ''}`)) await api(`/financeiro/${b.id}/estornar`, {}); }) }, '×')));
  const receive = [...r.orders, ...r.incoming].reduce((n, x) => n + x.amount, 0), owed = r.bills.reduce((n, x) => n + x.amount, 0);
  frame('Financeiro', h('main', { className: 'page' },
    h('div', { className: 'row bar' }, h('button', { 'aria-label': 'Mês anterior', onclick: () => go('money', shift(r.month, -1)) }, '←'), h('strong', { className: 'big' }, nameOf(r.month)), h('button', { 'aria-label': 'Mês seguinte', onclick: () => go('money', shift(r.month, 1)) }, '→')),
    box(h('h2', {}, 'Quanto sobrou'), h('strong', { className: `huge ${r.left < 0 ? 'warn' : 'good'}` }, brl(r.left)),
      line('Recebido', brl(r.received)), line(`Gasto da empresa${r.purchases ? `, com ${brl(r.purchases)} em compras` : ''}`, `- ${brl(r.spent)}`),
      r.drawn > 0 && line('Foi para a casa', `- ${brl(r.drawn)}`), r.drawn > 0 && line('Ficou na empresa', brl(r.stayed), { strong: true, className: r.stayed < 0 ? 'warn' : '' }),
      r.drawn > 0 && r.stayed < 0 && h('p', { className: 'warn' }, 'Saiu para a casa mais do que sobrou no mês.')),
    box(h('h2', {}, `Falta receber: ${brl(receive)}`), ...r.orders.map((o) => h('div', { className: 'line' }, can('pedidos') ? h('button', { className: 'link', onclick: () => go('order', o.id) }, `${o.customer} · nº ${o.number}`) : h('span', {}, o.customer), h('span', {}, brl(o.amount)))), ...r.incoming.map(bill),
      !receive && h('p', { className: 'mut' }, 'Nada a receber dos pedidos confirmados.')),
    box(h('h2', {}, `Falta pagar: ${brl(owed)}`), ...r.bills.map(bill), !owed && h('p', { className: 'mut' }, 'Nenhuma conta em aberto.')),
    h('details', { className: 'box' }, h('summary', {}, 'Lançar gasto, retirada ou entrada'), form),
    h('details', { open: true }, h('summary', {}, `Movimento do mês (${r.list.length})`), ...r.list.map((m) => h('div', { className: 'line' },
      h('span', { className: 'grow' }, m.source === 'pedido' && can('pedidos') ? h('button', { className: 'link', onclick: () => go('order', m.ref) }, m.description) : m.description, h('div', { className: 'mut' }, `${day(m.on_date)}, ${m.user}${m.kind === 'retirada' ? ', casa' : ''}`)),
      h('span', {}, `${m.kind === 'entrada' ? '+' : '-'} ${brl(m.amount)}`, m.entry && h('button', { className: 'link', 'aria-label': `Estornar ${m.description}`, onclick: act(async () => { if (confirm(`Estornar "${m.description}", ${brl(m.amount)}?`)) await api(`/financeiro/${m.entry}/estornar`, {}); }) }, '×')))))));
}
