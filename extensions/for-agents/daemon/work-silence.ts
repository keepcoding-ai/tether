// The clock of the silences: for the background commands of the panes that have an owner, why each one is quiet
// (work-silence-rules.ts), and one word to whoever listens when a silence turns into `stopped` or `waiting-input`.
//
// - One timer for all of it, armed only while an owned pane has a command running. The next beat starts SILENCE_BEAT_MS after the
//   last one ended.
// - A beat measures the outputs, which is cheap. The processes are looked at only for those quiet past their own rhythm, all in one
//   query (it costs a helper process), and seldom once there is nothing more to prove.
// - It only looks. Its ports (`SilencePorts`) read and nothing else, so no silence, however long, ends a command from here.
// - What the end of an output says stays in here: it becomes a yes or no, and no text of it is returned, told or logged.
// - What ended or lost its owner during a beat is out of `queue`; what was still being read for it is thrown away.
import type { DaemonIo, FileHolders } from '../../../src/daemon/ext-api.ts'
import type { SlotState, SlotWorkItem } from '../../../src/daemon/protocol.ts'
import { Lanes, openOutput } from './verbs/work-output.ts'
import type { WatchTimers } from './watch.ts'
import {
  FRESH, isDue, isEdge, isSettled, looked, looksLikePrompt, measured, missed, verdictOf,
  type Silence, type SilenceUnknown, type SilenceVerdict,
} from './work-silence-rules.ts'

export const SILENCE_BEAT_MS = 60_000
/** Outputs measured in a beat; who was left out goes first in the next. */
export const SILENCE_COMMANDS = 500
/** Operations on the disk at once. */
export const SILENCE_LANES = 8
/** The most files one query takes (`DaemonIo.holders`). */
export const SILENCE_LOOKS = 100
/** Commands followed. With no room left the new ones wait for one to end. */
export const SILENCE_TRACKS_MAX = 1500
/** Beats from one look to the next once the command is proved still, or looking keeps failing. */
export const SETTLED_BEATS = 5
const TAIL_BYTES = 1024

type SlotWork = Pick<SlotState, 'slotId' | 'work'>

export interface SilencePorts {
  io: Pick<DaemonIo, 'realpath' | 'stat' | 'readTail' | 'holders'>
  slots: { list(): readonly SlotWork[] }
  hasOwner(slotId: string): boolean
  log(msg: string): void
}

/** What is known of the silence of a command: the verdict and its proofs, with nothing of what the output says. */
export interface SilenceState {
  verdict: SilenceVerdict
  /** Only with `unknown`. */
  why?: SilenceUnknown
  /** The last sign of the output (ISO); absent until it is measured. */
  quietSince?: string
  /** The longest time between two signs it has shown. */
  longestGapMs: number
  /** Comparisons in a row in which nothing advanced. */
  still: number
  /** Spent since the first look of this silence. */
  cpuMs: number
  writes: number
  /** Of the last look that answered, and its hour (ISO); absent before the first of this silence. */
  processes?: number
  lookedAt?: string
}

export interface SilenceEdge { slotId: string; id: string; state: SilenceState }

