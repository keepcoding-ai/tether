// The conductors' contract (tether for agents): a conductor teaches the extension how to command one kind of content
// (a terminal, an agent CLI; later a note, a browser tab). Each conductor is an extension of its own (conductor-<id>,
// daemon only, requires for-agents) that imports this module and registers itself in `conductorRegistry`, in the mould
// of the agents' registry. With for-agents off the registry still exists and nobody reads it.
//
// The chain: every conductor says how much it wants a pane (`match`); the highest wins, and an act the winner lacks falls
// to the next one in that order. The CLI conductors answer 10 for their agent kind, the terminal 0 for every slot pane,
// so `type`, `keys` and `read` of the terminal serve every engine and a CLI conductor writes only what is its engine's.
// Daemon side only: the renderer never imports this file.
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { AgentContribution } from '../../src/agents/registry.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import type { KeyName, VerbResult } from '../../src/daemon/door/types.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { OpeningEnd, OpeningWatch } from './opening.ts'
import type { CapabilityId } from './rules.ts'

export interface ConductorTarget {
  paneId: string
  /** The pane's type in the desk map: 'terminal', 'note', 'browser.tab'... */
  type: string
  /** Only for a slot's pane. */
  slot?: SlotState
}

/** A screen as the person sees it, as text (the headless terminal of screen/). */
export interface ScreenText {
  /** The screen now: lines baseY to baseY+rows, wrapped ones (isWrapped) joined. */
  screen: string[]
  /** The scrollback: 0 to baseY. */
  history: string[]
  cols: number
  rows: number
  /** The offset read up to: the next read's `since`. */
  end: number
  /** Parallel to `screen`: the line is an input box row whose text is all faint or gray (a suggestion, not typed text). */
  ghost?: boolean[]
  /** The screen one line per row when `screen` joined wrapped rows, and its `ghost` (screen/text.ts). */
  rowText?: string[]
  rowGhost?: boolean[]
}

/** The keys a view takes by name; besides them, the single characters its screen asks for. */
export const VIEW_KEYS = ['up', 'down', 'left', 'right', 'enter', 'esc', 'tab', 'space', 'backspace'] as const
/** A key a request names for itself (`key`: one of VIEW_KEYS or a single character) and what it says the key does, in its words. */
export interface ViewKey { key: string; does: string }
/** A part of the screen as it is drawn, one string per row, for the person to answer with keys. */
export interface ScreenView { rows: string[]; keys: ViewKey[] }

/** A request on the screen. `options` is its closed list; empty when it takes keys instead (a picker, a form, a notice): see `view`. */
export interface DetectedCard {
  title: string
  text: string
  options: { id: string; label: string }[]
  /** The same request in the person's language, when the conductor knows it; the option ids are the card's. */
  said?: { title: string; text?: string; options: { id: string; label: string }[] }
  /** A turn goes on under the request: answering it does not end the turn. */
  busy?: true
  /** The request has no closed list: the person answers it with keys, seeing it as it is. */
  view?: ScreenView
  /** The agent's questions as its hook reported them, to be answered all at once with `reply`. The id and the options above stay the screen's. */
  ask?: AskedForm
  /**
   * A form or a plan whose data the conductor still waits for: `ask` may come with the screen unchanged, so read it again soon.
   * A conductor sets it for a bounded time only. It is for the reader and is no part of the request: the chat never gets it.
   */
  pending?: true
}

export interface AskedQuestion { question: string; header: string; options: { label: string; description?: string }[]; multiSelect: boolean }
/** `changes`: a plan and no questions; the id of the card's option that asks for changes, answered with one `text` (no choices). */
export interface AskedForm { id: string; questions: AskedQuestion[]; changes?: string }
/** The answer to one question: indexes of its options and, or instead, a text of the person's own. */
export interface AskedAnswer { choices: number[]; text?: string }

export type Detected =
  | { state: 'busy' | 'idle' }
  /** Neither the conversation nor a request known here. `region`: the rows that differ, when the conductor can tell them. */
  | { state: 'unknown'; region?: string[] }
  | { state: 'permission' | 'question' | 'dialog'; card: DetectedCard }

