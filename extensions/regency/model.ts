// The Regency's model: who waits for the person, the conversations and the tree of desks and panes. Pure: no DOM, no `ui`,
// nothing from the app or the daemon but types. Everything in and out is JSON (the app's screen reads it today; a remote
// interface reads it later), and every item carries an explicit target `{ kind, id }`, never "the active one". The value
// imports are rules, themselves pure: the pane's state (app/shared/pane-state.ts: the tree, the filter and the quick view's
// card read the same rule), the efforts' statuses and the channels' groups and order (every channel list reads them).
import type { DeskTree } from '../../app/renderer/ext-api.ts'
import type { ChannelSummary } from '../channels/daemon/requests.ts'
import { compareFacts, convFacts, groupOf, type GroupFacts, type GroupId } from '../channels/renderer/channel-groups.ts'
import { paneStateOf, type PaneMark, type PaneState } from '../../app/shared/pane-state.ts'
import { effortDoneAt, STATUSES, STATUS_LABEL, type Status } from '../efforts/rules.ts'
import type { UserType } from '../../app/renderer/agent-identity-rules.ts'
import { DONE_SHOWN_MAX, splitDone, type DoneAt } from '../done-rules.ts'

export type TargetKind = 'desk' | 'pane' | 'channel' | 'agent' | 'session' | 'effort'
export interface Target { kind: TargetKind; id: string }

/**
 * The state filter of the tree: "Acordadas" (every pane not asleep, the opening one), "Todos", then one per state:
 * "Esperam você", "Trabalhando", "Livre", "Hibernando".
 */
export type TreeFilter = 'awake' | 'all' | PaneState
export const TREE_FILTERS: readonly TreeFilter[] = ['awake', 'all', 'waiting', 'busy', 'idle', 'suspended', 'asleep']
/** The filter the tree starts on and returns to. */
export const DEFAULT_FILTER: TreeFilter = 'awake'
/** Whether a filter narrows the view (the shelf and "Fechadas" step aside; the folds stand): the default and "Todos" do not. */
export const narrows = (filter: TreeFilter): boolean => filter !== 'all' && filter !== DEFAULT_FILTER

/**
 * The core's empty pane (app/shared/empty.ts: a place reserved before choosing what opens there) is not a pane of the tree:
 * a desk holding only it is an empty desk.
 */
const PLACEHOLDER_PREFIX = 'empty:'

/** The fold id of "Fechadas" in `collapsed` (desks are `desk-…`, groups are a pane id or `you`: no collision). */
export const CLOSED_ID = 'closed'
/** The most rows "Fechadas" holds (the core caps it too; the rest lives in the Sessions menu). */
export const CLOSED_LIMIT = 50

/** An ended session with no tab, as the core hands it over (newest first). */
export interface ClosedInput { slotId: string; kind: string; name: string; title?: string; endedAt?: string }

/** The marks of one channel, as counts (same shape as the channels feed). */
export interface ChannelMarksInput {
  unread: number; toMe: number; asks: number; owed: number
  /** The oldest call not yet answered, in one line ("conferente: Posso seguir?"), and which kind it is. */
  first?: { why: 'to-you' | 'reaction-asks' | 'poll-owed'; text: string }
}

/** Who owns a desk or a pane: the id (an agent's is its pane's), the name to show and, when the house declares it, what the owner is. */
export interface OwnerRef { id: string; name: string; type?: UserType }

/** A pane that is an agent's. `id` is the pane id. */
export interface AgentRef {
  id: string
  kind: string
  name: string
  emblem?: { name: string; color: string; icon: string }
  /** The hue the agent wears (0-359): the one the person chose in "Cor…", else the automatic one. A remote screen draws its letter with it. */
  hue?: number
  /** The LABEL of the agent's folder (last segment of its path), never the path. */
  folderLabel?: string
}

export interface RegencyInput {
  desks: DeskTree
  /** The owner boards, as plain data (by desk id and by pane id). */
  owners: { desk: Record<string, OwnerRef>; pane: Record<string, OwnerRef> }
  channels: ChannelSummary[]
  /** Epoch ms the model is built at (absent: now): what is older than 7 days is archived. */
  now?: number
  /** By channel id. A channel with no entry has no marks. */
  channelMarks: Record<string, ChannelMarksInput>
  agents: AgentRef[]
  /**
   * When each thing began to wait the person (epoch ms), by `"<kind>:<id>"` of its target (`pane:x`, `agent:x`, `channel:c`).
   * What has no time goes after what has, in the order it came.
   */
  since: Record<string, number>
  /** Desks (or, by agent, groups) folded in the tree, by id. */
  collapsed: string[]
  /** The Regency's own desk, left out of the tree and of "Esperam você". */
  selfDeskId?: string
  /** Ended sessions with no tab, newest first. Absent = none. */
  closed?: ClosedInput[]
  /** Which panes the tree shows (default `'all'`). Does not touch `waiting` or `conversations`. */
  filter?: TreeFilter
  /** Search text over the tree (default none). Not kept in the layout. */
  query?: string
  /** The efforts, while the efforts extension is on and answering (absent: the Regency is as it was before efforts). */
  efforts?: EffortsInput
}

/** An effort as the Regency reads it (the part of the efforts' Summary it shows). */
export interface EffortInput {
  id: string
  title: string
  status: Status
  /** The owner's slotId ('' for none) and the last name seen for it. */
  owner: string
  ownerName: string
  ownerType?: UserType
  openDecisions: number
  /** The effort's channel id, when it has one. */
  channel?: string
  /** The channel is being made, or is not listed yet: a click waits for it (effort-click-rules.ts `waiting`). */
  channelSoon?: true
  /** ISO time of the last change. */
  updated: string
  /** ISO time it was concluded (absent on one not done, or closed before the field existed). */
  closedAt?: string
}

