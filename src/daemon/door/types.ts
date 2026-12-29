// The agent door (porta do agente): the core services the daemon extensions consume to drive slots, ask for panes, expose
// verbs, deliver messages, reroute attention and keep per-object data. Types only; the live services sit behind
// DoorHost (host.ts), which in a satellite (CLI, Electron main) and before a slice turns a service on rejects every act
// with `door-unavailable` while registrations still work.
import type { AskAnswer, AskWireItem } from '../../../app/shared/ask-rules.ts'
import type { AnswerImage } from '../../../app/shared/functions.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Placement } from '../../core/desk-affinity.ts'
import type { DeskMap, DeskMapDesk, ObjectKind, ScreenRead, SlotHold, SlotKind, SlotState } from '../protocol.ts'
import type { Identity, User, UserType } from '../users/identity.ts'

export type { DeskMap, DeskMapDesk, ObjectKind, ScreenRead, SlotHold }
export type { Identity, User, UserType }

// ---- 1. slots --------------------------------------------------------------------------------

export interface SlotCreate {
  /** 'claude' | 'soul' | 'codex' | 'shell' | an extension's agent. */
  kind: SlotKind
  cwd: string
  profileId?: string
  args?: string[]
  name?: string
  /** The extensions' options of the slot (core/slot-ext.ts), validated by the server like the pipe's `create`. */
  ext?: unknown
  /** The desk (layout desk id) the pane should be born in. Becomes SlotMeta.paneRequest. Absent: a session with no pane, as today. */
  desk?: string
  /**
   * Default true. The process starts at once even when `desk` is a hibernated desk: only the pane sleeps there (the owner
   * needs the work running). No start is ever deferred to the desk's wake.
   */
  start?: boolean
  /** Who asked, for the trace: the agent slot the extension acts for. Goes to SlotMeta.createdBy. */
  onBehalfOf?: string
}

/** Named keys; the core maps them to bytes (pure table in door/keys.ts). Anything else goes through `write`. */
export type KeyName =
  | 'enter' | 'esc' | 'tab' | 'shift+tab' | 'backspace' | 'up' | 'down' | 'left' | 'right'
  | 'ctrl+c' | 'ctrl+d' | 'ctrl+u' | 'ctrl+e' | 'paste-start' | 'paste-end'

export interface DoorSlots {
  create(input: SlotCreate): Promise<SlotState>
  /** Raw bytes into the PTY. Rejects `door-no-pty` when the slot has no live process and none is coming. Counts as AGENT typing. */
  write(slotId: string, data: string, opts?: { answer?: boolean }): Promise<void>
  /** Named keys, in order, `gapMs` apart (default 0). `answer: true` declares them the answer to a permission card (activity, never a draft). */
  keys(slotId: string, keys: readonly KeyName[], opts?: { gapMs?: number; answer?: boolean }): Promise<void>
  /** Reads the screen without attaching and without resizing. `since`: an offset a previous read returned. */
  readScreen(slotId: string, opts?: { since?: number }): ScreenRead
  start(slotId: string, choice?: 'resume' | 'new'): Promise<SlotState>
  stop(slotId: string): Promise<SlotState>
  /**
   * Puts the slot back to sleep without the app: the same stop as the app's hibernation (`asleep`) or suspension (`suspended`),
   * the intent on disk before the kill; the app, when open, follows the intent into its layout (slot-want.ts). A stopped slot
   * only gets the intent. Refused: `with-user` (the person is typing in it), `not-agent` (a shell), `no-suspend` (`suspended`
   * of a pane the person marked "Não suspender"; hibernation stays allowed), `unknown-slot`.
   */
  sleep(slotId: string, want: 'suspended' | 'asleep'): Promise<SlotState>
  restart(slotId: string): Promise<SlotState>
  /** Stops and removes the slot and its pane (today's `forget`). */
  forget(slotId: string): Promise<void>
  rename(slotId: string, name: string): Promise<SlotState>
  /**
   * Rewrites the extensions' options of a slot (SlotMeta.ext): each extension named in `ext` has its options replaced, the others
   * stay. Validated by `parseSlotExt` (`bad-request`). The meta is on disk and the state is sent before the reply; a running
   * process is untouched (the launch middlewares read `ext` at the next start).
   */
  setExt(slotId: string, ext: unknown): Promise<SlotState>
  get(slotId: string): SlotState | undefined
  list(): SlotState[]
  /** Every change of a slot's state (the same SlotState the clients get): turn, attention, status. */
  onState(listener: (slot: SlotState) => void): IDisposable
  /** The pane is in an agent's hands; `undefined` gives it back to the user. Persisted in the slot's meta. */
  setHeld(slotId: string, held: SlotHold | undefined): Promise<void>
  /**
   * The person's first typing into a held pane, once per held period: a terminal answer (a chunk that starts with ESC) or
   * the agent's own writes do not count, a pane with no `held` never fires, and each `setHeld` arms it again.
   */
  onUserTyped(listener: (slotId: string) => void): IDisposable
  /**
   * No draft of the person's in the input box and USER_QUIET_MS of the person's silence (the delivery's interlock, read as
   * it is now, for the person alone: an agent's writes through the door do not count here, though the delivery waits for them).
   */
  userFree(slotId: string): boolean
  /** When (ms epoch) the person last typed into the slot; undefined when she never did. The agent's own keys do not count. */
  userTypedAt(slotId: string): number | undefined
  /** When (ms epoch) the slot's screen last received output bytes, always tracked; 0 if it never painted, undefined if the slot does not exist. */
  paintedAt(slotId: string): number | undefined
  /**
   * Output reached the screen of this one slot (every chunk, with no data: read the screen when it matters). Called in the middle of
   * the slot's output, so the listener only takes note and leaves. Costs nothing while nobody listens; ends with the slot too.
   */
  onOutput(slotId: string, listener: () => void): IDisposable
  /**
   * Before an act on the slot: when the app suspended its pane (an idle agent stopped to save resources), it is resumed and
   * this resolves once the agent is up ('running'), or the start settles without it, or a long timeout passes; then with the
   * slot's state. A slot that is not suspended resolves at once (a starting one once it runs). `why` goes to the log.
   */
  awake(slotId: string, why: string): Promise<SlotState | undefined>
}

