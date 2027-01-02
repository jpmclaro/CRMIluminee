import { api, attempt, can, current, frame, go, h, toast, view } from './app.js';
import { bankBox } from './conta.js';
import { REGIME, box, brl, day, field, number, select, text, today } from './negocio.js';

const KIND = { saida: ['Gasto da empresa', 'Aluguel, luz, transporte, ferramenta. Insumos entram em Compras.'], retirada: ['Casa ou retirada', 'Dinheiro que você tirou para si ou conta pessoal paga com o dinheiro da empresa.'], entrada: ['Outra entrada', 'Recebimento que não veio de um pedido.'] };
const shift = (m, n) => { const [y, k] = m.split('-').map(Number), d = new Date(y, k - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const nameOf = (m) => new Date(`${m}-15T12:00`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
const line = (label, value, { strong, className = '' } = {}) => h('div', { className: 'line' }, h(strong ? 'strong' : 'span', {}, label), h(strong ? 'strong' : 'span', { className }, value));


// O que é certo e o que ainda depende do contador, por tipo de empresa.
const BASIS = {
  cpf: 'A conta usa o maior valor entre vendido e recebido, porque não achamos uma regra clara sobre qual dos dois vale. Confirme com um contador.',
  mei: 'A conta usa o maior valor entre vendido e recebido, porque não achamos uma regra clara sobre qual dos dois vale para o MEI. Confirme com um contador.',
  simples: 'Desde janeiro de 2027, o Simples conta a venda, e não o recebimento. Se a nota sair em outro mês, vale a data da nota.',
};
function salesBox({ sales: s, month }) {
  return box(h('h2', {}, 'Vendas do mês'), h('strong', { className: 'big' }, brl(s.total)),
    line('Pessoa física', brl(s.person)), line('Empresas, com CNPJ', brl(s.company)),
    s.unknown > 0 && line('Falta dizer se é pessoa física ou empresa', brl(s.unknown), { className: 'warn' }),
    h('p', { className: 'mut' }, 'Estimativa: conta o total do pedido, com frete, no mês em que foi enviado. Por isso difere do recebido.'),
    month === today().slice(0, 7) && s.ahead > 0 && h('p', { className: 'mut' }, `Você já recebeu ${brl(s.ahead)} de pedidos que ainda não foram enviados. Pergunte ao contador em que mês o sinal deve entrar.`),
    s.list.length > 0 && h('details', {}, h('summary', {}, `Ver os pedidos (${s.list.length})`), ...s.list.map((o) => h('div', { className: 'line' },
      h('span', { className: 'grow' }, h('button', { className: 'link', onclick: () => go('order', o.id) }, `${o.customer} · nº ${o.number}`), h('div', { className: o.company === null ? 'warn' : 'mut' }, `${day(o.on_date)}, ${o.company === null ? 'não informado' : o.company ? 'empresa' : 'pessoa física'}`)), h('span', {}, brl(o.amount))))));
}
function yearBox(y) {
  const owner = can('empresa'), setup = (label) => (owner ? h('button', { onclick: () => go('account') }, label) : h('p', { className: 'mut' }, 'A dona informa isso em Conta.'));
  if (!y.regime) return box(h('h2', {}, `Limite de vendas de ${y.year}`), h('p', {}, 'Diga se a empresa é MEI, Simples ou pessoa física para acompanhar o limite do ano.'), setup('Informar em Conta'));
  return box(h('h2', {}, `Vendas de ${y.year}`), h('p', { className: 'mut' }, REGIME[y.regime]),
    line('Vendido, pelos pedidos enviados', brl(y.sold)), line('Recebido de pedidos', brl(y.received)), y.outside > 0 && line('Vendas fora dos pedidos, informadas em Conta', brl(y.outside)),
    y.limit && line(`Limite do ano${y.partial ? ', proporcional à abertura' : ''}`, brl(y.limit)),
    y.limit && line(y.level === 'passou' ? 'Estimativa: passou do limite em' : 'Estimativa do que ainda cabe', brl(Math.abs(y.left)), { strong: true, className: y.level === 'dentro' ? 'good' : 'warn' }),
    y.level === 'perto' && h('p', { className: 'warn' }, 'Mais de 80% do limite já foi usado. Fale com um contador antes de passar.'),
    y.level === 'passou' && h('p', { className: 'warn' }, 'Fale com um contador: passar do limite muda os impostos e as obrigações.'),
    y.others > 0 && h('p', { className: 'mut' }, `Outras entradas, de ${brl(y.others)}, não foram somadas. Se forem vendas, inclua o valor em Conta.`),
    y.limit && h('p', { className: 'mut' }, BASIS[y.regime]), owner && h('button', { onclick: () => go('account') }, 'Mudar em Conta'));
}

export async function moneyView() {
  const asked = current;
  const [r, account] = await Promise.all([api(`/financeiro${asked ? `?month=${asked}` : ''}`), api('/conta')]);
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
    bankBox(account), salesBox(r), yearBox(r.year),
    box(h('h2', {}, `Falta receber: ${brl(receive)}`), ...r.orders.map((o) => h('div', { className: 'line' }, can('pedidos') ? h('button', { className: 'link', onclick: () => go('order', o.id) }, `${o.customer} · nº ${o.number}`) : h('span', {}, o.customer), h('span', {}, brl(o.amount)))), ...r.incoming.map(bill),
      !receive && h('p', { className: 'mut' }, 'Nada a receber dos pedidos confirmados.')),
    box(h('h2', {}, `Falta pagar: ${brl(owed)}`), ...r.bills.map(bill), !owed && h('p', { className: 'mut' }, 'Nenhuma conta em aberto.')),
    h('details', { className: 'box' }, h('summary', {}, 'Lançar gasto, retirada ou entrada'), form),
    h('details', { open: true }, h('summary', {}, `Movimento do mês (${r.list.length})`), ...r.list.map((m) => h('div', { className: 'line' },
      h('span', { className: 'grow' }, m.source === 'pedido' && can('pedidos') ? h('button', { className: 'link', onclick: () => go('order', m.ref) }, m.description) : m.description, h('div', { className: 'mut' }, `${day(m.on_date)}, ${m.user}${m.kind === 'retirada' ? ', casa' : ''}`)),
      h('span', {}, `${m.kind === 'entrada' ? '+' : '-'} ${brl(m.amount)}`, m.entry && h('button', { className: 'link', 'aria-label': `Estornar ${m.description}`, onclick: act(async () => { if (confirm(`Estornar "${m.description}", ${brl(m.amount)}?`)) await api(`/financeiro/${m.entry}/estornar`, {}); }) }, '×')))))));
}