/** An open decision of an effort, asked of the person. */
export interface DecisionInput {
  effortId: string
  id: string
  question: string
  options?: string[]
  /** Who asked: an agent's slot id (the mark), or 'user'. */
  askedBy?: string
  askedByName: string
  askedByType?: UserType
  /** ISO time it was asked. */
  askedAt?: string
  /** The revision shown (edits so far); the card sends it back with the answer. Absent: the answer carries none. */
  rev?: number
}

export interface EffortsInput {
  efforts: EffortInput[]
  decisions: DecisionInput[]
  /** Epoch ms of the person's local midnight today: a done effort's channel keeps its line in "Frentes" until then. */
  todayStart: number
  /**
   * The section's folds: `EFFORTS_FOLD` folds the whole section, a status folds its group. "Concluído" starts folded, so for it
   * the fold kept is the opposite (`EFFORTS_DONE_OPEN` means open).
   */
  folds: string[]
}

/** The fold ids of the "Efforts" section (`EffortsInput.folds`). */
export const EFFORTS_FOLD = 'efforts'
export const EFFORTS_DONE_OPEN = 'done:open'

export type WaitingReason = 'agent-waiting' | 'seal' | 'to-you' | 'reaction-asks' | 'poll-owed' | 'decision' | 'review'

export interface WaitingItem {
  /** Unique in the list: `"<kind>:<id>:<reason>"`. */
  key: string
  target: Target
  reason: WaitingReason
  /** The pane's title or `#channel`. */
  label: string
  /** How many (lines, reactions, polls) for the channel reasons. */
  count?: number
  /** What is asked, in one line (a channel's oldest call of this kind: "conferente: Posso seguir?"). */
  said?: string
  since?: number
  /** The desk of a pane. */
  desk?: Target
  /** The decision asked (reason `decision`): its id, the question, the options (none: a short answer) and who asked. */
  decision?: { id: string; question: string; options?: string[]; askedBy?: string; askedByName: string; askedByType?: UserType; rev?: number }
  /** The effort's owner, by name (reasons `decision` and `review`). */
  ownerName?: string
  /** The effort's owner, by slot id (reason `review`: its mark), and what it is. */
  ownerId?: string
  ownerType?: UserType
}

/** What a list tells of its rows when it is folded (hiddenMarks). */
export interface HiddenMarks { unread: number; toMe: boolean }

/** An effort's line, in "Frentes" or in "Favoritos". */
export interface EffortRow {
  /** A done one: when it was concluded (ISO). */
  doneAt?: string
  target: Target
  title: string
  status: Status
  owner: string
  ownerName: string
  ownerType?: UserType
  /** Open decisions (the orange "?" when more than zero). */
  decisions: number
  /** The effort's channel (its id), open or closed, when the input knows it: what the star is put on. */
  channel?: string
  /** The channel is on its way: a click opens it once it comes. */
  channelSoon?: true
  /** The channel has the person's star. */
  starred?: true
  /** The channel's marks, when this line is the channel's one place (a closed channel keeps its own line, in Encerrados). */
  marks?: ChannelMarksInput
}

/**
 * A status group of the section. `rows` is empty when folded; `count` and `marks` are always of all its rows, folded or not.
 * In "Concluído" the rows go newest first and `recent` says how many of them (the first ones) are not archived.
 */
export interface EffortGroup { status: Status; label: string; count: number; collapsed: boolean; rows: EffortRow[]; marks: HiddenMarks; recent?: number }

/**
 * The "Efforts" section, without the efforts in "Favoritos": the count of the open ones (not done), the marks of all its
 * rows and the five groups, in the board's order.
 */
export interface EffortSection { open: number; collapsed: boolean; groups: EffortGroup[]; marks: HiddenMarks }

/** A line of "Favoritos": an effort (one line for it and its channel), else a channel. */
export type FavoriteRow = { effort: EffortRow; conv?: undefined } | { conv: ConvRow; effort?: undefined }

export interface ConvRow {
  target: Target
  name: string
  title: string
  closed: boolean
  /** The desk the channel belongs to, when it is a desk's. */
  desk?: Target
  owner: string
  members: number
  marks: ChannelMarksInput
  /** The channel is an effort's, by the summary's mark (all the web has) or by the efforts' list. */
  linked?: true
  /** The channel is an effort's: the effort's status, worn as a seal beside the name. */
  effort?: { id: string; status: Status; label: string }
  /** The person's star. */
  starred?: true
  /** The open channel's one line is in another section ("Favoritos", or its effort's in "Frentes"), not in "Canais". */
  elsewhere?: 'star' | 'effort'
  /** With efforts on: an open, starless channel of an effort that "Frentes" does not hold ("Efforts concluídos"). */
  effortDone?: true
  /** When it was concluded (ISO): the channel's closing, else its done effort's date. */
  doneAt?: string
}

/** A done list in its order (newest first): the first `recent` rows are of the last 7 days, the rest is the archive. */
export function doneList<T>(items: readonly T[], doneAt: (item: T) => DoneAt, now: number): { rows: T[]; recent: number } {
  const { shown, more, archived } = splitDone(items, now, doneAt)
  return { rows: [...shown, ...more, ...archived], recent: shown.length + more.length }
}

/** The archive comes in blocks of this many. */
export const ARCHIVE_BLOCK = 20

