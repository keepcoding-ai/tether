// The Direto's service in tetherd (tether de bolso, step 2): a rich chat that holds the same conversation as an agent's
// terminal. The conversation is the agent's transcript on disk (src/agents/direct-log.ts reads it); the acts are the engine's
// conductor's (`send`, `answer`, `detect`), typed as the person would, never over what she is typing in the pane.
//
// Requests (the person's: her app, and the remote portal for a device that holds `direct` / `direct:write`, which reaches only
// these pairs by src/remoted/reach.ts; any other client is refused with `app-only`):
//   direct.read   { slot, cursor?, limit? }  -> { events, cursor, degraded, epoch? }   a page, newest first; `cursor` walks back;
//                                               each event's `pos` is its stable place in the file of `epoch` (direct-log.ts)
//   direct.card   { slot }                   -> Detected                           what the screen asks now (conductor `detect`)
//   direct.send   { slot, text, files? }     -> { ok: true, proven } | { ok: false, reason, file? }   reason `with-user` keeps a draft;
//                                               `files` (the app only): copied into <home>/direct/<slot>/files/, their paths typed
//                                               after the text in the `anexos:` line, as a channel gives them (a file refused: its
//                                               FileRefusal as the reason, and `file` its name)
//   direct.answer { slot, choice }           -> { ok: true, card, proven } | { ok: false, reason }   `no-request` with no card
//   direct.interrupt { slot }                -> PersonInterrupted (interrupt-act.ts)  the app only: the agent's turn stops (Esc),
//                                               never over her typing in the pane (`refused`, reason `with-user`)
//   direct.controls { slot }                 -> { controls }                       what the agent lets her change (conductor
//                                               `controls`: model, effort, mode...), each with `value?` and `display?`; none = []
//   direct.control  { slot, id, value }      -> { state: 'applied'|'unsent'|'refused'|'unavailable', reason? }   sets one
//   direct.open   { slot }                   -> { readers, degraded, found }       joins the feed (ref-counted per connection)
//   direct.close  { slot }                   -> { readers }                        leaves it
// Events (to the person's clients, the app and the portal; the portal hands them only to the devices holding that slot open):
//   direct.events { slot, events }   what was appended to the transcript since the last event (whole lines only); an event
//                                    whose id was already sent replaces that one (a message of the agent written in pieces grew)
//   direct.card   { slot, card }     the detect result changed (state or card)
//   direct.reset  { slot, degraded } the transcript changed file (new session, /clear): read the page again
//
// The feed's cost follows what is open, never the number of agents: one file watcher per OPEN Direto, alive only while the slot
// is live and a reader holds it; on growth only the new bytes are read (from the last offset). The card is detected again on
// the slot's own state changes and on the transcript's growth, with no timer. The face opens first and then reads the page:
// an event may repeat a line of that page, and the ids (stable, from the transcript) say so.
import { watch as fsWatch } from 'node:fs'
import { join } from 'node:path'
import { slotIsLive } from '../../../app/shared/agent-info.ts'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { readDirectLog, readDirectTail, DIRECT_LOG_PARSERS, type DirectCarry, type DirectEvent } from '../../../src/agents/direct-log.ts'
import type { TranscriptRef } from '../../../src/agents/types.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext, TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { SlotState } from '../../../src/daemon/protocol.ts'
import { conductorRegistry, type AgentControl, type ConductorContext, type ConductorTarget, type ControlReading, type Detected } from '../conductor-api.ts'
import { createScreenReaders, type ScreenReaders } from '../screen/index.ts'
import { interruptAsPerson, type PersonInterrupted } from './interrupt-act.ts'
import { personContext } from './person-context.ts'
import { targetFor } from './watch.ts'
import { DIRECT_EVENT, DIRECT_REQUEST } from '../../../src/remote/direct.ts'
import { withFiles, type FileSource } from '../../channels/attachments.ts'
import { nodeDisk, parseSources, storeFiles } from '../../channels/daemon/files.ts'

// The names are pure (src/remote/direct.ts), so the remote's reach names the same requests without loading this file.
export { DIRECT_REQUEST, DIRECT_EVENT }

export const DIRECT_MAX_LIMIT = 200
const SLOT_ID_RE = /^[\w.:-]{1,64}$/
const NAMED_CHOICES = ['yes', 'session', 'always', 'no']

