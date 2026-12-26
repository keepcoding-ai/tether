// What a part of an issue says, in the person's words, field by field: what the choice between two versions of it shows her. A table
// for each kind of part; each line takes the keys it speaks for, so a key no line speaks for still shows (`rest`), by its own name,
// and no difference is ever left out. Pure.
import { same } from '../../app/shared/records/json.ts'
import { idOfPath, inOrder, PEOPLE, PLACE, RECORD, RULES, STATE, TAGS, TEXT, VISION, NUMBER } from './parts-rules.ts'
import { holdWords, whenWords } from './hold-view.ts'
import { isDeskRoom, roomWord } from './room-ref.ts'
import { backWords } from './rules.ts'
import type { DeliverableState, Hold, Pause, PauseKind, PlanState, UsedState } from './schema.ts'
import { asList } from './wf-origin.ts'
import { checkState, DELIVERABLE_STATE_NAME, issueNo, PAUSE_NAME, QUESTION_STATE, STATE_WORD, usedKind, usedState, YOURS_STATE } from './words.ts'
import { readWhy } from './vision-rules.ts'

export type Part = Readonly<Record<string, unknown>>

/** What a conflict is about. `workflow`: the rules the issue follows are `rules`; this is a workflow shared by several issues. */
export type ConflictKind =
  | 'question' | 'step' | 'deliverable' | 'yours' | 'rules' | 'deviation' | 'title' | 'vision' | 'description' | 'state' | 'people' | 'place' | 'tags' | 'block'
  | 'attachment' | 'used' | 'number' | 'workflow' | 'other'

/** What the words need of the issue around the part. */
export interface Around {
  /** The text of an item, by its id. */
  textOf(id: string): string | undefined
  /** The name of an attachment, by its id. */
  fileOf(id: string): string | undefined
  /** The number of another issue. */
  numberOf(id: string): number | undefined
  /** The parts in the folder, and the parent each step of the plan shows under. */
  raw: ReadonlyMap<string, Part>
  parents: ReadonlyMap<string, string | undefined>
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const obj = (v: unknown): Part => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Part : {})
/** A moment; `fine` with its seconds, for two that are the same to the minute. */
const when = (v: unknown, fine: boolean): string => {
  const at = str(v)
  if (at === undefined || Number.isNaN(Date.parse(at))) return 'data desconhecida'
  return fine ? `${whenWords(at)}:${(new Date(at).getSeconds() + new Date(at).getMilliseconds() / 1000).toFixed(3).padStart(6, '0').replace('.', ',')}` : whenWords(at)
}
const name = (shown: unknown, id: unknown, fine: boolean): string => {
  const [n, i] = [str(shown), str(id)]
  return n === undefined ? i ?? 'alguém' : fine && i !== undefined && i !== n ? `${n} (${i})` : n
}
const lines = (items: readonly string[]): string | undefined => (items.length > 0 ? items.join('\n') : undefined)

/** One thing a part says. `quiet`: who and when of the rest, shown only when nothing else differs. `fine`: say also what is left out when the words are enough. */
interface Line {
  label: string
  keys: readonly string[]
  quiet?: true
  /** Said when there is nothing. */
  none?: string
  say(part: Part, around: Around, fine: boolean): string | undefined
}
const text = (label: string, key: string, none?: string): Line => ({ label, keys: [key], ...(none === undefined ? {} : { none }), say: (p) => str(p[key]) })
const signed = (label: string, at: string, by: string, byName: string): Line =>
  ({ label, keys: [at, by, byName], quiet: true, say: (p, _a, fine) => (p[at] === undefined && p[by] === undefined ? undefined : `${name(p[byName], p[by], fine)}, em ${when(p[at], fine)}`) })
const WRITTEN = signed('Escrita por', 'at', 'by', 'byName')
const WHY = text('Motivo', 'why')

const named = (id: unknown, around: Around): string | undefined => { const i = str(id); const t = i === undefined ? undefined : around.textOf(i); return t === undefined ? i : `${i} "${t}"` }

/** Where a step is in the plan as the folder has it, by its parent and its key: "no primeiro nível, depois de p1 "A"". */
export function placeWords(id: string, part: Part, around: Around): string {
  const parent = str(part.parent)
  const under = parent !== undefined && around.parents.has(parent) ? parent : undefined
  const path = `partes/${id}.json`
  const raw = new Map([...around.raw, [path, part]])
  const siblings = [...around.parents].filter(([s, p]) => s !== id && p === under).map(([s]) => s)
  const order = inOrder(raw)
  const prev = [...siblings, id].sort(order)
  const at = prev.indexOf(id)
  return `${under === undefined ? 'no primeiro nível' : `dentro de ${named(under, around)}`}, ${at === 0 ? 'em primeiro' : `depois de ${named(prev[at - 1], around)}`}`
}

