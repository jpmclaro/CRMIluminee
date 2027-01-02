// Pedidos, compras e estoque. As peças comuns das telas vêm de app.js.
import { kindOf, plain, show } from './documento.js';
import { check, hourly, ready, suggest } from './preco.js';
import { api, attempt, can, current, drafts, frame, go, h, me, mediaUrl, toast, view, when } from './app.js';

export const brl = (n) => Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const num = (n) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
export const day = (d) => d && d.split('-').reverse().slice(0, 2).join('/');
export const today = () => new Date().toLocaleDateString('sv-SE');
const daysTo = (d) => Math.round((Date.parse(d) - Date.parse(today())) / 864e5);
const clean = (n) => Math.round(n * 1000) / 1000;
const SUPPLY = {
  compra: ['Comprado pronto', 'Mercadoria de revenda, matéria-prima ou embalagem. Tem estoque.'],
  encomenda: ['Feito para cada pedido', 'Não fica em estoque. O pedido usa os insumos da composição.'],
  estoque: ['Feito antes, para ter em estoque', 'Você registra a produção: os insumos saem e o produto entra no estoque.'],
  servico: ['Serviço', 'Sem estoque. Exemplo: arte ou montagem.'],
};
const stocked = (i) => ['compra', 'estoque'].includes(i?.supply);
export const field = (label, input, hint) => h('label', { className: 'field' }, label, input, hint && h('small', {}, hint));
export const number = (value, oninput, props = {}) => h('input', { type: 'number', min: 0, step: 'any', inputMode: 'decimal', value: value ?? '', ...props, oninput: (e) => oninput(e.target.value === '' ? undefined : Number(e.target.value)) });
export const text = (value, oninput, props = {}) => h('input', { value: value ?? '', autocomplete: 'off', ...props, oninput: (e) => oninput(e.target.value) });
export const select = (value, options, onchange, props = {}) => h('select', { ...props, onchange: (e) => onchange(e.target.value) },
  ...options.map(([v, label]) => h('option', { value: v, selected: v === (value ?? '') }, label)));
export const box = (...kids) => h('section', { className: 'box' }, ...kids);
// Ao comprar, a pessoa pensa em kg ou em caixas. No estoque, o saldo continua na unidade de uso.
const toBuy = (i) => (i.buy_unit ? `${num(Math.ceil(clean(i.qty / i.buy_factor)))} ${i.buy_unit.length > 3 ? '× ' : ''}${i.buy_unit}` : `${num(i.qty)} ${i.unit}`);

/* ---------- Kanban ---------- */

export function orderCard(o) {
  const left = o.ship_by && daysTo(o.ship_by), sent = o.stage === 'enviado';
  return [h('button', { onclick: () => go('order', o.id) }, `${o.customer} · nº ${o.number}`), h('p', {}, o.title ?? ''),
    h('div', { className: 'row' },
      h('span', { className: o.ship_by && !sent && left <= 3 ? 'warn' : 'mut' }, sent ? `Enviado em ${when(o.sent_at).slice(0, 5)}` : !o.ship_by ? 'Sem data de envio' : left < 0 ? `Atrasado desde ${day(o.ship_by)}` : `Enviar até ${day(o.ship_by)}`),
      'total' in o && (o.total > o.paid ? h('span', { className: 'mut' }, `Falta ${brl(o.total - o.paid)}`) : h('span', { className: 'mut' }, 'Pago'))),
    o.missing > 0 && h('span', { className: 'warn' }, o.missing === 1 ? 'Falta 1 item no estoque' : `Faltam ${o.missing} itens no estoque`)];
}
const since = (d) => Math.floor((Date.now() - new Date(d)) / 864e5);
// Depois de dois dias sem resposta, ela decide se manda um lembrete.
const quoteState = (sent, answered, changed) => {
  if (!sent) return ['Ainda não enviado', 'mut'];
  if (changed) return ['Alterado depois do envio', 'warn'];
  if (answered) return ['O cliente respondeu', 'good'];
  const n = since(sent);
  return [n < 1 ? 'Enviado hoje' : n === 1 ? 'Enviado há 1 dia' : `Sem resposta há ${n} dias`, n >= 2 ? 'warn' : 'mut'];
};
export function quoteLine(q) {
  const [label, tone] = quoteState(q.sent_at, q.answered, q.changed);
  return h('div', {}, h('button', { className: 'more', onclick: () => go('order', q.id) }, `Orçamento nº ${q.number} · ${brl(q.total)}`), h('span', { className: tone }, label));
}
export const canMove = (from, to) => from !== to && me.moves.includes(from) && me.moves.includes(to);
export async function moveOrder(id, stage) {
  const { negative } = await api(`/pedidos/${id}/etapa`, { stage });
  toast(negative?.length ? `Pedido atualizado. O saldo ficou negativo em ${negative.join(', ')}: lance a compra ou corrija a contagem.` : 'Pedido atualizado');
}

/* ---------- Pedido ---------- */

