// O que cada perfil pode fazer. Toda rota em /api declara a permissão que exige (src/server.js).
const PERMISSIONS = {
  dona: ['conversas', 'assistente', 'canais', 'equipe', 'pedidos', 'pedidos-editar', 'valores', 'estoque', 'empresa', 'financeiro'],
  // valores: preço de venda, total e pagamentos. O custo das compras aparece para quem cuida do estoque.
  atendimento: ['conversas', 'assistente', 'pedidos', 'pedidos-editar', 'valores'],
  producao: ['pedidos', 'estoque'],
  // Vê os pedidos e registra pagamentos, sem mudar itens nem etapas.
  financeiro: ['pedidos', 'valores', 'financeiro'],
};
export const ALL = [...new Set(Object.values(PERMISSIONS).flat())];
export const permissions = (role) => PERMISSIONS[role] ?? [];
export const can = (role, permission) => permissions(role).includes(permission);
// Só se oferece perfil que já tem o que ver.
export const AVAILABLE = Object.keys(PERMISSIONS).filter((r) => PERMISSIONS[r].length);

// Entre quais etapas cada perfil move um pedido.
const MOVES = { dona: ['sinal', 'comprar', 'produzir', 'pronto', 'enviado'], atendimento: ['sinal', 'comprar'], producao: ['comprar', 'produzir', 'pronto', 'enviado'] };
export const moves = (role) => MOVES[role] ?? [];