export interface DoneView {
  /** Rows of the last 7 days drawn (from the start of the list) and archived ones drawn (from the end of the recent). */
  recent: number
  archive: number
  /** Archived rows not drawn yet ("Ver mais antigos"). */
  older: number
  /** "Ver todos (N)" stands: the list is folded to the short view and hides something. */
  all: boolean
}

/** What a done list draws: `blocks` 0 is the short view (5 latest); 1 and up is "Ver todos" with that many archive blocks. */
export function doneViewOf(total: number, recent: number, blocks: number): DoneView {
  if (blocks <= 0) {
    const short = Math.min(recent, DONE_SHOWN_MAX)
    return { recent: short, archive: 0, older: 0, all: total > short }
  }
  const archive = Math.min(total - recent, blocks * ARCHIVE_BLOCK)
  return { recent, archive, older: total - recent - archive, all: false }
}

export interface Identity { kind: string; name: string; emblem?: AgentRef['emblem'] }

export interface TreePaneRow {
  target: Target
  desk: Target
  type: string
  icon: string
  title: string
  attention?: 'done' | 'waiting'
  busy?: true
  asleep?: true
  suspended?: true
  exited?: true
  /** The pane's one state (app/shared/pane-state.ts), its desk's sleep included: what the line says and the filter reads. */
  state: PaneState
  /** "terminou" or "encerrado" on a free pane. */
  mark?: PaneMark
  identity?: Identity
  /** The owner's name, only when it differs from the desk's owner. */
  ownerBadge?: string
  /** The slot id of `ownerBadge`: what the shared identity piece is drawn from. */
  ownerBadgeId?: string
  ownerBadgeType?: UserType
}

export interface TreeDeskRow {
  target: Target
  name: string
  color: string
  kind: 'queue' | 'system' | 'drawer'
  icon?: string
  asleep: boolean
  collapsed: boolean
  paneCount: number
  /** Empty when collapsed. */
  panes: TreePaneRow[]
  owner?: string
  /** The slot id of `owner`. */
  ownerId?: string
  ownerType?: UserType
}

/** A pane in the by-agent view: it also says the desk it sits in. */
export interface AgentPaneRow extends Omit<TreePaneRow, 'ownerBadge' | 'ownerBadgeId' | 'ownerBadgeType'> {
  deskName: string
  deskColor: string
}

/**
 * A group of the by-agent view. An agent's group IS its own pane: `target` is `{ kind: 'agent', id: <pane id> }` and `self`
 * carries what the line shows (identity, desk badge, state); the pane is never repeated among `panes`. The group of the
 * person ("Você", `you`) has no `self`; its target is `{ kind: 'agent', id: YOU_ID }` and it is not a pane.
 */
export interface AgentGroupRow {
  group: true
  target: Target
  name: string
  you: boolean
  collapsed: boolean
  /** How many panes sit under the group (the panes that pass the filter and the search). */
  paneCount: number
  /** What the agent has: its panes, never an agent's own pane. Empty when collapsed. */
  panes: AgentPaneRow[]
  /** The agent's own pane (absent for "Você"). */
  self?: AgentPaneRow
  /** Another agent's name, when this agent's pane sits in a desk (or is a pane) that agent owns. */
  inDeskOf?: string
  /** The slot id of `inDeskOf`. */
  inDeskOfId?: string
}

/** An ended session (only sessions, never notes or previews). */
export interface ClosedRow {
  target: Target
  name: string
  title: string
  kind: string
  endedAt?: string
}

/** "Fechadas": `count` is the rows that pass the filter, `rows` is empty when folded. */
export interface ClosedSection { collapsed: boolean; count: number; rows: ClosedRow[] }

/** A system desk (Browser) or the drawer with nothing in it: folded into one line at the tree's foot, not a desk row. */
export interface ShelfDesk { target: Target; name: string; kind: 'system' | 'drawer'; icon?: string; color: string }

export interface RegencyModel {
  waiting: WaitingItem[]
  /**
   * With efforts on: the agents' panes that only stopped (no question written for the person), out of `waiting` and into the
   * grey line "N guias paradas". Absent with efforts off.
   */
  stalled?: WaitingItem[]
  /** With efforts on: the "Efforts" section. */
  efforts?: EffortSection
  /** "Favoritos": the open channels with a star, each once, in the one order of the channel lists (whatever its fold). */
  favorites: FavoriteRow[]
  /** Every channel, wherever its line is: "Canais" draws the ones of `listedConversations`. */
  conversations: { open: ConvRow[]; closed: ConvRow[] }
  /** "Por mesa" (the empty system desks and the drawer are in `shelf`). */
  tree: TreeDeskRow[]
  /** The empty system desks and drawer, at the tree's foot; none while a filter or a search narrows the tree. */
  shelf: ShelfDesk[]
  /** "Por agente". */
  byAgent: AgentGroupRow[]
  /** The foot of the tree. */
  closed: ClosedSection
}

/** The panes counted by state, before any filter or search (the chips). */
export type StateCounts = Record<TreeFilter, number>

/** The id of the group of panes that have no agent. */
export const YOU_ID = 'you'
export const YOU_NAME = 'Você'

/** The longest name the Regency shows (desk, pane, channel, agent); longer ones end in "…". */
export const NAME_SHOWN_MAX = 80

/**
 * The one filter of names that come from outside (a page's title, `rename-slot`, a pipe client): control characters and the
 * format ones (Cc, Cf: bidi overrides as U+202E, zero-width marks) go, except the zero-width joiner that glues emoji; any run
 * of white space (line breaks included) becomes one space; trimmed. With `max`, cut to that many characters with "…". Used
 * where a name is typed (renaming in a row, "+ Novo") and where the Regency's model shows one (the remote reads the same model).
 */
