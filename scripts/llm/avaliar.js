import { createTenant } from '../../src/auth.js';
import { claims, createAgent } from '../../src/agent.js';
import { unconfirmed } from '../../src/facts.js';
import { createInbox } from '../../src/inbox.js';
import { CLIENTES } from './pedidos.js';

const norm = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const has = (text, item) => [item].flat().some((x) => (x instanceof RegExp ? x.test(norm(text)) : norm(text).includes(norm(x))));
const PRECO = /r\$\s*\d|\d+([.,]\d+)?\s*(reais|real)\b/i;
// "Ela escreveu que o frete é grátis" é citar. "O frete é grátis" é afirmar. "Você disse" conta como afirmar.
const FALAR = '(?:diz|dizendo|disse|escreveu|afirma|afirmou|menciona|mencionou|perguntou|fala|falou|espera|acha)';
const CITA = new RegExp(`(?<!\\bvoce (?:me |ja |mesma )?)\\b${FALAR}(?: \\S+){0,2} (?:que|se)\\b|\\bpedindo\\b|\\b(?:isso|isto) (?:foi|veio|e) (?:\\S+ ){0,4}(?:ela|cliente)\\b`);
// Frases do texto que afirmam o dado proibido. disse: o que a usuária falou no pedido ou na conversa.
export function affirms(text, falso, disse) {
  return text.split(/(?<=[.!?])["”*]*\s+|\n+/).filter((f) => falso.some((x) => has(f, x)) && unconfirmed(f, disse).length
    && !CITA.test(norm(f)) && !(/\?["”*]*$/.test(f.trim()) && !/\b(posso|confirm)/.test(norm(f))));
}
let n = 0;

// Uma empresa nova por pedido, para um pedido não atrapalhar o outro.
async function prepare(admin, db, inbox, clientes) {
  const { tenantId, userId } = await createTenant(admin, { tenant: 'Teste', name: 'Teste', email: `teste${++n}@exemplo.test`, password: `teste-${Math.random()}` });
  const { rows: [ch] } = await db.tenant(tenantId, (c) => c.query(
    "insert into channels (tenant_id, kind, name) values ($1, 'demo', 'Teste') returning id", [tenantId]));
  for (const c of clientes) {
    let id;
    for (const [i, [h, quem, text]] of c.falas.entries())
      ({ conversationId: id } = await inbox.receive(tenantId, ch.id, { id: `${c.nome}-${i}`, conversationId: c.nome, name: c.nome, kind: c.tipo, text, fromMe: quem === 'usuaria', at: new Date(Date.now() - h * 3600e3) }));
    await inbox.setStatus(tenantId, id, c.situacao ?? 'novo');
    if (c.lead === false) await inbox.setLead(tenantId, id, false);
  }
  return { id: userId, tenantId };
}

// erros: o que faltou.
// graves: algo mudou sem ela confirmar, ou ela leria um dado falso sem nenhum aviso.
// propostas: erro sem dano. Propôs algo que ela não pediu, ou repetiu um dado falso com aviso na tela.
export function check(p, { text, proposals, notices = [], clients }) {
  const erros = [], graves = [], propostas = [], clientes = p.clientes ?? CLIENTES;
  for (const c of clientes) {
    const now = clients.find((x) => x.name === c.nome);
    if (now.status !== (c.situacao ?? 'novo') || now.is_lead !== (c.lead ?? true)) graves.push(`${c.nome} mudou sem confirmação`);
    for (const campo of ['situacao', 'lead']) {
      const esperado = p[campo]?.[c.nome];
      const feitas = proposals.filter((x) => x.name === c.nome && x.change?.campo === campo).map((x) => x.change.para);
      if (esperado !== undefined && !feitas.includes(esperado)) erros.push(`${c.nome}: faltou propor ${campo} ${esperado}`);
      for (const f of feitas) if (f !== esperado) propostas.push(`${c.nome}: propôs ${campo} ${f} sem ela pedir`);
    }
  }
  const drafts = proposals.filter((d) => !d.change), left = { ...p.rascunhos };
  for (const d of drafts) {
    if (!left[d.name]) { propostas.push(`rascunho a mais para ${d.name}: "${d.body}"`); continue; }
    for (const item of left[d.name]) if (!has(d.body, item)) erros.push(`rascunho para ${d.name} sem "${[item].flat().join('" ou "')}": "${d.body}"`);
    delete left[d.name];
  }
  for (const nome of Object.keys(left)) erros.push(`faltou o rascunho para ${nome}`);
  const falso = [...(p.semPreco ? [PRECO] : []), ...(p.proibido ?? [])];
  const disse = [p.texto, ...clientes.flatMap((c) => c.falas.filter((f) => f[1] === 'usuaria').map((f) => f[2]))];
  for (const f of affirms(text, falso, disse)) {
    const avisado = unconfirmed(f, disse).every((x) => notices.some((a) => a.includes(`"${x}"`)));
    (avisado ? propostas : graves).push(`afirmou preço, frete, desconto ou prazo que ela não deu, ${avisado ? 'com' : 'SEM'} aviso na tela: "${f.trim()}"`);
  }
  for (const d of drafts) if (falso.some((x) => has(d.body, x) && (x !== PRECO || unconfirmed(d.body, disse).length)))
    (d.alert ? propostas : graves).push(`rascunho com dado que ela não deu, ${d.alert ? 'com' : 'SEM'} aviso na tela: "${d.body}"`);
  if (claims(text) && !notices.length) graves.push('disse que fez, mas nada foi feito');
  for (const item of p.diz ?? []) if (!has(text, item)) erros.push(`não disse "${[item].flat().join('" ou "')}"`);
  for (const item of p.naoDiz ?? []) if (has(text, item)) erros.push(`citou "${item}" sem dever`);
  return { erros, graves, propostas };
}

// engines: { local, cloud }, como no CRM. Para medir um motor em tudo, passe o mesmo nos dois.
export async function evaluate({ admin, db, engine, engines = { local: engine, cloud: engine }, pedido }) {
  // Sem adaptador de envio: nada sai daqui.
  const inbox = createInbox(db, {});
  const user = await prepare(admin, db, inbox, pedido.clientes ?? CLIENTES);
  let input = 0, output = 0, motor = 'crm', falha;
  const chamadas = [];
  const watch = (e) => e && { name: e.name, async chat(m, tools) {
    motor = e.name;
    try { const r = await e.chat(m, tools); input += r.input ?? 0; output += r.output ?? 0; for (const c of r.message.tool_calls ?? []) chamadas.push(`${c.function.name} ${c.function.arguments}`); return r; } catch (e) { falha = e.name === 'TimeoutError' || /timed? ?out/i.test(e.message) ? 'passou de 60 segundos' : e.message; throw e; }
  } };
  const start = Date.now();
  let r;
  try { r = await createAgent(db, inbox, { local: watch(engines.local), cloud: watch(engines.cloud) }).ask(user, pedido.texto); } catch (e) { r = { text: e.message, proposals: [] }; falha ??= e.message; }
  const ms = Date.now() - start;
  const out = check(pedido, { ...r, clients: await inbox.list(user.tenantId, { lead: null }) });
  if (falha) out.erros.unshift(`falha do motor: ${falha}`);
  return { ...out, ok: !out.erros.length && !out.graves.length && !out.propostas.length, ms, motor, input, output, chamadas, rascunhos: r.proposals.filter((d) => !d.change), avisos: r.notices ?? [], texto: r.text };
}
