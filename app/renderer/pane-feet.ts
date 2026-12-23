// The extensions' feet of terminal panes (`TetherUi.panes.setFoot`): which pane has one, whose it is, and whether it or the
// terminal had the keyboard last. In memory only. It is kept here and not in the TerminalPanel because a pane that moves to
// another desk is disposed and born again: the new panel draws the same foot (panel.ts syncFoot). Pure: no DOM.
import type { PaneFoot } from './ext-api.ts'

/** One `setFoot`: a new object each time, so a replaced foot is told from the one before it. */
export interface PlacedFoot {
  readonly ext: string
  readonly foot: PaneFoot
  /** Of the pane's two, the foot is the one with the keyboard (just placed, or the last to have it). The panel writes it. */
  keyboard: boolean
}

export interface PaneFeetHost {
  /** The pane exists and is a terminal's. */
  hasTerminal(paneId: string): boolean
  /** The pane's foot changed: the panel draws what `of` answers now. */
  changed(paneId: string): void
}

export class PaneFeet {
  private readonly placed = new Map<string, PlacedFoot>()
  private readonly host: PaneFeetHost

  constructor(host: PaneFeetHost) { this.host = host }

  of(paneId: string): PlacedFoot | undefined { return this.placed.get(paneId) }

  /** False: no such terminal pane, or its foot is another extension's (neither replaced nor taken away). */
  set(ext: string, paneId: string, foot: PaneFoot | undefined): boolean {
    if (!this.host.hasTerminal(paneId)) return false
    const now = this.placed.get(paneId)
    if (now && now.ext !== ext) return false
    if (!foot && !now) return true
    if (foot) this.placed.set(paneId, { ext, foot, keyboard: true })
    else this.placed.delete(paneId)
    this.host.changed(paneId)
    return true
  }

  removeOwner(ext: string): void {
    for (const [paneId, p] of [...this.placed]) if (p.ext === ext) { this.placed.delete(paneId); this.host.changed(paneId) }
  }

  /** The pane closed: its foot does not come back with it. */
  forget(paneId: string): void { this.placed.delete(paneId) }
}
