// Cada canal implementa send({ channel, conversation, text }) e devolve { externalId }.
// Canal novo (QR code, API oficial, Instagram) entra aqui sem mudar a caixa de entrada.
const demo = { send: async () => ({ externalId: `demo-${crypto.randomUUID()}` }) };

export function createAdapters(extra = {}) {
  return { demo, ...extra };
}
