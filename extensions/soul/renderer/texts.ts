// The words of the soul chat tab.

/** What each `/` command does. The server says only the names; one that is not here is listed by its name alone. */
export const COMMAND_HINTS: Readonly<Record<string, string>> = {
  agent: 'O agente com quem você fala', branch: 'Abrir um ramo da conversa a partir daqui', btw: 'Uma pergunta rápida, sem interromper o trabalho',
  clear: 'Limpar a conversa', compact: 'Limpar a conversa e guardar um resumo', context: 'Ver quanto do contexto está em uso',
  diff: 'Ver o que mudou e ainda não foi gravado no git', effort: 'Escolher quanto o agente pensa', export: 'Exportar a conversa',
  focus: 'Pôr o foco em uma hand', goal: 'Dar um objetivo para o agente perseguir', init: 'Criar o arquivo de instruções do projeto',
  model: 'Escolher o modelo', mount: 'Emprestar uma pasta ao agente', new: 'Abrir outra conversa; esta continua', plan: 'Ligar o modo de planejamento',
  resume: 'Retomar uma conversa anterior', review: 'Revisar um pull request', rewind: 'Voltar a conversa a um ponto anterior', skills: 'Ver as skills deste agente',
  subagents: 'Ver os subagentes', tasks: 'Ver as tarefas em segundo plano', unmount: 'Parar de emprestar uma pasta', workspace: 'Ver e mudar as pastas emprestadas (hands)',
}

export const CHAT_TEXT = {
  close: 'Fechar painel',
  noFolder: 'Escolha a pasta da conversa.',
  loading: 'Carregando a conversa…',
  start: 'Início da conversa',
  empty: 'Nada ainda nesta conversa.',
  failed: (m: string) => `Não foi possível abrir a conversa: ${m}`,
  when: (at: string) => new Date(at).toLocaleString('pt-BR'),
  degraded: 'As mensagens anteriores desta conversa não puderam ser lidas.',
  /** Before and after the folder's path, in bold. */
  lent: ['O agente pode ler e escrever em ', '.'] as const,
  opening: 'Abrindo…',
  openingHint: 'O soul leva alguns segundos para subir.',
  recovering: 'Reconectando ao soul…',
  downTitle: 'A conversa não está aberta',
  downReason: 'O soul parou de responder.',
  again: 'Tentar de novo',
  fresh: 'Nova conversa',
  resume: 'Retomar uma conversa',
  resumeHere: 'Retomar uma conversa deste agente',
  resumeNone: 'Nenhuma conversa guardada ainda.',
  resumeLoading: 'Lendo as conversas…',
  resumeMore: 'Mais conversas',
  resumeFailed: 'Não foi possível ler as conversas.',
  resumeCurrent: 'esta',
  resumeRunning: 'trabalhando',
  today: 'hoje',
  yesterday: 'ontem',
  tasks: 'Tarefas',
  tasksCount: (done: number, all: number) => `${done} de ${all}`,
  free: (percent: number) => `${percent}% livre`,
  freeTip: 'Quanto do contexto ainda está livre (/context)',
  notReady: 'A conversa ainda está abrindo. O texto fica aqui; envie de novo em instantes.',
  wasGone: 'A conversa tinha caído e está sendo reaberta. O texto fica aqui; envie de novo em instantes.',
  unsent: 'Não chegou ao soul.',
  unanswered: 'A resposta não chegou ao soul.',
  /** After "Modelo: não foi possível mudar", in parentheses. */
  unproven: 'o soul não confirmou; veja o que vale abaixo da caixa',
  card: { permission: 'O agente pede permissão', question: 'O agente pergunta', plan: 'O agente espera uma escolha' },
  work: { command: 'rodando um comando', read: 'lendo', edit: 'editando', search: 'procurando' },
  /** A call while it runs, in the place of the finished words its line has. */
  running: [['Rodou:', 'Rodando:'], ['Editou ', 'Editando '], ['Escreveu ', 'Escrevendo ']] as ReadonlyArray<readonly [string, string]>,
} as const
