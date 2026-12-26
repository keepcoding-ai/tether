// The shapes of an issue, as zod schemas; every type is inferred from its schema. Three families: what the disk keeps
// (ISSUE.md's front matter, items.json, index.json, the activity's lines), what leaves the daemon (the summary, the event, the
// full document) and the arguments of each verb, which are also the screen's requests. Schemas say shape only: limits, states
// that fit and who may do what are the rules' (rules.ts, plan-rules.ts, item-rules.ts). `readStored` and `readArgs` are the two
// doors: what does not fit becomes an IssueError that names the file or the verb, the field, the value seen and what to do.
import { z } from 'zod'
import { ATTACHMENT_PREFIX } from '../../app/shared/tether-url.ts'
import { REVIEW_STAYS } from './hold-view.ts'
import { CHECK_ID_RE, cut, ISSUE_ID_RE, IssueError, ITEM_ID_RE, ITEM_MARK, numberOfId } from './rules.ts'

export const SECTIONS = ['questions', 'plan', 'yours', 'deliverables'] as const
/** The issue's workflow: its rules (ids r1, r2…) and the deviations from them (dev1…). Lists of items like the sections, but written only by the verb `workflow`. */
export const WORKFLOW_LISTS = ['workflow', 'dev'] as const
export const LISTS = [...SECTIONS, ...WORKFLOW_LISTS] as const
/** The lists `read` gives by name: LISTS and what the issue uses on the machine. */
export const READ_SECTIONS = [...LISTS, 'used'] as const
export const PLAN_STATES = ['planned', 'doing', 'blocked', 'done', 'parked'] as const
export const DELIVERABLE_STATES = ['planned', 'delivered', 'approved', 'returned', 'parked'] as const
export const STAGES = ['planning', 'impeded', 'doing', 'presenting', 'closed'] as const
/** The two pauses: `suspended` stays in sight (marked), `hibernated` leaves the default list and counts. */
export const PAUSES = ['suspended', 'hibernated'] as const
/** Between two versions of a part: `keep` the one in the folder, `take` the one written here, `join` a text the person writes from both. */
export const CHOICES = ['keep', 'take', 'join'] as const
/** What of the machine an impediment may wait for. */
export const RESOURCES = ['memory', 'disk', 'internet'] as const

const Text = z.string().min(1)
/** When something happened: an ISO date and time. */
const At = z.string().datetime({ offset: true })
/** A day (`2026-12-20`) or a moment (`2026-12-20T09:00:00Z`): when an issue may come back. */
const BackDate = z.string().refine((s) => /^\d{4}-\d{2}-\d{2}(T.+)?$/.test(s) && !Number.isNaN(Date.parse(s)), 'uma data como 2026-12-20 ou 2026-12-20T09:00:00Z')
const IssueId = z.string().regex(ISSUE_ID_RE, 'id de issue, como i_ab12cd3')
const idOf = (letter: string, example: string) => z.string().regex(new RegExp(`^${letter}[1-9]\\d*${ITEM_MARK}$`), `id de item, como ${example}`)
const PlanId = idOf('p', 'p3')
const DeliverableId = idOf('d', 'd3')
/** A check of a passlist: numbered by the document's counter, but not an item of any list (the core's ITEM_ID_RE does not know it). */
const CheckId = idOf('c', 'c7')
/** What the verb `item` changes: items, and checks of a passlist. */
const ItemOrCheckId = z.string().regex(new RegExp(`${ITEM_ID_RE.source}|${CHECK_ID_RE.source}`), 'id de item, como p3, ou de verificação, como c7')
const ItemId = z.string().regex(ITEM_ID_RE, 'id de item, como p3')
/** What can have a block: an item, or an attachment by the key the links use (`file:<name>`); whether the name serves is the store's to say. */
const BlockKey = z.string().regex(new RegExp(`${ITEM_ID_RE.source}|^${ATTACHMENT_PREFIX}`), 'id de item, como p3, ou um anexo, como file:relatorio.pdf')
const RuleId = idOf('r', 'r3')
const UsedId = idOf('u', 'u3')
const Count = z.number().int().nonnegative()

// ---- items.json ------------------------------------------------------------------------------

/** What every item has. `at`, `by`, `byName`: who wrote it and when; `updated`: its last change. */
const common = { text: Text, why: Text.optional(), at: At, by: Text, byName: z.string(), updated: At, /** Who made the last change (the one `updated` dates); old files have none. */ updatedBy: Text.optional(), updatedByName: z.string().optional(), /** The item has a markdown block: blocks/<id>.md in the issue's folder, read only when asked. */ block: z.literal(true).optional() }

export const Question = z.object({
  id: idOf('q', 'q3'), ...common,
  detail: Text.optional(), suggestion: Text.optional(), options: z.array(Text).optional(),
  state: z.enum(['open', 'resolved']),
  answer: Text.optional(), resolvedAt: At.optional(), resolvedBy: Text.optional(), resolvedByName: z.string().optional(),
}).strict()

/** What an impediment waits for: exactly one. `issue`: another one closes (`number` is its number, kept here because it never changes; 0: it has none yet); `question`: one of this issue is answered; `resource`: the machine has it (`free` GB, for memory and disk); `date`: only the deadline. */
const HoldWait = z.object({ issue: IssueId.optional(), number: z.number().int().min(0).optional(), question: idOf('q', 'q3').optional(), resource: z.enum(RESOURCES).optional(), free: z.number().positive().optional(), date: z.literal(true).optional() }).strict()
  .refine((w) => [w.issue, w.question, w.resource, w.date].filter((v) => v !== undefined).length === 1, 'um só de issue, question, resource e date')
  .refine((w) => (w.number !== undefined) === (w.issue !== undefined), 'number (o número da issue) com issue, e só com ela')
  .refine((w) => (w.free !== undefined) === (w.resource === 'memory' || w.resource === 'disk'), 'free (GB) com resource memory ou disk, e só com eles')

/** The tether called the owner (daemon/hold-clock.ts): what for (the awaited issue closed, the resource fits, the time passed), when it last did, and how many calls had no answer so far. `free`: the GB found, when a resource that has GB fit. `nobody`: there was no owner to call, so nobody was. */
export const Woke = z.object({ why: z.enum(['issue', 'resource', 'due']), at: At, n: z.number().int().min(1), free: z.number().nonnegative().optional(), nobody: z.literal(true).optional() }).strict()

/** The impediment of a blocked leaf: why, the way out, and when it must be reviewed. `way`: the agent solves it (`plan` says how), or whom the issue is for does, by answering a question. `every`: the minutes the deadline was set with, which suggest the next one and space the calls. `woke`: gone when the impediment changes. */
export const Hold = z.object({
  reason: Text, way: z.enum(['agent', 'to']), plan: Text.optional(), wait: HoldWait, review: At, every: z.number().int().min(1), by: Text, byName: z.string(), at: At, woke: Woke.optional(),
}).strict().refine((h) => (h.way === 'agent' ? h.plan !== undefined : h.wait.question !== undefined), 'plan quando way é agent, ou wait.question quando way é to')

