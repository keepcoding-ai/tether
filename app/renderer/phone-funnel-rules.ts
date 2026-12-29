// The funnel that stands for the long lists on the phone (phone-funnel.ts), pure: the items with what each one answers, the
// facets and their blocks, the cuts, the counts, "Agora" and what a cut shows. Generic over what is listed: the desks and the
// conversations are two sets of facts turned into items at the end of this file. No DOM, no clock: `now` is given.
import { paneStateOf, type PaneStateFacts } from '../shared/pane-state.ts'
import { fold } from './move-rules.ts'
import { formatAgo } from './sessions-rules.ts'

/** The most rows of "Agora". */
export const NOW_MAX = 5
/** Up to this many a cut shows everything it holds; past it, the first ones and "Corte de novo". */
export const FEW_MAX = 10
/** How many rows a cut past FEW_MAX shows, and how many "Mostrar mais" adds. */
export const STEP = 5
export const SEARCH_MAX = 8

/** The facet and the option every set has: what sleeps is shown only when asked for by them. */
export const STATE = 'state'
export const ASLEEP = 'sleep'
/** The person chose these by hand: a favourite is under "Favoritas" even while it sleeps. */
const STAR = 'star'
const showsAsleep = (state: string | undefined): boolean => state === ASLEEP || state === STAR

export interface FunnelItem {
  /** Unique in its set. */
  id: string
  name: string
  /** The second line, ready to show. */
  sub: string
  /** What waits in it; 0: nothing. */
  count: number
  /** It waits for the person: first of all, and `count` in orange. */
  waiting?: boolean
  /** Something new, that does not wait for her: after what waits. */
  news?: boolean
  /** Shown only in its own block, in the search or by the cut's link. */
  asleep?: boolean
  /** Neither waits, nor is new, nor has a known use: it is not in "Agora". */
  quiet?: boolean
  /** How recently this device was in it (0: the last one); absent: never, or not known. */
  visit?: number
  /** When it was last used, epoch ms; absent: nobody knows. */
  at?: number
  /** The blocks it is in, by facet. */
  tags: Readonly<Record<string, readonly string[]>>
}

export interface FunnelOption { id: string; label: string; hot?: boolean; color?: string }
export interface FunnelFacet {
  id: string
  title: string
  options: readonly FunnelOption[]
  /** Offered only once there is a cut. */
  later?: boolean
  /** Offered only while everything in the cut answers it: otherwise cutting by it would lose items in silence. */
  whole?: boolean
}

export type Cuts = Readonly<Record<string, string>>

export interface FunnelBlock extends FunnelOption { facet: string; count: number; pinned: boolean }
export interface FunnelBlocks { title: string; blocks: FunnelBlock[] }
export interface FunnelChip { facet: string; label: string }

export type FunnelView<T extends FunnelItem> =
  | { kind: 'search'; rows: T[]; more: number }
  | { kind: 'front'; rows: T[]; groups: FunnelBlocks[] }
  | { kind: 'cut'; chips: FunnelChip[]; total: number; rows: T[]; groups: FunnelBlocks[]; more: boolean; asleep: number }

const rank = (x: FunnelItem): number => (x.waiting ? 0 : x.news ? 1 : 2)

/** Who waits, then what is new, then the ones this device was in last, then the last used; the rest as given. */
export function sortItems<T extends FunnelItem>(items: readonly T[]): T[] {
  return items.map((x, i) => ({ x, i })).sort((a, b) =>
    rank(a.x) - rank(b.x)
    || (a.x.visit ?? Number.MAX_SAFE_INTEGER) - (b.x.visit ?? Number.MAX_SAFE_INTEGER)
    || (b.x.at ?? 0) - (a.x.at ?? 0)
    || a.i - b.i).map(({ x }) => x)
}

const wears = (x: FunnelItem, facet: string, option: string): boolean => x.tags[facet]?.includes(option) === true

/** What a cut holds: every cut answered, and the sleeping ones only when the cut asks for them. */
export function cutItems<T extends FunnelItem>(items: readonly T[], cuts: Cuts): T[] {
  const asked = Object.entries(cuts)
  return items.filter(x => (!x.asleep || showsAsleep(cuts[STATE])) && asked.every(([f, o]) => wears(x, f, o)))
}