// ---- 2. desks --------------------------------------------------------------------------------

/** What the extension that gives desks to agents tells the core, so the placement rule can ask it. */
export interface DoorAgentDesks {
  /** The desks the slot commands: those given to it as a live owner (and, later, those of the efforts it owns). */
  commands(slotId: string): string[]
  /** The last desk the slot opened something in, if it is still remembered. */
  lastUsed(slotId: string): string | undefined
  /** The slot made a pane be born in the desk. */
  opened(slotId: string, deskId: string): void
  /** Whether the desk lets an agent open and close panes in it. */
  mayOpen(deskId: string): boolean
  /**
   * Whether the agent may act now on a pane that is not its own (the pipe's guard, asker-guard.ts): it commands the pane, the
   * hand is not with the person and, for `open-close`, that capability is on. Absent: agents act on their own panes only.
   */
  actOn?(slotId: string, paneId: string, act: 'use' | 'open-close'): 'ok' | 'not-commanded' | 'with-user' | 'off'
  /** The desk's live owner, an agent's slot or a being's id. Absent: no being reaches any desk (reach.ts). One lookup: asked once per desk listed. */
  ownerOf?(deskId: string): string | undefined
  /** The agent that commands the pane while the hand is not with the person, or the one whose typing is reaching it now: what is typed in it may be that agent's. */
  commanderOf?(paneId: string): string | undefined
}