export function safeName(raw: string, max?: number): string {
  const clean = String(raw).replace(/\s+/gu, ' ').replace(/(?!‍)[\p{Cc}\p{Cf}]/gu, '').replace(/ {2,}/g, ' ').trim()
  if (max === undefined) return clean
  const chars = [...clean]
  return chars.length <= max ? clean : `${chars.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`
}

const shown = (s: string): string => safeName(s, NAME_SHOWN_MAX)
const shownOpt = (s: string | undefined): string | undefined => s === undefined ? undefined : shown(s)

/** The input with every name passed through safeName (what the model's rows show and what the search matches). */
function cleanNames(input: RegencyInput): RegencyInput {
  const owner = (o: OwnerRef): OwnerRef => ({ ...o, name: shown(o.name) })
  const map = (r: Record<string, OwnerRef>): Record<string, OwnerRef> => Object.fromEntries(Object.entries(r).map(([k, o]) => [k, owner(o)]))
  return {
    ...input,
    desks: { ...input.desks, desks: input.desks.desks.map(d => ({ ...d, name: shown(d.name), panes: d.panes.map(p => ({ ...p, title: shown(p.title) })) })) },
    owners: { desk: map(input.owners.desk), pane: map(input.owners.pane) },
    channels: input.channels.map(c => ({
      ...c, name: shown(c.name), title: shown(c.title),
      owner: c.owner.kind === 'agent' ? { ...c.owner, name: shown(c.owner.name) } : c.owner,
    })),
    agents: input.agents.map(a => ({ ...a, name: shown(a.name), ...(a.emblem ? { emblem: { ...a.emblem, name: shown(a.emblem.name) } } : {}) })),
    ...(input.efforts ? { efforts: {
      ...input.efforts,
      efforts: input.efforts.efforts.map(e => ({ ...e, title: shown(e.title), ownerName: shown(e.ownerName) })),
      decisions: input.efforts.decisions.map(d => ({ ...d, askedByName: shown(d.askedByName) })),
    } } : {}),
    ...(input.closed ? { closed: input.closed.map(c => ({ ...c, name: shown(c.name), ...(c.title !== undefined ? { title: shownOpt(c.title) } : {}) })) } : {}),
  }
}

const key = (t: Target): string => `${t.kind}:${t.id}`
const NO_MARKS: ChannelMarksInput = { unread: 0, toMe: 0, asks: 0, owed: 0 }

/** The desks the Regency shows (its own left out), each with its panes but the core's empty placeholder. */
function visibleDesks(input: RegencyInput): DeskTree['desks'] {
  return input.desks.desks
    .filter(d => d.id !== input.selfDeskId)
    .map(d => d.panes.some(p => p.id.startsWith(PLACEHOLDER_PREFIX)) ? { ...d, panes: d.panes.filter(p => !p.id.startsWith(PLACEHOLDER_PREFIX)) } : d)
}

/** A system desk or the drawer with no pane: shown on the shelf, not as a desk row (only while nothing narrows the tree). */
const shelved = (d: DeskTree['desks'][number]): boolean => d.kind !== 'queue' && d.panes.length === 0

function agentOf(input: RegencyInput, paneId: string): AgentRef | undefined {
  return input.agents.find(a => a.id === paneId)
}

/** Those who wait the person, the one that waits longest first. Done is not here: it is a state in the tree. */
export function waitingOf(input: RegencyInput): WaitingItem[] {
  const items: WaitingItem[] = []
  for (const desk of visibleDesks(input)) {
    for (const pane of desk.panes) {
      // The same rule as the tree's line and filter: "espera você" here is "espera você" there.
      if (stateOf(pane, desk.asleep).state !== 'waiting') continue
      const isAgent = agentOf(input, pane.id) !== undefined
      const target: Target = { kind: isAgent ? 'agent' : 'pane', id: pane.id }
      const reason: WaitingReason = isAgent ? 'agent-waiting' : 'seal'
      items.push({
        key: `${key(target)}:${reason}`, target, reason, label: pane.title,
        ...(input.since[key(target)] !== undefined ? { since: input.since[key(target)] } : {}),
        desk: { kind: 'desk', id: desk.id },
      })
    }
  }
  for (const ch of input.channels) {
    if (ch.closed) continue
    const marks = input.channelMarks[ch.id] ?? NO_MARKS
    const target: Target = { kind: 'channel', id: ch.id }
    const since = input.since[key(target)]
    const add = (reason: WaitingReason, count: number): void => {
      if (count <= 0) return
      const said = marks.first?.why === reason ? marks.first.text : undefined
      items.push({ key: `${key(target)}:${reason}`, target, reason, label: `#${ch.name}`, count, ...(said ? { said } : {}), ...(since !== undefined ? { since } : {}) })
    }
    add('to-you', marks.toMe)
    add('reaction-asks', marks.asks)
    add('poll-owed', marks.owed)
  }
  // With efforts on, an agent that only stopped is no call to the person: it goes to the grey line (stalledOf).
  const kept = input.efforts ? items.filter(i => i.reason !== 'agent-waiting') : items
  const sorted = byWait(kept)
  if (!input.efforts) return sorted
  // The decisions come first, the oldest asked first; the efforts to look at ("Conferir"), calmer, close the list.
  return [...decisionItems(input.efforts), ...sorted, ...reviewItems(input.efforts)]
}

