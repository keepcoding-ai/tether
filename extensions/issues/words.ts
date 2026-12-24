// The words of the issues, in Portuguese, in ONE table: what the person reads on the issue's tab (wide, narrow and light), on the
// pad, on the channel's strip and a speech's quote, in the new-tab picker, on the board's cards and in the daemon's notices and
// answers. Pure: no DOM, no import at run time (types only), so the daemon, the renderer and the other extensions all load it.
// The model's keys (`planning`, `needs`, `owner`...), the tool names, the ids and the CLI stay English; only what is SHOWN comes from here.
//
// This replaces the old decision to show the model's English names (it is gone from view-rules.ts too).
import type { DeliverableState, PauseKind, PlanState, Stage, UsedState } from './schema.ts'

// ---- the word "issue" itself (the person may still rename it: change it here and nowhere else) --------------------------

/** The word "issue", its plural and its gender (`f`: "a issue", "aberta", "encerrada"; `m` would turn them to "o", "aberto"...). */
export const ISSUE_WORD = { one: 'issue', many: 'issues', gender: 'f' } as const

/** "1 issue" / "3 issues". */
export const issueCount = (n: number): string => `${n} ${n === 1 ? ISSUE_WORD.one : ISSUE_WORD.many}`

/** The issue's number as the person reads it: "#16". The one place that writes it. */
export const issueNo = (n: number): string => `#${n}`
/** The number and the title in one plain text ("#16 Título"), where the number cannot have a look of its own (a tab, a menu, a picker, a notice). */
export const issueTitled = (s: { number: number; title: string }): string => `${issueNo(s.number)} ${s.title}`
/** The same for a screen reader, where "#16" is drawn apart from the title: "issue 16: Título". */
export const issueSpoken = (s: { number: number; title: string }): string => `${ISSUE_WORD.one} ${s.number}: ${s.title}`

/** The group and the noun of the issues in the top bar's search box. */
export const TOP_SEARCH = { label: 'Issues', noun: ISSUE_WORD.one } as const

/** The tip of the sign on a pad's row whose issue has its tab open. */
export const TAB_OPEN_TIP = 'Já aberta numa guia'
/** The pad's submenu with what the issue's tab can do. */
export const TAB_MENU_NAME = 'Guia'

/** The two own pads ("Issue da guia", "Issue da mesa"): the rows of their ⋯, the picker and the empty state. */
export const OWN_PAD = {
  pick: 'Qual issue fica aqui?',
  openTab: 'Abrir como guia',
  remove: 'Tirar da prancheta',
  empty: 'Nenhuma issue nesta prancheta.',
  choose: 'Escolher uma',
  pickPlaceholder: 'Escolha uma issue',
  pickEmpty: 'Nenhuma issue aberta.',
  noOwner: 'sem dono',
  /** The issue's own ⋯: put this issue in a pad. */
  putIn: 'Pôr na prancheta',
  putTab: 'Prancheta da guia',
  putDesk: 'Prancheta da mesa',
} as const

/** The singulars of a table of [one, many]. */
const singulars = <K extends string>(table: Readonly<Record<K, readonly [string, string]>>): Readonly<Record<K, string>> =>
  Object.fromEntries(Object.entries<readonly [string, string]>(table).map(([k, [one]]) => [k, one])) as Record<K, string>

// ---- the moment of the issue ----------------------------------------------------------------------------------------

/** The moment of an issue (its `stage`), as one issue says it. */
export const STAGE_NAME: Readonly<Record<Stage, string>> = { planning: 'planejando', impeded: 'impedida', doing: 'andando', presenting: 'apresentando', closed: 'encerrada' }
/** The same, for many issues (a group's head, a count). */
export const STAGE_MANY: Readonly<Record<Stage, string>> = { planning: 'planejando', impeded: 'impedidas', doing: 'andando', presenting: 'apresentando', closed: 'encerradas' }
/** The name of a board's column (head, rail, narrow tab): `impeded` names the moment, so it stays in the singular. */
export const COLUMN_NAME: Readonly<Record<Stage, string>> = { ...STAGE_MANY, impeded: STAGE_NAME.impeded }

