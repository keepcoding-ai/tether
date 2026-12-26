// What the screen says while the issues go to the folder that travels between the person's machines, and after: the band of the pad, the
// place and the words of each text that looks like a secret, and the summary of the end. Pure: no DOM, no clock (`now` comes in). The
// shapes are the daemon's (daemon/travel.ts), types only. No finding ever carries its text, and nothing here asks for it.
import type { FindingView, LeftView, MigrationEvent, MigrationState, StopView } from '../daemon/travel.ts'
import { TRAVEL_TITLE } from '../../sync/manifest.ts'
import { dueWords } from '../hold-view.ts'
import { ITEM_ID_RE } from '../rules.ts'
import { issueCount, issueNo } from '../words.ts'
import { plural } from './view-rules.ts'

export const TRAVEL = {
  /** The row of the ⋯, and what the trail of the pad says. */
  menu: 'Como as issues viajam…', crumb: 'como as issues viajam',
  safe: 'Nada se perde: o original fica inteiro nesta máquina.',
  moving: 'As suas issues estão sendo levadas para a pasta que viaja entre as suas máquinas.',
  opening: 'Abrindo as issues…',
  answer: 'Responder', review: 'Ver e levar', go: 'Levar agora', see: 'Ver o que aconteceu', summary: 'Ver o resumo', dismiss: 'Dispensar o aviso',
  hide: 'Tirar do que viaja', allow: 'Não é segredo, levar',
  hideAll: 'Tirar todos desta issue', allowAll: 'Nenhum é segredo, levar todos',
  hideAllFlow: 'Tirar todos deste workflow',
  hidden: 'Fica só nesta máquina', allowed: 'Vai viajar',
  open: 'Abrir no lugar',
  looked: 'O tether procurou chaves, tokens e endereços com senha nos textos das suas issues. Diga, de cada um, se ele viaja.',
  mayMiss: 'Uma senha escrita com palavras comuns pode não ser reconhecida. Se você lembra de alguma, tire-a da issue antes de responder.',
  hideMeans: '“Tirar do que viaja” põe um aviso no lugar do texto, em todas as máquinas. O texto inteiro fica no original, nesta máquina.',
  oneWay: 'Com “Levar agora”, as issues são levadas e passam a viver na pasta que viaja. Essa ida não tem volta; o original continua inteiro nesta máquina.',
  rest: 'As outras issues já viajam. Só as que estão aqui esperam a sua resposta.',
  restGo: 'As outras issues já viajam. As que estão aqui são levadas como você respondeu.',
  untilGo: 'Você pode mudar qualquer resposta até levar.',
  over: 'As suas issues viajam entre as suas máquinas',
  overNow: 'Elas vivem agora na pasta que viaja: o que você fizer aqui aparece nas outras máquinas. O original continua inteiro nesta máquina, como estava.',
  off: `A configuração “${TRAVEL_TITLE}” está desligada. As issues já levadas continuam na pasta que viaja, onde está tudo o que foi feito desde então.`,
  today: 'As suas issues seguem como sempre nesta máquina.',
  /** An issue's tab or a workflow's list that cannot be read meanwhile. */
  tab: 'As suas issues estão sendo levadas e ainda não abriram. Nada se perdeu.',
  tabNext: 'O que falta aparece aqui sozinho quando elas abrirem.',
} as const

/** The code the daemon refuses with while no issue can be read. */
export const MOVING = 'moving'

// ---- how far it is -----------------------------------------------------------------------------

const STEP: Readonly<Record<NonNullable<MigrationEvent['phase']>, string>> = {
  gate: 'Conferindo', inventory: 'Contando as issues', build: 'Copiando', compare: 'Conferindo a cópia', scan: 'Procurando segredos',
  carry: 'Levando', records: 'Terminando de levar', mark: 'Terminando', late: 'Conferindo', done: 'Terminando',
}
/** Steps of every start, even with nothing to carry: they are over in a moment, and no band blinks for them. */
const QUIET: ReadonlySet<string | undefined> = new Set([undefined, 'gate', 'late', 'done'])

export interface Far { text: string; /** 0 to 1; absent, there is nothing to count yet. */ part?: number }
/** "Copiando: 12 de 80". Each step counts from zero. */
export function farOf(e: Pick<MigrationEvent, 'phase' | 'done' | 'total'>): Far {
  const step = e.phase ? STEP[e.phase] : STEP.gate
  if (e.done === undefined || !e.total) return { text: step }
  const done = Math.min(e.done, e.total)
  return { text: `${step}: ${done} de ${e.total}`, part: done / e.total }
}

