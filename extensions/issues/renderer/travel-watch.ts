// How the going of the issues to the folder that travels is, as this window knows it: the daemon's event `migration` and, when a screen
// needs the lists, the request of the same name. One request at a time, none on a clock: the first look of the pad, a new connection
// after that, and what an event said that the lists held do not. With the setting off no event ever comes, and that first one is all.
// It also says when the issues opened again (`onOpened`): whoever was refused, or shows what was there before, reads again.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { MigrationEvent, MigrationState } from '../daemon/travel.ts'
import type { IssuesDaemon } from './client.ts'

type Daemon = Pick<IssuesDaemon, 'request' | 'onEvent'> & { onConnected?(listener: () => void): IDisposable }

/** What of an event the lists depend on: how far a step is changes none of them. */
const sigOf = (e: MigrationEvent): string => JSON.stringify([e.record, e.moving, e.waiting, e.ready === true, e.moving ? '' : e.phase, e.stopped?.code, e.stopped?.next])

export class TravelWatch {
  private readonly daemon: Daemon
  private now: MigrationEvent | undefined
  private lists: MigrationState | undefined
  /** The record this window's screens were read from, as far as it is known; none while they are refused. */
  private opened: 'today' | 'new' | undefined
  private asking: Promise<void> | undefined
  private again = false
  private asked = false
  private disposed = false
  private readonly subs: IDisposable[]
  private readonly changed = new Set<() => void>()
  private readonly openers = new Set<() => void>()

  constructor(daemon: Daemon) {
    this.daemon = daemon
    this.subs = [
      daemon.onEvent<MigrationEvent>('migration', (e) => { this.take(e, true) }),
      ...(daemon.onConnected ? [daemon.onConnected(() => { if (this.asked || this.now) { this.asked = false; this.look() } })] : []),
    ]
  }

  /** How it is now; undefined: nobody asked, or this tether knows nothing of it. */
  brief(): MigrationEvent | undefined { return this.now }
  /** The whole answer, while it is still of what the last event said. */
  state(): MigrationState | undefined { return this.lists && this.now && sigOf(this.lists) === sigOf(this.now) ? this.lists : undefined }

  /** The first look: one request for as long as the connection lasts. */
  look(): void { if (!this.asked) { this.asked = true; void this.ask() } }

  /** The lists, for a screen that shows them. Resolves when a reading ended, well or not; rejects never. */
  need(): Promise<void> { return this.state() ? Promise.resolve() : this.ask() }

  /** Her answers, or `go`, once each is given. Resolves with the new state taken; rejects with the daemon's words. */
  async answer(a: { allow?: readonly string[]; hide?: readonly string[]; go?: true }): Promise<void> {
    this.take(await this.daemon.request<MigrationState>('migration-answer', a), false)
  }

  onDidChange(l: () => void): IDisposable { this.changed.add(l); return { dispose: () => { this.changed.delete(l) } } }
  onOpened(l: () => void): IDisposable { this.openers.add(l); return { dispose: () => { this.openers.delete(l) } } }

  private ask(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.asking) { this.again = true; return this.asking }
    this.asking = (async () => {
      do {
        this.again = false
        // Away, or a tether that has no such request: the screens stay as they are, and a new connection asks again.
        try { this.take(await this.daemon.request<MigrationState>('migration'), false) } catch { return }
      } while (this.again && !this.disposed && !this.state())
    })().finally(() => { this.asking = undefined })
    return this.asking
  }

  private take(e: MigrationEvent | MigrationState | undefined, heard: boolean): void {
    if (this.disposed || !e || typeof e.record !== 'string') return
    const before = this.now
    this.now = e
    if ('findings' in e) this.lists = e
    const open = e.moving || e.record === 'none' ? undefined : e.record
    // The first thing known, when asked, is what the screens are being read from.
    const news = open !== undefined && open !== this.opened && (heard || before !== undefined)
    this.opened = open
    for (const l of [...this.changed]) l()
    if (news) for (const l of [...this.openers]) l()
  }

  dispose(): void {
    this.disposed = true
    for (const s of this.subs) s.dispose()
    this.changed.clear()
    this.openers.clear()
  }
}
