// A conversation of two (the Direto: the person and one agent), as its owner gives it to the channel's view: no DOM, no TetherUi.
// The for-agents extension gives one on the PC (over the daemon's `direct.*`), the remote web client one on the phone (over the
// portal's lines); pair-host.ts makes of them a ChannelHost, and the channel's view is the screen of both.

import type { FileSource } from '../attachments.ts'
import type { ChatWords } from './host.ts'

export interface PairDisposable { dispose(): void }

/** A line of the conversation. */
export interface PairLine {
  /** Stable and ascending in the conversation, NOT dense (the transcript's place: offset × 1024 + n): the view's `seq`. */
  pos: number
  /** The transcript's id (kept for the tests). */
  id: string
  who: 'me' | 'them' | 'activity'
  text: string
  at?: string
  /** An activity's longer text (the row's title). */
  detail?: string
  /** The other one asks the person something (the transcript's `ask`): the line is "para você". */
  ask?: true
  /** An activity that is a tool's call worth opening (a change to a file, a command): drawn as a block (pair-tools.ts), not as a row. */
  tool?: PairTool
  /** Not shown for now: the card draws the same thing (pair-card.ts). The same `pos` comes again without it when it does not. */
  covered?: true
}

/** A change to a file, as rows; `everywhere`: made wherever the passage is, `cut`: rows were left out. */
export interface PairDiff { path: string; rows: ReadonlyArray<{ op: ' ' | '-' | '+'; text: string }>; added: number; removed: number; everywhere?: true; cut?: true }
/** `icon`: a name of the app's icons. `refused`: the person said no; `stopped`: the turn ended before it answered. */
export interface PairTool { icon: string; state: 'running' | 'done' | 'failed' | 'refused' | 'stopped'; result?: string; diff?: PairDiff }

export interface PairPage {
  lines: PairLine[]
  /** Older lines exist. */
  more: boolean
  /** The identity of what was read (another session, a /clear): a page of another epoch replaces what the view holds. */
  epoch?: string
}

/**
 * What the other one asks. `id` names the question (the answer gives it back, so it never falls on another one); `options` is its
 * closed list. `view`: it is answered with keys, seeing the rows of the other one's screen as they are (a picker, a form, a screen
 * nobody knows); `keys` are the ones that screen names, with what it says they do.
 */
export interface PairCard { id: string; kind: string; title: string; text?: string; options: Array<{ id: string; label: string }>; view?: PairView; /** The `view` is a screen nobody knows (the safety net), not a known panel. */ net?: boolean; /** The agent's questions as data, to be answered all at once with `reply`; where `reply` exists they take the screen's place. */ ask?: PairAsk; /** `text` is markdown (a plan): drawn as a speech is, in the interface's font. */ markdown?: true; /** The change it asks to make, drawn in the text's place. */ diff?: PairDiff }
export interface PairQuestion { question: string; header: string; options: Array<{ label: string; description?: string }>; multiSelect: boolean }
/** `id` names the whole set of questions: it holds while the screen's `id` changes (the person moving between its tabs). */
/**
 * `changes`: no questions but a plan to approve; the id of the option that asks for changes, whose place the card gives to a
 * field: `reply` takes one answer of no choices and that `text`. `refuse`: no questions either, and the options stay: the field
 * comes after them, for a refusal in the person's words (answered the same way).
 */
export interface PairAsk { id: string; questions: PairQuestion[]; changes?: string; refuse?: true }
/** The answer to one question: indexes of its options and, or instead, a text of the person's own. */
export interface PairAnswer { choices: number[]; text?: string }
export interface PairView { rows: string[]; keys: Array<{ key: string; does: string }> }
/** A key by name (`up`, `down`, `left`, `right`, `enter`, `esc`, `tab`, `space`, `backspace`, or a digit), or a short text of one line. */
export type PairKeys = { key: string } | { text: string }

/**
 * One of the agent's settings the person changes from the conversation (its model, effort, mode, fast mode), as the agent
 * declares it (the daemon's `direct.controls`): a choice among `options`, or a toggle. `value`: what holds now (absent: not
 * known); `display`: how the value reads when the option's own label would not say it ("Opus 5.5"). An option's `tone`
 * colors it (`strong` green, `max` red; `warn` marks an alert: its icon turns yellow), `description` is the line under its
 * label, `icon` (a name of the app's icons) or `level` (1..n, drawn as filled dots out of the highest one) goes before it. A
 * toggle's `mark` is its sign in the summary while it is on ("⚡"), its `icon` the one beside its switch.
 */
export interface PairControl {
  id: string
  label: string
  kind: 'choice' | 'toggle'
  options?: Array<{ value: string; label: string; tone?: 'strong' | 'max' | 'warn'; description?: string; icon?: string; level?: number }>
  mark?: string
  icon?: string
  value?: string | boolean
  display?: string
}

/**
 * What setting a control answers: `applied` (with proof), `asks` (the other one's question is on the screen and the change waits on
 * it), `kept` (it stays as it was), `unconfirmed` (nothing said what came of it), or `unsent`, `refused`, `unavailable`; with
 * the `reason` when there is one.
 */
