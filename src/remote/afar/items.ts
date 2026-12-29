// The family `items` of the screen afar: the issues, the boards and the efforts. ./kinds.ts says what a family is; the portal's
// half is src/remoted/afar/items.ts, the device's remote/web/src/afar/items.ts, the shapes ./items-shapes.ts. The acts that the
// phone already had (issues.set, resolve, approve, return, close, reopen, boards.act, efforts.answer; ../items.ts) serve this
// screen as they are; what it reads has lines of its own, since it needs the extensions' own shapes.
//
// What never crosses: a folder (a project goes by its name), where a repository or a worktree is, what an issue uses on the
// machine; and no argument names a path: an attachment goes by its content.
import { arr, rec } from '../clean.ts'
import { BOARD_ID_RE, EFFORT_ID_RE, EFFORT_STATUSES, ISSUE_ID_RE, ISSUE_STAGES, ITEM_ID_RE } from '../items.ts'
import type { EvtLine, OpRule } from '../scopes.ts'
import * as S from './items-shapes.ts'
import { all, never, op, pageOf, pending, type Asks } from './kinds.ts'

/** The scopes a line of this family may ask. */
export const ITEMS_SCOPES = ['items', 'items:write', 'manage:agents'] as const

export const ITEMS_CODES = {
  'items.issues': 0x0b00,
  'items.issue': 0x0b01,
  'items.issue.activity': 0x0b02,
  'items.desk-owners': 0x0b03,
  'items.boards': 0x0b10,
  'items.board': 0x0b11,
  'items.board.issues': 0x0b12,
  'items.board.more': 0x0b13,
  'items.board.watch': 0x0b14,
  'items.board.unwatch': 0x0b15,
  'items.board.folders': 0x0b16,
  'items.board.handstate': 0x0b17,
  'items.efforts': 0x0b20,
  'items.effort': 0x0b21,
  'items.effort.activity': 0x0b22,
  'items.labels': 0x0b23,
  'items.efforts.code': 0x0b24,
  'items.issue.channel': 0x0b40,
  'items.issue.desk': 0x0b41,
  'items.issue.mine': 0x0b42,
  'items.issue.ask': 0x0b43,
  'items.issue.block': 0x0b44,
  'items.issue.discuss': 0x0b45,
  'items.issue.seen': 0x0b46,
  'items.issue.vision-seen': 0x0b47,
  'items.issue.vision-restore': 0x0b48,
  'items.issue.suspend': 0x0b49,
  'items.issue.hibernate': 0x0b4a,
  'items.issue.resume': 0x0b4b,
  'items.issue.create': 0x0b4c,
  'items.board.set': 0x0b50,
  'items.board.choice': 0x0b51,
  'items.effort.ask': 0x0b60,
  'items.effort.note': 0x0b61,
  'items.effort.set': 0x0b62,
  'items.effort.close': 0x0b63,
  'items.effort.reopen': 0x0b64,
  'items.effort.write': 0x0b65,
  'items.effort.tag': 0x0b66,
  'items.effort.check': 0x0b67,
  'items.effort.unanswer': 0x0b68,
  'items.effort.edit-decision': 0x0b69,
  'items.effort.create': 0x0b6a,
} as const

const read = <const B extends readonly string[]>(...body: B) => ({ scope: 'items', presence: 'unlocked', mutates: false, gesture: false, body, pipe: ['ext-request'] }) as const

const act = <const B extends readonly string[]>(...body: B) => ({ scope: 'items:write', presence: 'unlocked', mutates: true, gesture: true, body, pipe: ['ext-request'] }) as const
/** What the screen says by itself as the person looks or marks: no gesture, so it keeps no device unlocked. */
const byItself = <const B extends readonly string[]>(...body: B) => ({ scope: 'items:write', presence: 'unlocked', mutates: true, gesture: false, body, pipe: ['ext-request'] }) as const
/** An issue put to sleep takes its agent with it. */
const sleeps = <const B extends readonly string[]>(...body: B) => ({ scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body, pipe: ['ext-request'] }) as const

