// The family `house` of the screen afar: the agents, the desks and what the house keeps on them. ./kinds.ts says what a family
// is; the portal's half is src/remoted/afar/house.ts, the device's remote/web/src/afar/house.ts.
//
// Every shape is an allow list. What never crosses: a slot's folder and binding (a project shows by its folder's name), the
// file of a pane, a path written in a title, an env, an argument, a pid. The names, titles and phrases are hostile text.
import type { AskAction, AskField, AskWireItem } from '../../../app/shared/ask-rules.ts'
import { paneShows, type PaneShows } from '../../../app/shared/pane-shows.ts'
import type { ProcAuthor } from '../../daemon/procs.ts'
import type { DeskMap, DeskMapFrame, DeskMapPane, ObjectKind, SlotState } from '../../daemon/protocol.ts'
import { arr, declaredType, folderLabel, ID_RE, int, iso, oneOf, opt, rec, said, shownText } from '../clean.ts'
import type { EvtLine, OpRule } from '../scopes.ts'
import { all, device, listOf, never, op, pageOf, pending, stepOf, type Asks, type ListSource, type ListStep } from './kinds.ts'

// ---- the lines ------------------------------------------------------------------------------------------------------

/** The scopes a line of this family may ask. */
export const HOUSE_SCOPES = ['regency:read', 'attention', 'manage:agents', 'manage:procs'] as const

export const HOUSE_CODES = {
  'house.slots': 0x0900,
  'house.desks': 0x0901,
  'house.names': 0x0902,
  'house.objects': 0x0903,
  'house.pause': 0x0904,
  'house.habits': 0x0905,
  'house.extensions': 0x0906,
  'house.profiles': 0x0907,
  'house.asks': 0x0908,
  'house.procs': 0x0909,
  'house.labels': 0x090a,
  'house.seen': 0x0910,
  'house.unseen': 0x0911,
  'house.ask-answer': 0x0912,
  'house.pause-start': 0x0913,
  'house.pause-resume': 0x0914,
  'house.pause-cancel': 0x0915,
  'house.pause-remove': 0x0916,
  'house.pause-more': 0x0917,
} as const

/**
 * The desks, the agents and what is kept on them are what `regency:read` already shows a device by another screen; the person
 * having seen an agent belongs to `attention`. `seen` goes by itself as a pane is looked at, so it is no gesture: it must not
 * keep an abandoned device unlocked.
 */
export const HOUSE_LINES = {
  'house.slots': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: ['after', 'since'], pipe: [] },
  'house.desks': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: ['after', 'since'], pipe: ['desks-get'] },
  'house.names': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: ['agent-names'] },
  'house.objects': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: ['ext', 'after', 'since'], pipe: ['object-get'] },
  'house.pause': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: ['pause-get'] },
  'house.habits': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: ['deskId'], pipe: ['habits'] },
  'house.extensions': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: [] },
  'house.profiles': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: [] },
  'house.seen': { scope: 'attention', presence: 'unlocked', mutates: true, gesture: false, body: ['slotId'], pipe: ['seen'] },
  'house.unseen': { scope: 'attention', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId', 'off'], pipe: ['unseen'] },
  // What an agent tells or asks the person, and her answer: a word to that agent, as a speech is.
  'house.asks': { scope: 'attention', presence: 'unlocked', mutates: false, gesture: false, body: ['after'], pipe: ['ext-request'] },
  // An answer to an agent is what `direct:write` is for.
  'house.ask-answer': { scope: 'attention', also: 'direct:write', presence: 'unlocked', mutates: true, gesture: true, body: ['id', 'outcome', 'optionId', 'actionId', 'values', 'text'], pipe: ['ext-request'] },
  'house.procs': { scope: 'manage:procs', presence: 'unlocked', mutates: false, gesture: false, body: ['after'], pipe: ['proc-list'] },
  // The catalog of labels: the panes already say which ones they wear, by id. It is in the tree the app publishes (`regency.tree`).
  'house.labels': { scope: 'regency:read', presence: 'unlocked', mutates: false, gesture: false, body: [], pipe: ['ext-request'] },
  // The gentle pause, of every agent at work (stopping one is `agents.stop`, of the same scope and presence).
  'house.pause-start': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['deadlineMs'], pipe: ['pause-start'] },
  'house.pause-resume': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: [], pipe: ['pause-resume'] },
  'house.pause-cancel': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: [], pipe: ['pause-cancel'] },
  'house.pause-remove': { scope: 'manage:agents', presence: 'per-act', mutates: true, gesture: true, body: ['slotId'], pipe: ['pause-remove'] },
  'house.pause-more': { scope: 'manage:agents', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId', 'accept'], pipe: ['pause-more-answer'] },
} as const satisfies { readonly [K in keyof typeof HOUSE_CODES]: OpRule }

/** The events carry what changed, never the whole again: the slots, the desks and the keys that are not as last told. */
export const HOUSE_EVT = {
  houseSlots: { code: 0x0900, name: 'house.slots.changed', scope: 'regency:read', presence: 'unlocked' },
  houseDesks: { code: 0x0901, name: 'house.desks.changed', scope: 'regency:read', presence: 'unlocked' },
  houseObjects: { code: 0x0902, name: 'house.objects.changed', scope: 'regency:read', presence: 'unlocked' },
  housePause: { code: 0x0903, name: 'house.pause.changed', scope: 'regency:read', presence: 'unlocked' },
  houseAsks: { code: 0x0904, name: 'house.asks.changed', scope: 'attention', presence: 'unlocked' },
  houseProcs: { code: 0x0905, name: 'house.procs.changed', scope: 'manage:procs', presence: 'unlocked' },
  houseLabels: { code: 0x0906, name: 'house.labels.changed', scope: 'regency:read', presence: 'unlocked' },
} as const satisfies Record<string, EvtLine>

