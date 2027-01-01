// O que cada perfil pode fazer. Toda rota em /api declara a permissão que exige (src/server.js).
const PERMISSIONS = {
  dona: ['conversas', 'assistente', 'canais', 'equipe'],
  atendimento: ['conversas', 'assistente'],
  // Ganham acesso quando existirem as telas deles: pedidos, compras e financeiro.
  producao: [],
  financeiro: [],
};
export const ALL = [...new Set(Object.values(PERMISSIONS).flat())];
export const permissions = (role) => PERMISSIONS[role] ?? [];
export const can = (role, permission) => permissions(role).includes(permission);
// Só se oferece perfil que já tem o que ver.
export const AVAILABLE = Object.keys(PERMISSIONS).filter((r) => PERMISSIONS[r].length);
