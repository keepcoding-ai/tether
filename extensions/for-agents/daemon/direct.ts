// The Direto's service in tetherd (tether de bolso, step 2): a rich chat that holds the same conversation as an agent's
// terminal. The conversation is the agent's transcript on disk (src/agents/direct-log.ts reads it); the acts are the engine's
// conductor's (`send`, `answer`, `detect`), typed as the person would, never over what she is typing in the pane.
//
// Requests (the person's: her app, and the remote portal for a device that holds `direct` / `direct:write`, which reaches only
// these pairs by src/remoted/reach.ts; any other client is refused with `app-only`):
//   direct.read   { slot, cursor?, limit? }  -> { events, cursor, degraded, epoch? }   a page, newest first; `cursor` walks back;
//                                               each event's `pos` is its stable place in the file of `epoch` (direct-log.ts)
//   direct.card   { slot }                   -> DirectCard                         what the screen asks now: the conductor's `detect`,
//                                               with the question's `id`; `card.view` (a question with no closed list) or, with the
//                                               state `unknown`, `view` (a screen nobody knows): rows to be answered with keys
//   direct.send   { slot, text, files? }     -> { ok: true, proven } | { ok: false, reason, file? }   reason `with-user` keeps a draft;
//                                               `files` (the app only): copied into <home>/direct/<slot>/files/, their paths typed
//                                               after the text in the `anexos:` line, as a channel gives them (a file refused: its
//                                               FileRefusal as the reason, and `file` its name); from afar a command is
//                                               refused, `command-at-pc`, and so is any text while the agent asks, or may be
//                                               asking: `waits-at-pc`, or `left-at-pc` when it was typed with no Enter
//   direct.answer { slot, choice, id }       -> { ok: true, card, proven } | { ok: false, reason }   `no-request` with no card,
//                                               `changed` when `id` is not the question on the screen now (which is sent again),
//                                               `no-id` without one, `busy` while the last answer is still on its way, `at-pc`
//                                               from afar for what gives the agent more than this once
//   direct.keys   { slot, id, key | text }   -> { ok: true } | { ok: false, reason }   the app only: one key (VIEW_KEYS or a digit) or
//                                               a short text of one line for a question answered with keys; same refusals
//   direct.reply  { slot, ask, answers }     -> { ok: true } | { ok: false, reason }   the app only: the plan's change, or every question of `card.ask`
//                                               answered at once (`{ choices, text? }` each); nothing is typed, so her typing in the
//                                               pane does not refuse it. `changed`, `bad-request`, `unsent` or `busy`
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
//   direct.card   { slot, card }     the DirectCard changed (state, question or its rows)
//   direct.control { slot, id, value, state, reason? }   a change that waited on a question of the agent's: what came of it
//   direct.reset  { slot, degraded } the transcript changed file (new session, /clear): read the page again
//
// The feed's cost follows what is open, never the number of agents: one file watcher per OPEN Direto, alive only while the slot
// is live and a reader holds it; on growth only the new bytes are read (from the last offset). The card is detected again on
// the slot's own state changes, on the transcript's growth and on the output of that one slot (direct-screen.ts `OutputPace`: a
// timer only while output comes). The face opens first and then reads the page:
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
import { ConductError, conductorRegistry, type AgentControl, type ConductorContext, type ConductorTarget, type ControlOutcome, type ControlReading, type AskedAnswer, type Detected, type ScreenText, type ScreenView } from '../conductor-api.ts'
import { createScreenReaders, MAX_READERS, type ScreenReaders } from '../screen/index.ts'
import { answersFromAfar } from './afar-answer.ts'
import { AskIdentity, contentOf, keyInput, OutputPace, realClock, UnknownWatch, viewOfUnknown, type DirectClock } from './direct-screen.ts'
import { interruptAsPerson, type PersonInterrupted } from './interrupt-act.ts'
import { personContext, type PersonContextOptions } from './person-context.ts'
import { targetFor } from './watch.ts'
import { afarText, DIRECT_EVENT, DIRECT_REQUEST, isCommand } from '../../../src/remote/direct.ts'
import { withFiles, type FileSource } from '../../channels/attachments.ts'
import { nodeDisk, parseSources, storeFiles } from '../../channels/daemon/files.ts'

// The names are pure (src/remote/direct.ts), so the remote's reach names the same requests without loading this file.
export { DIRECT_REQUEST, DIRECT_EVENT }

