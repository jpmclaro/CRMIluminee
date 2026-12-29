// Uso: npm run conectar-instagram -- email-da-usuaria@exemplo.com   (o token é pedido em seguida)
import readline from 'node:readline/promises';
import pg from 'pg';
import { graph } from '../src/channels/instagram.js';
import { seal } from '../src/secrets.js';

const c = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });
await c.connect();
const { rows: [u] } = await c.query('select tenant_id from users where email = $1', [process.argv[2]?.toLowerCase()]);
if (!u) { console.error('Usuária não encontrada'); process.exit(1); }
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const token = (await rl.question('Token de acesso do Instagram: ')).trim();
rl.close();
const me = await graph('https://graph.instagram.com/v25.0/me?fields=user_id,username', token);
await graph('https://graph.instagram.com/v25.0/me/subscribed_apps', token, { subscribed_fields: 'comments,messages' });
const id = String(me.user_id);
await c.query('begin');
const { rows: [old] } = await c.query('select * from channel_routes where external_id = $1', [id]);
if (old && old.tenant_id !== u.tenant_id) throw new Error('Esta conta já está em outra empresa');
if (old) await c.query('update channels set secret = $3 where tenant_id = $1 and id = $2', [u.tenant_id, old.channel_id, seal(token)]);
else {
  const { rows: [ch] } = await c.query("insert into channels (tenant_id, kind, name, external_id, secret) values ($1, 'instagram', $2, $3, $4) returning id", [u.tenant_id, me.username, id, seal(token)]);
  await c.query('insert into channel_routes values ($1, $2, $3)', [id, u.tenant_id, ch.id]);
}
await c.query('commit');
await c.end();
console.log(`Instagram @${me.username} conectado`);
