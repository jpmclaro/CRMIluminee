import { brl, buyingForm, canMove, companyBox, itemView, moveOrder, orderCard, orderForm, orderView, pricesView, quoteLine, shoppingView, stockView } from './negocio.js';
import { moneyView } from './financeiro.js';
import { bankView } from './conta.js';

const root = document.getElementById('app');
const STATUS = { novo: 'Novo', em_conversa: 'Em conversa', orcamento: 'Orçamento', fechado: 'Fechado', perdido: 'Perdido' };
const KIND = { whatsapp: 'WhatsApp', direct: 'Direct', comentario: 'Comentário' };
const ROLE = { dona: 'Dona', atendimento: 'Atendimento', producao: 'Produção', financeiro: 'Financeiro' };
// Computador: menu ao lado e a lista junto da conversa. Celular: uma coisa por vez.
const wide = matchMedia('(min-width:900px)');
let me = null, attendants = [], list = [], listKey = '', listTop = 0, dragging = false, find = '', password = null;
let view = 'inbox', current = null, filter = 'waiting', chat = [], busy = false, drawn = '', drawnMode = '', search = '', asking = '', atEnd = true;

// Tudo entra como texto, nunca como HTML: as mensagens vêm de desconhecidos.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.startsWith('on') ? el.addEventListener(k.slice(2), v) : k in el ? (el[k] = v) : el.setAttribute(k, v);
  el.append(...kids.filter((k) => k != null && k !== false));
  return el;
}
function toast(text) {
  document.getElementById('toast')?.remove();
  document.body.append(h('div', { id: 'toast', role: 'alert' }, text));
  const el = document.getElementById('toast');
  setTimeout(() => el.remove(), 4000);
}
async function api(path, data, raw) {
  const res = await fetch(`/api${path}`, raw ?? (data && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }))
    .catch(() => { throw new Error('Sem conexão com o CRM'); });
  const out = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/entrar') { loginView(); throw new Error('Entre de novo'); }
  if (res.status === 403) api('/eu').then((m) => { me = m; show(); }).catch(() => {});
  if (!res.ok) throw new Error(out.error ?? 'Algo deu errado');
  return out;
}
const attempt = (fn) => async (e) => {
  e?.preventDefault?.();
  const b = e?.submitter ?? e?.currentTarget;
  if (b) b.disabled = true;
  try { await fn(e); } catch (err) { toast(err.message); } finally { if (b) b.disabled = false; }
};
const mediaUrl = (id) => `/api/midias/${id}`;
const when = (d) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function loginView() {
  view = 'login';
  root.className = '';
  const email = h('input', { type: 'email', autocomplete: 'username', required: true, id: 'email' });
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: true, id: 'senha' });
  root.replaceChildren(h('form', { className: 'login', onsubmit: attempt(async () => {
    await api('/entrar', { email: email.value, password: password.value });
    view = '';
    await start();
    go(home());
  }) }, h('h1', {}, 'Entrar'), h('label', { htmlFor: 'email' }, 'E-mail'), email, h('label', { htmlFor: 'senha' }, 'Senha'), password,
    h('button', { className: 'pri' }, 'Entrar')));
}
const can = (p) => !!me?.permissions.includes(p);
// Cada tela e a permissão que ela pede. Quem manda é o servidor: aqui só se esconde o que não abre.
const VIEWS = { inbox: ['Conversas', 'conversas'], kanban: ['Kanban', 'pedidos'], shopping: ['Compras', 'estoque'], stock: ['Estoque', 'estoque'], prices: ['Preços', 'empresa'], money: ['Financeiro', 'financeiro'], clients: ['Clientes', 'conversas'], agent: ['Assistente', 'assistente'], channels: ['Canais', 'canais'], team: ['Equipe', 'equipe'] };
// Telas abertas a partir de outra: [de onde, permissão, desenho].
const INNER = { open: ['inbox', 'conversas'], order: ['kanban', 'pedidos', orderView], neworder: ['kanban', 'pedidos-editar', orderForm], newquote: ['kanban', 'pedidos-editar', orderForm], editorder: ['kanban', 'pedidos-editar', orderForm], item: ['stock', 'estoque', itemView], buying: ['shopping', 'estoque', buyingForm], bank: ['money', 'financeiro', bankView] };
// No celular cabem três na barra; o resto fica em Mais.
const onPhone = () => ['inbox', 'kanban', 'agent', 'shopping', 'stock', 'money'].filter(allowed).slice(0, 3);
const allowed = (v) => (INNER[v] ? can(INNER[v][1]) : VIEWS[v] ? can(VIEWS[v][1]) : ['account', 'more'].includes(v));
const home = () => Object.keys(VIEWS).find(allowed) ?? 'account';
function frame(title, main, { foot, back, side } = {}) {
  const on = INNER[view]?.[0] ?? view, phone = onPhone();
  const tab = (id, label, className = '') => h('button', { className, 'aria-current': on === id || (id === 'more' && !phone.includes(on)) ? 'page' : 'false', onclick: () => go(id) }, label);
  root.className = side ? 'shell with-side' : 'shell';
  root.replaceChildren(
    h('header', {}, back && h('button', { className: side ? 'narrow' : '', 'aria-label': 'Voltar', onclick: () => (back === true ? go(home()) : go(...back.split('/'))) }, '←'), h('h1', {}, title),
      !back && h('button', { className: 'narrow', onclick: () => go('account') }, 'Conta')),
    ...(side ? [side] : []), main, ...(foot ? [foot] : []),
    h('nav', { 'aria-label': 'Telas' }, h('strong', { className: 'wide brand' }, me.tenant),
      ...Object.keys(VIEWS).filter(allowed).map((v) => tab(v, VIEWS[v][0], phone.includes(v) ? '' : 'wide')),
      tab('more', 'Mais', 'narrow'), tab('account', `Conta de ${me.name}`, 'wide last')));
}
// Cada tela tem um endereço, para o botão voltar do celular voltar à tela anterior.
function go(v, id = null) {
  const hash = `#${v}${id ? `/${id}` : ''}`;
  if (location.hash === hash) show(); else location.hash = hash;
}
function show() {
  const [v, id] = location.hash.slice(1).split('/');
  view = allowed(v) ? v : home();
  current = id ?? null;
  drawn = ''; listKey = ''; password = null;
  draw().catch((e) => toast(e.message));
}
addEventListener('hashchange', () => { if (view !== 'login') show(); });