/** `state` is the leaf's own. A group's is derived from its children (`derivePlan`), and only `parked` counts when written on it. */
export const PlanItem = z.object({
  id: PlanId, ...common,
  parent: PlanId.optional(), state: z.enum(PLAN_STATES),
  /** Only on a `blocked` leaf, and gone when it leaves that state. Old blocked leaves have none (`holdOf`). */
  hold: Hold.optional(),
  /** The returned deliverable this item is the rework of. */
  redo: DeliverableId.optional(),
}).strict()

export const Yours = z.object({ id: idOf('y', 'y3'), ...common, done: z.boolean() }).strict()

/** One check of a passlist; `passed`: the agent ran it on the finished piece and it held. */
export const Check = z.object({ id: CheckId, text: Text, passed: z.object({ at: At, by: Text, byName: z.string() }).strict().optional() }).strict()

/** `text` is the deliverable's name; `passlist`: what the agent verifies on the finished piece before delivering it. The facts of the round in course (`deliveredAt`, `decidedAt`…) start again at each delivery, but a redelivery keeps the `note` and `decidedBy*` of the return it answers; approving clears `note`. */
export const Deliverable = z.object({
  id: DeliverableId, ...common,
  description: Text.optional(), passlist: z.array(Check).default([]), milestone: PlanId.optional(), state: z.enum(DELIVERABLE_STATES), round: z.number().int().min(1),
  /** The attachment of this issue to look at before approving, by its name as the folder spells it. */
  file: Text.optional(),
  note: Text.optional(),
  deliveredAt: At.optional(), deliveredBy: Text.optional(), deliveredByName: z.string().optional(),
  decidedAt: At.optional(), decidedBy: Text.optional(), decidedByName: z.string().optional(),
}).strict()

/** A rule of the issue's workflow: `text` is the rule. */
export const WfRule = z.object({ id: RuleId, ...common }).strict()

/** A deviation: the owner did it differently (`text`, what) and says why; `rule` is the one it departs from. */
export const Deviation = z.object({ id: z.string().regex(new RegExp(`^dev[1-9]\\d*${ITEM_MARK}$`), 'id de desvio, como dev3'), ...common, why: Text, rule: RuleId.optional() }).strict()

/** `in-use`; then how it ended: `clean` (undone), `kept` (it became an attachment, `file`) or `left` (it stayed, and `left` says why). */
export const USED_STATES = ['in-use', 'clean', 'kept', 'left'] as const

/**
 * Something the issue uses on the machine, raised by its owner, who gives it back (used-rules.ts): `text` is what it is. Not one of
 * LISTS: only the verb `resource` writes it, and the tab has no row for it.
 */
export const Used = z.object({
  id: UsedId, ...common,
  /** A free word; `folder` and `file` are the ones the tether knows how to undo. */
  kind: Text, where: Text,
  /** How it is undone; absent only for a folder or a file. */
  undo: Text.optional(),
  /** Until when it serves: an item of the plan, or words. */
  until: z.object({ milestone: PlanId.optional(), words: Text.optional() }).strict().refine((u) => (u.milestone === undefined) !== (u.words === undefined), 'milestone ou words, um dos dois'),
  state: z.enum(USED_STATES),
  endedAt: At.optional(), endedBy: Text.optional(), endedByName: z.string().optional(), left: Text.optional(), file: Text.optional(),
}).strict()

/** Where the rules came from: a shared workflow (its id and the name it had) and the model's rules as applied, to say what changed here. */
const OneOrMany = z.union([Text, z.array(Text)])
export const Wf = z.object({ from: OneOrMany.optional(), fromName: OneOrMany.optional(), base: z.array(Text).optional(), by: Text.optional(), at: At.optional() }).strict()

/** A shared workflow's file (<home>/issues/workflows/<id>.json): a model the issues copy, never follow live. `by` is the name of who saved it last. */
export const SharedWorkflow = z.object({ id: z.string().regex(/^w_[0-9a-z]{7}$/), name: Text, line: z.string(), rules: z.array(Text), by: z.string(), at: At }).strict()
export type SharedWorkflow = z.infer<typeof SharedWorkflow>

/** An old name in the `Name: description` form splits at its first ": ", when the name is short and both sides say something. */
const OLD_NAME_MAX = 80
const LIST_MARKER = /^(?:[-*]|\d+[.)])(?:\s+|$)/

/**
 * items.json of before the passlist, brought to today's shape as it is read (pure and deterministic; written only when something
 * else writes the file). A deliverable with no `passlist` is old: each line of its `how` becomes a check, without a mark, and its
 * text may split into name and description. Nothing is cut; what does not look like the old shape goes on to be refused.
 */
function migrateItems(raw: unknown): unknown {
  const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
  if (!isObject(raw) || !Array.isArray(raw.deliverables) || !Number.isInteger(raw.next)) return raw
  if (!raw.deliverables.some((d) => isObject(d) && d.passlist === undefined)) return raw
  let next = raw.next as number
  const deliverables = raw.deliverables.map((d: unknown) => {
    if (!isObject(d) || d.passlist !== undefined) return d
    const { how, ...out } = d
    // A `how` that is no text is left where it is, for the refusal to name it.
    if (how !== undefined && (typeof how !== 'string' || how === '')) return d
    const lines = (how ?? '').split(/\r?\n/).map((l) => l.trim().replace(LIST_MARKER, '').trim()).filter((l) => l !== '')
    const at = typeof out.text === 'string' ? out.text.indexOf(': ') : -1
    if (at > 0 && out.description === undefined) {
      const text = out.text as string
      const name = text.slice(0, at).trim()
      const description = text.slice(at + 2).trim()
      if (name !== '' && name.length <= OLD_NAME_MAX && description !== '') Object.assign(out, { text: name, description })
    }
    return { ...out, passlist: lines.map((text) => ({ id: `c${next++}`, text })) }
  })
  return { ...raw, next, deliverables }
}

/**
 * items.json. Strict at every level: a key this version does not know is refused, never dropped by the next write. `next` is
 * the number of the next item of any section. The plan is flat, in the order it reads: a parent, then its whole branch.
 */