/** `watch` only makes the house tell of a board's cards: it changes nothing, and goes by itself while the board is in sight. */
export const ITEMS_LINES = {
  'items.issues': read('text', 'stage', 'owner', 'to', 'tag', 'with_you', 'channel', 'desk', 'pause', 'batch', 'canReturn', 'workflow', 'closed', 'open_only', 'limit', 'cursor'),
  'items.issue': read('issue', 'item', 'after'),
  'items.issue.activity': read('issue', 'limit', 'before'),
  'items.desk-owners': read(),
  'items.boards': read('after'),
  'items.board': read('id'),
  'items.board.issues': read('id', 'per'),
  'items.board.more': read('id', 'stage', 'after', 'per'),
  'items.board.watch': read('id'),
  'items.board.unwatch': read('id'),
  'items.board.folders': read(),
  'items.board.handstate': read('ids'),
  'items.efforts': read('limit', 'cursor'),
  'items.effort': read('effort'),
  'items.effort.activity': read('effort', 'limit', 'before'),
  'items.labels': read(),
  'items.efforts.code': read('efforts', 'fresh'),
  'items.issue.channel': act('issue', 'channel'),
  'items.issue.desk': act('issue', 'desk'),
  'items.issue.mine': act('issue', 'item', 'text', 'done', 'remove', 'review'),
  'items.issue.ask': act('issue', 'question', 'detail', 'suggestion', 'options'),
  'items.issue.block': act('issue', 'item', 'text', 'fileId'),
  // Her words go into an agent's pane, as those of the Direto.
  'items.issue.discuss': { ...act('issue', 'agent', 'item', 'text'), also: 'direct:write' },
  'items.issue.seen': byItself('issue'),
  'items.issue.vision-seen': act('issue', 'at'),
  'items.issue.vision-restore': act('issue', 'at'),
  'items.issue.suspend': sleeps('issue', 'reason', 'back'),
  'items.issue.hibernate': sleeps('issue', 'reason', 'back'),
  'items.issue.resume': sleeps('issue'),
  'items.issue.create': act('title', 'vision', 'owner', 'to', 'tags', 'channel', 'desk'),
  'items.board.set': act('id', 'name', 'view', 'filter', 'grp', 'fold', 'order', 'pinDesk', 'kn', 'look'),
  'items.board.choice': byItself('id', 'ids', 'n'),
  'items.effort.ask': act('effort', 'question', 'options'),
  'items.effort.note': act('effort', 'text'),
  'items.effort.set': act('effort', 'title', 'status', 'now', 'next', 'link', 'desk', 'labels', 'request'),
  'items.effort.close': act('effort'),
  'items.effort.reopen': act('effort'),
  'items.effort.write': act('effort', 'body'),
  'items.effort.tag': act('effort', 'add', 'remove'),
  'items.effort.check': act('effort', 'item', 'state'),
  'items.effort.unanswer': act('effort', 'decision'),
  'items.effort.edit-decision': act('effort', 'decision', 'question', 'options', 'rev'),
  'items.effort.create': act('title', 'owner', 'desk', 'labels'),
} as const satisfies { readonly [K in keyof typeof ITEMS_CODES]: OpRule }

const evt = <const N extends string, const C extends number>(code: C, name: N) => ({ code, name, scope: 'items', presence: 'unlocked' }) as const
/** Each says what changed: the issues with the items an act touched, a board, a card that came or went, an effort. */
export const ITEMS_EVT = {
  itemsIssues: evt(0x0b00, 'items.issues.changed'),
  itemsBoards: evt(0x0b01, 'items.boards.changed'),
  itemsCards: evt(0x0b02, 'items.cards.changed'),
  itemsEfforts: evt(0x0b03, 'items.efforts.changed'),
  itemsLabels: evt(0x0b04, 'items.labels.changed'),
  itemsDeskOwners: evt(0x0b05, 'items.desk-owners.changed'),
} as const satisfies Record<string, EvtLine>