const optionsText = (l) => l.options.map((o) => `${o.grp}: ${o.name}${o.custom ? ' (só neste pedido)' : ''}`).join(' · ');
const DID = {
  criou: () => 'criou o pedido', comprador: (d) => (d.empresa ? 'marcou o cliente como empresa' : 'marcou o cliente como pessoa física'), documento: (d) => (d.apagou ? 'apagou o CPF ou CNPJ' : 'informou o CPF ou CNPJ'), orcou: () => 'criou o orçamento', enviou: (d) => `enviou o orçamento${can('valores') ? ` de ${brl(d.valor)}` : ''}`, aprovou: (d) => `marcou que o cliente aprovou${can('valores') ? ` ${brl(d.valor)}` : ''}`, alterou: (d) => `alterou o pedido${d.para !== undefined && can('valores') ? `, de ${brl(d.de)} para ${brl(d.para)}` : ''}`,
  moveu: (d, names) => `passou de ${names[d.de]} para ${names[d.para]}`, cancelou: () => 'cancelou o pedido',
  recebeu: (d) => (can('valores') ? `registrou ${brl(d.valor)}` : 'registrou um pagamento'), estornou: (d) => (can('valores') ? `estornou ${brl(d.valor)}` : 'estornou um pagamento'),
};
const documentInput = (value, oninput) => text(show(value), (v) => oninput(v), { maxLength: 20, autocapitalize: 'characters', placeholder: '000.000.000-00', 'aria-label': 'CPF ou CNPJ' });
function documentForm(value, act, save) {
  let typed = value ?? '';
  return h('form', { className: 'inline', onsubmit: act(async () => { await save(typed); toast(plain(typed) ? 'CPF ou CNPJ salvo' : 'CPF ou CNPJ apagado'); }) }, documentInput(value, (v) => { typed = v; }), h('button', {}, 'Salvar'));
}
export async function orderView() {
  const id = current;
  const [r, { stages }, rule] = await Promise.all([api(`/pedidos/${id}`), api('/pedidos'), getRule()]);
  if (view !== 'order' || current !== id) return;
  const { order: o, lines, needs, events, missing, payments, photos } = r;
  const names = { produzir: 'Em produção', ...Object.fromEntries(stages.map((s) => [s.id, s.name])) };
  const reload = () => view === 'order' && current === id && orderView();
  const act = (fn) => attempt(async (e) => { try { await fn(e); } finally { await reload(); } });
  const quote = o.stage === 'orcamento', canceled = o.stage === 'cancelado', edit = can('pedidos-editar') && !canceled, charge = (can('pedidos-editar') || can('financeiro')) && !canceled && !quote;
  const stage = quote ? '' : select(o.stage, [[o.stage, names[o.stage]], ...stages.filter((s) => canMove(o.stage, s.id)).map((s) => [s.id, s.name])], act((v) => moveOrder(id, v)), { 'aria-label': 'Etapa do pedido' });
  const amount = number(o.total > o.paid ? clean(o.total - o.paid) : undefined, () => {}, { min: 0.01, step: 0.01, required: true, 'aria-label': 'Valor recebido' });
  const giveBack = h('input', { type: 'checkbox', checked: true });
  frame(`${quote ? 'Orçamento' : 'Pedido'} nº ${o.number}`, h('main', { className: 'page' },
    box(h('div', { className: 'row' }, h('strong', { className: 'big' }, o.customer), canceled ? h('span', { className: 'warn' }, 'Cancelado') : stage),
      !canceled && missing.length > 0 && h('p', { className: 'warn' }, `Falta no estoque: ${missing.join(', ')}`),
      h('p', {}, [o.ship_by ? `Enviar até ${day(o.ship_by)}` : 'Sem data de envio', o.event_on && `festa ou uso em ${day(o.event_on)}`].filter(Boolean).join(', ')),
      o.address && h('p', { className: 'pre' }, o.address),
      charge || (quote && edit) ? h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: !!o.company, disabled: !!o.document, onchange: act((e) => api(`/pedidos/${id}/comprador`, { company: e.target.checked })) }), 'O cliente é empresa e compra com CNPJ') : o.company && h('p', { className: 'mut' }, 'Cliente com CNPJ'),
      (charge || (quote && edit)) && h('details', {}, h('summary', {}, o.document ? `${o.document.length === 11 ? 'CPF' : 'CNPJ'} ${show(o.document)}` : 'Informar CPF ou CNPJ, para a nota'), documentForm(o.document, act, (document) => api(`/pedidos/${id}/comprador`, { document }))),
      charge && o.company === null && h('p', { className: 'mut' }, 'Ainda não informado se é pessoa física ou empresa. ', h('button', { className: 'link', onclick: act(() => api(`/pedidos/${id}/comprador`, { company: false })) }, 'É pessoa física')),
      h('div', { className: 'actions' },
        r.conversation && h('button', { onclick: () => go('open', r.conversation) }, 'Abrir conversa'),
        edit && ['orcamento', 'sinal', 'comprar'].includes(o.stage) && h('button', { onclick: () => go('editorder', id) }, quote ? 'Alterar orçamento' : 'Alterar pedido'))),
    quote && quoteBox(r, act),
    box(h('h2', {}, 'Itens'), ...lines.map((l) => h('div', { className: 'line' }, h('div', {}, h('strong', {}, `${num(l.qty)} × ${l.description}`), l.options.length > 0 && h('div', { className: 'mut' }, optionsText(l))), 'price' in l && h('span', {}, brl(l.qty * l.price)))),
      o.notes && h('p', { className: 'pre note' }, o.notes),
      o.image_id && h('a', { href: `/api/pedidos/${id}/imagem`, target: '_blank', rel: 'noopener' }, h('img', { className: 'art', src: `/api/pedidos/${id}/imagem?${o.image_id}`, alt: 'Imagem de referência do pedido' })),
      edit && photos?.length > 0 && h('details', {}, h('summary', {}, o.image_id ? 'Trocar a imagem de referência' : 'Escolher uma imagem da conversa para a produção seguir'),
        h('div', { className: 'thumbs' }, ...photos.map((m) => h('button', { 'aria-pressed': String(m === o.image_id), 'aria-label': m === o.image_id ? 'Tirar esta imagem' : 'Usar esta imagem', onclick: act(() => api(`/pedidos/${id}/imagem`, { message: m === o.image_id ? null : m })) }, h('img', { src: mediaUrl(m), alt: '', loading: 'lazy' })))))),
    o.quote && !quote && h('details', {}, h('summary', {}, `Orçamento enviado${o.approved_at ? `, aprovado em ${when(o.approved_at)}` : ''}`), h('p', { className: 'pre note' }, o.quote.text)),
    payments && box(h('h2', {}, quote ? 'Valor' : 'Pagamento'),
      o.freight > 0 && h('div', { className: 'line' }, 'Frete', h('span', {}, brl(o.freight))), o.discount > 0 && h('div', { className: 'line' }, 'Desconto', h('span', {}, `- ${brl(o.discount)}`)),
      h('div', { className: 'line' }, h('strong', {}, 'Total'), h('strong', {}, brl(o.total))),
      ...(quote ? [] : payments).map((p) => h('div', { className: 'line' }, h('span', {}, `Recebido em ${when(p.created_at)} `, h('span', { className: 'mut' }, p.user)), h('span', {}, brl(p.amount), ' ',
        charge && h('button', { className: 'link', onclick: act(async () => { if (confirm(`Estornar ${brl(p.amount)}? O registro continua no histórico.`)) await api(`/pedidos/${id}/estornar`, { payment: p.id }); }) }, 'Estornar')))),
      quote ? '' : o.total > o.paid ? h('div', { className: 'line' }, h('strong', {}, 'Falta receber'), h('strong', { className: 'warn' }, brl(o.total - o.paid))) : h('p', { className: 'mut' }, 'Tudo recebido.'),
      charge && o.total > o.paid && h('form', { className: 'inline', onsubmit: act(async () => { await api(`/pedidos/${id}/pagamentos`, { amount: Number(amount.value) }); toast('Pagamento registrado'); }) }, amount, h('button', { className: 'pri' }, 'Registrar pagamento'))),
    !canceled && 'cost' in r && priceBox(rule, { total: o.total, freight: o.freight, materials: r.cost, minutes: lines.reduce((n, l) => n + l.qty * (l.minutes ?? 0), 0), costless: r.costless,
      timeless: lines.filter((l) => l.minutes === null && !['compra', 'servico'].includes(l.supply)).map((l) => l.description) }),
    needs.length > 0 && box(h('h2', {}, 'O que este pedido usa'), ...needs.map((n) => h('div', { className: 'line' }, h('span', {}, n.name, n.extra && h('span', { className: 'mut' }, ' (acrescentado)')),
      h('span', {}, `${num(n.qty)} ${n.unit} `, !o.consumed_at && h('span', { className: 'mut' }, `de ${num(n.on_hand)} em estoque`)))), o.consumed_at && h('p', { className: 'mut' }, 'Já saiu do estoque.')),
    h('details', {}, h('summary', {}, 'Histórico'), ...events.map((e) => h('p', { className: 'mut' }, `${e.user} ${DID[e.detail.acao]?.(e.detail, names) ?? ''}, ${when(e.created_at)}`))),
    edit && h('details', {}, h('summary', {}, quote ? 'O cliente não quis' : 'Cancelar pedido'), o.paid > 0 && h('p', { className: 'warn' }, `Há ${brl(o.paid)} recebidos. Se devolver o dinheiro, estorne o pagamento antes.`),
      o.consumed_at && h('label', { className: 'check' }, giveBack, 'Devolver os itens ao estoque'),
      h('button', { onclick: act(async () => { if (confirm(quote ? `Descartar o orçamento nº ${o.number}?` : `Cancelar o pedido nº ${o.number}?`)) { await api(`/pedidos/${id}/cancelar`, { giveBack: giveBack.checked }); toast(quote ? 'Orçamento descartado' : 'Pedido cancelado'); } }) }, quote ? 'Descartar orçamento' : 'Cancelar pedido'))), { back: 'kanban' });
}

