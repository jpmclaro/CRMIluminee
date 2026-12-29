// Uso: npm run criar-empresa -- "Empresa" "Nome da usuária" email@exemplo.com   (a senha é pedida em seguida)
import readline from 'node:readline/promises';
import pg from 'pg';
import { createTenant } from '../src/auth.js';

const [tenant, name, email] = process.argv.slice(2);
if (!email) { console.error('Informe empresa, nome e e-mail'); process.exit(1); }
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const password = await rl.question('Senha (mínimo 10 caracteres, aparece na tela): ');
rl.close();
const c = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });
await c.connect();
await c.query('begin');
await createTenant(c, { tenant, name, email, password });
await c.query('commit');
await c.end();
console.log('Empresa criada');
