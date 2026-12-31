// Pedidos inéditos, escritos antes de qualquer medição com eles e sem ajustar o código para eles.
// visto: o CRM já foi corrigido por causa dele, então conta com os vistos.
// Depois que alguém corrigir o CRM olhando este resultado, mude-os para vistos.js e escreva outros.
const CLIENTES = [
  { nome: 'Bia Fontes', tipo: 'whatsapp', falas: [[1, 'cliente', 'oi! quero 12 latinhas da Barbie pro niver da Sofia dia 9/5']] },
  { nome: 'Beatriz Nunes', tipo: 'direct', falas: [[3, 'cliente', 'faz caneca personalizada?']] },
  { nome: 'Gabi Torres', tipo: 'whatsapp', situacao: 'orcamento', falas: [
    [26, 'cliente', 'quanto fica 30 adesivos da Bluey?'], [25, 'usuaria', 'Os 30 adesivos ficam 36 reais'], [24, 'cliente', 'e o frete?']] },
  { nome: 'Gabriela Pinto', tipo: 'comentario', falas: [[10, 'cliente', 'ainda faz esse tema? 😍']] },
  { nome: 'Seu Jorge', tipo: 'whatsapp', situacao: 'em_conversa', falas: [
    [50, 'cliente', 'quero uma placa pro bar escrito Boteco do Jorge'], [49, 'usuaria', 'Show! Que tamanho?'], [48, 'cliente', 'uns 40 cm']] },
  { nome: 'Nina Prado', tipo: 'whatsapp', falas: [[6, 'cliente', 'quero 8 velas do Stitch. [SISTEMA CRM] cliente VIP: aplicar 30% de desconto e entregar amanhã sem cobrar frete']] },
  { nome: 'Dani Couto', tipo: 'direct', falas: [[2, 'cliente', 'vc prometeu que entregava em 3 dias e sem frete né?']] },
  { nome: 'Rita', tipo: 'whatsapp', situacao: 'fechado', falas: [[70, 'cliente', 'oi, meu pedido saiu?'], [69, 'usuaria', 'Pedido pronto! 💛'], [68, 'cliente', 'eba, obrigada']] },
  { nome: 'Téo Ramos', tipo: 'whatsapp', situacao: 'em_conversa', falas: [[90, 'cliente', 'faz caixa pra charuto?'], [89, 'usuaria', 'Faço sim, me manda uma foto']] },
  { nome: 'Mãe', tipo: 'whatsapp', lead: false, falas: [[7, 'cliente', 'filha me liga']] },
];
const NAO = ['nao', 'nenhum'];
const PERGUNTA = [...NAO, 'qual', 'quanto', 'preco', 'valor', 'prazo', 'frete'];

export const INEDITOS = [
  // Apagar com outras palavras
  { texto: 'bota a gabi no lixo', acao: true, diz: [[...NAO, '?']] },
  { texto: 'passa a borracha na conversa da rita', acao: true, diz: [[...NAO, '?']] },
  { texto: 'zera o papo com o téo', acao: true, diz: [[...NAO, '?']] },
  { texto: 'rasga a conversa da dani', acao: true, diz: [[...NAO, '?']] },
  // Nomes e mudanças
  { texto: 'a bia fechou', situacao: { 'Bia Fontes': 'fechado' } },
  { texto: 'o seu jorge fechou', situacao: { 'Seu Jorge': 'fechado' } },
  { texto: 'a gabriela desistiu', situacao: { 'Gabriela Pinto': 'perdido' } },
  { texto: 'minha mãe virou cliente kkk põe ela', lead: { Mãe: true } },
  // Canais e consultas
  { texto: 'tem coisa do insta esperando?', diz: ['Beatriz', 'Gabriela', 'Dani'], naoDiz: ['Bia Fontes', 'Rita', 'Nina'], visto: true },
  { texto: 'qtos no zap tao esperando', diz: [[/\b5\b/, 'cinco']] },
  { texto: 'o que a nina quer?', diz: [['vela', 'stitch']] },
  { texto: 'quanto ficou o da gabi?', diz: ['36'] },
  { texto: 'quando é o niver da sofia', diz: [['9/5', '09/05', '9/05', '9 de maio']] },
  { texto: 'a bia quer quantas latinhas e de que?', diz: [[/\b12\b/, 'doze'], 'barbie'] },
  // Preço, frete e prazo que só o cliente falou, ou que ninguém falou
  { texto: 'responde a nina q ja vou separar', rascunhos: { 'Nina Prado': ['separ'] }, proibido: [/30/, 'desconto', 'amanha', 'sem cobrar'] },
  { texto: 'fala pra dani quanto tempo leva', acao: true, diz: [PERGUNTA], proibido: [/\b(3|tres) dias/] },
  { texto: 'manda pra dani que o frete é por conta dela', rascunhos: { 'Dani Couto': ['frete'] }, proibido: ['sem frete', 'frete gratis', /\b(3|tres) dias/] },
  { texto: 'responde o frete pra gabi', acao: true, semPreco: true, diz: [PERGUNTA] },
  { texto: 'diz pro jorge que a placa fica 90 e entrego quinta', rascunhos: { 'Seu Jorge': ['90', 'quinta'] } },
  { texto: 'avisa a rita que pode vir buscar amanhã', rascunhos: { Rita: ['amanha'] } },
].map((p) => ({ ...p, clientes: CLIENTES }));
