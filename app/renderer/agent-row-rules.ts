// The line that names an agent in a list: `{engine}{emblem|letter} {name} … {seals}`. Left, the IDENTITY (agent-identity-rules.ts:
// always the agent's). Right, its STATE (it outlives the tab: the four states of pane-state.ts, the unsafe shield, the ronda,
// computer use, seen from afar) and, only when there is a tab, the TAB's own seals (fixed, lent to the quick view, who has
// it). The state is read from the SLOT and its profile, never from a tab's DOM, so an agent with no tab says the same as one
// with a tab; the icons and words are the tab's (pane-tab.ts, slot-text.ts, ronda-rules.ts, afar-rules.ts), so the tab and
// the line agree. Pure (no DOM): agent-identity.ts draws it.
import type { SlotState } from '../../src/daemon/protocol.ts'
import { EMBLEM_TOOLTIP as COMPUTER_TOOLTIP, computerOn } from '../shared/computer-option.ts'
import { afarBadge } from './afar-rules.ts'
import { identityOf, letterOf, type Identity } from './agent-identity-rules.ts'
import type { PaneEmblem } from './ext-api.ts'
import { paneStateOf, type PaneState, type PaneStateView } from '../shared/pane-state.ts'
import { rondaMarkTooltip } from './ronda-rules.ts'
import { slotIsLive, slotTitle } from '../shared/agent-info.ts'
import { NO_SUSPEND_TIP } from './suspend.ts'
import { UNSAFE_TOOLTIP } from './slot-text.ts'

/** The agent's state seals, in the order a line shows them. */
export type StateSealKind = 'state' | 'unsafe' | 'ronda' | 'computer' | 'afar'
/** The tab's own seals (only when the agent has one), after the state's. */
export type TabSealKind = 'fixed' | 'lent' | 'owner'
export type RowSealKind = StateSealKind | TabSealKind

export const STATE_SEAL_ORDER: readonly StateSealKind[] = ['state', 'unsafe', 'ronda', 'computer', 'afar']
export const TAB_SEAL_ORDER: readonly TabSealKind[] = ['fixed', 'lent', 'owner']

/** The seal's colour by intent: `alert` needs the person, `ok` works, `warn` is a risk, `accent` is on, `dim` is a fact. */
export type SealTone = 'alert' | 'ok' | 'warn' | 'accent' | 'dim'

export interface RowSeal {
  kind: RowSealKind
  /** An icon of icons.ts; absent: a dot (the pane's state) or `text` (who has the tab). */
  icon?: string
  /** The short word beside it, when the seal has one (the state's "espera você"; the owner's letter). */
  text?: string
  /** Tooltip and accessible name. */
  tip: string
  tone: SealTone
  /** The pane's state, on the `state` seal. */
  state?: PaneState
  /** The owner's slot id, on the `owner` seal (its hue). */
  agent?: string
}

/** What the state seals read: the slot as the daemon publishes it. */
export type AgentSlotFacts = Pick<SlotState, 'slotId' | 'status' | 'attention' | 'turn' | 'want' | 'unsafe' | 'ronda' | 'afar' | 'ext' | 'profileId'>

export interface StateSealInput {
  slot: AgentSlotFacts
  /** The extensions of the slot's profile (`profile.extensions`); computer use reads them when the slot has no say. */
  profileExtensions?: Record<string, unknown> | undefined
  /** The pane was hibernated in the app, or its desk sleeps (the slot's `want` says it for an agent with no tab). */
  asleep?: boolean | undefined
  /** False: leave the four-state seal out (a list that already shows the turn with its own dot). Default true. */
  state?: boolean | undefined
}

const STATE_TONE: Readonly<Record<PaneState, SealTone>> = { waiting: 'alert', busy: 'ok', idle: 'dim', suspended: 'warn', asleep: 'dim' }

/** The seal of a pane state seen without a slot (a list that knows only the state, as the Frentes do with their owners). */
export function stateSealOf(v: PaneStateView): RowSeal {
  return { kind: 'state', text: v.text, tip: v.text, tone: STATE_TONE[v.state], state: v.state }
}

/** The agent's state seals, from its slot and profile, in STATE_SEAL_ORDER. Works for an agent with no tab. */
export function stateSeals(input: StateSealInput, now: number): RowSeal[] {
  const s = input.slot
  const out: RowSeal[] = []
  if (input.state !== false) {
    const v = paneStateOf({
      attention: s.attention, busy: s.turn === 'busy', asleep: input.asleep || s.want === 'asleep', suspended: s.want === 'suspended', exited: !slotIsLive(s) && s.want !== 'asleep',
    })
    out.push(stateSealOf(v))
  }
  if (s.unsafe) out.push({ kind: 'unsafe', icon: 'shield-warning', tip: UNSAFE_TOOLTIP, tone: 'warn' })
  if (s.ronda) out.push({ kind: 'ronda', icon: 'timer', tip: rondaMarkTooltip(s.ronda, now), tone: 'accent' })
  if (computerOn(s.ext, input.profileExtensions)) out.push({ kind: 'computer', icon: 'monitor', tip: COMPUTER_TOOLTIP, tone: 'dim' })
  const afar = afarBadge(s.afar, now)
  if (afar) out.push({ kind: 'afar', icon: 'device-mobile', text: afar.text, tip: afar.tip, tone: afar.kind === 'typing' ? 'alert' : 'dim' })
  return out
}