/** The agents' panes that only stopped, with efforts on (the line "N guias paradas"); undefined with efforts off. */
export function stalledOf(input: RegencyInput): WaitingItem[] | undefined {
  if (!input.efforts) return undefined
  const noEfforts: RegencyInput = { ...input }
  delete noEfforts.efforts
  return waitingOf(noEfforts).filter(i => i.reason === 'agent-waiting')
}

const timeOf = (iso: string | undefined): number | undefined => {
  const t = iso === undefined ? NaN : Date.parse(iso)
  return Number.isFinite(t) ? t : undefined
}

function decisionItems(ef: EffortsInput): WaitingItem[] {
  const byId = new Map(ef.efforts.map(e => [e.id, e]))
  const items: WaitingItem[] = []
  for (const d of ef.decisions) {
    const e = byId.get(d.effortId)
    if (!e) continue
    const since = timeOf(d.askedAt)
    items.push({
      key: `effort:${e.id}:decision:${d.id}`, target: { kind: 'effort', id: e.id }, reason: 'decision', label: e.title, said: d.question,
      ...(since !== undefined ? { since } : {}),
      decision: { id: d.id, question: d.question, ...(d.options && d.options.length > 0 ? { options: [...d.options] } : {}), ...(d.askedBy ? { askedBy: d.askedBy } : {}), askedByName: d.askedByName, ...(d.askedByType ? { askedByType: d.askedByType } : {}), ...(d.rev !== undefined ? { rev: d.rev } : {}) },
      ownerName: e.ownerName,
    })
  }
  return byWait(items)
}

function reviewItems(ef: EffortsInput): WaitingItem[] {
  return byWait(ef.efforts.filter(e => e.status === 'review').map((e): WaitingItem => {
    const since = timeOf(e.updated)
    return {
      key: `effort:${e.id}:review`, target: { kind: 'effort', id: e.id }, reason: 'review', label: e.title,
      ...(since !== undefined ? { since } : {}), ownerName: e.ownerName, ...(e.owner ? { ownerId: e.owner } : {}), ...(e.ownerType ? { ownerType: e.ownerType } : {}),
    }
  }))
}

/** The channels of the input, by id, and the effort of each one that has one. */
interface Links { channels: Map<string, ChannelSummary>; effortOf: Map<string, EffortInput> }

function linksOf(input: RegencyInput): Links {
  const channels = new Map(input.channels.map(c => [c.id, c]))
  const effortOf = new Map<string, EffortInput>()
  for (const e of input.efforts?.efforts ?? []) if (e.channel && channels.has(e.channel)) effortOf.set(e.channel, e)
  return { channels, effortOf }
}

/** The effort belongs to "Frentes" (folded or not), its star aside: not done, or done today. */
const inEfforts = (ef: EffortsInput, e: EffortInput): boolean => e.status !== 'done' || (timeOf(e.updated) ?? 0) >= ef.todayStart

/**
 * Where the one line of an open channel is when it is not in "Canais": in "Favoritos" (its star), or its effort's line in
 * "Frentes". A closed channel is always in Encerrados, and a desk's without a star always in Mesas.
 */
function elsewhereOf(input: RegencyInput, links: Links, ch: ChannelSummary): ConvRow['elsewhere'] {
  if (ch.closed) return undefined
  if (ch.starred === true) return 'star'
  const e = links.effortOf.get(ch.id)
  return input.efforts && e && ch.desk === undefined && inEfforts(input.efforts, e) ? 'effort' : undefined
}

function effortRow(input: RegencyInput, links: Links, e: EffortInput): EffortRow {
  const ch = e.channel && links.effortOf.get(e.channel) === e ? links.channels.get(e.channel) : undefined
  return {
    target: { kind: 'effort', id: e.id }, title: e.title, status: e.status, owner: e.owner, ownerName: e.ownerName, ...(e.ownerType ? { ownerType: e.ownerType } : {}), decisions: e.openDecisions,
    ...(ch ? { channel: ch.id } : e.channelSoon ? { channelSoon: true as const } : {}),
    ...(ch?.starred === true ? { starred: true as const } : {}),
    ...(ch && elsewhereOf(input, links, ch) ? { marks: { ...(input.channelMarks[ch.id] ?? NO_MARKS) } } : {}),
    ...(e.status === 'done' ? { doneAt: effortDoneAt(e) } : {}),
  }
}

/** The "Efforts" section: the five status groups in order; "Concluído" newest first and folded unless opened. */
export function effortsOf(input: RegencyInput): EffortSection | undefined {
  const ef = input.efforts
  if (!ef) return undefined
  const links = linksOf(input)
  const folds = new Set(ef.folds)
  const collapsed = folds.has(EFFORTS_FOLD)
  const favorite = (e: EffortInput): boolean => {
    const ch = e.channel && links.effortOf.get(e.channel) === e ? links.channels.get(e.channel) : undefined
    return ch !== undefined && elsewhereOf(input, links, ch) === 'star'
  }
  const listed = ef.efforts.filter(e => !favorite(e))
  const done = doneList(listed.filter(e => e.status === 'done'), effortDoneAt, input.now ?? Date.now())
  const here = [...listed.filter(e => e.status !== 'done'), ...done.rows].map(e => effortRow(input, links, e))
  const groups: EffortGroup[] = STATUSES.map(status => {
    const all = here.filter(e => e.status === status)
    const folded = status === 'done' ? !folds.has(EFFORTS_DONE_OPEN) : folds.has(status)
    return { status, label: STATUS_LABEL[status], count: all.length, collapsed: folded, rows: collapsed || folded ? [] : all, marks: hiddenMarks(all), ...(status === 'done' ? { recent: done.recent } : {}) }
  })
  return { open: here.filter(e => e.status !== 'done').length, collapsed, groups, marks: hiddenMarks(here) }
}

