// What another extension (the Regency) reads of the efforts and asks of them, outside the Workbench. Pure: no DOM at runtime,
// no import of the renderer host; it knows nothing of its readers. The efforts extension publishes its source here in
// `activate` (embed-source.ts); with efforts off the feed is inactive: `available()` is false, the lists are empty and the acts
// are refused. The same pattern as channels/renderer/embed.ts (`channelEmbeds`).
import type { ScreenSummary } from '../rules.ts'

/** An open decision of an effort, with the effort and who asked. */
export interface EffortDecision {
  effortId: string
  effortTitle: string
  id: string
  question: string
  options?: string[]
  /** Who asked: an agent's slot id, or 'user'. */
  askedBy: string
  askedByName: string
  askedAt: string
  /** The decision's revision this feed shows (0 when never edited): an answer sends it back. */
  rev: number
}

/** An act of the feed: done, or refused in plain words (pt-BR, ready to show). */
export type EffortAct = { ok: true } | { refusal: string }

/** The answer to a decision: one of its options (by index) or a short text. */
export interface EffortAnswer { choice?: number; answer?: string; /** The revision the card showed; the daemon refuses the answer if the question changed since. */ rev?: number }

/** How a row asked to open an effort: a click opens its tab; Alt peeks, Ctrl peeks large, Space peeks in the last size (on `over`). */
export interface EffortOpenHow { alt: boolean; ctrl: boolean; space?: boolean; over?: HTMLElement }

/** The Workbench's pane, as a desk's `addPane` takes it. */
export interface WorkbenchPaneSpec { id: string; component: string; tabComponent: string; title: string; params: Record<string, unknown> }

/**
 * Where the Workbench lives when another extension gives it a home (the Regency's desk): the command "Abrir a Workbench"
 * reveals it there, and the tab is fixed.
 */
export interface WorkbenchDock {
  /** Brings the Workbench forward in its home (making it there when missing); false when it could not. */
  reveal(): boolean
  /** Opens an effort's tab in the home, pointed at it, and brings it forward; false when it could not. */
  openEffort(spec: WorkbenchPaneSpec): boolean
}

export interface EffortEmbedSource {
  /** The efforts' daemon answered once (before that, the lists are not the truth yet). */
  loaded(): boolean
  list(): readonly ScreenSummary[]
  decisions(): readonly EffortDecision[]
  /** The list or the decisions changed. */
  onDidChange(listener: () => void): { dispose(): void }
  answer(effortId: string, decisionId: string, a: EffortAnswer): Promise<EffortAct>
  /** "Aceitar" of "Conferir": the effort goes to Concluído. */
  accept(effortId: string): Promise<EffortAct>
  /** "Reabrir" of a done effort: it goes back to Andando. */
  reopen(effortId: string): Promise<EffortAct>
  open(effortId: string, how?: EffortOpenHow): void
  /** The quick view of the effort docked on `over`; `large` the large card. */
  peek(effortId: string, over: HTMLElement, large?: boolean): void
  /** The "Novo effort" dialog; resolves when it closes (the keyboard goes back to `opener`). */
  create(opener?: HTMLElement): Promise<void>
  workbench(): WorkbenchPaneSpec
  /** The pane is the efforts' (the Workbench or an effort's tab): it may stay on the desk that hosts the Workbench. */
  belongs(paneId: string): boolean
}

export interface EffortEmbedFeed {
  /** efforts is on in this process and its daemon answered. */
  available(): boolean
  list(): readonly ScreenSummary[]
  decisions(): readonly EffortDecision[]
  /** The list or the decisions changed, or the feed turned on or off. A listener lives across publications. */
  onDidChange(listener: () => void): { dispose(): void }
  answer(effortId: string, decisionId: string, a: EffortAnswer): Promise<EffortAct>
  accept(effortId: string): Promise<EffortAct>
  reopen(effortId: string): Promise<EffortAct>
  open(effortId: string, how?: EffortOpenHow): void
  peek(effortId: string, over: HTMLElement, large?: boolean): void
  create(opener?: HTMLElement): Promise<void>
  /** The Workbench's pane; undefined while efforts is off. */
  workbench(): WorkbenchPaneSpec | undefined
  belongs(paneId: string): boolean
  /** The Workbench's home, given by another extension; the handle takes it back. */
  dock(home: WorkbenchDock): { dispose(): void }
  /** The home given now, if any (efforts reads it). */
  docked(): WorkbenchDock | undefined
  /** The home changed (given, replaced or taken back). Apart from `onDidChange` on purpose: that one makes the Regency re-ensure the Workbench. */
  onDidChangeDock(listener: () => void): { dispose(): void }
}

export interface EffortEmbedPublisher extends EffortEmbedFeed {
  /** Turns the feed on with `source`, replacing any earlier one; the handle turns it off (if it is still the current one). */
  publish(source: EffortEmbedSource): { dispose(): void }
}

const OFF: EffortAct = { refusal: 'As frentes estão desligadas.' }

export function createEffortEmbeds(): EffortEmbedPublisher {
  const listeners = new Set<() => void>()
  let source: EffortEmbedSource | undefined
  let sub: { dispose(): void } | undefined
  let home: WorkbenchDock | undefined
  const notify = (): void => {
    for (const l of [...listeners]) { try { l() } catch (e) { console.error('effort embeds listener', e) } }
  }
  const dockListeners = new Set<() => void>()
  const notifyDock = (): void => {
    for (const l of [...dockListeners]) { try { l() } catch (e) { console.error('effort embeds dock listener', e) } }
  }
  const unpublish = (): void => {
    sub?.dispose()
    sub = undefined
    source = undefined
  }
  return {
    available: () => source !== undefined && source.loaded(),
    list: () => source?.list() ?? [],
    decisions: () => source?.decisions() ?? [],
    onDidChange(listener) {
      listeners.add(listener)
      return { dispose: () => { listeners.delete(listener) } }
    },
    answer: async (effortId, decisionId, a) => source ? source.answer(effortId, decisionId, a) : OFF,
    accept: async effortId => source ? source.accept(effortId) : OFF,
    reopen: async effortId => source ? source.reopen(effortId) : OFF,
    open: (effortId, how) => { source?.open(effortId, how) },
    peek: (effortId, over, large) => { source?.peek(effortId, over, large) },
    create: async opener => { await source?.create(opener) },
    workbench: () => source?.workbench(),
    belongs: paneId => source?.belongs(paneId) ?? false,
    dock(next) {
      if (home !== next) { home = next; notifyDock() }
      return { dispose: () => { if (home === next) { home = undefined; notifyDock() } } }
    },
    docked: () => home,
    onDidChangeDock(listener) {
      dockListeners.add(listener)
      return { dispose: () => { dockListeners.delete(listener) } }
    },
    publish(next) {
      unpublish()
      source = next
      sub = next.onDidChange(notify)
      notify()
      let live = true
      return {
        dispose: () => {
          if (!live) return
          live = false
          if (source !== next) return
          unpublish()
          notify()
        },
      }
    },
  }
}

/** The one of the process: efforts feeds it, the Regency reads it. */
export const effortEmbeds: EffortEmbedPublisher = createEffortEmbeds()
