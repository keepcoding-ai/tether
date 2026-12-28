// Issues, boards, efforts and the open notes from afar (tether de bolso, items 5 and 6): the names of the extensions' requests a
// device may reach, the arguments a device may send for each line, rebuilt field by field into the ONE request that line names
// (src/remoted/reach.ts), and the thin notice `items.changed` taken from the events the extensions already send the app. The
// device names an issue, a board or an effort by its id, and a note by the id of the pane that shows it (never by its path:
// the path stays in tetherd, extensions/note/daemon.ts); it never names the extension nor the request. Pure.
//
// The names live here, pure, so tetherd's reach (src/remoted/reach.ts) and the portal read the same ones without loading the
// extensions.

import { FILE_CHUNK_BYTES } from './files.ts'

export const ITEMS_EXT = { issues: 'issues', boards: 'boards', efforts: 'efforts', notes: 'note' } as const

export type ItemsReadOp =
  | 'issues.list' | 'issues.read' | 'issues.activity'
  | 'boards.list' | 'boards.read' | 'boards.issues' | 'boards.more'
  | 'efforts.list' | 'efforts.read' | 'efforts.activity'
  | 'notes.list' | 'notes.read'
export type ItemsWriteOp = 'issues.set' | 'issues.resolve' | 'issues.approve' | 'issues.return' | 'issues.close' | 'issues.reopen' | 'boards.act' | 'efforts.answer' | 'notes.write'
export type ItemsOp = ItemsReadOp | ItemsWriteOp

/** The extension and the request of each line: the line's name is `<extension>.<request>`. */
export const ITEMS_REQUEST = {
  'issues.list': 'list', 'issues.read': 'read', 'issues.activity': 'activity',
  'issues.set': 'set', 'issues.resolve': 'resolve', 'issues.approve': 'approve', 'issues.return': 'return', 'issues.close': 'close', 'issues.reopen': 'reopen',
  'boards.list': 'list', 'boards.read': 'read', 'boards.issues': 'issues', 'boards.more': 'more', 'boards.act': 'act',
  'efforts.list': 'list', 'efforts.read': 'read', 'efforts.activity': 'activity', 'efforts.answer': 'answer',
  'notes.list': 'list', 'notes.read': 'read', 'notes.write': 'write',
} as const satisfies Record<ItemsOp, string>
export const ITEMS_OPS = Object.keys(ITEMS_REQUEST) as ItemsOp[]
export const isItemsOp = (op: string): op is ItemsOp => Object.hasOwn(ITEMS_REQUEST, op)
export const itemsExtOf = (op: ItemsOp): (typeof ITEMS_EXT)[keyof typeof ITEMS_EXT] => ITEMS_EXT[op.slice(0, op.indexOf('.')) as keyof typeof ITEMS_EXT]

