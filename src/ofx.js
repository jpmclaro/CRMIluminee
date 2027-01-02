import { Refused } from './inbox.js';

// OFX de banco brasileiro: SGML em que a marca nem sempre fecha, e o cabeçalho às vezes erra a codificação.
const text = (bytes) => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
};
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const plain = (s) => s.replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e) => ENTITY[e]).replace(/\s+/g, ' ').trim();
const tag = (s, name) => { const m = new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(s); return m ? plain(m[1]) : ''; };
const block = (s, name) => new RegExp(`<${name}>([\\s\\S]*?)(?:</${name}>|$)`, 'i').exec(s)?.[1] ?? '';
const date = (s) => {
  const m = /^(\d{4})(\d\d)(\d\d)/.exec(s), d = m && `${m[1]}-${m[2]}-${m[3]}`;
  return d && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d) ? d : null;
};
const money = (s) => {
  const n = s.replace(/\s/g, ''), v = Number(n.includes(',') ? n.replace(/\./g, '').replace(',', '.') : n);
  return n && Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
};
// O Pix traz CPF, banco e conta da outra pessoa. O nome basta para reconhecer.
const short = (memo) => memo.replace(/\s+-\s+(?=[\d•*.]{3,})[\d•*./-]{8,}.*$/, '').slice(0, 200);

export function parseOfx(bytes) {
  const s = text(bytes);
  if (!/<OFX>/i.test(s)) throw new Refused('Este arquivo não é um extrato OFX. No e-mail do banco, escolha o que termina em .ofx, e não o PDF.');
  if (!/<BANKACCTFROM>/i.test(s)) throw new Refused(/<CCACCTFROM>/i.test(s) ? 'Este é o arquivo do cartão de crédito. Exporte o extrato da conta.' : 'O arquivo não diz de qual conta é. Exporte de novo no banco.');
  const from = [...s.matchAll(/<BANKACCTFROM>/gi)].map((m) => block(s.slice(m.index), 'BANKACCTFROM')).map((b) => `${tag(b, 'BANKID')}/${tag(b, 'ACCTID')}`);
  if (new Set(from).size > 1) throw new Refused('O arquivo tem mais de uma conta. Exporte uma de cada vez.');
  const seen = new Map();
  const lines = s.split(/<STMTTRN>/i).slice(1).map((part) => {
    const t = part.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0], on = date(tag(t, 'DTPOSTED')), amount = money(tag(t, 'TRNAMT'));
    if (!on || amount === null) throw new Refused('Não consegui ler uma linha do extrato. Exporte o arquivo de novo no banco.');
    const memo = short([...new Set([tag(t, 'NAME'), tag(t, 'MEMO')].filter(Boolean))].join(' - ')) || 'Sem descrição';
    // Há banco que repete o FITID em lançamentos diferentes: data, valor e ordem completam a chave.
    const base = `${tag(t, 'FITID') || memo}|${on}|${amount}`, n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { key: `${base}|${n}`, on, amount, memo };
  }).filter((l) => l.amount !== 0);
  const days = lines.map((l) => l.on).sort(), ledger = block(s, 'LEDGERBAL'), list = block(s, 'BANKTRANLIST');
  const starts = [date(tag(list, 'DTSTART')), days[0]].filter(Boolean).sort()[0], ends = date(tag(list, 'DTEND')) ?? days.at(-1);
  if (!starts || !ends) throw new Refused('O extrato está vazio');
  return { account: from[0], starts, ends, lines, balance: money(tag(ledger, 'BALAMT')), balanceOn: date(tag(ledger, 'DTASOF')) };
}