export interface DoorDesks {
  /** The last map the app sent (from disk when the app is closed). `undefined` before the first one. */
  map(): DeskMap | undefined
  deskOf(paneId: string): DeskMapDesk | undefined
  /** The desk on the app's screen, as the last map said; `undefined` before one that says it. */
  onScreen(): string | undefined
  /** A desk or a pane came, went, moved to another desk or changed its state or name. Not when only a title, a file, a colour or the layout inside a desk changed. */
  onDidChange(listener: (map: DeskMap) => void): IDisposable
  /** Asks for a terminal pane for an existing slot (`create` with `desk` does this itself). */
  requestPane(slotId: string, deskId: string): Promise<void>
  /**
   * The one answer to "in which desk is born what this agent opens": the affinity rule (`core/desk-affinity`) fed with the desks
   * the agent commands, the desk of its own pane, the last desk it opened something in, the desk on the screen and the map.
   * `pointed` is a desk id the caller chose on purpose. `undefined` only when there is no ordinary desk at all.
   */
  placeForAgent(slotId: string, pointed?: string): Placement
  /** The desk named by `ref` (id, or a name only one desk has); a `DoorError` (`bad-request`) when there is none or several, listing the ids. */
  pointed(ref: string): DeskMapDesk
  /** A pane was born in the desk by the agent: remembered as the agent's `lastUsed`. */
  agentOpened(slotId: string, deskId: string): void
  /** Something was opened in the desk where the pane was born (`deskId` absent: only the overall habit): folder and launch profile are remembered. Never throws. */
  noteHabit(deskId: string | undefined, what: { folder?: string; profileId?: string }): void
  /** The habits of the desk (`deskId` absent: its part is empty) and the overall ones (`core/desk-habits` is the rule that reads them). Empty when unreadable; never throws. */
  habitsOf(deskId?: string): Promise<{ desk: { folders: string[]; profiles: string[]; note?: { id: 'project' | 'home' | 'other'; folder?: string } }; global: { folders: string[]; profiles: string[]; note?: { id: 'project' | 'home' | 'other'; folder?: string } } }>
  /** Registers what the agent extension knows about desks (see `DoorAgentDesks`). One at a time. */
  useAgentDesks(provider: DoorAgentDesks): IDisposable
  /** Resolves once <home>/desks.json was read (at once in a satellite); `map()` before it may be undefined. */
  readonly ready: Promise<void>
}

// ---- 3. verbs --------------------------------------------------------------------------------

export interface VerbCaller {
  /** The caller's slot; for a being (an agent living outside the tether), its id (`being-…`, see `being`). */
  slotId: string
  /** For a being, a synthetic state (no slot, no process, no folder): only its id and its name mean anything. */
  state: SlotState
  /** The way the call came in. */
  via: 'mcp' | 'cli'
  /** Identity proven by the slot's key (TETHER_SLOT_KEY). Always true over 'mcp'. */
  proven: boolean
  /** Present only when the caller is a being. The verb then runs in its scope: the door shows it only what the being reaches. */
  being?: { id: string; name: string }
}

export interface VerbResult {
  /** The text the agent reads (tool) or the CLI prints. */
  text: string
  /** Structured, for `--json` on the CLI and `structuredContent` on the tool. */
  data?: unknown
  /** A picture for the agent, on the tool and on the function; a verb gives none to a call by the CLI. */
  image?: AnswerImage
  isError?: boolean
}

export interface VerbContribution<A = Record<string, unknown>> {
  /** The extension's namespace, lowercase: 'agents', 'channel'. One per extension, unique across extensions. */
  ns: string
  /** 'send', 'list', 'read-screen'. */
  name: string
  /** For the agent (English, like the Browser's tools). */
  description: string
  /** For `tether help` (Portuguese). */
  help: string
  /** JSON Schema of `args` (an object): the tool's inputSchema and the source of the CLI's flags. */
  input: Record<string, unknown>
  /** JSON Schema of `data`. Only a tool that declares it gets `structuredContent`; without it the data goes as JSON text in `content`. */
  outputSchema?: Record<string, unknown>
  /** The text already carries everything an agent needs; the MCP door omits the data block. An outputSchema still wins (structuredContent is kept). The CLI `--json` is unaffected. */
  textComplete?: boolean
  /** On the CLI, which properties are positional, in order: `tether agents send <slot> <text>`. */
  positional?: readonly string[]
  /** Where it shows. Default: both. */
  exits?: readonly ('mcp' | 'cli')[]
  /**
   * Offered to beings too (over MCP): `true`, to every one, and then the verb itself answers what the being does not reach as what
   * does not exist; `'total'`, only to one with the person's power. For the others the verb does not exist: neither listed nor callable.
   */
  beings?: true | 'total'
  /**
   * What the act does beyond the caller's own panes, in one sentence for the agent (the same warning a command has): shown in the
   * search and in `describe`. A being that runs the verb leaves one line in tetherd's log: its name, the verb, and the target.
   */
  houseEffect?: string
  /** The arguments that name what the act is on (an issue, a channel, a pane): all that the log line says of the input. */
  houseTargets?: readonly string[]
  run(caller: VerbCaller, args: A): Promise<VerbResult> | VerbResult
}

export interface DoorVerbs {
  register(verb: VerbContribution): IDisposable
  /**
   * A paragraph for the `instructions` of the `tether` MCP server, under the extension's header. `summary` is the extension's
   * one-line entry (at most 200 chars: what it is for and the skill or tool to read); the client cuts the whole text at a fixed
   * size, so the summaries always arrive and the paragraphs only while they fit.
   */
  instructions(text: string, summary?: string): IDisposable
}

