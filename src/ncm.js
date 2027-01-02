import { readFileSync } from 'node:fs';

// Tabela NCM vigente em 2027-01-02, tirada de github.com/ReceitaFederal/calculadora-rtc-regime-regular (licença MIT, em ncm-LICENCA.txt).
// A Receita muda códigos de tempos em tempos: por isso um código fora da tabela gera aviso, e não recusa.
const simple = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = (s) => simple(s).match(/[a-z0-9]+/g) ?? [];
let table;
function load() {
  const names = new Map(readFileSync(new URL('./ncm.tsv', import.meta.url), 'utf8').trim().split('\n').map((l) => l.split('\t')));
  table = new Map();
  for (const [code, name] of names) {
    if (code.length !== 8) continue;
    const above = [7, 6, 5, 4].map((n) => names.get(code.slice(0, n))).filter(Boolean);
    // "Outros" sozinho não diz nada: junta com o nível de cima.
    const full = /^outr[oa]s?$/i.test(name) && above[0] ? `${above[0]}: ${name.toLowerCase()}` : name;
    table.set(code, { code, name: full, own: words(full), all: new Set(words([name, ...above].join(' '))) });
  }
  return table;
}
const get = () => table ?? load();
const out = ({ code, name }) => ({ code, name });

export function searchNcm(q) {
  const digits = q.replace(/[.\s]/g, '');
  if (/^\d{2,8}$/.test(digits)) return [...get().values()].filter((r) => r.code.startsWith(digits)).slice(0, 12).map(out);
  // Sem o s do plural, "velas" também acha "vela".
  const wanted = words(q).filter((w) => w.length > 2).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));
  if (!wanted.length) return [];
  const has = (list, w) => list.findIndex((x) => x.startsWith(w));
  return [...get().values()].filter((r) => wanted.every((w) => has([...r.all], w) >= 0))
    // Primeiro o que traz a palavra no próprio nome, e logo no começo dele.
    .map((r) => ({ r, rank: wanted.reduce((n, w) => { const i = has(r.own, w); return n + (i < 0 ? 100 : i); }, 0) + r.own.length / 100 }))
    .sort((a, b) => a.rank - b.rank).slice(0, 12).map(({ r }) => out(r));
}