/** The cuts whose block still exists (a label may be gone). */
export function liveCuts(facets: readonly FunnelFacet[], cuts: Cuts): Cuts {
  return Object.fromEntries(Object.entries(cuts).filter(([f, o]) => facets.some(x => x.id === f && x.options.some(p => p.id === o))))
}

export const withCut = (cuts: Cuts, facet: string, option: string): Cuts => ({ ...cuts, [facet]: option })
export const withoutCut = (cuts: Cuts, facet: string): Cuts => Object.fromEntries(Object.entries(cuts).filter(([f]) => f !== facet))

export const pinId = (facet: string, option: string): string => `${facet}:${option}`
export const togglePin = (pins: readonly string[], id: string): string[] => (pins.includes(id) ? pins.filter(p => p !== id) : [...pins, id])

/** A facet's blocks, each with what it would hold over the other cuts. The pinned ones come first; no other ever moves. */
function blocksOf(items: readonly FunnelItem[], facet: FunnelFacet, cuts: Cuts, pins: readonly string[]): FunnelBlocks {
  const others = Object.entries(cuts).filter(([f]) => f !== facet.id)
  const counts = new Map<string, number>()
  for (const x of items) {
    if (!others.every(([f, o]) => wears(x, f, o))) continue
    for (const o of x.tags[facet.id] ?? []) {
      if (x.asleep && !showsAsleep(facet.id === STATE ? o : cuts[STATE])) continue
      counts.set(o, (counts.get(o) ?? 0) + 1)
    }
  }
  const blocks = facet.options.map((o): FunnelBlock => ({ ...o, facet: facet.id, count: counts.get(o.id) ?? 0, pinned: pins.includes(pinId(facet.id, o.id)) }))
  return { title: facet.title, blocks: [...blocks.filter(b => b.pinned), ...blocks.filter(b => !b.pinned)] }
}

export interface FunnelAsk { cuts: Cuts; query: string; pins: readonly string[]; limit: number }

/** What the funnel shows. `items` sorted (sortItems). */
export function funnelView<T extends FunnelItem>(items: readonly T[], facets: readonly FunnelFacet[], ask: FunnelAsk): FunnelView<T> {
  const query = fold(ask.query.trim())
  if (query) {
    const hits = items.filter(x => fold(x.name).includes(query))
    return { kind: 'search', rows: hits.slice(0, SEARCH_MAX), more: Math.max(0, hits.length - SEARCH_MAX) }
  }
  const cuts = liveCuts(facets, ask.cuts)
  const offered = facets.filter(f => f.options.length > 0)
  if (Object.keys(cuts).length === 0) {
    return {
      kind: 'front',
      rows: items.filter(x => !x.asleep && !x.quiet).slice(0, NOW_MAX),
      groups: offered.filter(f => !f.later).map(f => blocksOf(items, f, cuts, ask.pins)),
    }
  }
  const held = cutItems(items, cuts)
  const few = held.length <= FEW_MAX
  const groups = few ? [] : offered
    .filter(f => cuts[f.id] === undefined && (!f.whole || held.every(x => (x.tags[f.id]?.length ?? 0) > 0)))
    .map(f => blocksOf(items, f, cuts, ask.pins))
  // What no block divides any further, or leaves out, is walked instead: nothing is out of reach.
  const divides = groups.some(g => g.blocks.some(b => b.count > 0 && b.count < held.length))
  const reached = divides && held.every(x => groups.some(g => g.blocks.some(b => wears(x, b.facet, b.id))))
  // Without a cut by state, who waits is within reach of the tap on its row, up to FEW_MAX (sortItems puts them first).
  const waiting = cuts[STATE] === undefined ? held.filter(x => x.waiting).length : 0
  const rows = few ? held : held.slice(0, Math.max(STEP, ask.limit, Math.min(waiting, FEW_MAX)))
  return {
    kind: 'cut',
    chips: facets.flatMap(f => { const o = f.options.find(p => p.id === cuts[f.id]); return o ? [{ facet: f.id, label: o.label }] : [] }),
    total: held.length,
    rows,
    groups: divides ? groups : [],
    more: !reached && rows.length < held.length,
    asleep: cuts[STATE] === undefined ? cutItems(items, withCut(cuts, STATE, ASLEEP)).length : 0,
  }
}