function heldWords(value: unknown, around: Around, fine: boolean): string | undefined {
  const hold = obj(value) as Partial<Hold>
  if (hold.reason === undefined || hold.wait === undefined || hold.review === undefined) return undefined
  const plan = str(hold.plan)
  return `${holdWords(hold as Hold, { issue: around.numberOf, question: around.textOf })}${plan === undefined ? '' : `\nComo resolver: ${plan}`}${fine ? `\nEscrito por ${name(hold.byName, hold.by, true)}, em ${when(hold.at, true)}; de ${hold.every} em ${hold.every} minutos` : ''}`
}

function pauseWords(p: Pause, around: Around, fine: boolean): string {
  const back = backWords(p.back === undefined ? undefined : { ...p.back, ...(p.back.issue === undefined ? {} : { issue: String(around.numberOf(p.back.issue) || p.back.issue) }) })
  return `${PAUSE_NAME[p.kind as PauseKind] ?? 'pausada'} por ${name(p.byName, p.by, fine)}, em ${when(p.at, fine)}${p.reason ? `: ${p.reason}` : ''}${back ? `; ${back}` : ''}`
}

const state = <S extends string>(words: Readonly<Record<S, string>>): Line => ({ label: 'Situação', keys: ['state'], say: (p) => words[p.state as S] ?? str(p.state) })
const PERSON = (label: string, id: string, shown: string, none: string): Line => ({
  label, keys: [id, shown, `${id}Maquina`], none,
  // The same agent on two machines is two panes: which machine is a detail, said when it is all that differs.
  say: (p, _a, fine) => (p[id] === undefined ? undefined : `${name(p[shown], p[id], fine)}${fine && p[`${id}Maquina`] !== undefined ? `, na máquina ${String(p[`${id}Maquina`])}` : ''}`),
})

const ITEM_LINES = {
  question: [
    text('Pergunta', 'text'), text('Detalhe', 'detail'), WHY, text('Sugestão', 'suggestion'),
    { label: 'Opções', keys: ['options'], say: (p) => lines(list(p.options).map((o) => `- ${String(o)}`)) },
    { label: 'Resposta', keys: ['answer'], none: 'sem resposta', say: (p) => str(p.answer) },
    { label: 'Situação', keys: ['state'], say: (p) => (p.state === 'open' ? QUESTION_STATE.open : p.answer === undefined ? QUESTION_STATE.resolved : QUESTION_STATE.answered) },
    signed('Respondida por', 'resolvedAt', 'resolvedBy', 'resolvedByName'), WRITTEN,
  ],
  step: [
    text('Passo', 'text'), WHY, state<PlanState>(STATE_WORD),
    { label: 'O que impede', keys: ['hold'], none: 'nada', say: (p, a, fine) => heldWords(p.hold, a, fine) },
    { label: 'Lugar no plano', keys: ['parent', 'order'], say: (p, a) => placeWords(String(p.id), p, a) },
    { label: 'Refaz a entrega', keys: ['redo'], none: 'nenhuma', say: (p, a) => named(p.redo, a) }, WRITTEN,
  ],
  yours: [text('Tarefa', 'text'), WHY, { label: 'Situação', keys: ['done'], say: (p) => (p.done === true ? YOURS_STATE.done : YOURS_STATE.todo) }, WRITTEN],
  deliverable: [
    text('Entrega', 'text'), text('Descrição', 'description'),
    { label: 'Tópicos da visão e motivo', keys: ['why'], none: 'nenhum', say: (p) => { const { topics, reason } = readWhy(str(p.why)); return [topics.join(', '), reason].filter(Boolean).join(': ') || undefined } },
    { label: 'Verificações', keys: ['passlist'], none: 'nenhuma', say: (p, _a, fine) => lines(list(p.passlist).map((c) => {
      const passed = obj(c).passed
      return `- ${String(obj(c).text)} (${checkState(passed !== undefined)}${fine && passed !== undefined ? `, por ${name(obj(passed).byName, obj(passed).by, true)}, em ${when(obj(passed).at, true)}` : ''})${fine ? ` [${String(obj(c).id)}]` : ''}`
    })) },
    { label: 'Passo do plano', keys: ['milestone'], none: 'nenhum', say: (p, a) => named(p.milestone, a) },
    state<DeliverableState>(DELIVERABLE_STATE_NAME),
    { label: 'Rodada', keys: ['round'], say: (p) => (p.round === undefined ? undefined : `${String(p.round)}ª`) },
    { label: 'Arquivo para olhar', keys: ['file'], none: 'nenhum', say: (p, a) => { const f = str(p.file); return f === undefined ? undefined : a.fileOf(f) ?? f } },
    text('O que falta', 'note', 'nada escrito'),
    signed('Entregue por', 'deliveredAt', 'deliveredBy', 'deliveredByName'), signed('Decidida por', 'decidedAt', 'decidedBy', 'decidedByName'), WRITTEN,
  ],
  deviation: [text('O que foi feito diferente', 'text'), WHY, { label: 'Regra', keys: ['rule'], none: 'nenhuma', say: (p, a) => named(p.rule, a) }, WRITTEN],
  used: [
    text('O que é', 'text'), WHY, { label: 'Tipo', keys: ['kind'], say: (p) => { const k = str(p.kind); return k && usedKind(k) } },
    { label: 'Serve até', keys: ['until'], say: (p, a) => str(obj(p.until).words) ?? named(obj(p.until).milestone, a) },
    { label: 'Situação', keys: ['state'], say: (p) => usedState(p.state as UsedState) ?? str(p.state) }, text('Por que ficou', 'left'),
    { label: 'Anexo', keys: ['file'], none: 'nenhum', say: (p, a) => { const f = str(p.file); return f === undefined ? undefined : a.fileOf(f) ?? f } },
    signed('Encerrada por', 'endedAt', 'endedBy', 'endedByName'), WRITTEN,
  ],
} satisfies Record<string, readonly Line[]>

