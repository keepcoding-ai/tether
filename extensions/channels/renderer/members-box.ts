// The members' box of a channel: the core's rich picker (tags, virtual rows, pages) opened over the conversation by the count of
// members, by "Juntar agente…" and by the gestures on several members (Calar, Ensurdecer, Tirar). Pure: the chips, the arguments of
// a page of the daemon's `members` request, and the local pages of the agents outside the channel. No DOM, no daemon.
import type { PickItem, PickPageQuery, PickTag } from '../../../app/renderer/ext-api.ts'
import { hueOf } from '../../../app/renderer/agent-hue.ts'
import { MEMBER_STATE_TAGS, matchesQuery, type MemberStateTag } from '../daemon/members-page.ts'
import { compareNamed } from './names.ts'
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

/** The arguments of a page of the daemon's `members` request for what the box asks (the text, the chips, the cursor). */
export function membersArgs(channel: string, q: PickPageQuery, limit = BOX_PAGE): Record<string, unknown> {
  const c = chipsOf(q.tags)
  const query = q.query.trim()
  return {
    channel, limit,
    ...(q.cursor !== undefined ? { cursor: q.cursor } : {}), ...(query !== '' ? { query } : {}),
    ...(c.desks.length > 0 ? { desks: c.desks } : {}), ...(c.states.length > 0 ? { states: c.states } : {}),
  }
}

/** The state chip a pane state answers to (an ended process answers none, as in the daemon). */
export function stateTagOfPane(state: PaneState | undefined, ended: boolean): MemberStateTag | undefined {
  if (state === undefined || ended) return undefined
  return state === 'busy' || state === 'idle' ? 'live' : state
}

/** An agent of the tether as the box's local pages know it. */
export interface BoxAgent { id: string; name: string; kind: string; desk?: string; state?: PaneState; ended?: boolean }

/**
 * A page of every agent (the box with the pack off): the same filters and order as the daemon's members, from the app's own list.
 * The cursor is the place where the page starts.
 */
export function agentsPage(agents: readonly BoxAgent[], q: PickPageQuery, limit = BOX_PAGE): { items: BoxAgent[]; next?: string } {
  const c = chipsOf(q.tags)
  const query = q.query.trim()
  const kept = agents.filter(a => matchesQuery(a, query === '' ? undefined : query)
    && (c.desks.length === 0 || (a.desk !== undefined && c.desks.includes(a.desk)))
    && (c.states.length === 0 || ((t => t !== undefined && c.states.includes(t))(stateTagOfPane(a.state, a.ended === true)))))
  const sorted = [...kept].sort(compareNamed)
  const at = q.cursor !== undefined ? Math.max(0, Number.parseInt(q.cursor, 10) || 0) : 0
  const items = sorted.slice(at, at + limit)
  return { items, ...(at + limit < sorted.length ? { next: String(at + limit) } : {}) }
}

/** An agent of the box with the pack off: its identity and state, and "no canal" for who is in already (the row starts marked). */
export function agentBoxItem(a: BoxAgent, inside: boolean, emblemOf?: EmblemReader): PickItem<string> {
  const emblem = emblemOf?.(a.id)
  return {
    value: a.id, label: `${a.name} · ${a.kind}`, engine: a.kind, letter: a.name.charAt(0).toUpperCase() || '?', hue: hueOf(a.id),
    ...(a.state && !a.ended ? { state: a.state } : {}), ...(inside ? { detail: 'no canal' } : a.ended ? { detail: 'parado' } : {}),
    ...(emblem ? { emblem } : {}),
  }
}
