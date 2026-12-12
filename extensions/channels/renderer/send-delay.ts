// The person's delayed send (#535, variant B): a speech of her box waits in the conversation, marked as not delivered, with its
// counter, "Cancelar" and "Enviar já"; Esc in the box brings back the newest one (several Esc join them, one per line, in the order
// they were written); an empty Enter delivers them now. Nothing reaches a member before its counter ends. Agents' speeches
// (channels_say) never pass here: only the app's own box holds.
//
// Pure rules (`SendQueue`, the setting, the counter's numbers) and the board (`createSendBoard`): the one clock of a host, running
// only while something waits, which takes what is due and hands it to `deliver` once, in send order per channel.
import type { ReplyDraft } from './speech-refs.ts'

// ---------- the setting ----------

export { SEND_DELAY_CHOICES, SEND_DELAY_DEFAULT, SEND_DELAY_KEY, SEND_DELAY_LABELS } from '../send-delay-setting.ts'
import { SEND_DELAY_DEFAULT } from '../send-delay-setting.ts'

/** The delay in ms the setting asks for: '0', 0, false, 'off' are off; a number of seconds (0 to 60) as given; anything else the default. */
export function delayMsOf(v: unknown): number {
  if (v === false || v === 'off') return 0
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n) || n < 0 || n > 60) return Number(SEND_DELAY_DEFAULT) * 1000
  return Math.round(n * 1000)
}

// ---------- the speech held ----------

/** What the box held: the words, whom the box addressed, the "para" choice and the speech it answers. */
export interface HeldSpeech { text: string; to: string[]; pick: string; reply?: ReplyDraft }

/** A held speech in the queue: its channel, when it was held and when it goes. */
export interface PendingSpeech extends HeldSpeech { id: number; channelId: string; at: number; due: number }

/** The text that comes back into the box: the speech's words above what the box has (so repeated Esc keep the written order). */
export const joinBack = (back: string, field: string): string => (field === '' ? back : `${back}\n${field}`)

/** The whole seconds left on the counter (never below 0). */
export const secondsLeft = (p: Pick<PendingSpeech, 'due'>, now: number): number => Math.max(0, Math.ceil((p.due - now) / 1000))

/** How much of the wait has gone, 0 to 1 (the ring). */
export const progressOf = (p: Pick<PendingSpeech, 'at' | 'due'>, now: number): number =>
  p.due <= p.at ? 1 : Math.min(1, Math.max(0, (now - p.at) / (p.due - p.at)))

/** The words of the pending line. */
export const SEND_DELAY_TEXT = {
  when: 'não entregue',
  left: (s: number): string => `Enviando em ${s} s`,
  cancel: 'Cancelar',
  now: 'Enviar já',
  cancelTip: 'Retira a mensagem e devolve o texto à caixa',
  nowTip: 'Entrega agora (com as pendentes anteriores deste canal)',
  hintEsc: ' traz a última pendente de volta · ',
  hintEnter: ' vazio entrega já',
  failed: (why: string): string => `Não consegui enviar a mensagem pendente: ${why}. O texto voltou para a caixa.`,
} as const

/**
 * The held speeches of every channel of a host, in send order. A speech is due at its hold time plus the delay, and never before
 * an older one of its channel (a delay shortened meanwhile does not let a newer one pass). Every `take*` removes what it returns:
 * a speech leaves the queue once, to be delivered or given back.
 */
export class SendQueue {
  private items: PendingSpeech[] = []
  private seq = 0

  get size(): number { return this.items.length }

  hold(channelId: string, s: HeldSpeech, now: number, delayMs: number): PendingSpeech {
    let due = now + Math.max(0, delayMs)
    for (const p of this.items) if (p.channelId === channelId && p.due > due) due = p.due
    const p: PendingSpeech = { ...s, to: [...s.to], id: ++this.seq, channelId, at: now, due }
    this.items.push(p)
    return p
  }

  /** The channel's held speeches, oldest first. */
  of(channelId: string): PendingSpeech[] { return this.items.filter(p => p.channelId === channelId) }

  count(channelId: string): number {
    let n = 0
    for (const p of this.items) if (p.channelId === channelId) n++
    return n
  }

  /** The channel's newest held speech, taken out (Esc). */
  popLast(channelId: string): PendingSpeech | undefined {
    for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i]!.channelId === channelId) return this.items.splice(i, 1)[0]
    return undefined
  }

  /** One held speech taken out ("Cancelar"). */
  cancel(id: number): PendingSpeech | undefined {
    const i = this.items.findIndex(p => p.id === id)
    return i < 0 ? undefined : this.items.splice(i, 1)[0]
  }

  /** What is due at `now`, oldest first, taken out. */
  takeDue(now: number): PendingSpeech[] { return this.take(p => p.due <= now) }

  /** The channel's held speeches up to `id` (all of them without it), oldest first, taken out ("Enviar já", empty Enter). */
  takeUpTo(channelId: string, id?: number): PendingSpeech[] {
    const upTo = id ?? Infinity
    if (id !== undefined && !this.items.some(p => p.id === id && p.channelId === channelId)) return []
    return this.take(p => p.channelId === channelId && p.id <= upTo)
  }

  /** Everything, oldest first, taken out (the window closing). */
  takeAll(): PendingSpeech[] { return this.take(() => true) }

  private take(pred: (p: PendingSpeech) => boolean): PendingSpeech[] {
    const out: PendingSpeech[] = []
    const keep: PendingSpeech[] = []
    for (const p of this.items) (pred(p) ? out : keep).push(p)
    this.items = keep
    return out
  }
}