/** An act's result and whether a probe proved that act on this engine (an unproven act still runs, marked). */
export interface Proven<T> {
  value: T
  proven: boolean
  /** An act that submits text and did not: why, and whether text of the tether's was left in the pane's box (`dirty`). */
  unsent?: { reason: string; dirty: boolean }
}

/**
 * What a conductor's act (or verb) throws to answer with one of the contract's error codes: `bad-request`, `busy`,
 * `unsupported`, `not-busy`... The gate's refusal is the same type: the context's `write` and `keys` reject with code
 * `with-user` (or `not-commanded`), and a conductor lets it pass. The extension maps `code` to the verb's error; an
 * error with no `code` is a bug of the conductor and answers `conductor-failed`.
 */
export class ConductError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export interface ConductorContext {
  /** Built anew for each call of a verb: `target.slot` is the slot as it was when the verb began. */
  target: ConductorTarget
  /** The slot as it is now (the target's is a snapshot: re-read it after a wait). Undefined when the slot is gone. */
  slot(): SlotState | undefined
  /** The engine's contribution (its `typing`, its name), so a conductor never imports the agents' registry. Undefined for a shell. */
  agent: AgentContribution | undefined
  /** The screen as the person sees it. */
  screen(opts?: { since?: number }): Promise<ScreenText>
  /**
   * The only write a conductor has: through the guard (never over the person); rejects with a `ConductError` coded
   * `with-user`. Each chunk's `waitMs` waits BEFORE that chunk (the Enter's delay is on the Enter's chunk). The extension
   * turns the list into the gate's chunks (`{text}` and `{waitMs}`); the gate checks again before every chunk.
   */
  write(chunks: readonly { data: string; waitMs?: number }[]): Promise<void>
  keys(keys: readonly KeyName[], opts?: { gapMs?: number }): Promise<void>
  io: DaemonIo
  home: string
  log(msg: string): void
}

/**
 * A verb of the content's own ('type' and 'keys' of the terminal; later 'note', 'navigate'). The extension's verbs of the
 * same name (`agents type`, `agents keys`) reach it through `conductorRegistry.verbsOf`, after resolving the pane and
 * checking the ownership and the inventory (`capability`). It throws `ConductError` to answer an error.
 */
export interface ConductedVerb {
  name: string
  capability: CapabilityId
  description: string
  help: string
  input: Record<string, unknown>
  positional?: readonly string[]
  run(ctx: ConductorContext, args: Record<string, unknown>): Promise<VerbResult>
}

export interface LastAnswer { text: string; at: string; source: string; turn?: string }

/**
 * A setting of the agent the person changes from the chat (model, effort, mode, fast...): the conductor declares what its
 * agent has (`list`) and how to read and change it. `choice` picks one of `options`; `toggle` is on or off.
 * An option's `tone` says how much it weighs, and the chat colors it: `strong` (a heavier model, a higher effort) or `max`
 * (the heaviest). A toggle's `mark` is the short sign the chat's summary shows while it is on ("⚡"); without one, its label.
 */
export interface AgentControl { id: string; label: string; kind: 'choice' | 'toggle'; options?: readonly ControlOption[]; mark?: string; icon?: string }

/**
 * One value of a choice: what goes to the agent (`value`), how it reads (`label`) and, when it weighs, its `tone` (`warn`: an
 * alert). Optional, for the card: the line under the label, an icon of the app (app/renderer/icons.ts) and the intensity
 * (1..n, drawn as dots).
 */
export interface ControlOption { value: string; label: string; tone?: 'strong' | 'max' | 'warn'; description?: string; icon?: string; level?: number }

/** A control as read now: `value` (an option's value, or a boolean for a toggle) and, when the agent names it better, `display` ("Opus 5.5"). */
export interface ControlReading { value?: string | boolean; display?: string }

/**
 * What became of a change. `applied` only with proof read from the agent (its status, its own words); `asks`: the agent opened a
 * question the change waits on, left open for the person; `kept`: the agent said it stays as it was; `unconfirmed`: typed, and
 * nothing said what came of it. Absent: `proven` says it (`applied`, else `unconfirmed`). `reason` is in Portuguese.
 */
