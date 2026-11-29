// Peeking at a terminal from afar (RR6), the flow over the session the device holds now (fio-spec 19). One peek at a time:
// `open` asks `peek.terminal.open` with an actId that IS the terminal session's id, kept for the peek's whole life, so a new
// session (a cut, the house back) reopens the same terminal session: the portal swaps the stream and says which keys it took.
// The house's frames are drawn by the screen (a sink: the xterm of peek-view.ts, or a fake in a test) and acknowledged by
// what the screen DREW (its write callback), never by what arrived. The keys go numbered, one message on its way at a time
// (peek-rules.ts KeyQueue); a refusal for presence asks for the elevation window and the SAME message goes again.
//
// The screen's first frames may come before the open's answer is read (the session hands the answer to a promise and the
// event after it at once): while an open is on its way, the frames of a stream not yet known wait, and those of the stream
// the answer names are drawn as soon as it is read.
import { encodePeekAck, peekInputBody } from '../../../src/remote/peek.ts'
import { EVT, opByName, randomBytes, RES_STATUS, type Bytes } from '../../../src/remote/index.ts'
import { refusalWords } from './manage-rules.ts'
import {
  AckMeter, closedWords, droppedWords, KEY_GAP_MS, KeyQueue, openRefusal, PEEK_TEXT, SLOW_MAX_MS, SLOW_MS,
} from './peek-rules.ts'
import type { PresenceOutcome } from './presence.ts'

const OPEN = opByName('peek.terminal.open')!.code
const CLOSE = opByName('peek.terminal.close')!.code
const INPUT = opByName('peek.terminal.input')!.code
const OPEN_PROC = opByName('peek.proc.open')!.code
const CLOSE_PROC = opByName('peek.proc.close')!.code
const SCREEN_EVT = EVT.peekScreen.code
const CLOSED_EVT = EVT.peekClosed.code
/** The frames that may wait for an open's answer (the portal never writes more than its window before it is acknowledged). */
const EARLY_MAX = 256

export interface PeekReply { status: number; body: Record<string, unknown> }

/** What the flow needs of a session: requests, the BIN it acknowledges with, and whether it ended. */
export interface PeekSession {
  request(op: number, body?: Record<string, unknown> | Bytes, o?: { mutates?: boolean; actId?: Bytes }): Promise<PeekReply>
  bin(stream: number, data: Uint8Array): void
  readonly ended: unknown
}

export type Typing = 'off' | 'asking' | 'on'

export type PeekState =
  | { s: 'opening' }
  | { s: 'open'; cols: number; rows: number }
  /** The session fell: the same terminal session reopens when the next one comes. */
  | { s: 'waiting' }
  | { s: 'closed'; text: string; again: boolean }

/** Where a peek draws, and what it tells the screen. */
export interface PeekSink {
  /** A screen of the PTY's size; `reset`: forget what was drawn, a new screen follows. */
  screen(cols: number, rows: number, reset: boolean): void
  /** Bytes of the terminal's output (UTF-8, a character may be split between two calls); `drawn` once they are drawn. */
  write(data: Uint8Array, drawn: () => void): void
  /** The state, typing or a notice changed. */
  changed(): void
}

/** What a peek watches: a pane's terminal, or the record of a background process (read only: it takes no keys). */
export type PeekSource = 'term' | 'proc'

export interface PeekRun {
  /** The pane's id, or the process's name (`source` says which). */
  readonly slotId: string
  readonly source: PeekSource
  readonly state: PeekState
  readonly typing: Typing
  /** A sentence to show once (a refusal of the keys, keys let go), and when it was said. */
  readonly notice: { text: string; at: number } | undefined
  /** The device may type here (its scope), whatever the state. */
  readonly canType: boolean
  /** "Digitar": the biometrics opens the elevation window, then the keys go. */
  startTyping(): Promise<void>
  /** "Parar de digitar". */
  stopTyping(): void
  /** Keys typed (text and controls, as the terminal takes them). False: refused (a paste too big; not typing). */
  type(data: string): boolean
  /** "Espiar de novo": the same terminal session, opened again. */
  again(): void
  /** The person closed the peek. */
  close(): void
}

export interface PeekerDeps {
  /** The elevation window by the biometrics (manage.ts), over the session the manager holds. */
  window(): Promise<PresenceOutcome>
  /** Whether this device may type (its write scope). */
  canType(): boolean
  /** A request of the peek answered "trancado". */
  onLocked?(): void
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (h: unknown) => void
}