/** The ids the extensions make (app/shared/tether-url.ts ISSUE_ID_RE, ITEM_ID_RE, BOARD_ID_RE; app/shared/records/ids.ts SAFE_ID_RE). */
export const ISSUE_ID_RE = /^i_[0-9a-z]{7}$/
export const ITEM_ID_RE = /^(dev|[qpydrv])([1-9]\d*)$/
export const BOARD_ID_RE = /^b_[0-9a-z]{7}$/
export const EFFORT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
/** A note's or a preview's pane (app/shared/notes.ts newNotePanelId, app/shared/preview.ts newPreviewPanelId). */
export const NOTE_PANE_RE = /^(note|preview):[\w.#-]{1,190}$/
/** The `base` of a note's read (extensions/note/daemon.ts): the SHA-256 of the file's bytes, in hex. */
export const NOTE_BASE_RE = /^[0-9a-f]{64}$/
const DECISION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
/** A page's cursor as the extensions give them (an issue's list, a stage's `updated|id`, an effort's list): short, one line. */
const CURSOR_RE = /^[^\u0000-\u001f\u007f]{1,200}$/

/** The issues' stages, in their order (extensions/issues/schema.ts STAGES); projection.ts reads this same list. */
export const ISSUE_STAGES = ['planning', 'impeded', 'doing', 'presenting', 'closed'] as const
export const EFFORT_STATUSES = ['queued', 'doing', 'stalled', 'review', 'done'] as const

/** The most rows one page from afar asks (the extensions' own ceiling is 200; a page must fit one answer, READ_BODY_MAX). */
export const ITEMS_PAGE_MAX = 50
/** The most issues of each stage of a board one read asks. */
export const BOARD_PER_MAX = 20
/** The most activity lines one read asks. */
export const ITEMS_ACTIVITY_MAX = 50
/** The most one text from afar carries: an answer, a note, what was said with an approval (a speech's ceiling). */
export const ITEMS_TEXT_MAX = 4000
/** A title from afar. */
export const ITEMS_TITLE_MAX = 400
/** An issue's description from afar (well under a record; the extension keeps it as the body of ISSUE.md). */
export const ITEMS_DESCRIPTION_MAX = 32_000
/** Tags of an issue from afar, and the characters of each. */
export const ITEMS_TAGS_MAX = 40
const TAG_MAX = 64
/** The acts on a board's issue a device may do (the boards' daemon keeps the same list, REMOTE_ACTS, for a `remote` client). */
export const BOARD_REMOTE_ACTS = ['close', 'reopen', 'answer', 'approve', 'return', 'tags'] as const
/** Items one approval names. */
const APPROVE_MAX = 50
/**
 * The most bytes of a note (or a previewed file) read or written from afar: one chunk of a file (files.ts FILE_CHUNK_BYTES,
 * 160 KiB). Its base64url and the JSON around it fit one answer's READ_BODY_MAX (224 KiB) and one record of the relay; the
 * whole 224 KiB cannot be the file's, since base64 adds a third. A bigger file answers `too-large`.
 */
export const NOTE_FILE_MAX = FILE_CHUNK_BYTES
/** The types of pane whose file a device reaches: the note (read and write) and the three previews (read). */
export const NOTE_PANE_TYPES = ['note', 'md-preview', 'html-preview', 'image-preview'] as const

type Body = Readonly<Record<string, unknown>>
type Args = Record<string, unknown>

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
const oneLineText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v)
const someText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max
/** An issue by its id, or by its number (the person reads both on the screen). */
const issueRef = (v: unknown): string | number | undefined =>
  typeof v === 'string' && ISSUE_ID_RE.test(v) ? v : isInt(v, 1, 1e9) ? v : undefined

/** `limit`/`per`: absent takes the ceiling; present, within it. */
function count(body: Body, key: string, max: number): number | 'bad' {
  const v = body[key]
  if (v === undefined) return max
  return isInt(v, 1, max) ? v : 'bad'
}

/**
 * The request's arguments from the line's strict body, or `bad-request`. The gate already refused any other key; here each
 * value is checked by its rule and copied under the name the extension's request reads. Nothing of the body is spread.
 */