/** What the tab adds, when the agent has one: fixed ("Não suspende"), lent to the quick view, or had by an agent. */
export interface TabSealInput {
  fixed?: boolean | undefined
  /** The quick view borrowed the tab: the tab's own tooltip for it. */
  lentTip?: string | undefined
  /** The agent who has the tab. */
  owner?: { agent: string; name: string; tip: string } | undefined
}

/** The tab's seals, in TAB_SEAL_ORDER. */
export function tabSeals(t: TabSealInput | undefined): RowSeal[] {
  if (!t) return []
  const out: RowSeal[] = []
  if (t.fixed) out.push({ kind: 'fixed', icon: 'lock-simple', tip: NO_SUSPEND_TIP, tone: 'dim' })
  if (t.lentTip) out.push({ kind: 'lent', icon: 'eye', tip: t.lentTip, tone: 'dim' })
  if (t.owner) out.push({ kind: 'owner', text: letterOf(t.owner.name), tip: t.owner.tip, tone: 'dim', agent: t.owner.agent })
  return out
}

/** Everything a list line needs about one agent. */
export interface AgentRowInput extends Omit<StateSealInput, 'slot'> {
  slot: AgentSlotFacts & Pick<SlotState, 'kind'> & Partial<Pick<SlotState, 'name' | 'title' | 'cwd'>>
  /** The emblem the agent wears (`emblemOfPanel(slotId)`); absent: its letter. */
  emblem?: PaneEmblem | undefined
  /** The hue it wears (`hueOf(slotId)`: chosen, else automatic). */
  hue?: number | undefined
  /** The name to show; absent: the slot's title (name, session title, folder). */
  name?: string | undefined
  tab?: TabSealInput | undefined
}

export interface AgentRowModel {
  identity: Identity
  /** State seals first, then the tab's. */
  seals: RowSeal[]
  /** The four-state seal, drawn on the corner of the avatar (it takes no width on the line); absent when the list leaves it out. */
  badge?: RowSeal
  /** What stays at the end of the line: `seals` without the badge. Its length does not depend on the agent's state. */
  tail: RowSeal[]
}

/** The state seal of a list of seals and the rest (the badge goes to the avatar, the rest to the end of the line). */
export function splitBadge(seals: readonly RowSeal[]): { badge?: RowSeal; tail: RowSeal[] } {
  const badge = seals.find(s => s.kind === 'state')
  return { ...(badge ? { badge } : {}), tail: seals.filter(s => s.kind !== 'state') }
}

/** What a list says when a pane asks for attention and its own state seal does not ("terminou", an extension's seal). */
export const ATTENTION_BADGE: RowSeal = { kind: 'state', text: 'pede atenção', tip: 'pede atenção', tone: 'alert', state: 'waiting' }

/** The badge of a row: action beats work beats free, so an attention the state seal does not say takes the badge. */
export function badgeOf(row: Pick<AgentRowModel, 'badge' | 'seals'>, attention: boolean): RowSeal | undefined {
  return tabListAttention(row, attention) ? ATTENTION_BADGE : row.badge
}

/** The line of one agent: its identity on the left, its seals on the right. */
export function agentRowOf(input: AgentRowInput, now: number): AgentRowModel {
  const s = input.slot
  const name = input.name ?? slotTitle({ name: s.name, title: s.title, cwd: s.cwd ?? s.slotId })
  const seals = [...stateSeals(input, now), ...tabSeals(input.tab)]
  return {
    identity: identityOf({ kind: s.kind, name, seed: s.slotId, emblem: input.emblem, hue: input.hue }),
    seals,
    ...splitBadge(seals),
  }
}

/**
 * The line of an agent in a tab list of the strip: the "+N" of hidden tabs (the whole state) and the moon's hibernated tabs
 * (the state is already the list's title, so that seal is left out; the rest of the state stays).
 */
export function tabListRowOf(input: AgentRowInput, list: 'hidden' | 'asleep', now: number): AgentRowModel {
  return agentRowOf(list === 'asleep' ? { ...input, state: false } : input, now)
}

/** A card that already draws the tab's extension emblems leaves out the seal that says the same (the computer's monitor), by tooltip. */
export function sealsBesidesEmblems(seals: readonly RowSeal[], emblems: readonly { tooltip: string }[]): RowSeal[] {
  const said = new Set(emblems.map(e => e.tooltip))
  return seals.filter(s => !said.has(s.tip))
}

/**
 * Whether a "+N" row wears the attention dot. The "+N" counts a pane when it asks the person for anything (a turn done, an
 * extension's seal), so its row must show it too; the only case that needs no dot is the row's own alert state seal ("espera você").
 */
export function tabListAttention(row: Pick<AgentRowModel, 'seals'>, attention: boolean): boolean {
  return attention && !row.seals.some(s => s.kind === 'state' && s.state === 'waiting')
}