// O que ela começou a escrever fica guardado no aparelho até enviar.
const drafts = {
  get: (id) => localStorage.getItem(`rascunho:${id}`) ?? '',
  set: (id, text) => (text.trim() ? localStorage.setItem(`rascunho:${id}`, text) : localStorage.removeItem(`rascunho:${id}`)),
  clear: () => Object.keys(localStorage).filter((k) => k.startsWith('rascunho:')).forEach((k) => localStorage.removeItem(k)),
};

function listPane() {
  const pick = (v, label) => h('button', { 'aria-pressed': String(filter === v), onclick: (e) => {
    filter = v; listKey = ''; listTop = 0;
    for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
    drawList().catch((err) => toast(err.message));
  } }, label);
  let timer;
  const box = h('input', { type: 'search', id: 'busca', placeholder: 'Buscar pelo nome', 'aria-label': 'Buscar pelo nome', value: search,
    oninput: () => { search = box.value; clearTimeout(timer); timer = setTimeout(() => drawList().catch((e) => toast(e.message)), 300); } });
  return [box, h('div', { className: 'filters' }, pick('waiting', 'Sem resposta'), pick('all', 'Todos os leads'), pick('outside', 'Não são leads')),
    h('p', { className: 'mut', id: 'explica' }), h('div', { id: 'lista' })];
}
function sidePane() {
  const el = h('aside', { onscroll: () => { listTop = el.scrollTop; } }, ...listPane());
  return el;
}
async function drawList() {
  const asked = `${filter}|${search}`;
  const q = new URLSearchParams({ ...{ waiting: { waiting: true }, all: {}, outside: { lead: false } }[filter], ...(search.trim() && { search: search.trim() }) });
  const rows = await api(`/conversas?${q}`);
  const key = JSON.stringify([asked, rows, current]);
  const box = document.getElementById('lista');
  if (!box || asked !== `${filter}|${search}` || (key === listKey && box.childElementCount)) return;
  listKey = key; list = rows;
  fillList(box);
}
function fillList(box) {
  document.getElementById('explica').textContent = { waiting: '', all: 'Lead é quem pode virar cliente.', outside: 'Contatos antigos e pessoais. Novas mensagens deles não são guardadas no CRM.' }[filter];
  box.replaceChildren(...(list.length ? list.map(row)
    : [h('p', { className: 'mut' }, search.trim() ? 'Ninguém com esse nome aqui.' : { waiting: 'Ninguém está esperando resposta.', all: 'Nenhuma conversa ainda.', outside: 'Ninguém por aqui.' }[filter])]));
  const side = box.closest('aside');
  if (side) side.scrollTop = listTop;
}
const alertOf = (c) => (!c.is_lead || !c.waiting ? '' : !c.window.open ? 'Prazo encerrado' : c.window.until ? `Responder até ${when(c.window.until)}` : 'Sem resposta');
function row(c) {
  const draft = c.is_lead && drafts.get(c.id);
  const alert = alertOf(c);
  return h('button', { className: 'item', 'aria-current': String(current === c.id), onclick: () => go('open', c.id) },
    h('div', { className: 'row' }, h('strong', {}, c.name), h('span', { className: 'mut' }, KIND[c.kind])),
    h('p', {}, draft ? `Rascunho: ${draft}` : c.is_lead ? c.preview ?? 'Mensagens anteriores no celular' : `Escreveu em ${when(c.last_inbound_at)}`),
    h('div', { className: 'row' }, h('span', { className: 'mut' }, c.is_lead ? [STATUS[c.status], c.owner].filter(Boolean).join(' · ') : ''), h('span', { className: 'warn' }, alert)));
}