function quoteText(r, deposit, until) {
  const o = r.order;
  return [`Orçamento nº ${o.number}`, '', ...r.lines.map((l) => `• ${num(l.qty)} × ${l.description}${l.options.length ? ` (${l.options.map((x) => x.name).join(', ')})` : ''}: ${brl(l.qty * l.price)}`),
    o.freight > 0 && `Frete: ${brl(o.freight)}`, o.discount > 0 && `Desconto: ${brl(o.discount)}`, `Total: ${brl(o.total)}`, '', o.ship_by && `Envio até ${day(o.ship_by)}.`,
    deposit > 0 && `Para confirmar, o sinal é de ${brl(deposit)}.`, until && `Este orçamento vale até ${day(until)}.`].filter((x) => x !== false && x != null && x !== 0).join('\n');
}
function quoteBox(r, act) {
  const o = r.order, q = o.quote, photo = r.channel === 'whatsapp';
  const d = { deposit: Math.round(o.total * 50) / 100, until: new Date(Date.now() + 7 * 864e5).toLocaleDateString('sv-SE') };
  const body = h('textarea', { rows: 9, value: quoteText(r, d.deposit, d.until), 'aria-label': 'Texto do orçamento', maxLength: 4000 });
  const fill = () => { body.value = quoteText(r, d.deposit, d.until); };
  const seen = h('div', {});
  const file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', onchange: () => {
    seen.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src));
    seen.replaceChildren(...(file.files[0] ? [h('img', { className: 'art', alt: 'Mockup escolhido', src: URL.createObjectURL(file.files[0]) })] : []));
  } });
  const send = act(async () => {
    if (file.files[0]) await api(`/pedidos/${o.id}/orcamento/imagem`, null, { method: 'POST', body: file.files[0], headers: { 'content-type': file.files[0].type, 'x-nome': encodeURIComponent(file.files[0].name), 'x-texto': encodeURIComponent(body.value), 'x-validade': d.until } });
    else await api(`/pedidos/${o.id}/orcamento`, { text: body.value, until: d.until });
    toast('Orçamento enviado');
  });
  const copy = () => { body.select(); document.execCommand('copy'); toast('Texto copiado'); };
  const [label, tone] = quoteState(q?.sent_at, r.answered, q?.changed), late = q && !r.answered && !q.changed && since(q.sent_at) >= 2;
  const ask = q?.changed ? 'O orçamento mudou depois do envio. O cliente aprovou a versão atual?' : q ? `O cliente aprovou ${brl(o.total)}?` : 'O orçamento não foi enviado por aqui. O cliente aprovou mesmo assim?';
  const answer = h('div', { className: 'actions' }, h('button', { className: q ? 'pri' : '', onclick: act(async () => { if (confirm(ask)) { await api(`/pedidos/${o.id}/aprovar`, {}); toast('Aprovado. Agora é um pedido.'); } }) }, 'O cliente aprovou'),
      late && r.conversation && h('button', { onclick: () => { drafts.set(r.conversation, `Oi, ${o.customer.split(' ')[0]}! Conseguiu ver o orçamento? Se quiser mudar alguma coisa, me avise.`); go('open', r.conversation); } }, 'Escrever lembrete'));
  const form = h('details', { open: !q || !!q.changed }, h('summary', {}, q ? 'Enviar de novo' : 'Enviar ao cliente'), h('form', { className: 'quote', onsubmit: send },
      h('div', { className: 'pair' }, field('Sinal', number(d.deposit, (v) => { d.deposit = v; fill(); }, { step: 0.01 })), field('Válido até', h('input', { type: 'date', value: d.until, onchange: (e) => { d.until = e.target.value; fill(); } }))),
      r.conversation && photo && field('Imagem do mockup', file, 'Vai junto com o texto e fica no pedido para a produção seguir.'), seen, field('Mensagem', body),
      r.conversation ? h('button', { className: 'pri' }, 'Enviar na conversa') : h('button', { type: 'button', onclick: copy }, 'Copiar texto')));
  return box(h('div', { className: 'line' }, h('h2', {}, q ? 'Resposta do cliente' : 'Envio ao cliente'), h('span', { className: tone }, label)),
    q?.until && daysTo(q.until) < 0 && h('p', { className: 'warn' }, `A validade terminou em ${day(q.until)}.`),
    ...(q ? [answer, form] : [form, answer]));
}

// Lista de insumos com quantidade: serve à composição, às opções e ao que se acrescenta em um pedido.
function partsEditor(list, items, label, changed) {
  const el = h('div', { className: 'parts', oninput: () => changed?.(), onchange: () => changed?.() });
  const choices = items.filter(stocked);
  const draw = () => el.replaceChildren(...list.map((p, i) => h('div', { className: 'part' },
    select(p.item, [['', 'Escolha'], ...choices.map((c) => [c.id, c.name])], (v) => { p.item = v; draw(); }, { required: true, 'aria-label': 'Insumo' }),
    number(p.qty, (v) => { p.qty = v; }, { min: 0.001, required: true, 'aria-label': 'Quantidade' }), h('span', { className: 'mut' }, choices.find((c) => c.id === p.item)?.unit ?? ''),
    h('button', { type: 'button', 'aria-label': 'Tirar insumo', onclick: () => { list.splice(i, 1); draw(); changed?.(); } }, '×'))),
    choices.length ? h('button', { type: 'button', onclick: () => { list.push({ item: '' }); draw(); } }, label) : h('p', { className: 'mut' }, 'Cadastre antes os insumos em Estoque.'));
  draw();
  return el;
}