const ISSUE_LINES: Readonly<Record<string, readonly Line[]>> = {
  [RECORD]: [text('Título', 'title'), { label: 'Aberta por', keys: ['created', 'openedBy', 'openedByName'], quiet: true, say: (p, _a, fine) => `${name(p.openedByName, p.openedBy, fine)}, em ${when(p.created, fine)}` }],
  [VISION]: [
    { label: 'Visão', keys: ['text'], none: 'sem visão', say: (p) => visionBody(str(p.text) ?? '') || undefined },
    { label: 'Mudança que você ainda não tinha visto', keys: ['visionChange'], none: 'nenhuma', say: (p, _a, fine) => (p.visionChange === undefined ? undefined : `${name(obj(p.visionChange).byName, obj(p.visionChange).by, fine)}, em ${when(obj(p.visionChange).at, fine)}: ${String(obj(p.visionChange).why)}`) },
  ],
  [STATE]: [
    { label: 'Situação', keys: ['closedAt', 'closedBy', 'closedByName', 'closedNote', 'pause'], say: (p, a, fine) => {
      const said = [...p.closedAt === undefined ? [] : [`encerrada por ${name(p.closedByName, p.closedBy, fine)}, em ${when(p.closedAt, fine)}${str(p.closedNote) ? `: ${String(p.closedNote)}` : ''}`], ...p.pause === undefined ? [] : [pauseWords(p.pause as Pause, a, fine)]]
      return said.length > 0 ? said.join('; ') : 'aberta'
    } },
    { label: 'Começo', keys: ['started'], none: 'ainda não começou', say: (p, _a, fine) => (p.started === false ? 'voltou a planejar' : p.started === undefined ? undefined : `em ${when(p.started, fine)}`) },
  ],
  [PEOPLE]: [PERSON('Dono', 'owner', 'ownerName', 'ninguém'), PERSON('Para quem é', 'to', 'toName', 'ninguém')],
  [PLACE]: [
    { label: 'Canal', keys: ['channel', 'channelName'], none: 'nenhum', say: (p, _a, fine) => (p.channel === undefined ? undefined : isDeskRoom(String(p.channel)) ? roomWord(String(p.channel), str(p.channelName)) : `#${name(p.channelName, p.channel, fine)}`) },
    { label: 'Mesa', keys: ['deskName', 'desk'], none: 'nenhuma', say: (p) => str(p.deskName) },
    { label: 'No canal desde', keys: ['channelAt'], quiet: true, none: 'sem data', say: (p, _a, fine) => (p.channelAt === undefined ? undefined : when(p.channelAt, fine)) },
  ],
  [TAGS]: [{ label: 'Etiquetas', keys: ['tags'], none: 'nenhuma', say: (p) => list(p.tags).join(', ') || undefined }],
  [RULES]: [
    { label: 'Regras', keys: ['rules'], none: 'nenhuma', say: (p, _a, fine) => lines(list(p.rules).map((r) => `- ${String(obj(r).text)}${str(obj(r).why) ? ` (${String(obj(r).why)})` : ''}${fine ? ` [${String(obj(r).id)}, de ${name(obj(r).byName, obj(r).by, true)}, em ${when(obj(r).at, true)}, mudada em ${when(obj(r).updated, true)}]` : ''}`)) },
    { label: 'De onde vieram', keys: ['wf'], none: 'escritas aqui', say: (p, _a, fine) => {
      const wf = obj(p.wf)
      const from = asList((wf.fromName ?? wf.from) as string | string[] | undefined).join(', ')
      return p.wf === undefined ? undefined : `${from ? `do workflow ${from}` : 'escritas aqui'}${fine ? ` (por ${name(wf.by, undefined, true)}, em ${when(wf.at, true)}; o modelo tinha: ${list(wf.base).join('; ') || 'nada'})` : ''}`
    } },
  ],
  [NUMBER]: [{ label: 'Número', keys: ['number'], say: (p) => (typeof p.number === 'number' ? issueNo(p.number) : undefined) }],
}
const BLOCK_LINES: readonly Line[] = [text('Bloco', 'text')]
const FILE_LINES: readonly Line[] = [
  text('Nome', 'name'), text('Marca', 'mark', 'nenhuma'), { label: 'Arquivo', keys: ['file', 'sha256', 'size', 'only', 'hidden'], say: (p) => (p.size === undefined ? str(p.file) : `${String(p.file)}, ${String(p.size)} bytes${p.only === undefined ? '' : p.hidden === true ? ', só na máquina onde estava, porque parecia ter um segredo' : ', só na máquina onde foi anexado'}`) },
  { ...WRITTEN, label: 'Anexado por' },
]

