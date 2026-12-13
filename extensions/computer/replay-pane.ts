// The replay in the quick view: the pane type `computer-replay` (one per session, id `computer-replay:<session>`), a card the pad
// opens with "Expandir". It is the same player as the pad's (replay.ts openReplay, `large`), opened on the step the pad was on; on
// close (Esc, ✕, the margin) the step it ended on goes back to the pad's player. Never saved in a layout unless the person makes
// it a tab ("Abrir nesta mesa").
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { PaneType, TetherUi } from '../../app/renderer/ext-api.ts'
import type { ReplayDeps, ReplayHandle, ReplayTestView } from './replay.ts'
import { openReplay } from './replay.ts'
import { REPLAY_LAYOUT, REPLAY_PANE_PREFIX } from './manifest.ts'

export const replayPaneId = (sessionId: string): string => `${REPLAY_PANE_PREFIX}${sessionId}`

/** What the pane asks of the pads. */
export interface ReplayPaneHost {
  /** The player's deps for a session (undefined: it is gone). */
  deps(sessionId: string, keys: HTMLElement): ReplayDeps | undefined
  /** The card closed: the step it ended on goes back to the pad's player. */
  returned(sessionId: string, step: number): void
  title(sessionId: string): string
}

class ReplayPanel implements IContentRenderer {
  readonly element = document.createElement('div')
  handle: ReplayHandle | undefined
  sessionId = ''
  private step = 0

  private readonly host: ReplayPaneHost
  private readonly close: (id: string) => void
  private readonly onLife: (id: string, p: ReplayPanel | undefined) => void

  constructor(host: ReplayPaneHost, close: (id: string) => void, onLife: (id: string, p: ReplayPanel | undefined) => void) {
    this.host = host
    this.close = close
    this.onLife = onLife
    this.element.className = 'cu-replay-pane'
    this.element.tabIndex = -1
  }

  init(p: GroupPanelPartInitParameters): void {
    const params = p.params as { sessionId?: string; step?: number }
    const id = p.api.id
    this.sessionId = String(params.sessionId ?? id.slice(REPLAY_PANE_PREFIX.length))
    this.step = Number(params.step ?? 0) || 0
    const deps = this.host.deps(this.sessionId, this.element)
    this.onLife(id, this)
    if (!deps) return
    this.handle = openReplay(this.element, { ...deps, large: true, startStep: this.step, onEscape: () => this.close(id) })
  }

  focus(): void { this.element.focus() }

  dispose(): void {
    const step = this.handle?.step() ?? this.step
    this.handle?.dispose()
    this.handle = undefined
    this.host.returned(this.sessionId, step)
    this.onLife(replayPaneId(this.sessionId), undefined)
  }
}

export function registerReplayPane(ui: TetherUi, host: ReplayPaneHost): { dispose(): void } {
  const panels = new Map<string, ReplayPanel>()
  const type: PaneType = {
    ...REPLAY_LAYOUT, hasSlot: false, icon: 'monitor',
    create: () => new ReplayPanel(host, id => { ui.panes.close(id) }, (id, p) => { if (p) panels.set(id, p); else panels.delete(id) }),
    has: id => panels.has(id),
    work: { none: 'a player of a recorded session; the step it ends on goes back to the pad' },
    tab: {
      describe: pane => ({ title: host.title(String(pane.params.sessionId ?? pane.id.slice(REPLAY_PANE_PREFIX.length))) }),
      close: { label: 'Fechar replay', run: id => { ui.panes.close(id) } },
    },
    focus: id => panels.get(id)?.focus(),
  }
  ui.test.expose('computerReplayLarge', (): ReplayTestView | null => [...panels.values()][0]?.handle?.testView() ?? null)
  return ui.panes.register(type)
}

/** Opens the card on a session at a step. */
export function openReplayCard(ui: TetherUi, sessionId: string, title: string, step: number): void {
  ui.panes.peekNew(REPLAY_LAYOUT.id, { id: replayPaneId(sessionId), title, params: { sessionId, step } })
}