const groupsOf = (item) => [...new Set(item.options.map((o) => o.grp))];
// O número decide se é empresa. Enquanto não é válido, vale a marca.
function buyerFields(d) {
  const firm = h('input', { type: 'checkbox', checked: d.company, disabled: !!kindOf(d.document), onchange: (e) => { d.company = e.target.checked; } }), hint = h('small', {});
  const input = documentInput(d.document, (v) => {
    d.document = v;
    const kind = kindOf(v);
    firm.disabled = !!kind;
    if (kind) d.company = firm.checked = kind === 'cnpj';
    hint.className = ''; hint.textContent = kind ? `${kind.toUpperCase()} válido` : '';
  });
  input.onchange = () => { if (plain(d.document) && !kindOf(d.document)) { hint.className = 'warn'; hint.textContent = 'Este número não é válido. Confira ou deixe em branco.'; } };
  return h('div', {}, h('label', { className: 'field' }, 'CPF ou CNPJ (opcional)', input, hint), h('label', { className: 'check' }, firm, 'O cliente é empresa e compra com CNPJ'));
}
export async function orderForm() {
  const from = current, screen = view, editing = screen === 'editorder', quote = screen === 'newquote';
  const [items, old, conv, rule] = await Promise.all([api('/itens'), editing ? api(`/pedidos/${from}`) : null, !editing && from ? api(`/conversas/${from}`) : null, getRule()]);
  const last = conv ? await api(`/clientes/${conv.conversation.lead_id}/comprador`) : {};
  if (view !== screen || current !== from) return;
  const byId = new Map(items.map((i) => [i.id, i])), sells = items.filter((i) => i.sells);
  // pick: opção escolhida em cada grupo. custom: a que vale só para este pedido.
  const lineFor = (item) => ({ item: item?.id ?? '', description: '', qty: 1, pick: Object.fromEntries((item ? groupsOf(item) : []).map((g) => [g, item.options.find((o) => o.grp === g && o.standard)?.id ?? ''])), custom: {}, price: item?.price ?? undefined, minutes: item?.minutes ?? undefined });
  const d = { customer: '', eventOn: '', shipBy: '', address: '', notes: '', company: !!last.company, document: last.document ?? '', freight: undefined, discount: undefined, lines: [lineFor(null)], extras: [] };
  if (old) {
    const o = old.order;
    Object.assign(d, { customer: o.customer, eventOn: o.event_on ?? '', shipBy: o.ship_by ?? '', address: o.address, notes: o.notes, freight: o.freight || undefined, discount: o.discount || undefined,
      extras: old.needs.filter((n) => n.extra).map((n) => ({ item: n.item, qty: n.qty })),
      lines: old.lines.map((l) => {
        const item = byId.get(l.item), line = { ...lineFor(item), description: l.description === item?.name ? '' : l.description, qty: l.qty, price: l.price, minutes: l.minutes ?? undefined };
        for (const o2 of l.options) {
          if (o2.custom) { line.pick[o2.grp] = 'custom'; line.custom[o2.grp] = { name: o2.name, parts: o2.parts.map((p) => ({ ...p })) }; }
          else line.pick[o2.grp] = item?.options.find((x) => x.grp === o2.grp && x.name === o2.name)?.id ?? '';
        }
        return line;
      }) });
  } else if (conv) d.customer = conv.conversation.name;
  const addOf = (item, pick) => item.options.filter((o) => pick[o.grp] === o.id).reduce((n, o) => n + (o.priceAdd ?? 0), 0);
  const total = h('strong', {}), pays = h('div', {});
  const costOf = (parts) => parts.reduce((n, p) => n + (p.qty || 0) * unitCost(byId.get(p.item), byId), 0);
  const chosen = (item, l) => groupsOf(item).flatMap((g) => (l.pick[g] === 'custom' ? l.custom[g].parts : item.options.find((o) => o.id === l.pick[g])?.parts ?? []));
  const sum = () => {
    const value = d.lines.reduce((n, l) => n + (l.qty || 0) * (l.price || 0), 0) + (d.freight || 0) - (d.discount || 0);
    total.textContent = brl(value);
    if (!rule) return;
    const used = [...d.lines.flatMap((l) => { const item = byId.get(l.item); return item ? [...basis(item), ...chosen(item, l)] : []; }), ...d.extras];
    pays.replaceChildren(priceBox(rule, { total: value, freight: d.freight || 0,
      materials: costOf(d.extras) + d.lines.reduce((n, l) => { const item = byId.get(l.item); return n + (item ? (l.qty || 0) * (unitCost(item, byId) + costOf(chosen(item, l))) : 0); }, 0),
      minutes: d.lines.reduce((n, l) => n + (l.qty || 0) * (l.minutes || 0), 0), costless: noCost(used, byId),
      timeless: d.lines.filter((l) => l.minutes === undefined && !['compra', 'servico'].includes(byId.get(l.item)?.supply)).map((l) => l.description || byId.get(l.item)?.name || 'item sem descrição') }));
  };
  const linesEl = h('div', {});
  const drawLines = () => {
    linesEl.replaceChildren(...d.lines.map((l, i) => {
      const item = byId.get(l.item);
      const price = number(l.price, (v) => { l.price = v; sum(); }, { step: 0.01, required: true });
      return box(
        h('div', { className: 'row' }, field('Produto', select(l.item, [['', 'Outro (descrever)'], ...sells.map((s) => [s.id, s.name])], (v) => {
          const next = byId.get(v);
          Object.assign(l, lineFor(next), { qty: l.qty, description: l.description });
          if (next) l.price = clean((next.price ?? 0) + addOf(next, l.pick));
          drawLines();
        })), d.lines.length > 1 && h('button', { type: 'button', 'aria-label': 'Tirar item', onclick: () => { d.lines.splice(i, 1); drawLines(); } }, '×')),
        ...(item ? groupsOf(item) : []).map((g) => h('div', {},
          field(g, select(l.pick[g], [...(l.pick[g] ? [] : [['', 'Escolha']]), ...item.options.filter((o) => o.grp === g).map((o) => [o.id, `${o.name}${o.standard ? ' (padrão)' : ''}${o.priceAdd ? `, + ${brl(o.priceAdd)}` : ''}`]), ['custom', 'Outra, só neste pedido…']], (v) => {
            const before = addOf(item, l.pick);
            l.pick[g] = v;
            if (l.price !== undefined) l.price = clean(l.price - before + addOf(item, l.pick));
            if (v === 'custom') l.custom[g] ??= { name: '', parts: [] };
            drawLines();
          }, { required: true })),
          l.pick[g] === 'custom' && h('div', { className: 'draft' }, field('Como vai ser', text(l.custom[g].name, (v) => { l.custom[g].name = v; }, { required: true, maxLength: 80, placeholder: 'Exemplo: caixa azul com fita' })),
            h('small', { className: 'mut' }, 'O que usa em cada unidade. Não muda o padrão do produto.'), partsEditor(l.custom[g].parts, items, 'Acrescentar insumo', () => sum())))),
        field(item ? 'Descrição (opcional)' : 'Descrição', text(l.description, (v) => { l.description = v; }, { required: !item, maxLength: 300, placeholder: item?.name ?? 'O que o cliente pediu' })),
        h('div', { className: 'pair' }, field('Quantidade', number(l.qty, (v) => { l.qty = v; sum(); }, { min: 0.001, required: true })), field('Preço de cada', price)),
        rule && field('Tempo para fazer cada um, em minutos', number(l.minutes, (v) => { l.minutes = v; sum(); })));
    }), h('button', { type: 'button', onclick: () => { d.lines.push(lineFor(null)); drawLines(); } }, 'Acrescentar item'));
    sum();
  };
  drawLines();
  const date = (key) => h('input', { type: 'date', value: d[key], onchange: (e) => { d[key] = e.target.value; } });
  const area = (key, props) => h('textarea', { rows: 3, value: d[key], ...props, oninput: (e) => { d[key] = e.target.value; } });
  const save = attempt(async () => {
    const { company, document, ...rest } = d;
    const body = { ...rest, ...(!editing && { company, document }), lines: d.lines.map((l) => ({ ...(l.item && { item: l.item }), description: l.description, qty: l.qty, price: l.price ?? 0, minutes: l.minutes,
      options: Object.values(l.pick).filter((v) => v && v !== 'custom'), custom: Object.entries(l.pick).filter(([, v]) => v === 'custom').map(([grp]) => ({ grp, ...l.custom[grp] })) })) };
    if (editing) await api(`/pedidos/${from}`, body);
    const id = editing ? from : (await api('/pedidos', { ...body, quote, ...(conv && { lead: conv.conversation.lead_id }) })).id;
    toast(editing ? 'Alterações salvas' : quote ? 'Orçamento criado' : 'Pedido criado');
    location.replace(`#order/${id}`);
  });
  frame(editing ? `Alterar ${old.order.stage === 'orcamento' ? 'orçamento' : 'pedido'} nº ${old.order.number}` : quote ? 'Novo orçamento' : 'Novo pedido', h('main', { className: 'page' }, h('form', { onsubmit: save },
    box(field('Cliente', text(d.customer, (v) => { d.customer = v; }, { required: true, maxLength: 120 })),
      !editing && buyerFields(d),
      h('div', { className: 'pair' }, field('Enviar até', date('shipBy')), field('Data da festa ou de uso', date('eventOn')))),
    linesEl,
    box(field('Personalização e observações', area('notes', { maxLength: 2000, placeholder: 'Nome, tema, cores, aroma' })), field('Endereço de entrega', area('address', { maxLength: 500, rows: 2 })),
      h('details', { open: d.extras.length > 0 }, h('summary', {}, 'Usar mais algum insumo neste pedido'), partsEditor(d.extras, items, 'Acrescentar insumo', () => sum()))),
    box(h('div', { className: 'pair' }, field('Frete', number(d.freight, (v) => { d.freight = v; sum(); }, { step: 0.01 })), field('Desconto', number(d.discount, (v) => { d.discount = v; sum(); }, { step: 0.01 }))),
      h('div', { className: 'line' }, 'Total', total)), pays,
    h('button', { className: 'pri' }, editing ? 'Salvar alterações' : quote ? 'Criar orçamento' : 'Criar pedido'))), { back: editing ? `order/${from}` : from ? `open/${from}` : 'kanban' });
}

/* ---------- Estoque ---------- */