/** Why it stopped. The daemon's words, but for the one that names the machinery (and may carry an error of the system). */
export const whyStopped = (s: Pick<StopView, 'code' | 'words'>): string => (s.code === 'record' ? 'não consegui abrir as issues' : s.words)
/** When it goes on by itself: "hoje, 14:20", or the next start. A time that passed is now. */
export function againWords(s: Pick<StopView, 'next'>, now: number): string {
  if (s.next === undefined) return 'O tether tenta de novo no próximo início.'
  const { text, late } = dueWords(s.next, now)
  return late ? 'O tether tenta de novo agora.' : `O tether tenta de novo sozinho: ${text}.`
}

export type BandKind = 'moving' | 'stopped' | 'findings' | 'over'
export interface Band {
  kind: BandKind
  title: string
  lines: string[]
  far?: Far
  /** The button that opens the view. */
  go?: string
  /** It may be sent away; the others go with what they tell. */
  dismiss?: true
}

/**
 * The band of the pad, or none: with the setting off and never used, and once all is well and seen. `loaded`: there is a list on
 * screen; without one the same words stand in its place (`emptyOf`).
 */
export function bandOf(e: MigrationEvent | undefined, o: { now: number; seen: boolean }): Band | undefined {
  if (!e) return undefined
  if (e.moving) return QUIET.has(e.phase) ? undefined : { kind: 'moving', title: TRAVEL.moving, lines: [TRAVEL.safe], far: farOf(e) }
  if (e.waiting > 0) {
    return {
      kind: 'findings', go: TRAVEL.answer,
      title: `${plural(e.waiting, 'texto parece um segredo', 'textos parecem segredos')} e ${e.waiting === 1 ? 'espera' : 'esperam'} você`,
      lines: [e.record === 'new' ? TRAVEL.rest : 'As issues só são levadas depois das suas respostas. Até lá, tudo segue como sempre.'],
    }
  }
  if (e.ready) return { kind: 'findings', go: TRAVEL.review, title: 'Tudo respondido: falta levar', lines: [e.record === 'new' ? TRAVEL.restGo : 'As issues só são levadas quando você mandar. Até lá, tudo segue como sempre.'] }
  if (e.record === 'none') return { kind: 'stopped', ...noneWords(e, o.now) }
  if (e.stopped && e.stopped.code !== 'findings') {
    return { kind: 'stopped', title: `As issues ainda não foram levadas: ${whyStopped(e.stopped)}`, lines: [e.record === 'today' ? TRAVEL.today : TRAVEL.safe, againWords(e.stopped, o.now)] }
  }
  return e.record === 'new' && !o.seen ? { kind: 'over', title: `${TRAVEL.over}.`, lines: [], go: TRAVEL.summary, dismiss: true } : undefined
}

const noneWords = (e: MigrationEvent, now: number): { title: string; lines: string[] } => ({
  title: `A ida das issues parou no meio${e.stopped ? `: ${whyStopped(e.stopped)}` : ''}`,
  lines: ['Nada se perdeu. As issues voltam a aparecer quando ela terminar.', againWords(e.stopped ?? {}, now)],
})

/** What stands in the place of a list that was never read, while no issue can be: the state, never an error. */
export function emptyOf(e: MigrationEvent | undefined, now: number): { title: string; lines: string[]; far?: Far } | undefined {
  if (!e || (e.record !== 'none' && !e.moving)) return undefined
  if (!e.moving) return noneWords(e, now)
  return QUIET.has(e.phase) ? { title: TRAVEL.opening, lines: [] } : { title: TRAVEL.moving, lines: [TRAVEL.safe], far: farOf(e) }
}

/** There are texts to answer, or answered and not taken yet. */
export const hasAnswers = (e: MigrationEvent): boolean => e.waiting > 0 || e.ready === true
/** There is something to open from the ⋯. */
export const hasView = (e: MigrationEvent | undefined): boolean => e !== undefined && (e.record === 'new' || hasAnswers(e))

// ---- where a text is ---------------------------------------------------------------------------