/** The keys of the extensions' data a screen needs, by extension: what is not here is never asked for nor told. */
export const OBJECT_KEYS_AFAR = {
  'for-agents': ['owner', 'hand', 'inventory', 'frozen', 'ask', 'being'],
} as const
const OBJECT_EXTS = Object.keys(OBJECT_KEYS_AFAR) as (keyof typeof OBJECT_KEYS_AFAR)[]
export type ObjectExt = (typeof OBJECT_EXTS)[number]

// ---- what the portal may send tetherd for these lines (src/remoted/reach.ts) ------------------------------------------

export const HOUSE_PIPE = {
  'desks-get': 'op', 'agent-names': 'op', 'object-get': 'op', 'pause-get': 'op', 'habits': 'op', 'seen': 'op', 'unseen': 'op',
  'pause-start': 'op', 'pause-resume': 'op', 'pause-cancel': 'op', 'pause-remove': 'op', 'pause-more-answer': 'op',
} as const
export const HOUSE_ARGS = {
  'desks-get': {}, 'agent-names': {}, 'pause-get': {},
  'object-get': { ext: ['for-agents'] },
  'habits': { deskId: 'string' },
  'seen': { slotId: 'string' },
  'unseen': { slotId: 'string', off: [true] },
  'pause-start': { deadlineMs: 'ms' }, 'pause-resume': {}, 'pause-cancel': {},
  'pause-remove': { slotId: 'string' },
  'pause-more-answer': { slotId: 'string', accept: [true, false] },
} as const
export const HOUSE_READS = { 'house.asks': { ext: 'core', name: 'ask:items' }, 'house.labels': { ext: 'regency', name: 'tree.read' } } as const
export const HOUSE_WRITES = { 'house.ask-answer': { ext: 'core', name: 'ask:answer' } } as const

// ---- projections ----------------------------------------------------------------------------------------------------