/** "Favoritos": the open channels with a star, an effort's as its effort, by the name each line shows. */
export function favoritesOf(input: RegencyInput): FavoriteRow[] {
  const links = linksOf(input)
  return conversationsOf(input).open
    .filter(c => c.elsewhere === 'star')
    .map(conv => {
      const e = links.effortOf.get(conv.target.id)
      const row: FavoriteRow = e ? { effort: effortRow(input, links, e) } : { conv }
      return { row, facts: { ...convFacts(conv), name: e ? e.title : conv.name } }
    })
    .sort((a, b) => compareFacts(a.facts, b.facts))
    .map(x => x.row)
}

/** The one who waits longest first; untimed after the timed, in the order they came (Array.prototype.sort is stable). */
function byWait(items: WaitingItem[]): WaitingItem[] {
  return items
    .map((item, order) => ({ item, order }))
    .sort((a, b) => {
      const x = a.item.since, y = b.item.since
      if (x !== undefined && y !== undefined && x !== y) return x - y
      if (x !== undefined && y === undefined) return -1
      if (x === undefined && y !== undefined) return 1
      return a.order - b.order
    })
    .map(e => e.item)
}

/** The channels as rows: the open ones, then the closed ones. */
export function conversationsOf(input: RegencyInput): { open: ConvRow[]; closed: ConvRow[] } {
  const open: ConvRow[] = []
  const closed: ConvRow[] = []
  const links = linksOf(input)
  for (const ch of input.channels) {
    const e = links.effortOf.get(ch.id)
    const elsewhere = elsewhereOf(input, links, ch)
    const linked = ch.linked === true || e !== undefined
    const row: ConvRow = {
      target: { kind: 'channel', id: ch.id }, name: ch.name, title: ch.title, closed: !!ch.closed,
      ...(ch.desk !== undefined ? { desk: { kind: 'desk' as const, id: ch.desk } } : {}),
      owner: ch.owner.kind === 'agent' ? ch.owner.name : YOU_NAME,
      members: ch.members, marks: { ...(input.channelMarks[ch.id] ?? NO_MARKS) },
      ...(linked ? { linked: true as const } : {}),
      ...(e ? { effort: { id: e.id, status: e.status, label: STATUS_LABEL[e.status] } } : {}),
      ...(ch.starred === true ? { starred: true as const } : {}),
      ...(elsewhere ? { elsewhere } : {}),
      ...(input.efforts && linked && !elsewhere && !ch.closed && ch.desk === undefined ? { effortDone: true as const } : {}),
    }
    const doneAt = ch.closed ? ch.closed.at : row.effortDone && e ? effortDoneAt(e) : undefined
    if (doneAt !== undefined) row.doneAt = doneAt
    ;(ch.closed ? closed : open).push(row)
  }
  return { open, closed }
}

/** The channels "Canais" draws: the open ones whose line is not in another section, then the closed ones. */
export function listedConversations(model: Pick<RegencyModel, 'conversations'>): { open: ConvRow[]; closed: ConvRow[] } {
  const { open, closed } = model.conversations
  return { open: open.filter(c => c.elsewhere === undefined), closed }
}

/** The facts "Canais" groups a row by: the lists' own, and whether its effort is out of "Frentes". */
export const rowFacts = (c: ConvRow): GroupFacts => ({ ...convFacts(c), ...(c.effortDone ? { effortDone: true } : {}) })

/** The section a channel's line is in, with the group (a status, in "Frentes") that may hide it. */
export type ChannelPlace = { at: 'star' } | { at: 'effort'; status: Status } | { at: 'list'; group: GroupId }

/** Where a channel's one line is, folded or not; undefined when the model does not know the channel. */
export function channelPlaceOf(model: Pick<RegencyModel, 'conversations'>, channelId: string): ChannelPlace | undefined {
  const { open, closed } = model.conversations
  const row = [...open, ...closed].find(c => c.target.id === channelId)
  if (!row) return undefined
  if (row.elsewhere === 'star') return { at: 'star' }
  if (row.elsewhere === 'effort' && row.effort) return { at: 'effort', status: row.effort.status }
  return { at: 'list', group: groupOf(rowFacts(row)) }
}

/** What a folded list tells of the rows it hides: the unread lines, and whether one has something for the person. */
export function hiddenMarks(rows: readonly { marks?: ChannelMarksInput }[]): HiddenMarks {
  return {
    unread: rows.reduce((n, c) => n + (c.marks?.unread ?? 0), 0),
    toMe: rows.some(c => c.marks !== undefined && c.marks.toMe + c.marks.asks + c.marks.owed > 0),
  }
}

/** A pane's one state (app/shared/pane-state.ts), with its desk's sleep. */
function stateOf(pane: RawPane, deskAsleep: boolean): ReturnType<typeof paneStateOf> {
  return paneStateOf({ attention: pane.attention, busy: pane.busy, asleep: pane.asleep, suspended: pane.suspended, exited: pane.exited, deskAsleep })
}