export interface Peeker {
  attach(s: PeekSession): void
  detach(): void
  /** An event of the session: true when it was the peek's (it goes nowhere else). */
  heard(evt: number, body: Record<string, unknown>): boolean
  /** A BIN frame of the session. */
  bin(stream: number, data: Uint8Array): void
  /** Peeks at `slotId`, or at the record of the process named so when `source` is 'proc' (the one before closes). */
  open(slotId: string, sink: PeekSink, source?: PeekSource): PeekRun
  /** The peek on screen now. */
  readonly run: PeekRun | undefined
}

type Early = { t: 'evt'; evt: number; body: Record<string, unknown> } | { t: 'bin'; data: Uint8Array }

const isStream = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 0xffff_ffff
const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 10_000

export function createPeeker(d: PeekerDeps): Peeker {
  const now = d.now ?? Date.now
  const later = d.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const cancel = d.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
  let session: PeekSession | undefined
  let current: Run | undefined

  const live = (): PeekSession | undefined => (session && !session.ended ? session : undefined)

  class Run implements PeekRun {
    readonly slotId: string
    readonly #sink: PeekSink
    // Changes only on the person's touch (again()): a new id is a new terminal session in the house, so the portal counts it
    // as a gesture. Automatic reopens (lost session, not-found) keep it, so they never reset the idle clock.
    #actId = randomBytes(16)
    state: PeekState = { s: 'opening' }
    typing: Typing = 'off'
    notice: { text: string; at: number } | undefined
    #stream: number | undefined
    #meter = new AckMeter()
    #ackTimer: unknown
    /** An open is on its way, over this session: frames of streams not yet known wait for its answer. */
    #opening: PeekSession | undefined
    #early = new Map<number, Early[]>()
    #keys = new KeyQueue()
    #sending = false
    #sendTimer: unknown
    #lastSendAt = Number.NEGATIVE_INFINITY
    #slowMs = SLOW_MS
    #done = false

    readonly source: PeekSource

    constructor(slotId: string, sink: PeekSink, source: PeekSource) {
      this.slotId = slotId
      this.#sink = sink
      this.source = source
    }

    /** A process's record takes no keys, whatever the device's scopes. */
    get canType(): boolean { return this.source === 'term' && d.canType() }
    get stream(): number | undefined { return this.#stream }
    get opening(): boolean { return this.#opening !== undefined }

    #set(state: PeekState): void { this.state = state; this.#sink.changed() }
    #say(text: string): void { this.notice = { text, at: now() }; this.#sink.changed() }

    /** Opens (or reopens) the terminal session over the session there is now. */
    async open(): Promise<void> {
      const s = live()
      if (this.#done) return
      if (!s) { this.#lose(); return }
      this.#forgetStream()
      this.#opening = s
      if (this.state.s !== 'open') this.#set({ s: 'opening' })
      const r = this.source === 'proc'
        ? await s.request(OPEN_PROC, { name: this.slotId }, { actId: this.#actId })
        : await s.request(OPEN, { slotId: this.slotId }, { actId: this.#actId })
      if (this.#opening === s) this.#opening = undefined
      if (this.#done || current !== this) return
      if (r.status === -1) { this.#early.clear(); this.#lose(); return }
      if (r.status !== RES_STATUS.ok || !isStream(r.body.stream)) {
        this.#early.clear()
        const why = openRefusal(r, this.source)
        if (why.code === 'locked') d.onLocked?.()
        this.#end(why.text, why.again)
        return
      }
      const stream = r.body.stream
      this.#stream = stream
      if (isSize(r.body.cols) && isSize(r.body.rows) && this.state.s !== 'open') this.#set({ s: 'open', cols: r.body.cols, rows: r.body.rows })
      const accepted = typeof r.body.seq === 'number' && Number.isInteger(r.body.seq) && r.body.seq >= 0 ? r.body.seq : 0
      const early = this.#early.get(stream) ?? []
      this.#early.clear()
      for (const e of early) {
        if (this.#stream !== stream) break
        if (e.t === 'evt') this.evt(e.evt, e.body)
        else this.frame(e.data)
      }
      // Which keys the house took: the message on its way goes again only while it is young (V8).
      const step = this.#keys.rebase(accepted, now())
      if (step.do === 'dropped') this.#say(droppedWords(step.since))
      this.#pump()
    }

    /** The session fell (or did not answer the open): the same terminal session reopens with the next one. */
    #lose(): void {
      if (this.#done) return
      this.#forgetStream()
      this.#set({ s: 'waiting' })
    }

    #forgetStream(): void {
      this.#stream = undefined
      if (this.#ackTimer !== undefined) cancel(this.#ackTimer)
      this.#ackTimer = undefined
      this.#meter = new AckMeter()
    }

    /** The house closed this peek, or it was refused: the sentence, and whether to offer it again. */
    #end(text: string, again: boolean): void {
      this.#forgetStream()
      this.#keys.clear()
      this.typing = 'off'
      this.#set({ s: 'closed', text, again })
    }

    /** Whether a frame of `stream` is this peek's: its stream, or one an open on its way may name (it waits). */
    owns(stream: number, early: Early): boolean {
      if (this.#stream === stream) return true
      if (this.#stream !== undefined || !this.#opening) return false
      let q = this.#early.get(stream)
      if (!q) { q = []; this.#early.set(stream, q) }
      if (q.length < EARLY_MAX) q.push(early)
      return false
    }

    evt(evt: number, body: Record<string, unknown>): void {
      if (evt === SCREEN_EVT) {
        if (!isSize(body.cols) || !isSize(body.rows)) return
        this.#sink.screen(body.cols, body.rows, body.reset === true)
        if (this.state.s !== 'open' || this.state.cols !== body.cols || this.state.rows !== body.rows) this.#set({ s: 'open', cols: body.cols, rows: body.rows })
      } else if (evt === CLOSED_EVT) {
        const why = typeof body.why === 'string' ? body.why : ''
        const w = closedWords(why)
        this.#end(w.text, w.again)
      }
    }

    /** Output of the terminal: drawn, then counted (a frame of a stream that went is drawn but counts nowhere). */
    frame(data: Uint8Array): void {
      const meter = this.#meter
      const stream = this.#stream
      this.#sink.write(data, () => {
        if (this.#done || this.#stream !== stream || this.#meter !== meter) return
        meter.draw(data.length, now())
        this.#ack()
      })
    }

    #ack(): void {
      if (this.#ackTimer !== undefined) return
      const wait = this.#meter.due(now())
      if (wait === undefined) return
      const go = (): void => {
        this.#ackTimer = undefined
        const s = live()
        const stream = this.#stream
        if (!s || stream === undefined || this.#done) return
        s.bin(stream, encodePeekAck(this.#meter.sent(now())))
        this.#ack()
      }
      if (wait <= 0) go()
      else this.#ackTimer = later(go, wait)
    }

    // ---- the keys

    async startTyping(): Promise<void> {
      if (this.#done || !this.canType || this.typing !== 'off') return
      this.typing = 'asking'
      this.#sink.changed()
      const w = await d.window()
      if (this.#done || this.typing !== 'asking') return
      if (!w.ok) { this.typing = 'off'; this.#say(refusalWords(w.fail)); return }
      this.typing = 'on'
      this.#sink.changed()
      this.#pump()
    }

    stopTyping(): void {
      if (this.typing === 'off') return
      this.typing = 'off'
      // The message already on its way finishes; anything else (gathered, or waiting to go again) is let go.
      if (this.#sending) this.#keys.dropPending()
      else this.#keys.clear()
      if (this.#sendTimer !== undefined) cancel(this.#sendTimer)
      this.#sendTimer = undefined
      this.#sink.changed()
    }

    type(data: string): boolean {
      if (this.#done || this.typing === 'off' || this.source !== 'term') return false
      if (!this.#keys.type(data, now())) { this.#say(PEEK_TEXT.tooBig); return false }
      this.#pump()
      return true
    }

    /** Sends the next message of keys, no sooner than KEY_GAP_MS after the last, one on its way at a time. */
    #pump(): void {
      if (this.#done || this.#sending || this.#sendTimer !== undefined || this.typing !== 'on') return
      const s = live()
      const stream = this.#stream
      if (!s || stream === undefined) return
      const wait = this.#lastSendAt + KEY_GAP_MS - now()
      if (wait > 0) { this.#sendTimer = later(() => { this.#sendTimer = undefined; this.#pump() }, wait); return }
      const b = this.#keys.flight ?? this.#keys.take()
      if (!b) return
      this.#sending = true
      this.#lastSendAt = now()
      // Padded to one step while the keys fit (src/remote/peek.ts peekInputBody): the relay sees no length below it.
      void s.request(INPUT, peekInputBody(stream, b.seq, b.data), { mutates: true }).then(r => this.#answered(s, stream, b.seq, r))
    }

    async #answered(s: PeekSession, stream: number, seq: number, r: PeekReply): Promise<void> {
      this.#sending = false
      if (this.#done) return
      if (r.status === RES_STATUS.ok) {
        this.#slowMs = SLOW_MS
        this.#keys.ok(typeof r.body.seq === 'number' ? r.body.seq : seq)
        this.#pump()
        return
      }
      // The session fell: the message waits for the reopen, which says whether the house took it.
      if (r.status === -1) return
      const code = typeof r.body.error === 'string' ? r.body.error : ''
      switch (r.status) {
        case RES_STATUS.presenceRequired: {
          // The window ran out (or this session never had one): the biometrics, then the SAME message again.
          this.typing = 'asking'
          this.#sink.changed()
          const w = await d.window()
          // "Parar de digitar" while the biometrics was asked: nothing goes.
          if (this.#done || this.typing !== 'asking') { this.#keys.clear(); return }
          if (!w.ok) { this.typing = 'off'; this.#keys.clear(); this.#say(refusalWords(w.fail)); return }
          this.typing = 'on'
          this.#sink.changed()
          this.#pump()
          return
        }
        case RES_STATUS.limit: {
          // Too many keys this minute: the same message after a while.
          const wait = this.#slowMs
          this.#slowMs = Math.min(SLOW_MAX_MS, this.#slowMs * 2)
          this.#sendTimer = later(() => { this.#sendTimer = undefined; this.#pump() }, wait)
          return
        }
        case RES_STATUS.failed:
          if (code === 'out-of-order' && typeof r.body.expect === 'number') {
            const step = this.#keys.rebase(Math.max(0, r.body.expect - 1), now())
            if (step.do === 'dropped') this.#say(droppedWords(step.since))
            this.#pump()
            return
          }
          break
        case RES_STATUS.notFound:
          // The stream is no longer this session's (it closed on the way): open the same terminal session again.
          if (s === live() && this.#stream === stream) void this.open()
          return
        case RES_STATUS.locked:
          d.onLocked?.()
          this.#end(closedWords('locked').text, false)
          return
        case RES_STATUS.noScope:
          this.typing = 'off'
          this.#keys.clear()
          this.#say('Este aparelho não tem permissão para digitar em terminais.')
          return
      }
      this.#keys.clear()
      this.#say(r.status === RES_STATUS.badRequest ? refusalWords('too-long') : refusalWords('refused'))
    }

    again(): void {
      if (this.#done || this.state.s !== 'closed') return
      // New terminal session, numbering from 0: no key typed for the old one goes with the new id.
      this.#actId = randomBytes(16)
      this.#keys.clear()
      void this.open()
    }

    close(): void {
      if (this.#done) return
      this.#done = true
      const s = live()
      const stream = this.#stream
      this.#forgetStream()
      if (this.#sendTimer !== undefined) cancel(this.#sendTimer)
      this.#sendTimer = undefined
      this.#keys.clear()
      this.typing = 'off'
      if (current === this) current = undefined
      if (s && stream !== undefined) void s.request(this.source === 'proc' ? CLOSE_PROC : CLOSE, { stream }, { mutates: true })
    }

    /** The session went (the peek waits); or a new one came (the peek reopens). */
    sessionGone(): void { this.#opening = undefined; this.#early.clear(); this.#lose() }
    get closedByHouse(): boolean { return this.state.s === 'closed' }
  }

  return {
    get run() { return current },

    attach(s) {
      session = s
      const r = current
      if (r && !r.closedByHouse) void r.open()
    },

    detach() {
      session = undefined
      current?.sessionGone()
    },

    heard(evt, body) {
      if (evt !== SCREEN_EVT && evt !== CLOSED_EVT) return false
      const stream = body.stream
      if (current && isStream(stream) && current.owns(stream, { t: 'evt', evt, body })) current.evt(evt, body)
      return true
    },

    bin(stream, data) {
      if (current && current.owns(stream, { t: 'bin', data })) current.frame(data)
    },

    open(slotId, sink, source = 'term') {
      current?.close()
      const r = new Run(slotId, sink, source)
      current = r
      void r.open()
      return r
    },
  }
}