export const ItemsDoc = z.preprocess(migrateItems, z.object({
  version: z.literal(1), rev: Count, next: z.number().int().min(1), updated: At, updatedBy: Text, updatedByName: z.string(),
  questions: z.array(Question), plan: z.array(PlanItem), yours: z.array(Yours), deliverables: z.array(Deliverable),
  /** Absent in the files older than workflows: read as empty. */
  workflow: z.array(WfRule).default([]), dev: z.array(Deviation).default([]), wf: Wf.optional(),
  /** What the issue uses on the machine. Absent in the files older than it: read as empty. */
  used: z.array(Used).default([]),
  /** The calls made because the issue stopped with nothing on the record that brings it back (`watchOf`); gone at the next act on the items, unless a step blocked with no impediment remains. */
  stopped: Woke.optional(),
}).strict().superRefine((doc, ctx) => {
  const seen = new Set<string>()
  for (const section of [...LISTS, 'used'] as const) {
    doc[section].forEach((item, i) => {
      const path = [section, i, 'id']
      if (seen.has(item.id)) ctx.addIssue({ code: 'custom', path, message: 'um id que nenhum outro item tenha' })
      if (numberOfId(item.id) >= doc.next) ctx.addIssue({ code: 'custom', path, message: `um id menor que o contador next (${doc.next})` })
      seen.add(item.id)
    })
  }
  doc.deliverables.forEach((d, i) => d.passlist.forEach((check, j) => {
    const path = ['deliverables', i, 'passlist', j, 'id']
    if (seen.has(check.id)) ctx.addIssue({ code: 'custom', path, message: 'um id que nenhuma outra verificação tenha' })
    if (numberOfId(check.id) >= doc.next) ctx.addIssue({ code: 'custom', path, message: `um id menor que o contador next (${doc.next})` })
    seen.add(check.id)
  }))
  // The branch being read, from the first level down: a parent that is not in it is missing, comes later, or had its branch broken.
  const branch: string[] = []
  doc.plan.forEach((item, i) => {
    while (branch.length > 0 && branch.at(-1) !== item.parent) branch.pop()
    if (item.parent !== undefined && branch.length === 0) ctx.addIssue({ code: 'custom', path: ['plan', i, 'parent'], message: 'o id de um item que venha antes, com este dentro do ramo dele' })
    branch.push(item.id)
  })
}))

// ---- ISSUE.md --------------------------------------------------------------------------------

/** When a paused issue may come back, as the person or the agent said it: another issue (an id, once resolved), a date, or words that never compute. */
export const PauseBack = z.object({ issue: IssueId.optional(), date: BackDate.optional(), phrase: Text.optional() }).strict()

/** The pause on the record: why, when it may come back, who paused it and when. `batch`: the id shared by everything one call with a filter paused. */
export const Pause = z.object({
  kind: z.enum(PAUSES), reason: Text.optional(), back: PauseBack.optional(), by: Text, byName: z.string(), at: At, batch: Text.optional(),
  /** The person opened the issue after an agent paused it: until then the pause waits for her (`withYou`). */
  seen: z.literal(true).optional(),
}).strict()

/** An agent changed a vision that is not its own and the vision's owner has not seen it yet: who, when, why, and the block as that owner last saw it, title included. */
export const VisionChange = z.object({ by: Text, byName: z.string(), at: At, why: Text, before: Text }).strict()

/** The issue's own properties, as the rules use them. The description is the body of the file and goes apart. */
export const Issue = z.object({
  id: IssueId, number: z.number().int().min(1), title: Text,
  owner: Text.optional(), ownerName: z.string().optional(), to: Text, toName: z.string(),
  openedBy: Text, openedByName: z.string(), tags: z.array(Text), channel: Text.optional(), desk: Text.optional(),
  /** When the issue was tied to the channel it is in (the last tie or move); issues tied before this was written have none, and count from `created`. */
  channelAt: At.optional(),
  created: At, updated: At,
  /** Who made the last change (the one `updated` dates); old files have none. */
  updatedBy: Text.optional(), updatedByName: z.string().optional(),
  closedAt: At.optional(), closedBy: Text.optional(), closedByName: z.string().optional(),
  /** What the closing said (the first line of its note, short): the outcome the list shows on a closed row. Gone when the issue reopens. */
  closedNote: Text.optional(),
  /** When the issue started, or `false` when somebody took it back to planning. Absent in old files: their items tell (`startedOf`). */
  started: z.union([At, z.literal(false)]).optional(),
  pause: Pause.optional(),
  visionChange: VisionChange.optional(),
  /** Keys of the front matter the model does not know, written back as they came. */
  extra: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
}).strict()

/** The front matter as the codec gives and takes it: flat, every value text or a list of texts. */
export type FrontMatter = Record<string, string | string[]>

/** The front matter's key of each property, in the order they are written. What is away is each machine's own reading of the issue, never written. */
const KEY: Record<Exclude<keyof Issue, 'extra' | 'pause' | 'visionChange' | 'deskName' | 'away' | 'twin'>, string> = {
  id: 'id', number: 'number', title: 'title', owner: 'owner', ownerName: 'owner_name', to: 'to', toName: 'to_name',
  openedBy: 'opened_by', openedByName: 'opened_by_name', tags: 'tags', channel: 'channel', channelAt: 'channel_at', desk: 'desk', created: 'created', updated: 'updated', updatedBy: 'updated_by', updatedByName: 'updated_by_name',
  closedAt: 'closed', closedBy: 'closed_by', closedByName: 'closed_by_name', closedNote: 'closed_note', started: 'started',
}
const PROPS = Object.keys(KEY) as (keyof typeof KEY)[]

/** The pause is a nested object but the front matter is flat: one key per field, all starting `pause`. */
const PAUSE_KEY = {
  kind: 'pause', reason: 'pause_reason', by: 'pause_by', byName: 'pause_by_name', at: 'pause_at', batch: 'pause_batch', seen: 'pause_seen',
  'back.issue': 'pause_back_issue', 'back.date': 'pause_back_date', 'back.phrase': 'pause_back_phrase',
} as const
const PAUSE_KEYS = Object.values(PAUSE_KEY) as string[]

/** The same for the change of the vision. An older tether keeps these keys as unknown ones. */
const VISION_KEY = { by: 'vision_changed_by', byName: 'vision_changed_by_name', at: 'vision_changed_at', why: 'vision_changed_why', before: 'vision_before' } as const
const VISION_FIELDS = Object.keys(VISION_KEY) as (keyof VisionChange)[]

/** The key in the file a path of the model means, for the words of a refusal. */
function keyOfPath(path: readonly (string | number)[]): string {
  if (path[0] === 'pause') return PAUSE_KEY[path.slice(1).join('.') as keyof typeof PAUSE_KEY] ?? path.join('.')
  if (path[0] === 'visionChange') return VISION_KEY[path[1] as keyof VisionChange] ?? path.join('.')
  return KEY[path[0] as keyof typeof KEY] ?? path.join('.')
}

function readPause(meta: FrontMatter): Record<string, unknown> | undefined {
  const text = (key: string): string | undefined => { const v = meta[key]; return typeof v === 'string' && v !== '' ? v : undefined }
  if (PAUSE_KEYS.every((k) => text(k) === undefined)) return undefined
  const back = { issue: text(PAUSE_KEY['back.issue']), date: text(PAUSE_KEY['back.date']), phrase: text(PAUSE_KEY['back.phrase']) }
  const present = Object.fromEntries(Object.entries(back).filter(([, v]) => v !== undefined))
  const by = text(PAUSE_KEY.by)
  return {
    kind: text(PAUSE_KEY.kind), reason: text(PAUSE_KEY.reason), by, byName: text(PAUSE_KEY.byName) ?? by, at: text(PAUSE_KEY.at), batch: text(PAUSE_KEY.batch), seen: meta[PAUSE_KEY.seen] === 'true' ? true : undefined,
    ...(Object.keys(present).length > 0 ? { back: present } : {}),
  }
}

