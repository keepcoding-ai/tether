// Fakes for the tests of peeking at a terminal (src/remoted/terminal.ts): a clock with one-shot timers, the panes of a
// tetherd that answers an observer's attach with its ring and writes output in the order of a pipe, and the screen a device
// draws from what the house writes to it. No process, no pipe, no socket.
import type { PeekAttachReply, PeekPipe, PeekTimers } from '../../src/remoted/terminal.ts'

export class FakeClock implements PeekTimers {
  now = 1_700_000_000_000
  #timers: { at: number; fn: () => void; id: number }[] = []
  #id = 0

  set(fn: () => void, ms: number): unknown {
    const id = ++this.#id
    this.#timers.push({ at: this.now + ms, fn, id })
    return id
  }

  clear(handle: unknown): void { this.#timers = this.#timers.filter((t) => t.id !== handle) }

  /** Time passes: every timer due within it runs, in order, at its own instant. */
  advance(ms: number): void {
    const end = this.now + ms
    for (;;) {
      const next = this.#timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!next) break
      this.#timers = this.#timers.filter((t) => t !== next)
      this.now = Math.max(this.now, next.at)
      next.fn()
    }
    this.now = end
  }

  get timers(): number { return this.#timers.length }
}

interface Pane { ring: string; history: string; cols: number; rows: number; status: string }

/** What output and sizes are given to (a TerminalPeek, or a House). */
export interface PaneSink { output(slotId: string, text: string): void; resized(slotId: string, cols: number, rows: number): void }

/**
 * The panes of a fake tetherd. An attach answers with the ring at the instant it is answered, and output written while an
 * answer is held (`hold`, then `release`) is given to the sink BEFORE that answer, as on the one pipe: it is in the ring.
 */
export class FakePanes implements PeekPipe {
  readonly attaches: string[] = []
  readonly detaches: string[] = []
  readonly typed: { slotId: string; data: string }[] = []
  /** The panes this connection observes now. */
  readonly attached = new Set<string>()
  hold = false
  sink: PaneSink | undefined
  readonly #panes = new Map<string, Pane>()
  readonly #held: (() => void)[] = []
  readonly #ringMax: number

  constructor(ringMax = 1_000_000) { this.#ringMax = ringMax }

  pane(slotId: string, o: Partial<Pane> = {}): void {
    this.#panes.set(slotId, { ring: '', history: '', cols: 120, rows: 30, status: 'running', ...o })
  }

  remove(slotId: string): void { this.#panes.delete(slotId); this.attached.delete(slotId) }

  attach(slotId: string, done: (err: { code?: string } | undefined, reply?: PeekAttachReply) => void): void {
    this.attaches.push(slotId)
    const answer = (): void => {
      const p = this.#panes.get(slotId)
      if (!p) { done({ code: 'unknown-slot' }); return }
      this.attached.add(slotId)
      done(undefined, { scrollback: p.ring, cols: p.cols, rows: p.rows, slot: { status: p.status } })
    }
    if (this.hold) this.#held.push(answer)
    else answer()
  }

  /** The held answers arrive now, in the order they were asked. */
  release(): void { for (const a of this.#held.splice(0)) a() }

  detach(slotId: string): void { this.detaches.push(slotId); this.attached.delete(slotId) }

  input(slotId: string, data: string): void { this.typed.push({ slotId, data }) }

  /** The pane's process writes: into the ring, and to the observer when there is one. */
  write(slotId: string, text: string): void {
    const p = this.#panes.get(slotId)!
    p.ring = (p.ring + text).slice(-this.#ringMax)
    p.history += text
    if (this.attached.has(slotId)) this.sink?.output(slotId, text)
  }

  resize(slotId: string, cols: number, rows: number): void {
    const p = this.#panes.get(slotId)!
    p.cols = cols
    p.rows = rows
    if (this.attached.has(slotId)) this.sink?.resized(slotId, cols, rows)
  }

  /** Everything the pane ever wrote. */
  history(slotId: string): string { return this.#panes.get(slotId)!.history }
}

/** What a device draws of one stream: a `reset` clears it, the frames are decoded as one stream of UTF-8. */
export class Screen {
  text = ''
  resets = 0
  cols = 0
  rows = 0
  /** Bytes drawn since the stream opened: what the device acknowledges. */
  drawn = 0
  frames = 0
  closed: string | undefined
  /** What came, in order: `reset`, `size`, or the bytes of a frame. */
  readonly order: string[] = []
  /** False: the screen only counts what it is given (a test of gigabytes). */
  keep = true
  #dec = new TextDecoder()

  screen(e: { cols: number; rows: number; reset?: boolean }): void {
    if (e.reset) { this.text = ''; this.resets++; this.#dec = new TextDecoder() }
    this.cols = e.cols
    this.rows = e.rows
    this.order.push(e.reset ? 'reset' : `size:${e.cols}x${e.rows}`)
  }

  bin(data: Uint8Array): void {
    this.frames++
    this.drawn += data.length
    if (!this.keep) return
    this.text += this.#dec.decode(data, { stream: true })
    this.order.push(`bin:${data.length}`)
  }
}
