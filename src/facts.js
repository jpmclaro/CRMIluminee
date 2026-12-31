// Preço, desconto, frete grátis e prazo dentro de um texto. Serve para avisar quando
// um rascunho traz algo que a usuária não disse, venha do cliente ou do modelo.
export const plain = (s) => String(s ?? '').normalize('NFC').replace(/./gsu, (c) => c.normalize('NFD')[0]).toLowerCase();

const N = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, quinze: 15, vinte: 20, trinta: 30 };
const NUM = `\\d+(?:[.,]\\d+)*|${Object.keys(N).join('|')}`;
const value = (s) => String(N[s] ?? s.replace(/[.,]0+$/, '').replace(',', '.'));
const NUMBERS = new RegExp(`\\b(?:r\\$\\s*(${NUM})|(${NUM})\\s*(?:reais|real|contos?|%|por cento|dias?|horas?|semanas?|mes|meses))(?![\\p{L}\\d])|r\\$\\s*(${NUM})`, 'gu');
const WORDS = /\b(gratis|gratuit[oa]s?|sem (?:custo|cobrar|frete)|descontos?|brindes?|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/g;
const key = (t, m) => {
  const w = m[1].replace(/^gratuit.*/, 'gratis').replace(/^sem .*/, 'gratis').replace(/s$/, (s, i, all) => (all === 'gratis' ? s : ''));
  // "não é grátis" e "grátis" são coisas opostas.
  return /\bnao\b[^.!?\n]{0,25}$/.test(t.slice(0, m.index)) ? `nao ${w}` : w;
};

function facts(text) {
  const t = plain(text), raw = String(text ?? '').normalize('NFC');
  const at = (m) => raw.slice(m.index, m.index + m[0].length).trim();
  return [
    ...[...t.matchAll(NUMBERS)].map((m) => ({ label: at(m), key: value(m[1] ?? m[2] ?? m[3]) })),
    ...[...t.matchAll(WORDS)].map((m) => ({ label: at(m), key: key(t, m) })),
  ];
}
const known = (texts) => {
  const t = texts.join('\n');
  return new Set([...facts(t).map((f) => f.key), ...[...plain(t).matchAll(new RegExp(`(?<![\\d.,])(${NUM})(?![\\p{L}\\d])`, 'gu'))].map((m) => value(m[1]))]);
};

// Na resposta para ela: o que só o cliente disse (cliente) e o que ninguém disse (ninguem).
// Tempo de espera ("há 3 dias") é conta do CRM. Pergunta e negação não afirmam nada, a menos que repitam o cliente.
// before: respostas anteriores, já avisadas. Não valem para o que veio do cliente, que avisa sempre.
export function doubts(answer, said, client, before = []) {
  const ok = known(said), old = known(before), theirs = new Set(client.flatMap((t) => facts(t).map((f) => f.key)));
  const cliente = new Set(), ninguem = new Set();
  for (const s of String(answer ?? '').split(/(?<=[.!?])\s+|\n+/)) {
    const clean = s.replace(/(?<![\p{L}])(há|faz|faltam?|restam?)\s+((cerca|mais|menos) de\s+|quase\s+|uns\s+|umas\s+)?\S+\s+(dias?|horas?|semanas?|m[eê]s|meses)/giu, '');
    for (const f of facts(clean)) {
      if (ok.has(f.key)) continue;
      if (theirs.has(f.key)) cliente.add(f.label);
      else if (!old.has(f.key) && !s.trim().endsWith('?') && !/^(nao |amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)/.test(f.key)) ninguem.add(f.label);
    }
  }
  return { cliente: [...cliente], ninguem: [...ninguem] };
}

// O que está no rascunho e não está no que ela disse.
export function unconfirmed(draft, said) {
  const ok = known(said);
  return [...new Set(facts(draft).filter((f) => !ok.has(f.key)).map((f) => f.label))];
}