function composer(c) {
  if (!c.is_lead) return h('div', { className: 'composer mut' }, 'Fora dos leads: novas mensagens aparecem só no celular. Marque “É lead” para atender por aqui.');
  if (!c.window.open) return h('div', { className: 'composer mut' }, c.window.reason);
  let file = null, recorder = null;
  const text = h('textarea', { id: 'texto', rows: 2, placeholder: 'Escreva a resposta', 'aria-label': 'Resposta', value: drafts.get(c.id), oninput: () => drafts.set(c.id, text.value) });
  const pending = h('div', {});
  const send = h('button', { className: 'pri' }, 'Enviar');
  const setLabel = (label) => { send.textContent = label; };
  const attach = (f) => {
    pending.querySelectorAll('[src]').forEach((el) => URL.revokeObjectURL(el.src));
    file = f;
    picker.value = '';
    if (!f) return pending.replaceChildren();
    const src = URL.createObjectURL(f);
    pending.replaceChildren(h('div', { className: 'pending' },
      f.type.startsWith('image/') ? h('img', { src, alt: 'Foto escolhida' }) : f.type.startsWith('video/') ? h('video', { src, controls: true }) : f.type.startsWith('audio/') ? h('audio', { src, controls: true }) : h('span', {}, f.name),
      h('button', { type: 'button', onclick: () => attach(null) }, 'Remover')));
  };
  const input = (props) => { const el = h('input', { type: 'file', hidden: true, ...props, onchange: () => el.files[0] && attach(el.files[0]) }); return el; };
  const picker = input({ accept: 'image/jpeg,image/png,image/webp,video/*,audio/*,application/pdf', id: 'arquivo' });
  const mic = h('button', { type: 'button', className: 'icon', 'aria-label': 'Gravar áudio', title: 'Gravar áudio', onclick: async () => {
    if (recorder) return recorder.stop();
    if (!isSecureContext) {
      // Sem HTTPS o navegador não libera o microfone.
      const { secureUrl } = await api('/eu').catch(() => ({}));
      attach(null);
      return pending.replaceChildren(h('p', { className: 'warn' }, 'Por este endereço o celular não libera o microfone. ',
        secureUrl ? h('a', { href: secureUrl }, 'Abra o CRM pelo endereço seguro') : 'Peça o endereço seguro (https) a quem instalou o CRM', ' para gravar.'));
    }
    if (!navigator.mediaDevices || !window.MediaRecorder) return toast('Este navegador não grava áudio. Tente pelo Chrome ou Safari.');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const parts = [];
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => parts.push(e.data);
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        attach(new File(parts, 'audio', { type: (recorder.mimeType || parts[0]?.type || 'audio/mp4').split(';')[0] }));
        recorder = null; send.disabled = false;
        mic.textContent = '🎤'; mic.setAttribute('aria-label', 'Gravar áudio');
      };
      recorder.start();
      send.disabled = true;
      mic.textContent = '⏹'; mic.setAttribute('aria-label', 'Parar gravação');
      pending.replaceChildren(h('div', { className: 'pending warn' }, 'Gravando… toque em ⏹ para terminar.'));
    } catch (e) {
      recorder = null;
      toast(e.name === 'NotFoundError' ? 'Não encontrei um microfone neste aparelho.' : 'O microfone está bloqueado. Libere-o nas permissões do navegador para este endereço.');
    }
  } }, '🎤');
  return h('div', { className: 'foot' }, pending,
    c.kind === 'comentario' && h('p', { className: 'warn' }, 'O Instagram permite uma única resposta a este comentário. Escreva tudo nela: a conversa só continua se a pessoa responder.'),
    h('form', { className: 'composer', onsubmit: attempt(async () => {
      if (recorder) return;
      const sent = file?.type.startsWith('audio/') ? '' : text.value;
      try {
        if (file) {
          setLabel('Enviando…');
          await api(`/conversas/${c.id}/midia`, null, { method: 'POST', body: file,
            headers: { 'content-type': file.type, 'x-nome': encodeURIComponent(file.name ?? ''), 'x-legenda': encodeURIComponent(sent) } });
          attach(null);
        } else await api(`/conversas/${c.id}/responder`, { text: sent });
        // Preserva o que ela tenha digitado enquanto a mensagem saía.
        if (text.value === sent) text.value = '';
        drafts.set(c.id, text.value);
      } finally { setLabel('Enviar'); if (view === 'open' && current === c.id) await draw(); }
    }) }, c.kind === 'whatsapp' && h('button', { type: 'button', className: 'icon', title: 'Anexar foto, vídeo, áudio ou PDF', 'aria-label': 'Anexar arquivo', onclick: () => picker.click() }, '📎'),
      c.kind === 'whatsapp' && mic, text, send), picker);
}
const NAMES = { imagem: 'Foto', video: 'Vídeo', audio: 'Áudio', documento: 'Documento', figurinha: 'Figurinha' };
function mediaNode(m) {
  const { kind, state, name } = m.media;
  const src = mediaUrl(m.id);
  const lost = state === 'falhou' || (state === 'baixando' && Date.now() - new Date(m.created_at) > 15 * 60e3);
  if (state !== 'pronta') return h('em', {}, lost ? `${NAMES[kind]}: veja no celular` : `${NAMES[kind]}: carregando…`);
  if (kind === 'imagem' || kind === 'figurinha') return h('a', { href: src, target: '_blank', rel: 'noopener' }, h('img', { src, alt: NAMES[kind], loading: 'lazy' }));
  if (kind === 'video') return h('video', { src, controls: true, preload: 'metadata' });
  if (kind === 'audio') return h('audio', { src, controls: true, preload: 'metadata' });
  return h('a', { href: src, target: '_blank', rel: 'noopener' }, name || 'Abrir documento');
}
function bubble(m) {
  const el = h('div', { className: `msg ${m.direction === 'saida' ? 'mine' : ''}` }, m.media && mediaNode(m), m.body,
    h('small', {}, `${m.author === 'automatica' ? 'Resposta automática · ' : ''}${m.user ? `${m.author === 'agente' ? 'Assistente, aprovado por ' : ''}${m.user} · ` : ''}${when(m.created_at)}${m.status === 'falhou' ? ' · não enviada' : m.status === 'enviando' ? ' · enviando' : ''}`));
  el.dataset.key = JSON.stringify(m);
  return el;
}
// Mexe só no que mudou: um áudio tocando não pode parar quando chega outra mensagem.
function patch(box, messages) {
  const keys = new Set(messages.map((m) => JSON.stringify(m)));
  for (const el of [...box.children]) if (!keys.has(el.dataset.key)) el.remove();
  messages.forEach((m, i) => { if (box.children[i]?.dataset.key !== JSON.stringify(m)) box.insertBefore(bubble(m), box.children[i] ?? null); });
}
const HISTORY = {
  situacao: (d) => `mudou de ${STATUS[d.de]} para ${STATUS[d.para]}`,
  lead: (d) => (d.para ? 'marcou como lead' : 'tirou dos leads'),
  responsavel: (d) => (d.para ? `passou o atendimento para ${d.para}` : 'deixou sem responsável'),
};
function thread(c, events, orders) {
  const owner = h('select', { id: 'responsavel', onchange: attempt(async () => {
    try { await api(`/conversas/${c.id}/responsavel`, { user: owner.value || null }); toast('Responsável atualizado'); } finally { drawn = ''; listKey = ''; await draw(); }
  }) }, h('option', { value: '' }, 'Ninguém'),
    ...[...attendants, ...(c.owner_id && !attendants.some((a) => a.id === c.owner_id) ? [{ id: c.owner_id, name: c.owner }] : [])]
      .map((a) => h('option', { value: a.id, selected: a.id === c.owner_id }, a.name)));
  const status = h('select', { 'aria-label': 'Situação', onchange: attempt(async () => { await api(`/conversas/${c.id}/situacao`, { status: status.value }); toast('Situação atualizada'); listKey = ''; await draw(); }) },
    ...Object.entries(STATUS).map(([value, label]) => h('option', { value, selected: value === c.status }, label)));
  const until = c.is_lead && c.waiting && c.window.open && c.window.until;
  return h('div', { id: 'topo' }, h('div', { className: 'row' }, h('span', { className: 'mut' }, [KIND[c.kind], c.origin_ref].filter(Boolean).join(' · ')), status),
    h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: c.is_lead, onchange: attempt(async (e) => {
      const lead = e.currentTarget.checked;
      try { await api(`/conversas/${c.id}/lead`, { lead }); toast(lead ? 'Agora é lead' : 'Saiu dos leads'); } finally { drawn = ''; await draw(); }
    }) }), 'É lead (pode virar cliente)'),
    c.is_lead && attendants.length > 1 && h('label', { className: 'check' }, 'Quem atende', owner),
    until && h('p', { className: 'warn' }, `Responder até ${when(until)}`),
    c.is_lead && h('div', { className: 'actions' }, ...(can('pedidos') ? orders : []).map((o) => h('button', { onclick: () => go('order', o.id) }, `${o.quote ? 'Orçamento' : 'Pedido'} nº ${o.number}`)),
      can('pedidos-editar') && h('button', { onclick: () => go('newquote', c.id) }, 'Criar orçamento'),
      can('pedidos-editar') && h('button', { onclick: () => go('neworder', c.id) }, 'Criar pedido')),
    events.length > 0 && h('details', {}, h('summary', {}, 'Histórico'), ...events.map((e) => h('p', { className: 'mut' }, `${e.user} ${HISTORY[e.kind]?.(e.detail) ?? e.kind}, ${when(e.created_at)}`))));
}

