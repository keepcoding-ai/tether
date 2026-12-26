// The tab of every pane, without the DOM (unit-tested): the contract a pane type fills (PaneTabSpec: data and actions,
// never an element), what the tab shows of it (`tabPlan`) and when it is drawn again (`TabLife`). pane-tab.ts draws the plan.
//
// Nothing is drawn when the plan did not change: a write of the same value still queues a MutationObserver record, and the
// tab strip measures its tabs again (a forced layout) on any record of its header.
import type { IDisposable } from '../shared/vscode-lifecycle.ts'
import { type AfarBadge, afarBadge, type AfarFact, afarShotLeft, afarTypingLeft } from './afar-rules.ts'
import type { PaneEmblem } from './ext-api.ts'
import type { IconName } from './icons.ts'
import type { SlotAttention } from './seal-rules.ts'

// ---------- the contract ----------

/** The pane a tab belongs to. */
export interface PaneTabPane {
  id: string
  title: string | undefined
  params: Record<string, unknown>
}

/** What the tab shows besides its icon, title and tooltip. One of each kind; the core picks the place, the order and the look. */
export type PaneTabMark =
  /** The tetherd's pause holds the agent: held (stopping, or idle) or stopped (waits to be resumed). */
  | { kind: 'pause'; state: 'held' | 'stopped'; tip: string }
  /** The shield: the agent runs without asking for permission. */
  | { kind: 'unsafe' }
  /** The agent's ronda is on. */
  | { kind: 'ronda'; tip: string }
  /** "Não suspender". Not a fixed tab (see `PaneTabView.fixed`). */
  | { kind: 'no-suspend' }
  /** The agent who has the pane: its emblem or its letter, with its engine (a slot kind; '' when unknown) on the corner. */
  | { kind: 'owner'; agent: string; name: string; engine: string; tip: string; ended?: boolean }
  /** The person has the pane, in a kind of pane that agents may have too. */
  | { kind: 'person'; name: string; tip: string }
  /** Seen or typed into from afar (afar-rules.ts); the core draws it again when it ends. */
  | { kind: 'afar'; afar: AfarFact }
  /** Something nobody has seen: a quiet ring, with no number. */
  | { kind: 'unread'; tip: string }
  /** How many things wait for the person. It speaks for the orange seal of the same pane, which then does not show. */
  | { kind: 'count'; count: number; tip: string }
  /** What is typed is not saved yet. */
  | { kind: 'saving' }
  /** The commands the agent left in the background (tab-work.ts): the steps of one, a quiet dot while they run, or how the last one ended. */
  | { kind: 'work'; state: 'steps'; done: number; total: number; tip: string }
  | { kind: 'work'; state: 'running' | 'completed' | 'failed' | 'killed' | 'unknown'; tip: string }
  /** The state of a process. */
  | { kind: 'process'; state: 'live' | 'idle' | 'warn'; tip: string }

/** The pane's state: the dot before the ×. `running` is the normal one and shows nothing. */
export type PaneTabStatus = 'running' | 'queued' | 'starting' | 'exited' | 'unconfirmed' | 'error' | 'asleep' | 'suspended' | 'loading' | 'acting'

/** What a type says of one of its tabs now. Everything has a default, so an empty view is a right tab. */
export interface PaneTabView {
  /** Default: `PaneType.icon`. */
  icon?: IconName
  /** An image in the icon's place (a favicon); the icon stands in for one that does not load. */
  image?: string
  /** Default: the pane's title. */
  title?: string
  /** Default: the title. The lines of the pane's attention come after it. */
  tooltip?: string
  /** A quiet icon and title (the empty pane). */
  muted?: boolean
  /** A tab that stays: it wears a pin with this tooltip and has no ×. */
  fixed?: { tip: string }
  status?: { kind: PaneTabStatus; tip?: string }
  marks?: readonly PaneTabMark[]
  /** When (as Date.now()) the view changes by itself: the core reads it again then, with the one timer of the tab. */
  repaintAt?: number
}

/** The inline rename's field. */
export interface PaneTabRename {
  value: string
  placeholder?: string
  hint?: string
  aria: string
  /** The part selected at first; default: everything. */
  select?: [number, number]
}