/** A pane's or a frame's id: what the app makes them of, never a slash. */
const PANE_ID_RE = /^[\w.:#@+-]{1,200}$/
const KIND_RE = /^[a-z][a-z0-9-]{0,31}$/
const TITLE_MAX = 200
const PHRASE_MAX = 300
const NAMES_MAX = 600
const id = (v: unknown): string | undefined => (typeof v === 'string' && ID_RE.test(v) ? v : undefined)
const paneId = (v: unknown): string | undefined => (typeof v === 'string' && PANE_ID_RE.test(v) ? v : undefined)
const yes = (v: unknown): true | undefined => (v === true ? true : undefined)
const words = (v: unknown, max: number, home: string | undefined): string | undefined => said(v, max, home) || undefined

/** A slot as the screen afar draws it: SlotState's own names, `cwd` the folder's name alone. */
export interface HouseSlot {
  slotId: string
  kind: string
  cwd: string
  status: SlotState['status']
  name?: string
  title?: string
  error?: { code: string; message: string }
  profileId?: string
  profileName?: string
  unsafe?: true
  restarting?: true
  canRestart?: true
  stopping?: true
  attention?: 'done' | 'waiting'
  attentionHeld?: true
  attentionFor?: { slotId: string; value: 'done' | 'waiting' }
  turn?: 'busy'
  idleSince?: string
  busySince?: string
  background?: number
  delegating?: true
  endedAt?: string
  ronda?: { v: 1; intervalMs: number; createdAt: string; nextAt: string; due?: true; channel?: 'listening' | 'none' }
  conversationElsewhere?: true
  desk?: { id: string; name: string }
  inDrawer?: true
  drawer?: string
  noDesk?: true
  held?: { ext: string; by: string }
  limited?: SlotState['limited']
  want?: 'run' | 'asleep' | 'ended'
  emblem?: string
  hue?: number
  labels?: string[]
}

const STATUS = ['running', 'queued', 'starting', 'exited', 'unconfirmed', 'error'] as const
const ATTENTION = ['done', 'waiting'] as const
const WANT = ['run', 'asleep', 'ended'] as const

/**
 * One slot, or undefined for one with an odd id. Its memory stays home: it is sampled every half minute for each live agent,
 * and would send them all again each time. A binding still to be confirmed, which the app reads off `binding`, is said by the
 * status it stands for.
 */
export function houseSlot(slot: SlotState, home: string | undefined): HouseSlot | undefined {
  const slotId = id(slot.slotId)
  if (slotId === undefined || typeof slot.kind !== 'string' || !KIND_RE.test(slot.kind)) return undefined
  const status = oneOf(slot.status, STATUS) ?? 'exited'
  const desk = rec(slot.desk), owed = rec(slot.attentionFor), held = rec(slot.held), r = rec(slot.ronda), error = rec(slot.error)
  const owedTo = id(owed.slotId), owedValue = oneOf(owed.value, ATTENTION), heldBy = id(held.by), heldExt = id(held.ext)
  const every = int(r.intervalMs, 1), rondaFrom = iso(r.createdAt), rondaNext = iso(r.nextAt)
  const deskId = id(desk.id)
  const limited = rec(slot.limited), limitedBy = oneOf(limited.by, ['pane', 'desk'] as const), limitedOwner = id(limited.owner)
  return opt<HouseSlot>({
    slotId, kind: slot.kind, cwd: folderLabel(slot.folder ?? slot.cwd, home),
    status: status === 'exited' && slot.binding && !slot.binding.confirmed ? 'unconfirmed' : status,
  }, {
    name: words(slot.name, 64, home), title: words(slot.title, TITLE_MAX, home),
    error: slot.error ? { code: id(error.code) ?? 'internal', message: said(error.message, TITLE_MAX, home) } : undefined,
    profileId: id(slot.profileId), profileName: words(slot.profileName, 64, home),
    unsafe: yes(slot.unsafe), restarting: yes(slot.restarting), canRestart: yes(slot.canRestart), stopping: yes(slot.stopping),
    attention: oneOf(slot.attention, ATTENTION), attentionHeld: yes(slot.attentionHeld),
    attentionFor: owedTo && owedValue ? { slotId: owedTo, value: owedValue } : undefined,
    turn: slot.turn === 'busy' ? 'busy' : undefined, idleSince: iso(slot.idleSince), busySince: iso(slot.busySince),
    background: int(slot.background, 1), delegating: yes(slot.delegating), endedAt: iso(slot.endedAt),
    ronda: every && rondaFrom && rondaNext
      ? opt<NonNullable<HouseSlot['ronda']>>({ v: 1, intervalMs: every, createdAt: rondaFrom, nextAt: rondaNext }, { due: yes(r.due), channel: oneOf(r.channel, ['listening', 'none'] as const) })
      : undefined,
    conversationElsewhere: yes(slot.conversationElsewhere),
    desk: deskId ? { id: deskId, name: said(desk.name, 64, home) } : undefined,
    inDrawer: yes(slot.inDrawer), drawer: id(slot.drawer), noDesk: yes(slot.noDesk),
    held: heldBy && heldExt ? { ext: heldExt, by: heldBy } : undefined,
    limited: limitedBy && limitedOwner ? { by: limitedBy, owner: limitedOwner, name: said(limited.name, 64, home) } : undefined,
    want: oneOf(slot.want, WANT), emblem: id(slot.emblem), hue: int(slot.hue, 0, 359),
    labels: Array.isArray(slot.labels) ? arr(slot.labels, 32).flatMap((l) => id(l) ?? []) : undefined,
  })
}

export interface HousePane { id: string; type: string; asleep?: true; suspended?: true; noSuspend?: true; title?: string; shows?: PaneShows }
export interface HouseDesk {
  id: string
  name: string
  kind: 'queue' | 'system'
  asleep?: true
  agent?: true
  color?: string
  default?: true
  frames?: DeskMapFrame[]
  panes: HousePane[]
}
export interface HouseDrawer { id: string; panes: HousePane[]; frames?: DeskMapFrame[] }
/** What is of the map and of no desk: the desks in order, the drawers, the desk in front on the machine. */
export interface HouseMapRest { order: string[]; drawer: HousePane[]; drawers?: HouseDrawer[]; onScreen?: string }
/** The desk a desk comes after in the order; '' for the first. In what changed since a mark they stand for the order, whose size is that of the house. */
export interface HouseLink { id: string; after: string }

function panesOf(panes: unknown, home: string | undefined): HousePane[] {
  return arr(panes, 512).flatMap((v): HousePane[] => {
    const p = v as DeskMapPane
    const pid = paneId(p?.id), type = id(p?.type)
    if (!pid || !type) return []
    return [opt<HousePane>({ id: pid, type }, {
      asleep: yes(p.asleep), suspended: yes(p.suspended), noSuspend: yes(p.noSuspend), title: words(p.title, TITLE_MAX, home), shows: paneShows(p.shows),
    })]
  })
}

function framesOf(frames: unknown): DeskMapFrame[] | undefined {
  if (!Array.isArray(frames)) return undefined
  return arr(frames, 64).flatMap((v) => {
    const f = rec(v), fid = paneId(f.id)
    return fid ? [{ id: fid, groups: arr(f.groups, 64).flatMap((w) => { const g = rec(w), gid = paneId(g.id); return gid ? [{ id: gid, panes: arr(g.panes, 512).flatMap((p) => paneId(p) ?? []) }] : [] }) }] : []
  })
}

/** The desks of a map, one by one, and the rest of it. A pane keeps its id, type and state, its title without a path, and the small ids of what it shows. */
export function houseMap(map: DeskMap, home: string | undefined): { desks: HouseDesk[]; rest: HouseMapRest } {
  const desks = arr(map.desks, 512).flatMap((v): HouseDesk[] => {
    const d = v as DeskMap['desks'][number]
    const did = id(d?.id)
    if (!did) return []
    return [opt<HouseDesk>({ id: did, name: said(d.name, 64, home), kind: d.kind === 'system' ? 'system' : 'queue', panes: panesOf(d.panes, home) }, {
      asleep: yes(d.asleep), agent: yes(d.agent), color: typeof d.color === 'string' && KIND_RE.test(d.color) ? d.color : undefined, default: yes(d.default), frames: framesOf(d.frames),
    })]
  })
  const drawers = Array.isArray(map.drawers)
    ? arr(map.drawers, 8).flatMap((v): HouseDrawer[] => { const d = rec(v), did = id(d.id); return did ? [opt<HouseDrawer>({ id: did, panes: panesOf(d.panes, home) }, { frames: framesOf(d.frames) })] : [] })
    : undefined
  return { desks, rest: opt<HouseMapRest>({ order: desks.map((d) => d.id), drawer: panesOf(map.drawer, home) }, { drawers, onScreen: id(map.onScreen) }) }
}

/** One key an extension keeps on a desk or a pane; `value` absent: it is gone. */
export interface HouseObject { ext: ObjectExt; kind: ObjectKind; id: string; key: string; value?: unknown }

/** The value of a key of the closed list, by the shape its extension gives it (extensions/for-agents/rules.ts); undefined for an odd one. */
function objectValue(key: string, value: unknown, home: string | undefined): unknown {
  const v = rec(value)
  switch (key) {
    case 'owner': {
      const owner = id(v.owner), since = iso(v.since), ended = rec(v.ended), at = iso(ended.at)
      return owner && since ? opt<Record<string, unknown>>({ owner, since, givenBy: id(v.givenBy) ?? 'user' }, { being: id(v.being), ended: v.ended && at ? { at, name: said(ended.name, 64, home) } : undefined }) : undefined
    }
    case 'hand': {
      const since = iso(v.since)
      return v.with === 'user' && since
        ? opt<Record<string, unknown>>({ with: 'user', why: v.why === 'paused' ? 'paused' : 'taken', by: v.by === 'typing' ? 'typing' : 'gesture', since }, { keep: yes(v.keep), author: id(v.author), being: id(v.being) })
        : undefined
    }
    case 'inventory': return Object.fromEntries(Object.entries(v).filter(([k, on]) => ID_RE.test(k) && typeof on === 'boolean').slice(0, 64))
    case 'frozen': { const since = iso(v.since); return since ? opt<Record<string, unknown>>({ since }, { author: id(v.author), being: id(v.being) }) : undefined }
    case 'ask': { const by = id(v.by), at = iso(v.at); return by && at ? opt<Record<string, unknown>>({ by, at }, { until: iso(v.until), answer: v.answer === 'keep' ? 'keep' : undefined }) : undefined }
    case 'being': { const name = said(v.name, 64, home); return name ? { name, ...declaredType(v.type) } : undefined }
    default: return undefined
  }
}

/** One key as it may be told, or undefined: an extension or a key out of the closed list, an odd id, a value of another shape. */
export function houseObject(o: { ext: unknown; kind: unknown; id: unknown; key: unknown; value?: unknown }, home: string | undefined): HouseObject | undefined {
  const ext = oneOf(o.ext, OBJECT_EXTS), kind = oneOf(o.kind, ['desk', 'pane'] as const), oid = paneId(o.id)
  if (!ext || !kind || !oid || typeof o.key !== 'string' || !(OBJECT_KEYS_AFAR[ext] as readonly string[]).includes(o.key)) return undefined
  if (o.value === undefined) return { ext, kind, id: oid, key: o.key }
  const value = objectValue(o.key, o.value, home)
  return value === undefined ? undefined : { ext, kind, id: oid, key: o.key, value }
}
/** The keys of an `object-get`, one by one, in a fixed order. */
export function houseObjects(ext: ObjectExt, objects: unknown, home: string | undefined): HouseObject[] {
  const o = rec(objects)
  return (['desk', 'pane'] as const).flatMap((kind) => Object.entries(rec(o[kind])).flatMap(([oid, keys]) => Object.entries(rec(keys)).flatMap(([key, value]) => houseObject({ ext, kind, id: oid, key, value }, home) ?? [])))
}
export const objectId = (o: Pick<HouseObject, 'kind' | 'id' | 'key'>): string => `${o.kind}/${o.id}/${o.key}`

const PAUSE_STATE = ['pausing', 'paused', 'resuming', 'closed'] as const
const PAUSE_ENTRY = ['queued', 'listening', 'delivered', 'preparing', 'stopped', 'stopped-silent', 'removed', 'resumed', 'resume-skipped'] as const
const PAUSE_SEEN = ['stopped', 'working', 'unread'] as const

/** The most of a pause in bytes of its JSON: under what one answer carries (READ_BODY_MAX of ../projection.ts). */
const PAUSE_MAX = 216 * 1024
const bytesOf = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length

/**
 * The pause batch: its agents by id with their state; what each said it is doing, as one line without a path. Every agent is
 * there, so whoever counts them counts right: of a very large batch it is words that stay behind, and then times.
 */
function pauseBatch(s: { batch: unknown; home: string | undefined }): { pause: Record<string, unknown> | null } {
  const b = rec(s.batch), state = oneOf(b.state, PAUSE_STATE), bid = id(b.id), createdAt = iso(b.createdAt)
  if (!state || !bid || !createdAt) return { pause: null }
  const rows = arr(b.entries, Infinity).flatMap((v) => {
    const e = rec(v), slotId = id(e.slotId), at = oneOf(e.state, PAUSE_ENTRY), since = iso(e.since), more = rec(e.more), moreAt = iso(more.at)
    if (!slotId || !at || !since) return []
    return [{
      entry: opt<Record<string, unknown>>({ slotId, kind: id(e.kind) ?? 'shell', state: at, since, history: [] }, {
        seen: oneOf(e.seen, PAUSE_SEEN), withUser: yes(e.withUser), release: yes(e.release), background: int(e.background, 1), rewoken: int(e.rewoken, 1),
        more: e.more && moreAt ? opt<Record<string, unknown>>({ minutes: int(more.minutes) ?? 0, at: moreAt }, { answer: oneOf(more.answer, ['accepted', 'denied'] as const) }) : undefined,
      }),
      times: opt<Record<string, unknown>>({}, { deadlineAt: iso(e.deadlineAt), interruptedAt: iso(e.interruptedAt), releasedAt: iso(e.releasedAt), wakingAt: iso(e.wakingAt) }),
      words: opt<Record<string, unknown>>({}, { phrase: words(e.phrase, PHRASE_MAX, s.home), note: words(e.note, PHRASE_MAX, s.home), skipReason: words(e.skipReason, PHRASE_MAX, s.home) }),
    }]
  })
  let left = PAUSE_MAX - bytesOf(rows.map((r) => r.entry))
  for (const what of ['times', 'words'] as const) for (const r of rows) {
    const size = bytesOf(r[what])
    if (size <= left) { left -= size; Object.assign(r.entry, r[what]) }
  }
  return { pause: opt<Record<string, unknown>>({ v: 1, id: bid, createdAt, state, entries: rows.map((r) => r.entry) }, { scope: oneOf(b.scope, ['all', 'list'] as const), deadlineMs: int(b.deadlineMs) }) }
}

/** What was opened lately: the launch profiles by id. The folders and the notes' destination are the machine's. */
function habits(s: { habits: unknown }): { habits: { desk: { folders: []; profiles: string[] }; global: { folders: []; profiles: string[] } } } {
  const h = rec(s.habits)
  const of = (v: unknown): { folders: []; profiles: string[] } => ({ folders: [], profiles: arr(rec(v).profiles, 32).flatMap((p) => id(p) ?? []) })
  return { habits: { desk: of(h.desk), global: of(h.global) } }
}

/** The names of the agents seen, the last learned ones: those of the slots go with the slots. */
function names(s: { names: unknown; known: ReadonlySet<string>; home: string | undefined }): { names: Record<string, string> } {
  const all = Object.entries(rec(s.names)).filter(([k]) => ID_RE.test(k) && !s.known.has(k)).slice(-NAMES_MAX)
  return { names: Object.fromEntries(all.map(([k, v]) => [k, said(v, 64, s.home)] as const).filter(([, v]) => v !== '')) }
}

/** The extensions active in the house, by id. */
const extensions = (s: { active: Iterable<string> }): { active: string[] } => ({ active: [...new Set(s.active)].flatMap((e) => id(e) ?? []).sort() })

/** The launch profiles by id, name and engine: never how one is launched. */
export interface HouseProfile { id: string; name: string; agent: string }
function profiles(s: { slots: Iterable<SlotState>; home: string | undefined }): { profiles: HouseProfile[] } {
  const out = new Map<string, HouseProfile>()
  for (const slot of s.slots) {
    const pid = id(slot.profileId), name = said(slot.profileName, 64, s.home)
    if (pid && name && KIND_RE.test(slot.kind)) out.set(pid, { id: pid, name, agent: slot.kind })
  }
  return { profiles: [...out.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, 256) }
}

// ---- what an agent tells or asks the person (app/shared/ask-rules.ts AskWireItem)

export type HouseAsk = AskWireItem
/** What becomes of an item from afar. Not `expired`: the clock of a notice is the PC's card's, and a phone in a pocket ends nothing. */
export const ASK_OUTCOMES_AFAR = ['answered', 'declined', 'replied', 'dismissed'] as const

/** An id, or what the person edits and sends back: as written. */
const free = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v !== '' ? v.slice(0, max) : undefined)
/** The agent's words, only shown: without the machine's paths. */
const shown = (v: unknown, max: number, home: string | undefined): string | undefined => (typeof v === 'string' ? free(shownText(v, home), max) : undefined)
const choices = (v: unknown, home: string | undefined): { id: string; label: string }[] => arr(v, 32).flatMap((o) => { const r = rec(o), oid = free(r.id, 64), l = shown(r.label, 120, home); return oid && l ? [{ id: oid, label: l }] : [] })

