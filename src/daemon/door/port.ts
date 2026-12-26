// The seam between tetherd's server (server.ts) and the agent door (door/*). The server hands the door a SlotPort (the slot
// operations it owns, the same methods the pipe's requests run) and calls the door's hooks (DoorSeams) at fixed points.
// Door code never reaches into server.ts beyond these two interfaces.
import type { AgentContribution } from '../../agents/registry.ts'
import type { LaunchPlan } from '../../agents/types.ts'
import type { SlotMeta } from '../../core/event.ts'
import type { RondaChannelAgent } from '../ronda-channel.ts'
import type { DeskMap, ErrorCode, Event, Reply, ScreenRead, SlotKind, SlotState } from '../protocol.ts'
import type { PaneAct, PaneVerdict } from '../asker-guard.ts'
import type { FunctionRegistry } from '../functions/registry.ts'
import type { DeliveryClaim } from './types.ts'

/** A refusal from door code; the server answers it with its own code (an unknown error is `bad-request`). */
export class DoorError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'DoorError'
    this.code = code
  }
}

/** The refusal of every act of a door service that is not live (a satellite, or a slice not built yet). */
export function doorUnavailable(what: string): DoorError {
  return new DoorError('door-unavailable', `a porta do agente não está disponível neste processo (${what})`)
}

/** Who typed: the person through the pipe (`input`/`typed`), or an agent through the door (slots.write/keys, delivery). */
export type InputOrigin = 'user' | 'agent'

/** What the writer declares about its input: `answer` = the answer to a permission card (`agents answer`), not text for the box. */
export interface InputMark { answer?: boolean }

/** The `create` the pipe runs, plus the door's meta fields, written before the reply (and before any launch). */
export interface SlotCreateInput {
  kind: SlotKind
  cwd: string
  name?: string
  args?: string[]
  start?: boolean
  profileId?: string
  /** With `profileId`: args that replace the profile's for this slot only (SlotMeta.launchArgs). */
  launchArgs?: string[]
  /** The extensions' options of the slot (core/slot-ext.ts), validated by the server. */
  ext?: unknown
  meta?: Pick<SlotMeta, 'createdBy' | 'paneRequest' | 'held' | 'attentionTo'>
}

/** The server's slot operations, as the door uses them. Unknown ids throw `unknown-slot`, like the pipe. */
export interface SlotPort {
  /** The daemon's home: where door services keep their own files. */
  readonly home: string
  create(input: SlotCreateInput): Promise<SlotState>
  start(slotId: string, choice?: 'resume' | 'new'): Promise<SlotState>
  stop(slotId: string): Promise<SlotState>
  /** The stop with an intent (the pipe's `stop` with `why: 'hibernate' | 'suspend'`): `want` on disk before the kill. */
  sleep(slotId: string, want: 'suspended' | 'asleep'): Promise<SlotState>
  restart(slotId: string): Promise<SlotState>
  forget(slotId: string): Promise<void>
  rename(slotId: string, name: string): Promise<SlotState>
  /** Bytes into the PTY (held while a launch brings it) and into the slot's attention. Throws `door-no-pty` when no process is or will be there. */
  write(slotId: string, data: string, origin: InputOrigin, mark?: InputMark): void
  /** The ring and the PTY size, without attaching or resizing. */
  readScreen(slotId: string, since?: number): ScreenRead
  stateOf(slotId: string): SlotState | undefined
  /** When (ms epoch) the slot's screen last received output bytes; 0 if it never painted, undefined if the slot does not exist. */
  paintedAt(slotId: string): number | undefined
  list(): SlotState[]
  /** Spawned and not exited. */
  isAlive(slotId: string): boolean
  /** The slot's live meta (mutate it, then `saveMeta`); undefined for an unknown slot. */
  meta(slotId: string): SlotMeta | undefined
  /** The being with whose power, the person's, the slot acts now (asker-guard.ts); undefined: it has only its own. A few lookups. */
  actingBeing?(slotId: string): string | undefined
  /** Writes the slot's meta as it is in memory and waits until it is on disk. */
  saveMeta(slotId: string): Promise<void>
  /** The slot's attention was seen: clears the core's `done`/`waiting` (what the pipe's `seen` does) and sends the state. */
  seen(slotId: string): void
  /** A conductor's `waiting`/`done` for the slot: the core attention takes it as an engine report would, and the state is sent. */
  signal(slotId: string, kind: 'waiting' | 'done'): void
  /** Sends the slot's state to every client (and to the `stateChanged` hook). */
  broadcastState(slotId: string): void
  /** An event to every client (the door's `desks` and `object`); with `kinds`, only to the clients whose hello said one of them. */
  broadcast(event: Event, kinds?: readonly string[]): void
  /**
   * The slot is held by a polite pause: no delivery reaches it until the pause lets go (then `DoorSeams.pauseReleased`). Asked
   * at every delivery, so it is cheap (no scan of the slots, no disk). Absent: never paused.
   */
  paused?(slotId: string): boolean
  /** When the pause that holds the slot began (ISO; the batch's start); undefined when no pause holds it. Cheap, as `paused`. */
  pausedSince?(slotId: string): string | undefined
}

