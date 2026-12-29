// The shapes of an issue, a board and an effort as the screen afar reads them: each an allow list of the extension's own fields,
// by the names the renderer already knows (the phone's flat ones are of ../projection.ts). A field that is not here does not go.
// A text the person may edit and send back goes as it is (`free`); one that is only shown goes without the machine's paths
// (`shown`); what the machine fills (a file, a folder, a worktree, a repository's place on the disk, what an issue uses on the
// machine) goes by its name alone, or not at all.
import { arr, baseName, folderLabel, rec, said, shownText } from '../clean.ts'
import { EFFORT_STATUSES, ISSUE_STAGES } from '../items.ts'

/** Takes a value of the house to what may cross; undefined: it does not go. */
export type Shape = (v: unknown, home: string | undefined) => unknown

const ID = /^[^\u0000-\u001f\u007f\\/]{1,200}$/
const WHEN = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/
/** One text; a longer one is not an item of a list but a document, which has the ceiling of the answer. */
const TEXT_MAX = 200_000
const LIST_MAX = 2000

export const id: Shape = (v) => (typeof v === 'string' && ID.test(v) ? v : undefined)
export const when: Shape = (v) => (typeof v === 'string' && WHEN.test(v) ? v : undefined)
export const free: Shape = (v) => (typeof v === 'string' ? v.slice(0, TEXT_MAX) : undefined)
/** A text somebody wrote and the screen only shows. */
export const shown: Shape = (v, home) => (typeof v === 'string' ? shownText(v.slice(0, TEXT_MAX), home) : undefined)
/** A file, by its name. */
const file: Shape = (v) => (typeof v === 'string' ? baseName(v) || undefined : undefined)
/** A name the machine gives (an agent's, a channel's room): one line, no path. */
export const name: Shape = (v, home) => (typeof v === 'string' ? said(v, 120, home) : undefined)
/** A text the machine wrote (a line of the history), never written back: its lines, each without a path. */
const told: Shape = (v, home) => (typeof v === 'string' ? v.slice(0, TEXT_MAX).split('\n').map((l) => said(l, 4000, home)).join('\n') : undefined)
export const folder: Shape = (v, home) => folderLabel(v, home) || undefined
export const num: Shape = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
export const flag: Shape = (v) => (typeof v === 'boolean' ? v : undefined)
const one = (...of: readonly string[]): Shape => (v) => (of.includes(v as string) ? v : undefined)
export const list = (of: Shape, max = LIST_MAX): Shape => (v, home) => (Array.isArray(v) ? arr(v, max).flatMap((x) => { const y = of(x, home); return y === undefined ? [] : [y] }) : undefined)
/** An object by its fields; without one of `need` it does not go. */
export const obj = (fields: Readonly<Record<string, Shape>>, ...need: string[]): Shape => (v, home) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined
  const from = v as Record<string, unknown>, out: Record<string, unknown> = {}
  for (const [k, of] of Object.entries(fields)) { const x = Object.hasOwn(from, k) ? of(from[k], home) : undefined; if (x !== undefined) out[k] = x }
  return need.every((k) => Object.hasOwn(out, k)) ? out : undefined
}
const either = (...of: Shape[]): Shape => (v, home) => { for (const f of of) { const x = f(v, home); if (x !== undefined) return x } return undefined }

// ---- issues ---------------------------------------------------------------------------------------------------------

export const stage = one(...ISSUE_STAGES)
const resource = one('memory', 'disk', 'internet')
const pauseKind = one('suspended', 'hibernated')
const counts = (...keys: string[]): Shape => obj(Object.fromEntries(keys.map((k) => [k, num])))
export const stageCounts = counts(...ISSUE_STAGES)

export const issueSummary = obj({
  id, number: num, title: free, stage, rest: pauseKind,
  pause: obj({ kind: pauseKind, reason: shown, back: obj({ issue: id, date: when, phrase: shown }), by: id, byName: name, at: when, batch: id, seen: flag, canReturn: flag }, 'kind'),
  owner: id, ownerName: name, to: id, toName: name, openedBy: id, openedByName: name, tags: list(free), channel: id, channelAt: when, desk: id,
  created: when, updated: when, updatedBy: id, updatedByName: name, closedAt: when,
  withYou: num, questions: num, delivered: num, approved: num, deliverables: num,
  counts: counts('planned', 'doing', 'blocked', 'done', 'parked'), milestones: counts('done', 'doing', 'blocked', 'all'),
  now: shown, question: shown, delivery: obj({ id, text: shown, file }, 'id'), askSince: when, outcome: shown, wfFrom: list(id), used: num, started: flag,
  hold: obj({ item: id, text: shown, reason: shown, turn: one('you', 'to', 'owner', 'issue', 'machine'), issue: id, number: num, question: shown, resource, review: when, calls: num, came: flag, free: num }, 'item'),
  stopped: obj({ calls: num }), ask: obj({ at: when, calls: num }),
}, 'id', 'number', 'stage', 'updated')