/** One item, or undefined for an odd one and for one that is answered at the PC only (`atPc`: it grants something). */
export function houseAsk(v: unknown, home: string | undefined): HouseAsk | undefined {
  const i = rec(v), iid = id(i.id), kind = oneOf(i.kind, ['notice', 'question'] as const), slotId = id(i.slotId), title = shown(i.title, 200, home)
  if (!iid || !kind || !slotId || !title || i.atPc !== undefined) return undefined
  const adv = rec(i.advanced)
  const fields = arr(adv.options, 12).flatMap((o): AskField[] => {
    const f = rec(o), fid = free(f.id, 64), l = shown(f.label, 120, home)
    if (!fid || !l) return []
    if (f.type === 'check') return [{ id: fid, label: l, type: 'check', value: f.value === true }]
    if (f.type === 'text') { const placeholder = shown(f.placeholder, 120, home); return [{ id: fid, label: l, type: 'text', value: free(f.value, 2000) ?? '', ...(placeholder ? { placeholder } : {}) }] }
    return f.type === 'select' ? [{ id: fid, label: l, type: 'select', choices: choices(f.choices, home), value: free(f.value, 64) ?? '' }] : []
  })
  const details = shown(adv.details, 8000, home)
  const actions = arr(i.actions, 4).flatMap((o) => { const a = rec(o), aid = free(a.id, 64), l = shown(a.label, 120, home); return aid && l ? [opt<AskAction>({ id: aid, label: l }, { primary: yes(a.primary), hint: shown(a.hint, 300, home) })] : [] })
  const options = choices(i.options, home)
  return opt<HouseAsk>({ id: iid, kind, slotId, title }, {
    body: shown(i.body, 2000, home), actions: actions.length ? actions : undefined, options: options.length ? options : undefined, defaultOption: free(i.defaultOption, 64),
    advanced: details || fields.length ? { ...(details ? { details } : {}), ...(fields.length ? { options: fields } : {}) } : undefined,
    ttlMs: i.ttlMs === null ? null : int(i.ttlMs, 1),
  })
}