/** What a door request handler sees of the client that asked. */
export interface DoorRequestContext {
  /** From the hello: 'app' | 'cli' | 'test' | 'remote'. */
  client: string | undefined
  /** The asking connection's number in this tetherd (absent outside the pipe). */
  conn?: number
  /** An event to the asking connection alone, for as long as it lives (absent outside the pipe). */
  send?(event: Event): void
  /** The being whose power, the person's, the connection acts with, and the pane that acts. Absent: whoever `client` is. */
  as?: { id: string; pane: string }
}

/** The `ok` reply's fields, without `t` and `id` (the server adds them). */
export type DoorReplyBody = Omit<Extract<Reply, { t: 'ok' }>, 't' | 'id'>
export type DoorRequestHandler = (req: { t: string; id: number } & Record<string, unknown>, ctx: DoorRequestContext) => DoorReplyBody | Promise<DoorReplyBody>

/** A launch's grant of the door: the plan to spawn, and how to take back what was granted if the launch is cancelled. */
export interface LaunchGrant {
  plan: LaunchPlan
  /** The door's `tether` channel went into the plan (its start dialog may show: the daemon watches to confirm it). */
  channel?: boolean
  revoke(): void
}

/** The launch as the door hook sees it, after the ronda's offer. */
export interface LaunchContext {
  meta: SlotMeta
  /** The agent's contribution; undefined for a shell or an unregistered agent. */
  agent: AgentContribution | undefined
  /** How the ronda's channel was offered to this agent (the daemon's `channelOf`, which tests override); undefined when it takes none. */
  channel: RondaChannelAgent | undefined
  /** The ronda's channel went into this plan. */
  rondaOffered: boolean
}

