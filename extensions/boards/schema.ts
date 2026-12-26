// The boards' shapes, daemon only (the screen reads filter-rules.ts, which has no zod): the record on disk, what leaves the daemon,
// and the arguments of each request. `readBoard` is the door of the file: what does not fit becomes a BoardError that names the
// file and the field, and such a file is left as it is (the store never writes over it).
import { z } from 'zod'
import { BOARD_ID_RE } from '../../app/shared/tether-url.ts'
import { RESTS, STAGES, withImpeded } from './filter-rules.ts'
import { HAND_IDS_MAX, HAND_MAX } from './hand-rules.ts'

export const VIEWS = ['kanban', 'list', 'panel'] as const
/** How the list groups its rows (slice Q2): `none` is the plain list. */
export const GROUPS = ['none', 'agent', 'tag', 'desk', 'tidy'] as const
export const FOLD_MAX = 400
/** The most issue ids the board's own order keeps (the screen trims to ORDER_KEEP before it writes). */
export const ORDER_MAX = 2000
/** How a narrow kanban shows its columns, as the record keeps it: horizontal (the default) is absent. A request may also say `horizontal`, which takes the field away. */
export const KN_MODES = ['tabs', 'vertical'] as const
export const KN_INPUT = ['tabs', 'vertical', 'horizontal'] as const
/** How the kanban draws its cards, as a request says it: `expanded` (the default) takes the field away; the record keeps `compact` alone. */
export const LOOK_INPUT = ['compact', 'expanded'] as const
export const NAME_MAX = 120
export const PER_DEFAULT = 20
export const PER_MAX = 200

export type BoardErrorCode = 'bad-arg' | 'no-board' | 'broken-file'
export class BoardError extends Error {
  readonly code: BoardErrorCode
  constructor(code: BoardErrorCode, message: string) {
    super(message)
    this.name = 'BoardError'
    this.code = code
  }
}

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'yyyy-mm-dd')
const Slot = z.string().min(1)

export const FilterSchema = z.object({
  me: z.enum(['any', 'q', 'd']).optional(),
  agent: z.object({ role: z.enum(['any', 'owner', 'to', 'opened']), not: z.boolean(), v: z.array(Slot) }).optional(),
  tags: z.object({ how: z.enum(['any', 'all', 'none']), v: z.array(z.string().min(1)) }).optional(),
  mom: z.array(z.enum([...STAGES, ...RESTS])).optional(),
  date: z.object({ by: z.enum(['changed', 'opened']), k: z.enum(['0', '7', '30', '>7', '>30', 'range']), a: Day.optional(), b: Day.optional() }).optional(),
  text: z.string().optional(),
  // Slice Q3: kept whole, not tested yet.
  desk: z.array(z.string()).optional(),
  dir: z.array(z.string()).optional(),
}).strict()

const DeskId = z.string().min(1).max(200)

const Fold = z.array(z.string().min(1).max(200)).max(FOLD_MAX)
const Order = z.array(z.string().min(1).max(200)).max(ORDER_MAX)
const At = z.string().datetime({ offset: true })
const Name = z.string().trim().min(1).max(NAME_MAX)

/** One delivery of the list to an agent (slice Q6): see hand-rules.ts. */
export const HandSchema = z.object({
  id: z.string().min(1).max(40),
  agent: Slot,
  name: z.string().max(NAME_MAX),
  ids: z.array(z.string().min(1).max(200)).max(HAND_IDS_MAX),
  had: z.array(z.string().min(1).max(200)).max(HAND_IDS_MAX),
  at: At,
  moved: z.array(z.object({ id: z.string().min(1).max(200), from: z.string().optional() })).max(HAND_IDS_MAX),
})
const Hands = z.array(HandSchema).max(HAND_MAX)

const Maker = z.object({ id: Slot, name: z.string() })
export type Maker = z.output<typeof Maker>