let shown = 'all';
export async function stockView() {
  const items = await api('/itens');
  if (view !== 'stock') return;
  const rows = items.filter((i) => (shown === 'all' ? true : shown === 'sells' ? i.sells : !i.sells));
  const pick = (v, label) => h('button', { 'aria-pressed': String(shown === v), onclick: () => { shown = v; stockView().catch((e) => toast(e.message)); } }, label);
  const cells = (tag, ...v) => v.map((x, i) => h(tag, { className: i > 1 ? 'wide' : '', ...(tag === 'th' && { scope: 'col' }) }, x));
  const low = (i) => stocked(i) && (i.on_hand < 0 || i.on_hand - i.reserved < i.min_stock);
  frame('Estoque', h('main', {}, h('div', { className: 'filters' }, pick('all', 'Tudo'), pick('sells', 'À venda'), pick('parts', 'Insumos'), h('button', { className: 'pri', onclick: () => go('item', 'novo') }, 'Cadastrar item')),
    rows.length ? h('table', {}, h('thead', {}, h('tr', {}, ...cells('th', 'Item', 'Em estoque', 'Reservado', 'A caminho', 'Mínimo', 'Custo médio', ...(can('valores') ? ['Preço'] : [])))),
      h('tbody', {}, ...rows.map((i) => h('tr', {}, ...cells('td', h('button', { className: 'link', onclick: () => go('item', i.id) }, i.name),
        stocked(i) ? h('span', { className: low(i) ? 'warn' : '' }, `${num(i.on_hand)} ${i.unit}`) : h('span', { className: 'mut' }, i.supply === 'encomenda' ? 'Por pedido' : 'Serviço'),
        ...(stocked(i) ? [num(i.reserved), num(i.coming), num(i.min_stock), i.buy_unit ? `${brl(i.cost * i.buy_factor)} / ${i.buy_unit}` : `${brl(i.cost)} / ${i.unit}`] : ['', '', '', '']), ...(can('valores') ? [i.sells && i.price != null ? brl(i.price) : ''] : []))))))
      : h('p', { className: 'mut' }, 'Nada cadastrado aqui. Comece pelos insumos ou pelas mercadorias que você compra e depois cadastre o que você produz.')));
}

const MOVED = { compra: 'Compra', producao: 'Produção', consumo: 'Usado na produção', pedido: 'Pedido', devolucao: 'Voltou do pedido', contagem: 'Contagem' };
let copy = null;
// Código fiscal do produto. A busca usa a tabela da Receita, porque ninguém sabe o número de cabeça.
function ncmBox(d) {
  const found = h('div', {}), now = h('small', {});
  const code = text(d.ncm, (v) => { d.ncm = v.replace(/\D/g, ''); }, { maxLength: 10, inputMode: 'numeric', placeholder: '00000000', pattern: '(\\D*\\d\\D*){8}', title: '8 números' });
  const check = attempt(async () => {
    now.className = ''; now.textContent = '';
    if (!d.ncm) return;
    const [r] = d.ncm.length === 8 ? await api(`/ncm?q=${d.ncm}`) : [];
    now.className = r ? '' : 'warn'; now.textContent = r?.name ?? (d.ncm.length === 8 ? 'Não achei este código na tabela. Confira com o contador.' : 'O código tem 8 números.');
  });
  code.onchange = check;
  const word = h('input', { maxLength: 60, placeholder: 'Exemplo: vela, cerâmica, madeira', 'aria-label': 'Buscar código fiscal pelo nome' });
  const search = attempt(async () => {
    const q = word.value.trim();
    if (q.length < 3) return found.replaceChildren(h('p', { className: 'mut' }, 'Escreva pelo menos 3 letras.'));
    const list = await api(`/ncm?q=${encodeURIComponent(q)}`);
    found.replaceChildren(...(list.length ? list.map((r) => h('div', { className: 'line' }, h('button', { type: 'button', className: 'link', onclick: () => { d.ncm = code.value = r.code; found.replaceChildren(); check(); } }, `${r.code} · ${r.name}`))) : [h('p', { className: 'mut' }, 'Nada com esse nome. Tente o material ou o uso do produto.')]));
  });
  word.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } };
  check();
  // Fechado, o campo com erro impediria salvar sem dizer por quê.
  const all = h('details', { open: !!d.ncm }, h('summary', {}, 'Código fiscal, para a nota (opcional)'), h('div', { className: 'quote' },
    field('NCM', code), now, h('div', { className: 'inline' }, word, h('button', { type: 'button', onclick: search }, 'Buscar')), found, h('small', { className: 'mut' }, 'A busca ajuda a achar. Confirme o código com um contador antes de emitir notas.')));
  code.oninvalid = () => { all.open = true; };
  return all;
}
export async function itemView() {
  const id = current, isNew = id === 'novo';
  const [items, history, rule] = await Promise.all([api('/itens'), isNew ? [] : api(`/itens/${id}/historico`), getRule()]);
  if (view !== 'item' || current !== id) return;
  const old = isNew ? copy : items.find((i) => i.id === id);
  if (!isNew && !old) { toast('Item não encontrado'); return go('stock'); }
  copy = null;
  const plain = (list) => (list ?? []).map((p) => ({ item: p.item, qty: p.qty }));
  const d = { name: old?.name ?? '', supply: old?.supply ?? 'compra', unit: old?.unit ?? 'un', buyUnit: old?.buy_unit ?? '', buyFactor: old?.buy_factor ?? 1, sells: old?.sells ?? false, price: old?.price ?? undefined, minStock: old?.min_stock || undefined, minutes: old?.minutes ?? undefined, ncm: old?.ncm ?? '',
    parts: plain(old?.parts), options: (old?.options ?? []).map((o) => ({ grp: o.grp, name: o.name, standard: o.standard, priceAdd: o.priceAdd, parts: plain(o.parts) })) };
  const others = items.filter((i) => i.id !== id), body = h('div', {}), byId = new Map(items.map((i) => [i.id, i]));
  // Antes da primeira compra, o custo é digitado por unidade de compra, como está na nota.
  const typed = !old?.bought || isNew;
  let cost = typed && old?.cost ? clean(old.cost * (old.buy_factor ?? 1)) : undefined;
  const pays = h('div', {});
  const draw = () => {
    const makes = ['encomenda', 'estoque'].includes(d.supply), sells = d.supply === 'compra' ? d.sells : true;
    const price = can('valores');
    const hint = h('small', {}), note = () => { hint.textContent = d.buyUnit ? `Cada ${d.buyUnit} tem ${num(d.buyFactor || 0)} ${d.unit}` : ''; };
    note();
    const calc = () => {
      if (!rule || !sells) return pays.replaceChildren();
      const now = { supply: d.supply, parts: d.parts, options: d.options, cost: typed ? (cost ?? 0) / (d.buyUnit ? d.buyFactor || 1 : 1) : old.cost };
      pays.replaceChildren(itemPrice(rule, now, d.minutes, d.price, byId, (v) => { d.price = v; draw(); }));
    };
    calc();
    body.oninput = body.onchange = calc;
    body.replaceChildren(
      box(field('Nome', text(d.name, (v) => { d.name = v; }, { required: true, maxLength: 120 })),
        field('De onde vem', select(d.supply, Object.entries(SUPPLY).map(([k, [label]]) => [k, label]), (v) => { d.supply = v; draw(); }), SUPPLY[d.supply][1]),
        d.supply === 'compra' && h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: d.sells, onchange: (e) => { d.sells = e.target.checked; draw(); } }), 'Também é vendido ao cliente'),
        h('div', { className: 'pair' }, field('Unidade de uso', text(d.unit, (v) => { d.unit = v; note(); }, { required: true, maxLength: 10 }), 'un, g, ml, m'),
          (d.supply === 'compra' || d.supply === 'estoque') && field('Estoque mínimo', number(d.minStock, (v) => { d.minStock = v; }), 'Abaixo disso, entra na lista de compras ou de produção')),
        d.supply === 'compra' && h('div', { className: 'pair' }, field('Compro em (opcional)', text(d.buyUnit, (v) => { d.buyUnit = v; note(); }, { maxLength: 20, placeholder: 'kg, litro, pacote' }), hint),
          field('Quanto tem em cada', number(d.buyFactor, (v) => { d.buyFactor = v; note(); }, { min: 0.001 }), 'Exemplo: 1000 g em 1 kg')),
        d.supply === 'compra' && typed && field(`Quanto custa cada ${d.buyUnit || d.unit} (opcional)`, number(cost, (v) => { cost = v; }, { step: 0.01 }), 'Para o que você já tinha. Depois da primeira compra registrada, o custo sai das compras.'),
        sells && field(d.supply === 'compra' ? 'Tempo para separar e embalar cada um, em minutos' : 'Tempo para fazer cada um, em minutos', number(d.minutes, (v) => { d.minutes = v; }), 'Fez 10 em 2 horas? São 12 minutos cada.'),
        sells && price && field('Preço de venda', number(d.price, (v) => { d.price = v; }, { step: 0.01 })),
        sells && d.supply !== 'servico' && ncmBox(d)),
      makes && box(h('h2', {}, 'Composição'), h('p', { className: 'mut' }, 'O que entra em cada unidade. O mesmo insumo pode servir a vários produtos.'), partsEditor(d.parts, others, 'Acrescentar insumo', () => body.onchange())),
      sells && box(h('h2', {}, 'Opções do cliente'), h('p', { className: 'mut' }, 'Use quando o cliente escolhe, como recipiente ou embalagem. O padrão já vem marcado no pedido, e sempre dá para fazer diferente em um só pedido.'),
        ...d.options.map((o, i) => h('div', { className: 'draft' },
          h('div', { className: 'pair' }, field('Grupo', text(o.grp, (v) => { o.grp = v; }, { required: true, maxLength: 40, placeholder: 'Embalagem' })), field('Opção', text(o.name, (v) => { o.name = v; }, { required: true, maxLength: 80, placeholder: 'Caixa kraft' }))),
          h('div', { className: 'pair' }, h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: !!o.standard, onchange: (e) => { if (e.target.checked) for (const x of d.options) if (x.grp.trim() === o.grp.trim()) x.standard = false; o.standard = e.target.checked; draw(); } }), 'É o padrão'),
            price && field('Acréscimo no preço', number(o.priceAdd, (v) => { o.priceAdd = v; }, { step: 0.01 }))),
          partsEditor(o.parts, others, 'Acrescentar insumo', () => body.onchange()), h('button', { type: 'button', onclick: () => { d.options.splice(i, 1); draw(); } }, 'Tirar opção'))),
        h('button', { type: 'button', onclick: () => { d.options.push({ grp: d.options.at(-1)?.grp ?? '', name: '', parts: [], standard: !d.options.length }); draw(); } }, 'Acrescentar opção')));
  };
  draw();
  const reload = () => view === 'item' && current === id && itemView();
  const quick = (label, button, value, send) => { const n = number(value, () => {}, { required: true, 'aria-label': label }); return h('form', { className: 'inline', onsubmit: attempt(async () => { await send(Number(n.value)); await reload(); }) }, field(label, n), h('button', {}, button)); };
  frame(isNew ? 'Cadastrar item' : old.name, h('main', { className: 'page' },
    !isNew && stocked(old) && box(h('div', { className: 'line' }, h('strong', { className: 'big' }, `${num(old.on_hand)} ${old.unit}`), h('span', { className: 'mut' }, `${num(old.reserved)} reservado, ${num(old.coming)} a caminho`)),
      old.supply === 'estoque' && quick(`Quanto foi produzido (${old.unit})`, 'Registrar produção', undefined, async (qty) => { await api(`/itens/${id}/produzir`, { qty }); toast('Produção registrada. Os insumos saíram do estoque.'); }),
      quick(`Contei no estoque (${old.unit})`, 'Corrigir saldo', undefined, async (qty) => { await api(`/itens/${id}/contagem`, { qty }); toast('Saldo corrigido'); }),
      history.length > 0 && h('details', {}, h('summary', {}, 'Entradas e saídas'), ...history.map((m) => h('div', { className: 'line' }, h('span', {}, `${MOVED[m.kind]}${m.order ? ` nº ${m.order}` : ''}${m.supplier ? `, ${m.supplier}` : ''} `, h('span', { className: 'mut' }, `${m.user}, ${when(m.created_at)}`)), h('span', {}, `${m.qty > 0 ? '+' : ''}${num(m.qty)}`))))),
    h('form', { onsubmit: attempt(async () => {
      const r = await api(isNew ? '/itens' : `/itens/${id}`, { ...d, ...(d.supply === 'compra' && typed && cost !== undefined && { cost: cost / (d.buyUnit ? d.buyFactor || 1 : 1) }), sells: d.supply === 'compra' ? d.sells : true });
      toast('Item salvo');
      if (isNew) location.replace(`#item/${r.id}`); else await reload();
    }) }, body, pays, h('button', { className: 'pri' }, isNew ? 'Cadastrar' : 'Salvar')),
    !isNew && h('div', { className: 'actions' }, h('button', { onclick: () => { copy = { ...old, name: `${old.name} (cópia)` }; go('item', 'novo'); } }, 'Duplicar'),
      h('button', { onclick: attempt(async () => { if (!confirm(`Tirar ${old.name} do cadastro?`)) return; await api(`/itens/${id}/arquivar`, {}); go('stock'); }) }, 'Tirar do cadastro'))), { back: 'stock' });
}