/** The MCP server the core serves per slot for the door, and the env var that carries its bearer key. */
export const DOOR_MCP_SERVER = 'tether'
export const ENV_DOOR_MCP_KEY = 'TETHER_MCP_KEY'
/** The per-launch key that proves a CLI call inherited the slot's environment. */
export const ENV_SLOT_KEY = 'TETHER_SLOT_KEY'

// ---- 4. delivery -----------------------------------------------------------------------------

export type DeliveryKind = 'message' | 'request' | 'notice'
export type DeliveryRole = 'user' | 'moderator' | 'owner' | 'member' | 'system'

export interface DeliveryMessage {
  kind: DeliveryKind
  /** The room (channel), when there is one. Short name, no spaces. */
  room?: string
  /** Who spoke: the shown name and the stable id (an agent's slotId, or 'user'). */
  from: { name: string; id: string; role: DeliveryRole }
  body: string
  /** To answer an earlier message. */
  inReplyTo?: string
  /** The names the message is addressed to (an address, not a secret: everyone in the room still hears it). */
  to?: readonly string[]
  /** The message's own id in its room, the same for every addressee (unlike the delivery id, one per addressee). */
  ref?: string
  /**
   * Reactions to the addressee's own lines that ride on this delivery (`38 ❓ codex · revisor; 36 ✅ Ana`), written by the
   * extension, never by who wrote the body: the `reactions` attribute inside, a part of the header when typed.
   */
  reactions?: string
  /**
   * The speech came from a device of the person (the pipe's client is `remote`), written by the extension from the record,
   * never by who wrote the body: the `from_afar="true"` attribute inside, `de longe` in the header when typed.
   */
  fromAfar?: boolean
  /**
   * A poll, written by the extension from its record, never by who wrote the body. On a `request` (the poll asked of the
   * addressee): `poll` is its type, `options` the numbered options, `closes` the deadline. On the result `notice` (to its
   * author): `poll` is the poll's ref, `closedBy` why it closed, `tally` the counts. Inside, the attributes `poll`, `options`,
   * `closes`, `closed_by`, `tally`; typed, parts of the header.
   */
  poll?: DeliveryPoll
  /**
   * A gap in what the addressee heard of the room (`10:42 a 11:05`, local hours): it was out of the conversation then and gets
   * nothing of it. Written by the extension from its record, never by who wrote the body: the `gap` attribute inside, `fora
   * <gap>` in the header when typed.
   */
  gap?: string
  /**
   * Said in a reserved conversation of the room: only the person and some agents hear it. Written by the extension from its record,
   * never by who wrote the body: the `reserved` attribute inside, `reservada` in the header when typed.
   */
  reserved?: boolean
  /**
   * A line the person shared with this agent (it was outside its windows): her name. Written by the extension, never by who wrote
   * the body: the `shared_by` attribute inside, `compartilhada por <name>` in the header when typed.
   */
  sharedBy?: string
  /**
   * What the addressee keeps for itself in the room, one line of flat JSON (at most PROPS_MAX characters), as it was when the
   * message was handed over. Written by the extension from its record, never by who wrote the body: the `props` attribute inside,
   * `props <json>` in the header when typed.
   */
  props?: string
  /**
   * What the message is about and how to open it. Written by the extension or the core, never taken from the body or from who wrote
   * it. Only a being's event carries it: the channel meta and the typed text of a pane do not.
   */
  about?: DeliveryAbout
}

/** What a message is about: `kind` is the word the reach is taught with (`pane`, `desk`, `channel`, `issue`, `board`) or the thing's own. */
export interface DeliveryAbout {
  kind: string
  id: string
  /** The verb that opens it, with the arguments complete. */
  open?: { ns: string; verb: string; args: Record<string, unknown> }
}

export interface DeliveryPoll {
  poll: string
  options?: string
  closes?: string
  closedBy?: string
  tally?: string
}

export type DeliveryState =
  | 'inside'   // delivered inside (the engine's channel)
  | 'typed'    // typed into the terminal
  | 'queued'   // waiting
  | 'dropped'  // the slot was forgotten before delivery

export interface DeliveryReceipt {
  id: string
  slotId: string
  state: DeliveryState
  at: string
  /**
   * `typed` only: the text was typed and not submitted (the person typed in between, or the engine's typist saw the Enter not
   * taken); the text stays in the box.
   */
  unsent?: true
}