export interface ControlOutcome extends Proven<void> {
  state?: 'applied' | 'asks' | 'kept' | 'unconfirmed'
  reason?: string
  /** With `asks`: undefined while that question is on the screen; once it left, what came of the change. Types nothing. */
  follow?(ctx: ConductorContext): Promise<ControlOutcome | undefined>
}

export interface AgentControls {
  list: readonly AgentControl[]
  /** Never throws: a control whose value cannot be learned is absent (or has no `value`). */
  read(ctx: ConductorContext): Promise<Record<string, ControlReading | undefined>>
  /**
   * Sets one control to `value` (already checked against `list` by the caller). Throws `ConductError`: `unavailable` when the
   * agent does not offer that value here (or says why it cannot), `busy` with a card on the screen, the gate's `with-user`. A
   * typed command that did not go answers `unsent` (as `send`). A question the agent asks is never answered here.
   */
  apply(ctx: ConductorContext, id: string, value: string | boolean): Promise<ControlOutcome>
}

export interface Conductor {
  /** 'terminal', 'claude', 'soul', 'codex'; later 'note', 'web'. Unique. */
  id: string
  /** How much this conductor wants this pane; the highest wins; undefined = not its pane. */
  match(target: ConductorTarget): number | undefined
  /** The lines it puts in the inventory. */
  capabilities: readonly { id: CapabilityId; label: string }[]
  /** Joins the screen watch. */
  watch?: boolean
  /** Every act is optional: a missing one falls to the next conductor of the chain, or answers `unsupported`. */
  launchArgs?(req: { model?: string; effort?: string; cwd: string }): Proven<string[]>
  /**
   * Waits for the prompt of a pane just opened, answering only the first-open dialogs that are the engine's to answer. Built with
   * `untilPrompt` (opening.ts): it never gives up, and says `prompt` only when the prompt was seen, because what waits for the
   * pane is typed then.
   */
  boot?(ctx: ConductorContext, watch?: OpeningWatch): Promise<OpeningEnd>
  send?(ctx: ConductorContext, text: string): Promise<Proven<void>>
  /**
   * Sends the engine's interrupt. A conductor that can see the agent stop waits what the engine needs, rereads
   * `ctx.screen()` and answers `stopped: true`; the extension then tells the door the turn is done (`attention.signal`,
   * because the engine's own report does not come after an interrupt). `stopped: false` = sent, not confirmed.
   */
  interrupt?(ctx: ConductorContext): Promise<Proven<{ stopped: boolean }>>
  /**
   * Answers the request on the screen with one of its options. `still`: the request the person saw; a conductor that takes it calls
   * it on every reading it is about to type on and, when it says no, types nothing and throws `changed`.
   */
  answer?(ctx: ConductorContext, choice: string, still?: (seen: Detected) => boolean): Promise<Proven<void>>
  command?(ctx: ConductorContext, name: string, args?: string): Promise<Proven<void>>
  /**
   * Answers every question of `card.ask` at once (one entry per question), typing nothing in the terminal. Throws `ConductError`:
   * `changed` when that question is not the live one, `bad-request`, `unsent` when the agent did not take the answer.
   */
  reply?(ctx: ConductorContext, askId: string, answers: readonly AskedAnswer[]): Promise<Proven<void>>
  detect?(ctx: ConductorContext): Promise<Detected>
  /**
   * For a screen `detect` calls `unknown` only because the box grew with the text: whether the box holds exactly `text`, given to
   * `send` and not entered yet, with nothing else asking. Any doubt is false.
   */
  holds?(ctx: ConductorContext, text: string): Promise<boolean>
  lastAnswer?(ctx: ConductorContext): Promise<Proven<LastAnswer> | undefined>
  read?(ctx: ConductorContext, opts: { part?: string; lines?: number; since?: number }): Promise<{ text: string; meta?: Record<string, unknown> }>
  verbs?: readonly ConductedVerb[]
  /**
   * Its `unknown` is worth showing: it means a screen the conductor read and does not know, so the chat may put that screen in front
   * of the person, with keys. Without it `unknown` stays silent.
   */
  showsUnknown?: true
  /** The agent's settings the person changes from the chat. Not an act (an object): the first of the chain that has it serves. */
  controls?: AgentControls
}