/** An issue's pause, as the issue says it. */
export const PAUSE_NAME: Readonly<Record<PauseKind, string>> = { suspended: 'suspensa', hibernated: 'hibernada' }
export const PAUSE_MANY: Readonly<Record<PauseKind, string>> = { suspended: 'suspensas', hibernated: 'hibernadas' }

// ---- the items --------------------------------------------------------------------------------------------------------

/** The state of a plan item (a step: masculine): [one, many]. */
export const PLAN_STATE: Readonly<Record<PlanState, readonly [string, string]>> = {
  planned: ['a fazer', 'a fazer'], doing: ['fazendo', 'fazendo'], blocked: ['impedido', 'impedidos'], done: ['feito', 'feitos'], parked: ['deixado de lado', 'deixados de lado'],
}
/** The state of a plan item, in the singular. */
export const STATE_WORD: Readonly<Record<PlanState, string>> = singulars(PLAN_STATE)
/** "1 impedida", "2 impedidas": issues (feminine) that are impeded, as the pad's group counts them. */
export const BLOCKED_ISSUES: readonly [string, string] = ['impedida', 'impedidas']
export const blockedIssuesCount = (n: number): string => `${n} ${BLOCKED_ISSUES[n === 1 ? 0 : 1]}`
/** An issue of any other moment that has an impeded step: never the bare word, which is the moment's. */
export const WITH_BLOCKED_STEP = 'com passo impedido'

/** "1 impedido", "2 impedidos", "3 a fazer": the state word agreeing with `n`. */
export const planStateCount = (state: PlanState, n: number): string => `${n} ${PLAN_STATE[state][n === 1 ? 0 : 1]}`

/** The state of a deliverable (an "entrega": feminine): [one, many]. */
export const DELIVERY_STATE: Readonly<Record<DeliverableState, readonly [string, string]>> = {
  planned: ['por entregar', 'por entregar'], delivered: ['espera aval', 'esperam aval'], approved: ['aprovada', 'aprovadas'], returned: ['devolvida', 'devolvidas'],
  parked: ['deixada de lado', 'deixadas de lado'],
}
export const DELIVERABLE_STATE_NAME: Readonly<Record<DeliverableState, string>> = singulars(DELIVERY_STATE)
/** The state of a deliverable agreeing with `n` ("1 entrega aprovada" is `n === 1`). */
export const deliveryState = (state: DeliverableState, n: number): string => DELIVERY_STATE[state][n === 1 ? 0 : 1]
/** "1 entrega para conferir", "2 entregas para conferir": what was delivered and waits for whom the issue is for. */
export const toCheckCount = (n: number): string => `${n} ${n === 1 ? 'entrega' : 'entregas'} para conferir`
/** "está aprovada", "espera aval": a sentence's way to say a deliverable's state. */
export const deliverySays = (state: DeliverableState): string => (state === 'delivered' ? DELIVERABLE_STATE_NAME.delivered : `está ${DELIVERABLE_STATE_NAME[state]}`)

/** "1 verificação" / "3 verificações" of a passlist. */
export const checkCount = (n: number): string => `${n} ${n === 1 ? 'verificação' : 'verificações'}`
/** A check, by whether the piece passed it. */
export const checkState = (passed: boolean): string => (passed ? 'passou' : 'por passar')

/** A question's state. */
export const QUESTION_STATE = { open: 'em aberto', answered: 'respondida', resolved: 'resolvida' } as const
/** A task of the person ("tarefa": feminine). */
export const YOURS_STATE = { done: 'feita', todo: 'por fazer' } as const

/** What the issue uses on the machine: its state, and its kind (the two the tether knows have a word; the others are as written). */
const USED_STATE: Readonly<Record<UsedState, string>> = { 'in-use': 'em uso', clean: 'limpo', kept: 'guardado na issue', left: 'ficou na máquina' }
export const usedState = (state: UsedState): string => USED_STATE[state]
export const usedKind = (kind: string): string => (kind === 'folder' ? 'pasta' : kind === 'file' ? 'arquivo' : kind)