/** A pane type's tab (PaneType.tab). Every part is optional: what is missing has the core's default. */
export interface PaneTabSpec {
  /** What the tab shows now: a pure, cheap read (it runs on every refresh). */
  describe?(pane: PaneTabPane): PaneTabView
  /** Calls `changed` when what `describe` says of the pane may be different; disposed with the tab. */
  onDidChange?(id: string, changed: () => void): IDisposable
  /** The pointer or the keyboard's focus came to the tab (`on`) or left it; the tab is read again right after. */
  look?(id: string, on: boolean): void
  /** The ×: its tooltip (and accessible name, when `aria` is not given) and what it does. Default: "Fechar", closing the pane. */
  close?: { label: string; aria?: string; run(id: string): void }
  /** The double click and F2. `begin` undefined: not now. `commit` gets the trimmed text, only when it changed. */
  rename?: {
    begin(id: string): PaneTabRename | undefined
    commit(id: string, value: string): void
  }
}

// ---------- what the core knows of any pane ----------

/** The attention of a pane: its level for the person, or the owner it waits for, or the agent at work. */
export interface PaneTabAttention {
  level?: SlotAttention | undefined
  /** The tooltip's lines: the terminal's and the extensions' seals. */
  lines: readonly string[]
  /** It waits for an agent owner, not for the person. */
  routed?: { hue: number; tooltip: string } | undefined
  /** Its turn is running: the quiet dot's tooltip. */
  busy?: string | undefined
}

/** What the tab shows that no type has to say. */
export interface PaneTabFacts {
  attention: PaneTabAttention
  /** The pane's content is in the peek card: the eye's tooltip. */
  lentTip?: string | undefined
  /** An agent's letter, for a tab with no emblem of the person. */
  letter?: { letter: string; hue: number } | undefined
  /** The emblem the person gave an agent (an `owner` mark wears it). */
  emblemOf?: ((agent: string) => PaneEmblem | undefined) | undefined
  /** The hue an agent wears (chosen, else automatic): an `owner` mark is drawn in it, and a new hue is a new plan. */
  hueOf?: ((agent: string) => number) | undefined
}

// ---------- the plan ----------

/** The seal as drawn: '' shows nothing. */
export interface TabSeal { kind: '' | SlotAttention | 'routed' | 'busy'; tip: string; hue?: number }

/**
 * A mark as drawn: the contract's, with the afar one resolved to its badge and the owner's emblem read (so a change of either
 * is a change of the plan), plus the eye of a pane in the peek card.
 */
export type TabPlanMark =
  | Exclude<PaneTabMark, { kind: 'afar' | 'owner' }>
  | (Extract<PaneTabMark, { kind: 'owner' }> & { emblem?: PaneEmblem; hue?: number })
  | { kind: 'afar'; badge: AfarBadge }
  | { kind: 'lent'; tip: string }

export interface TabPlan {
  type: string
  icon: string
  image?: string
  title: string
  tooltip: string
  muted: boolean
  letter?: { letter: string; hue: number }
  /** The pane's level even when a count speaks for its seal: the strip's "+N" follows it. */
  level: SlotAttention | ''
  seal: TabSeal
  marks: readonly TabPlanMark[]
  status?: { kind: PaneTabStatus; tip?: string }
  fixed?: { tip: string }
  /** Absent: no ×. */
  close?: { label: string; aria: string }
}

/** The part of a PaneType a tab needs. */
export interface TabType {
  id: string
  icon: string
  tab?: PaneTabSpec | undefined
}

/** The order of the marks in a tab, whatever order the type gives them in. */
export const MARK_ORDER: readonly TabPlanMark['kind'][] = ['pause', 'unsafe', 'ronda', 'no-suspend', 'lent', 'owner', 'person', 'afar', 'unread', 'count', 'saving', 'work', 'process']

export const DEFAULT_CLOSE_LABEL = 'Fechar'

/** The marks to draw: one of each kind (the first), in the tab's order, without the ones that have nothing to show now. */
export function planMarks(marks: readonly PaneTabMark[], facts: Pick<PaneTabFacts, 'lentTip' | 'emblemOf' | 'hueOf'>, now: number): TabPlanMark[] {
  const found = new Map<string, TabPlanMark>()
  if (facts.lentTip) found.set('lent', { kind: 'lent', tip: facts.lentTip })
  for (const m of marks) {
    if (found.has(m.kind)) continue
    if (m.kind === 'afar') {
      const badge = afarBadge(m.afar, now)
      if (badge) found.set('afar', { kind: 'afar', badge })
    } else if (m.kind === 'owner') {
      const emblem = facts.emblemOf?.(m.agent)
      const hue = facts.hueOf?.(m.agent)
      found.set('owner', emblem || hue !== undefined ? { ...m, ...(emblem ? { emblem } : {}), ...(hue !== undefined ? { hue } : {}) } : m)
    } else if (m.kind !== 'count' || m.count > 0) found.set(m.kind, m)
  }
  return MARK_ORDER.flatMap(k => found.get(k) ?? [])
}