const ITEM: Readonly<Record<string, string>> = { q: 'Pergunta', p: 'Passo', y: 'Item seu', d: 'Entrega', dev: 'Desvio', u: 'Coisa em uso' }
const SOME = 'um texto'
/** By what the item is, then for all; `N` is the position in a list, counted from one. */
const FIELD: Readonly<Record<string, string>> = {
  'q.text': 'a pergunta', 'q.detail': 'o detalhe', 'q.suggestion': 'a sugestão', 'q.options[]': 'a opção N', 'q.answer': 'a resposta',
  'd.text': 'o nome', 'd.description': 'a descrição', 'd.passlist[].text': 'a conferência N', 'd.note': 'a nota', 'd.file': 'o nome do arquivo',
  'p.hold.reason': 'o motivo do impedimento', 'p.hold.plan': 'como sair do impedimento', 'p.why': 'o motivo',
  'u.left': 'por que ficou', 'dev.text': 'o que foi feito diferente',
  'bloco.text': 'o trecho escrito no item', 'bloco.kept': 'um bloco que foi tirado', 'f.bloco.kept': 'um bloco que foi tirado', text: 'o texto', why: 'o motivo',
  'registro.title': 'Título', 'estado.closedNote': 'O que se disse ao encerrar', 'estado.pause.reason': 'Motivo da pausa', 'estado.pause.back.phrase': 'Quando volta da pausa',
  'lugar.channelName': 'Nome do canal', 'lugar.deskName': 'Nome da mesa', 'etiquetas.tags[]': 'Etiqueta N',
  'visao.text': 'Visão', 'visao.visionChange.before': 'Visão de antes', 'visao.visionChange.why': 'Motivo da mudança da visão',
  'descricao.before': 'Descrição', 'descricao.after': 'Descrição', 'regras.rules[].text': 'Regra N', 'regras.wf.base[]': 'Regra N do workflow de onde veio',
  'atividade[].text': 'Histórico, linha N',
  'w.name': 'Nome', 'w.line': 'Para que serve', 'w.rules[]': 'Regra N', 'f.name': 'o nome do arquivo', 'f.arquivo': 'dentro do arquivo',
}
const letters = (item: string): string => /^[a-z]+(?=\d)/.exec(item)?.[0] ?? ''
const upper = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1)

/** "Pergunta q4, a resposta": the place in her words. A field this table does not know is "um texto", never its name in the file. */
export function placeWords(f: Pick<FindingView, 'workflow' | 'item' | 'field' | 'file'>): string {
  const n = /\[(\d+)\]/.exec(f.field)
  // The lines of the history are counted from one in the field itself.
  const at = n ? Number(n[1]) + (f.field.startsWith('atividade') ? 0 : 1) : 0
  // A block that was taken out before has a mark of its own in the middle.
  const key = f.field.replace(/\[\d+\]/g, '[]').replace(/^bloco\.[^.]+\.text$/, 'bloco.kept')
  const say = (...keys: string[]): string => (keys.map((k) => FIELD[k]).find((w) => w !== undefined) ?? SOME).replace('N', String(at))
  if (f.item === undefined) return upper(say(f.workflow === undefined ? key : `w.${key}`))
  if (f.item.startsWith('f-')) return `${f.file === undefined ? 'Um anexo' : `Anexo “${f.file}”`}, ${say(`f.${key}`)}`
  const kind = letters(f.item)
  return `${ITEM[kind] ?? 'Item'} ${f.item}, ${say(`${kind}.${key}`, key)}`
}

/** The item of the link that opens the issue at that place; undefined: the issue has no row for it, and opens at its start. */
export function linkItem(f: Pick<FindingView, 'item' | 'file'>): string | undefined {
  if (f.item?.startsWith('f-')) return f.file === undefined ? undefined : `file:${f.file}`
  return f.item !== undefined && ITEM_ID_RE.test(f.item) && /^[qpyd]\d/.test(f.item) ? f.item : undefined
}

// ---- the list ----------------------------------------------------------------------------------

export interface FindingGroup {
  /** The id of the issue or of the workflow. */
  id: string
  kind: 'issue' | 'workflow'
  number: number | undefined
  items: FindingView[]
  answered: number
  /** The title is itself one of the texts: it is not shown. */
  secretTitle: boolean
}

/** By issue, in number order, the shared workflows last; an answer moves nothing. */
export function groupsOf(list: readonly FindingView[]): FindingGroup[] {
  const by = new Map<string, FindingGroup>()
  for (const f of list) {
    const id = f.workflow ?? f.issue ?? ''
    let g = by.get(id)
    if (!g) by.set(id, g = { id, kind: f.workflow === undefined ? 'issue' : 'workflow', number: f.number, items: [], answered: 0, secretTitle: false })
    g.items.push(f)
    if (f.answer) g.answered++
    if (f.item === undefined && f.field === (f.workflow === undefined ? 'registro.title' : 'name')) g.secretTitle = true
  }
  const rank = (g: FindingGroup): number => (g.kind === 'workflow' ? Infinity : g.number ?? Number.MAX_SAFE_INTEGER)
  return [...by.values()].sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)))
}