/** One write of a typist: `waitMs` waits BEFORE the data (the Enter's delay is on the Enter's chunk). */
export interface TypistChunk { data: string; waitMs?: number }

/** What the terminal path hands a typist for one delivery. */
export interface TypistContext {
  readonly slotId: string
  /**
   * The only write a typist has, through the delivery's interlocks. Before the first byte of the delivery the terminal path's
   * conditions are checked again (held, alive, running, idle, not `waiting`, the user free, settled); before every chunk after
   * it, the pane still held, the process alive and the user silent since the first byte. A failed check writes nothing more
   * of this delivery, ever: it resolves `false` and every later call resolves `false` at once. `true`: all chunks written.
   */
  write(chunks: readonly TypistChunk[]): Promise<boolean>
  log(msg: string): void
}

/**
 * How one engine types and submits a delivery's text in its terminal, in place of its `typing`: a typist may
 * look at the screen and press Enter again until the engine took the text. `'unsent'`: the text may sit in the box, not
 * submitted (the receipt says `unsent`). A typist that wrote nothing leaves the item queued, whatever it answers or throws.
 */
export interface Typist {
  type(ctx: TypistContext, text: string): Promise<'sent' | 'unsent'>
}

export interface DoorDelivery {
  /** Turns delivery on for this extension: from then on the `tether` server is offered to agents even with no tool. */
  enable(): IDisposable
  /**
   * The typist of an engine (`SlotMeta.agent`: 'codex', 'soul'...) for the terminal path. One per engine: a later one replaces
   * it, and disposing removes only the one in place. None: the engine's `typing` (as before this seam).
   */
  useTypist(agent: string, typist: Typist): IDisposable
  /**
   * Never rejects for lack of a path: answers 'queued' and delivers when it can. `until` (ISO): a queued delivery still waiting
   * at that time is `dropped` instead of delivered late (a restart keeps it, on disk). A slot in a polite pause (`SlotPort.paused`)
   * receives nothing: the delivery waits in its queue, in order, until the pause lets go of the slot. `pausePass`: the pause's own
   * notice, which goes inside even then; honored only for the `pause` extension, ignored for any other.
   */
  deliver(slotId: string, msg: DeliveryMessage, opts?: { paths?: readonly ('inside' | 'terminal')[]; until?: string; pausePass?: boolean }): Promise<DeliveryReceipt>
  /** What waits for a slot (this extension's). */
  pending(slotId: string): DeliveryReceipt[]
  /** Takes out of the queue what still waits. */
  cancel(id: string): boolean
  onDidDeliver(listener: (r: DeliveryReceipt) => void): IDisposable
  /** A being's event connection ended and no other took its place. */
  onDidDisconnect(listener: (beingId: string) => void): IDisposable
  /** How a slot receives now. */
  pathOf(slotId: string): 'inside' | 'terminal' | 'wait'
  /** The route a slot has, ignoring the interlock (busy, draft, settle): `pathOf` is the instant, `routeOf` is the road. */
  routeOf(slotId: string): 'inside' | 'terminal' | 'wait'
  /** Since when the tether's pause holds the slot (ISO): what it is sent waits, kept, until the person resumes. Undefined: not held. */
  pausedSince?(slotId: string): string | undefined
  /**
   * The slot's client has the tether's MCP tools: its MCP stream is open now or opened once in this daemon's life (sticky; a
   * client that has the tools but does not wake on a channel message, like Codex, counts). False means "not known", not "none":
   * a client that never opened its stream, or one the daemon has not seen since it started.
   */
  hasTools(slotId: string): boolean
  /**
   * Pure: the delivery leaves the slot's input box alone now. True only when no extension's item waits for the slot, none is
   * being typed, the last terminal delivery settled (DOOR_SETTLE_MS), and no `unsent` text of the tether's sits in the box
   * (cleared when the turn goes busy or the person types there). Another typist of the tether waits for it.
   */
  quiet(slotId: string, opts?: { ignoreDirty?: boolean }): boolean
  /** Whether `unsent` text of the tether's is known to sit in the slot's box (what `quiet` counts, unless `ignoreDirty`). */
  boxDirty(slotId: string): boolean
  /** A typist outside the delivery (a command) left text of the tether's in the box (`dirty`), or cleared it (`false`). */
  markDirty(slotId: string, dirty?: boolean): void
  /**
   * Reserves the slot's turn window for a typist of this extension (a command it will type itself): while the claim holds,
   * no delivery STARTS on the slot by any path (inside or terminal, busy turn or not; the queue keeps its order), and the
   * slot counts as claimed for the ronda (`DoorSeams.claimed`). A delivery already past its first byte finishes. The queue
   * stops counting against `quiet` (the claimer is the one that may type); typing, settle and unsent text still count.
   * `release(true)`: the claimer typed, so the slot settles (DOOR_SETTLE_MS) before anything else starts; `release(false)`:
   * nothing was typed. Idempotent; disposing the extension releases (false) what it still holds.
   */
  claim(slotId: string, why: string): DeliveryClaim
}