/** An attachment's kind, as a citation says it in place of a state: by its extension, else "arquivo". */
const FILE_KIND: Readonly<Record<string, string>> = {
  md: 'markdown', png: 'imagem', jpg: 'imagem', jpeg: 'imagem', gif: 'imagem', webp: 'imagem', svg: 'imagem', pdf: 'PDF',
  html: 'página', htm: 'página', xlsx: 'planilha', xls: 'planilha', csv: 'planilha', zip: 'zip', mp4: 'vídeo',
}
export const fileKindWord = (name: string): string => FILE_KIND[/\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''] ?? 'arquivo'

// ---- the sections -----------------------------------------------------------------------------------------------------

export const SECTION_TITLE = { hold: 'O que impede', vision: 'Visão', needs: 'Precisa de você', deliv: 'Entregáveis', plan: 'Plano', yours: 'Suas tarefas', attachments: 'Anexos', workflow: 'Workflow', used: 'Recursos' } as const
export type SectionKey = 'hold' | 'vision' | 'needs' | 'deliv' | 'plan' | 'yours'

// ---- what the issue uses on the machine -------------------------------------------------------------------------------

/** The kinds the section "Recursos" has an icon for, as the icon's label; another kind is said by its own word. */
export const USED_KIND_NAME = { folder: 'Pasta', file: 'Arquivo', process: 'Processo', docker: 'Contêiner do Docker' } as const

/** The section "Recursos": its head, its rows (a folder is feminine, the other kinds masculine) and the line of what ended well. */
export const USED_VIEW = {
  inUse: (n: number): string => `${n} em uso`, leftBehind: (n: number): string => (n === 1 ? '1 deixado para trás' : `${n} deixados para trás`), allClean: 'tudo limpo',
  until: (words: string): string => `até ${words}`, untilEnd: (milestone: string): string => `até o fim de “${milestone}”`,
  /** A milestone that left the plan has no text any more. */
  servedUntil: (milestone?: string): string => (milestone === undefined ? 'servia até o fim de um marco' : `servia até o fim de “${milestone}”`),
  milestoneDone: 'O marco terminou.', milestoneGone: 'O marco saiu do plano.', told: (owner: string): string => `${owner} foi avisado para desfazer.`,
  leftFolder: 'Deixada para trás', leftOther: 'Deixado para trás',
  how: 'Como se desfaz:', undoFolder: 'apagar a pasta.', undoFile: 'apagar o arquivo.',
  clean: (n: number): string => (n === 1 ? '1 limpo' : `${n} limpos`), cleanLast: (n: number, last: string): string => (n === 1 ? `1 limpo: ${last}` : `${n} limpos, o último: ${last}`),
  older: (n: number): string => (n === 1 ? 'e mais 1, mais antigo' : `e mais ${n}, mais antigos`),
  undone: { folder: 'apagada', file: 'apagado', process: 'parado', docker: 'removido', other: 'desfeito' }, kept: 'guardado na issue', keptAs: 'guardado como anexo:',
  openFolder: 'Abrir a pasta', notOpened: (why: string): string => `Não consegui abrir a pasta: ${why}`,
} as const