/** The number (or what it is) and the title, apart; `title` undefined: not read yet. */
export function groupName(g: Pick<FindingGroup, 'kind' | 'number' | 'secretTitle'>, title: string | undefined): { no: string; title: string } {
  const no = g.kind === 'workflow' ? 'Workflow' : g.number === undefined ? 'Issue' : issueNo(g.number)
  return { no, title: g.secretTitle ? '(o nome é um dos textos abaixo)' : title ?? '' }
}
export const groupCount = (g: Pick<FindingGroup, 'items' | 'answered'>): string =>
  g.answered === 0 ? plural(g.items.length, 'texto', 'textos') : g.answered === g.items.length ? (g.answered === 1 ? 'respondido' : `${g.answered} respondidos`) : `${g.answered} de ${plural(g.items.length, 'respondido', 'respondidos')}`

/** What is left to answer. */
export function leftToAnswer(list: readonly Pick<FindingView, 'answer'>[]): string {
  const n = list.filter((f) => !f.answer).length
  return `${n === 0 ? 'Tudo respondido.' : n === 1 ? 'Falta 1 resposta.' : `Faltam ${n} respostas.`} ${TRAVEL.untilGo}`
}
export const unreadWords = (n: number): string => (n === 1
  ? 'Há 1 anexo que não é texto: ninguém olhou dentro dele, e ele viaja como está.'
  : `Há ${n} anexos que não são texto: ninguém olhou dentro deles, e eles viajam como estão.`)

// ---- the summary -------------------------------------------------------------------------------

export interface CountRow { label: string; old: number; new: number | undefined }
export function countRows(c: NonNullable<MigrationState['counts']>): CountRow[] {
  return ([['Issues', 'issues'], ['Itens', 'items'], ['Anexos', 'attachments'], ['Workflows', 'workflows']] as const).map(([label, k]) => ({ label, old: c.old[k], new: c.new?.[k] }))
}

/** Reasons whose daemon words name the machinery; the others are said as they come. */
const LEFT_SAID: Partial<Record<LeftView['reason'], string>> = { 'old-block': 'é o trecho de um anexo que não existe mais, e ficou no original' }
export interface LeftGroup { words: string; names: string[] }
/** What stayed, together by the reason: "#12, anexo.zip". */
export function leftGroups(left: readonly LeftView[]): LeftGroup[] {
  const by = new Map<string, LeftGroup>()
  for (const l of left) {
    const words = LEFT_SAID[l.reason] ?? l.words
    let g = by.get(l.reason)
    if (!g) by.set(l.reason, g = { words, names: [] })
    g.names.push(leftName(l))
  }
  return [...by.values()]
}
function leftName(l: LeftView): string {
  const issue = l.issue === undefined ? undefined : l.number === undefined ? 'uma issue' : issueNo(l.number)
  // Of what she hid, the name is the place, as in the finding: the item and the field, or the field alone.
  const name = l.name === undefined ? undefined : l.reason === 'hidden' ? hiddenPlace(l.name) : l.name === 'activity.jsonl' ? 'o histórico' : l.name
  return [issue, name].filter((x) => x !== undefined).join(', ') || 'algo sem nome'
}
function hiddenPlace(name: string): string {
  const [first, ...rest] = name.split(' ')
  return rest.length > 0 ? placeWords({ item: first!, field: rest.join(' ') }) : placeWords({ field: first! })
}

/** "101 a 200, 301 a 400": each block is a hundred numbers. */
export const takenWords = (blocks: readonly number[]): string => blocks.map((b) => `${(b - 1) * 100 + 1} a ${b * 100}`).join(', ')

/** What an older tether wrote in the original after the issues left it; undefined: nothing. */
export function lateWords(late: MigrationState['late']): string | undefined {
  if (!late) return undefined
  const parts = [
    ...(late.entered.length > 0 ? [`${issueCount(late.entered.length)} ${late.entered.length === 1 ? 'nova entrou' : 'novas entraram'}`] : []),
    ...(late.changed.length > 0 ? [`${issueCount(late.changed.length)} ${late.changed.length === 1 ? 'mudou' : 'mudaram'}`] : []),
    ...(late.choices > 0 ? [`${plural(late.choices, 'parte tem', 'partes têm')} duas versões, para você escolher na própria issue`] : []),
  ]
  return parts.length === 0 ? undefined : `${upper(parts.join('; '))}.`
}