export const Board = z.object({
  version: z.literal(1),
  id: z.string().regex(BOARD_ID_RE, 'id de quadro, como b_ab12cd3'),
  name: Name,
  view: z.enum(VIEWS),
  filter: FilterSchema,
  /** How the list groups its rows; absent is `none`. Slice Q2. */
  grp: z.enum(GROUPS).optional(),
  /** The groups the list keeps folded, as `<grouping>.<group>`. Slice Q2. */
  fold: Fold.optional(),
  /** The board's own order of the list: issue ids, first to last. An id that left the cut keeps its seat, so it finds its place when it comes back; absent: nobody ever moved a row. Slice Q5. */
  order: Order.optional(),
  /** The deliveries of the list to agents, each with the owners it changed (slice Q6); absent: nothing was handed over. */
  hands: Hands.optional(),
  /** The desk the board is pinned to ("esta mesa" then means this one, wherever the place is); absent: the place's own desk. Slice Q3. */
  pinDesk: DeskId.optional(),
  /** How the kanban shows its columns where they do not all fit (slice Q7): guias or sanfona vertical; absent is the sanfona horizontal. */
  kn: z.enum(KN_MODES).optional(),
  /** The cards of the kanban in one-line form; absent is the expanded card. */
  look: z.literal('compact').optional(),
  /** Which moments the filter was written knowing: 2 is with `impeded`. Absent: a record from before it, which takes `impeded` in when read if it showed both `planning` and `doing` (`readBoard`). */
  moments: z.number().int().min(2).optional(),
  /** The being (or the pane that comes from one) that made the board, and the one that changed it last; absent: the person, or an agent of the house. */
  madeBy: Maker.optional(),
  editedBy: Maker.optional(),
  created: At,
  updated: At,
  rev: z.number().int().min(1),
})
export type BoardRecord = z.output<typeof Board>

// ---- the requests of the screen ---------------------------------------------------------------

const Id = z.string().regex(BOARD_ID_RE, 'id de quadro, como b_ab12cd3')
/**
 * What the person does to an issue from the list: on a request (answer a question, take the answer back, approve or return a
 * delivery: these name an `item`) or on the issue itself (its tags, who directs, close, reopen: slice Q5 step c). Never its stage
 * but through the close the person asked for, and the reopen that takes it back.
 */
export const ACTS = ['answer', 'unanswer', 'approve', 'return', 'tags', 'owner', 'desk', 'close', 'reopen', 'suspend', 'resume'] as const

