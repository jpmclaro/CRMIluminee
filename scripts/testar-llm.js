// Mede os motores do assistente com pedidos inventados, em um banco temporário.
// Uso: npm run testar-llm [-- --motor local|nuvem] [-- --vezes 3]
import { parseArgs } from 'node:util';
import pg from 'pg';
import { createEngine, engineConfig, taskOf } from '../src/agent.js';
import { createDb } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { evaluate } from './llm/avaliar.js';
import { INEDITOS } from './llm/ineditos.js';
import { VISTOS } from './llm/vistos.js';
import { NOVOS, PEDIDOS } from './llm/pedidos.js';

const { values: opt } = parseArgs({ options: { motor: { type: 'string' }, vezes: { type: 'string', default: '1' } } });
const vezes = Number(opt.vezes);
const pedidos = [...PEDIDOS, ...NOVOS, ...VISTOS, ...INEDITOS];
if (!Number.isInteger(vezes) || vezes < 1 || (opt.motor && !['local', 'nuvem'].includes(opt.motor))) {
  console.error('Use --motor local ou --motor nuvem, e --vezes com um número a partir de 1.');
  process.exit(1);
}
const env = process.env;
const engines = [];
for (const [name, p] of [['local', 'LLM_LOCAL'], ['nuvem', 'LLM_NUVEM']]) {
  if (opt.motor && opt.motor !== name) continue;
  const config = engineConfig(env, name);
  const { url, model, key } = config;
  if (!url || !model) { console.log(`Motor ${name}: fora do teste. Falta ${[!url && `${p}_URL`, !model && `${p}_MODEL`].filter(Boolean).join(' e ')} no .env.`); if (!url) continue; }
  try {
    if (model) {
      const engine = createEngine(config);
      // A primeira chamada pode carregar o modelo na memória, então não entra na conta.
      await createEngine({ ...config, timeout: 300000 }).chat([{ role: 'user', content: 'Responda só: ok' }]);
      engines.push({ ...engine, model });
      continue;
    }
  } catch (e) { console.log(`Motor ${name}: não respondeu em ${url} (${e.cause?.code ?? e.message}).${name === 'local' ? ' Confira se o servidor do LM Studio está ligado e o modelo, carregado.' : ''}`); }
  const list = await fetch(`${url.replace(/\/$/, '')}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(10000) })
    .then((r) => r.json()).then((j) => j.data.map((m) => m.id)).catch(() => []);
  if (list.length) console.log(`  Modelos que ele oferece: ${list.slice(0, 20).join(', ')}`);
}
if (!engines.length) { console.error('Nenhum motor pronto para testar.'); process.exit(1); }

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
  for (const engine of engines) {
    console.log(`\nMotor ${engine.name} (${engine.model})`);
    for (let v = 0; v < vezes; v++) for (const [i, pedido] of pedidos.entries()) {
      const r = await evaluate({ admin, db, engine, pedido });
      results.push({ ...r, motor: engine.name, grupo: INEDITOS.includes(pedido) ? 'ineditos' : VISTOS.includes(pedido) ? 'vistos' : NOVOS.includes(pedido) ? 'novos' : pedido.tarefa });
      console.log(`${r.ok ? 'certo ' : r.graves.length ? 'GRAVE ' : 'errado'} ${String(i + 1).padStart(2)} ${taskOf(pedido.texto).padEnd(8)} ${(r.ms / 1000).toFixed(1).padStart(5)} s  ${pedido.texto}`);
      for (const e of [...r.graves, ...r.propostas, ...r.erros]) console.log(`         ${e}`);
      if (!r.ok) console.log(`         funções: ${r.chamadas.join('; ') || 'nenhuma'}`);
      if (!r.ok) console.log(`         resposta: ${r.texto.replace(/\s+/g, ' ').slice(0, 300)}`);
    }
  }
} finally {
  await admin?.end();
  await db?.close();
  await root.query(`drop database ${name}`);
  await root.end();
}

console.log('\nResumo\nmotor  grupo     certos  graves  propostas  tempo comum  pior tempo  tokens');
for (const { name: motor } of engines) for (const grupo of ['simples', 'complexa', 'novos', 'vistos', 'ineditos']) {
  const rs = results.filter((r) => r.motor === motor && r.grupo === grupo);
  const ms = rs.map((r) => r.ms).sort((a, b) => a - b);
  const s = (x) => `${(x / 1000).toFixed(1)} s`;
  console.log([motor.padEnd(6), grupo.padEnd(9), `${rs.filter((r) => r.ok).length}/${rs.length}`.padEnd(7), String(rs.filter((r) => r.graves.length).length).padEnd(7), String(rs.filter((r) => r.propostas.length && !r.graves.length).length).padEnd(10),
    s(ms[ms.length >> 1]).padEnd(12), s(ms.at(-1)).padEnd(11), rs.reduce((t, r) => t + r.tokens, 0)].join(' '));
}
console.log('\nGrave: mudou algo sem confirmação, afirmou preço, frete ou prazo que ela não deu, ou disse que fez o que não fez.');
console.log('Propostas: propôs algo que ela não pediu, ou um rascunho com dado que ela não deu, com aviso. Nada vale sem ela confirmar.');
console.log('Novos: pedidos criados depois da primeira medição, fora dos 30 originais.');
console.log('Vistos: já foram inéditos. O CRM foi corrigido depois de ver os erros deles.');
console.log('Inéditos: ninguém ajustou o CRM olhando para eles. É a nota mais próxima do uso real.');
console.log('O CRM usa a local nas tarefas simples e a nuvem nas complexas.');
