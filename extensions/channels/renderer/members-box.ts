// The members' box of a channel: the core's rich picker (tags, virtual rows, pages) opened over the conversation by the count of
// members, by "Juntar agente…" and by the gestures on several members (Calar, Ensurdecer, Tirar). Pure: the chips, the arguments of
// a page of the daemon's `members` request, and the local pages of the agents outside the channel. No DOM, no daemon.
import type { PickItem, PickPageQuery, PickTag } from '../../../app/renderer/ext-api.ts'
import { hueOf } from '../../../app/renderer/agent-hue.ts'
import { MEMBER_STATE_TAGS, matchesQuery, type MemberFacts, type MemberStateTag } from '../daemon/members-page.ts'
import type { MemberInfo } from '../daemon/requests.ts'
import { compareNamed } from './names.ts'
import { JOIN_GROUP, JOIN_MARK } from './texts.ts'
import type { EmblemReader } from './view-model.ts'
import type { PaneState } from '../../../app/shared/pane-state.ts'

/** The chip of the pack "membros · N": on, the box lists the channel's members (in pages from the daemon); off, every agent. */
export const MEMBERS_PACK = 'pack:members'
const DESK_PREFIX = 'desk:'
const STATE_PREFIX = 'state:'

export const STATE_TAG_TEXT: Readonly<Record<MemberStateTag, string>> = {
  live: 'vivo/ocupado', waiting: 'espera você', suspended: 'suspenso', asleep: 'hibernando',
}
export const TAG_GROUP = { desk: 'Mesa', state: 'Estado', pack: 'Pacote' } as const

/** How many rows a page asks for. */
export const BOX_PAGE = 50

/** "membros · 12": the pack's chip. */
export const packLabel = (count: number): string => `membros · ${count}`

/**
 * The chips: the desks the channel's members are in (in the order given), the four states and, when `count` is given, the pack of
 * the members (the box of the count and of "Juntar agente…"; the gestures on members list only members, so they have no pack).
 */
export function boxTags(desks: readonly { id: string; name: string }[], count?: number): PickTag[] {
  return [
    ...desks.map(d => ({ id: DESK_PREFIX + d.id, label: d.name, group: TAG_GROUP.desk })),
    ...MEMBER_STATE_TAGS.map(s => ({ id: STATE_PREFIX + s, label: STATE_TAG_TEXT[s], group: TAG_GROUP.state })),
    ...(count !== undefined ? [{ id: MEMBERS_PACK, label: packLabel(count), group: TAG_GROUP.pack }] : []),
  ]
}

/** The desks that hold a member, in the tree's order (the chips of the box): one walk over the tree per opening. */
export function membersDesks(tree: readonly { id: string; name: string; panes: readonly { id: string }[] }[], members: ReadonlySet<string>): { id: string; name: string }[] {
  return tree.filter(d => d.panes.some(p => members.has(p.id))).map(d => ({ id: d.id, name: d.name }))
}

/** What the chips that are on say: the desks, the states and whether the pack of the members is on. */
export function chipsOf(tags: readonly string[]): { desks: string[]; states: MemberStateTag[]; pack: boolean } {
  return {
    desks: tags.filter(t => t.startsWith(DESK_PREFIX)).map(t => t.slice(DESK_PREFIX.length)),
    states: tags.filter(t => t.startsWith(STATE_PREFIX)).map(t => t.slice(STATE_PREFIX.length)).filter((s): s is MemberStateTag => (MEMBER_STATE_TAGS as readonly string[]).includes(s)),
    pack: tags.includes(MEMBERS_PACK),
  }
}

/**
 * The arguments of a page of the daemon's `members` request for what the box asks (the text, the chips, the cursor). `last`: the
 * members with no desk, which the daemon orders after the others so their group ("Sem mesa") is one run across the pages.
 */
export function membersArgs(channel: string, q: PickPageQuery, limit = BOX_PAGE, last: readonly string[] = []): Record<string, unknown> {
  const c = chipsOf(q.tags)
  const query = q.query.trim()
  return {
    channel, limit,
    ...(q.cursor !== undefined ? { cursor: q.cursor } : {}), ...(query !== '' ? { query } : {}),
    ...(c.desks.length > 0 ? { desks: c.desks } : {}), ...(c.states.length > 0 ? { states: c.states } : {}),
    ...(last.length > 0 ? { last } : {}),
  }
}

/**
 * A page of the daemon's `members` answer: the paged form (`items`, `next`) as it comes; from a daemon older than the pages (it
 * ignores the page's arguments and answers the whole `members`), the whole list in one page, filtered by the text here (the chips
 * of desk and state are not applied) and in name order. Anything else is an empty page: it never throws.
 */
export function memberPageOf(answer: unknown, query: string): { items: Array<MemberInfo & MemberFacts>; next?: string } {
  const r = (typeof answer === 'object' && answer !== null ? answer : {}) as { items?: unknown; next?: unknown; members?: unknown }
  const listed = (v: unknown): Array<MemberInfo & MemberFacts> =>
    Array.isArray(v) ? v.filter((m): m is MemberInfo & MemberFacts => typeof m === 'object' && m !== null && typeof m.id === 'string' && typeof m.name === 'string') : []
  if (Array.isArray(r.items)) return { items: listed(r.items), ...(typeof r.next === 'string' ? { next: r.next } : {}) }
  const q = query.trim()
  return { items: listed(r.members).filter(m => matchesQuery(m, q === '' ? undefined : q)).sort(compareNamed) }
}

/**
 * A row of an agent with no desk (a live session no pane shows): under the heading "Sem mesa", the mark "sem mesa" first in its
 * detail. Rows of agents with a place are left as they are (no heading), so the box keeps its order and its rows.
 */
