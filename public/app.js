const root = document.getElementById('app');
const STATUS = { novo: 'Novo', em_conversa: 'Em conversa', orcamento: 'Orçamento', fechado: 'Fechado', perdido: 'Perdido' };
const KIND = { whatsapp: 'WhatsApp', direct: 'Direct', comentario: 'Comentário' };
let view = 'inbox', current = null, filter = 'waiting', chat = [], busy = false, drawn = '';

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
  setTimeout(() => document.getElementById('toast')?.remove(), 5000);
}
async function api(path, data) {
  const res = await fetch(`/api${path}`, data && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
    .catch(() => { throw new Error('Sem conexão com o CRM'); });
  const out = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/entrar') { loginView(); throw new Error('Entre de novo'); }
  if (!res.ok) throw new Error(out.error ?? 'Algo deu errado');
  return out;
}
const attempt = (fn) => async (e) => {
  e?.preventDefault?.();
  const b = e?.submitter ?? e?.currentTarget;
  if (b) b.disabled = true;
  try { await fn(e); } catch (err) { toast(err.message); } finally { if (b) b.disabled = false; }
};
const when = (d) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const deadline = (c) => c.waiting && (!c.window.open ? c.window.reason : c.window.until && `Responder até ${when(c.window.until)}`);

function loginView() {
  view = 'login';
  const email = h('input', { type: 'email', autocomplete: 'username', required: true, id: 'email' });
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: true, id: 'senha' });
  root.replaceChildren(h('form', { className: 'login', onsubmit: attempt(async () => {
    await api('/entrar', { email: email.value, password: password.value });
    go('inbox');
  }) }, h('h1', {}, 'Entrar'), h('label', { htmlFor: 'email' }, 'E-mail'), email, h('label', { htmlFor: 'senha' }, 'Senha'), password,
    h('button', { className: 'pri' }, 'Entrar')));
}
function frame(title, main, extra, back) {
  const tab = (id, label) => h('button', { 'aria-current': view === id ? 'page' : 'false', onclick: () => go(id) }, label);
  root.replaceChildren(
    h('header', {}, back && h('button', { 'aria-label': 'Voltar', onclick: () => go('inbox') }, '←'), h('h1', {}, title),
      !back && h('button', { onclick: () => go('account') }, 'Conta')),
    main, ...(extra ? [extra] : []), h('nav', {}, tab('inbox', 'Conversas'), tab('agent', 'Assistente'), tab('channels', 'Canais')));
}
function go(v, id = null) { view = v; current = id; drawn = ''; draw().catch((e) => toast(e.message)); }

async function draw() {
  if (view === 'inbox') {
    const list = await api(`/conversas${{ waiting: '?waiting=true', all: '', outside: '?lead=false' }[filter]}`);
    const key = JSON.stringify(list);
    if (view !== 'inbox' || key === drawn) return;
    drawn = key;
    const pick = (v, label) => h('button', { 'aria-pressed': String(filter === v), onclick: () => { filter = v; go('inbox'); } }, label);
    frame('Conversas', h('main', {}, h('div', { className: 'filters' }, pick('waiting', 'Sem resposta'), pick('all', 'Todos os leads'), pick('outside', 'Não são leads')),
      filter === 'outside' && h('p', { className: 'mut' }, 'Contatos antigos e pessoais. Novas mensagens deles não são guardadas no CRM.'),
      ...(list.length ? list.map((c) => h('button', { className: 'item', onclick: () => go('open', c.id) },
        h('div', { className: 'row' }, h('strong', {}, c.name), h('span', { className: 'mut' }, KIND[c.kind])),
        h('p', {}, c.is_lead ? c.preview ?? 'Mensagens anteriores no celular' : `Escreveu em ${when(c.last_inbound_at)}`),
        h('div', { className: 'row' }, h('span', { className: 'mut' }, c.is_lead ? STATUS[c.status] : ''), h('span', { className: 'warn' }, (c.is_lead && deadline(c)) || ''))))
        : [h('p', { className: 'mut' }, { waiting: 'Ninguém está esperando resposta.', all: 'Nenhuma conversa ainda.', outside: 'Ninguém por aqui.' }[filter])])));
  } else if (view === 'open') {
    const id = current;
    const { conversation: c, messages } = await api(`/conversas/${id}`);
    const key = JSON.stringify([c, messages]);
    if (current !== id || key === drawn) return;
    drawn = key;
    const old = document.getElementById('texto')?.value ?? '';
    const text = h('textarea', { id: 'texto', rows: 2, placeholder: 'Escreva a resposta', 'aria-label': 'Resposta', value: old });
    const status = h('select', { 'aria-label': 'Situação', onchange: attempt(async () => { await api(`/conversas/${id}/situacao`, { status: status.value }); toast('Situação atualizada'); }) },
      ...Object.entries(STATUS).map(([value, label]) => h('option', { value, selected: value === c.status }, label)));
    const main = h('main', {}, h('div', { className: 'row' }, h('span', { className: 'mut' }, [KIND[c.kind], c.origin_ref].filter(Boolean).join(' · ')), status),
      h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: c.is_lead, onchange: attempt(async (e) => {
        const lead = e.currentTarget.checked;
        try { await api(`/conversas/${id}/lead`, { lead }); toast(lead ? 'Agora é lead' : 'Saiu dos leads'); } finally { drawn = ''; await draw(); }
      }) }), 'É lead'),
      h('p', { className: 'warn' }, (c.is_lead && deadline(c)) || ''),
      ...messages.map((m) => h('div', { className: `msg ${m.direction === 'saida' ? 'mine' : ''}` }, m.body,
        h('small', {}, `${when(m.created_at)}${m.status === 'falhou' ? ' · não enviada' : m.status === 'enviando' ? ' · enviando' : ''}`))));
    frame(c.name, main, !c.is_lead
      ? h('div', { className: 'composer mut' }, 'Fora dos leads: novas mensagens aparecem só no celular. Marque “É lead” para atender por aqui.')
      : c.window.open
      ? h('form', { className: 'composer', onsubmit: attempt(async () => {
          try { await api(`/conversas/${id}/responder`, { text: text.value }); text.value = ''; } finally { await draw(); }
        }) }, text, h('button', { className: 'pri' }, 'Enviar'))
      : h('div', { className: 'composer mut' }, c.window.reason), true);
    main.scrollTop = main.scrollHeight;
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
      h('h2', {}, 'Instagram'), h('p', {}, ig ? `Conectado: @${ig.name}` : 'Ainda não conectado. A primeira conexão é feita na instalação.')));
  } else if (view === 'agent') agentView();
  else if (view === 'account') await accountView();
}