function pauseFrontMatter(pause: Pause): FrontMatter {
  const out: FrontMatter = { [PAUSE_KEY.kind]: pause.kind }
  const put = (key: string, value: string | undefined): void => { if (value !== undefined) out[key] = value }
  put(PAUSE_KEY.reason, pause.reason)
  put(PAUSE_KEY['back.issue'], pause.back?.issue); put(PAUSE_KEY['back.date'], pause.back?.date); put(PAUSE_KEY['back.phrase'], pause.back?.phrase)
  put(PAUSE_KEY.by, pause.by); put(PAUSE_KEY.byName, pause.byName); put(PAUSE_KEY.at, pause.at); put(PAUSE_KEY.batch, pause.batch); put(PAUSE_KEY.seen, pause.seen ? 'true' : undefined)
  return out
}

/** The mark, when it is whole: with a key missing (an older tether may lose one as it writes) there is nothing to go back to, and the issue still opens. */
function readVisionChange(meta: FrontMatter): Record<string, unknown> | undefined {
  const raw: Record<string, unknown> = Object.fromEntries(VISION_FIELDS.map((f) => [f, meta[VISION_KEY[f]] || undefined]))
  raw.byName ??= raw.by
  return VISION_FIELDS.some((f) => raw[f] === undefined) ? undefined : raw
}

/** The issue in the front matter of `file`. An empty value is an absent one; an absent name is the id it names. */
export function readIssue(meta: FrontMatter, file: string): Issue {
  const raw: Record<string, unknown> = {}
  const known = new Set<string>([...Object.values(KEY), ...PAUSE_KEYS, ...Object.values(VISION_KEY)])
  const pause = readPause(meta)
  if (pause) raw.pause = Object.fromEntries(Object.entries(pause).filter(([, v]) => v !== undefined))
  const change = readVisionChange(meta)
  if (change) raw.visionChange = change
  for (const prop of PROPS) {
    const value = meta[KEY[prop]]
    if (value === undefined || value === '') continue
    raw[prop] = prop === 'number' && /^\d+$/.test(String(value)) ? Number(value) : prop === 'tags' && typeof value === 'string' ? [value] : prop === 'started' && value === 'false' ? false : value
  }
  raw.tags ??= []
  raw.toName ??= raw.to
  raw.openedByName ??= raw.openedBy
  const extra = Object.entries(meta).filter(([key]) => !known.has(key))
  if (extra.length > 0) raw.extra = Object.fromEntries(extra)
  return readStored(Issue, raw, file, keyOfPath)
}

export function issueFrontMatter(issue: Issue): FrontMatter {
  const meta: FrontMatter = {}
  for (const prop of PROPS) {
    const value = issue[prop]
    if (value !== undefined) meta[KEY[prop]] = typeof value === 'number' || typeof value === 'boolean' ? String(value) : value
  }
  return { ...meta, ...issue.pause ? pauseFrontMatter(issue.pause) : {}, ...issue.visionChange ? Object.fromEntries(VISION_FIELDS.map((f) => [VISION_KEY[f], issue.visionChange![f]])) : {}, ...issue.extra }
}

// ---- activity.jsonl, summary, index.json, event ----------------------------------------------

/** One line of activity.jsonl. `act` is open on purpose: an older tether must still show what a newer one wrote. */
export const ActivityEntry = z.object({ at: At, by: Text, byName: z.string(), act: Text, item: ItemId.optional(), text: z.string(),
  /** An agent did something the person must know of (an agent paused the issue): the screen shows it to her. */
  forPerson: z.literal(true).optional(),
  /** The act left the step `item` waiting for this open question, which it was not waiting for before: whom the issue is for is told (`noticesOf`). */
  waits: idOf('q', 'q3').optional() })

export const PlanCounts = z.object({ planned: Count, doing: Count, blocked: Count, done: Count, parked: Count })

export const MilestoneCounts = z.object({ done: Count, doing: Count, blocked: Count, all: Count })

/** The pause as the list and the screen carry it. `canReturn` is computed when read or listed, never stored: another issue closed, or a date passed. */
export const SummaryPause = Pause.extend({ canReturn: z.boolean().optional() })