/** What the portal may send tetherd for these lines (src/remoted/reach.ts): the types of the pipe, their fields, the extension pairs. */
export const ITEMS_PIPE = {} as const
export const ITEMS_ARGS = {} as const
export const ITEMS_READS = {
  'items.issues': { ext: 'issues', name: 'list' },
  'items.issue': { ext: 'issues', name: 'read' },
  'items.issue.activity': { ext: 'issues', name: 'activity' },
  'items.desk-owners': { ext: 'issues', name: 'desk-owners' },
  'items.boards': { ext: 'boards', name: 'list' },
  'items.board': { ext: 'boards', name: 'read' },
  'items.board.issues': { ext: 'boards', name: 'issues' },
  'items.board.more': { ext: 'boards', name: 'more' },
  'items.board.watch': { ext: 'boards', name: 'watch' },
  'items.board.unwatch': { ext: 'boards', name: 'unwatch' },
  'items.board.folders': { ext: 'boards', name: 'folders' },
  'items.board.handstate': { ext: 'boards', name: 'handstate' },
  'items.efforts': { ext: 'efforts', name: 'list' },
  'items.effort': { ext: 'efforts', name: 'read' },
  'items.effort.activity': { ext: 'efforts', name: 'activity' },
  'items.labels': { ext: 'efforts', name: 'labels' },
  'items.efforts.code': { ext: 'efforts', name: 'code_many' },
} as const
export const ITEMS_WRITES = {
  'items.issue.channel': { ext: 'issues', name: 'channel' },
  'items.issue.desk': { ext: 'issues', name: 'desk' },
  'items.issue.mine': { ext: 'issues', name: 'item' },
  'items.issue.ask': { ext: 'issues', name: 'ask' },
  'items.issue.block': { ext: 'issues', name: 'block' },
  'items.issue.discuss': { ext: 'issues', name: 'discuss' },
  'items.issue.seen': { ext: 'issues', name: 'seen' },
  'items.issue.vision-seen': { ext: 'issues', name: 'vision-seen' },
  'items.issue.vision-restore': { ext: 'issues', name: 'vision-restore' },
  'items.issue.suspend': { ext: 'issues', name: 'suspend' },
  'items.issue.hibernate': { ext: 'issues', name: 'hibernate' },
  'items.issue.resume': { ext: 'issues', name: 'resume' },
  'items.issue.create': { ext: 'issues', name: 'create' },
  'items.board.set': { ext: 'boards', name: 'set' },
  'items.board.choice': { ext: 'boards', name: 'choice' },
  'items.effort.ask': { ext: 'efforts', name: 'ask' },
  'items.effort.note': { ext: 'efforts', name: 'note' },
  'items.effort.set': { ext: 'efforts', name: 'set' },
  'items.effort.close': { ext: 'efforts', name: 'close' },
  'items.effort.reopen': { ext: 'efforts', name: 'reopen' },
  'items.effort.write': { ext: 'efforts', name: 'write' },
  'items.effort.tag': { ext: 'efforts', name: 'tag' },
  'items.effort.check': { ext: 'efforts', name: 'check' },
  'items.effort.unanswer': { ext: 'efforts', name: 'unanswer' },
  'items.effort.edit-decision': { ext: 'efforts', name: 'edit_decision' },
  'items.effort.create': { ext: 'efforts', name: 'create' },
} as const
/** The acts on the person's own list, and the one thing of the plan she changes (when to review a step), as the extension's `item` takes them; undefined: not one act. */
export function mineArgs(a: Readonly<Record<string, unknown>>): Record<string, unknown> | undefined {
  const { issue, item, text, ...rest } = a
  const one = [text, rest.done, rest.remove, rest.review].filter((v) => v !== undefined).length === 1
  if (!one || rest.remove === false) return undefined
  if (item === undefined) return typeof text === 'string' ? { issue, add: { section: 'yours', text } } : undefined
  if (rest.review !== undefined) return /^p/.test(item as string) ? { issue, ids: [item], hold: { review: rest.review } } : undefined
  return /^y/.test(item as string) ? { issue, ids: [item], ...(text !== undefined ? { text } : rest) } : undefined
}
export type ItemsWrite = keyof typeof ITEMS_WRITES

