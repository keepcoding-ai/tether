// Where each place of a board stands, as a desk: `currentDesk` (desk-rules.ts) resolved from the app's own answers. It listens to
// the app's desk events (the active desk changed, a pane moved) ONLY while some place asked to follow its desk (the condition
// "esta mesa" of a board that is not pinned): with none, nothing is listened to, nothing is read, nothing is kept. Then one
// listener serves every place, each place is told only when ITS desk changed, and the last one to leave lets the listener go.
// No timer: every re-resolution is the answer to an event.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { currentDesk } from '../desk-rules.ts'

/** What the tracker needs of the app: `ui.panes.deskOf`, `ui.desks.activeId` and the desk events (`ui.desks.onDidChange`, `onDidChangeTree`). */
export interface DeskSource {
  deskOf(paneId: string): string | undefined
  activeId(): string
  /** `fn` runs when the active desk changes or a pane may have moved. */
  onChange(fn: () => void): IDisposable
}

interface Place { paneId: string; pinned(): string | undefined; told: string; fn(desk: string): void }

export class PlaceDesks {
  private readonly src: DeskSource
  private readonly places = new Set<Place>()
  private off: IDisposable | undefined

  constructor(src: DeskSource) { this.src = src }

  /** The desk of a place now. */
  now(paneId: string, pinned?: string): string { return currentDesk({ pinned, paneDesk: this.src.deskOf(paneId), active: this.src.activeId() }) }

  /** `fn` runs each time the desk of this place changes (not at once). Returns the way out. */
  follow(paneId: string, pinned: () => string | undefined, fn: (desk: string) => void): IDisposable {
    const place: Place = { paneId, pinned, told: this.now(paneId, pinned()), fn }
    this.places.add(place)
    this.off ??= this.src.onChange(() => { this.changed() })
    return {
      dispose: () => {
        this.places.delete(place)
        if (this.places.size === 0) { this.off?.dispose(); this.off = undefined }
      },
    }
  }

  /** How many places follow their desk (the app listens to desks only when this is above zero). */
  get following(): number { return this.places.size }

  private changed(): void {
    for (const p of [...this.places]) {
      const d = this.now(p.paneId, p.pinned())
      if (d === p.told) continue
      p.told = d
      p.fn(d)
    }
  }
}