export const Summary = z.object({
  id: IssueId, /** 0: it has none yet (born with the sync on and no block of numbers confirmed). */ number: z.number().int().min(0), title: Text, stage: z.enum(STAGES), /** What the pause's kind says, derived from `pause` (its only source): the panels that only need to know whether it rests read this. */ rest: z.enum(PAUSES).optional(), pause: SummaryPause.optional(),
  owner: Text.optional(), ownerName: z.string().optional(), to: Text, toName: z.string(), openedBy: Text, openedByName: z.string(),
  tags: z.array(Text), channel: Text.optional(), /** As in `Issue`: absent, the tie counts from `created`. */ channelAt: At.optional(), desk: Text.optional(), created: At, updated: At, /** Who made the last change (absent in summaries written before it, and when nobody is known). */ updatedBy: Text.optional(), updatedByName: z.string().optional(), closedAt: At.optional(),
  /** What waits for the person; open questions; deliverables waiting, approved, and all but the parked. */
  withYou: Count, questions: Count, delivered: Count, approved: Count, deliverables: Count,
  /** The plan's leaves by state. */
  counts: PlanCounts,
  /** The plan's first level by state, as the issue's screen counts it; absent when the plan has no milestones. */
  milestones: MilestoneCounts.optional(),
  /** The first leaf being done, and the first open question. */
  now: z.string().optional(), question: z.string().optional(),
  /** The delivery that has waited for the person the longest (an open issue that is for her), with the attachment to look at. */
  delivery: z.object({ id: DeliverableId, text: z.string(), file: z.string().optional() }).optional(),
  /** Since when the oldest thing waits for the person (an open question, a delivery to check, a pause she has not seen); absent when `withYou` is 0. */
  askSince: At.optional(),
  /** What the closing said, when it said anything (closed issues only). */
  outcome: z.string().optional(),
  /** The ids of the shared workflows the issue's rules were copied from (`wf.from`); absent when it follows none. */
  wfFrom: z.array(Text).optional(),
  /** How many things of the machine the issue has in use; absent when none. */
  used: z.number().int().min(1).optional(),
  /** The issue has started and was not taken back to planning. Absent only in entries of an older shape. */
  started: z.boolean().optional(),
  /** The impediment that shows first (open issues): the step, why, and whose turn it is (the person's, the agent the issue is for, the owner's, another issue's, the machine's). No `review`: a step blocked before impediments were kept. */
  hold: z.object({
    item: PlanId, text: z.string(), reason: z.string(), turn: z.enum(['you', 'to', 'owner', 'issue', 'machine']),
    issue: IssueId.optional(), /** The number of `issue`. */ number: z.number().int().min(0).optional(), question: z.string().optional(), resource: z.enum(RESOURCES).optional(), review: At.optional(),
    /** The calls the owner has not answered (`Woke.n`); absent when there was none. */ calls: Count.optional(), /** What it waited for came, and the calls are for that. */ came: z.literal(true).optional(), /** The GB found then. */ free: z.number().nonnegative().optional(),
  }).optional(),
  /** The calls the owner has not answered about what has nothing on the record to bring it back (`ItemsDoc.stopped`), open issues only; 0: the time came and there was no owner to call; absent when it did not come. */
  stopped: z.object({ calls: Count }).optional(),
  /**
   * What the tether asks the owner about what has nothing on the record to bring it back: with no `calls`, `at` is when it will ask;
   * else when it last did, and how many times. Worked out as the summary leaves the store, never stored: it depends on the clock and
   * on there being a pane to ask. Absent when there is nothing to ask, or nobody.
   */
  ask: z.object({ at: At, calls: z.number().int().min(1).optional() }).optional(),
  /** How many versions written on this machine lost to another one's and wait for the person to choose; they are in `withYou` too, and in `askSince`. Put in as the summary leaves the store, never stored: only this machine has them. */
  choices: z.number().int().min(1).optional(),
  /** Another issue has the same number, given on another machine before the two met: a call names this one by its id. Put in as the summary leaves the store, never stored. */
  twin: z.literal(true).optional(),
  /**
   * What the issue names and this machine does not have (away-rules.ts): the owner and whom it is for, when they are agents of
   * another machine; the channel and the desk, by the name they have there; how many things are in use on other machines. Absent
   * when all of it is here.
   */
  away: z.object({ owner: z.literal(true).optional(), to: z.literal(true).optional(), channel: z.string().optional(), desk: z.string().optional(), used: z.number().int().min(1).optional() }).optional(),
  /**
   * The machines of the owner, of whom it is for and of whom opened it, each one only when it is an agent of another machine: an id
   * of a pane means something only there. Absent when none is, and in an issue that does not travel.
   */
  awayOn: z.object({ owner: z.string().optional(), to: z.string().optional(), openedBy: z.string().optional() }).optional(),
})
/** Something of the issue in use on another machine, or on this one at a place it no longer knows (`lost`): what can be said of it, with no address. */
export const UsedAway = z.object({ id: Used.shape.id, text: z.string(), kind: Used.shape.kind, lost: z.literal(true).optional() })

/**
 * What the clock of the impediments keeps of an open issue, so that it reads no items.json to know when to call. `since` of a hold:
 * the step's last change; of `stopped` (present only while the issue is stopped with nothing on the record): when it stopped.
 */
export const Watch = z.object({
  holds: z.array(z.object({ id: PlanId, wait: HoldWait, review: At, every: z.number().int().min(1), at: At, since: At, woke: Woke.optional() })),
  stopped: z.object({ since: At, woke: Woke.optional() }).optional(),
})

/**
 * A summary in index.json, with the marks of the two files it came from: mtime, size in bytes and a short hash of the text. At boot
 * only what differs in time or size is read again; an act compares the hash. `sizes` and `hashes` are absent in the old format,
 * whose entries are read again once.
 */
export const IndexEntry = Summary.extend({
  mtimes: z.object({ issue: z.number(), items: z.number() }),
  sizes: z.object({ issue: z.number(), items: z.number() }).optional(),
  hashes: z.object({ issue: z.string(), items: z.string() }).optional(),
  /** The version of what a summary carries; an entry of an older one is read again from its folder at boot. */
  shape: z.union([z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)]).optional(),
  /** Open issues only, and always there in them: one without it is read again. */
  watch: Watch.optional(),
})
export const IndexFile = z.object({ version: z.literal(1), nextNumber: z.number().int().min(1), issues: z.array(IndexEntry) })
/** closed.json: the closed issues' entries, kept out of memory; read only when a list asks for closed issues. */
export const ClosedFile = z.object({ version: z.literal(1), issues: z.array(IndexEntry) })

/**
 * A changed item, whole. A plan item also says the sibling it comes after (`prev`; absent: the first under its parent). They
 * come in the order of the plan: taking each with its branch and putting it after `prev`, one by one, gives the new plan.
 */
export const ChangedItem = z.union([Question, PlanItem.extend({ prev: PlanId.optional() }), Yours, Deliverable, WfRule, Deviation, Used])

/** The event `issue`. No `summary`: the issue is gone. `description`: the body changed, read it again if it is in view. */
export const IssueEvent = z.object({
  id: IssueId, rev: Count, summary: Summary.optional(), items: z.array(ChangedItem).optional(), removed: z.array(z.union([ItemId, UsedId])).optional(), description: z.literal(true).optional(),
  /** The attachments folder changed (a file came or went, or the block or the mark of one changed): the list is not in the event, read it again if it is in view. */
  attachments: z.literal(true).optional(),
})

/** The event `workflow`: a shared workflow was saved (created or changed) or, with `removed`, taken away. One per write; the id only, the screen reads the list again when it needs it. */
export const WorkflowEvent = z.object({ workflow: z.string(), removed: z.literal(true).optional() })

/** A file in the issue's attachments folder, as `read` lists it: read from the folder at read time. `by` is empty for a file put there by hand. */
export const IssueAttachment = z.object({ name: z.string(), size: Count, at: At, by: z.string().optional(), byName: z.string().optional(),
  /** A word or two beside the name ("pronto"); absent when it has none. */
  mark: z.string().optional(),
  /** It has a markdown block, read with `read` and the item `file:<name>`. */
  block: z.literal(true).optional(),
  /** Which file this is, beyond its name: each `attach` gives a new one. Absent for a file put there by hand or attached before the ids. */
  id: z.string().optional(),
})

/** The last time the tether looked at a resource some impediment waits for: how much was free (GB), or whether the internet answered. */
export const ResourceCheck = z.object({ resource: z.enum(RESOURCES), at: At, free: z.number().nonnegative().optional(), up: z.boolean().optional() })