/** The hooks the server calls. Every one of them is a no-op (or the identity) while no door service is on. */
export interface DoorSeams {
  /** What an agent can find and run (functions/registry.ts): tetherd declares its own there. Absent: this door offers none. */
  readonly functions?: FunctionRegistry
  /** Gets the server's port once, at construction. */
  attach(port: SlotPort): void
  /** `default` of the server's request switch: a handler for request types the core does not know. */
  requestHandler(t: string): DoorRequestHandler | undefined
  /** The end of `stateOf`: may edit the state being built (e.g. reroute `attention` into `attentionFor`). */
  decorate(meta: SlotMeta, state: SlotState): void
  /** The origin-desk meta a slot born now records (`originDesk` when the desk is known, else `originPending`). */
  originFor(deskId: string | undefined): Pick<SlotMeta, 'originDesk' | 'originPending'>
  /** A pipe connection closed (the number `ExtRequestContext.conn` carried): the extensions' listeners hear it. */
  connClosed(conn: number): void
  /**
   * A notice of the tether's own to the slot's agent, by the delivery (an idle agent is reached; one not up yet gets it from its
   * queue). Undefined: this slot has no such way, nothing was sent. `cancel` takes it back while it waits.
   */
  tellSlot?(slotId: string, text: string): Promise<{ cancel(): void } | undefined>
  /** A slot's state went to the clients. */
  stateChanged(state: SlotState): void
  /** Output reached the slot's screen (no data: who cares reads the screen). Absent: nobody can listen. */
  output?(slotId: string): void
  /** Keystrokes reached the slot, with who typed them. */
  input(slotId: string, data: string, origin: InputOrigin, mark?: InputMark): void
  /** After the ronda's offer in `launch`: the door may add to the plan. A promise is awaited; a plain value is not. */
  prepareLaunch(plan: LaunchPlan, ctx: LaunchContext): LaunchGrant | Promise<LaunchGrant>
  /** The slot's process ended (`paneExit`). */
  exited(slotId: string): void
  /** tetherd starts closing, before the slots stop: what the door owes its agents goes out (best effort, awaited). */
  closing?(): Promise<void>
  /** The boot adopted these agents, alive since the previous tetherd: what the door gave them works again. Never rejects. */
  adopted?(slotIds: readonly string[]): Promise<void>
  /** An adopted agent was left without the MCP server `server` (`true`), or got it back (`false`). */
  mcpLost?(slotId: string, server: string, lost: boolean): void
  /** The slot was forgotten (`forget`), before its files go; a promise is awaited before the reply. */
  forgotten(slotId: string): void | Promise<void>
  /** Resumes the slot when the app suspended its pane (door/suspend.ts); false when it is not suspended. */
  resumeSuspended?(slotId: string, why: string): boolean
  /**
   * The pipe's `create` from the CLI: where the pane goes. `ref` (id or name) is the desk pointed at, a `DoorError` when it is
   * unknown, ambiguous or a system desk; without it `auto` asks the affinity rule. `undefined`: no desk (the pane is born as before).
   * Absent: a pointed desk is taken as asked. `opened` runs once the pane is born.
   */
  /** A pane was born in `deskId` (the desk it was asked into): its folder and profile are remembered as that desk's habit and the overall one. */
  noteHabit?(deskId: string, what: { folder?: string; profileId?: string }): void
  deskRequest?(ref: string | undefined, asker?: { slotId: string; key?: string }, auto?: boolean, agent?: string): { paneRequest: { deskId: string }; opened?: () => void } | undefined
  /** Resolves once the keys of the panes a previous tetherd launched, the owners and the desks were read, so `proves` and `commanderOf` answer for them. */
  keysReady?(): Promise<void>
  /** The key is the one of the slot's current run. Absent: nobody proves anything. */
  proves?(slotId: string, key: string | undefined): boolean
  /** Whether agent `slotId` may act on another pane, as the extension that gives panes to agents says. Absent, or no such extension: it may not. */
  actOn?(slotId: string, paneId: string, act: PaneAct): PaneVerdict
  /** The agent that commands the pane and has the hand on it now. */
  commanderOf?(paneId: string): string | undefined
  /** A typist of an extension reserved the slot's window (DoorDelivery.claim), or it is settling after one: the ronda waits. */
  claimed?(slotId: string): boolean
  /** A claim of the core's own on the slot's window (DoorDelivery.claim): the daemon types first, the queue goes after the settle. */
  claim?(slotId: string, why: string): DeliveryClaim
  /** The polite pause let go of these slots (`SlotPort.paused` turned false); without a list, of any slot: their queues are looked at again. */
  pauseReleased?(slotIds?: readonly string[]): void
  /**
   * The isolated being (one that has not the person's power) whose sight is all a connection of this pane has: the pane comes
   * from it, or is a shell the being, or a pane that comes from it, acts through. Asked at each message. Undefined: no limit.
   */
  isolatedIn?(slotId: string): string | undefined
  /** Whether the being lacks the person's power now; true for one that is not registered. */
  isolated?(beingId: string): boolean
  /** Whether the being reaches it now (door/reach.ts). */
  sees?(beingId: string, kind: string, id: string): boolean
  /** Runs `fn` with the sight of the being. */
  within?<T>(beingId: string, fn: () => T): T
  /** The state with no desk the being does not reach. */
  asSeen?(beingId: string, state: SlotState): SlotState
  /** The desk map as the being sees it. */
  mapSeen?(beingId: string): DeskMap | undefined
  /** A being's name; its id when it is not registered. */
  beingName?(beingId: string): string
  /** The person is not typing in the slot now (the delivery's user interlock, the same `slots.userFree` the extensions read). Absent: free. */
  userFree?(slotId: string): boolean
}