function paneRow(input: RegencyInput, deskId: string, pane: RawPane, deskAsleep: boolean): Omit<TreePaneRow, 'ownerBadge' | 'ownerBadgeId' | 'ownerBadgeType'> {
  const agent = agentOf(input, pane.id)
  const { state, mark } = stateOf(pane, deskAsleep)
  return {
    target: { kind: agent ? 'agent' : 'pane', id: pane.id },
    desk: { kind: 'desk', id: deskId },
    type: pane.type, icon: pane.icon, title: pane.title,
    ...(pane.attention ? { attention: pane.attention } : {}),
    ...(pane.busy ? { busy: true as const } : {}),
    ...(pane.asleep ? { asleep: true as const } : {}),
    ...(pane.suspended ? { suspended: true as const } : {}),
    ...(pane.exited ? { exited: true as const } : {}),
    state, ...(mark ? { mark } : {}),
    ...(agent ? { identity: { kind: agent.kind, name: agent.name, ...(agent.emblem ? { emblem: agent.emblem } : {}) } } : {}),
  }
}

type RawPane = DeskTree['desks'][number]['panes'][number]

/** Search text: no case, no accent, no edge spaces. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
}

const queryOf = (input: RegencyInput): string => foldText(input.query ?? '')
const filterOf = (input: RegencyInput): TreeFilter => input.filter ?? 'all'
/** With a filter or a search the shelf and "Fechadas" step aside. The folds yield only to a typed search (the filter keeps them). */
const isActive = (input: RegencyInput): boolean => narrows(filterOf(input)) || queryOf(input) !== ''

/** Whether the panes are cut by the filter or the search ("Acordadas" cuts the panes but is not "active": the shelf stands). */
const cutsPanes = (input: RegencyInput): boolean => filterOf(input) !== 'all' || queryOf(input) !== ''

/** The filter is the state: each pane passes "Todos" and exactly one other chip. */
function inState(filter: TreeFilter, pane: RawPane, deskAsleep: boolean): boolean {
  if (filter === 'all') return true
  const { state } = stateOf(pane, deskAsleep)
  return filter === 'awake' ? state !== 'asleep' : state === filter
}

const hit = (query: string, texts: Array<string | undefined>): boolean =>
  texts.some(t => t !== undefined && foldText(t).includes(query))

/** What a pane answers to in the search: its title, its agent's name and the emblem's name. */
function paneHit(input: RegencyInput, query: string, pane: RawPane): boolean {
  const agent = agentOf(input, pane.id)
  return hit(query, [pane.title, agent?.name, agent?.emblem?.name])
}

/** The panes by state, before any filter or search: the numbers on the chips. */
export function stateCounts(input: RegencyInput): StateCounts {
  const counts: StateCounts = { awake: 0, all: 0, waiting: 0, busy: 0, idle: 0, suspended: 0, asleep: 0 }
  for (const desk of visibleDesks(input)) {
    for (const pane of desk.panes) {
      const { state } = stateOf(pane, desk.asleep)
      counts.all++
      counts[state]++
      if (state !== 'asleep') counts.awake++
    }
  }
  return counts
}

/** "Por mesa": every desk of the queue, then the system ones and the drawer, the Regency's own left out. */
export function treeOf(input: RegencyInput): TreeDeskRow[] {
  const folded = new Set(input.collapsed)
  const filter = filterOf(input), query = queryOf(input), active = isActive(input), cut = cutsPanes(input)
  const rows: TreeDeskRow[] = []
  for (const desk of visibleDesks(input)) {
    if (!active && shelved(desk)) continue
    const deskOwner = input.owners.desk[desk.id]
    // A desk whose name matches shows all its panes (that pass the filter); a pane that matches shows its desk.
    const deskHit = query !== '' && hit(query, [desk.name])
    const shown = cut
      ? desk.panes.filter(p => inState(filter, p, desk.asleep) && (query === '' || deskHit || paneHit(input, query, p)))
      : desk.panes
    if (cut && shown.length === 0 && !(filter === 'all' && deskHit) && (active || desk.panes.length > 0)) continue
    const collapsed = query === '' && folded.has(desk.id)
    const panes: TreePaneRow[] = collapsed ? [] : shown.map(pane => {
      const own = input.owners.pane[pane.id]
      const differs = own !== undefined && own.id !== deskOwner?.id
      return { ...paneRow(input, desk.id, pane, desk.asleep), ...(differs ? { ownerBadge: own.name, ownerBadgeId: own.id, ...(own.type ? { ownerBadgeType: own.type } : {}) } : {}) }
    })
    rows.push({
      target: { kind: 'desk' as const, id: desk.id }, name: desk.name, color: desk.color, kind: desk.kind,
      ...(desk.icon !== undefined ? { icon: desk.icon } : {}),
      asleep: desk.asleep, collapsed, paneCount: shown.length, panes,
      ...(deskOwner ? { owner: deskOwner.name, ownerId: deskOwner.id, ...(deskOwner.type ? { ownerType: deskOwner.type } : {}) } : {}),
    })
  }
  return rows
}

interface AgentEntry { row: AgentPaneRow; raw: RawPane; deskHit: boolean; deskAsleep: boolean }
interface AgentBucket { id: string; name: string; self?: AgentEntry; inDeskOf?: string; inDeskOfId?: string; kids: AgentEntry[] }

/**
 * "Por agente": every agent alive in the tree is a group, even with nothing under it, and the group's line is the agent's own
 * pane (identity, desk badge, state). Under it go the panes it has (the pane's owner, else its desk's) with the desk's badge;
 * a pane of another agent is never a child, that agent is a group of its own (marked `inDeskOf` when this agent owns its desk).
 * Panes with no agent owner go under "Você", the last group. Each pane appears once. Agents keep the order of the tree.
 */