// ---- the background processes

const PROC_STATUS_RE = /^[a-z][a-z-]{0,31}$/
const procAuthor = (v: unknown, home: string | undefined): ProcAuthor | undefined => {
  const a = rec(v), kind = oneOf(a.kind, ['agent', 'shell', 'app', 'external'] as const)
  return kind && opt<ProcAuthor>({ kind }, { slotId: id(a.slotId), name: words(a.name, 64, home), agent: typeof a.agent === 'string' && KIND_RE.test(a.agent) ? a.agent : undefined, label: words(a.label, 64, home) })
}
/** A process with the names tetherd gives it: never its command, arguments, variables or pid, and its folder by name. Its memory stays home, as a slot's. */
export interface HouseProc { name: string; status: string; card: Record<string, unknown> }
export function houseProc(v: unknown, home: string | undefined): HouseProc | undefined {
  const p = rec(v), c = rec(p.card), name = id(p.name)
  if (!name || typeof p.status !== 'string' || !PROC_STATUS_RE.test(p.status) || c.deletedAt !== undefined) return undefined
  const exit = rec(p.exit), exitAt = iso(exit.at), lease = rec(p.lease)
  const card = opt<Record<string, unknown>>({
    v: 1, name, command: '', args: [], cwd: folderLabel(c.cwd, home), env: {}, info: {}, stopGraceMs: int(c.stopGraceMs) ?? 0,
    ports: arr(c.ports, 32).flatMap((n) => int(n, 1, 65_535) ?? []), registeredBy: procAuthor(c.registeredBy, home) ?? { kind: 'external' }, createdAt: iso(c.createdAt) ?? '',
  }, { description: words(c.description, PHRASE_MAX, home), purpose: words(c.purpose, PHRASE_MAX, home), owner: words(c.owner, 64, home) })
  return opt<HouseProc & Record<string, unknown>>({ name, status: p.status, card }, {
    run: int(p.run), startedAt: iso(p.startedAt), startedBy: procAuthor(p.startedBy, home), stoppedBy: procAuthor(p.stoppedBy, home),
    exit: exitAt ? opt<Record<string, unknown>>({ at: exitAt, cause: id(exit.cause) ?? '' }, { code: int(exit.code, -0x8000_0000, 0xffff_ffff) }) : undefined,
    reason: words(p.reason, PHRASE_MAX, home), error: words(p.error, PHRASE_MAX, home), attention: yes(p.attention), external: yes(p.external),
    ports: Array.isArray(p.ports) ? arr(p.ports, 32).flatMap((x) => { const r = rec(x), port = int(r.port, 1, 65_535); return port ? [{ port, listening: r.listening === true }] : [] }) : undefined,
    lease: p.lease ? opt<Record<string, unknown>>({ renewals: int(lease.renewals) ?? 0 }, { until: iso(lease.until), reason: words(lease.reason, PHRASE_MAX, home) }) : undefined,
    uses: Array.isArray(p.uses) ? arr(p.uses, 32).flatMap((x) => { const u = rec(x), by = procAuthor(u.by, home), until = iso(u.until); return by && until ? [{ by, until, purpose: said(u.purpose, 200, home) }] : [] }) : undefined,
  })
}