/** What the screen's `read` answers. */
export const IssueDocument = z.object({
  summary: Summary, description: z.string(), rev: Count,
  /** An agent changed the vision and its owner has not seen it yet; absent when there is nothing to see. */
  visionChange: VisionChange.optional(),
  questions: z.array(Question), plan: z.array(PlanItem), yours: z.array(Yours), deliverables: z.array(Deliverable),
  /** The workflow, its deviations and where it came from; absent when a document has none. */
  workflow: z.array(WfRule).optional(), dev: z.array(Deviation).optional(), wf: Wf.optional(),
  /** What the issue uses on the machine; absent when a document has none. */
  used: z.array(Used).optional(),
  /** What it has in use and cannot be cleaned from here; absent when nothing. */
  usedAway: z.array(UsedAway).optional(),
  /** True when a model the rules were copied from (`wf.from`) is no shared workflow any more: the screen says "já apagado". Looked at (one stat per model) only when a read is made of an issue that follows one. */
  modelGone: z.literal(true).optional(),
  /** The attachments folder at read time; absent when a read did not look. */
  attachments: z.array(IssueAttachment).optional(),
  /** The last check of each resource the issue's impediments wait for, one per `resource` (the disk is the one of the owner's folder), so an impediment finds its own by `wait.resource`; absent when it waits for none, or none was checked since the tether started. */
  checks: z.array(ResourceCheck).optional(),
  /**
   * The summary's `ask` (`calls` 0: it will ask), kept apart because a screen may read it again alone. `rev`: of the items it was reckoned for, so in a document that events moved on it says nothing until read again.
   * Absent when there is nothing to ask, or nobody.
   */
  ask: z.object({ rev: Count, at: At, calls: Count }).optional(),
})

// ---- arguments of the verbs, which are the screen's requests ----------------------------------

/** Any form `parseIssueRef` reads. */
const Ref = z.union([z.string(), z.number()])
const Ids = z.array(ItemId).min(1)
/** Where a plan item goes. `under: ""` is the first level; without `before` or `after`, the end of the parent. */
const place = { under: z.string().optional(), before: z.string().optional(), after: z.string().optional() }
export const Move = z.object(place).strict()
const ItemState = z.enum(PLAN_STATES)

/** The impediment as it is asked for: all optional, because one refusal names everything missing (hold-rules.ts), and a change says only what changes. */
const HoldArg = z.object({
  reason: z.string().optional(), plan: z.string().optional(),
  wait: z.object({ issue: Ref.optional(), question: z.string().optional(), resource: z.enum(RESOURCES).optional(), free: z.number().optional(), date: z.literal(true).optional() }).strict().optional(),
  review: z.string().optional(),
}).strict()

/** The topics of the vision a deliverable serves; they are kept at the start of its `why`, never in a field of their own. */
const Topics = z.array(z.string().regex(/^v[1-9]\d*$/, 'id de tópico da visão, como v1')).optional()

/** `section: "passlist"` adds one check to the deliverable `under`; `passlist` is the checks a new deliverable is born with. */
const AddItem = z.object({
  section: z.enum([...SECTIONS, 'passlist']), text: z.string(), why: z.string().optional(),
  description: z.string().optional(), passlist: z.array(z.string()).optional(), milestone: z.string().optional(), topics: Topics,
  state: ItemState.optional(), ...place,
  detail: z.string().optional(), suggestion: z.string().optional(), options: z.array(z.string()).optional(),
}).strict()

const NewDeliverable = z.object({ text: z.string(), description: z.string().optional(), passlist: z.array(z.string()).optional(), why: z.string().optional(), milestone: z.string().optional(), topics: Topics }).strict()

/**
 * What narrows a list; the acts that take a filter take exactly these. `pause`: a hibernated issue is out of sight unless asked for,
 * and `any` is every paused one. `batch`: the ones a single call paused. `canReturn`: paused and may come back.
 */
const filter = {
  text: z.string().optional(), stage: z.array(z.enum(STAGES)).optional(), owner: z.string().optional(), to: z.string().optional(), tag: z.string().optional(),
  with_you: z.boolean().optional(), channel: z.string().optional(), desk: z.string().optional(),
  pause: z.enum([...PAUSES, 'any']).optional(), batch: z.string().optional(), canReturn: z.boolean().optional(),
  workflow: z.string().optional(),
}
export const ListFilter = z.object(filter).strict()
/** When a paused issue may come back: an issue (any reference), a date, or words that are only shown. */
const BackArg = z.object({ issue: Ref.optional(), date: z.string().optional(), phrase: z.string().optional() }).strict()
/** The arguments of `suspend` and `hibernate`: one issue or a filter, never both. */
const pauseArgs = { issue: Ref.optional(), filter: ListFilter.optional(), reason: z.string().optional(), back: BackArg.optional() }

/** The acts of the verb `workflow`: rules of an issue (set, apply, deviate) and the shared workflows (save, list, read, remove). */
export const WORKFLOW_OPS = ['set', 'apply', 'deviate', 'save', 'list', 'read', 'remove', 'uses', 'bring', 'rename', 'duplicate'] as const

/** `until`: an id of the plan (`p3`) or words. */
const AddUsed = z.object({ what: z.string(), kind: z.string(), where: z.string(), undo: z.string().optional(), until: z.string(), why: z.string().optional() }).strict()