/** A reservation of a slot's window (DoorDelivery.claim). */
export interface DeliveryClaim {
  release(typed: boolean): void
}

// ---- 5. rerouted attention -------------------------------------------------------------------

export interface DoorAttention {
  /** `slotId`'s attention goes to `to` (another slot), not to the person. One route per slot; calling again replaces. Persisted in the meta. */
  route(slotId: string, to: string): Promise<void>
  unroute(slotId: string): Promise<void>
  routeOf(slotId: string): string | undefined
  /** The recipient saw it: clears the rerouted attention (the owner's `seen`). */
  seen(slotId: string): void
  /**
   * A conductor tells the core what the engine did not: `waiting` (a permission card on the screen) or `done` (the turn
   * ended, e.g. after an interrupt). The same core path as the engines' own reports; a route, if any, applies as usual.
   */
  signal(slotId: string, kind: 'waiting' | 'done'): void
}

// ---- the person -----------------------------------------------------------------------------

/** A question to the person as an extension asks it in-process: the card's item without its id, kind and slot. */
export type PersonQuestion = Pick<AskWireItem, 'title' | 'body' | 'options' | 'defaultOption' | 'actions' | 'advanced'>

/** The person: the core's corner card (src/daemon/ask.ts), for an extension that asks on behalf of an agent, and the decisions that are hers alone. */
export interface DoorPerson {
  /**
   * Asks the person on behalf of `slotId` (the card draws that agent's identity) and resolves with what she did. Nothing is
   * delivered to the agent's channel: the caller tells the agent. The question never expires; the caller bounds its own wait.
   * Only `answered` may grant something. `replied` is her own `text` instead of a choice: grant nothing and give the agent the text.
   * Rejects when the door has no queue (a satellite, a door without `ask`) or the agent already has too many items open.
   */
  ask(slotId: string, question: PersonQuestion): Promise<AskAnswer>
  /**
   * A question only the person can answer is on her screen now (the app's, e.g. installing an extension): who can act on this
   * machine for an agent (the mouse, the keys, a control pressed by any other way) refuses every act while it is true.
   */
  deciding(): boolean
  /**
   * One is opening: `deciding()` is true already, and the question shows only after `settle` resolves, so it resolves when no
   * act this extension started is under way. Over the core's deadline (DECISION_SETTLE_MS), or rejecting, there is no question.
   */
  onDeciding(settle: () => void | Promise<void>): IDisposable
}

// ---- 7. per-object data ----------------------------------------------------------------------

/** On the daemon: TetherDaemon.objects. Each extension sees only its own space. */
export interface DoorObjects {
  /** Resolves once <home>/objects was read (at once in a satellite); `get`/`entries` before it may answer empty. */
  readonly ready: Promise<void>
  get<T>(kind: ObjectKind, id: string, key: string): T | undefined
  /** `undefined` deletes the key. Any JSON. Written to <home>/objects/<ext>.json (temp + rename). */
  set(kind: ObjectKind, id: string, key: string, value: unknown): Promise<void>
  /** Every object of a kind that has the key: [id, value]. */
  entries<T>(kind: ObjectKind, key: string): [string, T][]
  onDidChange(listener: (e: { kind: ObjectKind; id: string; key: string; value: unknown }) => void): IDisposable
  /** An object ceased to exist (the pane was forgotten, the desk closed): its data was deleted. */
  onDidDrop(listener: (e: { kind: ObjectKind; id: string; data: Record<string, unknown> }) => void): IDisposable
}

// ---- reach -----------------------------------------------------------------------------------

export interface ReachTarget {
  /**
   * The core's: 'pane' and 'desk'; 'desks' with the id 'all' (it reaches and commands every desk and pane there is, whoever owns
   * them); 'house' with the id 'house' (the tether itself). An extension teaches its own.
   */
  kind: string
  id: string
}

