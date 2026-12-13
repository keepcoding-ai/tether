// One real pane closed and moved by the real `PaneLeave` (app/renderer/pane-leave.ts), with the clock in the test's hands
// (`mock.timers`). The window is one seat; the person's answer waits until the test gives it.
import { PaneLeave, type LeaveActor, type LeaveNotice, type LeaveQuestion, type LeaveResult } from '../../../app/renderer/pane-leave.ts'
import { settle } from './effort-dom.ts'

export class LeaveRig<P extends object> {
  pane: P | undefined
  questions: LeaveQuestion[] = []
  notices: LeaveNotice[] = []
  result: LeaveResult | undefined
  private reply: ((ok: boolean) => void) | undefined
  private readonly gone: (pane: P) => void
  private readonly leave = new PaneLeave({
    view: id => (id === 'one' && this.pane ? { id, title: 'Guia', instance: this.pane, work: 'content' } : undefined),
    isPinned: () => false,
    ask: q => { this.questions.push(q); return new Promise(resolve => { this.reply = resolve }) },
    notify: n => { this.notices.push(n) },
    remove: () => { this.take() },
    hooks: [],
    timer: (ms, fn) => { const t = setTimeout(fn, ms); return () => { clearTimeout(t) } },
  })

  constructor(pane: P, gone: (pane: P) => void) { this.pane = pane; this.gone = gone }

  private take(): void {
    const pane = this.pane!
    this.pane = undefined
    this.gone(pane)
  }

  /** Starts closing, and lets all that needs no clock run. */
  async close(actor: LeaveActor = 'person'): Promise<void> {
    this.result = undefined
    void this.leave.close({ actor, panes: () => ['one'] }).then(r => { this.result = r })
    await settle()
  }

  /** Starts moving; `make` builds, synchronously, the pane that takes its place. */
  async move(make: () => P, actor: LeaveActor = 'person'): Promise<void> {
    this.result = undefined
    const build = (): void => { this.pane = make() }
    void this.leave.move({ actor, units: () => [{ ids: ['one'], remove: () => { this.take() }, add: build, back: build }] }).then(r => { this.result = r })
    await settle()
  }

  /** The person's answer to the question. */
  async answer(ok: boolean): Promise<void> {
    this.reply!(ok)
    await settle()
  }

  /** What each question said. */
  get asked(): string[][] { return this.questions.map(q => q.guides.flatMap(g => [...g.labels])) }
}