// ---- the arguments ----------------------------------------------------------------------------------------------------

/** The rows one page carries: a page of whole summaries stays well under the ceiling of an answer. */
export const ROWS_PAGE = 60
/** The cards of each stage of a board in one answer (five stages go together). */
export const CARDS_PAGE = 30
const CODE_PAGE = 50

type Body = Readonly<Record<string, unknown>>
type Rule = (v: unknown) => unknown
const int = (min: number, max: number): Rule => (v) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined)
/** A count over the page's ceiling asks for a page. */
const upTo = (max: number): Rule => (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? Math.min(v, max) : undefined)
const re = (r: RegExp): Rule => (v) => (typeof v === 'string' && r.test(v) ? v : undefined)
const text = (max: number): Rule => (v) => (typeof v === 'string' && v.length <= max ? v : undefined)
const flag: Rule = (v) => (typeof v === 'boolean' ? v : undefined)
const among = (...of: readonly string[]): Rule => (v) => (of.includes(v as string) ? v : undefined)
const each = (of: Rule, max: number): Rule => (v) => (Array.isArray(v) && v.length <= max && v.every((x) => of(x) !== undefined) ? [...v] : undefined)
const ref = re(/^[\w.:@#-]{1,200}$/)
const issue: Rule = (v) => re(ISSUE_ID_RE)(v) ?? int(1, 1e9)(v)
const cursor = re(/^[^\u0000-\u001f\u007f]{1,200}$/)
/** An item, or an attachment by its name: never a path. */
const itemRef: Rule = (v) => re(ITEM_ID_RE)(v) ?? re(/^file:[^\\/\u0000-\u001f]{1,200}$/)(v)

const empty = re(/^$/)
const orEmpty = (of: Rule): Rule => (v) => of(v) ?? empty(v)
/** A field of an effort: its text, or null to clear it (written as the empty text, which clears it too). */
const field = (of: Rule): Rule => (v) => (v === null ? '' : of(v))
const itemId = re(ITEM_ID_RE)
const when = re(/^\d{4}-\d{2}-\d{2}(T[\d:.]{4,15}(Z|[+-]\d{2}:\d{2}))?$/)
const said = text(20_000)
const DOC_MAX = 100_000
/** An object field by field; any other key refuses it whole. */
const fields = (of: Spec): Rule => (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => Object.hasOwn(of, k)) ? within(of, v as Body) : undefined)
const label = re(/^[^\\/\u0000-\u001f]{1,64}$/)
/** The filter of a board: its projects by their names, which the portal turns into the folders it knows. */
const filter = fields({
  me: [among('any', 'q', 'd')], agent: [fields({ role: among('any', 'owner', 'to', 'opened'), not: flag, v: each(ref, 200) })], tags: [fields({ how: among('any', 'all', 'none'), v: each(text(64), 100) })],
  mom: [each(among(...ISSUE_STAGES, 'suspended', 'hibernated'), 8)], date: [fields({ by: among('changed', 'opened'), k: among('0', '7', '30', '>7', '>30', 'range'), a: [when], b: [when] })],
  text: [text(200)], desk: [each(ref, 200)], dir: [each(label, 200)],
})

type Spec = { readonly [key: string]: Rule | readonly [Rule] }
/** The fields a line's body may hold, by its rule; one in brackets may be absent. */
const ARGS: Readonly<Partial<Record<keyof typeof ITEMS_CODES, Spec>>> = {
  'items.issues': {
    text: [text(200)], stage: [each(among(...ISSUE_STAGES), 5)], owner: [ref], to: [ref], tag: [text(64)], with_you: [flag], channel: [ref], desk: [ref], pause: [among('suspended', 'hibernated', 'any')], batch: [ref],
    canReturn: [flag], workflow: [text(120)], closed: [flag], open_only: [flag], limit: [upTo(ROWS_PAGE)], cursor: [cursor],
  },
  'items.issue': { issue, item: [itemRef], after: [re(/^[a-z]+\/[a-z]+\d+$/)] },
  'items.issue.activity': { issue, limit: [upTo(ROWS_PAGE)], before: [int(0, Number.MAX_SAFE_INTEGER)] },
  'items.boards': { after: [re(BOARD_ID_RE)] },
  'items.board': { id: re(BOARD_ID_RE) },
  'items.board.issues': { id: re(BOARD_ID_RE), per: [upTo(CARDS_PAGE)] },
  'items.board.more': { id: re(BOARD_ID_RE), stage: among(...ISSUE_STAGES), after: cursor, per: [upTo(ROWS_PAGE)] },
  'items.board.watch': { id: re(BOARD_ID_RE) },
  'items.board.unwatch': { id: re(BOARD_ID_RE) },
  'items.board.handstate': { ids: each(re(ISSUE_ID_RE), 200) },
  'items.efforts': { limit: [upTo(ROWS_PAGE)], cursor: [cursor] },
  'items.effort': { effort: re(EFFORT_ID_RE) },
  'items.effort.activity': { effort: re(EFFORT_ID_RE), limit: [upTo(ROWS_PAGE)], before: [int(0, Number.MAX_SAFE_INTEGER)] },
  'items.efforts.code': { efforts: each(re(EFFORT_ID_RE), CODE_PAGE), fresh: [flag] },
  'items.issue.channel': { issue, channel: orEmpty(ref) },
  'items.issue.desk': { issue, desk: orEmpty(ref) },
  'items.issue.mine': { issue, item: [itemId], text: [said], done: [flag], remove: [flag], review: [when] },
  'items.issue.ask': { issue, question: said, detail: [said], suggestion: [said], options: [each(text(1000), 20)] },
  'items.issue.block': { issue, item: itemRef, text: text(DOC_MAX), fileId: [ref] },
  'items.issue.discuss': { issue, agent: ref, item: [itemRef], text: [said] },
  'items.issue.seen': { issue },
  'items.issue.vision-seen': { issue, at: when },
  'items.issue.vision-restore': { issue, at: when },
  'items.issue.suspend': { issue, reason: [said], back: [fields({ issue: [issue], date: [when], phrase: [text(400)] })] },
  'items.issue.hibernate': { issue, reason: [said], back: [fields({ issue: [issue], date: [when], phrase: [text(400)] })] },
  'items.issue.resume': { issue },
  'items.issue.create': { title: text(400), vision: [text(DOC_MAX)], owner: [ref], to: [ref], tags: [each(text(64), 40)], channel: [ref], desk: [orEmpty(ref)] },
  'items.board.set': {
    id: re(BOARD_ID_RE), name: [text(120)], view: [among(...S.VIEWS)], filter: [filter], grp: [among(...S.GROUPS)], fold: [each(text(200), 400)], order: [each(ref, 2000)],
    pinDesk: [(v) => (v === null ? null : ref(v))], kn: [among('tabs', 'vertical', 'horizontal')], look: [among('compact', 'expanded')],
  },
  'items.board.choice': { id: re(BOARD_ID_RE), ids: each(re(ISSUE_ID_RE), 20), n: int(0, 100_000) },
  'items.effort.ask': { effort: re(EFFORT_ID_RE), question: said, options: [each(text(1000), 20)] },
  'items.effort.note': { effort: re(EFFORT_ID_RE), text: said },
  'items.effort.set': {
    effort: re(EFFORT_ID_RE), title: [text(400)], status: [among(...EFFORT_STATUSES)], now: [field(text(2000))], next: [field(text(2000))], link: [field(text(2000))], desk: [field(orEmpty(ref))],
    labels: [each(ref, 40)], request: [field(said)],
  },
  'items.effort.close': { effort: re(EFFORT_ID_RE) },
  'items.effort.reopen': { effort: re(EFFORT_ID_RE) },
  'items.effort.write': { effort: re(EFFORT_ID_RE), body: text(DOC_MAX) },
  'items.effort.tag': { effort: re(EFFORT_ID_RE), add: [each(ref, 40)], remove: [each(ref, 40)] },
  'items.effort.check': { effort: re(EFFORT_ID_RE), item: ref, state: among('queued', 'done') },
  'items.effort.unanswer': { effort: re(EFFORT_ID_RE), decision: ref },
  'items.effort.edit-decision': { effort: re(EFFORT_ID_RE), decision: ref, question: [said], options: [each(text(1000), 20)], rev: [int(0, 1e6)] },
  'items.effort.create': { title: text(400), owner: ref, desk: [orEmpty(ref)], labels: [each(ref, 40)] },
}

/** The body of a line, each field by its rule; undefined: something is not as it must be. The gate already refused any other key. */
export function itemsLineArgs(line: keyof typeof ITEMS_CODES, body: Body): Record<string, unknown> | undefined {
  return within(ARGS[line] ?? {}, body)
}
function within(of: Spec, body: Body): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {}
  for (const [k, r] of Object.entries(of)) {
    const may = Array.isArray(r), v = body[k]
    if (v === undefined) { if (may) continue; return undefined }
    const x = (may ? (r as readonly [Rule])[0] : r as Rule)(v)
    if (x === undefined) return undefined
    out[k] = x
  }
  return out
}

