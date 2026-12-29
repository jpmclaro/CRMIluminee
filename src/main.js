import { createDb } from './db.js';
import { migrate } from './migrate.js';
import { createAdapters } from './channels/index.js';
import { createInbox } from './inbox.js';
import { createAgent, createEngine } from './agent.js';
import { createServer } from './server.js';

const env = process.env;
if (env.ADMIN_DATABASE_URL) await migrate(env.ADMIN_DATABASE_URL, env.APP_DB_PASSWORD);
const db = createDb(env.DATABASE_URL);
const inbox = createInbox(db, createAdapters());
const engine = (name, p) => env[`${p}_URL`] && createEngine({ name, url: env[`${p}_URL`], model: env[`${p}_MODEL`], key: env[`${p}_KEY`] });
const agent = createAgent(db, inbox, { local: engine('local', 'LLM_LOCAL'), cloud: engine('nuvem', 'LLM_NUVEM') });
const app = await createServer({ db, inbox, agent, secure: env.HTTPS === '1' });
await app.listen({ host: '0.0.0.0', port: Number(env.PORT ?? 3210) });
console.log('CRM no ar');
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await app.close(); await db.close(); process.exit(0); });