/** The title over the rows of a cut. Without a cut by state, who waits leads the rows, whatever its age. */
export function cutTitle(view: { rows: readonly FunnelItem[]; total: number; chips: readonly FunnelChip[] }): string {
  const { rows, total } = view
  if (!view.chips.some(c => c.facet === STATE) && rows.some(x => x.waiting)) return `Primeiro quem espera você · ${rows.length} de ${total}`
  return rows.length === total ? `${total} ${total === 1 ? 'item' : 'itens'}` : `Os ${rows.length} mais recentes de ${total}`
}

// ---------- the desks ----------

export type FunnelDeskKind = 'mine' | 'agent' | 'browser' | 'drawer'

export interface DeskFacts {
  id: string
  name: string
  /** The desk on screen. */
  active: boolean
  asleep: boolean
  /** Absent: a desk of the house that is none of these (the Regency). */
  kind?: FunnelDeskKind
  /** Its panes that finished or wait: the orange number of its pill. */
  attention: number
  busy: boolean
}

export const DESK_FACETS: readonly FunnelFacet[] = [
  { id: STATE, title: 'Estado', options: [{ id: 'ask', label: 'Esperam você', hot: true }, { id: 'on', label: 'Ativas' }, { id: ASLEEP, label: 'Hibernadas' }] },
  { id: 'kind', title: 'Tipo', options: [{ id: 'mine', label: 'Minhas' }, { id: 'agent', label: 'De agentes' }, { id: 'browser', label: 'Navegador' }, { id: 'drawer', label: 'Gavetas' }] },
]

/** The kinds a pane can be moved to: the desks of the row, the person's and the agents'. */
const MOVE_KINDS: readonly string[] = ['mine', 'agent'] satisfies FunnelDeskKind[]
/** DESK_FACETS without the kinds a move never offers. */
export const MOVE_FACETS: readonly FunnelFacet[] = DESK_FACETS.map(f => (f.id === 'kind' ? { ...f, options: f.options.filter(o => MOVE_KINDS.includes(o.id)) } : f))

/** Where a pane of the desk `from` can go. */
export const moveTargets = <T extends DeskFacts>(desks: readonly T[], from: string): T[] =>
  desks.filter(d => d.id !== from && d.kind !== undefined && MOVE_KINDS.includes(d.kind))

/** `visited`: the desks this device was in, most recent first. */
export function deskItems(desks: readonly DeskFacts[], visited: readonly string[]): FunnelItem[] {
  const seen = new Map(visited.map((id, i) => [id, i]))
  return sortItems(desks.map((d): FunnelItem => {
    const waiting = d.attention > 0
    const visit = seen.get(d.id)
    return {
      id: d.id, name: d.name, count: d.attention,
      sub: d.active ? 'aberta aqui' : d.asleep ? 'hibernada' : d.busy ? 'em andamento' : '',
      // A desk that sleeps and waits is not hidden: who needs the person comes before sleep (pane-state.ts).
      ...(waiting ? { waiting } : {}), ...(d.asleep && !waiting && !d.active ? { asleep: true } : {}),
      ...(visit !== undefined ? { visit } : {}),
      tags: { [STATE]: [...(waiting ? ['ask'] : []), d.asleep ? ASLEEP : 'on'], kind: d.kind ? [d.kind] : [] },
    }
  }))
}

// ---------- the conversations ----------

export interface AgentFacts extends PaneStateFacts {
  /** The slot's id, which is its pane's too. */
  id: string
  name: string
  /** The ids of the labels it wears. */
  labels: readonly string[]
  /** Its last activity, epoch ms; absent or 0: not known. */
  at?: number
}

export interface ChannelFacts {
  id: string
  /** With its `#` or `!`. */
  name: string
  /** Its pane's id, by which a visit is known. */
  paneId: string
  /** Lines not seen, the ones to her included. */
  unread: number
  /** What calls her: lines to her, reactions that ask her, polls that wait for her vote. */
  calls: number
  /** The first of those calls, in one line. */
  call?: string
  starred: boolean
  labels: readonly string[]
  /** When its last message was said, epoch ms; absent: not known, and then it never sleeps. */
  at?: number
}

export interface ChatItem extends FunnelItem { kind: 'agent' | 'channel'; ref: string; starred?: boolean }

export interface FunnelLabel { id: string; name: string; color: string }