const common = { id, text: shown, why: shown, at: when, by: id, byName: name, updated: when, updatedBy: id, updatedByName: name, block: flag }
// The suggestion and the options are what an answer sends back.
const question = obj({ ...common, detail: shown, suggestion: free, options: list(free), state: one('open', 'resolved'), answer: free, resolvedAt: when, resolvedBy: id, resolvedByName: name }, 'id', 'state')
const woke = obj({ why: one('issue', 'resource', 'due'), at: when, n: num, free: num, nobody: flag })
const planItem = obj({
  ...common, parent: id, state: one('planned', 'doing', 'blocked', 'done', 'parked'), redo: id, prev: id,
  hold: obj({ reason: shown, way: one('agent', 'to'), plan: shown, wait: obj({ issue: id, number: num, question: id, resource, free: num, date: flag }), review: when, every: num, by: id, byName: name, at: when, woke }),
}, 'id', 'state')
const yours = obj({ ...common, text: free, done: flag }, 'id')
const deliverable = obj({
  ...common, description: shown, passlist: list(obj({ id, text: shown, passed: obj({ at: when, by: id, byName: name }) }, 'id')), milestone: id,
  state: one('planned', 'delivered', 'approved', 'returned', 'parked'), round: num, file, note: shown,
  deliveredAt: when, deliveredBy: id, deliveredByName: name, decidedAt: when, decidedBy: id, decidedByName: name,
}, 'id', 'state')
const rule = obj(common, 'id')
const deviation = obj({ ...common, rule: id }, 'id')

/** The lists of a document, paged; what the issue uses on the machine (`used`: folders and commands) is no list of the screen's. */
export const ISSUE_LISTS = ['questions', 'plan', 'yours', 'deliverables', 'workflow', 'dev'] as const
const ROW: Readonly<Record<(typeof ISSUE_LISTS)[number], Shape>> = { questions: question, plan: planItem, yours, deliverables: deliverable, workflow: rule, dev: deviation }
export interface IssueRow { list: (typeof ISSUE_LISTS)[number]; item: { id: string } }

/** An item by the letter of its id, as the event carries them; what the issue uses (`u…`) has none here. */
export const issueItem: Shape = (v, home) => {
  const key = /^(dev|[qpydr])\d+$/.exec(String(rec(v).id))?.[1]
  const of = { q: question, p: planItem, y: yours, d: deliverable, r: rule, dev: deviation }[key as 'q']
  return of?.(v, home)
}

const issueHead = obj({
  summary: issueSummary, description: free, rev: num, /** `before` is compared with the description, which goes as it is. */ visionChange: obj({ by: id, byName: name, at: when, why: shown, before: free }, 'at'),
  wf: obj({ from: either(id, list(id)), fromName: either(free, list(free)), base: list(free), by: id, at: when }), modelGone: flag,
  attachments: list(obj({ name: file, size: num, at: when, by: id, byName: name, mark: shown, block: flag, id }, 'name')),
  checks: list(obj({ resource, at: when, free: num, up: flag }, 'resource')), ask: obj({ rev: num, at: when, calls: num }, 'at'), block: free,
}, 'summary')
/** A document in two: what goes with its first page, and its items one by one. Undefined for an odd one. */
export function issueDoc(v: unknown, home: string | undefined): { head: Record<string, unknown>; rows: IssueRow[] } | undefined {
  const d = rec(v), head = issueHead(v, home) as Record<string, unknown> | undefined
  if (!head) return undefined
  head.lists = ISSUE_LISTS.filter((l) => Array.isArray(d[l]))
  return { head, rows: ISSUE_LISTS.flatMap((l) => ((list(ROW[l])(d[l], home) ?? []) as { id: string }[]).map((item) => ({ list: l, item }))) }
}
export const issueLine = obj({ at: when, by: id, byName: name, act: id, item: id, text: told, forPerson: flag, waits: id, n: num }, 'n', 'act')
/** What an act answers: the items it touched by id and date, since the event brings them whole. */
export const issueActed = obj({ acted: flag, rev: num, summary: issueSummary, removed: list(id), items: list(obj({ id, updated: when }, 'id')), name: free, state: one('inside', 'typed', 'queued', 'dropped'), unsent: flag, agent: id })

export const issueEvent: Shape = (v, home) => {
  const e = obj({ id, rev: num, summary: issueSummary, items: list(issueItem), removed: list(id), description: flag, attachments: flag }, 'id', 'rev')(v, home) as Record<string, unknown> | undefined
  // Without its summary an event says the issue is gone: one whose summary is odd is not told.
  if (e && rec(v).summary !== undefined && e.summary === undefined) return undefined
  // An event with an item that does not go must not pass for the whole write: without its items, who holds the document reads it again.
  if (e && arr(e.items, LIST_MAX).length !== arr(rec(v).items, LIST_MAX).length) { delete e.items; delete e.removed }
  return e
}

// ---- boards ---------------------------------------------------------------------------------------------------------

