import path from 'node:path';
import { createDb } from './db.js';
import { migrate } from './migrate.js';
import { createAdapters } from './channels/index.js';
import { createWhatsapp } from './channels/whatsapp-qr.js';
import { createInstagram } from './channels/instagram.js';
import { createGreeter } from './greeter.js';
import { createMedia } from './media.js';
import { createInbox } from './inbox.js';
import { createAgent } from './agent.js';
import { enginesFromEnv } from './engines.js';
import { createServer } from './server.js';

const env = process.env;
if (env.ADMIN_DATABASE_URL) await migrate(env.ADMIN_DATABASE_URL, env.APP_DB_PASSWORD);
const db = createDb(env.DATABASE_URL);
const media = createMedia(path.resolve(env.MIDIAS_DIR ?? './midias'));
const whatsapp = createWhatsapp({
  media, setMedia: (...a) => inbox.setMedia(...a), dir: env.WHATSAPP_DIR ?? './dados-whatsapp', receive: (...a) => inbox.receive(...a), remember: (...a) => inbox.remember(...a) });
const instagram = createInstagram({ db, receive: (...a) => inbox.receive(...a) });
const inbox = createInbox(db, createAdapters({ whatsapp_qr: whatsapp, instagram }));
const meta = { appSecret: env.INSTAGRAM_APP_SECRET, verifyToken: env.INSTAGRAM_VERIFY_TOKEN };
const agent = createAgent(db, inbox, enginesFromEnv(env));
const greeter = createGreeter(db, inbox);
const app = await createServer({ db, inbox, agent, greeter, whatsapp, instagram, media, meta, secureUrl: /^https:\/\//.test(env.ENDERECO_SEGURO ?? '') ? env.ENDERECO_SEGURO : undefined, secure: env.HTTPS === '1' });
await app.listen({ host: '0.0.0.0', port: Number(env.PORT ?? 3210) });
console.log('CRM no ar');
for (const { id } of (await db.pool.query('select id from tenants')).rows) {
  const { rows } = await db.tenant(id, (c) => c.query("select id from channels where kind = 'whatsapp_qr'"));
  for (const ch of rows) whatsapp.resume(id, ch.id).catch((e) => console.error('WhatsApp não iniciou:', e.message));
}
setInterval(() => greeter.run().catch((e) => console.error('Primeira resposta:', e.message)), 15e3).unref();
setInterval(() => instagram.verify(), 7 * 86400e3).unref();
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await app.close(); whatsapp.close(); await db.close(); process.exit(0); });