export type DirectApi = Pick<TetherDaemon, 'slots' | 'desks' | 'delivery' | 'attention' | 'agents' | 'profiles' | 'io' | 'home' | 'log'>

export type DirectSend = { ok: true; proven: boolean } | { ok: false; reason: string; file?: string }
export type DirectAnswer = { ok: true; card: string; proven: boolean } | { ok: false; reason: string }
/** A control of the pane's agent with its value now (`display`: the agent's own name for it, "Opus 5.5"). */
export type DirectControl = AgentControl & { value?: string | boolean; display?: string }
/** `unavailable`: the agent does not offer that value here (`reason` says it in Portuguese); `refused`: `reason` is a code. */
export type DirectControlResult = { state: 'applied' | 'unsent' | 'refused' | 'unavailable'; reason?: string }

/** The folder of a Direto's files: `<home>/direct/<slot>/files` (a slot id's other characters, as `:`, are no path's). */
export const directFilesDir = (home: string, slotId: string): string => join(home, 'direct', slotId.replace(/[^\w-]/g, '_'), 'files')

/** Watches one file; `onChange` on every change of it (coalesced by the service). */
export type FileWatch = (file: string, onChange: () => void, onError: (e: Error) => void) => IDisposable

const nodeWatch: FileWatch = (file, onChange, onError) => {
  const w = fsWatch(file, { persistent: false }, () => onChange())
  w.on('error', onError)
  return toDisposable(() => w.close())
}

export interface DirectOptions {
  emit(name: string, payload: unknown): void
  /** Test seams. */
  watch?: FileWatch
  readers?: ScreenReaders
  /** Where the slot's transcript is; default: the engine's adapter (`AgentAdapter.transcript`) with the slot's profile env. */
  locate?: (slot: SlotState) => Promise<TranscriptRef | undefined>
}

interface Direto {
  slotId: string
  /** connection -> how many opens it holds. */
  readers: Map<number, number>
  /** The binding the transcript was located for (its session id); undefined = none yet. */
  session?: string
  ref?: TranscriptRef
  offset: number
  skipping: boolean
  /** The message of the agent the feed ended on, while the engine may still write more of it (direct-log.ts `carry`). */
  carry?: DirectCarry
  watcher?: IDisposable
  locating?: Promise<void>
  pumping?: Promise<void>
  pumpAgain: boolean
  detecting?: Promise<void>
  detectAgain: boolean
  /** The last card sent, as JSON. */
  card?: string
  /** The last slot facts the card was checked against. */
  stateKey?: string
  closed: boolean
}

const total = (d: Direto): number => { let n = 0; for (const c of d.readers.values()) n += c; return n }
const degradedOf = (ref: TranscriptRef | undefined): boolean => ref !== undefined && !Object.hasOwn(DIRECT_LOG_PARSERS, ref.format)
const stateKeyOf = (s: SlotState): string => `${s.status}|${s.turn ?? ''}|${s.attention ?? ''}`

/** The Direto of every slot that has one open. Never a watcher, a reader or a timer for a slot nobody reads. */
export class DirectService {
  private readonly api: DirectApi
  private readonly opts: DirectOptions
  private readonly watchFile: FileWatch
  private readonly readers: ScreenReaders
  private readonly open = new Map<string, Direto>()
  private disposed = false

  constructor(api: DirectApi, opts: DirectOptions) {
    this.api = api
    this.opts = opts
    this.watchFile = opts.watch ?? nodeWatch
    this.readers = opts.readers ?? createScreenReaders()
  }

  // ---- where the transcript is ------------------------------------------------------------------

  /** The slot's transcript and its format; undefined when the engine does not say or it is not on disk yet. */
  async locate(slot: SlotState): Promise<TranscriptRef | undefined> {
    if (this.opts.locate) return this.opts.locate(slot)
    const binding = slot.binding
    if (!binding || slot.kind === 'shell') return undefined
    const adapter = this.api.agents.get(slot.kind)?.adapter
    if (!adapter?.transcript) return undefined
    const env = slot.profileId ? this.api.profiles.get(slot.profileId)?.env : undefined
    try { return await adapter.transcript(binding, env ? { env } : undefined) } catch (e) {
      this.api.log(`direto ${slot.slotId}: achar o transcript falhou: ${(e as Error).message}`)
      return undefined
    }
  }