/** The names said in the request to clean; the rest is counted. */
const ASKED_NAMES = 5
/** The window that answers when the person closes an issue with something still in use (close-refused.ts). */
export const USED_CLOSE = {
  title: (n: number): string => `Ainda não dá para fechar: ${USED_VIEW.inUse(n)}`, back: 'Voltar para a issue',
  open: (owner: string): string => `A issue continua aberta até ${owner} limpar o que abriu.`, stays: 'O que não sair pode ficar para trás, com o motivo escrito.',
  talk: 'Conversar sobre isso', ask: (owner: string): string => `Pedir a ${owner} que limpe`, sent: (owner: string): string => `Pedido enviado. Quando ${owner} limpar, feche de novo.`,
  clean: 'Tudo limpo. Já dá para fechar.', close: 'Fechar a issue',
  /** What goes written, not sent, to the conversation. */
  draft: 'Sobre o que falta limpar para fechar: ',
  /** With no name to call the owner by. */
  owner: 'o dono', noOwner: 'A issue está sem dono agora; escolha um dono e peça de novo.',
  /** The person's word to the owner; the tether adds the issue's address. */
  request: (names: readonly string[]): string => {
    const more = names.length - ASKED_NAMES
    return `Quero fechar esta issue, e ela ainda usa ${names.length} ${names.length === 1 ? 'coisa' : 'coisas'} nesta máquina: ${names.slice(0, ASKED_NAMES).join(', ')}${more > 0 ? ` e mais ${more}` : ''}. Limpe o que abriu; o que não sair, deixe para trás com o motivo escrito. Me avise quando terminar.`
  },
} as const

// ---- what impedes the issue -------------------------------------------------------------------------------------------

/** The section "O que impede" and what leads to it from the plan: the names of its lines, its buttons and the menu of the deadline. */
export const IMPEDE = {
  step: 'Segura o passo', stopped: 'Parou no passo', who: 'Quem resolve', until: 'Destrava quando', solved: 'Resolve-se quando', due: 'Rever até',
  /** The plan's words that lead to the block, and the block's that lead to the plan. */
  see: 'Ver o que impede', goStep: 'Ir ao passo no plano', stoppedHere: 'parou aqui',
  you: 'Você', withAnswer: 'com a resposta acima', nobody: 'Ninguém ainda: a issue está sem dono',
  undo: 'Desfazer', change: 'Mudar o prazo', ask: 'Rever até quando?', pick: 'Escolher dia e hora…', current: 'é o de agora',
  field: 'Novo prazo', save: 'Guardar', cancel: 'Cancelar', badDue: 'Escolha um dia e uma hora que ainda não passaram', farDue: 'Escolha um prazo de até 30 dias',
} as const

// ---- the vision -------------------------------------------------------------------------------------------------------

/** "1 tópico" / "5 tópicos" of the vision. */
export const topicCount = (n: number): string => `${n} ${n === 1 ? 'tópico' : 'tópicos'}`
/** "1 sem entrega": the topics no deliverable serves. */
export const withoutDelivery = (n: number): string => `${n} sem entrega`
/** What one topic says of its deliverables: "2 entregas", "sem entrega". */
export const topicDeliveries = (n: number): string => (n === 0 ? 'sem entrega' : `${n} ${n === 1 ? 'entrega' : 'entregas'}`)
/** "1 fora da visão": the deliverables that serve no topic. */
export const outsideCount = (n: number): string => `${n} fora da visão`
/** The same, under the deliverable itself. */
export const OUTSIDE_VISION = 'fora dos tópicos da visão'
/** "Tópico 3": a topic by its number; with none, the kind. */
export const topicLabel = (n?: string): string => (n === undefined ? 'Tópico' : `Tópico ${n}`)
/** The state of the section when it is not being read: no vision yet, taken away by an agent, being written, being written and folded. */
export const VISION_STATE = { none: 'ainda não escrita', gone: 'tirada', editing: 'editando', open: 'edição aberta, ainda não salva' } as const
/** The ways into its writing. */
export const VISION_ACT = { write: 'Escrever a visão', edit: 'Editar a visão' } as const
/** A vision an agent changed, until its owner says it was seen: the sign on the folded section, the gestures and the marks of before. */
export const VISION_CHANGE = {
  sign: 'mudou', seen: 'Entendi', restore: 'Voltar como estava', show: 'Ver o antes', hide: 'Esconder o antes', was: 'antes: ', added: 'novo', gone: 'saiu',
} as const

// ---- a new issue ------------------------------------------------------------------------------------------------------