/** The arguments of each verb, by its name. */
export const ARGS = {
  create: z.object({
    title: z.string(), vision: z.string().optional(), description: z.string().optional(), owner: z.string().optional(), to: z.string().optional(),
    tags: z.array(z.string()).optional(), plan: z.string().optional(), deliverables: z.array(NewDeliverable).optional(), channel: z.string().optional(), desk: z.string().optional(),
    /** A shared workflow (name or id): the new issue starts with its rules. */
    workflow: z.string().optional(),
  }).strict(),
  list: z.object({ ...filter, closed: z.boolean().optional(), limit: z.number().int().min(1).max(200).optional(), cursor: z.string().optional() }).strict(),
  read: z.object({ issue: Ref, item: BlockKey.optional(), section: z.enum(READ_SECTIONS).optional(), activity: z.boolean().optional(), all: z.boolean().optional() }).strict(),
  /** `vision`: the whole vision ("" takes it away); `why`: why it changed, required of an agent that changes the vision of another. */
  set: z.object({ issue: Ref, title: z.string().optional(), vision: z.string().optional(), description: z.string().optional(), why: z.string().optional(), owner: z.string().optional(), to: z.string().optional(), tags: z.array(z.string()).optional(), /** `false` takes a started issue back to planning; there is no `true`, an issue starts by its work. */ started: z.literal(false).optional() }).strict(),
  /** The channel the issue is tied to: a room name or a channel id; "" unties it. */
  channel: z.object({ issue: Ref, channel: z.string() }).strict(),
  /** The desk the issue lives in: a desk id; "" takes it out of every desk. */
  desk: z.object({ issue: Ref, desk: z.string() }).strict(),
  plan: z.object({ issue: Ref, outline: z.string(), under: z.string().optional() }).strict(),
  item: z.object({
    issue: Ref, ids: z.array(ItemOrCheckId).min(1).optional(), state: ItemState.optional(), hold: HoldArg.optional(), text: z.string().optional(), why: z.string().optional(), description: z.string().optional(),
    milestone: z.string().optional(), topics: Topics, done: z.boolean().optional(), move: Move.optional(), add: AddItem.optional(), remove: z.literal(true).optional(),
  }).strict(),
  /** `holds`: the plan step that cannot go on without the answer, blocked in the same write; `reason` and `review` are its impediment's. */
  ask: z.object({
    issue: Ref, question: z.string(), detail: z.string().optional(), suggestion: z.string().optional(), options: z.array(z.string()).optional(),
    holds: z.string().optional(), reason: z.string().optional(), review: z.string().optional(),
  }).strict(),
  /** `reopen` with `answer`: the person answers again a question already resolved, in one write (item-rules.ts refuses it to an agent). */
  resolve: z.object({ issue: Ref, item: ItemId, answer: z.string().optional(), reopen: z.literal(true).optional() }).strict(),
  /** `file`: an attachment of the issue to look at before approving; "" takes it out, left out it stays. */
  deliver: z.object({ issue: Ref, item: ItemId, file: z.string().optional(), milestone: z.string().optional(), topics: Topics }).strict(),
  /** The agent ran one check of a passlist on the finished piece; `passed: false` takes the mark off. */
  pass: z.object({ issue: Ref, check: CheckId, passed: z.boolean().optional() }).strict(),
  approve: z.object({ issue: Ref, items: Ids, said: z.string().optional() }).strict(),
  return: z.object({ issue: Ref, item: ItemId, note: z.string().optional(), said: z.string().optional() }).strict(),
  close: z.object({ issue: Ref, note: z.string().optional() }).strict(),
  reopen: z.object({ issue: Ref, note: z.string().optional() }).strict(),
  suspend: z.object(pauseArgs).strict(),
  hibernate: z.object(pauseArgs).strict(),
  /** One issue, a filter or a batch id: whatever of it is paused comes back. */
  resume: z.object({ issue: Ref.optional(), filter: ListFilter.optional(), batch: z.string().optional(), note: z.string().optional() }).strict(),
  /** Request only: the person opened an issue an agent paused; the pause stops waiting for her. */
  seen: z.object({ issue: Ref }).strict(),
  /** Request only: the person saw that an agent changed the vision, or puts it back as it was. `at`: the `visionChange.at` she was looking at. */
  'vision-seen': z.object({ issue: Ref, at: At }).strict(),
  'vision-restore': z.object({ issue: Ref, at: At }).strict(),
  /** Request only: the choices between two versions of a part that wait for the person (conflict-rules.ts). */
  conflicts: z.object({ issue: Ref }).strict(),
  /** Request only: the person chose. `conflict` and `shown` as `conflicts` gave them; `text`: what she wrote from both, with `join`. */
  choose: z.object({ issue: Ref, conflict: z.string(), choice: z.enum(CHOICES), shown: z.string(), text: z.string().optional() }).strict(),
  link: z.object({ issue: Ref, item: ItemId.optional() }).strict(),
  /** Request only: the person's word about the issue, or an item of it (an attachment by its key), straight to an agent's pane. */
  discuss: z.object({ issue: Ref, item: z.string().optional(), agent: z.string(), text: z.string().optional() }).strict(),
  /** The markdown block of an item or of an attachment (`file:<name>`): "" takes it out (the file is kept apart in a .removed/ folder). `fileId`: write only if the attachment is still the one with this id. */
  block: z.object({ issue: Ref, item: BlockKey, text: z.string(), fileId: z.string().optional() }).strict(),
  /** The issue's workflow and the shared ones: `op` says which act (WORKFLOW_OPS). */
  workflow: z.object({
    op: z.enum(WORKFLOW_OPS), issue: Ref.optional(), shared: z.string().optional(), text: z.string().optional(), name: z.string().optional(), line: z.string().optional(),
    rule: RuleId.optional(), why: z.string().optional(), merge: z.boolean().optional(),
  }).strict(),
  /** What the issue uses on the machine: `add` links (one, or a list in one write), `ids` with fields changes, `ids` with `remove` unlinks, `ids` with `state` ends (`left` needs its why) or brings back. */
  resource: z.object({
    issue: Ref, add: z.union([AddUsed, z.array(AddUsed).min(1)]).optional(), ids: z.array(UsedId).min(1).optional(),
    what: z.string().optional(), where: z.string().optional(), undo: z.string().optional(), until: z.string().optional(), remove: z.literal(true).optional(),
    state: z.enum(['clean', 'left', 'in-use']).optional(), left: z.string().optional(),
  }).strict(),
  /** Removes folders and files the issue uses: exactly one of `ids`, `milestone` (what serves until it) and `all`; `keep`: files of them that become attachments first. */
  clean: z.object({ issue: Ref, ids: z.array(UsedId).min(1).optional(), milestone: PlanId.optional(), all: z.literal(true).optional(), keep: z.array(z.string()).min(1).optional() }).strict(),
  /** A file onto the issue: `path` (a file of this machine, copied in) or `content` (base64) with its `name`. `mark`: its short mark; with `name` alone, the mark of an attachment that is there ("" takes it out). */
  attach: z.object({ issue: Ref, path: z.string().optional(), content: z.string().optional(), name: z.string().optional(), mark: z.string().optional() }).strict(),
  detach: z.object({ issue: Ref, name: z.string() }).strict(),
  /** Request only: where the issue's attachments are on disk, for the screen to open a file: the folder, or one attachment by `name`. */
  path: z.object({ issue: Ref, name: z.string().optional() }).strict(),
  /** Request only: the activity, newest first; `before` is the line number the last answer gave to go on from. */
  activity: z.object({ issue: Ref, limit: z.number().int().min(1).max(200).optional(), before: z.number().int().nonnegative().optional() }).strict(),
} as const
export type ArgsName = keyof typeof ARGS
export type ArgsOf<N extends ArgsName> = z.infer<(typeof ARGS)[N]>
/** The list as the app may ask it. What is only here stays out of ARGS so no tool schema shows it. `open_only`: open issues only, closed not counted, no disk read.
 * `number`: the issues of that number alone, the hibernated too: two of them when two machines numbered before they met. */
export type AppListArgs = ArgsOf<'list'> & { open_only?: boolean; number?: number }

// ---- reading, with the refusal in words ------------------------------------------------------

type Path = readonly (string | number)[]
const PROBLEMS_SHOWN = 3

/** `plan[3].state` */
const pathText = (path: Path): string => path.reduce<string>((out, key) => (typeof key === 'number' ? `${out}[${key}]` : out === '' ? key : `${out}.${key}`), '')

function seenAt(raw: unknown, path: Path): string {
  let value = raw
  for (const key of path) value = value !== null && typeof value === 'object' ? (value as Record<string | number, unknown>)[key] : undefined
  return value === undefined ? 'nada' : cut(JSON.stringify(value) ?? String(value), 80)
}

const TYPE_NAME: Record<string, string> = { string: 'um texto', number: 'um número', integer: 'um número inteiro', boolean: 'true ou false', array: 'uma lista', object: 'um objeto' }

