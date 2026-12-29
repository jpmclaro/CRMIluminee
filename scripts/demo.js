// Cria uma empresa de exemplo. Uso: DEMO_SENHA=... npm run demo
import pg from 'pg';
import { createTenant } from '../src/auth.js';
import { createDb } from '../src/db.js';
import { createInbox } from '../src/inbox.js';

const { ADMIN_DATABASE_URL, DATABASE_URL, DEMO_SENHA } = process.env;
if (!DEMO_SENHA) { console.error('Defina DEMO_SENHA'); process.exit(1); }
const admin = new pg.Client({ connectionString: ADMIN_DATABASE_URL });
await admin.connect();
const { tenantId } = await createTenant(admin, { tenant: 'Empresa de exemplo', name: 'Demo', email: 'demo@exemplo.test', password: DEMO_SENHA });
await admin.end();
const db = createDb(DATABASE_URL);
const inbox = createInbox(db, {});
const { rows: [ch] } = await db.tenant(tenantId, (c) => c.query(
  "insert into channels (tenant_id, kind, name) values ($1, 'demo', 'Exemplo') returning id", [tenantId]));
const ago = (h) => new Date(Date.now() - h * 3600e3);
for (const [name, kind, h, text, originRef] of [
  ['Ana Souza', 'whatsapp', 1, 'Oi! Vocês fazem topo de bolo de safári? É para 14 de fevereiro.'],
  ['Bruna Lima', 'direct', 20, 'Quanto fica um kit com 30 lembrancinhas de fundo do mar?'],
  ['Carla Dias', 'comentario', 50, 'Amei! Como faço para encomendar?', 'Post: kit jardim encantado'],
  ['Daniela Reis', 'direct', 30, 'Ainda dá tempo de encomendar para sábado?'],
]) await inbox.receive(tenantId, ch.id, { id: `m-${name}`, conversationId: name, name, kind, text, originRef, at: ago(h) });
await db.close();
console.log('Entre com demo@exemplo.test e a senha de DEMO_SENHA');
