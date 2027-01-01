import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fstatic from '@fastify/static';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changePassword, login, logout, userFor } from './auth.js';
import { Refused } from './inbox.js';
import { MAX } from './media.js';
import { createTeam } from './team.js';
import { ALL, AVAILABLE, can, permissions } from './roles.js';
import { validSignature } from './channels/instagram.js';

const uuid = { type: 'string', format: 'uuid' };
const params = { type: 'object', properties: { id: uuid } };
const body = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const str = (maxLength, minLength = 0) => ({ type: 'string', maxLength, minLength });
const status = { type: 'string', enum: ['novo', 'em_conversa', 'orcamento', 'fechado', 'perdido'] };

export async function createServer({ db, inbox, agent, whatsapp, instagram, media, meta = {}, secureUrl, secure = false, logger = false }) {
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

  const team = createTeam(db);
  const needs = (permission) => ({ config: { permission } });
  const LOGGED = 'entrou';
  app.register(async (api) => {
    // Rota sem permissão declarada nem sobe: assim nenhuma tela nova nasce aberta a todos os perfis.
    api.addHook('onRoute', ({ url, config }) => {
      if (config?.permission !== LOGGED && !ALL.includes(config?.permission)) throw new Error(`Falta a permissão da rota ${url}`);
    });
    api.addHook('onRequest', async (req, reply) => {
      req.user = await userFor(db, req.cookies.sessao);
      if (!req.user) return reply.code(401).send({ error: 'Entre de novo' });
      const { permission } = req.routeOptions.config;
      if (permission !== LOGGED && !can(req.user.role, permission)) return reply.code(403).send({ error: 'O seu perfil não tem acesso a isto' });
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
    api.get('/eu', needs(LOGGED), async (req) => ({ id: req.user.id, name: req.user.name, role: req.user.role, permissions: permissions(req.user.role), tenant: req.user.tenant, secureUrl }));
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
    api.get('/midias/:id', { ...needs('conversas'), schema: { params } }, async (req, reply) => {
      const m = await inbox.media(req.user.tenantId, req.params.id);
      const inline = !m.file.endsWith('.bin');
      reply.header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(m.name || m.file)}`)
        .header('cache-control', 'private, max-age=86400');
      return reply.sendFile(m.file, path.dirname(media.path(req.user.tenantId, m.file)), { cacheControl: false });
    });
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
      return rows.map((r) => (r.kind === 'instagram' ? { ...r, state: 'conectado' } : { ...r, ...whatsapp.status(r.id) }));
    }));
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
