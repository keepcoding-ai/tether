// The queue that carries a change of how to look to the record: one save out at a time, and a save carries only what was not sent
// yet. A field already sent is never sent again, so a change made elsewhere to it in the meantime stands. No DOM.
import type { BoardViewKind, GroupKind, LookKind } from './client.ts'
import type { KnMode } from './fit.ts'

/** How the board is looked at: the record's, until the person changes it here and the daemon has it (then the record says it). */
export interface Layout { view?: BoardViewKind; grp?: GroupKind; fold?: string[]; kn?: KnMode; look?: LookKind }

export class LayoutSave<R> {
  /** The fields of the save that is out. */
  private sent: Layout | undefined
  /** The fields changed since, for the next save. */
  private pending: Layout | undefined
  private readonly send: (patch: Layout) => Promise<R>
  private readonly on: { saved(record: R): void; failed(e: unknown): void }

  constructor(send: (patch: Layout) => Promise<R>, on: { saved(record: R): void; failed(e: unknown): void }) {
    this.send = send
    this.on = on
  }

  /** What the screen shows over the record: the fields out and the fields waiting, the waiting ones winning. */
  get overlay(): Layout | undefined { return this.sent || this.pending ? { ...this.sent, ...this.pending } : undefined }

  /** Takes a change; the overlay has it at once and `flush` carries it. */
  add(patch: Layout): void { this.pending = { ...this.pending, ...patch } }

  /** Sends what waits, unless a save is out: its return sends it. */
  flush(): void {
    const patch = this.pending
    if (this.sent || !patch) return
    this.sent = patch
    this.pending = undefined
    this.send(patch).then((record) => {
      this.sent = undefined
      this.flush()
      this.on.saved(record)
    }, (e: unknown) => {
      this.sent = undefined
      this.pending = undefined
      this.on.failed(e)
    })
  }
}