export const DIRECT_MAX_LIMIT = 200
/** How often a card whose data may still come (`DetectedCard.pending`) is read again. */
export const PENDING_MS = 1000
const SLOT_ID_RE = /^[\w.:-]{1,64}$/
const NAMED_CHOICES = ['yes', 'session', 'always', 'no']
const ASK_ID_RE = /^[a-z0-9]{1,64}$/

/** The shape of `answers` (the conductor checks each against its question); undefined when it is not one. */
function answersOf(v: unknown): AskedAnswer[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > 16) return undefined
  const out: AskedAnswer[] = []
  for (const a of v as unknown[]) {
    const { choices, text } = (a && typeof a === 'object' ? a : {}) as { choices?: unknown; text?: unknown }
    if (!Array.isArray(choices) || choices.length > 64 || !choices.every((n) => typeof n === 'number') || (text !== undefined && typeof text !== 'string')) return undefined
    out.push({ choices: choices as number[], ...(text !== undefined ? { text } : {}) })
  }
  return out
}

export type DirectApi = Pick<TetherDaemon, 'slots' | 'desks' | 'delivery' | 'attention' | 'agents' | 'profiles' | 'io' | 'home' | 'log'>

export type DirectSend = { ok: true; proven: boolean } | { ok: false; reason: string; file?: string }
export type DirectAnswer = { ok: true; card: string; proven: boolean } | { ok: false; reason: string }
export type DirectKeys = { ok: true } | { ok: false; reason: string }
export type DirectReply = DirectKeys
/** What the screen asks, as the chat gets it: `id` names the question (always there with one); `view`: a screen nobody knows, as it is. */
export type DirectCard = { id?: string; view?: ScreenView } & (Exclude<Detected, { state: 'unknown' }> | { state: 'unknown' })
/** A control of the pane's agent with its value now (`display`: the agent's own name for it, "Opus 5.5"). */
export type DirectControl = AgentControl & { value?: string | boolean; display?: string }
/**
 * `applied` only with proof; `asks`: the agent's question is on the screen and the change waits on it (`direct.control` says what came
 * of it); `kept`: the agent stays as it was; `unconfirmed`: typed, and nothing said what came of it (both with a `reason` in
 * Portuguese when there is one). `unavailable`: the agent does not offer that value here (`reason` says it in Portuguese);
 * `refused`: `reason` is a code.
 */
export type DirectControlResult = { state: 'applied' | 'asks' | 'kept' | 'unconfirmed' | 'unsent' | 'refused' | 'unavailable'; reason?: string }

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
  clock?: DirectClock
  /** Where the slot's transcript is; default: the engine's adapter (`AgentAdapter.transcript`) with the slot's profile env. */
  locate?: (slot: SlotState) => Promise<TranscriptRef | undefined>
}

/** What is known of a slot's screen between two readings, from the first of the chat's until the slot goes. */
interface Screen {
  identity: AskIdentity
  unknown: UnknownWatch
  /** One reading after the other: the last one read is the last one named. */
  tail: Promise<unknown>
}

/** A reading of the screen: what goes to the chat, and what the acts check against. */
interface Reading {
  card: DirectCard
  content?: string
  /** Look again in this many ms: an unknown screen that may be shown if it stays so, or a card whose data may still come. */
  waitMs?: number
}