/** The acts a conductor may have (each optional member that is a function). */
export type ConductorAct = 'launchArgs' | 'boot' | 'send' | 'interrupt' | 'answer' | 'command' | 'detect' | 'lastAnswer' | 'read' | 'reply'
export const CONDUCTOR_ACTS: readonly ConductorAct[] = ['launchArgs', 'boot', 'send', 'interrupt', 'answer', 'command', 'detect', 'lastAnswer', 'read', 'reply']

const CONDUCTOR_ID_RE = /^[a-z][a-z0-9-]*$/

export class ConductorRegistry {
  private readonly list: Conductor[] = []
  private readonly listeners = new Set<() => void>()

  register(c: Conductor): IDisposable {
    if (!CONDUCTOR_ID_RE.test(c.id)) throw new Error(`id de condutor inválido: ${JSON.stringify(c.id)}`)
    if (this.list.some(x => x.id === c.id)) throw new Error(`o condutor ${c.id} já está registrado`)
    this.list.push(c)
    this.changed()
    return toDisposable(() => {
      const i = this.list.indexOf(c)
      if (i < 0) return
      this.list.splice(i, 1)
      this.changed()
    })
  }

  all(): readonly Conductor[] {
    return [...this.list]
  }

  get(id: string): Conductor | undefined {
    return this.list.find(c => c.id === id)
  }

  /** The conductors that want this pane, highest `match` first; a tie keeps the registration order. A throwing `match` is out. */
  chain(target: ConductorTarget): Conductor[] {
    const scored: { c: Conductor; score: number; i: number }[] = []
    this.list.forEach((c, i) => {
      let score: number | undefined
      try { score = c.match(target) } catch { score = undefined }
      if (typeof score === 'number' && Number.isFinite(score)) scored.push({ c, score, i })
    })
    return scored.sort((a, b) => b.score - a.score || a.i - b.i).map(s => s.c)
  }

  /** Who performs `act` on this pane: the first of the chain that has it; undefined = `unsupported` (or `no-conductor`). */
  pick(target: ConductorTarget, act: ConductorAct): Conductor | undefined {
    return this.chain(target).find(c => typeof c[act] === 'function')
  }

  /** The inventory lines for this pane: every conductor of the chain's, first label wins for a shared id. */
  capabilitiesOf(target: ConductorTarget): { id: CapabilityId; label: string }[] {
    const out: { id: CapabilityId; label: string }[] = []
    for (const c of this.chain(target)) for (const cap of c.capabilities) if (!out.some(o => o.id === cap.id)) out.push({ ...cap })
    return out
  }

  /** Who declares the controls of this pane: the first of the chain with `controls`; undefined = the pane has none. */
  controlsOf(target: ConductorTarget): AgentControls | undefined {
    return this.chain(target).find(c => c.controls !== undefined)?.controls
  }

  /** The content verbs for this pane, with the conductor that runs each: the first of the chain wins for a shared name. */
  verbsOf(target: ConductorTarget): { conductor: Conductor; verb: ConductedVerb }[] {
    const out: { conductor: Conductor; verb: ConductedVerb }[] = []
    for (const c of this.chain(target)) for (const v of c.verbs ?? []) if (!out.some(o => o.verb.name === v.name)) out.push({ conductor: c, verb: v })
    return out
  }

  onDidChange(listener: () => void): IDisposable {
    this.listeners.add(listener)
    return toDisposable(() => { this.listeners.delete(listener) })
  }

  private changed(): void {
    for (const l of [...this.listeners]) {
      try { l() } catch { /* a listener's failure is its own */ }
    }
  }
}

/** The process-wide registry the conductor extensions register into and for-agents reads. */
export const conductorRegistry = new ConductorRegistry()