/** A shared workflow (daemon/synced/workflows.ts): a file of its own, no part of an issue. */
const WORKFLOW_FILE = /^workflows\/[^/]+\.json$/
const WORKFLOW_LINES: readonly Line[] = [
  text('Nome', 'name'), text('Para que serve', 'line'), { label: 'Regras', keys: ['rules'], none: 'nenhuma', say: (p) => lines(list(p.rules).map((r) => `- ${String(r)}`)) },
]

/** The title of the vision is not part of what she wrote. */
export const visionBody = (block: string): string => block.replace(/^\s*##[^\n]*(?:\n|$)/, '').trim()

/** What the parts carry for the format and not for a person: never a difference to choose by. `removed` is told apart. */
const FORMAT: ReadonlySet<string> = new Set(['v', 'id', 'updated', 'updatedBy', 'updatedByName', 'gone', 'piso', 'block', 'removed', 'updatedIn', 'antes'])

/** `f`: the words of a removal agree with it. */
interface Kind { kind: ConflictKind; item?: string; label: string; gender: 'f' | 'm'; lines: readonly Line[] }
const ITEMS: Readonly<Record<string, { kind: keyof typeof ITEM_LINES; label: string; gender: 'f' | 'm' }>> = {
  q: { kind: 'question', label: 'A pergunta', gender: 'f' }, p: { kind: 'step', label: 'O passo', gender: 'm' }, d: { kind: 'deliverable', label: 'A entrega', gender: 'f' },
  y: { kind: 'yours', label: 'A tarefa', gender: 'f' }, dev: { kind: 'deviation', label: 'O desvio', gender: 'm' }, u: { kind: 'used', label: 'A coisa em uso', gender: 'f' },
}
const WHOLES: Readonly<Record<string, { kind: ConflictKind; label: string; gender: 'f' | 'm' }>> = {
  [RECORD]: { kind: 'title', label: 'O título', gender: 'm' }, [VISION]: { kind: 'vision', label: 'A visão', gender: 'f' }, [TEXT]: { kind: 'description', label: 'A descrição', gender: 'f' },
  [STATE]: { kind: 'state', label: 'A situação da issue', gender: 'f' }, [PEOPLE]: { kind: 'people', label: 'O dono e para quem é', gender: 'm' }, [PLACE]: { kind: 'place', label: 'O canal e a mesa', gender: 'm' },
  [TAGS]: { kind: 'tags', label: 'As etiquetas', gender: 'f' }, [RULES]: { kind: 'rules', label: 'As regras do workflow', gender: 'f' }, [NUMBER]: { kind: 'number', label: 'O número', gender: 'm' },
}

/** What a part is to the person. */
export function kindOfPart(path: string, around: Pick<Around, 'fileOf'>): Kind {
  const whole = WHOLES[path]
  if (whole) return { ...whole, lines: ISSUE_LINES[path] ?? [] }
  if (WORKFLOW_FILE.test(path)) return { kind: 'workflow', label: 'O workflow', gender: 'm', lines: WORKFLOW_LINES }
  const id = idOfPath(path)
  const file = id?.startsWith('f-') ? around.fileOf(id.slice(2)) ?? 'sem nome' : undefined
  if (id !== undefined && path.startsWith('blocos/')) return { kind: 'block', ...(file === undefined ? { item: id } : {}), label: file === undefined ? `O bloco de ${id}` : `O bloco do anexo ${file}`, gender: 'm', lines: BLOCK_LINES }
  if (file !== undefined) return { kind: 'attachment', label: `O anexo ${file}`, gender: 'm', lines: FILE_LINES }
  const item = ITEMS[/^([a-z]+)\d/.exec(id ?? '')?.[1] ?? '']
  if (item) return { kind: item.kind, item: id!, label: `${item.label} ${id}`, gender: item.gender, lines: ITEM_LINES[item.kind] }
  return { kind: 'other', label: `O arquivo ${path}`, gender: 'm', lines: [] }
}

/** One thing that is not the same in the two versions, said in the person's words. */
export interface ConflictField { label: string; standing: string; written: string }
type Said = ConflictField & { quiet?: true }
const NOTHING = 'em branco'

/** The two pieces of the description around the vision, as one text: only the piece that differs, when it is one. */
export function descriptionTexts(a: Part, b: Part): { of: 'before' | 'after' | 'both'; texts: [string, string] } {
  const piece = (p: Part, key: string): string => (typeof p[key] === 'string' ? p[key] as string : '')
  if (piece(a, 'before') === piece(b, 'before')) return { of: 'after', texts: [piece(a, 'after'), piece(b, 'after')] }
  if (piece(a, 'after') === piece(b, 'after')) return { of: 'before', texts: [piece(a, 'before'), piece(b, 'before')] }
  const whole = (p: Part): string => [piece(p, 'before').trimEnd(), piece(p, 'after')].filter((t) => t.trim() !== '').join('\n\n')
  return { of: 'both', texts: [whole(a), whole(b)] }
}

/** Every difference between the version in the folder and the one that lost, the quiet ones too. */
export function differences(path: string, standing: Part, written: Part, around: Around): Said[] {
  const out: Said[] = []
  const told = new Set<string>(FORMAT)
  if (path === TEXT) {
    for (const key of ['before', 'after']) told.add(key)
    const { texts: [a, b] } = descriptionTexts(standing, written)
    if (a !== b) out.push({ label: 'Descrição', standing: a.trim() || NOTHING, written: b.trim() || NOTHING })
  }
  for (const line of kindOfPart(path, around).lines) {
    for (const key of line.keys) told.add(key)
    if (line.keys.every((key) => same(standing[key], written[key]))) continue
    const none = line.none ?? NOTHING
    const say = (fine: boolean): [string, string] => [line.say(standing, around, fine) ?? none, line.say(written, around, fine) ?? none]
    let [a, b] = say(false)
    // The same words: what differs is a detail, said only when it is all there is.
    const detail = a === b
    if (detail) [a, b] = say(true)
    if (a === b) {
      const raw = (p: Part): string => JSON.stringify(Object.fromEntries(line.keys.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])))
      ;[a, b] = [`${a}\n[como está no arquivo: ${raw(standing)}]`, `${b}\n[como está no arquivo: ${raw(written)}]`]
    }
    out.push({ label: line.label, standing: a, written: b, ...(line.quiet || detail ? { quiet: true } : {}) })
  }
  for (const key of new Set([...Object.keys(standing), ...Object.keys(written)])) {
    if (told.has(key) || same(standing[key], written[key])) continue
    const say = (v: unknown): string => (v === undefined ? NOTHING : typeof v === 'string' ? v : JSON.stringify(v))
    out.push({ label: `Outro dado (${key})`, standing: say(standing[key]), written: say(written[key]) })
  }
  return out
}

/** The keys a person or the format has a word for; any other was written by a tether that knows more than this one. */
export function knownKeys(path: string): ReadonlySet<string> {
  return new Set([...FORMAT, 'maquina', 'order', ...(path === TEXT ? ['before', 'after'] : []), ...kindOfPart(path, { fileOf: () => undefined }).lines.flatMap((l) => l.keys)])
}