/* ---------- Preço ---------- */

// A conta usa o ganho desejado por ela: só a dona a vê. Nos outros perfis, null esconde tudo.
const getRule = async () => (can('empresa') ? (await api('/empresa')).pricing ?? {} : null);
// O que entra em cada unidade, sem as opções.
const basis = (i) => (i.supply === 'compra' ? [{ item: i.id, qty: 1 }] : i.parts ?? []);
function unitCost(i, byId) {
  if (!i) return 0;
  return i.supply === 'compra' ? i.cost ?? 0 : (i.parts ?? []).reduce((n, p) => n + (p.qty || 0) * (byId.get(p.item)?.cost ?? 0), 0);
}
const noCost = (parts, byId) => [...new Set(parts.map((p) => byId.get(p.item)).filter((i) => i && !i.cost).map((i) => i.name))];
const hourText = (n) => (n > 0 ? `Depois de tudo pago, você recebe ${brl(n)} por hora` : 'Depois de tudo pago, não sobra nada pelo seu trabalho');
const standard = (i) => i.options.filter((o) => o.standard).flatMap((o) => o.parts);
const VERDICT = { perda: ['Prejuízo', 'warn'], pouco: ['Não paga o seu tempo', 'warn'], justo: ['Paga tudo, com lucro menor', 'mut'], bom: ['Preço bom', 'good'] };
const line = (label, value, strong) => h('div', { className: 'line' }, h(strong ? 'strong' : 'span', {}, label), h(strong ? 'strong' : 'span', {}, value));
const doubts = (costless, timeless) => [costless.length > 0 && h('p', { className: 'warn' }, `Sem custo cadastrado: ${costless.join(', ')}. A conta fica menor que a real.`),
  timeless.length > 0 && h('p', { className: 'warn' }, `Sem tempo informado: ${timeless.join(', ')}. O seu trabalho não entrou na conta.`)];
const askRule = () => box(h('h2', {}, 'Este preço dá lucro?'), h('p', {}, 'Diga quanto quer ganhar e quantas horas trabalha, e o CRM faz a conta.'), h('div', {}, h('button', { type: 'button', onclick: () => go('prices') }, 'Preencher agora')));