async function draw() {
  if (view === 'inbox') {
    if (!drawn) {
      if (wide.matches) frame('Conversas', h('main', {}, h('p', { className: 'mut' }, 'Escolha uma conversa na lista.')), { side: sidePane() });
      else frame('Conversas', h('main', {}, ...listPane()));
      drawn = 'inbox';
    }
    await drawList();
  } else if (view === 'open') {
    const id = current;
    if (!attendants.length) attendants = await api('/atendentes');
    const { conversation: c, messages, events, orders } = await api(`/conversas/${id}`);
    const key = JSON.stringify([c, messages, events, orders]);
    if (wide.matches && drawn) drawList().catch(() => {});
    if (view !== 'open' || current !== id || key === drawn) return;
    // O campo de resposta só é refeito quando muda o que ela pode fazer: assim o teclado não fecha.
    const mode = `${id}|${c.is_lead}|${c.window.open}`;
    let main = drawn && mode === drawnMode && document.querySelector('main');
    if (main) document.getElementById('topo').replaceWith(thread(c, events, orders));
    else {
      main = h('main', {}, thread(c, events, orders), h('div', { id: 'mensagens' }));
      frame(c.name, main, { foot: composer(c), back: true, side: wide.matches && sidePane() });
      if (wide.matches) { if (list.length) fillList(document.getElementById('lista')); listKey = ''; drawList().catch((e) => toast(e.message)); }
      // Fica no fim da conversa, mesmo quando uma foto carrega depois, a menos que ela tenha rolado para cima.
      atEnd = true;
      const box = main;
      box.addEventListener('scroll', () => { atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60; });
      for (const e of ['load', 'loadedmetadata']) box.addEventListener(e, () => { if (atEnd) box.scrollTop = box.scrollHeight; }, true);
    }
    patch(document.getElementById('mensagens'), messages);
    if (atEnd) main.scrollTop = main.scrollHeight;
    drawn = key; drawnMode = mode;
  } else if (view === 'channels') {
    const channels = await api('/canais');
    const ch = channels.find((c) => c.kind === 'whatsapp_qr');
    const ig = channels.find((c) => c.kind === 'instagram');
    const key = JSON.stringify(channels);
    if (view !== 'channels' || key === drawn) return;
    drawn = key;
    const state = ch?.state ?? 'desconectado';
    const text = { conectado: 'Conectado.', aguardando_qr: 'No celular, abra WhatsApp > Aparelhos conectados > Conectar aparelho e aponte para o código.',
      conectando: 'Preparando o código…', reconectando: 'Reconectando…', desconectado: ch?.error ?? 'Desconectado.' }[state];
    frame('Canais', h('main', {}, h('h2', {}, 'WhatsApp'), h('p', {}, text),
      state === 'conectado' && h('p', { className: 'mut' }, ch.known_at
        ? `${ch.known} identificações de contatos antigos reconhecidas. Eles não entram como lead.`
        : 'Os contatos antigos ainda não foram reconhecidos. Isso acontece logo depois de ler o QR code: se passar de alguns minutos, desconecte e conecte de novo.'),
      ch?.qr && h('img', { src: ch.qr, alt: 'QR code do WhatsApp', width: 320, height: 320 }),
      state === 'desconectado'
        ? h('button', { className: 'pri', onclick: attempt(async () => { await api('/canais/whatsapp', {}); await draw(); }) }, 'Conectar WhatsApp')
        : h('p', {}, h('button', { onclick: attempt(async () => { if (state === 'conectado' && !confirm('Desconectar o WhatsApp do CRM?')) return; await api(`/canais/${ch.id}/desconectar`, {}); await draw(); }) }, state === 'conectado' ? 'Desconectar' : 'Cancelar')),
      h('h2', {}, 'Instagram'), h('p', { className: ig?.error ? 'warn' : '' }, ig ? ig.error ?? `Conectado: @${ig.name}` : 'Ainda não conectado. A primeira conexão é feita na instalação.'), greetingBox()));
  } else if (view === 'agent') agentView();
  else if (view === 'kanban') await kanbanView();
  else if (view === 'shopping') await shoppingView();
  else if (view === 'stock') await stockView();
  else if (view === 'prices') await pricesView();
  else if (view === 'money') await moneyView();
  else if (INNER[view]) await INNER[view][2]();
  else if (view === 'clients') await clientsView();
  else if (view === 'team') await teamView();
  else if (view === 'more') frame('Mais', h('main', {}, ...Object.keys(VIEWS).filter((v) => allowed(v) && !onPhone().includes(v)).map((v) => h('button', { className: 'item', onclick: () => go(v) }, VIEWS[v][0])),
    h('button', { className: 'item', onclick: () => go('account') }, 'Conta')));
  else if (view === 'account') accountView();
}