/** The seal: the person's attention beats the owner's, which beats busy. A count of the same tab speaks for the person's: one orange sign is enough. */
export function planSeal(a: PaneTabAttention, counted: boolean): TabSeal {
  if (a.level) return counted ? { kind: '', tip: '' } : { kind: a.level, tip: a.lines.join('\n') }
  if (a.routed) return { kind: 'routed', tip: a.routed.tooltip, hue: a.routed.hue }
  return a.busy !== undefined ? { kind: 'busy', tip: a.busy } : { kind: '', tip: '' }
}

export function tabPlan(type: TabType, pane: PaneTabPane, view: PaneTabView, facts: PaneTabFacts, now: number): TabPlan {
  const title = view.title ?? pane.title ?? pane.id
  const marks = planMarks(view.marks ?? [], facts, now)
  const close = type.tab?.close
  return {
    type: type.id,
    icon: view.icon ?? type.icon,
    ...(view.image ? { image: view.image } : {}),
    title,
    tooltip: [view.tooltip ?? title, ...facts.attention.lines].join('\n'),
    muted: view.muted === true,
    ...(facts.letter ? { letter: facts.letter } : {}),
    level: facts.attention.level ?? '',
    seal: planSeal(facts.attention, marks.some(m => m.kind === 'count')),
    marks,
    ...(view.status ? { status: view.status } : {}),
    ...(view.fixed ? { fixed: view.fixed } : { close: { label: close?.label ?? DEFAULT_CLOSE_LABEL, aria: close?.aria ?? close?.label ?? DEFAULT_CLOSE_LABEL } }),
  }
}

/** The longest wait a timer takes (a signed 32-bit number of milliseconds); a later moment is reached in steps. */
const MAX_WAIT_MS = 2 ** 31 - 1
/** A little after the moment, so what ends then has ended. */
const SLACK_MS = 50

/** How long until the tab changes by itself (an afar mark ending, the view's `repaintAt`); undefined: never. A moment already past asks for nothing. */
export function repaintWait(view: PaneTabView, now: number): number | undefined {
  const waits: number[] = []
  if (view.repaintAt !== undefined && view.repaintAt > now) waits.push(view.repaintAt - now)
  for (const m of view.marks ?? []) {
    if (m.kind !== 'afar') continue
    const left = afarShotLeft(m.afar, now) ?? afarTypingLeft(m.afar, now)
    if (left !== undefined) waits.push(left)
  }
  return waits.length > 0 ? Math.min(Math.min(...waits) + SLACK_MS, MAX_WAIT_MS) : undefined
}

// ---------- the life of a tab ----------

/** Where a tab is drawn (pane-tab.ts; a fake in the tests). */
export interface TabSurface {
  /** The tab got its pane: what is mounted once per pane. The returned function takes it back. */
  mount(pane: PaneTabPane): () => void
  /** Draws a plan; only called when it differs from the one drawn. */
  paint(plan: TabPlan): void
}

export interface TabClock {
  now(): number
  /** Runs `run` after `ms`; the returned function cancels it. */
  after(ms: number, run: () => void): () => void
}

const REAL_CLOCK: TabClock = {
  now: () => Date.now(),
  after: (ms, run) => { const t = setTimeout(run, ms); return () => clearTimeout(t) },
}

/** Runs a type's code: an extension's mistake must not take the tab (or the layout being restored) with it. */
function guarded<T>(what: string, run: () => T): T | undefined {
  try { return run() } catch (err) { console.error(`PaneType.tab ${what}`, err); return undefined }
}

/** Reads, subscribes and redraws one tab: what it asks for on `init` is all taken back by `dispose` (and by another `init`). */
export class TabLife {
  private readonly surface: TabSurface
  private readonly factsOf: (pane: PaneTabPane) => PaneTabFacts
  private readonly clock: TabClock
  private pane: PaneTabPane | undefined
  private type: TabType | undefined
  private shown: TabPlan | undefined
  /** The plan drawn, as text: what "unchanged" compares. */
  private key = ''
  private undo: Array<() => void> = []
  private cancelTimer: (() => void) | undefined
  private looked = false

  constructor(surface: TabSurface, factsOf: (pane: PaneTabPane) => PaneTabFacts, clock: TabClock = REAL_CLOCK) {
    this.surface = surface
    this.factsOf = factsOf
    this.clock = clock
  }

  get id(): string | undefined { return this.pane?.id }
  get spec(): PaneTabSpec | undefined { return this.type?.tab }
  /** What the tab shows now. */
  get plan(): TabPlan | undefined { return this.shown }

