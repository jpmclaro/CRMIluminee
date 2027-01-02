import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fstatic from '@fastify/static';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changePassword, login, logout, userFor } from './auth.js';
import { Refused } from './inbox.js';
import { MAX } from './media.js';
import { createTeam } from './team.js';
import { searchNcm } from './ncm.js';
import { REGIMES } from './revenue.js';
import { createStock } from './stock.js';
import { createBank } from './bank.js';
import { createFinance } from './finance.js';
import { createOrders } from './orders.js';
import { ALL, AVAILABLE, can, moves, permissions } from './roles.js';
import { validSignature } from './channels/instagram.js';

const uuid = { type: 'string', format: 'uuid' };
const params = { type: 'object', properties: { id: uuid } };
const body = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const str = (maxLength, minLength = 0) => ({ type: 'string', maxLength, minLength });
const status = { type: 'string', enum: ['novo', 'em_conversa', 'orcamento', 'fechado', 'perdido'] };

const number = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const money = number(0, 9_999_999), qty = number(0.001, 9_999_999), flag = { type: 'boolean' };
const list = (items, maxItems = 100, minItems = 0) => ({ type: 'array', items, maxItems, minItems });
const date = { anyOf: [{ type: 'string', format: 'date' }, { type: 'string', maxLength: 0 }] };
const parts = list(body({ item: uuid, qty }), 50);
const itemBody = body({
  name: str(120, 1), unit: str(10, 1), buyUnit: str(20), buyFactor: qty, supply: { type: 'string', enum: ['compra', 'estoque', 'encomenda', 'servico'] }, sells: flag, price: money, minStock: money, minutes: number(0, 100_000), cost: money, ncm: { type: 'string', pattern: '^(\\d{8})?$' },
  parts, options: list(body({ grp: str(40, 1), name: str(80, 1), standard: flag, priceAdd: money, parts }, ['grp', 'name', 'parts'])),
}, ['name', 'unit', 'supply', 'sells']);
const orderFields = {
  customer: str(120), eventOn: date, shipBy: date, address: str(500), notes: str(2000), freight: money, discount: money, extras: parts,
  lines: list(body({ item: uuid, description: str(300), options: list(uuid, 20), custom: list(body({ grp: str(40, 1), name: str(80, 1), parts }), 20), qty, price: money, minutes: number(0, 100_000) }, ['qty', 'price']), 50, 1),
};