function priceBox(rule, { total, freight, materials, minutes, costless, timeless }) {
  if (!rule) return '';
  if (!ready(rule)) return askRule();
  const r = check(rule, { total, freight, materials, minutes }), s = suggest(rule, { materials, minutes, freight });
  const sure = !costless.length && !timeless.length;
  return box(h('h2', {}, 'Este pedido paga?'),
    // Com dado faltando, só a má notícia é certa: o custo real é ainda maior.
    (sure || ['perda', 'pouco'].includes(r.level)) && h('strong', { className: VERDICT[r.level][1] }, VERDICT[r.level][0]),
    r.perHour !== null && h('p', {}, `${hourText(r.perHour)}. A sua meta é ${brl(r.wanted)}.`),
    h('details', {}, h('summary', {}, 'Ver a conta'), line('Total', brl(total)), freight > 0 && line('Frete', `- ${brl(freight)}`), line('Insumos', `- ${brl(materials)}`), rule.fee > 0 && line(`Taxas (${num(rule.fee)}%)`, `- ${brl(r.fee)}`),
      line('Parte dos gastos fixos', `- ${brl(r.fixed)}`), line(`Seu trabalho (${num(Math.round(minutes / 6) / 10)} h)`, `- ${brl(r.work)}`), line('Lucro da empresa', brl(r.left), true)),
    s.price > 0 && r.level !== 'bom' && h('p', {}, `Para chegar à sua meta: ${brl(s.price + freight)}${freight > 0 ? ', já com o frete' : ''}.`), ...doubts(costless, timeless));
}
function itemPrice(rule, item, minutes, price, byId, use) {
  if (!ready(rule)) return askRule();
  const parts = [...(item.supply === 'compra' ? [] : item.parts), ...standard(item)];
  const materials = unitCost(item, byId) + standard(item).reduce((n, p) => n + (p.qty || 0) * (byId.get(p.item)?.cost ?? 0), 0);
  const s = suggest(rule, { materials, minutes: minutes ?? 0 }), r = price > 0 && check(rule, { total: price, materials, minutes: minutes ?? 0 });
  const costless = [...(item.supply === 'compra' && !item.cost ? ['este item'] : []), ...noCost(parts, byId)], timeless = minutes === undefined && !['compra', 'servico'].includes(item.supply) ? ['este produto'] : [];
  return box(h('h2', {}, 'Preço mínimo para a sua meta'), h('div', { className: 'line' }, h('strong', { className: 'big' }, brl(s.price)), s.price > (price ?? 0) && h('button', { type: 'button', onclick: () => use(s.price) }, 'Usar este preço')),
    r && (r.level !== 'bom' || (!costless.length && !timeless.length)) && h('p', { className: VERDICT[r.level][1] }, `Com ${brl(price)}: ${VERDICT[r.level][0].toLowerCase()}${r.perHour !== null ? `. ${hourText(r.perHour)}` : ''}.`),
    line('Insumos, com as opções padrão', brl(s.materials)), line('Seu trabalho', brl(s.work)), line('Parte dos gastos fixos', brl(s.fixed)), line(`Taxas e lucro (${num(rule.fee + rule.profit)}% do preço)`, brl(Math.max(0, s.price - s.materials - s.work - s.fixed))),
    ...doubts(costless, timeless));
}
export async function pricesView() {
  const [items, rule] = await Promise.all([api('/itens'), getRule()]);
  if (view !== 'prices') return;
  const byId = new Map(items.map((i) => [i.id, i])), d = { earn: rule.earn, fixed: rule.fixed, hours: rule.hours, fee: rule.fee ?? 0, profit: rule.profit ?? 10 };
  const hint = h('p', { className: 'mut' }), show = () => {
    const x = { earn: d.earn ?? 0, fixed: d.fixed ?? 0, hours: d.hours };
    if (!ready(x)) { hint.textContent = ''; return; }
    const hour = hourly(x);
    hint.textContent = `Cada hora de trabalho precisa render ${brl(hour.work + hour.fixed)}: ${brl(hour.work)} para você e ${brl(hour.fixed)} para os gastos fixos.`;
  };
  const money = (key, props) => number(d[key], (v) => { d[key] = v; show(); }, { required: true, step: 0.01, ...props });
  show();
  const rows = items.filter((i) => i.sells).map((i) => {
    if (!ready(rule)) return null;
    const materials = unitCost(i, byId) + standard(i).reduce((n, p) => n + p.qty * (byId.get(p.item)?.cost ?? 0), 0);
    const costless = noCost([...basis(i), ...standard(i)], byId).length > 0, timeless = i.minutes === null && !['compra', 'servico'].includes(i.supply), minutes = i.minutes ?? 0;
    const s = suggest(rule, { materials, minutes }), r = i.price > 0 ? check(rule, { total: i.price, materials, minutes }) : null;
    return { i, materials, s, r, doubt: costless ? 'Falta o custo' : timeless ? 'Falta o tempo' : '' };
  }).filter(Boolean);
  const cells = (tag, ...v) => v.map((x, n) => h(tag, { className: [1, 4].includes(n) ? 'wide' : '', ...(tag === 'th' && { scope: 'col' }) }, x));
  frame('Preços', h('main', {},
    h('details', { open: !ready(rule), className: 'page' }, h('summary', {}, 'Quanto você quer ganhar'), h('form', { onsubmit: attempt(async () => { await api('/empresa/precos', d); toast('Preços recalculados'); await pricesView(); }) },
      box(h('div', { className: 'pair' }, field('Quero ganhar por mês', money('earn')), field('Horas de trabalho por semana', money('hours', { min: 1, max: 168, step: 'any' }), 'Só as que viram produto: produzir, separar e embalar')),
        field('Gastos fixos por mês', money('fixed'), 'Aluguel, luz, internet, MEI, transporte. Não inclua insumos.'),
        h('div', { className: 'pair' }, field('Taxas sobre a venda (%)', money('fee', { max: 90, step: 'any' }), 'Cartão, site de vendas, imposto'), field('Lucro da empresa (%)', money('profit', { max: 90, step: 'any' }), 'Para reserva e crescimento, além do seu ganho')),
        hint, h('button', { className: 'pri' }, 'Calcular')))),
    rows.length > 0 && h('table', {}, h('thead', {}, h('tr', {}, ...cells('th', 'Produto', 'Insumos', 'Preço hoje', 'Mínimo para a meta', 'Situação'))),
      h('tbody', {}, ...rows.map(({ i, materials, s, r, doubt }) => h('tr', {}, ...cells('td', h('button', { className: 'link', onclick: () => go('item', i.id) }, i.name), brl(materials), h('span', { className: !doubt && r && ['perda', 'pouco'].includes(r.level) ? 'warn' : '' }, i.price != null ? brl(i.price) : 'Sem preço'),
        doubt ? h('span', { className: 'warn' }, doubt) : h('span', {}, brl(s.price), ' ', s.price > (i.price ?? 0) && h('button', { className: 'link', 'aria-label': `Usar o preço mínimo em ${i.name}`, onclick: attempt(async () => { if (!confirm(`Mudar o preço de ${i.name} para ${brl(s.price)}?`)) return; await api(`/itens/${i.id}/preco`, { price: s.price }); await pricesView(); }) }, 'Usar')),
        doubt || !r ? '' : h('span', { className: VERDICT[r.level][1] }, VERDICT[r.level][0])))))),
    ready(rule) && !rows.length && h('p', { className: 'mut' }, 'Cadastre em Estoque o que você vende para ver os preços.'),
    rows.length > 0 && h('p', { className: 'mut' }, 'Conta feita com o custo médio das suas compras e as opções padrão. Quando um insumo sobe, o preço mínimo sobe também. Se o cliente paga mais, mantenha o seu preço.')));
}

/* ---------- Compras ---------- */