const realTimers: WatchTimers = {
  set: (fn, ms) => { const h = setTimeout(fn, ms); h.unref(); return h },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

interface Track {
  readonly slotId: string
  readonly item: SlotWorkItem
  silence: Silence
  /** What the checks of `openOutput` approved in this beat. */
  path?: string
  /** The beat of the last look, answered or not. */
  lookBeat: number
}

function stateOf(s: Silence): SilenceState {
  return {
    verdict: verdictOf(s), ...(s.why ? { why: s.why } : {}), ...(s.seen ? { quietSince: new Date(s.seen.signAt).toISOString() } : {}),
    longestGapMs: s.longestGapMs, still: s.still, cpuMs: s.cpuMs, writes: s.writes,
    ...(s.look ? { processes: s.look.processes.length, lookedAt: new Date(s.look.at).toISOString() } : {}),
  }
}

export class SilenceClock {
  private readonly ports: SilencePorts
  private readonly onEdge: (edge: SilenceEdge) => void
  private readonly timers: WatchTimers
  private readonly now: () => number
  private readonly lanes = new Lanes(SILENCE_LANES)
  private readonly panes = new Map<string, Map<string, Track>>()
  /** Every command followed, in the order of the turns. */
  private readonly queue = new Set<Track>()
  private timer: unknown
  private beating = false
  private beats = 0
  /** Some command was left out for lack of room. */
  private overflow = false
  private readonly said = new Set<string>()

  /** `onEdge`: once per silence, when it turns into `stopped` or `waiting-input`; again only after the output moved. */
  constructor(ports: SilencePorts, onEdge: (edge: SilenceEdge) => void, opts: { timers?: WatchTimers; now?: () => number } = {}) {
    this.ports = ports
    this.onEdge = onEdge
    this.timers = opts.timers ?? realTimers
    this.now = opts.now ?? Date.now
  }

  /** Whether a timer is alive now. */
  get armed(): boolean { return this.timer !== undefined }

  /** What is known of a running command; undefined when it is not followed (it ended, or its pane has no owner). */
  state(slotId: string, id: string): SilenceState | undefined {
    const t = this.panes.get(slotId)?.get(id)
    return t && stateOf(t.silence)
  }

  // ---- who is followed --------------------------------------------------------------------------

  stateChanged(s: SlotWork): void {
    this.settle(s)
    this.sync()
  }

  slotRemoved(slotId: string): void { this.stateChanged({ slotId }) }

  /** Some pane or desk got, lost or changed its owner. */
  ownersChanged(): void {
    this.settleAll()
    this.sync()
  }

  private settleAll(): void {
    this.overflow = false
    for (const s of this.ports.slots.list()) this.settle(s)
  }

  /** Makes the tracks of the pane what it has running now; with no owner, none. */
  private settle({ slotId, work }: SlotWork): void {
    let running = (work ?? []).filter((w) => !w.end)
    if (running.length > 0 && !this.ports.hasOwner(slotId)) running = []
    let mine = this.panes.get(slotId)
    if (!mine && running.length === 0) return
    if (!mine) this.panes.set(slotId, mine = new Map())
    const items = new Map(running.map((w) => [w.id, w]))
    for (const [id, t] of mine) {
      const item = items.get(id)
      if (item && item.since === t.item.since && item.output === t.item.output) continue
      mine.delete(id)
      this.queue.delete(t)
    }
    for (const [id, item] of items) {
      if (mine.has(id)) continue
      if (this.queue.size >= SILENCE_TRACKS_MAX) {
        this.overflow = true
        this.sayOnce(`silêncio: há mais de ${SILENCE_TRACKS_MAX} comandos rodando; os mais novos esperam vaga`)
        break
      }
      const t: Track = { slotId, item, silence: FRESH, lookBeat: -Infinity }
      mine.set(id, t)
      this.queue.add(t)
    }
    if (mine.size === 0) this.panes.delete(slotId)
  }

  /** The timer exists exactly while there is a command to follow and no beat is running. */
  private sync(): void {
    if (this.overflow && this.queue.size < SILENCE_TRACKS_MAX) this.settleAll() // room again for the ones left out
    const wanted = this.queue.size > 0 && !this.beating
    if (wanted && this.timer === undefined) this.timer = this.timers.set(() => { this.timer = undefined; void this.beat() }, SILENCE_BEAT_MS)
    else if (!wanted && this.timer !== undefined) { this.timers.clear(this.timer); this.timer = undefined }
  }

  // ---- the beat ---------------------------------------------------------------------------------

  private async beat(): Promise<void> {
    this.beating = true
    this.beats++
    try {
      const picked: Track[] = []
      for (const t of this.queue) if (picked.push(t) === SILENCE_COMMANDS) break
      for (const t of picked) { this.queue.delete(t); this.queue.add(t) }
      await Promise.all(picked.map((t) => this.lanes.run(() => this.measure(t))))
      const quiet = picked
        .filter((t) => this.queue.has(t) && t.path !== undefined && isDue(t.silence) && this.beats - t.lookBeat >= (isSettled(t.silence) ? SETTLED_BEATS : 1))
        .sort((a, b) => (a.lookBeat === b.lookBeat ? 0 : a.lookBeat - b.lookBeat)) // who waited longest first
        .slice(0, SILENCE_LOOKS)
      if (quiet.length > 0) await this.look(quiet)
    } catch (e) {
      this.sayOnce(`silêncio: uma batida falhou (${(e as Error | null)?.name})`)
    } finally {
      this.beating = false
      this.sync()
    }
  }

  private async measure(t: Track): Promise<void> {
    if (!this.queue.has(t)) return
    const opened = await openOutput(this.ports.io, t.item.output, t.item.id)
    if (!this.queue.has(t)) return
    t.path = opened.path
    t.silence = opened.path === undefined ? missed(t.silence, 'output') : measured(t.silence, opened.size, Date.parse(opened.lastSign), this.now())
  }

  /** One query for all of them. */
  private async look(quiet: readonly Track[]): Promise<void> {
    for (const t of quiet) t.lookBeat = this.beats
    const answers = await this.ports.io.holders(quiet.map((t) => t.path!)).catch((): readonly FileHolders[] => [])
    const at = this.now()
    await Promise.all(quiet.map((t, i) => this.lanes.run(() => this.weigh(t, answers[i] ?? { unread: 'failed' }, at))))
  }

  private async weigh(t: Track, answer: FileHolders, at: number): Promise<void> {
    if (!this.queue.has(t)) return
    let next = looked(t.silence, answer, at)
    if (next.still > t.silence.still) {
      const tail = await this.ports.io.readTail(t.path!, TAIL_BYTES).catch(() => undefined)
      if (!this.queue.has(t)) return
      // It grew while its processes were looked at: this silence is over, and the next beat sees it.
      if (tail && tail.size !== t.silence.seen?.size) return
      next = tail ? { ...next, prompt: looksLikePrompt(tail.text) } : missed(t.silence, 'output')
    }
    const edge = isEdge(next)
    t.silence = edge ? { ...next, told: true } : next
    if (!edge) return
    try { this.onEdge({ slotId: t.slotId, id: t.item.id, state: stateOf(t.silence) }) } catch (e) {
      this.sayOnce(`silêncio: quem ouve falhou (${(e as Error | null)?.name})`)
    }
  }

  /** Only fixed sentences: the raw error of the disk names the file. */
  private sayOnce(msg: string): void {
    if (this.said.has(msg)) return
    this.said.add(msg)
    this.ports.log(msg)
  }

  dispose(): void {
    this.panes.clear()
    this.queue.clear()
    this.overflow = false
    this.sync()
  }
}
