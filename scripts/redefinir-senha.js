// Para quem esqueceu a senha. Uso: npm run redefinir-senha -- email@exemplo.com   (a nova senha é pedida em seguida)
import readline from 'node:readline/promises';
import pg from 'pg';
import { hashPassword } from '../src/auth.js';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const hash = await hashPassword(await rl.question('Nova senha (mínimo 10 caracteres, aparece na tela): '));
rl.close();
const c = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });
await c.connect();
const { rows: [u] } = await c.query(
  `with u as (update users set password_hash = $2 where email = $1 returning id),
        s as (delete from sessions where user_id in (select id from u))
   select id from u`, [process.argv[2]?.trim().toLowerCase(), hash]);
await c.end();
if (!u) { console.error('Usuária não encontrada'); process.exit(1); }
console.log('Senha trocada. Todos os aparelhos precisam entrar de novo.');