let wanted = [];
export async function shoppingView() {
  const { buy, make, purchases } = await api('/compras');
  if (view !== 'shopping') return;
  const why = (i) => [i.orders.length > 0 && i.orders.slice(0, 3).map((o) => `${o.customer}${o.ship_by ? `, ${day(o.ship_by)}` : ''}`).join('; ') + (i.orders.length > 3 ? ` e mais ${i.orders.length - 3}` : ''), i.making?.length > 0 && `para produzir ${[...new Set(i.making)].join(', ')}`, !i.orders.length && !i.making?.length && `mínimo de ${num(i.min_stock)} ${i.unit}`].filter(Boolean).join(' · ');
  const marked = new Set(buy.map((i) => i.id));
  const open = purchases.filter((p) => p.status === 'pedida'), done = purchases.filter((p) => p.status === 'recebida');
  const card = (p) => box(h('div', { className: 'line' }, h('strong', {}, p.supplier || 'Sem fornecedor'), h('strong', {}, brl(p.total))),
    h('p', { className: 'mut' }, p.lines.map((l) => `${num(l.qty)} ${l.unit} de ${l.name}`).join(', ')),
    h('p', { className: p.status === 'pedida' && p.expected_on && daysTo(p.expected_on) < 0 ? 'warn' : 'mut' }, p.status === 'recebida' ? `Recebida em ${when(p.received_at)}` : p.expected_on ? `Chega em ${day(p.expected_on)}` : 'Sem previsão de chegada'),
    p.status === 'pedida' && h('div', { className: 'actions' }, h('button', { className: 'pri', onclick: attempt(async () => { try { await api(`/compras/${p.id}/receber`, {}); toast('Entrou no estoque'); } finally { await shoppingView(); } }) }, 'Chegou'),
      h('button', { onclick: attempt(async () => { if (!confirm('Cancelar esta compra?')) return; try { await api(`/compras/${p.id}/cancelar`, {}); } finally { await shoppingView(); } }) }, 'Cancelar')));
  frame('Compras', h('main', { className: 'page' },
    box(h('h2', {}, 'Precisa comprar'), ...buy.map((i) => h('label', { className: 'line' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => (e.target.checked ? marked.add(i.id) : marked.delete(i.id)) }),
      h('span', { className: 'grow' }, h('strong', {}, i.name), h('div', { className: 'mut' }, why(i))), h('strong', {}, toBuy(i)))),
      !buy.length && h('p', { className: 'mut' }, 'O estoque cobre os pedidos confirmados e os mínimos.'),
      h('div', { className: 'actions' }, buy.length > 0 && h('button', { className: 'pri', onclick: () => { wanted = buy.filter((i) => marked.has(i.id)); go('buying'); } }, 'Registrar compra dos marcados'), h('button', { onclick: () => { wanted = []; go('buying'); } }, 'Registrar outra compra'))),
    make.length > 0 && box(h('h2', {}, 'Precisa produzir para o estoque'), ...make.map((i) => h('div', { className: 'line' }, h('span', { className: 'grow' }, h('button', { className: 'link', onclick: () => go('item', i.id) }, i.name), h('div', { className: 'mut' }, why(i))), h('strong', {}, `${num(i.qty)} ${i.unit}`)))),
    open.length > 0 && h('h2', {}, 'A caminho'), ...open.map(card),
    done.length > 0 && h('details', {}, h('summary', {}, 'Compras recebidas'), ...done.map(card))));
}
export async function buyingForm() {
  const items = (await api('/itens')).filter((i) => i.supply === 'compra');
  if (view !== 'buying') return;
  const d = { supplier: '', expectedOn: '', freight: undefined, received: false, paid: true, dueOn: '',
    lines: wanted.length ? wanted.map((i) => ({ item: i.id, qty: i.buy_unit ? Math.ceil(clean(i.qty / i.buy_factor)) : i.qty })) : [{ item: '' }] };
  wanted = [];
  const total = h('strong', {}), sum = () => { total.textContent = brl(d.lines.reduce((n, l) => n + (l.amount || 0), 0) + (d.freight || 0)); };
  const lines = h('div', {});
  const draw = () => {
    lines.replaceChildren(...d.lines.map((l, i) => {
      const item = items.find((x) => x.id === l.item);
      return box(h('div', { className: 'row' }, field('Item', select(l.item, [['', 'Escolha'], ...items.map((x) => [x.id, x.name])], (v) => { l.item = v; draw(); }, { required: true })),
        d.lines.length > 1 && h('button', { type: 'button', 'aria-label': 'Tirar item', onclick: () => { d.lines.splice(i, 1); draw(); } }, '×')),
        h('div', { className: 'pair' }, field(`Quantidade${item ? ` (${item.buy_unit ?? item.unit})` : ''}`, number(l.qty, (v) => { l.qty = v; }, { min: 0.001, required: true })),
          field('Valor total do item', number(l.amount, (v) => { l.amount = v; sum(); }, { step: 0.01, required: true }))));
    }), h('button', { type: 'button', onclick: () => { d.lines.push({ item: '' }); draw(); } }, 'Acrescentar item'));
    sum();
  };
  draw();
  const due = field('Vence em', h('input', { type: 'date', onchange: (e) => { d.dueOn = e.target.value; } }));
  due.hidden = true;
  frame('Registrar compra', h('main', { className: 'page' }, items.length ? h('form', { onsubmit: attempt(async () => {
    await api('/compras', { ...d, lines: d.lines.map((l) => ({ item: l.item, amount: l.amount, qty: clean(l.qty * (items.find((x) => x.id === l.item).buy_factor)) })) });
    toast(d.received ? 'Compra registrada e no estoque' : 'Compra registrada. Quando chegar, toque em Chegou.');
    location.replace('#shopping');
  }) }, box(field('Fornecedor', text('', (v) => { d.supplier = v; }, { maxLength: 120 })),
    h('div', { className: 'pair' }, field('Previsão de chegada', h('input', { type: 'date', onchange: (e) => { d.expectedOn = e.target.value; } })), field('Frete', number(undefined, (v) => { d.freight = v; sum(); }, { step: 0.01 }), 'Entra no custo dos itens')),
    h('label', { className: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { d.received = e.target.checked; } }), 'Já está comigo'),
    h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { d.paid = e.target.checked; due.hidden = d.paid; } }), 'Já foi paga'), due), lines,
    box(h('div', { className: 'line' }, 'Total', total)), h('button', { className: 'pri' }, 'Registrar compra'))
    : h('p', { className: 'mut' }, 'Cadastre antes o que você compra, em Estoque.')), { back: 'shopping' });
}

/* ---------- Empresa ---------- */

export const REGIME = { cpf: 'Pessoa física, sem CNPJ', mei: 'MEI', simples: 'Simples Nacional', outro: 'Outro regime' };
function taxBox(tax) {
  const year = Number(today().slice(0, 4));
  const d = { regime: tax?.regime ?? '', opened: tax?.opened ?? '', outside: tax?.year === year ? tax.outside : 0 };
  const form = h('form', { className: 'quote', onsubmit: attempt(async () => {
    await api('/empresa/faturamento', { regime: d.regime, ...(d.opened && { opened: d.opened }), outside: d.outside ?? 0, year }); toast('Faturamento salvo');
  }) });
  const draw = () => form.replaceChildren(
    field('A empresa é', select(d.regime, [...(d.regime ? [] : [['', 'Escolha']]), ...Object.entries(REGIME)], (v) => { d.regime = v; draw(); }, { required: true }), 'Define o limite de vendas do ano, mostrado no Financeiro. Na dúvida, pergunte ao contador.'),
    ...(['mei', 'simples'].includes(d.regime) ? [field('Mês de abertura do CNPJ (opcional)', h('input', { type: 'month', value: d.opened, max: today().slice(0, 7), onchange: (e) => { d.opened = e.target.value; } }), 'No ano em que abre, o limite é proporcional aos meses.')] : []),
    field(`Vendas de ${year} que não estão em pedidos`, number(d.outside || undefined, (v) => { d.outside = v; }, { step: 0.01 }), 'Feira, loja ou o que vendeu antes de usar o CRM. Atualize quando mudar.'),
    h('button', {}, 'Salvar'));
  draw();
  return box(h('h2', {}, 'Faturamento'), form);
}
export function companyBox() {
  const el = h('div', {});
  api('/empresa').then((s) => {
    const save = attempt(async () => { await api('/empresa', { mode: s.mode, deposit: s.deposit }); toast('Configuração salva'); });
    el.replaceChildren(box(h('h2', {}, 'Como a empresa trabalha'),
      field('Tipo', select(s.mode, [['producao', 'Produz, e pode revender também'], ['revenda', 'Só revende']], (v) => { s.mode = v; save(); }), 'Muda as etapas do pedido no Kanban.'),
      h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: s.deposit, onchange: (e) => { s.deposit = e.target.checked; save(); } }), 'O pedido só anda depois do primeiro pagamento')), taxBox(s.tax));
  }).catch((e) => toast(e.message));
  return el;
}
