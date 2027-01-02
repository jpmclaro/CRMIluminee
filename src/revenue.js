// Limite de faturamento do ano por tipo de empresa. Ao mudar a lei, mude aqui.
// Fontes: LC 238/2026 (MEI), LC 214/2025, art. 26, IV (pessoa física: menos da metade do limite do MEI) e LC 123/2006 (Simples).
const mei = (year) => (year >= 2028 ? 140_000 : year === 2027 ? 110_000 : 81_000);
const LIMITS = { cpf: (year) => (year >= 2027 ? mei(year) / 2 : null), mei, simples: () => 4_800_000, outro: () => null };
export const REGIMES = Object.keys(LIMITS);

const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// tax: { regime, opened: 'AAAA-MM', outside, year }. outside é o que foi vendido em year e não está no CRM.
export function yearly(tax, year, { sold, received }) {
  const outside = tax?.year === year ? tax.outside : 0;
  const out = { year, regime: tax?.regime ?? null, sold, received, outside, limit: null };
  let limit = LIMITS[tax?.regime]?.(year) ?? null;
  if (limit === null) return out;
  // MEI e Simples abertos durante o ano têm o limite proporcional, e o mês da abertura conta inteiro.
  const [openedYear, month] = (tax.opened ?? '').split('-').map(Number);
  const partial = tax.regime !== 'cpf' && openedYear === year && month > 1;
  if (partial) limit = cents((limit / 12) * (13 - month));
  // O Simples conta a venda desde 2027. Para os outros não há fonte clara: vale a conta mais alta, para avisar antes.
  const sales = tax.regime === 'simples' && year >= 2027, counted = cents((sales ? sold : Math.max(sold, received)) + outside);
  return { ...out, limit, partial, counted, left: cents(limit - counted),
    // Na pessoa física, chegar ao limite já é passar: a lei pede menos da metade.
    level: counted > limit || (tax.regime === 'cpf' && counted === limit) ? 'passou' : counted >= limit * 0.8 ? 'perto' : 'dentro' };
}
