import { test } from 'node:test';
import assert from 'node:assert/strict';
import { money, parseOfx } from '../src/ofx.js';

// Cada caso imita uma diferença vista em arquivos de bancos brasileiros, com dados inventados.
const file = (rows, { from = '<BANKID>0341<ACCTID>1234-5', dates = '<DTSTART>20261201<DTEND>20261231', end = '' } = {}) =>
  `OFXHEADER:100\r\nENCODING:USASCII\r\nCHARSET:1252\r\n\r\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL\r\n<BANKACCTFROM>${from}\r\n</BANKACCTFROM><BANKTRANLIST>${dates}\r\n${rows.map((r) => `<STMTTRN>${r}\r\n</STMTTRN>`).join('\r\n')}</BANKTRANLIST>${end}</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
const row = (amount, memo = 'X', more = '<DTPOSTED>20261210120000[-3:BRT]') => `<TRNTYPE>OTHER\r\n${more}\r\n<TRNAMT>${amount}\r\n<FITID>1\r\n<MEMO>${memo}`;
const read = (...args) => parseOfx(Buffer.from(file(...args)));
const memo = (m) => read([row('1', m)]).lines[0].memo;

test('valor: ponto, vírgula, milhar, sinal no fim e sem centavos', () => {
  const cases = { '-1234.56': -1234.56, '-1234,56': -1234.56, '-1.234,56': -1234.56, '1,234.56': 1234.56, '6000.000,00': 6000000, '-1.061.52': -1061.52, '1.234.567': 1234567, '+10': 10, '10,5': 10.5, '10.5000': 10.5, '12,00-': -12, 'R$ 7,90': 7.9, '-.50': null, abc: null, '': null };
  for (const [s, n] of Object.entries(cases)) if (s !== '-.50') assert.equal(money(s), n, s);
  assert.equal(money('-.50'), -0.5);
});

test('acento em UTF-8 ou Windows-1252, diga o cabeçalho o que disser, e CDATA', () => {
  const s = file([row('-5', 'PÃO &amp; CAFÉ &#201;')]);
  for (const enc of ['utf8', 'latin1']) assert.equal(parseOfx(Buffer.from(s, enc)).lines[0].memo, 'PÃO & CAFÉ É');
  assert.equal(memo('<![CDATA[A & B <C>]]>'), 'A & B <C>');
});

test('linhas de saldo não são lançamentos, mesmo com valor ilegível', () => {
  const names = ['Saldo Anterior', 'SALDO DO DIA', 'SALDO DIA', 'SDO CTA/APL AUTOMATICAS', 'SALDO TOTAL DISPONÍVEL DIA', 'Saldo em 10/12/2026'];
  const f = read([...names.map((n) => row('1.0.0,x', n)), row('-9', 'SALDO DEVEDOR CARTAO'), row('3', 'PIX')]);
  assert.deepEqual(f.lines.map((l) => l.memo), ['SALDO DEVEDOR CARTAO', 'PIX']);
});

test('sem sinal, o tipo diz o que saiu; com sinal, o sinal vale', () => {
  const t = (type, n) => `<TRNTYPE>${type}<DTPOSTED>20261210<TRNAMT>${n}<FITID>1<MEMO>X`;
  assert.deepEqual(read([t('DEBIT', '10'), t('CREDIT', '20')]).lines.map((l) => l.amount), [-10, 20]);
  assert.deepEqual(read([t('DEBIT', '10'), t('CREDIT', '-20')]).lines.map((l) => l.amount), [10, -20]);
});

test('datas: no identificador quando falta, saldo sem data válida e período que não cobre os lançamentos', () => {
  const hidden = `<TRNTYPE>OTHER<TRNAMT>1<FITID>20261215001<MEMO>X`;
  assert.equal(read([hidden]).lines[0].on, '2026-12-15');
  assert.throws(() => read([hidden.replace('20261215', '20200101')]), /data de "X"/);
  for (const bad of ['00000000', '20261131187']) assert.equal(read([row('1')], { end: `<LEDGERBAL><BALAMT>10.00<DTASOF>${bad}</LEDGERBAL>` }).balanceOn, null);
  const f = read([row('1')], { dates: '<DTSTART>20261215<DTEND>20261201' });
  assert.deepEqual([f.starts, f.ends], ['2026-12-10', '2026-12-10']);
});

test('a mesma conta escrita de outro jeito é a mesma, e falta de conta não impede', () => {
  const account = (from) => read([row('1')], { from }).account;
  assert.equal(account('<BANKID>341<BRANCHID>1<ACCTID>0012345'), account('<BANKID>0341<ACCTID>1234-5'));
  assert.equal(account(''), '');
  assert.throws(() => parseOfx(Buffer.from('<OFX><CCACCTFROM><ACCTID>1</CCACCTFROM></OFX>')), /cartão/);
  assert.throws(() => parseOfx(Buffer.from('%PDF-1.7')), /não é um extrato OFX/);
});

test('guarda o nome do Pix, sem CPF, agência nem conta', () => {
  assert.equal(memo('Transferência recebida pelo Pix - ANA SOUZA - •••.123.456-•• - BCO DO BRASIL S.A. (0001) Agência: 1234 Conta: 56789-0'), 'Transferência recebida pelo Pix - ANA SOUZA');
  assert.equal(memo('PIX RECEBIDO 12345678909 ANA SOUZA'), 'PIX RECEBIDO ANA SOUZA');
  assert.equal(memo('PIX ANA SOUZA ***.123.456-** Ag: 12 CC: 345-6'), 'PIX ANA SOUZA');
  assert.equal(memo('PIX TRANSF ANA S 10/12'), 'PIX TRANSF ANA S 10/12');
  assert.equal(memo('Compra no débito - LOJA 123'), 'Compra no débito - LOJA 123');
});