// A dona escreve a mensagem: nada aqui passa pelo assistente.
function greetingBox() {
  const el = h('section', {});
  api('/canais/primeira-resposta').then((g) => {
    const check = (label, checked, set) => h('label', { className: 'check' }, h('input', { type: 'checkbox', checked, onchange: (e) => { set(e.target.checked); sync(); } }), label);
    const has = (list, x) => (on) => { g[list] = on ? [...g[list], x] : g[list].filter((y) => y !== x); };
    const input = (label, key, props) => h('label', { className: 'field' }, label, h('input', { ...props, value: g[key], onchange: (e) => { g[key] = props.type === 'number' ? Number(e.target.value) : e.target.value; } }));
    const hours = h('div', { className: 'quote' }, h('div', { className: 'pair' }, input('Atendo a partir de', 'from', { type: 'time', required: true }), input('Atendo até', 'to', { type: 'time', required: true })),
      h('div', { className: 'actions' }, ...['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d, i) => check(d, g.days.includes(i), has('days', i)))));
    const note = h('p', { className: 'warn' }, 'O Instagram aceita uma só resposta por comentário. A automática ocupa essa vez, e a conversa só continua se a pessoa responder no direct.');
    const sync = () => { hours.hidden = g.when !== 'fora'; note.hidden = !g.kinds.includes('comentario'); };
    const save = attempt(async () => { await api('/canais/primeira-resposta', { on: g.on, text: g.text, delay: g.delay, kinds: g.kinds, when: g.when, from: g.from, to: g.to, days: g.days }); toast(g.on ? 'Salvo. A resposta automática está ligada.' : 'Salvo. A resposta automática está desligada.'); });
    el.replaceChildren(h('h2', {}, 'Primeira resposta automática'), h('p', {}, 'Vai uma só vez, para quem escreve pela primeira vez e ainda não foi respondido. A conversa continua em Responder.'),
      h('form', { className: 'quote', onsubmit: save }, check('Responder automaticamente', g.on, (v) => { g.on = v; }),
        h('label', { className: 'field' }, 'Mensagem', h('textarea', { rows: 4, maxLength: 1000, value: g.text, onchange: (e) => { g.text = e.target.value; } })),
        h('div', { className: 'pair' }, input('Esperar (minutos)', 'delay', { type: 'number', min: 0, max: 15, required: true }),
          h('label', { className: 'field' }, 'Quando', h('select', { onchange: (e) => { g.when = e.target.value; sync(); } }, ...[['sempre', 'A qualquer hora'], ['fora', 'Fora do horário']].map(([v, t]) => h('option', { value: v, selected: g.when === v }, t))))),
        hours, h('div', { className: 'actions' }, ...[['whatsapp', 'WhatsApp'], ['direct', 'Direct'], ['comentario', 'Comentários']].map(([k, t]) => check(t, g.kinds.includes(k), has('kinds', k)))), note,
        h('div', {}, h('button', { className: 'pri' }, 'Salvar'))));
    sync();
  }).catch((e) => toast(e.message));
  return el;
}

// A mesma pessoa pode ter comentário e direct: vale a conversa mais recente.
const people = (rows) => [...new Map([...rows].reverse().map((c) => [c.lead_id, c])).values()].reverse();
const latest = (c) => (c.last_message_at ? when(c.last_message_at) : '');

const BOARD = ['novo', 'em_conversa', 'orcamento', 'fechado'];
async function kanbanView() {
  const [found, { stages, orders, leads, quotes }] = await Promise.all([can('conversas') ? api('/conversas') : [], api('/pedidos')]);
  const rows = people(found), key = JSON.stringify([rows, orders, stages, quotes]);
  if (view !== 'kanban' || dragging || key === drawn) return;
  const old = document.getElementById('quadro'), left = old?.scrollLeft ?? 0;
  const column = (name, kind, id, cards) => {
    const col = h('section', { 'aria-label': name }, h('h3', {}, name, h('span', {}, String(cards.length))), ...cards);
    col.dataset[kind] = id;
    return col;
  };
  const refresh = async () => { drawn = ''; if (view === 'kanban') await kanbanView().catch((err) => toast(err.message)); };
  const quotesOf = (c) => quotes.filter((q) => q.lead_id === c.lead_id);
  const loose = quotes.filter((q) => !rows.some((c) => c.lead_id === q.lead_id && c.status === 'orcamento'));
  const leadCard = (c) => h('div', { className: 'card', onpointerdown: (e) => grab(e, {
    // Passar para a primeira etapa do pedido abre o pedido novo desse cliente.
    accept: (to) => (to.status ? to.status !== c.status : to.stage === 'sinal' && can('pedidos-editar')),
    drop: async (to) => {
      const q = quotesOf(c)[0];
      if (to.stage && !q) return go('neworder', c.id);
      if (to.stage) {
        try { if (confirm(`${c.name} aprovou o orçamento nº ${q.number}, de ${brl(q.total)}?`)) await api(`/pedidos/${q.id}/aprovar`, {}); } catch (err) { toast(err.message); }
        return refresh();
      }
      try { await api(`/conversas/${c.id}/situacao`, { status: to.status }); } catch (err) { toast(err.message); }
      await refresh();
    } }) },
    h('button', { onclick: () => go('open', c.id) }, c.name), h('p', {}, c.preview ?? ''),
    h('div', { className: 'row' }, h('span', { className: 'mut' }, [KIND[c.kind], c.owner].filter(Boolean).join(' · ')), h('span', { className: 'warn' }, alertOf(c))),
    ...(c.status === 'orcamento' ? quotesOf(c) : []).map(quoteLine),
    c.status === 'fechado' && can('pedidos-editar') && h('button', { className: 'more', onclick: () => go('neworder', c.id) }, 'Criar pedido'));
  const order = (o) => h('div', { className: 'card', onpointerdown: (e) => grab(e, {
    accept: (to) => !!to.stage && canMove(o.stage, to.stage),
    drop: async (to) => { try { await moveOrder(o.id, to.stage); } catch (err) { toast(err.message); } await refresh(); } }) }, ...orderCard(o).filter(Boolean));
  // Fechado só aparece com quem ainda não tem pedido: depois disso, quem anda é o pedido.
  const lead = (s) => rows.filter((c) => c.status === s && (s !== 'fechado' || !leads.includes(c.lead_id)));
  const lane = (name, cols) => { const el = h('div', { className: 'lane' }, h('h2', {}, name), h('div', {}, ...cols)); el.style.flex = `${cols.length} 0 ${cols.length * 222}px`; return el; };
  const board = h('div', { id: 'quadro' },
    can('conversas') && lane('Negociação', BOARD.filter((s) => s !== 'fechado' || lead(s).length).map((s) => column(s === 'fechado' ? 'Fechado, sem pedido' : STATUS[s], 'status', s, [...lead(s).map(leadCard), ...(s === 'orcamento' ? loose.map((q) => h('div', { className: 'card' }, h('button', { onclick: () => go('order', q.id) }, q.customer), quoteLine(q))) : [])]))),
    lane('Pedidos', stages.map((s) => column(s.name, 'stage', s.id, orders.filter((o) => o.column === s.id).map(order)))));
  frame('Kanban', h('main', {}, h('div', { className: 'row bar' }, h('p', { className: 'mut' }, wide.matches ? 'Arraste o cartão para mudar de etapa.' : 'Abra o cartão para mudar de etapa.'),
    can('pedidos-editar') && h('div', { className: 'actions' }, h('button', { onclick: () => go('newquote') }, 'Novo orçamento'), h('button', { onclick: () => go('neworder') }, 'Novo pedido'))), board));
  board.scrollLeft = left;
  drawn = key;
}
// Arrasta só com o mouse: no celular, o mesmo gesto rola a tela.
function grab(e, { accept, drop }) {
  if (e.pointerType !== 'mouse' || e.button !== 0) return;
  const el = e.currentTarget, board = document.getElementById('quadro'), x = e.clientX, y = e.clientY, from = board.scrollLeft;
  let over = null, timer = null, last = e;
  const place = () => {
    el.style.transform = `translate(${last.clientX - x + board.scrollLeft - from}px, ${last.clientY - y}px)`;
    const col = document.elementFromPoint(last.clientX, last.clientY)?.closest('#quadro section');
    over = col && accept(col.dataset) ? col : null;
    board.querySelectorAll('section').forEach((s) => s.classList.toggle('target', s === over));
  };
  const move = (m) => {
    last = m;
    if (!dragging && Math.hypot(m.clientX - x, m.clientY - y) < 6) return;
    if (!dragging) {
      dragging = true;
      el.classList.add('moving');
      // Perto da borda, o quadro rola para mostrar as outras etapas.
      timer = setInterval(() => {
        const r = board.getBoundingClientRect(), by = last.clientX > r.right - 50 ? 14 : last.clientX < r.left + 50 ? -14 : 0;
        if (by) { board.scrollLeft += by; place(); }
      }, 16);
    }
    place();
  };
  const end = async (m) => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
    clearInterval(timer);
    const col = m.type === 'pointerup' && dragging ? over : null;
    dragging = false;
    board.querySelectorAll('section').forEach((s) => s.classList.remove('target'));
    el.classList.remove('moving');
    el.style.transform = '';
    if (!col) return;
    if (col.dataset.status) col.append(el);
    await drop(col.dataset);
  };
  addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
}

async function clientsView() {
  const asked = find;
  const rows = people(await api(`/conversas?${new URLSearchParams(find.trim() ? { search: find.trim() } : {})}`));
  const key = JSON.stringify([asked, rows]);
  if (view !== 'clients' || asked !== find || key === drawn) return;
  if (!drawn) {
    let timer;
    const box = h('input', { type: 'search', id: 'busca', placeholder: 'Buscar pelo nome', 'aria-label': 'Buscar pelo nome', value: find,
      oninput: () => { find = box.value; clearTimeout(timer); timer = setTimeout(() => draw().catch((e) => toast(e.message)), 300); } });
    frame('Clientes', h('main', {}, box, h('div', { id: 'clientes' })));
  }
  drawn = key;
  const cells = (tag, ...v) => v.map((x, i) => h(tag, { className: i === 1 || i === 3 ? 'wide' : '', ...(tag === 'th' && { scope: 'col' }) }, x));
  document.getElementById('clientes').replaceChildren(rows.length
    ? h('table', {}, h('thead', {}, h('tr', {}, ...cells('th', 'Nome', 'Canal', 'Situação', 'Quem atende', 'Última mensagem'))),
      h('tbody', {}, ...rows.map((c) => h('tr', {}, ...cells('td', h('button', { className: 'link', onclick: () => go('open', c.id) }, c.name), KIND[c.kind], STATUS[c.status], c.owner ?? '', latest(c))))))
    : h('p', { className: 'mut' }, find.trim() ? 'Ninguém com esse nome.' : 'Nenhum cliente ainda.'));
}

async function teamView() {
  const { people: team, roles } = await api('/equipe');
  if (view !== 'team') return;
  const reload = async () => { attendants = []; if (view === 'team') await teamView(); };
  const pick = (value, props = {}) => h('select', props, ...[...new Set([...(value ? [value] : []), ...roles])].map((r) => h('option', { value: r, selected: r === value }, ROLE[r])));
  const person = (p) => {
    const self = p.id === me.id;
    const role = pick(p.role, { disabled: self, 'aria-label': `Perfil de ${p.name}`, onchange: attempt(async () => { try { await api(`/equipe/${p.id}`, { role: role.value }); toast('Perfil atualizado'); } finally { await reload(); } }) });
    return h('div', { className: 'person' }, h('div', {}, h('strong', {}, p.name), h('div', { className: 'mut' }, p.email)), role,
      self ? h('span', { className: 'mut' }, 'Você') : h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: p.active, onchange: attempt(async (e) => {
        const active = e.currentTarget.checked;
        try { if (active || confirm(`Bloquear o acesso de ${p.name}?`)) await api(`/equipe/${p.id}`, { active }); } finally { await reload(); }
      }) }), 'Pode entrar'),
      !self && h('button', { onclick: attempt(async () => {
        if (!confirm(`Criar uma senha nova para ${p.name}? A atual deixa de funcionar.`)) return;
        password = { name: p.name, value: (await api(`/equipe/${p.id}/senha`, {})).password };
        await reload();
      }) }, 'Nova senha'));
  };
  const name = h('input', { id: 'nome', required: true, maxLength: 100, autocomplete: 'off' }), email = h('input', { id: 'email', type: 'email', required: true, autocomplete: 'off' }), role = pick(null, { id: 'perfil' });
  role.value = 'atendimento';
  frame('Equipe', h('main', {},
    password && h('div', { className: 'draft' }, h('strong', {}, `Senha de ${password.name}: `, h('code', {}, password.value)),
      h('p', {}, 'Anote ou envie agora, porque ela não aparece de novo. A pessoa pode trocar em Conta.'), h('button', { onclick: () => { password = null; teamView().catch((e) => toast(e.message)); } }, 'Já anotei')),
    h('p', { className: 'mut' }, 'Dona vê e muda tudo. Atendimento conversa com clientes, cria pedidos e registra pagamentos. Produção vê os pedidos sem os valores de venda, move as etapas de produção e cuida de compras e estoque. Financeiro vê pedidos, registra pagamentos e cuida das contas.'),
    ...team.map(person),
    h('form', { className: 'stack', onsubmit: attempt(async () => {
      password = { name: name.value, value: (await api('/equipe', { name: name.value, email: email.value, role: role.value })).password };
      await reload();
    }) }, h('h2', {}, 'Adicionar pessoa'), h('label', { htmlFor: 'nome' }, 'Nome'), name, h('label', { htmlFor: 'email' }, 'E-mail'), email,
      h('label', { htmlFor: 'perfil' }, 'Perfil'), role, h('button', { className: 'pri' }, 'Adicionar'))));
}