/** The dialog "Nova issue": its fields, its low lines (with the title and the empty text of each line's picker) and its foot. */
export const NEW_ISSUE = {
  name: `Nova ${ISSUE_WORD.one}`,
  /** The ways in: the `+` and an agent's tab, the `+` with a text, a channel's ⋯. */
  row: `Nova ${ISSUE_WORD.one}…`, rowTitled: (title: string): string => `Criar ${ISSUE_WORD.one}: ${title}`, rowInChannel: `Nova ${ISSUE_WORD.one} neste canal…`,
  rowHint: 'você diz sobre o que é; o dono é o agente ao lado, se houver', rowTitledHint: 'com este título; o dono é o agente ao lado, se houver',
  title: 'Sobre o que é?', titleHint: 'Ex.: a lista de guias some no tema claro', noTitle: 'Diga sobre o que é',
  vision: 'A visão, se quiser',
  ask: (owner: string): string => `Pedir um rascunho a ${owner}`,
  /** `written`: something is in the fields of the vision, and goes with the issue. */
  askNote: (written: boolean): string => `Ao criar, abro a conversa com o pedido escrito. Você lê e envia.${written ? ' O que você escreveu da visão vai junto.' : ''}`,
  nobody: 'Ninguém', none: 'Nenhum', search: 'Procurar', other: 'Outro…',
  lines: {
    owner: { label: 'Dono', hint: 'Quem dirige e cuida dela', pick: 'Dono: quem dirige e cuida dela', empty: 'Nenhum agente com esse nome.' },
    to: { label: 'Para quem', hint: 'Quem recebe e dá o aval. Se você não escolher, é você.', pick: 'Para quem: quem recebe e dá o aval', empty: 'Nenhum agente com esse nome.' },
    channel: { label: 'Canal, se quiser', hint: '', pick: 'Canal, se quiser', empty: 'Nenhum canal aberto com esse nome.' },
    workflow: { label: 'Workflow, se quiser', hint: '', pick: 'Workflow, se quiser', empty: 'Nenhum workflow com esse nome.' },
  },
  /** Under the lines, when a channel is chosen. */
  inChannel: (name: string): string => `Nasce ligada a #${name}.`,
  cancel: 'Cancelar', create: `Criar ${ISSUE_WORD.one}`, creating: 'Criando…',
} as const

// ---- the properties --------------------------------------------------------------------------------------------------

/** The names of the issue's properties (the model's keys on the left; `openedBy` is `opened-by` in the file). */
export const PROP_LABEL = {
  state: 'momento', owner: 'dono', to: 'para', channel: 'canal', openedBy: 'aberta por', tags: 'etiquetas', opened: 'aberta em', changed: 'mudou em',
  priority: 'prioridade', desk: 'mesa', dependsOn: 'depende de', workflow: 'workflow',
} as const

/** The word "tag" ("etiqueta"): [one, many]. */
export const TAG_WORD = { one: 'etiqueta', many: 'etiquetas' } as const

// ---- counts -----------------------------------------------------------------------------------------------------------

/** "1 marco" / "3 marcos". */
export const milestoneCount = (n: number): string => `${n} ${n === 1 ? 'marco' : 'marcos'}`

// ---- the tether's lines in the channel about what the person did ------------------------------------------------------

/** What the person's act on an issue tied to a channel is called in the line the tether says there ("Guga fechou a #12"). */
export const PERSON_DID = {
  close: 'fechou', reopen: 'reabriu', suspend: 'suspendeu', hibernate: 'hibernou', resume: 'retomou',
  approve: 'aprovou', return: 'devolveu', resolve: 'resolveu', attach: 'anexou', workflow: 'mudou o workflow', apply: 'aplicou o workflow',
} as const

/** A text in the typographic quotes the channel's lines use. */
export const lineQuote = (s: string): string => `“${s}”`

/** "3 entregas" of one act of approving (the person approved them at once). */
export const approvedMany = (n: number): string => `${n} entregas`
/** "8 issues deste canal": the pause of a filter that took many issues of one channel. */
export const channelIssues = (n: number): string => `${n} ${ISSUE_WORD.many} deste canal`