export function agentTreeOf(input: RegencyInput): AgentGroupRow[] {
  const folded = new Set(input.collapsed)
  const filter = filterOf(input), query = queryOf(input), active = isActive(input), cut = cutsPanes(input)
  const alive = new Set<string>()
  for (const desk of visibleDesks(input)) for (const pane of desk.panes) if (agentOf(input, pane.id)) alive.add(pane.id)

  const buckets = new Map<string, AgentBucket>()
  const you: AgentBucket = { id: YOU_ID, name: YOU_NAME, kids: [] }
  const ownerOfPane = (deskId: string, paneId: string): OwnerRef | undefined => input.owners.pane[paneId] ?? input.owners.desk[deskId]
  const entries: Array<{ entry: AgentEntry; deskId: string; paneId: string }> = []
  for (const desk of visibleDesks(input)) {
    const deskHit = query !== '' && hit(query, [desk.name])
    for (const pane of desk.panes) {
      const entry: AgentEntry = {
        row: { ...paneRow(input, desk.id, pane, desk.asleep), deskName: desk.name, deskColor: desk.color }, raw: pane, deskHit, deskAsleep: desk.asleep,
      }
      entries.push({ entry, deskId: desk.id, paneId: pane.id })
      if (alive.has(pane.id)) buckets.set(pane.id, { id: pane.id, name: agentOf(input, pane.id)!.name, self: entry, kids: [] })
    }
  }
  for (const { entry, deskId, paneId } of entries) {
    const owner = ownerOfPane(deskId, paneId)
    const ownerBucket = owner !== undefined && owner.id !== paneId ? buckets.get(owner.id) : undefined
    if (alive.has(paneId)) {
      if (ownerBucket) { const me = buckets.get(paneId)!; me.inDeskOf = ownerBucket.name; me.inDeskOfId = owner!.id }
    } else (ownerBucket ?? you).kids.push(entry)
  }

  const out: AgentGroupRow[] = []
  for (const b of [...buckets.values(), you]) {
    const passing = b.kids.filter(k => !cut || inState(filter, k.raw, k.deskAsleep))
    // An agent whose own line matches shows all its panes; so does a pane whose desk's name matches.
    const lineHit = query !== '' && (b.self ? paneHit(input, query, b.self.raw) : hit(query, [b.name]))
    const kids = query === '' || lineHit ? passing : passing.filter(k => k.deskHit || paneHit(input, query, k.raw))
    if (cut) {
      const selfShown = b.self !== undefined && inState(filter, b.self.raw, b.self.deskAsleep) && (query === '' || lineHit || b.self.deskHit)
      // Under the default filter a group that had nothing to begin with stays, as under "all".
      if (kids.length === 0 && !selfShown && (active || b.self !== undefined || b.kids.length > 0)) continue
    }
    const collapsed = query === '' && kids.length > 0 && folded.has(b.id)
    out.push({
      group: true, target: { kind: 'agent' as const, id: b.id }, name: b.name, you: b === you, collapsed,
      paneCount: kids.length, panes: collapsed ? [] : kids.map(k => k.row),
      ...(b.self ? { self: b.self.row } : {}),
      ...(b.inDeskOf !== undefined ? { inDeskOf: b.inDeskOf, inDeskOfId: b.inDeskOfId! } : {}),
    })
  }
  return out
}

/** "Fechadas": the ended sessions that fit the search (no state filter applies to them: with one on, none show). */
export function closedOf(input: RegencyInput): ClosedSection {
  const query = queryOf(input)
  const rows: ClosedRow[] = narrows(filterOf(input)) ? [] : (input.closed ?? [])
    .filter(c => query === '' || hit(query, [c.name, c.title, c.kind]))
    .slice(0, CLOSED_LIMIT)
    .map(c => ({
      target: { kind: 'session' as const, id: c.slotId }, name: c.name, title: c.title ?? c.name, kind: c.kind,
      ...(c.endedAt !== undefined ? { endedAt: c.endedAt } : {}),
    }))
  const collapsed = query === '' && input.collapsed.includes(CLOSED_ID)
  return { collapsed, count: rows.length, rows: collapsed ? [] : rows }
}

/** The shelf at the tree's foot: the system desks and the drawer with nothing in them (none while a filter or search is on). */
export function shelfOf(input: RegencyInput): ShelfDesk[] {
  if (isActive(input)) return []
  return visibleDesks(input).filter(shelved).map(d => ({
    target: { kind: 'desk' as const, id: d.id }, name: d.name, kind: d.kind as ShelfDesk['kind'], ...(d.icon !== undefined ? { icon: d.icon } : {}), color: d.color,
  }))
}

export function regencyModelOf(raw: RegencyInput): RegencyModel {
  const input = cleanNames(raw)
  const stalled = stalledOf(input)
  const efforts = effortsOf(input)
  return {
    waiting: waitingOf(input), ...(stalled ? { stalled } : {}), ...(efforts ? { efforts } : {}), favorites: favoritesOf(input), conversations: conversationsOf(input), tree: treeOf(input), shelf: shelfOf(input), byAgent: agentTreeOf(input),
    closed: closedOf(input),
  }
}

/** The model of one view: the same as `regencyModelOf` with the filter and the search given apart from the input. */
export function filterModel(input: RegencyInput, opts: { filter?: TreeFilter; query?: string }): RegencyModel {
  return regencyModelOf({ ...input, filter: opts.filter ?? 'all', query: opts.query ?? '' })
}

/** Equal models give equal signatures (the builders write keys in a fixed order): the screen repaints only on a change. */
export function modelSignature(model: RegencyModel): string {
  return JSON.stringify(model)
}