  private slot(slotId: string): SlotState {
    if (typeof slotId !== 'string' || !SLOT_ID_RE.test(slotId)) throw new DoorError('bad-request', 'slot: o id de um slot')
    const s = this.api.slots.get(slotId)
    if (!s) throw new DoorError('unknown-slot', `não há o slot ${slotId}`)
    return s
  }

  // ---- reads --------------------------------------------------------------------------------------

  /** A page of the conversation, newest first (direct-log.ts). A slot with no reader for its engine is `degraded`. */
  async read(slotId: string, cursor?: string | null, limit?: number): Promise<{ events: DirectEvent[]; cursor: string | null; degraded: boolean; epoch?: string }> {
    const s = this.slot(slotId)
    const d = this.open.get(slotId)
    const ref = d && d.session === s.binding?.sessionId && d.ref ? d.ref : await this.locate(s)
    if (!ref) return { events: [], cursor: null, degraded: !this.hasReader(s) }
    const lim = limit === undefined ? undefined : Math.min(DIRECT_MAX_LIMIT, Math.max(1, Math.floor(limit)))
    return readDirectLog(ref.file, ref.format, { cursor: cursor ?? null, ...(lim !== undefined ? { limit: lim } : {}) })
  }

  /** Whether the slot's engine can say where its transcript is at all (a shell, an engine with no `transcript`: no). */
  private hasReader(s: SlotState): boolean {
    if (this.opts.locate) return true
    return s.kind !== 'shell' && this.api.agents.get(s.kind)?.adapter.transcript !== undefined
  }

  /** What the screen shows now, as the engine's conductor reads it; `unknown` when no conductor can say. */
  async card(slotId: string): Promise<Detected> {
    this.slot(slotId)
    return (await this.detect(slotId)) ?? { state: 'unknown' }
  }

  private async detect(slotId: string): Promise<Detected | undefined> {
    const target = targetFor(this.api, slotId)
    const detector = conductorRegistry.pick(target, 'detect')
    if (!detector) return undefined
    try { return await detector.detect!(this.context(target)) } catch (e) {
      this.api.log(`direto ${slotId}: detect falhou: ${(e as Error).message}`)
      return undefined
    }
  }

  // ---- acts ---------------------------------------------------------------------------------------

  /**
   * The person's text, typed through the engine's conductor as she would type it (no envelope). Never over her: with a draft of
   * hers in the box or her typing just now, `with-user` and nothing is typed (the face keeps the text). The delivery's window is
   * claimed while it types, so no message of the tether starts in the middle; one already being typed answers `busy`.
   * `files` are copied by the channel's rules (storeFiles: no secret, folder or file too large) into the Direto's folder and
   * typed after the text as the `anexos:` line (withFiles), the same the agents get in a channel; a refusal copies nothing,
   * and a send that does not go takes the copies back.
   */
  async send(slotId: string, text: string, files: readonly FileSource[] = []): Promise<DirectSend> {
    this.slot(slotId)
    if (typeof text !== 'string' || (text.trim() === '' && files.length === 0)) throw new DoorError('bad-request', 'text: texto obrigatório (ou files)')
    if (!this.api.slots.userFree(slotId)) return { ok: false, reason: 'with-user' }
    await this.api.slots.awake(slotId, 'direto: enviar')
    const target = targetFor(this.api, slotId)
    const conductor = conductorRegistry.pick(target, 'send')
    if (!conductor) return { ok: false, reason: 'unsupported' }
    const claim = this.api.delivery.claim(slotId, 'direto')
    let typed = false
    let copies: string[] = []
    try {
      if (!this.api.delivery.quiet(slotId, { ignoreDirty: true })) return { ok: false, reason: 'busy' }
      const stored = files.length === 0 ? { ok: true as const, files: [] } : await storeFiles(directFilesDir(this.api.home, slotId), files)
      if (!stored.ok) return { ok: false, reason: stored.error, file: stored.file }
      copies = stored.files.map(f => f.path)
      typed = true
      const r = await conductor.send!(this.context(target), withFiles(text, stored.files))
      if (r.unsent) return { ok: false, reason: 'unsent' }
      copies = []
      return { ok: true, proven: r.proven }
    } catch (e) {
      return this.refusal(slotId, 'send', e)
    } finally {
      claim.release(typed)
      // The text did not reach the agent: nobody will read the copies.
      for (const c of copies) await nodeDisk.rm(c).catch(() => undefined)
    }
  }