/** A label of the person's: what a screen names and paints it by, nothing else. */
export interface HouseLabel { id: string; name: string; color: string }
const LABELS_MAX = 128
/** The catalog in the tree the app published (extensions/regency/publish-rules.ts); undefined: the tree has none. */
export function houseLabels(view: unknown, home: string | undefined): HouseLabel[] | undefined {
  const all = rec(rec(rec(view).input).desks).labels
  if (!Array.isArray(all)) return undefined
  return arr(all, LABELS_MAX).flatMap((v) => {
    const l = rec(v), at = id(l.id), name = words(l.name, 32, home)
    return at && name && typeof l.color === 'string' && KIND_RE.test(l.color) ? [{ id: at, name, color: l.color }] : []
  })
}
const labels = (s: { labels: readonly HouseLabel[] | undefined }): { labels?: readonly HouseLabel[] } => (s.labels ? { labels: s.labels } : {})

type Paged = { after?: string | undefined }
const nothing = (_: Record<string, never>): Record<string, never> => ({})

/** The rows are already the ones above: the portal keeps them projected, to tell what changed (src/remoted/afar/house.ts). */
export const HOUSE_RESULTS = {
  'house.slots': (s: ListSource & { slots: readonly HouseSlot[] }) => listOf('slots', s.slots, (r) => r.slotId, s),
  // `rest` goes with the first page, whole; in what changed since a mark it is without the order, which the links tell.
  'house.desks': (s: ListSource & { desks: readonly HouseDesk[]; rest: HouseMapRest | Omit<HouseMapRest, 'order'> | undefined; links?: readonly HouseLink[] }) => ({
    ...listOf('desks', s.desks, (r) => r.id, s), ...(s.after === undefined && s.rest ? { rest: s.rest } : {}), ...(s.news && s.links ? { links: s.links } : {}),
  }),
  'house.names': names,
  'house.objects': (s: ListSource & { objects: readonly HouseObject[] }) => listOf('objects', s.objects, objectId, s),
  'house.pause': pauseBatch,
  'house.habits': habits,
  'house.extensions': extensions,
  'house.profiles': profiles,
  'house.seen': nothing,
  'house.unseen': nothing,
  'house.asks': (s: Paged & { asks: readonly HouseAsk[] }) => { const p = pageOf(s.asks, (r) => r.id, s.after); return { asks: p.rows, ...(p.more ? { more: true } : {}) } },
  'house.ask-answer': nothing,
  'house.procs': (s: Paged & { procs: readonly HouseProc[] }) => { const p = pageOf(s.procs, (r) => r.name, s.after); return { procs: p.rows, ...(p.more ? { more: true } : {}) } },
  'house.labels': labels,
  'house.pause-start': nothing,
  'house.pause-resume': nothing,
  'house.pause-cancel': nothing,
  'house.pause-remove': nothing,
  'house.pause-more': nothing,
} as const satisfies { readonly [K in keyof typeof HOUSE_CODES]: (src: never) => unknown }