export const ARGS = {
  create: z.object({ name: Name, filter: FilterSchema.optional(), view: z.enum(VIEWS).optional(), pinDesk: DeskId.optional() }).strict(),
  list: z.object({}).strict(),
  read: z.object({ id: Id }).strict(),
  set: z.object({ id: Id, name: Name.optional(), view: z.enum(VIEWS).optional(), filter: FilterSchema.optional(), grp: z.enum(GROUPS).optional(), fold: Fold.optional(), order: Order.refine((o) => new Set(o).size === o.length, 'ids sem repetição').optional(), pinDesk: DeskId.nullable().optional(), kn: z.enum(KN_INPUT).optional(), look: z.enum(LOOK_INPUT).optional() }).strict(),
  remove: z.object({ id: Id }).strict(),
  issues: z.object({ id: Id, per: z.number().int().min(1).max(PER_MAX).optional() }).strict(),
  more: z.object({ id: Id, stage: z.enum(STAGES), after: z.string().min(1), per: z.number().int().min(1).max(PER_MAX).optional() }).strict(),
  folders: z.object({}).strict(),
  watch: z.object({ id: Id }).strict(),
  unwatch: z.object({ id: Id }).strict(),
  /** A list handed to an agent: the record of it and the one notice (the owners change by `act`, before). `items` are the open issues in the order of the list. */
  hand: z.object({
    id: Id, agent: Slot, name: z.string().max(NAME_MAX),
    items: z.array(z.object({ id: z.string().min(1).max(200), number: z.number().int().min(1), title: z.string().max(400) })).min(1).max(HAND_IDS_MAX),
    had: z.array(z.string().min(1).max(200)).max(HAND_IDS_MAX),
    moved: z.array(z.object({ id: z.string().min(1).max(200), from: z.string().optional() })).max(HAND_IDS_MAX),
  }).strict(),
  /** The board's deliveries put as the screen says (ending one, including the new, the undo); `cancel`: the delivery whose notice is taken back if it still waits. */
  hands: z.object({ id: Id, hands: Hands, cancel: z.string().min(1).max(40).optional() }).strict(),
  /** What the daemon knows of delivered issues that left the cut (closed ones are not in it): title, stage, owner, what waits for the person. */
  handstate: z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(200) }).strict(),
  /** What the person has chosen in this board's list now, and its count: the ids only while there are 20 or fewer (above that the agent asks). Sent at a change of the choice, never more. */
  choice: z.object({ id: Id, ids: z.array(z.string().min(1).max(200)).max(20), n: z.number().int().min(0).max(100000) }).strict(),
  /** One issue, whole (its requests): read when the person opens it in the one-by-one mode, never for the list. */
  peek: z.object({ issue: z.string().min(1) }).strict(),
  /**
   * The person's own act on an issue, through the issues' door. `item` and `text` (the answer, or the note of a return) go with the
   * acts on a request; `tags` (the whole list the issue is to have) and `owner` (a slot id; empty takes it off) and `desk` (a desk id; empty takes it out of every desk) with the acts on its
   * properties; close, reopen and resume need nothing more; `text` is also the reason of a suspend (the person may say none).
   */
  act: z.object({
    issue: z.string().min(1), do: z.enum(ACTS), item: z.string().min(1).optional(), text: z.string().optional(),
    tags: z.array(z.string().min(1)).max(40).optional(), owner: z.string().optional(), desk: z.string().optional(),
  }).strict(),
} as const
export type ArgsName = keyof typeof ARGS
export type ArgsOf<N extends ArgsName> = z.infer<(typeof ARGS)[N]>

// ---- reading, with the refusal in words ------------------------------------------------------

type Path = readonly (string | number)[]
const pathText = (path: Path): string => path.reduce<string>((out, key) => (typeof key === 'number' ? `${out}[${key}]` : out === '' ? String(key) : `${out}.${key}`), '')