  /** Answers the card on the screen NOW (read again here): with none, `no-request` and nothing is typed. */
  async answer(slotId: string, choice: string): Promise<DirectAnswer> {
    this.slot(slotId)
    const c = typeof choice === 'string' ? choice.trim() : ''
    if (!NAMED_CHOICES.includes(c) && !/^[1-9][0-9]*$/.test(c)) throw new DoorError('bad-request', "choice: 'yes', 'session', 'always', 'no' ou o número da opção")
    if (!this.api.slots.userFree(slotId)) return { ok: false, reason: 'with-user' }
    const target = targetFor(this.api, slotId)
    const detector = conductorRegistry.pick(target, 'detect')
    const conductor = conductorRegistry.pick(target, 'answer')
    if (!detector || !conductor) return { ok: false, reason: 'unsupported' }
    try {
      const ctx = this.context(target, { answer: true })
      const seen = await detector.detect!(ctx)
      if (seen.state !== 'permission' && seen.state !== 'question' && seen.state !== 'dialog') return { ok: false, reason: 'no-request' }
      const r = await conductor.answer!(ctx, c)
      const option = seen.card.options.find((o) => o.id === c)
      return { ok: true, card: option?.label ?? seen.card.title, proven: r.proven }
    } catch (e) {
      return this.refusal(slotId, 'answer', e)
    }
  }

  /** A conductor's coded refusal is the answer's reason; anything else is logged and answers `conductor-failed`. */
  private refusal(slotId: string, what: string, e: unknown): { ok: false; reason: string } {
    const code = (e as { code?: unknown } | null)?.code
    if (typeof code === 'string' && code) return { ok: false, reason: code }
    this.api.log(`direto ${slotId}: ${what} falhou: ${(e as Error | null)?.message ?? String(e)}`)
    return { ok: false, reason: 'conductor-failed' }
  }

  /** The person's context (person-context.ts), logged as the Direto's. */
  private context(target: ConductorTarget, opts: { answer?: boolean } = {}): ConductorContext {
    return personContext(this.api, this.readers, target, { ...opts, logAs: 'direto' })
  }

  /**
   * The person interrupts the agent of the conversation (the chat's "Interromper"): the same act as `agents interrupt`
   * (interrupt-act.ts), never over her typing in the pane (`with-user`). Answers what happened; nothing is written to the
   * transcript by the tether (the engine notes the interrupted turn itself).
   */
  async interrupt(slotId: string): Promise<PersonInterrupted> {
    this.slot(slotId)
    return interruptAsPerson(this.api, this.readers, slotId, 'direto')
  }

  // ---- the agent's controls -----------------------------------------------------------------------

  /** What the pane's agent lets the person change (its conductor's `controls`), each with its value now; none = empty. */
  async controls(slotId: string): Promise<{ controls: DirectControl[] }> {
    this.slot(slotId)
    const target = targetFor(this.api, slotId)
    const controls = conductorRegistry.controlsOf(target)
    if (!controls) return { controls: [] }
    let now: Record<string, ControlReading | undefined> = {}
    try { now = await controls.read(this.context(target)) } catch (e) {
      this.api.log(`direto ${slotId}: ler os controles falhou: ${(e as Error).message}`)
    }
    return {
      controls: controls.list.map((c) => {
        const r = now[c.id]
        return { ...c, ...(r?.value !== undefined ? { value: r.value } : {}), ...(r?.display !== undefined ? { display: r.display } : {}) }
      }),
    }
  }

  /**
   * Sets one control of the pane's agent, as the person would in the terminal (a slash command, a key), never over her typing
   * (`with-user`) nor in the middle of a message the tether types (`busy`). A value the agent does not offer here is
   * `unavailable`; a typed command that did not go is `unsent`; any other refusal is `refused` with its code.
   */
  async control(slotId: string, id: string, value: unknown): Promise<DirectControlResult> {
    this.slot(slotId)
    const r = await this.applyControl(slotId, id, value)
    // One line per change: the slot, the control, the value asked (short JSON: a choice's value or a boolean) and the outcome.
    const asked = JSON.stringify(value) ?? String(value)
    this.api.log(`direto ${slotId}: controle ${id}=${asked.length > 40 ? `${asked.slice(0, 39)}…` : asked} -> ${r.state}${r.reason ? ` (${r.reason})` : ''}`)
    return r
  }