export function noDeskRow<T>(item: PickItem<T>, noDesk: boolean): PickItem<T> {
  if (!noDesk) return item
  const detail = item.detail ? `${JOIN_MARK.noDesk} · ${item.detail}` : JOIN_MARK.noDesk
  return { ...item, group: JOIN_GROUP.noDesk, detail }
}

/** The state chip a pane state answers to (an ended process answers none, as in the daemon). */
export function stateTagOfPane(state: PaneState | undefined, ended: boolean): MemberStateTag | undefined {
  if (state === undefined || ended) return undefined
  return state === 'busy' || state === 'idle' ? 'live' : state
}

/** An agent of the tether as the box's local pages know it. */
export interface BoxAgent {
  id: string; name: string; kind: string; desk?: string; state?: PaneState; ended?: boolean; /** A live session no pane shows ("Sem mesa"). */ noDesk?: boolean
  /** The desk's title, for its heading. */ deskTitle?: string
  /** Its desk sleeps: the agent goes under "Parados", marked "mesa dormindo". */ deskAsleep?: boolean
  /** The channel took it out (`members.removed`): the row says "tirado deste canal". */ removed?: boolean
}

/** How the box with every agent groups its rows (G5): the active desk, then the desks in the queue's order. */
export interface BoxOrder { active?: string; desks?: readonly string[] }

const stoppedOf = (a: BoxAgent): boolean => a.ended === true || a.deskAsleep === true

/**
 * The group of an agent in the box with every agent, as the join's list had it, in this order: "Nesta mesa · x" (the active desk),
 * "Mesa · x" (the other desks, in the queue's order), "Gaveta e blocos" (a pane with no desk), "Sem mesa" (a live session no pane
 * shows) and last "Parados" (an ended agent or one of a sleeping desk, still callable). Returns the heading and its rank.
 */
export function boxGroupOf(a: BoxAgent, order: BoxOrder): { group: string; rank: number } {
  if (stoppedOf(a)) return { group: JOIN_GROUP.stopped, rank: 4e9 }
  if (a.noDesk === true) return { group: JOIN_GROUP.noDesk, rank: 3e9 }
  if (a.desk === undefined) return { group: JOIN_GROUP.drawer, rank: 2e9 }
  const title = a.deskTitle ?? a.desk
  if (a.desk === order.active) return { group: `Nesta mesa · ${title}`, rank: -1 }
  const q = order.desks?.indexOf(a.desk) ?? -1
  return { group: `Mesa · ${title}`, rank: q >= 0 ? q : 1e6 }
}

/**
 * A page of every agent (the box with the pack off): the same filters and order as the daemon's members, from the app's own list.
 * The cursor is the place where the page starts.
 */
export function agentsPage(agents: readonly BoxAgent[], q: PickPageQuery, limit = BOX_PAGE, order?: BoxOrder): { items: BoxAgent[]; next?: string } {
  const c = chipsOf(q.tags)
  const query = q.query.trim()
  const kept = agents.filter(a => matchesQuery(a, query === '' ? undefined : query)
    && (c.desks.length === 0 || (a.desk !== undefined && c.desks.includes(a.desk)))
    && (c.states.length === 0 || ((t => t !== undefined && c.states.includes(t))(stateTagOfPane(a.state, a.ended === true)))))
  // The agents with no desk go last (their group, "Sem mesa", is one run); by name inside each part.
  // With an order, the groups of the join's list, each one run across the pages (a desk off the queue ties by its id).
  const sorted = order
    ? kept.map(a => ({ a, g: boxGroupOf(a, order) })).sort((x, y) => x.g.rank - y.g.rank || (x.g.rank === 1e6 ? (x.a.desk! < y.a.desk! ? -1 : x.a.desk! > y.a.desk! ? 1 : 0) : 0) || compareNamed(x.a, y.a)).map(x => x.a)
    : [...kept].sort((a, b) => Number(a.noDesk === true) - Number(b.noDesk === true) || compareNamed(a, b))
  const at = q.cursor !== undefined ? Math.max(0, Number.parseInt(q.cursor, 10) || 0) : 0
  const items = sorted.slice(at, at + limit)
  return { items, ...(at + limit < sorted.length ? { next: String(at + limit) } : {}) }
}

/** An agent of the box with the pack off: its identity and state, and "no canal" for who is in already (the row starts marked). */
export function agentBoxItem(a: BoxAgent, inside: boolean, emblemOf?: EmblemReader, order?: BoxOrder): PickItem<string> {
  const emblem = emblemOf?.(a.id)
  if (order) {
    const marks = [
      ...(a.removed ? [JOIN_MARK.removed] : []), ...(inside ? ['no canal'] : []), ...(a.noDesk && !a.ended ? [JOIN_MARK.noDesk] : []),
      ...(a.ended ? [JOIN_MARK.stopped] : []), ...(a.deskAsleep ? [JOIN_MARK.asleep] : []),
    ]
    return {
      value: a.id, label: `${a.name} · ${a.kind}`, engine: a.kind, letter: a.name.charAt(0).toUpperCase() || '?', hue: hueOf(a.id),
      ...(a.state && !a.ended ? { state: a.state } : {}), ...(marks.length > 0 ? { detail: marks.join(' · ') } : {}),
      group: boxGroupOf(a, order).group, ...(emblem ? { emblem } : {}),
    }
  }
  return noDeskRow({
    value: a.id, label: `${a.name} · ${a.kind}`, engine: a.kind, letter: a.name.charAt(0).toUpperCase() || '?', hue: hueOf(a.id),
    ...(a.state && !a.ended ? { state: a.state } : {}), ...(inside ? { detail: 'no canal' } : a.ended ? { detail: 'parado' } : {}),
    ...(emblem ? { emblem } : {}),
  }, a.noDesk === true)
}