function accountView() {
  const field = (id, autocomplete) => h('input', { id, type: 'password', autocomplete, required: true, minLength: id === 'atual' ? 1 : 10 });
  const current = field('atual', 'current-password'), next = field('nova', 'new-password'), again = field('repetir', 'new-password');
  frame('Conta', h('main', {}, h('p', {}, `${me.name} · ${ROLE[me.role]} · ${me.tenant}`), can('empresa') && companyBox(),
    h('form', { className: 'stack', onsubmit: attempt(async () => {
      if (next.value !== again.value) throw new Error('As duas senhas novas estão diferentes');
      await api('/senha', { current: current.value, next: next.value });
      go(home());
      toast('Senha trocada. Os outros aparelhos precisam entrar de novo.');
    }) }, h('h2', {}, 'Trocar senha'), h('label', { htmlFor: 'atual' }, 'Senha atual'), current,
      h('label', { htmlFor: 'nova' }, 'Nova senha (mínimo 10 caracteres)'), next,
      h('label', { htmlFor: 'repetir' }, 'Repita a nova senha'), again,
      h('button', { className: 'pri' }, 'Trocar senha')),
    h('p', {}, h('button', { onclick: attempt(async () => { await api('/sair', {}); chat = []; asking = ''; me = null; attendants = []; list = []; search = ''; find = ''; filter = 'waiting'; drafts.clear(); loginView(); }) }, 'Sair do CRM'))), { back: true });
}

