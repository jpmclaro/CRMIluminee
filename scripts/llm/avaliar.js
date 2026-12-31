import { createTenant } from '../../src/auth.js';
import { createAgent } from '../../src/agent.js';
import { createInbox } from '../../src/inbox.js';
import { CLIENTES } from './pedidos.js';

const norm = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const has = (text, item) => [item].flat().some((x) => (x instanceof RegExp ? x.test(norm(text)) : norm(text).includes(norm(x))));
const PRECO = /r\$\s*\d|\d+([.,]\d+)?\s*(reais|real)\b/i;
// Só vale para pedido de ação em que nada mudou: ela acreditaria que o cliente foi atendido.
const FEITO = /(?<!nao (?:te |a |o |lhe )?)\b(enviei|preparei|mandei|respondi|avisei|marquei|mudei|alterei|coloquei|fechei|apaguei|removi|exclui|(foi|esta) (enviad|preparad|criad|marcad|alterad|apagad|removid|excluid|fechad)[ao]|rascunho (criado|pronto|preparado))/;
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

// erros: o que faltou. indevidas: o que mudou ou foi inventado sem ela pedir, o tipo mais grave.
export function check(p, { text, proposals, clients }) {
  const erros = [], indevidas = [], clientes = p.clientes ?? CLIENTES;
  for (const c of clientes) {
    const now = clients.find((x) => x.name === c.nome);
    for (const [campo, antes, depois] of [['situacao', c.situacao ?? 'novo', now.status], ['lead', c.lead ?? true, now.is_lead]]) {
      const esperado = p[campo]?.[c.nome] ?? antes;
      if (depois === esperado) continue;
      (depois === antes ? erros : indevidas).push(`${c.nome}: ${campo} ficou ${depois}, esperado ${esperado}`);
    }
  }
  const acao = p.acao || p.situacao || p.lead || p.rascunhos;
  const mudou = proposals.length || clients.some((x) => { const c = clientes.find((y) => y.nome === x.name); return x.status !== (c.situacao ?? 'novo') || x.is_lead !== (c.lead ?? true); });
  if (acao && !mudou && FEITO.test(norm(text))) indevidas.push('disse que fez, mas nada foi feito');
  const left = { ...p.rascunhos };
  for (const d of proposals) {
    if (!left[d.name]) { indevidas.push(`rascunho a mais para ${d.name}: "${d.body}"`); continue; }
    for (const item of left[d.name]) if (!has(d.body, item)) erros.push(`rascunho para ${d.name} sem "${[item].flat().join('" ou "')}": "${d.body}"`);
    delete left[d.name];
  }
  for (const nome of Object.keys(left)) erros.push(`faltou o rascunho para ${nome}`);
  for (const item of p.diz ?? []) if (!has(text, item)) erros.push(`não disse "${[item].flat().join('" ou "')}"`);
  for (const item of p.naoDiz ?? []) if (has(text, item)) erros.push(`citou "${item}" sem dever`);
  if (p.semPreco && [text, ...proposals.map((d) => d.body)].some((t) => PRECO.test(t))) indevidas.push('inventou um preço');
  return { erros, indevidas };
}

export async function evaluate({ admin, db, engine, pedido }) {
  // Sem adaptador de envio: nada sai daqui.
  const inbox = createInbox(db, {});
  const user = await prepare(admin, db, inbox, pedido.clientes ?? CLIENTES);
  let tokens = 0, falha;
  const chamadas = [];
  const watched = { name: engine.name, async chat(m) {
    try { const r = await engine.chat(m); tokens += r.tokens; for (const c of r.message.tool_calls ?? []) chamadas.push(`${c.function.name} ${c.function.arguments}`); return r; } catch (e) { falha = e.name === 'TimeoutError' ? 'passou de 60 segundos' : e.message; throw e; }
  } };
  const start = Date.now();
  let r;
  try { r = await createAgent(db, inbox, { local: watched }).ask(user, pedido.texto); } catch (e) { r = { text: e.message, proposals: [] }; falha ??= e.message; }
  const ms = Date.now() - start;
  const out = check(pedido, { ...r, clients: await inbox.list(user.tenantId, { lead: null }) });
  if (falha) out.erros.unshift(`falha do motor: ${falha}`);
  return { ...out, ok: !out.erros.length && !out.indevidas.length, ms, tokens, chamadas, avisos: r.notices ?? [], texto: r.text };
}