// ---- projections ----------------------------------------------------------------------------------------------------

/** An answer of an extension, and the person's home, to leave it out. */
export interface ItemsSource { answer: unknown; home: string | undefined }
const rows = (of: S.Shape, v: unknown, home: string | undefined, max = 500): unknown[] => (S.list(of, max)(v, home) ?? []) as unknown[]
const some = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
const pageHead = S.obj({ total: S.num, counts: S.stageCounts, next: S.free, hibernated: S.num, broken: S.num })

/** The document by parts: the head with the first page, its items after; each part says the `stamp` it was read at, so two of different writes are not put together. `bare`: the head alone, for the block of one item. */
function issue_(s: ItemsSource & { after?: string | undefined; bare?: boolean }): Record<string, unknown> {
  const doc = S.issueDoc(s.answer, s.home)
  if (!doc) return {}
  const page = pageOf(doc.rows, (r) => `${r.list}/${r.item.id}`, s.after)
  if (s.bare) return { stamp: '', doc: doc.head, rows: [] }
  const { rev, summary } = doc.head as { rev?: number; summary: { updated: string } }
  return some({ stamp: `${rev ?? 0}|${summary.updated}`, doc: s.after === undefined ? doc.head : undefined, rows: page.rows, more: page.more })
}
const done = (_: ItemsSource): Record<string, never> => ({})
/** Who conducts each desk. */
export const ownersOf = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(rec(v)).filter(([k, x]) => S.id(k, undefined) !== undefined && S.id(x, undefined) !== undefined) as [string, string][])
const acted = (s: ItemsSource): unknown => S.issueActed(s.answer, s.home) ?? {}
const nothing = (_: Record<string, never>): Record<string, never> => ({})