export const HOUSE_EVENTS = {
  'house.slots.changed': (s: ListStep & { slots: readonly HouseSlot[]; gone: readonly string[] }) => ({ slots: s.slots, gone: s.gone, ...stepOf(s) }),
  'house.desks.changed': (s: ListStep & { desks: readonly HouseDesk[]; rest?: HouseMapRest | undefined }) => ({ desks: s.desks, ...(s.rest ? { rest: s.rest } : {}), ...stepOf(s) }),
  'house.objects.changed': (s: ListStep & { objects: readonly HouseObject[] }) => ({ objects: s.objects, ...stepOf(s) }),
  'house.pause.changed': pauseBatch,
  'house.asks.changed': (s: { asks: readonly HouseAsk[]; gone: readonly string[] }) => ({ asks: s.asks, gone: s.gone }),
  'house.procs.changed': (s: { procs: readonly HouseProc[]; gone: readonly string[] }) => ({ procs: s.procs, gone: s.gone }),
  'house.labels.changed': labels,
} as const satisfies { readonly [K in (typeof HOUSE_EVT)[keyof typeof HOUSE_EVT]['name']]: (src: never) => unknown }

// ---- what the renderer asks of this family ---------------------------------------------------------------------------

export const HOUSE_ASKS: Asks = {
  'req list': op('house.slots'),
  // The catalog of labels goes with the map, as the app has it beside the desks (layout.json).
  'req desks-get': op('house.desks', 'house.labels'),
  'req agent-names': op('house.names'),
  'req object-get': op('house.objects'),
  'req pause-get': op('house.pause'),
  'req habits': op('house.habits'),
  // The person's acts on the PC's desks: the screen asks them in the words of the Regency's `act`, each by its own line.
  'ext regency/act': op('desks.hibernate', 'desks.wake', 'desks.create', 'desks.rename', 'desks.color', 'desks.close', 'panes.hibernate', 'panes.suspend', 'panes.move', 'panes.close', 'owners.give', 'owners.revoke', 'owners.take', 'owners.return'),
  'req start': op('agents.start'),
  'req stop': op('agents.stop'),
  'req restart': op('agents.restart'),
  'req forget': op('agents.forget'),
  'req rename-slot': op('agents.rename'),
  // The owners' gestures of the app's menus, each by its own act (`owners.*`).
  ...all('ext', 'for-agents/give for-agents/gesture', op('owners.give', 'owners.revoke', 'owners.take', 'owners.return')),
  // The sessions are counted and searched here, over the slots this device already has.
  ...all('req', 'sessions-summary sessions-query', op('house.slots')),
  'event sessions-changed': op('house.slots'),
  'ext core/ask:items': op('house.asks'),
  'ext-event core/ask:items': op('house.asks'),
  'ext core/ask:answer': op('house.ask-answer'),
  'req pause-start': op('house.pause-start'),
  'req pause-resume': op('house.pause-resume'),
  'req pause-cancel': op('house.pause-cancel'),
  'req pause-remove': op('house.pause-remove'),
  'req pause-more-answer': op('house.pause-more'),
  'req ronda-get': op('ronda.get'),
  'req ronda-set': op('ronda.set'),
  'req ronda-off': op('ronda.off'),
  ...all('event', 'proc proc-removed', op('house.procs')),
  'req proc-list': op('house.procs'),
  'req proc-info': op('procs.info'),
  'req proc-start': op('procs.start'),
  'req proc-stop': op('procs.stop', 'procs.stop-force'),
  'req proc-restart': op('procs.restart', 'procs.restart-force'),
  'req proc-forget': op('procs.forget', 'procs.forget-force'),
  'req proc-use': op('procs.use'),
  'req proc-release': op('procs.release'),
  'req seen': op('house.seen'),
  'req unseen': op('house.unseen'),
  ...all('event', 'state removed', op('house.slots')),
  'event desks': op('house.desks', 'house.labels'),
  'event object': op('house.objects'),
  'event pause': op('house.pause'),
  ...all('object', 'for-agents/owner for-agents/hand for-agents/inventory for-agents/frozen for-agents/ask for-agents/being', op('house.objects')),
  ...all('object', 'for-agents/last for-agents/last-desk for-agents/welcome', never('the daemon keeps it for itself')),
  'api attentionGet': op('attention.watch'),
  'api onAttention': op('attention.watch'),
  'api attentionSeen': op('house.seen'),
  'api extSettingsSync': op('house.extensions'),
  'api listProfiles': op('house.profiles'),

  ...all('req', 'set-profile set-slot-labels set-slot-identity create', pending),
  ...all('req', 'proc-problems proc-resources proc-memory proc-ports proc-attach proc-detach proc-seen proc-problem proc-reserved proc-restore proc-empty', pending),
  ...all('event', 'profiles proc-problems proc-data', pending),
  ...all('ext', 'for-agents/resume-panes context/head', pending),
  ...all('ext-event', 'regency/tree.changed', pending),

  ...all('ext', 'for-agents/hibernated for-agents/touch', pending),

  ...all('ext-event', 'for-agents/hibernate for-agents/suspend for-agents/close-pane for-agents/move-pane for-agents/label-pane for-agents/hibernate-desk for-agents/wake-desk for-agents/create-agent-desk for-agents/rename-desk for-agents/close-desk', never('an agent asks it of the window of the machine')),
  ...all('ext', 'regency/tree.publish regency/act.take regency/act.done core/desk-rehome', never('the window of the machine does it')),
  ...all('ext-event', 'regency/act regency/shot', never('the window of the machine does it')),
  ...all('ext', 'computer/status computer/sessions computer/log computer/shot computer/export computer/setServe browser/file-reach', never('the screen and the browser of the machine')),
  ...all('ext-event', 'computer/state computer/action computer/resources', never('the screen and the browser of the machine')),
  ...all('ext', 'remote/remote.status remote/remote.on remote/remote.off remote/device.scopes remote/device.revoke remote/session.end remote/pair.begin remote/pair.state remote/pair.sas remote/pair.cancel remote/device.ways remote/code.new remote/code.confirm remote/code.remove', never('devices are paired and managed at the machine')),
  'ext processes/home': never('a file or a folder of the machine'),
  'req input': never('a terminal is typed in by its own lines'),
  ...all('req', 'agent-opened place-for-agent', never('the window of the machine does it')),
  'req object-set': never('the owners of a desk are changed by lines of their own (owners.*)'),
  'req desk-map': never('the desks are the machine\'s'),
  'req set-want': never('what a pane wants is the machine\'s to say'),
  'req habit': never('what was opened on the machine is told by the machine'),
  ...all('req', 'attach detach resize', never('a terminal is seen by its own lines, and its size is the machine\'s')),
  ...all('event', 'data resized', never('a terminal is seen by its own lines')),
  'event function-call': never('the functions are the app\'s window'),

  ...all('api', 'request notice onEvent onConnection getConnection reconnect ext afar onFocusSlot onOpenTarget', device),
  ...all('api', 'getTheme setTheme onTheme getUi setUi onUi getTerminalAppearance setTerminalAppearance onTerminalAppearance onFontSizeCommand', device),
  ...all('api', 'settingsList settingsSet settingsReset onSettingsChanged onSettingsErrors onSettingsWriteFailed setExtSetting onExtSetting', device),
  ...all('api', 'getConfirmations rememberConfirmation onConfirmations keybindingsRead onKeybindingsChanged attentionMute writeClipboard readClipboard openExternal windowsPtySync', device),
  ...all('api', 'loadLayout saveLayout backupLayout waitingSlots onWaitingSlots giveWaitingFolder onFlushLayout setActiveDesk', never('the desks are the machine\'s')),
  ...all('api', 'recentFolders rememberFolder pickFolder pickFile pathForFile inspectFile openFileExternal openPath showInFolder resolveTerminalLink', never('a file or a folder of the machine')),
  ...all('api', 'saveProfile deleteProfile onOpenProfiles listDerivedAgents saveDerivedAgent deleteDerivedAgent saveOriginalAgent', never('how an agent is launched')),
  ...all('api', 'getHandsAccount listHandsAgents signInHands cancelHandsSignIn signOutHands onHandsAccount handsBySignIn claudeForHands', never('the account of the machine')),
  ...all('api', 'settingsFile settingsOpen listMainExtensions outsideExtensions setExtensionEnabled turnOnExtension onExtensionTurnedOn externalExtensionsSync externalStep externalReady externalError', never('the settings and the extensions of the machine')),
  ...all('api', 'updateGet updateCheck updateClaim onUpdate updateApply updateCancel updateClose updateAskPending onUpdateAsk', never('the app of the machine')),
  ...all('api', 'command houseAct closeWindow onOpenDrawer onAsk answer standaloneDialog answerStandalone standaloneSize onOpenTerminalTheme panelVisible pendingTetherLink linkAssociation associateLinks onTetherLink osToast targetsReady toastReport', never('the window of the machine')),
  ...all('api', 'surfacePlace surfaceRelease onSurfaceEvent surfaceCapture surfaceFreeze offerFunctions onFunctionCall functionResult', never('the window of the machine')),
  ...all('api', 'perfGet perfHistory perfReport reportFault listFaults handFault', never('the rulers and the faults of the machine')),
}