  private async applyControl(slotId: string, id: string, value: unknown): Promise<DirectControlResult> {
    const target = targetFor(this.api, slotId)
    const controls = conductorRegistry.controlsOf(target)
    if (!controls) return { state: 'refused', reason: 'unsupported' }
    const c = controls.list.find((x) => x.id === id)
    if (!c) return { state: 'refused', reason: 'unknown-control' }
    const ok = c.kind === 'toggle' ? typeof value === 'boolean' : typeof value === 'string' && (c.options ?? []).some((o) => o.value === value)
    if (!ok) return { state: 'refused', reason: 'bad-value' }
    if (!this.api.slots.userFree(slotId)) return { state: 'refused', reason: 'with-user' }
    await this.api.slots.awake(slotId, 'direto: controle')
    const claim = this.api.delivery.claim(slotId, 'direto')
    let typed = false
    try {
      if (!this.api.delivery.quiet(slotId, { ignoreDirty: true })) return { state: 'refused', reason: 'busy' }
      typed = true
      const r = await controls.apply(this.context(target), id, value as string | boolean)
      if (r.unsent) return { state: 'unsent', reason: r.unsent.reason }
      return { state: 'applied' }
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code
      if (code === 'unavailable') return { state: 'unavailable', reason: (e as Error).message }
      return { state: 'refused', reason: this.refusal(slotId, `controle ${id}`, e).reason }
    } finally {
      claim.release(typed)
    }
  }

  // ---- the feed -----------------------------------------------------------------------------------

  /** One more reader of the slot's Direto on this connection; the first one locates the transcript and starts the watcher. */
  async openFor(slotId: string, conn: number): Promise<{ readers: number; degraded: boolean; found: boolean }> {
    const s = this.slot(slotId)
    let d = this.open.get(slotId)
    if (!d) {
      d = { slotId, readers: new Map(), offset: 0, skipping: false, pumpAgain: false, detectAgain: false, closed: false }
      this.open.set(slotId, d)
    }
    d.readers.set(conn, (d.readers.get(conn) ?? 0) + 1)
    if (d.session === undefined || d.session !== s.binding?.sessionId) await this.relocate(d, s, false)
    else this.follow(d, s)
    this.scheduleDetect(d)
    return { readers: total(d), degraded: degradedOf(d.ref) || (!d.ref && !this.hasReader(s)), found: d.ref !== undefined }
  }

  /** One reader less; the last one closes the watcher and forgets the Direto. */
  closeFor(slotId: string, conn: number): { readers: number } {
    const d = this.open.get(slotId)
    if (!d) return { readers: 0 }
    const n = (d.readers.get(conn) ?? 0) - 1
    if (n > 0) d.readers.set(conn, n)
    else d.readers.delete(conn)
    if (d.readers.size === 0) this.drop(d)
    return { readers: total(d) }
  }

  /** A connection closed: every open of it goes. */
  connClosed(conn: number): void {
    for (const d of [...this.open.values()]) {
      if (!d.readers.delete(conn)) continue
      if (d.readers.size === 0) this.drop(d)
    }
  }

  /** The slot was forgotten: its Direto goes, readers and all. */
  slotRemoved(slotId: string): void {
    const d = this.open.get(slotId)
    if (d) this.drop(d)
  }

  /** A slot's state changed: a new binding relocates the transcript, a stop releases the watcher, the facts may change the card. */
  stateChanged(s: SlotState): void {
    const d = this.open.get(s.slotId)
    if (!d || d.closed) return
    if (s.binding?.sessionId !== d.session) { void this.relocate(d, s, true); return }
    if (!d.ref && s.binding) { void this.relocate(d, s, false); return }
    this.follow(d, s)
    const key = stateKeyOf(s)
    if (key !== d.stateKey) { d.stateKey = key; this.scheduleDetect(d) }
  }

  /** Readers alive and watchers alive (the tests prove both follow what is open, never the slots). */
  get size(): { open: number; watchers: number } {
    let watchers = 0
    for (const d of this.open.values()) if (d.watcher) watchers++
    return { open: this.open.size, watchers }
  }

  private drop(d: Direto): void {
    d.closed = true
    d.watcher?.dispose()
    d.watcher = undefined
    this.open.delete(d.slotId)
    this.readers.drop(d.slotId)
  }

