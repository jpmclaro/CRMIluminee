// CPF e CNPJ. Usado pelas telas, pelo servidor e pelos testes; não depende de nada.
export const plain = (s) => (s ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
// No CNPJ com letras, cada uma vale o código ASCII menos 48. Para algarismos, dá o próprio número.
const digit = (s, weights) => { const r = [...s].reduce((n, c, i) => n + (c.charCodeAt(0) - 48) * weights[i], 0) % 11; return r < 2 ? 0 : 11 - r; };
const down = (from, count) => Array.from({ length: count }, (_, i) => from - i);
const CNPJ = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

// 'cpf', 'cnpj' ou null, quando não é um número válido.
export function kindOf(s) {
  const d = plain(s);
  if (/^(.)\1*$/.test(d)) return null;
  if (/^\d{11}$/.test(d)) return digit(d.slice(0, 9), down(10, 9)) === +d[9] && digit(d.slice(0, 10), down(11, 10)) === +d[10] ? 'cpf' : null;
  if (/^[0-9A-Z]{12}\d{2}$/.test(d)) return digit(d.slice(0, 12), CNPJ) === +d[12] && digit(d.slice(0, 13), [6, ...CNPJ]) === +d[13] ? 'cnpj' : null;
  return null;
}
export const show = (s) => (s?.length === 11 ? s.replace(/(.{3})(.{3})(.{3})(.{2})/, '$1.$2.$3-$4') : (s ?? '').replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5'));