/** Whether the being reaches the thing `id` of the kind; false for an id that does not exist. */
export type ReachResolver = (beingId: string, id: string) => boolean

/** What a being reaches. In a being's call `slots`, `desks` and `objects` already hide what it does not. */
export interface DoorReach {
  /** Teaches a kind of the extension's own. One resolver per kind. */
  teach(kind: string, resolver: ReachResolver): IDisposable
  /** False for an unknown kind or id: answer it exactly as what does not exist, same code and same words. */
  sees(beingId: string, target: ReachTarget): boolean
  /** The being whose call this code runs in; undefined in any other call. */
  current(): string | undefined
  /** The name a registered being has; undefined for an id that is none. */
  nameOf?(beingId: string): string | undefined
  /** Runs `fn` with the whole tether in sight, for work that is not the being's to see (e.g. handing what it said to every member of a room). */
  outside<T>(fn: () => T): T
}

// ---- 8. extension requests and events (the pipe between an extension's two halves) -----------

/** The agent that acts through a command of the app: a being, or the agent of a pane (then `id` is its slot). */
export interface ActAuthor { id: string; name: string; being?: true }

/** Who asked, as the handler sees it: the asking client's kind from its hello ('app' | 'cli' | 'test' | 'remote'). */
export interface ExtRequestContext {
  client: string | undefined
  /** The asking connection's number in this tetherd: what answers only the connection that asked keys on. */
  conn?: number
  /**
   * An agent is doing it, by a command it ran in the person's app: what the act records and tells carries this name. Whether the
   * act is allowed is still decided as for `client`. Set by tetherd from the call under way, never by what the app says.
   */
  by?: ActAuthor
}

/** The answer of `ext-request`: any JSON (it goes back as the reply's `result`); `undefined` sends no `result`. */
export type ExtRequestHandler<A = unknown> = (args: A, ctx: ExtRequestContext) => unknown | Promise<unknown>

export interface DoorRequests {
  /**
   * Answers the pipe's `{ t: 'ext-request', ext, name, args }` for this extension (`ext` is set by the core: one extension
   * never answers for another). One handler per name per extension: a repeated name throws. A handler that throws becomes
   * the request's error (a DoorError keeps its code, anything else is `bad-request`); the daemon carries on.
   */
  handle<A = unknown>(name: string, handler: ExtRequestHandler<A>): IDisposable
  /**
   * The connection numbered as `ExtRequestContext.conn` closed: for what an extension keeps per connection. A listener that
   * throws is logged and never stops the others. Disposed with the extension.
   */
  onConnClosed(listener: (conn: number) => void): IDisposable
}

/** Who an extension event goes to: `person` = the app and the remote portal only. */
export interface DoorEmitOptions { to?: 'person' }

export interface DoorEvents {
  /**
   * Sends `{ t: 'ext-event', ext, name, payload }` to every client of the pipe, `ext` set by the core. Fire-and-forget: a
   * no-op in a satellite and after the extension was disposed. `payload`: any JSON. `opts.to: 'person'`: only the clients the
   * person uses (`app` and `remote`), never a `cli` or `test` connection (what was said in a channel is hers, not every pipe's).
   */
  emit(name: string, payload?: unknown, opts?: DoorEmitOptions): void
}

// ---- 9. users ---------------------------------------------------------------------------------

/**
 * Who is in the tether: the person, the registered beings and the agents of the panes, in one shape. Synchronous, memory only.
 * In a being's call, only the person, the being itself and what it reaches.
 */
export interface DoorUsers {
  /** By the address the tether delivers to: `user` for the person, a being's id, an agent's slot id. */
  get(seat: string): User | undefined
  /** By the id of the identity, whatever its case. */
  byId(id: string): User | undefined
  list(): User[]
  /** Whether the being of this seat is connected now. Undefined for who is not a being, or is not there for who asks. */
  online(seat: string): boolean | undefined
}

/** What one daemon extension gets of the door (spread into TetherDaemon). */
export interface DoorApi {
  slots: DoorSlots
  desks: DoorDesks
  verbs: DoorVerbs
  delivery: DoorDelivery
  attention: DoorAttention
  objects: DoorObjects
  requests: DoorRequests
  events: DoorEvents
  person: DoorPerson
  reach: DoorReach
  /** For the tether's own extensions: outside the versioned API. */
  users: DoorUsers
}