/** What the field takes, in the person's words. */
function expected(issue: z.ZodIssue): string {
  switch (issue.code) {
    case 'invalid_type': return TYPE_NAME[issue.expected] ?? issue.expected
    case 'invalid_enum_value': return `um destes: ${issue.options.join(', ')}`
    case 'invalid_literal': return JSON.stringify(issue.expected)
    case 'too_small': return issue.type === 'string' ? 'um texto que não seja vazio' : issue.type === 'array' ? 'uma lista com ao menos um' : `um número a partir de ${issue.minimum}`
    case 'too_big': return `no máximo ${issue.maximum}`
    case 'invalid_string': return issue.validation === 'datetime' ? 'uma data com hora, como 2026-12-12T10:00:00.000Z' : issue.message
    // The union left whole by `narrowed` is the issue's reference.
    case 'invalid_union': return 'o número, o id ou o link da issue'
    default: return issue.message
  }
}

/** One problem in words: where, what was seen, what fits. */
function problem(issue: z.ZodIssue, raw: unknown, nameOf: (path: Path) => string): string {
  if (issue.code === 'unrecognized_keys') {
    const at = nameOf(issue.path)
    return `${at === '' ? '' : `${at}: `}${issue.keys.map((k) => `"${k}"`).join(', ')} não existe aqui`
  }
  // Taking the deadline of an impediment away, written as null.
  if (issue.path.join('.') === 'hold.review' && issue.code === 'invalid_type' && issue.received === 'null') return `hold.${REVIEW_STAYS}`
  return `${nameOf(issue.path) || 'o conteúdo'}: veio ${seenAt(raw, issue.path)}, esperado ${expected(issue)}`
}

/** A union whose value has the type of only one of its options says that option's problems, which name the field; the others stay whole. */
function narrowed(issue: z.ZodIssue): z.ZodIssue[] {
  if (issue.code !== 'invalid_union') return [issue]
  const near = issue.unionErrors.filter((e) => !e.issues.some((i) => i.code === 'invalid_type' && i.path.length === issue.path.length))
  return near.length === 1 ? near[0]!.issues.flatMap(narrowed) : [issue]
}

function problems(error: z.ZodError, raw: unknown, nameOf: (path: Path) => string): string {
  const issues = error.issues.flatMap(narrowed)
  const shown = issues.slice(0, PROBLEMS_SHOWN).map((i) => problem(i, raw, nameOf)).join('; ')
  const more = issues.length - PROBLEMS_SHOWN
  return more > 0 ? `${shown}; e mais ${more}` : shown
}

/** What `file` holds, or `broken-file`: such a file is left as it is, and no act writes over it. */
export function readStored<S extends z.ZodTypeAny>(schema: S, raw: unknown, file: string, nameOf: (path: Path) => string = pathText): z.output<S> {
  const r = schema.safeParse(raw)
  if (r.success) return r.data as z.output<S>
  throw new IssueError('broken-file', `${file} não está no formato da issue e nada foi gravado por cima. ${problems(r.error, raw, nameOf)}. Corrija esse campo no arquivo, ou ponha de volta uma cópia boa, e repita.`)
}

/** The same, from the file's text. */
export function readStoredJson<S extends z.ZodTypeAny>(schema: S, text: string, file: string): z.output<S> {
  let raw: unknown
  try { raw = JSON.parse(text) } catch (e) {
    throw new IssueError('broken-file', `${file} não é um JSON válido e nada foi gravado por cima: ${(e as Error).message}. Conserte o arquivo, ou ponha de volta uma cópia boa, e repita.`)
  }
  return readStored(schema, raw, file)
}

/** The arguments of a verb, or `bad-arg` naming each one that does not fit. */
export function readArgs<N extends ArgsName>(verb: N, raw: unknown): ArgsOf<N> {
  const schema: z.ZodTypeAny = ARGS[verb]
  const r = schema.safeParse(raw ?? {})
  if (r.success) return r.data as ArgsOf<N>
  throw new IssueError('bad-arg', `${verb}: ${problems(r.error, raw ?? {}, pathText)}. Argumentos de ${verb}: ${Object.keys(ARGS[verb].shape).join(', ')}.`)
}

export type Section = (typeof SECTIONS)[number]
export type List = (typeof LISTS)[number]
export type WfRule = z.infer<typeof WfRule>
export type Deviation = z.infer<typeof Deviation>
export type Used = z.infer<typeof Used>
export type UsedState = (typeof USED_STATES)[number]
export type ReadSection = (typeof READ_SECTIONS)[number]
export type Wf = z.infer<typeof Wf>
export type PlanState = (typeof PLAN_STATES)[number]
export type DeliverableState = (typeof DELIVERABLE_STATES)[number]
export type Stage = (typeof STAGES)[number]
export type Question = z.infer<typeof Question>
export type PlanItem = z.infer<typeof PlanItem>
export type Hold = z.infer<typeof Hold>
export type HoldArgs = z.infer<typeof HoldArg>
export type Woke = z.infer<typeof Woke>
export type Watch = z.infer<typeof Watch>
export type Resource = (typeof RESOURCES)[number]
export type ResourceCheck = z.infer<typeof ResourceCheck>
export type Yours = z.infer<typeof Yours>
export type Deliverable = z.infer<typeof Deliverable>
export type Check = z.infer<typeof Check>
export type ItemsDoc = z.infer<typeof ItemsDoc>
/** `deskName`: the desk it is in, by name, when that desk is of another machine; there is no `desk` then. `away`, `twin`: as in `Summary`. No file keeps them as such. */
export type Issue = z.infer<typeof Issue> & { deskName?: string; away?: Summary['away']; twin?: true }
export type UsedAway = z.infer<typeof UsedAway>
export type SummaryPause = z.infer<typeof SummaryPause>
export type Pause = z.infer<typeof Pause>
export type VisionChange = z.infer<typeof VisionChange>
export type PauseKind = (typeof PAUSES)[number]
export type ListFilter = z.infer<typeof ListFilter>
export type ActivityEntry = z.infer<typeof ActivityEntry>
export type PlanCounts = z.infer<typeof PlanCounts>
export type MilestoneCounts = z.infer<typeof MilestoneCounts>
export type Summary = z.infer<typeof Summary>
export type IndexEntry = z.infer<typeof IndexEntry>
export type IndexFile = z.infer<typeof IndexFile>
export type ClosedFile = z.infer<typeof ClosedFile>
export type ChangedItem = z.infer<typeof ChangedItem>
export type IssueEvent = z.infer<typeof IssueEvent>
export type WorkflowEvent = z.infer<typeof WorkflowEvent>
export type IssueDocument = z.infer<typeof IssueDocument>
export type IssueAttachment = z.infer<typeof IssueAttachment>
export type Move = z.infer<typeof Move>
export type NewItem = z.infer<typeof AddItem>
export type ItemArgs = Omit<ArgsOf<'item'>, 'issue'>

/** The items of an issue that has none yet. */
export const emptyItems = (stamp: { by: string; byName: string; at: string }): ItemsDoc =>
  ({ version: 1, rev: 0, next: 1, updated: stamp.at, updatedBy: stamp.by, updatedByName: stamp.byName, questions: [], plan: [], yours: [], deliverables: [], workflow: [], dev: [], used: [] })
