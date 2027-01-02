import { Refused } from './inbox.js';

// Lê OFX de qualquer banco. O padrão é um só, mas cada banco o escreve do seu jeito:
// a marca nem sempre fecha, o cabeçalho erra a codificação, e há saldo no meio dos lançamentos.
const text = (bytes) => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
};
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const plain = (s) => s.replace(/&(?:#(\d{1,6})|(amp|lt|gt|quot|apos|nbsp));/g, (_, n, e) => (n ? String.fromCodePoint(Math.min(Number(n), 0x10ffff)) : ENTITY[e])).replace(/\s+/g, ' ').trim();
const tag = (s, name) => { const m = new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(s); return m ? plain(m[1]) : ''; };
const block = (s, name) => new RegExp(`<${name}>([\\s\\S]*?)(?:</${name}>|$)`, 'i').exec(s)?.[1] ?? '';
export const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const date = (s) => {
  const m = /^(\d{4})(\d\d)(\d\d)/.exec(s), d = m && `${m[1]}-${m[2]}-${m[3]}`;
  return d && m[1] >= '2000' && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d) ? d : null;
};
// Há quem escreva -1234.56, -1.234,56, 1,234.56 e 1.234.56. O último separador é o dos centavos, salvo se vier repetido com três números depois.
export const money = (s) => {
  const t = s.replace(/[R$\s]/g, ''), m = /^([+-]?)([\d.,]*\d)(-?)$/.exec(t);
  if (!m) return null;
  const at = Math.max(m[2].lastIndexOf('.'), m[2].lastIndexOf(',')), mark = m[2][at];
  const whole = at < 0 || (m[2].split(mark).length > 2 && m[2].length - at === 4);
  const n = Number(whole ? m[2].replace(/[.,]/g, '') : `${m[2].slice(0, at).replace(/[.,]/g, '')}.${m[2].slice(at + 1)}`);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 * (m[1] === '-' || m[3] ? -1 : 1) : null;
};
// Do outro lado do Pix basta o nome. CPF, agência e conta não são guardados.
const DOC = /[\d•*xX]{3}\.[\d•*xX]{3}\.[\d•*xX]{3}-[\d•*xX]{2}/;
const short = (memo) => memo.replace(new RegExp(`\\s+-\\s+${DOC.source}\\s+-.*$`), '').replace(new RegExp(DOC.source, 'g'), '').replace(/\b(ag[eê]ncia|ag|conta|cc|c\/c)\s*[:.]\s*[\d.-]+/gi, '').replace(/\d{11,}/g, '')
  .replace(/\s+/g, ' ').replace(/(\s-)+(?=\s-|\s*$)/g, '').replace(/^[\s-]+/, '').trim().slice(0, 200);
// "Saldo anterior", "Saldo do dia": informação, não dinheiro que entrou ou saiu.
const BALANCE = /^(saldo|sdo)([ /]+(anterior|inicial|final|parcial|atual|total|disponivel|bloqueado|do|da|de|em|no|dia|conta|corrente|c|cta|aplic|apl|aut|mais|automaticas|[\d/.-]+))*$/;
const OUT = /^(debit|payment|check|fee|srvchg|atm|pos|directdebit|repeatpmt)$/i;

export function parseOfx(bytes) {
  const s = text(bytes).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/[\r\n]+/g, ' '));
  if (!/<OFX>/i.test(s)) throw new Refused('Este arquivo não é um extrato OFX. Escolha o que termina em .ofx, e não o PDF nem a planilha.');
  if (!/<BANKACCTFROM>/i.test(s) && /<CCACCTFROM>/i.test(s)) throw new Refused('Este é o arquivo do cartão de crédito. Exporte o extrato da conta.');
  // O mesmo banco ora escreve 341, ora 0341, e a conta com ou sem traço.
  const id = (x) => x.replace(/[^a-z0-9]/gi, '').replace(/^0+/, '');
  const from = new Set([...s.matchAll(/<BANKACCTFROM>/gi)].map((m) => block(s.slice(m.index), 'BANKACCTFROM')).filter((b) => id(tag(b, 'ACCTID'))).map((b) => `${id(tag(b, 'BANKID'))}/${id(tag(b, 'ACCTID'))}`));
  if (from.size > 1) throw new Refused('O arquivo tem mais de uma conta. Exporte uma de cada vez.');
  const list = block(s, 'BANKTRANLIST'), start = date(tag(list, 'DTSTART')), end = date(tag(list, 'DTEND'));
  const lines = [];
  for (const part of s.split(/<STMTTRN>/i).slice(1)) {
    const t = part.split(/<\/STMTTRN>|<\/BANKTRANLIST>|<LEDGERBAL>/i)[0];
    const memo = [...new Set([tag(t, 'NAME'), tag(t, 'MEMO')].filter(Boolean))].join(' - '), fitid = tag(t, 'FITID').slice(0, 255);
    if (BALANCE.test(fold(memo).trim())) continue;
    // Sem a data do lançamento, ela pode estar no começo do identificador.
    const hidden = date(fitid), on = date(tag(t, 'DTPOSTED')) ?? date(tag(t, 'DTUSER')) ?? (hidden && start && end && hidden >= start && hidden <= end ? hidden : null), amount = money(tag(t, 'TRNAMT'));
    if (!on || amount === null) throw new Refused(`Não consegui ler ${on ? 'o valor' : 'a data'} de "${short(memo) || 'um lançamento'}". Exporte o arquivo de novo no banco.`);
    if (amount) lines.push({ fitid, on, amount, memo: short(memo) || 'Sem descrição', out: OUT.test(tag(t, 'TRNTYPE')) });
  }
  // O sinal vale mais que o tipo, a não ser que o banco não use sinal nenhum.
  const unsigned = lines.every((l) => l.amount > 0);
  const days = lines.map((l) => l.on).sort(), ledger = block(s, 'LEDGERBAL');
  const starts = [start, days[0]].filter(Boolean).sort()[0], ends = [end, days.at(-1)].filter(Boolean).sort().at(-1);
  if (!starts || !ends) throw new Refused('O extrato está vazio');
  return { account: [...from][0] ?? '', starts, ends, lines: lines.map(({ out, ...l }) => (unsigned && out ? { ...l, amount: -l.amount } : l)), balance: money(tag(ledger, 'BALAMT')), balanceOn: date(tag(ledger, 'DTASOF')) };
}