export interface PairControlResult { state: string; reason?: string }
/** What came of a change that waited on a question. */
export interface PairControlChange extends PairControlResult { id: string }

export interface PairControls {
  /** The settings the agent declares now; empty: it declares none (nothing is drawn). */
  read(): Promise<PairControl[]>
  set(id: string, value: string | boolean): Promise<PairControlResult>
  /** After a `set` that answered `asks`: the end of it. Absent: the owner does not tell. */
  onChange?(listener: (change: PairControlChange) => void): PairDisposable
  /** What `read` gives is another thing now (the agent, or its owner, changed it): it is read again. Absent: only the lines say so. */
  onDidChange?(listener: () => void): PairDisposable
}

/**
 * The places the view leaves for the owner of the conversation. The elements are the owner's: it makes them once and changes what
 * is in them; `sub` and `blank` are read again when it says `onDidChange`.
 */
export interface PairPlaces {
  /** After the name in the header. */
  sub?(): string | undefined
  /** Buttons of the header, before the search. */
  readonly actions?: HTMLElement
  /** The conversation while it has no line (nothing said yet, opening, failed); undefined: the view's own words. */
  blank?(): HTMLElement | undefined
  /** Over the strip of who is at work. */
  readonly above?: HTMLElement
  /** Beside the conversation, under the header, as a room has its members; its owner shows it, hides it and gives it its width. */
  readonly side?: HTMLElement
  /** The right end of the line under the box, whose left is the settings' (`controls`). */
  readonly facts?: HTMLElement
  onDidChange(listener: () => void): PairDisposable
}

export interface PairSource {
  /** The view's channel id (`direct:<slot>`): its kept place, its draft and its sent history go by it. */
  readonly id: string
  /**
   * The other one: the id its colour, name and "pensando" go by. `apart`: it is no agent of a pane, so its name leads nowhere and its
   * engine's icon is its whole mark.
   */
  readonly other: { id: string; name(): string; apart?: true }
  /** Opens the conversation (the reader at the other end); `degraded`: it cannot be read here. */
  open(): Promise<{ degraded?: boolean }>
  newest(limit: number): Promise<PairPage>
  before(pos: number, limit: number): Promise<PairPage>
  /**
   * Rejects with an Error whose message is the refusal in words (the box keeps the text). `files`: what the box attached (only
   * where the host attaches, pairHost's `attach`); the other one gets their paths after the text.
   */
  say(text: string, files?: readonly FileSource[]): Promise<void>
  /** New lines, or lines that grew (the same `pos` again: it replaces). */
  onLines(listener: (lines: PairLine[]) => void): PairDisposable
  /** The conversation started over (another session, /clear, the connection back): what is held goes, the page is read again. */
  onReset(listener: (degraded: boolean) => void): PairDisposable
  /**
   * A card waiting for the person (a permission, a question). Absent: never. Both acts take the id of the card she answered and
   * give the words of a refusal. `keys` absent: a question answered with keys is only shown here.
   */
  readonly card?: {
    now(): PairCard | undefined
    onDidChange(listener: () => void): PairDisposable
    answer(choice: string, id: string): Promise<string | undefined>
    keys?(input: PairKeys, id: string): Promise<string | undefined>
    /** Answers every question of `ask` at once (one entry each), with its `id`; absent: the card is drawn as the screen has it. */
    reply?(answers: PairAnswer[], askId: string): Promise<string | undefined>
    /** The person would rather talk about the questions of `ask` than answer them; absent: the form does not offer it. */
    talk?(askId: string): Promise<string | undefined>
  }
  /** A way out of the conversation ("Ver terminal"). */
  readonly back?: { label: string; run(): void }
  /** Whether the other one works now, when the source knows it (the phone); absent: the host's own busy state (the PC). */
  readonly thinking?: { is(): boolean; onDidChange(listener: () => void): PairDisposable; /** What it does now ("rodando um comando"); absent or undefined: "está pensando". */ words?(): string | undefined }
  /** The commands the other one takes as `/name` in a speech, with what each does: the "/" list completes them. Absent or empty: no list. */
  commands?(): ReadonlyArray<{ name: string; hint: string }>
  /** What the owner of the conversation draws around it. Absent: the view alone. */
  readonly places?: PairPlaces
  /**
   * Stops the other one's turn (the engine's interrupt, as the person asked): what happened, `stopped`/`sent`, or `not-busy` or
   * `refused` with the `reason`. Absent: the conversation offers no "Interromper" (the phone).
   */
  interrupt?(): Promise<{ state: string; reason?: string }>
  /** The agent's settings by the box (model, effort, mode). Absent: no strip (the phone, a channel). */
  readonly controls?: PairControls
  /** The words of the degraded state. */
  readonly degradedText?: string
  /** The conversation's own words where a channel's would be wrong (loading, start, empty, failed, each speech's time). Absent: a channel's. */
  readonly words?: ChatWords
  /** Closes the conversation (the reader at the other end). */
  close(): void
}