/** A change of a control that waits on a question of the agent's. */
interface Waiting { id: string; value: string | boolean; follow: NonNullable<ControlOutcome['follow']>; running?: boolean }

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
  /** The slot's output, heard while someone reads. */
  output?: IDisposable
  pace?: OutputPace
  /** The next look with no output (`Reading.waitMs`). */
  again?: unknown
  waiting?: Waiting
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
  private readonly clock: DirectClock
  private readonly open = new Map<string, Direto>()
  private readonly screens = new Map<string, Screen>()
  /** The slots with an answer or a key of the person's being typed now. */
  private readonly acting = new Set<string>()
  /**
   * What each live slot's own reports told of its waits in this run; no entry: nothing yet. `waited`: a wait was open during that
   * turn, and typing in the pane takes the mark away with the question still there, so only the turn's change says it is over.
   */
  private readonly told = new Map<string, { waited?: 'busy' | 'idle' }>()
  private disposed = false

  constructor(api: DirectApi, opts: DirectOptions) {
    this.api = api
    this.opts = opts
    this.watchFile = opts.watch ?? nodeWatch
    this.readers = opts.readers ?? createScreenReaders()
    this.clock = opts.clock ?? realClock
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
  async card(slotId: string): Promise<DirectCard> {
    this.slot(slotId)
    return (await this.detect(slotId))?.card ?? { state: 'unknown' }
  }

  private screenOf(slotId: string): Screen {
    let s = this.screens.get(slotId)
    if (!s) this.screens.set(slotId, s = { identity: new AskIdentity(), unknown: new UnknownWatch(), tail: Promise.resolve() })
    return s
  }

  private async detect(slotId: string): Promise<Reading | undefined> {
    try { return await this.look(slotId, {}) } catch (e) {
      this.api.log(`direto ${slotId}: detect falhou: ${(e as Error).message}`)
      return undefined
    }
  }

  /** Reads the screen and names what it asks; undefined when no conductor can read it. Rejects with what the conductor threw. */
  private look(slotId: string, opts: { answer?: boolean }): Promise<Reading | undefined> {
    const screen = this.screenOf(slotId)
    const run = screen.tail.then(async (): Promise<Reading | undefined> => {
      const target = targetFor(this.api, slotId)
      const detector = conductorRegistry.pick(target, 'detect')
      if (!detector) return undefined
      // The rows shown for an unknown screen are the ones the conductor judged.
      const ctx = this.context(target, opts)
      let shown: ScreenText | undefined
      const seen = await detector.detect!({ ...ctx, screen: async (o) => (shown = await ctx.screen(o)) })
      const now = this.clock.now()
      const verdict = detector.showsUnknown ? screen.unknown.see(now, seen, this.api.slots.get(slotId), shown) : 'no'
      const view = verdict === 'show' && shown ? viewOfUnknown(seen.state === 'unknown' ? seen.region : undefined, shown) : undefined
      const content = contentOf(seen, view)
      const id = screen.identity.see(content, now)
      let base: DirectCard = seen.state === 'unknown' ? { state: 'unknown' } : seen
      let waitMs = typeof verdict === 'object' ? verdict.waitMs : undefined
      // `pending` is for this reader: it asks for another look and never reaches the chat.
      if ('card' in seen && seen.card.pending) {
        const { pending: _, ...card } = seen.card
        base = { state: seen.state, card }
        waitMs = Math.min(waitMs ?? PENDING_MS, PENDING_MS)
      }
      return {
        card: { ...base, ...(id !== undefined ? { id } : {}), ...(view ? { view } : {}) },
        ...(content !== undefined ? { content } : {}),
        ...(waitMs !== undefined ? { waitMs } : {}),
      }
    })
    screen.tail = run.catch(() => undefined)
    return run
  }

  // ---- acts ---------------------------------------------------------------------------------------

  /**
   * The person's text, typed through the engine's conductor as she would type it (no envelope). Never over her: with a draft of
   * hers in the box or her typing just now, `with-user` and nothing is typed (the face keeps the text). The delivery's window is
   * claimed while it types, so no message of the tether starts in the middle; one already being typed answers `busy`.
   * `files` are copied by the channel's rules (storeFiles: no secret, folder or file too large) into the Direto's folder and
   * typed after the text as the `anexos:` line (withFiles), the same the agents get in a channel; a refusal copies nothing,
   * and a send that does not go takes the copies back. `afar`: from a device, whose text is never a command (`command-at-pc`), and
   * at a shell every line is one; nor may it fall on a question (`waits-at-pc`, or `left-at-pc` once typed: `asks`, `afarGate`).
   */
  async send(slotId: string, text: string, files: readonly FileSource[] = [], afar = false): Promise<DirectSend> {
    const slot = this.slot(slotId)
    if (typeof text !== 'string' || (text.trim() === '' && files.length === 0)) throw new DoorError('bad-request', 'text: texto obrigatório (ou files)')
    if (afar && (slot.kind === 'shell' || isCommand(text))) return { ok: false, reason: 'command-at-pc' }
    if (!this.api.slots.userFree(slotId)) return { ok: false, reason: 'with-user' }
    if (afar && this.mayWait(slotId)) return { ok: false, reason: 'waits-at-pc' }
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
      if (afar && await this.asks(target)) return { ok: false, reason: 'waits-at-pc' }
      typed = true
      const whole = withFiles(text, stored.files)
      const r = await conductor.send!(this.context(target, afar ? { before: this.afarGate(target, whole) } : {}), whole)
      if (r.unsent) return { ok: false, reason: 'unsent' }
      copies = []
      this.held(slotId)
      return { ok: true, proven: r.proven }
    } catch (e) {
      return this.refusal(slotId, 'send', e)
    } finally {
      claim.release(typed)
      // The text did not reach the agent: nobody will read the copies.
      for (const c of copies) await nodeDisk.rm(c).catch(() => undefined)
    }
  }

  /**
   * Whether the pane asks something now, or may: what a text from afar must not fall on. A conductor that reads the cards says it
   * by the screen, and only `idle` and `busy` are free: `unknown` may be a card it cannot parse.
   * `typed`: the text already in the box, not entered; an `unknown` that is only the box grown with exactly it is free (`holds`).
   */
  private async asks(target: ConductorTarget, typed?: string): Promise<boolean> {
    const reader = conductorRegistry.pick(target, 'answer')
    if (!reader) return this.mayWait(target.paneId)
    const state = (await reader.detect?.(this.context(target)))?.state
    if (state === 'unknown' && typed !== undefined) return !(await reader.holds?.(this.context(target), typed))
    return state !== 'idle' && state !== 'busy'
  }

  /**
   * The same look before each write of a text from afar, the Enter above all: a card may open between the two. What was typed by
   * then stays in the box and is said (`left-at-pc`): with a card up, or a screen nobody knows, any key that would clear it
   * could be an answer.
   */
  private afarGate(target: ConductorTarget, text: string): (data: string) => Promise<void> {
    let wrote = false
    return async (data) => {
      if (await this.asks(target, wrote ? text : undefined)) throw new ConductError(wrote ? 'left-at-pc' : 'waits-at-pc', 'o agente espera, ou pode esperar, uma resposta na tela dele; nada mais foi digitado')
      if (/[^\x00-\x1f\x7f]/.test(data)) wrote = true
    }
  }

  /**
   * Whether an engine whose cards no conductor reads may be waiting (never the others: `asks` looks at their screen). Only its own
   * reports tell a wait, so one that reports none (its turn is guessed from the screen), or reported nothing in this run, may be.
   */
  private mayWait(slotId: string): boolean {
    const s = this.slot(slotId)
    if (conductorRegistry.pick(targetFor(this.api, slotId), 'answer')) return false
    if (this.api.agents.get(s.kind)?.attention.idle !== false) return true
    this.hear(s)
    const told = this.told.get(slotId)
    return told === undefined || told.waited !== undefined
  }

  /** Keeps what a slot's state tells of its waits (`told`). */
  private hear(s: SlotState): void {
    if (!slotIsLive(s) || s.restarting) { this.told.delete(s.slotId); return }
    const turn = s.turn === 'busy' ? 'busy' : 'idle'
    const told = this.told.get(s.slotId)
    // A wait rerouted to the pane's owner shows only in `attentionFor`.
    if ((s.attention ?? s.attentionFor?.value) === 'waiting') this.told.set(s.slotId, { waited: turn })
    else if (told ? told.waited !== undefined && told.waited !== turn : turn === 'busy') this.told.set(s.slotId, {})
  }

  /**
   * Answers the question `id` with one of its options. The screen is read again right before: with no question there it is
   * `no-request`, with another one `changed`, and nothing is typed; the conductor checks once more on the reading it types on.
   * `afar`: from a device, which gives an agent nothing beyond this once (`at-pc`, afar-answer.ts).
   */
  async answer(slotId: string, choice: string, id?: string, afar = false): Promise<DirectAnswer> {
    this.slot(slotId)
    const c = typeof choice === 'string' ? choice.trim() : ''
    if (!NAMED_CHOICES.includes(c) && !/^[1-9][0-9]*$/.test(c)) throw new DoorError('bad-request', "choice: 'yes', 'session', 'always', 'no' ou o número da opção")
    return this.act<Extract<DirectAnswer, { ok: true }>>(slotId, 'answer', id, async (seen, target) => {
      const conductor = conductorRegistry.pick(target, 'answer')
      if (!conductor) return { ok: false, reason: 'unsupported' }
      if (!('card' in seen.card)) return { ok: false, reason: 'no-request' }
      const { card } = seen.card
      if (afar && !answersFromAfar(seen.card, c)) return { ok: false, reason: 'at-pc' }
      const r = await conductor.answer!(this.context(target, { answer: true }), c, (now) => contentOf(now) === seen.content)
      this.screenOf(slotId).identity.answered(this.clock.now())
      this.held(slotId)
      return { ok: true, card: card.options.find((o) => o.id === c)?.label ?? card.title, proven: r.proven }
    })
  }

  /**
   * One key, or a short text, for the question `id` that is answered with keys (a view). The same rule as `answer`: on another
   * screen nothing is typed. What is typed is never logged: a field may take a secret.
   */
  async keys(slotId: string, id: string | undefined, key: unknown, text: unknown): Promise<DirectKeys> {
    this.slot(slotId)
    const input = keyInput(key, text)
    if (!input) throw new DoorError('bad-request', 'key: uma tecla da lista ou um dígito; ou text: um texto curto de uma linha')
    return this.act<{ ok: true }>(slotId, 'keys', id, async (seen, target) => {
      if (!(seen.card.view ?? ('card' in seen.card ? seen.card.card.view : undefined))) return { ok: false, reason: 'unsupported' }
      const ctx = this.context(target, { answer: true })
      if ('text' in input) await ctx.write([{ data: input.text }])
      else if (input.key === 'space') await ctx.write([{ data: ' ' }])
      else await ctx.keys([input.key])
      // Inside the net's own screen the next one must follow at once; only a known panel's key starts the wait.
      if (!seen.card.view) this.held(slotId)
      return { ok: true }
    })
  }

  /**
   * The answers to all of the agent's questions (`card.ask`), handed to its hook: nothing is typed, so the person typing in
   * the pane does not refuse it. What she answered is never logged.
   */
  async reply(slotId: string, ask: unknown, answers: unknown): Promise<DirectReply> {
    this.slot(slotId)
    const list = answersOf(answers)
    if (typeof ask !== 'string' || !ASK_ID_RE.test(ask)) throw new DoorError('bad-request', 'ask: o id das perguntas')
    if (!list) throw new DoorError('bad-request', 'answers: uma resposta { choices, text? } por pergunta')
    if (this.acting.has(slotId)) return { ok: false, reason: 'busy' }
    this.acting.add(slotId)
    try {
      const target = targetFor(this.api, slotId)
      const conductor = conductorRegistry.pick(target, 'reply')
      if (!conductor) return { ok: false, reason: 'unsupported' }
      await conductor.reply!(this.context(target), ask, list)
      this.screenOf(slotId).identity.answered(this.clock.now())
      this.held(slotId)
      return { ok: true }
    } catch (e) {
      const r = this.refusal(slotId, 'reply', e)
      if (r.reason === 'changed') { const now = await this.detect(slotId); if (now) this.tell(slotId, now.card) }
      return r
    } finally {
      this.acting.delete(slotId)
    }
  }

  /** An act on the question `id`: never over the person, one at a time, and only with that question on the screen as read now. */
  private async act<T extends { ok: true }>(slotId: string, what: string, id: string | undefined, run: (seen: Reading, target: ConductorTarget) => Promise<T | { ok: false; reason: string }>): Promise<T | { ok: false; reason: string }> {
    if (id === undefined || id === '') return { ok: false, reason: 'no-id' }
    if (!this.api.slots.userFree(slotId)) return { ok: false, reason: 'with-user' }
    if (this.acting.has(slotId)) return { ok: false, reason: 'busy' }
    this.acting.add(slotId)
    try {
      const target = targetFor(this.api, slotId)
      const seen = await this.look(slotId, { answer: true })
      if (!seen) return { ok: false, reason: 'unsupported' }
      if (seen.card.id !== id) {
        this.tell(slotId, seen.card)
        return { ok: false, reason: seen.card.id === undefined ? 'no-request' : 'changed' }
      }
      if (this.screenOf(slotId).identity.settling) return { ok: false, reason: 'busy' }
      return await run(seen, target)
    } catch (e) {
      const r = this.refusal(slotId, what, e)
      // The screen changed under the conductor: the chat gets the one there now.
      if (r.reason === 'changed' || r.reason === 'no-request') { const now = await this.detect(slotId); if (now) this.tell(slotId, now.card) }
      return r
    } finally {
      this.acting.delete(slotId)
    }
  }

  /** What the person submitted was typed: an unknown screen waits before it is shown, and is looked at again when the wait ends. */
  private held(slotId: string): void {
    this.screenOf(slotId).unknown.hold(this.clock.now())
    const d = this.open.get(slotId)
    if (d) this.scheduleDetect(d)
  }

  /** Sends the question on the screen again, whatever was sent before. */
  private tell(slotId: string, card: DirectCard): void {
    const d = this.open.get(slotId)
    if (d) d.card = JSON.stringify(card)
    this.opts.emit(DIRECT_EVENT.card, { slot: slotId, card })
  }

  /** A conductor's coded refusal is the answer's reason; anything else is logged and answers `conductor-failed`. */
  private refusal(slotId: string, what: string, e: unknown): { ok: false; reason: string } {
    const code = (e as { code?: unknown } | null)?.code
    if (typeof code === 'string' && code) return { ok: false, reason: code }
    this.api.log(`direto ${slotId}: ${what} falhou: ${(e as Error | null)?.message ?? String(e)}`)
    return { ok: false, reason: 'conductor-failed' }
  }

  /** The person's context (person-context.ts), logged as the Direto's. */
  private context(target: ConductorTarget, opts: Pick<PersonContextOptions, 'answer' | 'before'> = {}): ConductorContext {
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
   * `unavailable`; a typed command that did not go is `unsent`; any other refusal is `refused` with its code. `contextOf`: the hands
   * that type, for one that is not the person (an owner's go through the gate, in its name).
   */
  async control(slotId: string, id: string, value: unknown, contextOf: (target: ConductorTarget) => ConductorContext = (t) => this.context(t)): Promise<DirectControlResult> {
    this.slot(slotId)
    const r = await this.applyControl(slotId, id, value, contextOf)
    // One line per change: the slot, the control, the value asked (short JSON: a choice's value or a boolean) and the outcome.
    const asked = JSON.stringify(value) ?? String(value)
    this.api.log(`direto ${slotId}: controle ${id}=${asked.length > 40 ? `${asked.slice(0, 39)}…` : asked} -> ${r.state}${r.reason ? ` (${r.reason})` : ''}`)
    return r
  }

  private async applyControl(slotId: string, id: string, value: unknown, contextOf: (target: ConductorTarget) => ConductorContext): Promise<DirectControlResult> {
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
      const r = await controls.apply(contextOf(target), id, value as string | boolean)
      if (r.unsent) return { state: 'unsent', reason: r.unsent.reason }
      this.held(slotId)
      return this.outcome(slotId, id, value as string | boolean, r)
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code
      if (code === 'unavailable') return { state: 'unavailable', reason: (e as Error).message }
      return { state: 'refused', reason: this.refusal(slotId, `controle ${id}`, e).reason }
    } finally {
      claim.release(typed)
    }
  }

  /** A change's result for the chat; one that waits on a question is followed while someone reads the slot's Direto. */
  private outcome(slotId: string, id: string, value: string | boolean, r: ControlOutcome): DirectControlResult {
    const state = r.state ?? (r.proven ? 'applied' : 'unconfirmed')
    const d = this.open.get(slotId)
    if (d) {
      if (state === 'asks' && r.follow) d.waiting = { id, value, follow: r.follow }
      else if (d.waiting?.id === id) d.waiting = undefined
      if (state === 'asks') this.scheduleDetect(d)
    }
    return { state, ...(r.reason ? { reason: r.reason } : {}) }
  }

  /** Asks the conductor what came of the change that waits; it says nothing while its question is still on the screen. */
  private async followUp(d: Direto): Promise<void> {
    const w = d.waiting
    if (!w || w.running) return
    w.running = true
    let r: ControlOutcome | undefined
    try { r = await w.follow(this.context(targetFor(this.api, d.slotId))) } catch (e) {
      this.api.log(`direto ${d.slotId}: seguir o controle ${w.id} falhou: ${(e as Error).message}`)
      r = { value: undefined, proven: false }
    } finally { w.running = false }
    if (!r || d.waiting !== w || d.closed || this.disposed) return
    d.waiting = undefined
    const told = this.outcome(d.slotId, w.id, w.value, r)
    this.api.log(`direto ${d.slotId}: controle ${w.id} depois da pergunta -> ${told.state}${told.reason ? ` (${told.reason})` : ''}`)
    this.opts.emit(DIRECT_EVENT.control, { slot: d.slotId, id: w.id, value: w.value, ...told })
  }

  // ---- the feed -----------------------------------------------------------------------------------

  /** One more reader of the slot's Direto on this connection; the first one locates the transcript and starts the watcher. */
  async openFor(slotId: string, conn: number): Promise<{ readers: number; degraded: boolean; found: boolean }> {
    const s = this.slot(slotId)
    let d = this.open.get(slotId)
    if (!d) {
      d = { slotId, readers: new Map(), offset: 0, skipping: false, pumpAgain: false, detectAgain: false, closed: false }
      this.open.set(slotId, d)
      this.listen(d)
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
    this.screens.delete(slotId)
    this.told.delete(slotId)
  }

  /** A slot's state changed: a new binding relocates the transcript, a stop releases the watcher, the facts may change the card. */
  stateChanged(s: SlotState): void {
    this.hear(s)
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

  /** Hears the output of the Direto's slot: one subscription however many read it. */
  private listen(d: Direto): void {
    const pace = new OutputPace(this.clock, () => this.scheduleDetect(d), () => this.readers.since(d.slotId) === undefined && this.readers.size >= MAX_READERS)
    d.pace = pace
    d.output = this.api.slots.onOutput(d.slotId, () => pace.output())
  }

  private drop(d: Direto): void {
    d.closed = true
    d.output?.dispose()
    d.pace?.dispose()
    if (d.again !== undefined) this.clock.clear(d.again)
    d.again = undefined
    d.waiting = undefined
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
        this.lookAgain(d, seen.waitMs)
        if (JSON.stringify(seen.card) !== d.card) this.tell(d.slotId, seen.card)
        if (d.waiting) void this.followUp(d)
      } while (d.detectAgain)
    })().finally(() => { d.detecting = undefined })
  }

  /** One more look at a screen that may say nothing more (`Reading.waitMs`): the only timer with no output, and only one. */
  private lookAgain(d: Direto, waitMs: number | undefined): void {
    if (d.again !== undefined) this.clock.clear(d.again)
    d.again = waitMs === undefined ? undefined : this.clock.set(() => { d.again = undefined; this.scheduleDetect(d) }, waitMs)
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
      const afar = ctx.client === 'remote'
      const text = typeof x.text === 'string' ? x.text : ''
      return service.send(slotArg(x), afar ? afarText(text) : text, files, afar)
    }),
    api.requests.handle(DIRECT_REQUEST.answer, (a, ctx) => {
      personOnly(ctx)
      const x = argsOf(a)
      return service.answer(slotArg(x), typeof x.choice === 'string' ? x.choice : String(x.choice ?? ''), typeof x.id === 'string' ? x.id : undefined, ctx.client === 'remote')
    }),
    api.requests.handle(DIRECT_REQUEST.keys, (a, ctx) => {
      if (ctx.client !== 'app') throw new DoorError('app-only', 'teclas pelo Direto só no app')
      const x = argsOf(a)
      return service.keys(slotArg(x), typeof x.id === 'string' ? x.id : undefined, x.key, x.text)
    }),
    api.requests.handle(DIRECT_REQUEST.reply, (a, ctx) => {
      personOnly(ctx)
      const x = argsOf(a)
      return service.reply(slotArg(x), x.ask, x.answers)
    }),
    api.requests.handle(DIRECT_REQUEST.interrupt, (a, ctx) => {
      personOnly(ctx)
      return service.interrupt(slotArg(argsOf(a)))
    }),
    api.requests.handle(DIRECT_REQUEST.controls, (a, ctx) => { personOnly(ctx); return service.controls(slotArg(argsOf(a))) }),
    api.requests.handle(DIRECT_REQUEST.control, (a, ctx) => {
      personOnly(ctx)
      const x = argsOf(a)
      if (typeof x.id !== 'string' || x.id === '') throw new DoorError('bad-request', 'id: o id de um controle')
      return service.control(slotArg(x), x.id, x.value)
    }),
    api.requests.handle(DIRECT_REQUEST.open, (a, ctx) => { const conn = personOnly(ctx); return service.openFor(slotArg(argsOf(a)), conn) }),
    api.requests.handle(DIRECT_REQUEST.close, (a, ctx) => { const conn = personOnly(ctx); return service.closeFor(slotArg(argsOf(a)), conn) }),
    api.requests.onConnClosed((conn) => service.connClosed(conn)),
    api.slots.onState((s) => service.stateChanged(s)),
    api.onSlot((ev) => { if (ev.kind === 'removed') service.slotRemoved(ev.slot.slotId) }),
    toDisposable(() => service.dispose()),
  ]
  return { service, disposables }
}
