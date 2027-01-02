// Conta corrente: saldo, extrato do banco e a conferência com o que está no CRM.
import { api, attempt, frame, go, h, toast, view } from './app.js';
import { box, brl, day, field, number, select } from './negocio.js';

const SHOWN = 20;
const value = (n) => `${n > 0 ? '+' : '-'} ${brl(Math.abs(n))}`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const waiting = (n) => plural(n, 'linha do extrato espera', 'linhas do extrato esperam');

export function bankBox(r) {
  return box(h('h2', {}, 'Conta corrente'),
    r.account ? h('strong', { className: 'big' }, brl(r.balance)) : h('p', {}, 'Envie o extrato do banco para ver o saldo e conferir se está tudo no CRM.'),
    r.pending?.length > 0 && h('p', { className: 'warn' }, `${waiting(r.pending.length)} você dizer o que é.`),
    h('button', { onclick: () => go('bank') }, r.account ? 'Abrir conta corrente' : 'Começar'));
}

export async function bankView() {
  const r = await api('/conta');
  if (view !== 'bank') return;
  const reload = async () => {
    if (view !== 'bank') return;
    const top = document.querySelector('main')?.scrollTop ?? 0;
    await bankView();
    const main = document.querySelector('main');
    if (main) main.scrollTop = top;
  };
  const act = (fn) => attempt(async (e) => { try { await fn(e); } finally { await reload(); } });

  const upload = async (f, balance) => {
    const o = await api(`/conta/extrato${balance === undefined ? '' : `?saldo=${balance}`}`, null, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: f });
    if (!o.confirm) toast(!o.added ? 'Nada de novo neste extrato' : `${plural(o.added, 'linha nova', 'linhas novas')}. ${o.matched ? `${plural(o.matched, 'conferida', 'conferidas')} sem você precisar fazer nada.` : ''}`);
    return o.confirm;
  };
  const ask = h('div', {});
  // Só no primeiro arquivo: o saldo que o banco escreveu pode faltar ou ser de outro dia.
  const askBalance = (f, { on, balance }) => {
    let v = balance ?? undefined;
    ask.replaceChildren(h('form', { className: 'quote note', onsubmit: act(() => upload(f, v)) },
      field(balance === null ? `Qual era o saldo no fim de ${day(on)}?` : `O saldo no fim de ${day(on)} era este?`, number(v, (x) => { v = x; }, { min: -99999999, step: 0.01, required: true }), balance === null ? 'O arquivo não informa. Veja no aplicativo do banco.' : 'Veio do arquivo. Confira no aplicativo do banco e corrija se for outro.'),
      h('button', { className: 'pri' }, 'Confirmar saldo')));
  };
  const file = h('input', { type: 'file', hidden: true, onchange: () => {
    const f = file.files[0];
    file.value = '';
    if (f) attempt(async () => { const confirm = await upload(f); if (confirm) askBalance(f, confirm); else await reload(); })();
  } });
  const send = h('button', { className: 'pri', onclick: () => file.click() }, 'Enviar extrato do banco');
  const how = h('details', { open: !r.account }, h('summary', {}, 'Como pegar o extrato'),
    h('p', {}, '1. No site ou aplicativo do banco, abra o extrato da conta e escolha o período.'), h('p', {}, '2. Procure Exportar ou Salvar e escolha OFX. Alguns bancos chamam de Money.'),
    h('p', {}, '3. Envie aqui o arquivo que termina em .ofx.'),
    h('p', { className: 'mut' }, 'No Nubank: Área da empresa, Conta PJ, Extrato, Exportar extrato. O arquivo chega por e-mail.'),
    h('p', { className: 'mut' }, 'Pode repetir um período: nada entra duas vezes. Não achou OFX no site? Peça ao banco.'));
  const first = { on: r.account?.opening_on ?? '', balance: r.account?.opening };
  const startForm = h('form', { className: 'quote', onsubmit: act(async () => { await api('/conta/inicio', first); toast('Saldo inicial salvo'); }) },
    h('div', { className: 'pair' }, field('No fim do dia', h('input', { type: 'date', required: true, value: first.on, onchange: (e) => { first.on = e.target.value; } })),
      field('O saldo era', number(first.balance, (v) => { first.balance = v; }, { min: -99999999, step: 0.01, required: true }))), h('button', {}, 'Salvar saldo inicial'));
  const start = h('details', {}, h('summary', {}, r.account ? `Saldo inicial: ${brl(r.account.opening)} em ${day(r.account.opening_on)}` : 'Começar pelo saldo, sem extrato'),
    h('p', { className: 'mut' }, r.account ? 'Se o saldo do CRM não é o do aplicativo do banco, corrija aqui.' : 'O saldo de um dia já terminado, como aparece no banco.'), startForm);
  if (!r.account) return frame('Conta corrente', h('main', { className: 'page' }, box(h('p', {}, 'O CRM lê o extrato, mostra o saldo e confere cada valor com os pedidos, as compras e os gastos.'), send, file, ask, how, start)), { back: 'money' });

  const settle = (l, c) => act(async () => { await api(`/conta/linhas/${l.id}`, { as: c.as, ...(c.ref && { ref: c.ref }), ...(c.source && { source: c.source }) }); toast('Conferido'); });
  const pendingBox = (l) => {
    const into = l.amount > 0, best = l.choices.find((c) => c.first), rest = l.choices.filter((c) => c !== best);
    const plain = into ? [{ as: 'entrada', label: 'Outra entrada' }] : [{ as: 'saida', label: 'Gasto da empresa' }, { as: 'retirada', label: 'Foi para a casa' }];
    if (best?.as !== 'conta' && !rest.some((c) => c.as === 'conta')) rest.push({ as: 'conta', label: 'Só mudou de lugar: aplicação ou outra conta minha' });
    const detail = (c) => `${c.label}${c.fee ? `, com taxa de ${brl(c.fee)}` : c.left && c.left !== l.amount ? `, falta ${brl(c.left)}` : ''}`;
    return h('div', { className: 'quote bankline' }, h('div', { className: 'line' }, h('span', { className: 'grow' }, l.memo, h('div', { className: 'mut' }, day(l.on_date))), h('strong', {}, value(l.amount))),
      h('div', { className: 'actions' }, best && h('button', { className: 'pri', onclick: settle(l, best) }, detail(best)), ...plain.map((c) => h('button', { onclick: settle(l, c) }, c.label)),
        select('', [['', into ? 'É de um pedido ou outra opção' : 'Outra opção'], ...rest.slice(0, 60).map((c, i) => [String(i), detail(c)])], (i) => { if (i !== '') settle(l, rest[i])(); }, { 'aria-label': `Outra opção para ${l.memo}` })));
  };
  const mark = (m, off, label) => h('button', { className: 'link', 'aria-label': `${label}: ${m.description}`, onclick: act(async () => { await api('/conta/fora', { source: m.source, ref: m.id, off }); }) }, label);
  const move = (m, off, label) => h('div', { className: 'line' }, h('span', { className: 'grow' }, m.description, h('div', { className: 'mut' }, `${day(m.on_date)}, ${m.kind === 'entrada' ? '+' : '-'} ${brl(m.amount)}`)), h('span', {}, mark(m, off, label)));
  const more = (list, draw) => [...list.slice(0, SHOWN).map(draw), list.length > SHOWN && h('p', { className: 'mut' }, `E mais ${list.length - SHOWN}, que aparecem conforme você resolve estas.`)];

  frame('Conta corrente', h('main', { className: 'page' },
    box(h('h2', {}, 'Saldo'), h('strong', { className: `huge ${r.balance < 0 ? 'warn' : ''}` }, brl(r.balance)),
      h('p', { className: 'mut' }, r.imported ? `No banco, até ${day(r.until)}: ${brl(r.bank)}.${r.after.length ? ' Depois disso, conta o que o CRM registrou.' : ''}` : `Conta o que o CRM registrou desde ${day(r.until)}. Envie o extrato para conferir.`),
      ...r.gaps.map((g) => h('p', { className: 'warn' }, g.from === g.to ? `Falta o extrato de ${day(g.from)}.` : `Falta o extrato de ${day(g.from)} a ${day(g.to)}.`)),
      !r.gaps.length && !!r.diff && h('p', { className: 'warn' }, `O banco informou ${brl(r.diff.told)} em ${day(r.diff.on)}, e a conta do CRM difere em ${brl(Math.abs(r.diff.amount))}. Confira o saldo inicial abaixo.`),
      send, file, ask, how, start),
    r.imported > 0 && box(h('h2', {}, r.pending.length ? `O que foi? (${r.pending.length})` : 'Tudo conferido'),
      h('p', { className: 'mut' }, r.pending.length ? 'Está no banco e ainda não está no CRM. Um toque resolve cada uma.' : 'Cada linha do extrato está no CRM.'), ...more(r.pending, pendingBox)),
    r.missing.length > 0 && box(h('h2', {}, `Está no CRM, mas não no extrato (${r.missing.length})`), h('p', { className: 'mut' }, 'Se foi em dinheiro, no cartão ou por outra conta, marque. Se foi engano, estorne no Financeiro ou no pedido.'), ...more(r.missing, (m) => move(m, true, 'Não foi por esta conta'))),
    r.after.length > 0 && h('details', { className: 'box' }, h('summary', {}, `Depois do extrato (${r.after.length})`), ...r.after.map((m) => move(m, true, 'Não foi por esta conta'))),
    r.checked.length > 0 && h('details', { className: 'box' }, h('summary', {}, `Conferidas (${r.checked.length})`), ...r.checked.map((l) => h('div', { className: 'line' },
      h('span', { className: 'grow' }, l.transfer ? 'Só mudou de lugar' : l.moves.map((m) => `${m.description}${m.kind === 'retirada' ? ' (casa)' : ''}`).join(' + '), h('div', { className: 'mut' }, `${day(l.on_date)}, no banco: ${l.memo}`)),
      h('span', {}, value(l.amount), h('button', { className: 'link', 'aria-label': `Desfazer ${l.memo}`, onclick: act(async () => { await api(`/conta/linhas/${l.id}/desfazer`, {}); }) }, 'Desfazer'))))),
    r.off.length > 0 && h('details', { className: 'box' }, h('summary', {}, `Fora desta conta (${r.off.length})`), ...r.off.map((m) => move(m, false, 'Foi por esta conta'))),
    r.last && h('button', { onclick: act(async () => { if (confirm(`Tirar o último extrato, de ${day(r.last.from)} a ${day(r.last.to)}? O que você já lançou a partir dele continua no Financeiro.`)) await api('/conta/extrato/desfazer', {}); }) }, 'Enviei o arquivo errado')), { back: 'money' });
}