// ---------- the board: the one clock of a host ----------

export interface SendBoardDeps {
  /** The delay the setting asks now, in ms; 0 is off. */
  delayMs(): number
  /** Asks the daemon's `say` for the speech; rejects with its error. Called once per speech, one at a time per channel, in send order. */
  deliver(p: PendingSpeech): Promise<void>
  /** A delivery failed: the speech is given back (to the box, or to the channel's draft). */
  failed(p: PendingSpeech, err: Error): void
  /** The channel's held speeches changed (held, delivered, cancelled, popped): its views redraw their pending lines. */
  changed(channelId: string): void
  /** A beat while anything waits: the views move their counters. */
  beat?(now: number): void
  now?(): number
  setTimer?(fn: () => void, ms: number): unknown
  clearTimer?(t: unknown): void
}

/** How often the counters move (and the due speeches are looked for). */
export const SEND_BEAT_MS = 250

export interface SendBoard {
  /** Holds the box's speech when the delay is on; undefined when it is off (the box sends as today). */
  hold(channelId: string, s: HeldSpeech): PendingSpeech | undefined
  of(channelId: string): PendingSpeech[]
  count(channelId: string): number
  /** Esc: the newest held speech of the channel, taken out (never delivered). */
  popLast(channelId: string): PendingSpeech | undefined
  /** "Cancelar": the speech taken out (never delivered). */
  cancel(id: number): PendingSpeech | undefined
  /** "Enviar já" (with `id`: it and the older ones of its channel) or an empty Enter (all of the channel): delivered now. */
  sendNow(channelId: string, id?: number): void
  /** Everything taken out without delivering (the window closing gives it back). */
  takeAll(): PendingSpeech[]
  /** Stops the clock; what still waits is left to `takeAll`. */
  dispose(): void
}

export function createSendBoard(deps: SendBoardDeps): SendBoard {
  const now = deps.now ?? (() => Date.now())
  const set = deps.setTimer ?? ((fn, ms) => setInterval(fn, ms))
  const clear = deps.clearTimer ?? (t => clearInterval(t as ReturnType<typeof setInterval>))
  const q = new SendQueue()
  let timer: unknown
  let disposed = false
  // One delivery at a time per channel, in send order: the next waits for the previous answer (or refusal).
  const chains = new Map<string, Promise<void>>()

  const deliver = (list: PendingSpeech[]): void => {
    for (const p of list) {
      const prev = chains.get(p.channelId) ?? Promise.resolve()
      const next = prev.then(() => deps.deliver(p)).catch((e: unknown) => { deps.failed(p, e instanceof Error ? e : new Error(String(e))) })
      chains.set(p.channelId, next)
      void next.then(() => { if (chains.get(p.channelId) === next) chains.delete(p.channelId) })
    }
  }
  const touched = (list: readonly PendingSpeech[]): void => { for (const c of new Set(list.map(p => p.channelId))) deps.changed(c) }
  const stopIfIdle = (): void => { if (q.size === 0 && timer !== undefined) { clear(timer); timer = undefined } }
  const tick = (): void => {
    const t = now()
    const due = q.takeDue(t)
    if (due.length > 0) { deliver(due); touched(due) }
    if (q.size > 0) deps.beat?.(t)
    stopIfIdle()
  }
  const start = (): void => { if (timer === undefined && !disposed) timer = set(tick, SEND_BEAT_MS) }

  return {
    hold(channelId, s) {
      const ms = deps.delayMs()
      if (ms <= 0 || disposed) return undefined
      const p = q.hold(channelId, s, now(), ms)
      start()
      deps.changed(channelId)
      return p
    },
    of: c => q.of(c),
    count: c => q.count(c),
    popLast(channelId) {
      const p = q.popLast(channelId)
      if (p) { deps.changed(channelId); stopIfIdle() }
      return p
    },
    cancel(id) {
      const p = q.cancel(id)
      if (p) { deps.changed(p.channelId); stopIfIdle() }
      return p
    },
    sendNow(channelId, id) {
      const list = q.takeUpTo(channelId, id)
      if (list.length === 0) return
      deliver(list)
      deps.changed(channelId)
      stopIfIdle()
    },
    takeAll() {
      const list = q.takeAll()
      stopIfIdle()
      return list
    },
    dispose() {
      disposed = true
      if (timer !== undefined) { clear(timer); timer = undefined }
    },
  }
}