export function chatFacets(labels: readonly FunnelLabel[]): FunnelFacet[] {
  return [
    { id: STATE, title: 'Estado', options: [
      { id: 'ask', label: 'Esperam você', hot: true }, { id: 'news', label: 'Com novidade' }, { id: 'work', label: 'Trabalhando' },
      { id: STAR, label: 'Favoritas' }, { id: 'idle', label: 'Paradas' }, { id: ASLEEP, label: 'Dormindo' },
    ] },
    { id: 'label', title: 'Assunto', options: labels.map(l => ({ id: l.id, label: l.name, color: l.color })) },
    { id: 'when', title: 'Quando', later: true, whole: true, options: [{ id: 'day', label: 'Hoje' }, { id: 'week', label: 'Nesta semana' }, { id: 'old', label: 'Antes' }] },
  ]
}

/** A channel with nothing for the person and no message for this long sleeps. */
const WEEK_MS = 7 * 86_400_000
/** How many labels a channel's line names: it wears those of everybody in it, and the time must still fit. */
const CHANNEL_LABELS_SHOWN = 2
const whenOf = (at: number, now: number): string => (at >= new Date(now).setHours(0, 0, 0, 0) ? 'day' : now - at < WEEK_MS ? 'week' : 'old')

/** `visited`: the panes this device was in, most recent first. */
export function chatItems(agents: readonly AgentFacts[], channels: readonly ChannelFacts[], labels: readonly FunnelLabel[], visited: readonly string[], now: number): ChatItem[] {
  const seen = new Map(visited.map((id, i) => [id, i]))
  const names = new Map(labels.map(l => [l.id, l.name]))
  const line = (parts: readonly (string | undefined)[], worn: readonly string[], at: number | undefined): string =>
    [...parts, ...worn.map(l => names.get(l)), at === undefined ? undefined : formatAgo(now - at)].filter(Boolean).join(' · ')
  const known = (ids: readonly string[]): string[] => ids.filter(id => names.has(id))
  const ofAgent = (a: AgentFacts): ChatItem => {
    const { state, mark, text } = paneStateOf(a)
    const waiting = state === 'waiting', news = mark === 'done', asleep = state === 'asleep'
    const at = a.at || undefined
    const visit = seen.get(a.id)
    const worn = known(a.labels)
    return {
      id: `agent:${a.id}`, kind: 'agent', ref: a.id, name: a.name, sub: line([text], worn, at), count: waiting || news ? 1 : 0,
      ...(waiting ? { waiting } : {}), ...(news ? { news } : {}), ...(asleep ? { asleep } : {}),
      ...(!waiting && !news && visit === undefined && at === undefined ? { quiet: true } : {}),
      ...(visit !== undefined ? { visit } : {}), ...(at !== undefined ? { at } : {}),
      tags: { [STATE]: [waiting ? 'ask' : news ? 'news' : asleep ? ASLEEP : state === 'busy' ? 'work' : 'idle'], label: worn, when: at === undefined ? [] : [whenOf(at, now)] },
    }
  }
  const ofChannel = (c: ChannelFacts): ChatItem => {
    const waiting = c.calls > 0, news = !waiting && c.unread > 0
    const at = c.at || undefined
    const asleep = !waiting && !news && at !== undefined && now - at >= WEEK_MS
    const visit = seen.get(c.paneId)
    const worn = known(c.labels)
    const unread = c.unread > 0 ? `${c.unread} ${c.unread === 1 ? 'mensagem nova' : 'mensagens novas'}` : undefined
    return {
      id: `channel:${c.id}`, kind: 'channel', ref: c.id, name: c.name, sub: line([c.call ?? unread ?? 'canal'], worn.slice(0, CHANNEL_LABELS_SHOWN), at), count: waiting ? c.calls : c.unread,
      ...(waiting ? { waiting } : {}), ...(news ? { news } : {}), ...(c.starred ? { starred: true } : {}),
      ...(asleep ? { asleep } : {}), ...(!waiting && !news && visit === undefined && at === undefined ? { quiet: true } : {}),
      ...(visit !== undefined ? { visit } : {}), ...(at !== undefined ? { at } : {}),
      tags: { [STATE]: [waiting ? 'ask' : news ? 'news' : asleep ? ASLEEP : 'idle', ...(c.starred ? [STAR] : [])], label: worn, when: at === undefined ? [] : [whenOf(at, now)] },
    }
  }
  return sortItems([...channels.map(ofChannel), ...agents.map(ofAgent)])
}