export async function createServer({ db, inbox, agent, greeter, whatsapp, instagram, media, meta = {}, secureUrl, secure = false, logger = false }) {
  const app = Fastify({ logger, bodyLimit: 200_000 });
  await app.register(cookie);
  await app.register(fstatic, { root: fileURLToPath(new URL('../public', import.meta.url)) });

  app.setErrorHandler((e, req, reply) => {
    if (e instanceof Refused) return reply.code(409).send({ error: e.message });
    if (e.statusCode < 500) return reply.code(e.statusCode).send({ error: 'Pedido inválido' });
    console.error(e);
    reply.code(500).send({ error: 'Algo deu errado. Tente de novo.' });
  });
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer')
      .header('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'");
  });

  app.get('/saude', async () => { await db.pool.query('select 1'); return { ok: true }; });

  app.register(async (hook) => {
    // A assinatura é conferida sobre os bytes exatos que a Meta enviou.
    hook.removeAllContentTypeParsers();
    hook.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, raw, done) => done(null, raw));
    hook.get('/avisos/instagram', async (req, reply) => {
      const q = req.query;
      if (!meta.verifyToken || q['hub.mode'] !== 'subscribe' || q['hub.verify_token'] !== meta.verifyToken) return reply.code(403).send();
      return reply.type('text/plain').send(String(q['hub.challenge']));
    });
    hook.post('/avisos/instagram', async (req, reply) => {
      if (!Buffer.isBuffer(req.body) || !validSignature(req.body, req.headers['x-hub-signature-256'], meta.appSecret)) return reply.code(403).send();
      await instagram.handle(JSON.parse(req.body));
      return reply.send('ok');
    });
  });

  // Limite por e-mail: atrás do túnel, todos chegam com o mesmo IP.
  const attempts = new Map();
  const blocked = (key) => {
    const now = Date.now();
    for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
    const a = attempts.get(key) ?? { n: 0, until: now + 15 * 60e3 };
    if (a.n >= 8) return true;
    attempts.set(key, { ...a, n: a.n + 1 });
    return false;
  };
  app.post('/api/entrar', { schema: { body: body({ email: str(200, 3), password: str(200, 1) }) } }, async (req, reply) => {
    const key = req.body.email.trim().toLowerCase();
    if (blocked(key)) return reply.code(429).send({ error: 'Muitas tentativas. Espere 15 minutos.' });
    const s = await login(db, key, req.body.password);
    if (!s) return reply.code(401).send({ error: 'E-mail ou senha incorretos' });
    attempts.delete(key);
    reply.setCookie('sessao', s.token, { httpOnly: true, sameSite: 'strict', secure, path: '/', maxAge: s.maxAge });
    return { ok: true };
  });

  const team = createTeam(db), stock = createStock(db), orders = createOrders(db), finance = createFinance(db), bank = createBank(db, { orders, finance });
  // Foto e documento saem do mesmo jeito, venham da conversa ou do pedido.
  const sendMedia = (req, reply, m) => {
    const inline = !m.file.endsWith('.bin');
    reply.header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(m.name || m.file)}`)
      .header('cache-control', 'private, max-age=86400');
    return reply.sendFile(m.file, path.dirname(media.path(req.user.tenantId, m.file)), { cacheControl: false });
  };
  // Com mais de uma permissão, basta ter uma delas.
  const needs = (...permission) => ({ config: { permission } });
  const LOGGED = 'entrou';
  app.register(async (api) => {
    // Rota sem permissão declarada nem sobe: assim nenhuma tela nova nasce aberta a todos os perfis.
    api.addHook('onRoute', ({ url, config }) => {
      const wanted = config?.permission ?? [];
      if (!wanted.length || !wanted.every((p) => p === LOGGED || ALL.includes(p))) throw new Error(`Falta a permissão da rota ${url}`);
    });
    api.addHook('onRequest', async (req, reply) => {
      req.user = await userFor(db, req.cookies.sessao);
      if (!req.user) return reply.code(401).send({ error: 'Entre de novo' });
      const { permission } = req.routeOptions.config;
      if (!permission.some((p) => p === LOGGED || can(req.user.role, p))) return reply.code(403).send({ error: 'O seu perfil não tem acesso a isto' });
    });
    api.post('/sair', needs(LOGGED), async (req, reply) => {
      await logout(db, req.cookies.sessao);
      reply.clearCookie('sessao', { path: '/' });
      return { ok: true };
    });
    api.post('/senha', { ...needs(LOGGED), schema: { body: body({ current: str(200, 1), next: str(200, 1) }) } }, async (req, reply) => {
      const key = `senha:${req.user.id}`;
      if (blocked(key)) return reply.code(429).send({ error: 'Muitas tentativas. Espere 15 minutos.' });
      if (req.body.next.length < 10) throw new Refused('A nova senha precisa ter pelo menos 10 caracteres');
      if (!(await changePassword(db, req.user.id, req.cookies.sessao, req.body.current, req.body.next))) throw new Refused('A senha atual está incorreta');
      attempts.delete(key);
      return { ok: true };
    });
    api.get('/eu', needs(LOGGED), async (req) => ({ id: req.user.id, name: req.user.name, role: req.user.role, permissions: permissions(req.user.role), moves: moves(req.user.role), tenant: req.user.tenant, secureUrl }));
    api.get('/conversas', {
      ...needs('conversas'),
      schema: { querystring: { type: 'object', properties: { status, waiting: { type: 'boolean' }, lead: { type: 'boolean' }, search: str(100) } } },
    }, (req) => inbox.list(req.user.tenantId, req.query));
    api.get('/conversas/:id', { ...needs('conversas'), schema: { params } }, (req) => inbox.open(req.user.tenantId, req.params.id));
    api.post('/conversas/:id/responder', { ...needs('conversas'), schema: { params, body: body({ text: str(4000, 1) }) } },
      (req) => inbox.reply(req.user.tenantId, req.params.id, req.body.text, 'usuaria', null, req.user.id));
    // O arquivo vem puro no corpo; legenda e nome vão codificados no cabeçalho.
    api.register(async (up) => {
      up.removeAllContentTypeParsers();
      up.addContentTypeParser('*', (req, stream, done) => done(null, stream));
      up.post('/conversas/:id/midia', { ...needs('conversas'), schema: { params }, bodyLimit: MAX }, async (req) => {
        const t = req.user.tenantId;
        const text = (key) => { try { return decodeURIComponent(req.headers[key] ?? ''); } catch { return ''; } };
        const { conversation: c } = await inbox.open(t, req.params.id);
        if (c.kind !== 'whatsapp') throw new Refused('Por enquanto, arquivos só vão pelo WhatsApp');
        if (!c.is_lead) throw new Refused('Marque o contato como lead para responder pelo CRM');
        if (!req.body) throw new Refused('Escolha um arquivo');
        const file = await media.fromUser(t, req.body, req.headers['content-type'], text('x-nome'));
        return inbox.reply(t, req.params.id, file.kind === 'audio' ? '' : text('x-legenda').slice(0, 1000), 'usuaria', file, req.user.id);
      });
    });
    api.get('/midias/:id', { ...needs('conversas'), schema: { params } }, async (req, reply) => sendMedia(req, reply, await inbox.media(req.user.tenantId, req.params.id)));
    api.post('/conversas/:id/situacao', { ...needs('conversas'), schema: { params, body: body({ status }) } },
      (req) => inbox.setStatus(req.user.tenantId, req.params.id, req.body.status, req.user.id));
    api.post('/conversas/:id/lead', { ...needs('conversas'), schema: { params, body: body({ lead: { type: 'boolean' } }) } },
      (req) => inbox.setLead(req.user.tenantId, req.params.id, req.body.lead, req.user.id));
    api.get('/atendentes', needs('conversas'), (req) => team.attendants(req.user));
    api.post('/conversas/:id/responsavel', { ...needs('conversas'), schema: { params, body: body({ user: { anyOf: [uuid, { type: 'null' }] } }) } },
      (req) => inbox.setOwner(req.user.tenantId, req.params.id, req.body.user, req.user.id));
    const role = { type: 'string', enum: AVAILABLE };
    api.get('/equipe', needs('equipe'), async (req) => ({ people: await team.list(req.user), roles: AVAILABLE }));
    api.post('/equipe', { ...needs('equipe'), schema: { body: body({ name: str(100, 1), email: str(200, 3), role }) } }, (req) => team.add(req.user, req.body));
    api.post('/equipe/:id', { ...needs('equipe'), schema: { params, body: body({ role, active: { type: 'boolean' } }, []) } }, (req) => team.update(req.user, req.params.id, req.body));
    api.post('/equipe/:id/senha', { ...needs('equipe'), schema: { params } }, (req) => team.resetPassword(req.user, req.params.id));
    api.get('/canais', needs('canais'), (req) => db.tenant(req.user.tenantId, async (c) => {
      const { rows } = await c.query("select id, kind, name, known_at, (select count(*)::int from known_contacts k where k.channel_id = channels.id) as known from channels where kind in ('whatsapp_qr', 'instagram')");
      return rows.map((r) => (r.kind === 'instagram' ? { ...r, ...instagram.status(r.id) } : { ...r, ...whatsapp.status(r.id) }));
    }));
    if (greeter) {
      const time = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' };
      api.get('/canais/primeira-resposta', needs('canais'), (req) => greeter.get(req.user));
      api.post('/canais/primeira-resposta', { ...needs('canais'), schema: { body: body({ on: flag, text: str(1000), delay: { type: 'integer', minimum: 0, maximum: 15 },
        kinds: { type: 'array', maxItems: 3, uniqueItems: true, items: { type: 'string', enum: ['whatsapp', 'direct', 'comentario'] } },
        when: { type: 'string', enum: ['sempre', 'fora'] }, from: time, to: time, days: { type: 'array', maxItems: 7, uniqueItems: true, items: { type: 'integer', minimum: 0, maximum: 6 } } }) } },
      (req) => greeter.set(req.user, req.body));
    }
    api.post('/canais/whatsapp', needs('canais'), async (req) => {
      const t = req.user.tenantId;
      const id = await db.tenant(t, async (c) => {
        await c.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [t]);
        const { rows: [r] } = await c.query("select id from channels where kind = 'whatsapp_qr'");
        return r?.id ?? (await c.query("insert into channels (tenant_id, kind, name) values ($1, 'whatsapp_qr', 'WhatsApp') returning id", [t])).rows[0].id;
      });
      await whatsapp.start(t, id);
      return { id, ...whatsapp.status(id) };
    });
    api.post('/canais/:id/desconectar', { ...needs('canais'), schema: { params } }, async (req) => {
      const { rowCount } = await db.tenant(req.user.tenantId, (c) => c.query("select 1 from channels where id = $1 and kind = 'whatsapp_qr'", [req.params.id]));
      if (!rowCount) throw new Refused('Canal não encontrado');
      await whatsapp.disconnect(req.params.id);
      return { ok: true };
    });
    const post = (url, perm, schema, fn) => api.post(url, { ...needs(...[perm].flat()), schema: { ...(url.includes(':id') && { params }), ...(schema && { body: schema }) } }, fn);
    const read = (url, perms, fn) => api.get(url, { ...needs(...perms), ...(url.includes(':id') && { schema: { params } }) }, fn);

    read('/itens', ['estoque', 'pedidos'], (req) => stock.list(req.user));
    read('/itens/:id/historico', ['estoque'], (req) => stock.history(req.user, req.params.id));
    post('/itens', 'estoque', itemBody, (req) => stock.create(req.user, req.body));
    post('/itens/:id', 'estoque', itemBody, (req) => stock.update(req.user, req.params.id, req.body));
    post('/itens/:id/arquivar', 'estoque', null, (req) => stock.archive(req.user, req.params.id));
    post('/itens/:id/contagem', 'estoque', body({ qty: money }), (req) => stock.count(req.user, req.params.id, req.body.qty));
    post('/itens/:id/produzir', 'estoque', body({ qty }), (req) => stock.produce(req.user, req.params.id, req.body.qty));

    post('/itens/:id/preco', 'empresa', body({ price: money }), (req) => stock.setPrice(req.user, req.params.id, req.body.price));

    read('/compras', ['estoque'], (req) => stock.shopping(req.user));
    post('/compras', 'estoque', body({ supplier: str(120), expectedOn: date, freight: money, received: flag, paid: flag, dueOn: date, lines: list(body({ item: uuid, qty, amount: money }), 100, 1) }, ['lines']), (req) => stock.buy(req.user, req.body));
    post('/compras/:id/receber', 'estoque', null, (req) => stock.receive(req.user, req.params.id));
    post('/compras/:id/cancelar', 'estoque', null, (req) => stock.cancel(req.user, req.params.id));

    read('/pedidos', ['pedidos'], (req) => orders.board(req.user));
    read('/pedidos/:id', ['pedidos'], (req) => orders.get(req.user, req.params.id));
    read('/pedidos/:id/imagem', ['pedidos'], async (req, reply) => sendMedia(req, reply, await orders.image(req.user, req.params.id)));
    post('/pedidos', 'pedidos-editar', body({ lead: uuid, quote: flag, company: flag, document: str(20), ...orderFields }, ['lines', 'extras']), (req) => orders.create(req.user, req.body));
    post('/pedidos/:id', 'pedidos-editar', body(orderFields, ['lines', 'extras']), (req) => orders.update(req.user, req.params.id, req.body));
    post('/pedidos/:id/comprador', ['pedidos-editar', 'financeiro'], { ...body({ company: flag, document: str(20) }, []), minProperties: 1 }, (req) => orders.setBuyer(req.user, req.params.id, req.body));
    read('/clientes/:id/comprador', ['pedidos-editar'], (req) => orders.lastBuyer(req.user, req.params.id));
    api.get('/ncm', { ...needs('estoque'), schema: { querystring: { type: 'object', properties: { q: str(60, 2) }, required: ['q'] } } }, (req) => searchNcm(req.query.q));
    const sendQuote = async (user, id, { text, until }, upload) => {
      const to = await orders.quoteTarget(user, id);
      if (upload && to.kind !== 'whatsapp') throw new Refused('Por enquanto, imagens só vão pelo WhatsApp');
      if (upload && text.length > 1000) throw new Refused('Com imagem, o texto pode ter até 1.000 letras');
      const file = upload && await upload();
      if (file && file.kind !== 'imagem') throw new Refused('Escolha uma imagem');
      const { sent } = await inbox.reply(user.tenantId, to.conversation, text, 'usuaria', file ?? null, user.id);
      return orders.quoted(user, id, { text, until, total: to.total, image: file ? sent : null });
    };
    post('/pedidos/:id/orcamento', 'pedidos-editar', body({ text: str(4000, 1), until: date }, ['text']), (req) => sendQuote(req.user, req.params.id, req.body));
    api.register(async (up) => {
      up.removeAllContentTypeParsers();
      up.addContentTypeParser('*', (req, stream, done) => done(null, stream));
      up.post('/pedidos/:id/orcamento/imagem', { ...needs('pedidos-editar'), schema: { params }, bodyLimit: MAX }, async (req) => {
        const text = (key) => { try { return decodeURIComponent(req.headers[key] ?? ''); } catch { return ''; } };
        if (!req.body || !text('x-texto').trim()) throw new Refused('Escreva o orçamento e escolha a imagem');
        const until = /^\d{4}-\d{2}-\d{2}$/.test(text('x-validade')) ? text('x-validade') : null;
        return sendQuote(req.user, req.params.id, { text: text('x-texto'), until }, () => media.fromUser(req.user.tenantId, req.body, req.headers['content-type'], text('x-nome')));
      });
    });
    post('/pedidos/:id/aprovar', 'pedidos-editar', null, (req) => orders.approve(req.user, req.params.id));
    post('/pedidos/:id/etapa', 'pedidos', body({ stage: { type: 'string', enum: ['sinal', 'comprar', 'produzir', 'pronto', 'enviado'] } }), (req) => orders.move(req.user, req.params.id, req.body.stage));
    post('/pedidos/:id/cancelar', 'pedidos-editar', body({ giveBack: flag }), (req) => orders.cancel(req.user, req.params.id, req.body.giveBack));
    post('/pedidos/:id/pagamentos', ['pedidos-editar', 'financeiro'], body({ amount: number(0.01, 9_999_999) }), (req) => orders.pay(req.user, req.params.id, req.body.amount));
    post('/pedidos/:id/estornar', ['pedidos-editar', 'financeiro'], body({ payment: uuid }), (req) => orders.unpay(req.user, req.params.id, req.body.payment));
    post('/pedidos/:id/imagem', 'pedidos-editar', body({ message: { anyOf: [{ type: 'null' }, uuid] } }), (req) => orders.setImage(req.user, req.params.id, req.body.message));

    api.get('/financeiro', { ...needs('financeiro'), schema: { querystring: { type: 'object', properties: { month: { type: 'string', pattern: '^20\\d\\d-(0[1-9]|1[0-2])$' } } } } }, (req) => finance.month(req.user, req.query.month));
    post('/financeiro', 'financeiro', body({ kind: { type: 'string', enum: ['entrada', 'saida', 'retirada'] }, description: str(120, 1), amount: number(0.01, 9_999_999), on: { type: 'string', format: 'date' }, paid: flag, monthly: flag }), (req) => finance.add(req.user, req.body));
    post('/financeiro/:id/pagar', 'financeiro', null, (req) => finance.pay(req.user, req.params.id));
    post('/financeiro/:id/estornar', 'financeiro', null, (req) => finance.undo(req.user, req.params.id));
    post('/financeiro/compras/:id/pagar', 'financeiro', null, (req) => finance.payPurchase(req.user, req.params.id));

    read('/conta', ['financeiro'], (req) => bank.get(req.user));
    post('/conta/inicio', 'financeiro', body({ on: { type: 'string', format: 'date' }, balance: number(-99_999_999, 99_999_999) }), (req) => bank.start(req.user, req.body));
    api.register(async (up) => {
      up.removeAllContentTypeParsers();
      up.addContentTypeParser('*', { parseAs: 'buffer' }, (req, raw, done) => done(null, raw));
      up.post('/conta/extrato', { ...needs('financeiro'), bodyLimit: 5_000_000, schema: { querystring: { type: 'object', properties: { saldo: number(-99_999_999, 99_999_999) } } } }, (req) => {
        if (!req.body?.length) throw new Refused('Escolha o arquivo do extrato');
        return bank.import(req.user, req.body, req.query.saldo);
      });
    });
    post('/conta/extrato/desfazer', 'financeiro', null, (req) => bank.undoImport(req.user));
    const source = { type: 'string', enum: ['pedido', 'compra', 'lancamento'] };
    post('/conta/linhas/:id', 'financeiro', body({ as: { type: 'string', enum: ['saida', 'retirada', 'entrada', 'conta', 'movimento', 'pedido', 'pagar'] }, source, ref: uuid }, ['as']), (req) => bank.settle(req.user, req.params.id, req.body));
    post('/conta/linhas/:id/desfazer', 'financeiro', null, (req) => bank.unsettle(req.user, req.params.id));
    post('/conta/fora', 'financeiro', body({ source, ref: uuid, off: flag }), (req) => bank.setOff(req.user, req.body));

    read('/empresa', ['empresa'], (req) => orders.settings(req.user));
    post('/empresa', 'empresa', body({ mode: { type: 'string', enum: ['producao', 'revenda'] }, deposit: flag }), (req) => orders.setSettings(req.user, req.body));
    post('/empresa/faturamento', 'empresa', body({ regime: { type: 'string', enum: REGIMES }, opened: { type: 'string', pattern: '^20\\d\\d-(0[1-9]|1[0-2])$' }, outside: number(0, 99_999_999), year: { type: 'integer', minimum: 2020, maximum: 2099 } }, ['regime', 'outside', 'year']), (req) => orders.setTax(req.user, req.body));
    post('/empresa/precos', 'empresa', body({ earn: money, fixed: money, hours: number(1, 168), fee: number(0, 90), profit: number(0, 90) }), (req) => orders.setPricing(req.user, req.body));
    api.post('/agente', {
      ...needs('assistente'),
      schema: { body: body({
        text: str(2000, 1),
        history: { type: 'array', maxItems: 10, items: body({ role: { type: 'string', enum: ['user', 'assistant'] }, content: str(4000), engine: { type: 'string', enum: ['local', 'nuvem', 'crm'] } }, ['role', 'content']) },
      }, ['text']) },
    }, (req) => agent.ask(req.user, req.body.text, req.body.history));
    api.post('/agente/rascunhos/:id', { ...needs('assistente'), schema: { params, body: body({ approve: { type: 'boolean' }, text: str(4000) }, ['approve']) } },
      (req) => agent.decide(req.user, req.params.id, req.body.approve, req.body.text));
  }, { prefix: '/api' });
  return app;
}
