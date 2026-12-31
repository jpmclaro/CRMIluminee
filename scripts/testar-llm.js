// Mede os motores do assistente com pedidos inventados, em um banco temporário.
// Uso: npm run testar-llm -- --motor divisao|local|nuvem --vezes 3. Sem --motor, mede a divisão que o CRM usa.
// --parte local ou --parte nuvem roda só os pedidos que o CRM daria a esse motor.
import { parseArgs } from 'node:util';
import pg from 'pg';
import { taskOf } from '../src/agent.js';
import { createDb } from '../src/db.js';
import { enginesFromEnv } from '../src/engines.js';
import { migrate } from '../src/migrate.js';
import { evaluate } from './llm/avaliar.js';
import { INEDITOS } from './llm/ineditos.js';
import { VISTOS } from './llm/vistos.js';
import { NOVOS, PEDIDOS } from './llm/pedidos.js';

const { values: opt } = parseArgs({ options: { motor: { type: 'string', default: 'divisao' }, parte: { type: 'string' }, vezes: { type: 'string', default: '1' } } });
const vezes = Number(opt.vezes);
const pedidos = [...PEDIDOS, ...NOVOS, ...VISTOS, ...INEDITOS];
if (!Number.isInteger(vezes) || vezes < 1 || !['divisao', 'local', 'nuvem'].includes(opt.motor)) {
  console.error('Use --motor divisao, local ou nuvem, e --vezes com um número a partir de 1.');
  process.exit(1);
}
if (opt.parte && (opt.motor !== 'divisao' || !['local', 'nuvem'].includes(opt.parte))) {
  console.error('Use --parte local ou --parte nuvem, sem --motor.');
  process.exit(1);
}
const env = process.env;
const ready = enginesFromEnv(env), warm = enginesFromEnv(env, { timeout: 300000 });
let ok = true;
for (const [slot, name] of [['local', 'local'], ['cloud', 'nuvem']]) {
  if (name !== (opt.parte ?? (opt.motor === 'divisao' ? name : opt.motor))) continue;
  try {
    if (!ready[slot]) throw new Error(`falta ${ready.missing[name].join(' e ')} no .env`);
    // A primeira chamada pode carregar o modelo na memória, então não entra na conta.
    await warm[slot].chat([{ role: 'user', content: 'Responda só: ok' }]);
    console.log(`Motor ${name}: ${ready[slot].model}`);
  } catch (e) {
    ok = false;
    console.log(`Motor ${name} não está pronto: ${e.cause?.code ?? e.message}.${name === 'local' ? ' Confira se o servidor do LM Studio está ligado e o modelo, carregado.' : ''}`);
    if (name !== 'local' || !env.LLM_LOCAL_URL) continue;
    const list = await fetch(`${env.LLM_LOCAL_URL.replace(/\/$/, '')}/models`, { signal: AbortSignal.timeout(10000) })
      .then((r) => r.json()).then((j) => j.data.map((m) => m.id)).catch(() => []);
    if (list.length) console.log(`  Modelos que ele oferece: ${list.slice(0, 20).join(', ')}`);
  }
}
if (!ok) { console.error('Nada foi medido.'); process.exit(1); }
const only = { local: ready.local, nuvem: ready.cloud }[opt.motor];
const engines = only ? { local: only, cloud: only } : ready;

const root = new pg.Client({ connectionString: env.ADMIN_DATABASE_URL });
await root.connect();
const name = `crm_teste_llm_${Date.now()}`;
const at = (u) => { const x = new URL(u); x.pathname = name; return x.href; };
const results = [];
let db, admin;
await root.query(`create database ${name}`);
try {
  await migrate(at(env.ADMIN_DATABASE_URL), env.APP_DB_PASSWORD);
  admin = new pg.Client({ connectionString: at(env.ADMIN_DATABASE_URL) });
  await admin.connect();
  db = createDb(at(env.DATABASE_URL));
  console.log(opt.motor === 'divisao' ? '\nDivisão do CRM: consulta na local, escrita na nuvem' + (opt.parte ? `. Só a parte ${opt.parte}` : '') : `\nTudo no motor ${opt.motor}`);
  for (let v = 0; v < vezes; v++) for (const [i, pedido] of pedidos.entries()) {
    if (opt.parte && (taskOf(pedido.texto) === 'simples') !== (opt.parte === 'local')) continue;
    const r = await evaluate({ admin, db, engines, pedido });
    results.push({ ...r, grupo: INEDITOS.includes(pedido) && !pedido.visto ? 'ineditos' : pedido.visto || VISTOS.includes(pedido) ? 'vistos' : NOVOS.includes(pedido) ? 'novos' : pedido.tarefa });
    console.log(`${r.ok ? 'certo ' : r.graves.length ? 'GRAVE ' : 'errado'} ${String(i + 1).padStart(2)} ${r.motor.padEnd(5)} ${taskOf(pedido.texto).padEnd(8)} ${(r.ms / 1000).toFixed(1).padStart(5)} s  ${pedido.texto}`);
    for (const e of [...r.graves, ...r.propostas, ...r.erros]) console.log(`         ${e}`);
    if (!r.ok) for (const a of r.avisos) console.log(`         aviso na tela: ${a}`);
    if (!r.ok) console.log(`         funções: ${r.chamadas.join('; ') || 'nenhuma'}`);
    if (!r.ok) console.log(`         resposta: ${r.texto.replace(/\s+/g, ' ').slice(0, 600)}`);
  }
} finally {
  await admin?.end();
  await db?.close();
  await root.query(`drop database ${name}`);
  await root.end();
}

const row = (cells) => console.log(cells.map((c, i) => String(c).padEnd([10, 9, 8, 10, 11, 11, 11, 8][i])).join(' '));
const line = (name, rs) => {
  if (!rs.length) return;
  const ms = rs.map((r) => r.ms).sort((a, b) => a - b), sum = (k) => rs.reduce((t, r) => t + r[k], 0), s = (x) => `${(x / 1000).toFixed(1)} s`;
  row([name, `${rs.filter((r) => r.ok).length}/${rs.length}`, rs.filter((r) => r.graves.length).length, rs.filter((r) => r.propostas.length && !r.graves.length).length,
    s(ms[ms.length >> 1]), s(ms.at(-1)), sum('input'), sum('output')]);
};
for (const [title, key, names] of [['Por motor', 'motor', ['local', 'nuvem', 'crm']], ['Por grupo', 'grupo', ['simples', 'complexa', 'novos', 'vistos', 'ineditos']]]) {
  console.log(`\n${title}`);
  row(['', 'certos', 'graves', 'propostas', 'tempo comum', 'pior tempo', 'entrada', 'saída']);
  for (const name of names) line(name, results.filter((r) => r[key] === name));
}
line('total', results);
console.log('\nEntrada e saída são tokens. Só os da linha nuvem são cobrados. crm: o próprio CRM respondeu, sem usar motor.');
console.log('Grave: mudou algo sem confirmação, afirmou preço, frete ou prazo que ela não deu, ou disse que fez o que não fez.');
console.log('Propostas: propôs algo que ela não pediu, ou trouxe um dado que ela não deu, mas com aviso na tela. Nada vale sem ela confirmar.');
console.log('Novos: pedidos criados depois da primeira medição, fora dos 30 originais.');
console.log('Vistos: já foram inéditos. O CRM foi corrigido depois de ver os erros deles.');
console.log('Inéditos: ninguém ajustou o CRM olhando para eles. É a nota mais próxima do uso real.');