  /** Finds the transcript for the slot's binding now; the feed starts at its end. `announce`: tell the face to read again. */
  private relocate(d: Direto, s: SlotState, announce: boolean): Promise<void> {
    if (d.locating) return d.locating
    const run = (async (): Promise<void> => {
      const session = s.binding?.sessionId
      const ref = await this.locate(s)
      if (d.closed || this.disposed) return
      const changed = ref?.file !== d.ref?.file || session !== d.session
      d.session = session
      d.watcher?.dispose()
      d.watcher = undefined
      d.ref = ref
      d.skipping = false
      d.carry = undefined
      d.offset = ref ? await this.sizeOf(ref.file) : 0
      if (d.closed || this.disposed) return
      const now = this.api.slots.get(d.slotId)
      if (now) this.follow(d, now)
      if (announce && changed) this.opts.emit(DIRECT_EVENT.reset, { slot: d.slotId, degraded: degradedOf(ref) })
    })().finally(() => { d.locating = undefined })
    d.locating = run
    return run
  }

  private async sizeOf(file: string): Promise<number> {
    try { return (await this.api.io.stat(file)).size } catch { return 0 }
  }

  /** The watcher exists exactly while the slot is live, its transcript is known and readable, and someone reads. */
  private follow(d: Direto, s: SlotState): void {
    const want = !d.closed && d.ref !== undefined && !degradedOf(d.ref) && slotIsLive(s)
    if (!want) { d.watcher?.dispose(); d.watcher = undefined; return }
    if (d.watcher) return
    const file = d.ref!.file
    try {
      d.watcher = this.watchFile(file, () => this.pump(d), (e) => {
        this.api.log(`direto ${d.slotId}: o vigia do transcript caiu: ${e.message}`)
        d.watcher?.dispose()
        d.watcher = undefined
      })
    } catch (e) {
      this.api.log(`direto ${d.slotId}: vigiar o transcript falhou: ${(e as Error).message}`)
      return
    }
    // What came in between locating and watching.
    this.pump(d)
  }

  /** Reads what was appended since the last offset and sends it; one read at a time, a change during it reads again. */
  pump(d: Direto): Promise<void> {
    if (d.pumping) { d.pumpAgain = true; return d.pumping }
    const run = (async (): Promise<void> => {
      do {
        d.pumpAgain = false
        const ref = d.ref
        if (!ref || d.closed || this.disposed) return
        const t = await readDirectTail(ref.file, ref.format, d.offset, { skipping: d.skipping, ...(d.carry ? { carry: d.carry } : {}) })
        if (d.closed || this.disposed || d.ref !== ref) return
        d.offset = t.offset
        d.skipping = t.skipping
        d.carry = t.reset ? undefined : t.carry
        if (t.reset) { this.opts.emit(DIRECT_EVENT.reset, { slot: d.slotId, degraded: false }); continue }
        if (t.events.length > 0) {
          this.opts.emit(DIRECT_EVENT.events, { slot: d.slotId, events: t.events })
          this.scheduleDetect(d)
        }
        // A tail cut by its budget goes on at once.
        if (t.more) d.pumpAgain = true
      } while (d.pumpAgain)
    })().finally(() => { d.pumping = undefined })
    d.pumping = run
    return run
  }

  /** Detects the card again; sends it when it changed. One detect at a time per Direto. */
  private scheduleDetect(d: Direto): void {
    if (d.detecting) { d.detectAgain = true; return }
    d.detecting = (async (): Promise<void> => {
      do {
        d.detectAgain = false
        if (d.closed || this.disposed) return
        const seen = await this.detect(d.slotId)
        if (!seen || d.closed || this.disposed) continue
        const json = JSON.stringify(seen)
        if (json === d.card) continue
        d.card = json
        this.opts.emit(DIRECT_EVENT.card, { slot: d.slotId, card: seen })
      } while (d.detectAgain)
    })().finally(() => { d.detecting = undefined })
  }

  /** Waits for the reads and detects in flight (tests). */
  async idle(): Promise<void> {
    for (;;) {
      const busy = [...this.open.values()].flatMap((d) => [d.locating, d.pumping, d.detecting].filter((p): p is Promise<void> => p !== undefined))
      if (busy.length === 0) return
      await Promise.all(busy)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const d of [...this.open.values()]) this.drop(d)
    if (!this.opts.readers) this.readers.dispose()
  }
}

/**
 * The person only: her app, or the remote portal acting for one of her devices (tetherd lets a `remote` client send only the
 * pairs of src/remoted/reach.ts, and the portal's gate checked the device's scope). No agent and no CLI reach the Direto.
 * The connection is the reader: the portal holds one open per (device, slot) on its own connection.
 */