  init(type: TabType, pane: PaneTabPane, onDidTitleChange: (listener: (e: { title: string }) => void) => IDisposable): void {
    this.dispose()
    this.type = type
    this.pane = { ...pane }
    this.undo.push(this.surface.mount(this.pane))
    const title = onDidTitleChange(e => { if (this.pane) { this.pane.title = e.title; this.refresh() } })
    this.undo.push(() => title.dispose())
    const own = guarded('onDidChange', () => type.tab?.onDidChange?.(pane.id, () => this.refresh()))
    if (own) this.undo.push(() => { guarded('onDidChange dispose', () => own.dispose()) })
    this.refresh()
  }

  /** The pane's params changed (dockview's `update`). */
  setParams(params: Record<string, unknown>): void {
    if (!this.pane) return
    this.pane.params = params
    this.refresh()
  }

  /** Reads the type and the core again, and draws only when something differs. */
  refresh(): void {
    const { pane, type } = this
    if (!pane || !type) return
    this.stopTimer()
    const now = this.clock.now()
    const view = guarded('describe', () => type.tab?.describe?.(pane)) ?? {}
    const plan = tabPlan(type, pane, view, this.factsOf(pane), now)
    const key = JSON.stringify(plan)
    if (key !== this.key) {
      this.key = key
      this.shown = plan
      this.surface.paint(plan)
    }
    const wait = repaintWait(view, now)
    if (wait !== undefined) this.cancelTimer = this.clock.after(wait, () => { this.cancelTimer = undefined; this.refresh() })
  }

  /** Somebody looks at the tab (the pointer or the keyboard is on it), or no longer does: only a type that asked for it is told. */
  look(on: boolean): void {
    const { pane, type } = this
    if (!pane || on === this.looked) return
    this.looked = on
    if (!type?.tab?.look) return
    guarded('look', () => type.tab?.look?.(pane.id, on))
    this.refresh()
  }

  /** The type's × or, without one, `fallback` (the core's close). */
  close(fallback: (id: string) => void): void {
    const id = this.pane?.id
    if (id === undefined || !this.shown?.close) return
    const run = this.type?.tab?.close?.run
    if (run) run(id); else fallback(id)
  }

  dispose(): void {
    this.stopTimer()
    const { pane, type } = this
    if (pane && this.looked) guarded('look', () => type?.tab?.look?.(pane.id, false))
    this.looked = false
    const undo = this.undo
    this.undo = []
    this.pane = undefined
    this.type = undefined
    this.shown = undefined
    this.key = ''
    for (const u of undo.reverse()) u()
  }

  private stopTimer(): void {
    this.cancelTimer?.()
    this.cancelTimer = undefined
  }
}

/**
 * Whether only the pane's type renames it (a note renames its file), so a name given from outside its tab is refused. A slot's
 * pane also has its tab's rename, but the same name goes through the daemon from anywhere.
 */
export function hasOwnRename(type: { rename?: unknown; tab?: PaneTabSpec | undefined } | undefined, hasSlot: boolean): boolean {
  return !!type?.rename || (!hasSlot && !!type?.tab?.rename)
}

/** What decides how the rename's field opens on a pane's tab, read before anything changes on screen. */
export interface RenamePlace {
  /** Its tab has something to rename now. */
  canRename: boolean
  /** The tab is in view (peek-rules.ts tabInView). */
  inView: boolean
  /** The pane is in the quick view, or a modal one covers the tabs (the field could not take the keyboard). */
  behindCard: boolean
  /** Showing the pane would enter a hibernated desk, which wakes it. */
  wakesDesk: boolean
}

/** 'open' where it is, 'reveal' the tab first, or 'none': a rename neither closes the quick view of the pane nor wakes a desk. */
export function renameRoute(p: RenamePlace): 'open' | 'reveal' | 'none' {
  if (!p.canRename || p.behindCard) return 'none'
  if (p.inView) return 'open'
  return p.wakesDesk ? 'none' : 'reveal'
}

/**
 * Whether a press inside a tab belongs to what was pressed, not to the tab: a button (the ×, an extension's emblem) or the
 * rename's field. The quick view's Alt+click leaves it alone, in the tab of any type.
 */
export function ownsPress(target: { closest(selector: string): unknown }): boolean {
  return !!target.closest('button, input.rename')
}

/** What the rename writes: the trimmed text, or undefined when it is the one it started with (or the person cancelled). */
export function renamed(from: PaneTabRename, typed: string, save: boolean): string | undefined {
  const value = typed.trim()
  return save && value !== from.value ? value : undefined
}

/** The middle button (auxclick, mousedown) on the tab itself closes it as the menu's "Fechar" does; the pane's content never does. */
export function middleClosesTab(button: number, onTab: boolean): boolean {
  return button === 1 && onTab
}
