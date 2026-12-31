const root = document.getElementById('app');
const STATUS = { novo: 'Novo', em_conversa: 'Em conversa', orcamento: 'Orçamento', fechado: 'Fechado', perdido: 'Perdido' };
const KIND = { whatsapp: 'WhatsApp', direct: 'Direct', comentario: 'Comentário' };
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

function loginView() {
  view = 'login';
  const email = h('input', { type: 'email', autocomplete: 'username', required: true, id: 'email' });
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: true, id: 'senha' });
  root.replaceChildren(h('form', { className: 'login', onsubmit: attempt(async () => {
    await api('/entrar', { email: email.value, password: password.value });
    view = '';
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
// Cada tela tem um endereço, para o botão voltar do celular voltar à tela anterior.
function go(v, id = null) {
  const hash = `#${v}${id ? `/${id}` : ''}`;
  if (location.hash === hash) show(); else location.hash = hash;
}
function show() {
  const [v, id] = location.hash.slice(1).split('/');
  view = ['inbox', 'open', 'agent', 'channels', 'account'].includes(v) ? v : 'inbox';
  current = id ?? null;
  drawn = '';
  draw().catch((e) => toast(e.message));
}
addEventListener('hashchange', () => { if (view !== 'login') show(); });

// O que ela começou a escrever fica guardado no aparelho até enviar.
const drafts = {
  get: (id) => localStorage.getItem(`rascunho:${id}`) ?? '',
  set: (id, text) => (text.trim() ? localStorage.setItem(`rascunho:${id}`, text) : localStorage.removeItem(`rascunho:${id}`)),
  clear: () => Object.keys(localStorage).filter((k) => k.startsWith('rascunho:')).forEach((k) => localStorage.removeItem(k)),
};

function inboxFrame() {
  const pick = (v, label) => h('button', { 'aria-pressed': String(filter === v), onclick: () => { filter = v; go('inbox'); } }, label);
  let timer;
  const box = h('input', { type: 'search', id: 'busca', placeholder: 'Buscar pelo nome', 'aria-label': 'Buscar pelo nome', value: search,
    oninput: () => { search = box.value; clearTimeout(timer); timer = setTimeout(() => draw().catch((e) => toast(e.message)), 300); } });
  frame('Conversas', h('main', {}, box,
    h('div', { className: 'filters' }, pick('waiting', 'Sem resposta'), pick('all', 'Todos os leads'), pick('outside', 'Não são leads')),
    h('p', { className: 'mut' }, { waiting: '', all: 'Lead é quem pode virar cliente.', outside: 'Contatos antigos e pessoais. Novas mensagens deles não são guardadas no CRM.' }[filter]),
    h('div', { id: 'lista' })));
}
function row(c) {
  const draft = c.is_lead && drafts.get(c.id);
  const alert = !c.is_lead || !c.waiting ? '' : !c.window.open ? 'Prazo encerrado' : c.window.until ? `Responder até ${when(c.window.until)}` : 'Sem resposta';
  return h('button', { className: 'item', onclick: () => go('open', c.id) },
    h('div', { className: 'row' }, h('strong', {}, c.name), h('span', { className: 'mut' }, KIND[c.kind])),
    h('p', {}, draft ? `Rascunho: ${draft}` : c.is_lead ? c.preview ?? 'Mensagens anteriores no celular' : `Escreveu em ${when(c.last_inbound_at)}`),
    h('div', { className: 'row' }, h('span', { className: 'mut' }, c.is_lead ? STATUS[c.status] : ''), h('span', { className: 'warn' }, alert)));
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
  const src = `/api/midias/${m.id}`;
  const lost = state === 'falhou' || (state === 'baixando' && Date.now() - new Date(m.created_at) > 15 * 60e3);
  if (state !== 'pronta') return h('em', {}, lost ? `${NAMES[kind]}: veja no celular` : `${NAMES[kind]}: carregando…`);
  if (kind === 'imagem' || kind === 'figurinha') return h('a', { href: src, target: '_blank', rel: 'noopener' }, h('img', { src, alt: NAMES[kind], loading: 'lazy' }));
  if (kind === 'video') return h('video', { src, controls: true, preload: 'metadata' });
  if (kind === 'audio') return h('audio', { src, controls: true, preload: 'metadata' });
  return h('a', { href: src, target: '_blank', rel: 'noopener' }, name || 'Abrir documento');
}
function bubble(m) {
  const el = h('div', { className: `msg ${m.direction === 'saida' ? 'mine' : ''}` }, m.media && mediaNode(m), m.body,
    h('small', {}, `${when(m.created_at)}${m.status === 'falhou' ? ' · não enviada' : m.status === 'enviando' ? ' · enviando' : ''}`));
  el.dataset.key = JSON.stringify(m);
  return el;
}
// Mexe só no que mudou: um áudio tocando não pode parar quando chega outra mensagem.
function patch(box, messages) {
  const keys = new Set(messages.map((m) => JSON.stringify(m)));
  for (const el of [...box.children]) if (!keys.has(el.dataset.key)) el.remove();
  messages.forEach((m, i) => { if (box.children[i]?.dataset.key !== JSON.stringify(m)) box.insertBefore(bubble(m), box.children[i] ?? null); });
}
function thread(c) {
  const status = h('select', { 'aria-label': 'Situação', onchange: attempt(async () => { await api(`/conversas/${c.id}/situacao`, { status: status.value }); toast('Situação atualizada'); }) },
    ...Object.entries(STATUS).map(([value, label]) => h('option', { value, selected: value === c.status }, label)));
  const until = c.is_lead && c.waiting && c.window.open && c.window.until;
  return h('div', { id: 'topo' }, h('div', { className: 'row' }, h('span', { className: 'mut' }, [KIND[c.kind], c.origin_ref].filter(Boolean).join(' · ')), status),
    h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: c.is_lead, onchange: attempt(async (e) => {
      const lead = e.currentTarget.checked;
      try { await api(`/conversas/${c.id}/lead`, { lead }); toast(lead ? 'Agora é lead' : 'Saiu dos leads'); } finally { drawn = ''; await draw(); }
    }) }), 'É lead (pode virar cliente)'),
    until && h('p', { className: 'warn' }, `Responder até ${when(until)}`));
}

async function draw() {
  if (view === 'inbox') {
    const asked = `${filter}|${search}`;
    const q = new URLSearchParams({ ...{ waiting: { waiting: true }, all: {}, outside: { lead: false } }[filter], ...(search.trim() && { search: search.trim() }) });
    const list = await api(`/conversas?${q}`);
    const key = JSON.stringify([asked, list]);
    if (view !== 'inbox' || asked !== `${filter}|${search}` || key === drawn) return;
    // Só a lista muda: a busca continua com o foco.
    if (!drawn) inboxFrame();
    drawn = key;
    document.getElementById('lista').replaceChildren(...(list.length ? list.map(row)
      : [h('p', { className: 'mut' }, search.trim() ? 'Ninguém com esse nome aqui.' : { waiting: 'Ninguém está esperando resposta.', all: 'Nenhuma conversa ainda.', outside: 'Ninguém por aqui.' }[filter])]));
  } else if (view === 'open') {
    const id = current;
    const { conversation: c, messages } = await api(`/conversas/${id}`);
    const key = JSON.stringify([c, messages]);
    if (view !== 'open' || current !== id || key === drawn) return;
    // O campo de resposta só é refeito quando muda o que ela pode fazer: assim o teclado não fecha.
    const mode = `${id}|${c.is_lead}|${c.window.open}`;
    let main = drawn && mode === drawnMode && document.querySelector('main');
    if (main) document.getElementById('topo').replaceWith(thread(c));
    else {
      main = h('main', {}, thread(c), h('div', { id: 'mensagens' }));
      frame(c.name, main, composer(c), true);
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
    h('p', {}, h('button', { onclick: attempt(async () => { await api('/sair', {}); chat = []; asking = ''; drafts.clear(); loginView(); }) }, 'Sair do CRM'))), null, true);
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
  frame('Assistente', main, h('form', { className: 'composer', onsubmit: (e) => { e.preventDefault(); if (!busy) { const value = text.value; asking = ''; ask(value); } } }, text,
    h('button', { className: 'pri', disabled: busy }, 'Pedir')));
  main.scrollTop = main.scrollHeight;
}

setInterval(() => { if (!document.hidden && ['inbox', 'open', 'channels'].includes(view)) draw().catch(() => {}); }, 5000);
api('/eu').then(show).catch(() => loginView());