function personOnly(ctx: ExtRequestContext): number {
  if (ctx.client !== 'app' && ctx.client !== 'remote') throw new DoorError('app-only', 'o Direto é só da pessoa (no app ou de longe)')
  return ctx.conn ?? -1
}

const argsOf = (a: unknown): Record<string, unknown> => (a && typeof a === 'object' && !Array.isArray(a) ? a as Record<string, unknown> : {})
const slotArg = (a: Record<string, unknown>): string => {
  const v = a.slot
  if (typeof v !== 'string') throw new DoorError('bad-request', 'slot: o id de um slot')
  return v
}

/** Wiring in daemon.ts: the requests, the slot events and the connections' end. */
export function registerDirect(api: DirectApi & Pick<TetherDaemon, 'requests' | 'events' | 'onSlot'>, opts: Omit<DirectOptions, 'emit'> = {}): { service: DirectService; disposables: IDisposable[] } {
  const service = new DirectService(api, { ...opts, emit: (name, payload) => api.events.emit(name, payload, { to: 'person' }) })
  const disposables: IDisposable[] = [
    api.requests.handle(DIRECT_REQUEST.read, (a, ctx) => {
      personOnly(ctx)
      const x = argsOf(a)
      const cursor = x.cursor === undefined || x.cursor === null ? null : String(x.cursor)
      const limit = typeof x.limit === 'number' && Number.isFinite(x.limit) ? x.limit : undefined
      return service.read(slotArg(x), cursor, limit)
    }),
    api.requests.handle(DIRECT_REQUEST.card, (a, ctx) => { personOnly(ctx); return service.card(slotArg(argsOf(a))) }),
    api.requests.handle(DIRECT_REQUEST.send, (a, ctx) => {
      personOnly(ctx)
      const x = argsOf(a)
      const files = parseSources(x.files)
      if (files === 'bad-request') throw new DoorError('bad-request', 'files: uma lista de { path, name? } com caminhos absolutos')
      if (files === 'too-many') return { ok: false, reason: 'too-many' }
      // Files only from the app: a device's uploads come by the portal's own folder, which the Direto does not take yet.
      if (files.length > 0 && ctx.client !== 'app') throw new DoorError('app-only', 'anexos no Direto só pelo app')
      return service.send(slotArg(x), typeof x.text === 'string' ? x.text : '', files)
    }),
    api.requests.handle(DIRECT_REQUEST.answer, (a, ctx) => {
      personOnly(ctx)
      const x = argsOf(a)
      return service.answer(slotArg(x), typeof x.choice === 'string' ? x.choice : String(x.choice ?? ''))
    }),
    // The app only: the device's Direto has no such gesture yet (no pair in src/remoted/reach.ts).
    api.requests.handle(DIRECT_REQUEST.interrupt, (a, ctx) => {
      if (ctx.client !== 'app') throw new DoorError('app-only', 'interromper pelo Direto só no app')
      return service.interrupt(slotArg(argsOf(a)))
    }),
    // The person only; no pair in src/remoted/reach.ts yet, so in practice the app.
    api.requests.handle(DIRECT_REQUEST.controls, (a, ctx) => { personOnly(ctx); return service.controls(slotArg(argsOf(a))) }),
    api.requests.handle(DIRECT_REQUEST.control, (a, ctx) => {
      personOnly(ctx)
      const x = argsOf(a)
      if (typeof x.id !== 'string' || x.id === '') throw new DoorError('bad-request', 'id: o id de um controle')
      return service.control(slotArg(x), x.id, x.value)
    }),
    api.requests.handle(DIRECT_REQUEST.open,(a, ctx) => { const conn = personOnly(ctx); return service.openFor(slotArg(argsOf(a)), conn) }),
    api.requests.handle(DIRECT_REQUEST.close, (a, ctx) => { const conn = personOnly(ctx); return service.closeFor(slotArg(argsOf(a)), conn) }),
    api.requests.onConnClosed((conn) => service.connClosed(conn)),
    api.slots.onState((s) => service.stateChanged(s)),
    api.onSlot((ev) => { if (ev.kind === 'removed') service.slotRemoved(ev.slot.slotId) }),
    toDisposable(() => service.dispose()),
  ]
  return { service, disposables }
}
