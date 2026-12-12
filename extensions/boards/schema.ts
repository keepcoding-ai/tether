// The boards' shapes, daemon only (the screen reads filter-rules.ts, which has no zod): the record on disk, what leaves the daemon,
// and the arguments of each request. `readBoard` is the door of the file: what does not fit becomes a BoardError that names the
// file and the field, and such a file is left as it is (the store never writes over it).
import { z } from 'zod'
import { BOARD_ID_RE } from '../../app/shared/tether-url.ts'
import { STAGES } from './filter-rules.ts'
import { SORT_KEYS } from './view-rules.ts'

export const VIEWS = ['kanban', 'list', 'panel'] as const
/** How the list groups its rows (slice Q2): `none` is the plain list. */
export const GROUPS = ['none', 'agent', 'tag', 'tidy'] as const
export const FOLD_MAX = 400
export const NARROWS = ['side', 'stack', 'tabs'] as const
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
  mom: z.array(z.enum(STAGES)).optional(),
  date: z.object({ by: z.enum(['changed', 'opened']), k: z.enum(['0', '7', '30', '>7', '>30', 'range']), a: Day.optional(), b: Day.optional() }).optional(),
  text: z.string().optional(),
  // Slice Q3: kept whole, not tested yet.
  desk: z.array(z.string()).optional(),
  dir: z.array(z.string()).optional(),
}).strict()

/** How the list is ordered by a header (`absent`: the board's own order, newest first). Kept in the record so every place of the board looks the same way. */
export const SortSchema = z.object({ sort: z.enum(SORT_KEYS), desc: z.boolean() }).strict()
const DeskId = z.string().min(1).max(200)

const Fold = z.array(z.string().min(1).max(200)).max(FOLD_MAX)
const At = z.string().datetime({ offset: true })
const Name = z.string().trim().min(1).max(NAME_MAX)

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
  /** How the list is ordered. Slice Q3. */
  sort: SortSchema.optional(),
  /** The desk the board is pinned to ("esta mesa" then means this one, wherever the place is); absent: the place's own desk. Slice Q3. */
  pinDesk: DeskId.optional(),
  /** Reserved: how the kanban gives way when narrow (slice Q7). */
  narrow: z.enum(NARROWS).optional(),
  created: At,
  updated: At,
  rev: z.number().int().min(1),
})
export type BoardRecord = z.output<typeof Board>

// ---- the requests of the screen ---------------------------------------------------------------

const Id = z.string().regex(BOARD_ID_RE, 'id de quadro, como b_ab12cd3')

export const ARGS = {
  create: z.object({ name: Name, filter: FilterSchema.optional(), view: z.enum(VIEWS).optional() }).strict(),
  list: z.object({}).strict(),
  read: z.object({ id: Id }).strict(),
  set: z.object({ id: Id, name: Name.optional(), view: z.enum(VIEWS).optional(), filter: FilterSchema.optional(), grp: z.enum(GROUPS).optional(), fold: Fold.optional(), sort: SortSchema.nullable().optional(), pinDesk: DeskId.nullable().optional() }).strict(),
  remove: z.object({ id: Id }).strict(),
  issues: z.object({ id: Id, per: z.number().int().min(1).max(PER_MAX).optional() }).strict(),
  more: z.object({ id: Id, stage: z.enum(STAGES), after: z.string().min(1), per: z.number().int().min(1).max(PER_MAX).optional() }).strict(),
  folders: z.object({}).strict(),
  watch: z.object({ id: Id }).strict(),
  unwatch: z.object({ id: Id }).strict(),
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

/** The record in `text`, or `broken-file` naming `file` and the field: such a file is never written over. */
export function readBoard(text: string, file: string): BoardRecord {
  let raw: unknown
  try { raw = JSON.parse(text) } catch (e) { throw new BoardError('broken-file', `${file} não é um JSON válido (${(e as Error).message}) e nada foi gravado por cima. Corrija o arquivo, ou ponha de volta uma cópia boa.`) }
  const r = Board.safeParse(raw)
  if (r.success) return r.data
  throw new BoardError('broken-file', `${file} não está no formato do quadro e nada foi gravado por cima. ${problems(r.error, raw)}. Corrija esse campo no arquivo, ou ponha de volta uma cópia boa, e repita.`)
}

/** The arguments of a request, or `bad-arg` in words. */
export function readArgs<N extends ArgsName>(name: N, raw: unknown): ArgsOf<N> {
  const schema: z.ZodTypeAny = ARGS[name]
  const r = schema.safeParse(raw ?? {})
  if (r.success) return r.data as ArgsOf<N>
  throw new BoardError('bad-arg', `${name}: ${problems(r.error, raw ?? {})}. Argumentos de ${name}: ${Object.keys(ARGS[name].shape).join(', ') || 'nenhum'}.`)
}
