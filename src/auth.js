import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const DAYS = 30;

export async function hashPassword(password) {
  if (password.length < 10) throw new Error('A senha precisa ter pelo menos 10 caracteres');
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(password, salt, 64)).toString('hex')}`;
}

async function verify(password, stored) {
  const [salt, hash] = stored.split(':').map((h) => Buffer.from(h, 'hex'));
  return crypto.timingSafeEqual(await scrypt(password, salt, 64), hash);
}
const dummy = `${'00'.repeat(16)}:${'00'.repeat(64)}`;

export async function login(db, email, password) {
  const { rows: [u] } = await db.pool.query('select id, password_hash from users where email = $1 and active', [email.trim().toLowerCase()]);
  const ok = await verify(password, u?.password_hash ?? dummy);
  if (!u || !ok) return null;
  const token = crypto.randomBytes(32).toString('base64url');
  await db.pool.query("insert into sessions values ($1, $2, now() + $3 * interval '1 day')", [sha(token), u.id, DAYS]);
  return { token, maxAge: DAYS * 86400 };
}

export async function userFor(db, token) {
  if (!token) return null;
  const { rows: [u] } = await db.pool.query(
    `select u.id, u.name, u.role, u.tenant_id as "tenantId", t.name as tenant
     from sessions s join users u on u.id = s.user_id join tenants t on t.id = u.tenant_id
     where s.token_hash = $1 and s.expires_at > now() and u.active`, [sha(token)]);
  return u ?? null;
}

// Troca a senha e encerra os outros aparelhos. Devolve false se a senha atual estiver errada.
export async function changePassword(db, userId, token, current, next) {
  const { rows: [u] } = await db.pool.query('select password_hash from users where id = $1', [userId]);
  if (!(await verify(current, u.password_hash))) return false;
  await db.pool.query(
    `with u as (update users set password_hash = $2 where id = $1)
     delete from sessions where user_id = $1 and token_hash <> $3`, [userId, await hashPassword(next), sha(token)]);
  return true;
}

export const logout = (db, token) => db.pool.query('delete from sessions where token_hash = $1', [sha(token)]);

export async function createTenant(client, { tenant, name, email, password }) {
  const hash = await hashPassword(password);
  const { rows: [t] } = await client.query('insert into tenants (name) values ($1) returning id', [tenant]);
  const { rows: [u] } = await client.query(
    "insert into users (tenant_id, email, name, password_hash, role) values ($1, $2, $3, $4, 'dona') returning id",
    [t.id, email.trim().toLowerCase(), name, hash]);
  return { tenantId: t.id, userId: u.id };
}