function seenAt(raw: unknown, path: Path): string {
  let value = raw
  for (const key of path) value = value !== null && typeof value === 'object' ? (value as Record<string | number, unknown>)[key] : undefined
  if (value === undefined) return 'nada'
  const text = JSON.stringify(value) ?? String(value)
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

function problems(error: z.ZodError, raw: unknown): string {
  const shown = error.issues.slice(0, 3).map((i) => {
    if (i.code === 'unrecognized_keys') return `${pathText(i.path) === '' ? '' : `${pathText(i.path)}: `}${i.keys.map((k) => `"${k}"`).join(', ')} não existe aqui`
    return `${pathText(i.path) || 'o conteúdo'}: veio ${seenAt(raw, i.path)}, esperado ${i.message}`
  }).join('; ')
  const more = error.issues.length - 3
  return more > 0 ? `${shown}; e mais ${more}` : shown
}

/** The mark a record written by this version carries in `moments`. */
export const MOMENTS_NOW = 2

/** The record in `text`, or `broken-file` naming `file` and the field: such a file is never written over. One from before `impeded` comes out brought up to date and marked; the disk gets it at the next change. */
export function readBoard(text: string, file: string): BoardRecord {
  let raw: unknown
  try { raw = JSON.parse(text) } catch (e) { throw new BoardError('broken-file', `${file} não é um JSON válido (${(e as Error).message}) e nada foi gravado por cima. Corrija o arquivo, ou ponha de volta uma cópia boa.`) }
  const r = Board.safeParse(raw)
  if (r.success) return r.data.moments === undefined ? { ...r.data, filter: withImpeded(r.data.filter), moments: MOMENTS_NOW } : r.data
  throw new BoardError('broken-file', `${file} não está no formato do quadro e nada foi gravado por cima. ${problems(r.error, raw)}. Corrija esse campo no arquivo, ou ponha de volta uma cópia boa, e repita.`)
}

/** The arguments of a request, or `bad-arg` in words. */
export function readArgs<N extends ArgsName>(name: N, raw: unknown): ArgsOf<N> {
  const schema: z.ZodTypeAny = ARGS[name]
  const r = schema.safeParse(raw ?? {})
  if (r.success) return r.data as ArgsOf<N>
  throw new BoardError('bad-arg', `${name}: ${problems(r.error, raw ?? {})}. Argumentos de ${name}: ${Object.keys(ARGS[name].shape).join(', ') || 'nenhum'}.`)
}

// ---- the verbs of the agents --------------------------------------------------------------------
// The same record and the same operations (daemon/ops.ts) as the screen's requests; only the way of saying it changes: `group`
// is the record's `grp`, and `desk` is its `pinDesk` ("" takes the pin away, as `owner: ""` does in the issues). The sorting of the
// columns and the folded groups are of the screen (no argument here).

/** The id of a board as an agent says it: the id, or its `tether://board/<id>` link (the verb takes the id out of it). */
const Ref = z.string().min(1)
/** The board as an agent says it; left out, it is the one the person touched last on her screen. */
const RefOrLast = Ref.optional()

export const VERB_ARGS = {
  create: z.object({ name: Name, filter: FilterSchema.optional(), view: z.enum(VIEWS).optional(), desk: DeskId.optional() }).strict(),
  list: z.object({}).strict(),
  read: z.object({ board: RefOrLast }).strict(),
  set: z.object({ board: RefOrLast, name: Name.optional(), view: z.enum(VIEWS).optional(), filter: FilterSchema.optional(), group: z.enum(GROUPS).optional(), desk: z.string().max(200).optional(), narrow: z.enum(KN_INPUT).optional() }).strict(),
  /** The board's list in this order: the issues named first, in that order, the rest after, in the order they had. */
  order: z.object({ board: RefOrLast, ids: z.array(z.string().min(1).max(200)).min(1).max(HAND_IDS_MAX) }).strict(),
  /** The list (or the issues named, or what the person has chosen) handed to an agent, as the screen's "Entregar a…" does. */
  hand: z.object({ board: RefOrLast, agent: z.string().min(1).max(200), ids: z.array(z.string().min(1).max(200)).min(1).max(HAND_IDS_MAX).optional(), all: z.boolean().optional() }).strict(),
  /** The delivery of the list to an agent ended, or every one of the board, as the screen's "Tirar do…" and "Dispensar" do. */
  hands: z.object({ board: Ref, agent: z.string().min(1).max(200).optional() }).strict(),
  /** The board and the act say which: the one touched last is never meant here. */
  remove: z.object({ board: Ref, confirm: z.boolean().optional() }).strict(),
} as const
export type VerbArgsName = keyof typeof VERB_ARGS
export type VerbArgsOf<N extends VerbArgsName> = z.infer<(typeof VERB_ARGS)[N]>

/** The arguments of a verb, or `bad-arg` in words. */
export function readVerbArgs<N extends VerbArgsName>(name: N, raw: unknown): VerbArgsOf<N> {
  const schema: z.ZodTypeAny = VERB_ARGS[name]
  const r = schema.safeParse(raw ?? {})
  if (r.success) return r.data as VerbArgsOf<N>
  throw new BoardError('bad-arg', `${name}: ${problems(r.error, raw ?? {})}. Argumentos de ${name}: ${Object.keys(VERB_ARGS[name].shape).join(', ') || 'nenhum'}.`)
}