export const ITEMS_RESULTS = {
  'items.issues': (s: ItemsSource) => ({ ...pageHead(s.answer, s.home) as object, issues: rows(S.issueSummary, rec(s.answer).issues, s.home) }),
  'items.issue': issue_,
  'items.issue.activity': (s: ItemsSource) => ({ entries: rows(S.issueLine, s.answer, s.home) }),
  'items.desk-owners': (s: ItemsSource) => ({ owners: ownersOf(s.answer) }),
  // How many files do not read, never which (their reason names the file).
  'items.boards': (s: ItemsSource & { after?: string | undefined }) => {
    const p = pageOf(rows(S.board, rec(s.answer).boards, s.home, 5000) as { id: string }[], (b) => b.id, s.after)
    return some({ boards: p.rows, more: p.more, broken: arr(rec(s.answer).broken, 1000).length })
  },
  'items.board': (s: ItemsSource) => some({ board: S.board(rec(s.answer).board, s.home) }),
  'items.board.issues': (s: ItemsSource) => ({ ...S.obj({ id: S.id, rev: S.num })(s.answer, s.home) as object, stages: rows(S.stagePage, rec(s.answer).stages, s.home) }),
  'items.board.more': (s: ItemsSource) => S.obj({ id: S.id, stage: S.stage, issues: S.list(S.issueSummary), next: S.free })(s.answer, s.home) ?? {},
  'items.board.watch': (s: { forMs: number }) => ({ forMs: s.forMs }),
  'items.board.unwatch': nothing,
  'items.board.folders': (s: ItemsSource) => ({ folders: [...new Set(rows(S.folder, rec(s.answer).folders, s.home, 2000))] }),
  'items.board.handstate': (s: ItemsSource) => ({ issues: rows(S.handLook, rec(s.answer).issues, s.home) }),
  'items.efforts': (s: ItemsSource) => some({ efforts: rows(S.effortSummary, rec(s.answer).efforts, s.home), next: S.free(rec(s.answer).next, s.home) }),
  'items.effort': (s: ItemsSource) => some({ effort: S.effortDoc(s.answer, s.home) }),
  'items.effort.activity': (s: ItemsSource) => ({ entries: rows(S.effortLine, s.answer, s.home) }),
  'items.labels': (s: ItemsSource) => ({ labels: rows(S.label, Array.isArray(s.answer) ? s.answer : rec(s.answer).labels, s.home) }),
  'items.efforts.code': (s: ItemsSource) => ({ efforts: rows(S.effortCode, rec(s.answer).efforts, s.home) }),
  'items.issue.channel': acted, 'items.issue.desk': acted, 'items.issue.mine': acted, 'items.issue.ask': acted, 'items.issue.block': acted, 'items.issue.discuss': acted, 'items.issue.seen': acted,
  'items.issue.vision-seen': acted, 'items.issue.vision-restore': acted, 'items.issue.suspend': acted, 'items.issue.hibernate': acted, 'items.issue.resume': acted, 'items.issue.create': acted,
  'items.board.set': (s: ItemsSource) => some({ board: S.board(rec(s.answer).board, s.home) }),
  // The event brings the effort; the act only says it was done.
  'items.board.choice': done, 'items.effort.ask': done, 'items.effort.note': done, 'items.effort.set': done, 'items.effort.close': done, 'items.effort.reopen': done, 'items.effort.write': done,
  'items.effort.tag': done, 'items.effort.check': done, 'items.effort.unanswer': done, 'items.effort.edit-decision': done, 'items.effort.create': done,
} as const satisfies { readonly [K in keyof typeof ITEMS_CODES]: (src: never) => unknown }