export function itemsArgs(op: ItemsOp, body: Body): Args | 'bad-request' {
  const bad = 'bad-request' as const
  switch (op) {
    case 'issues.list': {
      const out: Args = {}
      const { stage, text, withYou, closed, cursor } = body
      if (stage !== undefined) {
        if (!Array.isArray(stage) || stage.length === 0 || stage.length > ISSUE_STAGES.length || !stage.every((x) => (ISSUE_STAGES as readonly unknown[]).includes(x))) return bad
        out.stage = [...new Set(stage as string[])]
      }
      if (text !== undefined) { if (!oneLineText(text, 200)) return bad; out.text = text }
      if (withYou !== undefined) { if (typeof withYou !== 'boolean') return bad; out.with_you = withYou }
      if (closed !== undefined) { if (typeof closed !== 'boolean') return bad; out.closed = closed }
      if (cursor !== undefined) { if (typeof cursor !== 'string' || !CURSOR_RE.test(cursor)) return bad; out.cursor = cursor }
      const limit = count(body, 'limit', ITEMS_PAGE_MAX)
      if (limit === 'bad') return bad
      return { ...out, limit }
    }
    case 'issues.read': {
      const issue = issueRef(body.issue)
      if (issue === undefined) return bad
      if (body.item !== undefined && !(typeof body.item === 'string' && ITEM_ID_RE.test(body.item))) return bad
      return { issue, ...(body.item !== undefined ? { item: body.item } : {}) }
    }
    case 'issues.activity':
    case 'efforts.activity': {
      const ref = op === 'issues.activity' ? issueRef(body.issue) : (typeof body.effort === 'string' && EFFORT_ID_RE.test(body.effort) ? body.effort : undefined)
      if (ref === undefined) return bad
      const limit = count(body, 'limit', ITEMS_ACTIVITY_MAX)
      if (limit === 'bad') return bad
      if (body.before !== undefined && !isInt(body.before, 0, Number.MAX_SAFE_INTEGER)) return bad
      return { [op === 'issues.activity' ? 'issue' : 'effort']: ref, limit, ...(body.before !== undefined ? { before: body.before } : {}) }
    }
    case 'issues.set': {
      const issue = issueRef(body.issue)
      if (issue === undefined) return bad
      const out: Args = { issue }
      const { title, vision, description, tags } = body
      if (title !== undefined) { if (!oneLineText(title, ITEMS_TITLE_MAX)) return bad; out.title = title }
      if (vision !== undefined) { if (typeof vision !== 'string' || vision.length > ITEMS_DESCRIPTION_MAX) return bad; out.vision = vision }
      if (description !== undefined) { if (typeof description !== 'string' || description.length > ITEMS_DESCRIPTION_MAX) return bad; out.description = description }
      if (tags !== undefined) {
        if (!Array.isArray(tags) || tags.length > ITEMS_TAGS_MAX || !tags.every((t) => oneLineText(t, TAG_MAX))) return bad
        out.tags = [...tags as string[]]
      }
      // A set that changes nothing is no act.
      return Object.keys(out).length > 1 ? out : bad
    }
    case 'issues.resolve': {
      const issue = issueRef(body.issue)
      if (issue === undefined || !(typeof body.item === 'string' && /^q[1-9]\d*$/.test(body.item))) return bad
      // `reopen` alone opens the question again; with an answer, it is answered again in one write.
      if (body.reopen !== undefined && body.reopen !== true) return bad
      if (body.answer === undefined ? !body.reopen : !someText(body.answer, ITEMS_TEXT_MAX)) return bad
      return { issue, item: body.item, ...(body.answer !== undefined ? { answer: body.answer } : {}), ...(body.reopen ? { reopen: true } : {}) }
    }
    case 'issues.approve': {
      const issue = issueRef(body.issue)
      const items = body.items
      if (issue === undefined || !Array.isArray(items) || items.length === 0 || items.length > APPROVE_MAX || !items.every((x) => typeof x === 'string' && /^d[1-9]\d*$/.test(x))) return bad
      if (body.said !== undefined && !someText(body.said, ITEMS_TEXT_MAX)) return bad
      return { issue, items: [...new Set(items as string[])], ...(body.said !== undefined ? { said: body.said } : {}) }
    }
    case 'issues.return': {
      const issue = issueRef(body.issue)
      if (issue === undefined || !(typeof body.item === 'string' && /^d[1-9]\d*$/.test(body.item))) return bad
      if (body.note !== undefined && !someText(body.note, ITEMS_TEXT_MAX)) return bad
      if (body.said !== undefined && !someText(body.said, ITEMS_TEXT_MAX)) return bad
      return { issue, item: body.item, ...(body.note !== undefined ? { note: body.note } : {}), ...(body.said !== undefined ? { said: body.said } : {}) }
    }
    case 'issues.close':
    case 'issues.reopen': {
      const issue = issueRef(body.issue)
      if (issue === undefined) return bad
      if (body.note !== undefined && !someText(body.note, ITEMS_TEXT_MAX)) return bad
      return { issue, ...(body.note !== undefined ? { note: body.note } : {}) }
    }
    case 'boards.list': return {}
    case 'boards.read':
    case 'boards.issues':
    case 'boards.more': {
      if (!(typeof body.board === 'string' && BOARD_ID_RE.test(body.board))) return bad
      if (op === 'boards.read') return { id: body.board }
      const per = count(body, 'per', BOARD_PER_MAX)
      if (per === 'bad') return bad
      if (op === 'boards.issues') return { id: body.board, per }
      if (!(ISSUE_STAGES as readonly unknown[]).includes(body.stage)) return bad
      if (!(typeof body.after === 'string' && CURSOR_RE.test(body.after))) return bad
      return { id: body.board, stage: body.stage, after: body.after, per }
    }
    case 'boards.act': {
      const { issue, item, text, tags } = body
      const act = body.do
      if (!(typeof issue === 'string' && ISSUE_ID_RE.test(issue)) || !(BOARD_REMOTE_ACTS as readonly unknown[]).includes(act)) return bad
      if (text !== undefined && !someText(text, ITEMS_TEXT_MAX)) return bad
      if (act === 'tags') {
        if (item !== undefined || text !== undefined || !Array.isArray(tags) || tags.length > ITEMS_TAGS_MAX || !tags.every((t) => oneLineText(t, TAG_MAX))) return bad
        return { issue, do: act, tags: [...tags as string[]] }
      }
      if (tags !== undefined) return bad
      if (act === 'close' || act === 'reopen') return item === undefined && text === undefined ? { issue, do: act } : bad
      // An answer names a question; an approval and a return name a delivery.
      const itemRe = act === 'answer' ? /^q[1-9]\d*$/ : /^d[1-9]\d*$/
      if (!(typeof item === 'string' && itemRe.test(item))) return bad
      if (act === 'approve' && text !== undefined) return bad
      return { issue, do: act, item, ...(text !== undefined ? { text } : {}) }
    }
    case 'efforts.list': {
      const out: Args = {}
      if (body.status !== undefined) { if (!(EFFORT_STATUSES as readonly unknown[]).includes(body.status)) return bad; out.status = body.status }
      if (body.cursor !== undefined) { if (typeof body.cursor !== 'string' || !CURSOR_RE.test(body.cursor)) return bad; out.cursor = body.cursor }
      const limit = count(body, 'limit', ITEMS_PAGE_MAX)
      if (limit === 'bad') return bad
      return { ...out, limit }
    }
    case 'efforts.read':
      return typeof body.effort === 'string' && EFFORT_ID_RE.test(body.effort) ? { effort: body.effort } : bad
    case 'efforts.answer': {
      const { effort, decision, answer, choice, rev } = body
      if (!(typeof effort === 'string' && EFFORT_ID_RE.test(effort)) || !(typeof decision === 'string' && DECISION_ID_RE.test(decision))) return bad
      // One of the two: the words of an open question, or the index of an option (0-based, as the extension counts them).
      if ((answer === undefined) === (choice === undefined)) return bad
      if (answer !== undefined && !someText(answer, ITEMS_TEXT_MAX)) return bad
      if (choice !== undefined && !isInt(choice, 0, 63)) return bad
      if (rev !== undefined && !isInt(rev, 0, 1e6)) return bad
      return { effort, decision, ...(answer !== undefined ? { answer } : {}), ...(choice !== undefined ? { choice } : {}), ...(rev !== undefined ? { rev } : {}) }
    }
    case 'notes.list': return {}
    case 'notes.read':
      return typeof body.paneId === 'string' && NOTE_PANE_RE.test(body.paneId) ? { paneId: body.paneId } : bad
    case 'notes.write': {
      const { paneId, text, base } = body
      if (!(typeof paneId === 'string' && NOTE_PANE_RE.test(paneId)) || !(typeof base === 'string' && NOTE_BASE_RE.test(base))) return bad
      // The bytes are counted again at tetherd (UTF-8); here the text cannot pass the ceiling in UTF-16 units either.
      if (typeof text !== 'string' || text.length > NOTE_FILE_MAX) return bad
      return { paneId, text, base }
    }
  }
}