export const VIEWS = ['kanban', 'list', 'panel'] as const
export const GROUPS = ['none', 'agent', 'tag', 'desk', 'tidy'] as const
const day: Shape = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined)
const filterFields = {
  me: one('any', 'q', 'd'), agent: obj({ role: one('any', 'owner', 'to', 'opened'), not: flag, v: list(id) }, 'role', 'not', 'v'),
  tags: obj({ how: one('any', 'all', 'none'), v: list(free) }, 'how', 'v'), mom: list(one(...ISSUE_STAGES, 'suspended', 'hibernated')),
  date: obj({ by: one('changed', 'opened'), k: one('0', '7', '30', '>7', '>30', 'range'), a: day, b: day }, 'by', 'k'), text: free, desk: list(id),
}
/** The projects of a filter by their folders' names, once each. */
export const boardFilter: Shape = (v, home) => {
  const f = obj({ ...filterFields, dir: list(folder) })(v, home) as Record<string, unknown> | undefined
  if (f && Array.isArray(f.dir)) f.dir = [...new Set(f.dir)]
  return f
}
export const hand = obj({ id, agent: id, name, ids: list(id), had: list(id), at: when, moved: list(obj({ id, from: id }, 'id')) }, 'id', 'agent', 'ids', 'had', 'at', 'moved')
export const board = obj({
  id, name: free, view: one(...VIEWS), filter: boardFilter, grp: one(...GROUPS), fold: list(free), order: list(id), hands: list(hand), pinDesk: id,
  kn: one('tabs', 'vertical'), look: one('compact'), created: when, updated: when, rev: num,
}, 'id', 'name', 'view', 'filter', 'rev')
export const stagePage = obj({ stage, issues: list(issueSummary), total: num, next: free }, 'stage', 'issues')
export const boardMove = obj({ board: id, id, summary: issueSummary, from: stage }, 'board', 'id')
export const handLook = obj({ id, number: num, title: free, stage, owner: id, withYou: num, paused: flag }, 'id', 'stage')

// ---- efforts --------------------------------------------------------------------------------------------------------

const status = one(...EFFORT_STATUSES)
const twoCounts = obj({ agent: counts('done', 'total'), user: counts('done', 'total') }, 'agent', 'user')
/** The repository by the name of its place, and inside it the last folder alone. */
const repo = obj({ place: id, rel: (v, home) => folderLabel(v, home) }, 'place', 'rel')
export const effortSummary = obj({
  id, title: free, status, owner: (v) => (v === '' ? '' : id(v, undefined)), ownerName: name, desk: id, labels: list(id), now: free, next: free, link: free, channel: id,
  openDecisions: num, question: obj({ id, text: shown, askedByName: name }, 'id'), attachments: num, checklist: twoCounts, updated: when, updatedBy: id, closedAt: when, createdBy: id, channelPending: flag,
}, 'id', 'status', 'owner', 'labels', 'updated')
export const decision = obj({ id, question: free, options: list(free), askedBy: id, askedByName: name, askedAt: when, answer: free, choice: num, answeredBy: id, answeredByName: name, answeredAt: when, rev: num }, 'id', 'question')
const step: Shape = (v, home) => obj({ id, text: shown, state: one('queued', 'doing', 'done'), by: id, byName: name, at: when, items: list(step) }, 'id', 'state')(v, home)
const checklist = obj({ agent: list(step), user: list(step) }, 'agent', 'user')
export const effortLine = obj({ at: when, by: id, byName: name, kind: one('change', 'note'), field: id, from: told, to: told, text: told, n: num }, 'kind')
export const effortDoc = obj({
  effort: obj({
    id, title: free, status, owner: (v) => (v === '' ? '' : id(v, undefined)), ownerName: name, desk: id, labels: list(id), now: free, next: free, link: free, channel: id, request: free, requestFrom: id,
    code: list(obj({ repo, branch: free, delivery: free, pr: free }, 'repo', 'branch')), created: when, createdBy: id, createdByName: name, updated: when, updatedBy: id, updatedByName: name, closedAt: when, channelPending: flag,
  }, 'id', 'status', 'labels'),
  body: free, decisions: list(decision), attachments: list(obj({ name: file, size: num, modified: when }, 'name')), activity: list(effortLine), room: name, checklist, checklistCount: twoCounts,
}, 'effort', 'body', 'decisions')
export const label = obj({ id, text: free, icon: id, fg: free, bg: free, pinned: flag }, 'id', 'text')
/** What git says of a repository, without where it is: not its folder, nor the worktree's. */
const codeState = obj({
  repo, branch: free, delivery: free, pr: free, missing: flag, deliveryBranch: free, deliveryGone: flag, branchGone: flag, ahead: num, subjects: list(shown), merged: flag, mergedBy: one('history', 'patches'),
  pushed: flag, toPush: num, toPull: num, worktree: obj({ dirty: flag, changes: num }, 'dirty'),
}, 'repo', 'branch')
export const effortCode = obj({ id, code: list(codeState) }, 'id', 'code')