async function accountView() {
  const me = await api('/eu');
  if (view !== 'account') return;
  const field = (id, autocomplete) => h('input', { id, type: 'password', autocomplete, required: true, minLength: id === 'atual' ? 1 : 10 });
  const current = field('atual', 'current-password'), next = field('nova', 'new-password'), again = field('repetir', 'new-password');
  frame('Conta', h('main', {}, h('p', {}, `${me.name} · ${me.tenant}`),
    h('form', { className: 'stack', onsubmit: attempt(async () => {
      if (next.value !== again.value) throw new Error('As duas senhas novas estão diferentes');
      await api('/senha', { current: current.value, next: next.value });
      go('inbox');
      toast('Senha trocada. Os outros aparelhos precisam entrar de novo.');
    }) }, h('h2', {}, 'Trocar senha'), h('label', { htmlFor: 'atual' }, 'Senha atual'), current,
      h('label', { htmlFor: 'nova' }, 'Nova senha (mínimo 10 caracteres)'), next,
      h('label', { htmlFor: 'repetir' }, 'Repita a nova senha'), again,
      h('button', { className: 'pri' }, 'Trocar senha')),
    h('p', {}, h('button', { onclick: attempt(async () => { await api('/sair', {}); chat = []; loginView(); }) }, 'Sair do CRM'))), null, true);
}

function agentView() {
  const text = h('textarea', { rows: 2, required: true, placeholder: 'Peça algo', 'aria-label': 'Pedido ao assistente' });
  const ask = async (value) => {
    const history = chat.filter((m) => m.content).slice(-10).map(({ role, content }) => ({ role, content: content.slice(0, 4000) }));
    chat.push({ role: 'user', content: value });
    busy = true; agentView();
    try {
      const r = await api('/agente', { text: value, history });
      chat.push({ role: 'assistant', content: r.text }, ...r.proposals.map((draft) => ({ draft })));
    } catch (e) { chat.push({ role: 'assistant', content: e.message }); }
    busy = false;
    if (view === 'agent') agentView();
  };
  const draft = (m) => {
    const box = h('textarea', { rows: 3, value: m.draft.body, 'aria-label': `Mensagem para ${m.draft.name}` });
    const decide = (approve) => attempt(async () => {
      await api(`/agente/rascunhos/${m.draft.id}`, { approve, text: box.value });
      delete m.draft; m.role = 'assistant'; m.content = approve ? 'Mensagem enviada.' : 'Rascunho descartado.';
      agentView();
    });
    return h('div', { className: 'draft' }, h('strong', {}, `Enviar para ${m.draft.name} (${KIND[m.draft.kind]})?`), box,
      h('div', { className: 'row' }, h('button', { onclick: decide(false) }, 'Descartar'), h('button', { className: 'pri', onclick: decide(true) }, 'Enviar')));
  };
  const main = h('main', { 'aria-live': 'polite' },
    ...(chat.length ? chat.map((m) => m.draft ? draft(m) : h('div', { className: `msg ${m.role === 'user' ? 'mine' : ''}` }, m.content))
      : [h('p', { className: 'mut' }, 'Peça do seu jeito. Por exemplo:'),
         h('button', { className: 'item', onclick: () => ask('Quem está sem resposta?') }, 'Quem está sem resposta?')]),
    busy && h('p', { className: 'mut' }, 'Pensando…'));
  frame('Assistente', main, h('form', { className: 'composer', onsubmit: (e) => { e.preventDefault(); if (!busy) ask(text.value); } }, text,
    h('button', { className: 'pri', disabled: busy }, 'Pedir')));
  main.scrollTop = main.scrollHeight;
}

setInterval(() => { if (!document.hidden && ['inbox', 'open', 'channels'].includes(view)) draw().catch(() => {}); }, 5000);
api('/eu').then(() => go('inbox')).catch(() => loginView());