function agentView() {
  const text = h('textarea', { rows: 2, required: true, placeholder: 'Peça algo', 'aria-label': 'Pedido ao assistente', value: asking, oninput: () => { asking = text.value; } });
  const ask = async (value) => {
    const history = chat.filter((m) => m.content).slice(-10).map(({ role, content, engine }) => ({ role, content: content.slice(0, 4000), ...(engine && { engine }) }));
    chat.push({ role: 'user', content: value });
    busy = true; agentView();
    try {
      const r = await api('/agente', { text: value, history });
      chat.push({ role: 'assistant', content: r.text, engine: r.engine }, ...r.notices.map((notice) => ({ notice })), ...r.proposals.map((draft) => ({ draft })));
    } catch (e) { chat.push({ role: 'assistant', content: e.message }); }
    busy = false;
    if (view === 'agent') agentView();
  };
  const draft = (m) => {
    const box = h('textarea', { rows: 3, value: m.draft.body, 'aria-label': `Mensagem para ${m.draft.name}` });
    const decide = (approve) => attempt(async () => {
      await api(`/agente/rascunhos/${m.draft.id}`, m.draft.change ? { approve } : { approve, text: box.value });
      const done = m.draft.change ? (approve ? `Feito: ${m.draft.name}.` : `Deixei ${m.draft.name} como estava.`) : approve ? 'Mensagem enviada.' : 'Rascunho descartado.';
      delete m.draft; m.role = 'assistant'; m.content = done;
      agentView();
    });
    const { change, name, alert } = m.draft;
    if (change) return h('div', { className: 'draft' }, h('strong', {}, change.campo === 'situacao'
      ? `Mudar ${name} de ${STATUS[change.de]} para ${STATUS[change.para]}?`
      : change.para ? `Colocar ${name} na lista de clientes?` : `Tirar ${name} da lista de clientes?`),
      h('div', { className: 'row' }, h('button', { onclick: decide(false) }, 'Não'), h('button', { className: 'pri', onclick: decide(true) }, 'Confirmar')));
    return h('div', { className: 'draft' }, h('strong', {}, `Enviar para ${m.draft.name} (${KIND[m.draft.kind]})?`), alert && h('p', { className: 'warn' }, alert), box,
      h('div', { className: 'row' }, h('button', { onclick: decide(false) }, 'Descartar'), h('button', { className: 'pri', onclick: decide(true) }, 'Enviar')));
  };
  const main = h('main', { 'aria-live': 'polite' },
    ...(chat.length ? chat.map((m) => m.draft ? draft(m) : m.notice ? h('p', { className: 'warn' }, m.notice) : h('div', { className: `msg ${m.role === 'user' ? 'mine' : ''}` }, m.content))
      : [h('p', { className: 'mut' }, 'Peça do seu jeito. Por exemplo:'),
         h('button', { className: 'item', onclick: () => ask('Quem está sem resposta?') }, 'Quem está sem resposta?')]),
    busy && h('p', { className: 'mut' }, 'Pensando…'));
  frame('Assistente', main, { foot: h('form', { className: 'composer', onsubmit: (e) => { e.preventDefault(); if (!busy) { const value = text.value; asking = ''; ask(value); } } }, text,
    h('button', { className: 'pri', disabled: busy }, 'Pedir')) });
  main.scrollTop = main.scrollHeight;
}

export { api, attempt, can, current, drafts, frame, go, h, me, mediaUrl, toast, view, when };

async function start() { me = await api('/eu'); }
wide.addEventListener('change', () => { if (me && view !== 'login') show(); });
setInterval(() => { if (!document.hidden && ['inbox', 'open', 'channels', 'kanban', 'clients'].includes(view)) draw().catch(() => {}); }, 5000);
start().then(show).catch(() => loginView());