/** The rows of the events are already of the shapes above: the portal makes them as tetherd tells (src/remoted/afar/items.ts). */
type Rows = { rows: readonly unknown[] }
export const ITEMS_EVENTS = {
  'items.issues.changed': (s: Rows) => ({ issues: s.rows }),
  'items.boards.changed': (s: Rows) => ({ boards: s.rows }),
  'items.cards.changed': (s: Rows) => ({ cards: s.rows }),
  'items.efforts.changed': (s: Rows) => ({ efforts: s.rows }),
  'items.labels.changed': (s: Rows) => ({ labels: s.rows }),
  'items.desk-owners.changed': (s: Rows) => ({ owners: s.rows }),
} as const satisfies { readonly [K in (typeof ITEMS_EVT)[keyof typeof ITEMS_EVT]['name']]: (src: never) => unknown }

// ---- what the renderer asks of this family ---------------------------------------------------------------------------

export const ITEMS_ASKS: Asks = {
  'ext issues/list': op('items.issues'),
  ...all('ext', 'issues/read issues/link boards/peek', op('items.issue')),
  'ext issues/activity': op('items.issue.activity'),
  'ext issues/desk-owners': op('items.desk-owners'),
  'ext-event issues/issue': op('items.issues'),
  'ext-event issues/desk-owners': op('items.desk-owners'),
  'ext boards/list': op('items.boards'),
  'ext boards/read': op('items.board'),
  'ext boards/issues': op('items.board.issues'),
  'ext boards/more': op('items.board.more'),
  ...all('ext', 'boards/watch boards/unwatch', op('items.board.watch')),
  'ext boards/folders': op('items.board.folders'),
  'ext boards/handstate': op('items.board.handstate'),
  'ext-event boards/board': op('items.boards'),
  'ext-event boards/board-issue': op('items.board.watch'),
  'ext efforts/list': op('items.efforts'),
  'ext efforts/read': op('items.effort'),
  'ext efforts/activity': op('items.effort.activity'),
  'ext efforts/labels': op('items.labels'),
  ...all('ext', 'efforts/code_many efforts/code', op('items.efforts.code')),
  'ext-event efforts/effort': op('items.efforts'),
  'ext-event efforts/labels': op('items.labels'),

  ...all('ext', 'issues/workflow-list issues/workflow-uses issues/workflow', pending),
  'ext-event issues/workflow': pending,
  ...all('ext', 'issues/attach issues/detach', pending),
  'ext issues/create': op('items.issue.create'),
  'ext issues/resolve': op('issues.resolve'),
  'ext issues/approve': op('issues.approve'),
  'ext issues/return': op('issues.return'),
  'ext issues/set': op('issues.set'),
  'ext issues/close': op('issues.close'),
  'ext issues/reopen': op('issues.reopen'),
  'ext issues/channel': op('items.issue.channel'),
  'ext issues/desk': op('items.issue.desk'),
  'ext issues/item': op('items.issue.mine'),
  'ext issues/ask': op('items.issue.ask'),
  'ext issues/block': op('items.issue.block'),
  'ext issues/discuss': op('items.issue.discuss'),
  'ext issues/seen': op('items.issue.seen'),
  'ext issues/vision-seen': op('items.issue.vision-seen'),
  'ext issues/vision-restore': op('items.issue.vision-restore'),
  'ext issues/suspend': op('items.issue.suspend'),
  'ext issues/hibernate': op('items.issue.hibernate'),
  'ext issues/resume': op('items.issue.resume'),
  'ext boards/set': op('items.board.set'),
  'ext boards/act': op('boards.act', 'issues.resolve', 'items.issue.desk', 'items.issue.suspend', 'items.issue.resume'),
  'ext boards/choice': op('items.board.choice'),
  ...all('ext', 'boards/create boards/remove boards/hand boards/hands', pending),
  'ext efforts/answer': op('efforts.answer'),
  'ext efforts/create': op('items.effort.create'),
  'ext efforts/ask': op('items.effort.ask'),
  'ext efforts/note': op('items.effort.note'),
  'ext efforts/set': op('items.effort.set'),
  'ext efforts/close': op('items.effort.close'),
  'ext efforts/reopen': op('items.effort.reopen'),
  'ext efforts/write': op('items.effort.write'),
  'ext efforts/tag': op('items.effort.tag'),
  'ext efforts/check': op('items.effort.check'),
  'ext efforts/unanswer': op('items.effort.unanswer'),
  'ext efforts/edit_decision': op('items.effort.edit-decision'),
  ...all('ext', 'efforts/owner efforts/label efforts/unlabel efforts/rename_attachment efforts/attach efforts/detach', pending),
  ...all('ext', 'issues/path efforts/path efforts/code_add efforts/code_set efforts/code_remove efforts/code_probe', never('a file or a folder of the machine')),
}