/** What the audit names as the act's target: the issue, the board, the effort or the note's pane (never a text nor a path). */
export function itemsTarget(args: Args): string {
  const t = args.issue ?? args.id ?? args.effort ?? args.paneId
  return typeof t === 'string' || typeof t === 'number' ? String(t) : ''
}

// ---- the thin notice `items.changed`

export type ItemKind = 'issue' | 'board' | 'effort' | 'note'
export interface ItemsChanged { kind: ItemKind; id: string }

/**
 * The extensions' events to the app that say an issue, a board or an effort changed (or went): `issues`/`issue` (the issues'
 * store, extensions/issues/daemon.ts), `boards`/`board` (the boards' store, extensions/boards/daemon.ts), `efforts`/`effort`
 * (the efforts' store, extensions/efforts/daemon.ts), `note`/`note` (a note's file written by the app or from afar, by the
 * pane that shows it, extensions/note/daemon.ts). Only the kind and the id are taken from the payload; anything else, or an id
 * of an odd shape, makes no notice.
 */
export function itemsChangedOf(ext: string, name: string, payload: unknown): ItemsChanged | undefined {
  const id = payload && typeof payload === 'object' ? (payload as { id?: unknown }).id : undefined
  if (typeof id !== 'string') return undefined
  if (ext === ITEMS_EXT.issues && name === 'issue' && ISSUE_ID_RE.test(id)) return { kind: 'issue', id }
  if (ext === ITEMS_EXT.boards && name === 'board' && BOARD_ID_RE.test(id)) return { kind: 'board', id }
  if (ext === ITEMS_EXT.efforts && name === 'effort' && EFFORT_ID_RE.test(id)) return { kind: 'effort', id }
  if (ext === ITEMS_EXT.notes && name === 'note' && NOTE_PANE_RE.test(id)) return { kind: 'note', id }
  return undefined
}
