// Contract between tetherd (owns the PTYs) and its clients (the app, the CLI).
// Transport: a named pipe (Windows) / unix socket, newline-delimited JSON, one message per line.
// Terminal bytes travel as UTF-8 strings (node-pty emits strings).

import type { AppFunctionHost, FunctionCall, FunctionInfo, FunctionRefused } from '../../app/shared/functions.ts'
import type { PaneLimited } from '../../app/shared/limit-text.ts'
import type { ReportedFailure } from '../../app/shared/external-faults.ts'
import type { BeingReach } from './beings/registry.ts'
import type { Card } from './users/card.ts'
import type { UserType } from './users/identity.ts'
import type { ProcProblem } from './proc-problems.ts'
import type { AgentName, Binding, SlotCreator, SlotWant } from '../core/event.ts'
import type { PerfSnapshot } from '../core/perf.ts'
import type { Probe } from '../core/perf-probe.ts'
import type { Profile, ProfileInput } from '../core/profile.ts'
import type { PauseBatch } from './pause.ts'
import type { Ronda } from './ronda.ts'
import type { ProcBy, ProcEvent, ProcNoteInput, ProcRecipe, ProcState } from './procs.ts'
import type { PortRow } from './ports.ts'
import type { SessionsSummary } from './sessions-index.ts'
import type { ContextAnswer } from '../context/view.ts'
import type { ContextExtras } from '../context/gauge.ts'
import type { ContextComposition } from '../context/composition.ts'
import type { QueryResult as SessionsQueryResult, SessionsQuery } from './sessions-query.ts'

export type { PerfSnapshot, Probe, Profile, ProfileInput, PauseBatch, Ronda, ProcBy, ProcEvent, ProcRecipe, ProcState, PortRow, SlotWant }

/**
 * Why a `stop` stops the slot: the lifecycle intent it leaves (end -> 'ended', hibernate -> 'asleep', suspend -> 'suspended').
 * 'quit' (the app quitting everything) only stops the process and leaves the intent as it is: what ran comes back at boot.
 */
export type StopWhy = 'end' | 'hibernate' | 'suspend' | 'quit'

/**
 * 2: the client proves it is the user who runs tetherd (`auth`, then `hello` with `proof`; see pipe-key.ts), and tetherd
 * proves it holds the same key. A v1 client's hello (no proof) gets `auth-required`; a v1 tetherd answers `auth` with
 * bad-request, and a v2 client says the running tetherd must be restarted (`daemon-outdated`).
 */
export const PROTOCOL_VERSION = 2

/**
 * Youngest an agent may be when tether kills it (stop, forget, shutdown, `set-profile` restart): Claude counts
 * a session that dies before it finished starting as a boot strike (three strikes write `fullscreenAutoDisabled`
 * to ~/.claude.json and fullscreen stays off for the whole machine), the house rule is 11 s, and the agent starts
 * a little after the PTY spawn the age is measured from, hence one more second. Besides the age, a kill waits
 * for the agent's start report (the SessionStart hook: the agent finished starting), up to KILL_WAIT_CAP_MS.
 * A `stop` can therefore take that long to answer.
 */
export const MIN_AGENT_AGE_MS = 12_000
/**
 * HARD ceiling of the kill wait: however busy the screen looks, a stop never waits longer than this, so a
 * shutdown can never hang. It replaces the old fixed 30 s wait: while the pane's screen keeps changing the
 * agent is still doing something, so the wait goes on, up to this ceiling.
 */
export const KILL_WAIT_CAP_MS = 120_000
/**
 * How long the pane's screen may stay unchanged before the kill wait gives up (before the hard ceiling). Above
 * MIN_AGENT_AGE_MS, so a quiet boot is not mistaken for a hung agent.
 */
export const KILL_STALL_MS = 15_000

/** Slot kinds: any registered agent (claude, soul, an extension's), plus a plain shell (no session; "resume" = new shell in the same folder). */
export type SlotKind = AgentName | 'shell'

/** `\\.\pipe\tether-<user>` on Windows, `<home>/tetherd.sock` elsewhere; TETHER_PIPE overrides. */
export function pipePath(home: string, user: string, platform: NodeJS.Platform = process.platform): string {
  if (process.env.TETHER_PIPE) return process.env.TETHER_PIPE
  return platform === 'win32' ? `\\\\.\\pipe\\tether-${user}` : `${home}/tetherd.sock`
}

export type SlotStatus =
  | 'running'      // process alive in a PTY
  | 'queued'       // waiting its turn in a batch resume (max 3 starting at once)
  | 'starting'     // process spawned, agent not ready/confirmed yet
  | 'exited'       // no process; can be started again (resume)
  | 'unconfirmed'  // no process and the binding is not confirmed: the user must choose before starting
  | 'error'        // cannot start: see `error`

export interface SlotState {
  slotId: string
  kind: SlotKind
  name?: string
  /** Folder of the current binding, else the slot's creation folder. */
  cwd: string
  /**
   * The folder the slot was created in (SlotMeta.cwd), fixed for the slot's life. `cwd` follows the binding, and Claude's
   * SessionStart hook reports the agent's working directory at that moment (after a `cd` and a /clear or a compaction it
   * is the subfolder), so the app's projects infer from this one. Absent on older daemons.
   */
  folder?: string
  status: SlotStatus
  pid?: number
  /** The live process runs in the terminal-pane host (tether-ptyd), not inside tetherd. Absent on older daemons and for in-process panes. */
  ptyHost?: true
  binding?: Binding
  /** SlotMeta.bornVersion, mirrored while set: the cleanup of old versions keeps it while the pane lives. */
  bornVersion?: string
  /** Session title (binding.title) or undefined. */
  title?: string
  /** An agent adopted from the previous tetherd that did not get these MCP servers back (their names): restarting it does. Present only then. */
  lostMcp?: string[]
  error?: { code: ErrorCode; message: string }
  /** The slot's launch profile (SlotMeta.profileId); `profileName` is its current name, absent when the profile is gone. */
  profileId?: string
  profileName?: string
  /** The extensions' options given at creation (SlotMeta.ext), mirrored only when set. */
  ext?: Record<string, Record<string, unknown>>
  /** The launch carries --dangerously-skip-permissions (profile, slot or TETHER_*_ARGS): the UI shows a badge. */
  unsafe?: boolean
  /** A `set-profile` restart is under way: waiting for the agent's minimum age, or relaunching with the new profile. */
  restarting?: boolean
  /** The agent can be relaunched in place resuming its session (adapter `resumes`, alive, session reported this run, not restarting/stopping): the UI offers "Reiniciar agente". */
  canRestart?: boolean
  /** A stop is waiting for the agent to be old enough to kill (young Claudes are never killed; see MIN_AGENT_AGE_MS). */
  stopping?: boolean
  /** Status `unconfirmed` only: what the run lacked (start report, age) and for how long, in words. */
  whyUnconfirmed?: string
  /**
   * The agent finished its turn ('done') or waits for the user ('waiting'): Claude's Stop/Notification hooks,
   * a heuristic for soul (output quiet after the user's turn, or BEL) and shells (BEL). Cleared by typing into
   * the slot or by `seen`. Absent on daemons older than 0.3.0.
   */
  attention?: 'done' | 'waiting'
  /**
   * A device watches this pane from afar now (the remote portal observes the slot, RR6): present only then, so the pane can
   * wear the mark. `typedAt` (epoch ms): when keys last came from afar during this watch; while they keep coming the state is
   * sent again at most every 2 s, and whoever shows "typing from afar" lets the instant age by its own clock.
   */
  afar?: { typedAt?: number }
  /** `attention` stands until resolved (a pending request, or the person's unread mark): focus does not clear it. Present only then. */
  attentionHeld?: true
  /** A turn is in progress (Claude: prompt submitted and not yet Stop; soul: Enter and output not yet quiet). Absent = idle. */
  turn?: 'busy'
  /**
   * Since when the slot has no turn in progress (ISO): the last busy→idle transition, launch or exit; for a slot that had
   * no turn since the daemon booted, the spawn time or the last event in its log. Absent while `turn` is 'busy'.
   * Absent on daemons older than 0.3.3.
   */
  idleSince?: string
  /** Background subagents still running for this agent (Claude); present only when more than zero. They keep `turn` busy. */
  background?: number
  /**
   * Who those subagents are, as the tether sees them: each marker `<slot>.bg.<id>` left by Claude's SubagentStart hook, by
   * the subagent's id, with the marker's time (ISO). Present only with `background`.
   */
  backgroundAgents?: { id: string; seenAt: string }[]
  /**
   * The agent's main turn is over and only background subagents keep `turn` busy (see `background`); present only then.
   * A command typed into the pane at this point runs normally, and the subagents survive it.
   */
  delegating?: true
  /** Since when the current turn runs (ISO); present only while `turn` is 'busy'. Absent on daemons older than 0.3.4. */
  busySince?: string
  /**
   * When the session ended (ISO; status exited/error). Persisted in the slot's meta, so it survives a daemon restart;
   * for a slot ended before this field existed, the timestamp of its last logged event. Absent on daemons older than 0.3.4.
   */
  endedAt?: string
  /** Working-set memory in MB summed over the slot's whole process tree (agent/shell and children); live slots only, sampled about every 30 s. Absent on daemons older than 0.3.4. */
  memoryMB?: number
  /**
   * The slot's ronda (tether's nudge clock), when on. `due`: the time has come and tether waits for the agent to be idle.
   * `channel`: whether the agent's CLI is listening on the ronda's channel now ('listening') or not ('none': not running,
   * still starting, or launched without it); the ronda only reaches the agent through it. Absent on daemons older than 0.3.5
   * (`channel`: older than 0.3.7, which typed the nudge into the terminal).
   */
  ronda?: Ronda & { due?: boolean; channel?: 'listening' | 'none' }
  /** The agent door: the extension (and the agent slot it acted for) that created this slot (SlotMeta.createdBy). */
  createdBy?: { ext: string; slotId?: string }
  /** When the slot was created (SlotMeta.createdAt). Absent on older daemons. */
  createdAt?: string
  /** Who created it (SlotMeta.creator). Absent: not recorded (a slot from before the field). */
  creator?: SlotCreator
  /** When the person last typed into it (SlotMeta.lastPersonInputAt); coarse (a minute). Absent: not recorded. */
  lastPersonInputAt?: string
  /** First thing submitted to it, one line of at most 120 characters (SlotMeta.conversationStart). Never present for shell slots (what is typed there may be a secret). Absent: none yet, a shell, or not recorded. */
  conversationStart?: string
  /** Whether anything was ever submitted to it (SlotMeta.hadConversation). Absent: not recorded. The run's length is `endedAt` - `createdAt`. */
  hadConversation?: boolean
  /** Its conversation stayed on the machine it was synced from (SlotMeta.conversationElsewhere). */
  conversationElsewhere?: true
  /** A terminal pane is asked for this slot in that desk (SlotMeta.paneRequest); cleared once a desk map shows the slot. */
  paneRequest?: { deskId: string }
  /**
   * Where the slot's pane is now, from the desk map the app last sent the daemon (no question to the app). Three present
   * forms and one absence: `desk` (id and name): the pane sits in that desk; `inDrawer`: the pane is in the drawer, which is not a desk;
   * `noDesk`: the map is known and the slot is in no desk and not in the drawer (e.g. its tab was closed; a slot that
   * still waits for the pane it asked for in `paneRequest` is not flagged). None of the three: the daemon has no desk map yet ("unknown").
   * An exited slot with no pane also reads `noDesk`: filter by `status` for "live and without a desk".
   */
  desk?: { id: string; name: string }
  inDrawer?: true
  /** With `inDrawer`: which drawer (its id as the app's `deskOf` answers: `drawer`, `drawer-2`…). Absent: an older app's map, or no id known. */
  drawer?: string
  noDesk?: true
  /** The desk the slot was born on (SlotMeta.originDesk), fixed for its life. Absent: not recorded (older slots are never backfilled). */
  originDesk?: { id: string; name: string }
  /** The pane is in an agent's hands (SlotMeta.held). Absent: with the user. */
  held?: SlotHold
  /** An agent's pane that reaches no more than an isolated being, because of its owner or the owner of its desk. Absent: neither limits it. */
  limited?: PaneLimited
  /** This slot's attention is rerouted to a live slot: `attention` is then ABSENT and its value lives here. */
  attentionFor?: { slotId: string; value: 'done' | 'waiting' }
  /**
   * The slot's lifecycle intent (SlotMeta.want), kept by tetherd: 'run' with no live process = interrupted (tetherd relaunches
   * it at boot when it can). Absent on slots from before it existed and on daemons older than 0.3.8.
   */
  want?: SlotWant
  /** The emblem the person put on the agent (SlotMeta.emblem): an id of the app's emblem library. Absent: none. */
  emblem?: string
  /** The hue the person chose for the agent (SlotMeta.hue, HSL 0..359). Absent: the automatic one (agentHue of the slot id). */
  hue?: number
  /** The label ids on the pane (SlotMeta.labels). Absent: none. */
  labels?: string[]
}

/** Who holds a pane given to an agent: the extension that says so and the holder (an agent's slotId). */
export interface SlotHold { ext: string; by: string }

/** A read of a slot's screen: the raw ring with the PTY size NOW and the ring's monotonic offsets. */
export interface ScreenRead {
  /** The raw scrollback (escape sequences included). */
  data: string
  cols: number
  rows: number
  /** Scrollback.start / .end: pass `end` back as `since` to read only what is new. */
  start: number
  end: number
  /** The ring lost the part `since` asked for (or was cleared by a relaunch): `data` is the whole ring. */
  reset: boolean
}

/** One desk of the app's layout as the daemon is told it (`desk-map`). */
export interface DeskMapDesk {
  id: string
  name: string
  kind: 'queue' | 'system'
  asleep?: true
  /**
   * An agent's desk (a queue desk the app opens as a popup, with no segment in its capsule). Optional and additive: an app
   * from before it never sends it, and a daemon from before it drops it; either way the desk is an ordinary queue desk.
   */
  agent?: true
  /** The desk's hue name ('blue', 'orange'…). A queue desk's only (a system desk's comes from whoever declares it); absent: an older app. */
  color?: string
  /** The default desk, where the person's links open. At most one. */
  default?: true
  /**
   * How the desk's own panes are laid out (those of its pads are in `panes` alone): its frames in order, without sizes, which are
   * of the screen that draws them. Absent: an older app.
   */
  frames?: DeskMapFrame[]
  /**
   * Every pane of the desk. `type`: 'terminal' for a slot's pane (id = slotId), else the pane type id ('note', 'browser.tab'...).
   * `asleep`: the pane is hibernated in the app (layout `asleepPanes`). `suspended`: the app stopped the pane's idle agent to
   * save resources (layout `suspendedPanes`); unlike `asleep`, anything that needs the pane resumes it first. `noSuspend`: the person marked the pane
   * "Não suspender" (layout `noSuspendPanes`): it is never suspended.
   */
  panes: DeskMapPane[]
}
/**
 * A frame of a desk, with the groups it is split in (one, when it is not) in order, and in each group the ids of its panes in the
 * order of its tabs. A frame or a group with no pane is not told.
 */
export interface DeskMapFrame {
  id: string
  groups: { id: string; panes: string[] }[]
}
export interface DeskMapPane {
  id: string; type: string; asleep?: true; suspended?: true; noSuspend?: true
  /** What the pane's tab shows (its dockview title); absent when the layout keeps none. */
  title?: string
  /**
   * The file the pane shows, absolute: only the note's and the previews' panes (`note`, `md-preview`, `html-preview`,
   * `image-preview`), read off their params by the app (extensions/note/layouts.ts `fileOfParams`). It stays in tetherd: the note's
   * daemon half reaches only the files of open panes by it, and no answer to a device ever carries it.
   */
  file?: string
  /**
   * What the pane shows, by the few params its type says may leave the machine (`showsOfParams`): small ids, never a path, an address
   * or free text. Absent: the type says nothing, or an older app.
   */
  shows?: Record<string, string | number | boolean>
}
export interface DeskMap {
  desks: DeskMapDesk[]
  /** The drawer, which is not a desk. */
  drawer: DeskMapPane[]
  /** The four drawers with their ids (each is a desk of its own for the issues); `drawer` stays the first one's panes. Absent: an older app. */
  drawers?: { id: string; panes: DeskMapPane[]; frames?: DeskMapFrame[] }[]
  /** The desk on the app's screen (a queue desk or a system one); absent when the app did not say. */
  onScreen?: string
  /** The desk in front of the person when it is not `onScreen`: an agent's desk or a drawer, open over it. */
  front?: string
}

/** The objects an extension keeps data on (agent door, objects). */
export type ObjectKind = 'desk' | 'pane'

export type ErrorCode =
  | 'unknown-slot'
  | 'session-missing'   // the agent no longer has the bound session
  | 'cwd-missing'       // the slot's folder does not exist
  | 'already-open'      // the bound session is running in another slot
  | 'unconfirmed'       // start refused: binding not confirmed; resend with choice (set-profile: restart refused)
  | 'spawn-failed'
  | 'handoff-refused'   // handoff refused: a pane runs inside tetherd and would die with it
  | 'bad-request'
  | 'unknown-profile'   // create/profile-delete named a profile that does not exist
  | 'invalid-profile'   // profile-save refused: the message lists every problem (Portuguese)
  | 'pause-active'      // pause-start refused: a batch is already pausing/paused/resuming
  | 'no-pause'          // the request needs an active batch and there is none
  | 'ronda-criterion'   // ronda-off refused: the ronda has a stop criterion (message = the stimulus); resend with force
  | 'ronda-unavailable' // ronda-set refused: the slot's agent takes no channel (a shell, an agent without one, a remote soul); message = why
  | 'agent-unavailable' // the slot's agent is not registered (its extension is off or gone); the slot is kept
  | 'unknown-proc'      // no background process by that name
  | 'proc-running'      // proc-start of a name that runs (the message says who started it)
  | 'proc-not-stopped'  // proc-forget of a live process
  | 'proc-host'         // the process host is unavailable or speaks another protocol version (message: what to do)
  | 'bad-adopt'        // proc-adopt refused: nothing was touched (message: why and what to do)
  | 'proc-waiting'      // stop/restart/forget refused (or a wait taken over): someone asked to wait (message: who, why, the way out)
  | 'proc-in-use'       // stop/restart/forget refused: others declared a use (message = the board: who, until when, what for, options)
  | 'port-busy'         // proc-start refused: a declared port listens already, or another live process declares it (message: who)
  | 'proc-exists'       // proc-start with a recipe from the remote portal for a name that has a process already (RR5 B-3); proc-restore over a name on the board
  | 'app-only'          // a request only the person's app makes (the reserve of agent resources)
  | 'with-user'         // stop/restart/forget from the remote portal refused: the person is typing in that slot (RR6 B-4)
  | 'too-many'          // a creation from afar over its ceiling (RR5 M-2, afar-caps.ts): per device or house, hourly or live
  | 'door-unavailable'  // the agent door is not live in this process (a satellite), or the owning extension left
  | 'door-no-pty'       // a door write to a slot with no process
  | 'no-suspend'        // the door's slots.sleep(suspended) of a pane the person marked "Não suspender" (layout noSuspendPanes)
  | 'not-agent'         // the door's slots.sleep of a shell: no session to resume, nothing to put to sleep
  | 'door-denied'       // the caller's identity does not match
  | 'unknown-verb'      // no contributed verb by that namespace and name
  | 'unknown-request'   // ext-request: no handler by that extension and name
  | 'machine-busy'      // decision-hold refused: an act on the machine did not end in time
  | 'auth-required'     // a request before the hello, or a hello without proof (a client older than protocol 2)
  | 'auth-failed'       // the hello's proof does not match this tetherd's key (or the client found no key to prove with)
  | 'daemon-outdated'   // client side: the running tetherd predates protocol 2 and cannot check who connects

// --- client → daemon ------------------------------------------------------------------------
// Requests carry `id` (client-chosen) and get exactly one reply with the same `id` (`ok` or `error`).

export type Request =
  /**
   * `direct`: the client reads the panes hosted in tether-ptyd straight from the host (the app). tetherd then sends it no
   * `data` of a hosted pane (`ptyHost`) and no scrollback of one in `attach`; in-process panes go to it as to anyone.
   */
  /** Opens every connection: the client's nonce (64 hex). Reply: `auth`, tetherd's nonce and proof. See pipe-key.ts. */
  | { t: 'auth'; id: number; nonce: string }
  /**
   * Follows `auth`, with `proof` (pipe-key.ts clientProof). Until it is answered `ok`, tetherd answers nothing but `auth`
   * and `hello` (`auth-required`), sends no event, and drops the connection after a while. A wrong or missing proof is
   * refused and the connection closed.
   */
  /**
   * `client: 'remote'` is the remote portal (tether-remoted): it counts as `remote` only with `cred`, the credential the
   * `remote` extension handed that portal process on its stdin (64 hex, compared in constant time; see handshake.ts).
   * Without the right one the connection is treated as `cli`. The reply's `hello.client` says which kind was granted.
   *
   * `asker`: the pane the client runs in (TETHER_SLOT_ID, TETHER_SLOT_KEY), sent by the CLI. A connection with one is limited
   * to what that pane may do (asker-guard.ts): refusals answer `door-denied`. A wrong key does not refuse the hello.
   * `agentProcess`: the client runs in a background process of an agent (TETHER_AGENT_PROCESS): it only reads. `being`: the being that process comes from
   * (TETHER_AGENT_BEING): it reads what that being reaches.
   */
  | { t: 'hello'; id: number; v: number; client: 'app' | 'cli' | 'test' | 'remote'; direct?: boolean; proof?: string; cred?: string; asker?: { slotId: string; key?: string } | { agentProcess: true; being?: string } }
  | { t: 'list'; id: number }
  /** The update's health proof (update/health.ts): a shell that is no slot writes and is read back (probe.ts). Plain `ok`; an error says why it did not. */
  | { t: 'probe'; id: number }
  /** The sessions summary (counts by state, the ones that call, the recent ones): one fixed-size answer, whatever the number of slots. Reply: `summary`. */
  | { t: 'sessions-summary'; id: number }
  /** The sessions list: a view, filters, search text, order and a page of rows, with totals and facets. Reply: `result`. */
  | { t: 'sessions-query'; id: number; query: SessionsQuery }
  /**
   * The context of agent slots (context-service.ts), from memory. `slot` (a slot id): one gauge, waiting up to 1,5 s for the
   * refresh of stale data (P9); reply `context` (null for a slot that is not an agent the service reads). `all`: a batch that
   * never waits; `slots` narrows, `since` keeps entries with a higher `rev`, `limit`/`cursor` page; reply `contexts`.
   * `composition` (with `slot`, asked only by the "Contexto" pad): the reply also carries `extras` and, for soul/hands, the
   * `composition` the agent measured; neither is ever part of the tool's answer.
   */
  | { t: 'context'; id: number; slot?: string; all?: boolean; slots?: string[]; since?: number; limit?: number; cursor?: string; composition?: boolean }
  /** Performance ruler snapshot (pull only): loop-delay samples and incidents newer than `since` (wall-clock ms). Reply: `perf`. */
  | { t: 'perf'; id: number; since?: number }
  /** Test only (needs TETHER_TEST_BLOCK=1 in the daemon env): replies ok, then blocks the event loop for `ms` (max 30000). */
  | { t: 'debug-block'; id: number; ms: number }
  /** `profileId`: the launch profile (must be of `kind`); its args/env apply on every start, the slot keeps a snapshot. */
  /**
   * `desk`: the desk (its id, or its unique name) the slot's pane should be born in, without moving the person (it becomes
   * `paneRequest`, which the app serves). Refused when the desk map is known and has no such desk, the desk sleeps or is a system
   * desk. Absent: as before. `slotId` + `key` (TETHER_SLOT_ID, TETHER_SLOT_KEY): the request comes from an agent's pane; with
   * `desk`, only a desk that agent owns is accepted (`door-denied` otherwise, or when the key does not prove the slot).
   * `cols` + `rows`: the grid the pane will show, measured by the client; the pty is born at it, so a program that writes from
   * the first instant never writes at a size nobody sees. Absent (or not both positive numbers): the default 120×30, and the
   * pane's first fit resizes it.
   * `sameLeadAs` (Duplicar): the slot whose conductor the new one takes, for `led-claude`, which carries it in its own args
   * (src/agents/led-claude.ts sameLeadArgs). `args`, when given, win. `call`: as in `ext-request`, for the slot's `creator`.
   */
  | { t: 'create'; id: number; call?: string; kind: SlotKind; cwd: string; name?: string; args?: string[]; sameLeadAs?: string; start?: boolean; profileId?: string; launchArgs?: string[]; desk?: string; slotId?: string; key?: string; cols?: number; rows?: number; ext?: Record<string, Record<string, boolean | number | string>> }
  /** Start the slot's process: resumes the binding; `choice: 'new'` starts a new session instead. */
  | { t: 'start'; id: number; slotId: string; choice?: 'resume' | 'new' }
  /**
   * Subscribe to the slot's output. Reply carries the scrollback; then `data` events stream. A `direct` client attaching a
   * hosted pane gets neither (no `scrollback` field): it reads the pane from the host.
   *
   * `cols`/`rows` resize the PTY to the attaching view; without them the PTY keeps its size (a view that has not measured
   * yet must not impose xterm's 80×24 default). The reply always carries the PTY's `cols`/`rows` after the attach.
   *
   * `observe: true` (RR6 6.1): watch without being the one who is looking. The connection gets the scrollback and the
   * live `data` like an attached one, plus a `resized` event whenever the PTY changes size, but it NEVER resizes the PTY
   * (`cols`/`rows` are not needed and are ignored; a `resize` from a connection that only observes the slot is refused),
   * and it is not "attached" for anything else tetherd does. The reply carries the PTY's current `cols`/`rows`. A `remote`
   * client may attach only this way (src/remoted/reach.ts).
   */
  | { t: 'attach'; id: number; slotId: string; cols?: number; rows?: number; observe?: boolean }
  | { t: 'detach'; id: number; slotId: string }
  /** Agent door: reads the slot's screen without attaching or resizing. Reply: `screen`. */
  | { t: 'read-screen'; id: number; slotId: string; since?: number }
  | { t: 'resize'; id: number; slotId: string; cols: number; rows: number }
  /**
   * Kill the slot's process (the slot and its binding stay). `why` (absent = 'end') is the intent left in the slot's meta,
   * written before the kill: 'end' -> want 'ended', 'hibernate' -> 'asleep', 'suspend' -> 'suspended'. None of them is
   * relaunched at boot. 'quit' leaves the intent untouched (a slot that wanted to run is relaunched at the next boot).
   */
  | { t: 'stop'; id: number; slotId: string; why?: StopWhy }
  /** Records the slot's intent without touching its process (migration of the app's hibernated/suspended panes). Reply: `slot`. */
  | { t: 'set-want'; id: number; slotId: string; want: 'asleep' | 'suspended' }
  /** Stop and remove the slot from tether (agent session files are never touched). */
  | { t: 'forget'; id: number; slotId: string }
  | { t: 'rename-slot'; id: number; slotId: string; name: string }
  /**
   * The agent's identity the person chose: `emblem` (an emblem library id) and `hue` (HSL 0..359). A field left out is kept;
   * `null` removes it. Reply: `slot`.
   */
  | { t: 'set-slot-identity'; id: number; slotId: string; emblem?: string | null; hue?: number | null }
  /** The labels on the pane, replacing the ones it had (`[]` removes all). Reply: `slot`. */
  | { t: 'set-slot-labels'; id: number; slotId: string; labels: string[] }
  /** Ask the daemon to exit (tests / upgrades). Running agents die with it; they resume on next start. */
  | { t: 'shutdown'; id: number }
  /**
   * The update's baton (update/handoff.ts): tetherd saves its state and leaves WITHOUT stopping any slot, so the tetherd of
   * version `to` adopts the panes of tether-ptyd. Refused (`handoff-refused`) while a pane runs inside tetherd itself.
   */
  | { t: 'handoff'; id: number; to: string }
  /** The launch profiles (<home>/profiles.json). Reply: `profiles`, plus `problem` when the file had to be repaired. */
  | { t: 'profiles-list'; id: number }
  /**
   * The agents changed on disk: <home>/agents.json (the app derived, edited or removed one), or the person's choices in
   * settings.json (an extension marked `live` was turned on). Read both now and register what they hold. Reply: `extActive`.
   */
  | { t: 'agents-reload'; id: number }
  /** Create (no id) or edit (id) a profile. Reply: the saved `profile` and `warnings`; `invalid-profile` lists the errors. */
  | { t: 'profile-save'; id: number; profile: ProfileInput }
  /** Remove a profile; slots that use it keep their snapshot. */
  | { t: 'profile-delete'; id: number; profileId: string }
  /**
   * Change the slot's launch profile (`null` = none: the slot's own args only). The profile must be of the slot's
   * kind. The meta changes at once; the next start uses it. With `restart` and a live process: the process is
   * killed (an agent only after its minimum age) and the SAME session resumed with the new args — refused with
   * `unconfirmed` (nothing changed) when the running agent never reported its session, so no session is lost.
   */
  | { t: 'set-profile'; id: number; slotId: string; profileId: string | null; restart?: boolean }
  /**
   * Relaunch the slot's live agent in the same slot resuming the SAME session (killed only after its minimum age).
   * Agents only (adapter `resumes`); refused with `unconfirmed` (nothing touched) when the running agent never reported its session.
   */
  | { t: 'restart'; id: number; slotId: string }
  /** The user looked at the slot's pane (it got the focus): clears `attention`, except a pending 'waiting' (a request the person must resolve). Daemons before 0.3.0 answer bad-request. */
  | { t: 'seen'; id: number; slotId: string }
  /**
   * The person marks the slot unread (`off` unmarks it): `attention` shows 'done' unless a value is already there, and `attentionHeld` is set, so
   * `seen` no longer clears it; typing or a new turn does, and `off` does. No-op while the slot's attention is rerouted to an owner. Daemons
   * before this request answer bad-request.
   */
  | { t: 'unseen'; id: number; slotId: string; off?: boolean }
  /**
   * Agent door: which panes are in which desk. The whole map, sent with the layout save (debounced) and on every reconnect;
   * kept in <home>/desks.json. A slot that shows in any desk loses its `paneRequest`.
   */
  | { t: 'desk-map'; id: number; map: DeskMap }
  /**
   * Agent door: the last desk map, for a screen that draws the desks without having the layout; the `desks` event says it again when it
   * changes. Reply: `desks`, without any pane's `file`. Daemons before this request answer bad-request.
   */
  | { t: 'desks-get'; id: number }
  /**
   * Agent door: in which desk is born what this agent opens in the app (a note, a channel, a browser tab). `slotId` is the agent's
   * pane. Reply: `placement` (null when the slot is unknown or there is no ordinary desk). Changes nothing: see `agent-opened`.
   */
  | { t: 'place-for-agent'; id: number; slotId: string }
  /** Agent door: the habits of a desk (folders and profiles opened lately) and the overall ones. `deskId` absent: the desk's part is empty. Reply: `habits`. */
  | { t: 'habits'; id: number; deskId?: string }
  /**
   * Agent door: something was opened (by the person or an agent) in the desk where the pane was born: its folder and profile go to the
   * desk's habit (when `deskId`) and to the overall one. `profiles` migrates the app's old list of recent profiles (newest first).
   */
  | { t: 'habit'; id: number; deskId?: string; folder?: string; profileId?: string; profiles?: string[]; note?: { id: 'project' | 'home' | 'other'; folder?: string } }
  /** The sync brought the habits of these desks (local desk id → `{ folders, profiles, pendingFolders? }`): each replaces the desk's own habit. */
  | { t: 'habits-apply'; id: number; desks: Record<string, { folders: string[]; profiles: string[]; pendingFolders?: { place: string; rel: string }[] }> }
  /** Agent door: a pane the agent asked for was born in the desk (answered by `place-for-agent`): remembered as its last desk used. */
  | { t: 'agent-opened'; id: number; slotId: string; deskId: string }
  /** Agent door: the contributed verbs. Reply: `verbs`. */
  | { t: 'verb-list'; id: number }
  /** Agent door: runs a contributed verb for a slot. `key`: the slot's key (TETHER_SLOT_KEY), which proves the identity. Reply: `verb`. */
  | { t: 'verb'; id: number; ns: string; name: string; args: Record<string, unknown>; slotId: string; key?: string }
  /** Agent door: all of one extension's object data. Reply: `objects`. */
  | { t: 'object-get'; id: number; ext: string }
  /** Agent door: sets (or, without `value`, deletes) one key of an object of an extension. */
  | { t: 'object-set'; id: number; ext: string; kind: ObjectKind; objectId: string; key: string; value?: unknown }
  /**
   * Agent door: a request to the daemon half of extension `ext` (its `requests.handle(name, …)`). Reply: `result` (absent
   * when the handler returned nothing); `unknown-request` when no handler answers that pair. `call`: the act comes from the
   * command of that `function-call`, and is recorded as its caller's; `door-denied` when that call's command settled, or was never one of this connection.
   */
  | { t: 'ext-request'; id: number; ext: string; name: string; args?: unknown; call?: string }
  /**
   * The app shows the person a question only she can answer: until `decision-release` of the same `hold` (a name the client
   * chose, its own), or until this connection closes, no agent acts on the machine (door/decision.ts). `ok` only after what was
   * under way ended; `machine-busy` when it did not in time, and then no hold stands. `app-only` to any other client. Daemons
   * before this request answer bad-request.
   */
  | { t: 'decision-hold'; id: number; hold: string }
  /** Drops that hold, also one still opening. One that is not there is `ok`. */
  | { t: 'decision-release'; id: number; hold: string }
  /**
   * The app offers the functions of one of its sides (app/shared/functions.ts); the list replaces that side's previous one and
   * lasts as long as this connection. `away`: that side is not there now; its functions stay findable and answer `no-app`. Reply: `refused`, when some were left out. `app-only` to any other client.
   */
  | { t: 'functions-offer'; id: number; host: AppFunctionHost; functions: FunctionInfo[]; away?: true }
  /** The answer to a `function-call` event: `output` with `ok`, else `code` and `message`; `pending`: the command goes on and says later that it settled (FunctionResult). `app-only` too. */
  | { t: 'function-result'; id: number; call: string; pending?: true; ok: boolean; output?: unknown; code?: string; message?: string }
  /**
   * The beings, the agents living outside the tether (beings/registry.ts). On the pipe they are the person's: never an agent's, never from afar.
   * `being` is an id. Reply: `beings` to `being-list`, `being` to the others (of a removed one, as it was). No reply carries a
   * key, only the path of its file. Daemons before these requests answer bad-request.
   */
  | { t: 'being-list'; id: number }
  /** Registers one and writes its key; with no `desks` and `house` it is born total, naming one leaves the other isolated (beings/requests.ts). */
  | { t: 'being-add'; id: number; name: string; desks?: BeingReach['desks']; house?: BeingReach['house'] }
  | { t: 'being-remove'; id: number; being: string }
  /** A new key in the same file; the old one stops working. */
  | { t: 'being-renew'; id: number; being: string }
  /** How far it reaches; what is not given stays. It holds from its next call on. */
  | { t: 'being-reach'; id: number; being: string; desks?: BeingReach['desks']; house?: BeingReach['house'] }
  /** The folder it attaches files from in the channels, besides those of its panes (beings/home.ts); null takes it away. */
  | { t: 'being-home'; id: number; being: string; home: string | null }
  /**
   * The card of a user (users/card.ts), the person's when `user` is absent; and the person writing hers, `card` being the whole
   * new one. The person's alone: never an agent's, never from afar. Reply: `user` and `card`, an embedded avatar whole.
   */
  | { t: 'user-card'; id: number; user?: string }
  | { t: 'user-card-set'; id: number; card: Card }
  /**
   * Politely ask agents to stop at a safe point. One batch at a time: with one active, the slots not yet in it are added
   * to it. With one active, no `slotIds` and an explicit `deadlineMs`, it is also hastened: agents still finishing get at
   * most that long from now (never longer than they had), and stopped ones working again are interrupted now.
   * `pause-active` only when nothing was added or hastened. `slotIds`: those slots (unknown, shell, dead, asleep or suspended ones stay
   * out; an idle agent enters already stopped); omitted = every agent slot mid-turn (`turn === 'busy'`). `deadlineMs`:
   * how long each agent gets before the daemon interrupts it (default 5 min, capped at 60). `release`: hibernate the slot
   * once stopped (carried in the entry). Reply: `pause` (the batch).
   */
  | { t: 'pause-start'; id: number; slotIds?: string[]; deadlineMs?: number; release?: boolean }
  /** The current batch (`pause: null` when none). */
  | { t: 'pause-get'; id: number }
  /** Take one slot out of the batch (state removed; its request is deleted). */
  | { t: 'pause-remove'; id: number; slotId: string }
  /** Drop the whole batch: every request deleted, batch closed. Agents that already got it carry on as they wish. */
  | { t: 'pause-cancel'; id: number }
  /** Resume the stopped entries (all, or those of `slotIds`) through the PTY, 3 at a time. Reply: `pause` (state resuming). */
  | { t: 'pause-resume'; id: number; slotIds?: string[] }
  /**
   * The person's answer to the extra time the slot's agent asked for (`more`): `accept` records it; a denial records it and
   * moves a live entry's deadline to now, so it is interrupted at the next tick. Reply: `pause` (the batch).
   */
  | { t: 'pause-more-answer'; id: number; slotId: string; accept: boolean }
  /**
   * Switch the slot's ronda on or reassemble it: `interval` (10m, 1h; undefined keeps, 20m when new), `nudge`/`criterion`
   * (undefined keeps, '' clears). One per slot. Reply: `ronda` and `rondaOutcome`.
   */
  | { t: 'ronda-set'; id: number; slotId: string; interval?: string; nudge?: string; criterion?: string }
  /** The slot's ronda (`ronda: null` when off). */
  | { t: 'ronda-get'; id: number; slotId: string }
  /** Switch the ronda off; with a criterion and no `force` → `ronda-criterion` (the stimulus). The UI always forces. */
  | { t: 'ronda-off'; id: number; slotId: string; force?: boolean }
  /** The last name seen per slot (src/core/agent-names.ts). Reply: `agentNames` (slot id to name). */
  | { t: 'agent-names'; id: number }
  /** Background processes (tether proc). `by`: who asks (CLI); the app sends none and is "você (pelo app)". */
  /** `owner`: only what that agent looks after; `mine`: only what the caller (`by`) looks after. */
  | { t: 'proc-list'; id: number; owner?: string; mine?: boolean; by?: ProcBy }
  /** The process and its last events. */
  | { t: 'proc-info'; id: number; name: string }
  /** Register (or change the recipe of a stopped one) and start; no recipe = the stored one. Reply: `proc` (status failed when it did not start). */
  /** `force`: start even when a declared port is busy (else `port-busy`). */
  /** `device`: from the `remote` client only, the device that asks for a new process (RR5 M-2, src/daemon/afar-caps.ts). */
  | { t: 'proc-start'; id: number; name: string; recipe?: ProcRecipe; by?: ProcBy; force?: boolean; device?: string; note?: ProcNoteInput; lease?: string; leaseReason?: string }
  /**
   * Ctrl+C, the card's grace, then the tree. Answers once it stopped. stop / restart / forget meet the uses others
   * declared: refused with `proc-in-use` by default; `waitMs` holds the act until they end (at most 5 min);
   * `force` (the reason, not empty) goes ahead and records it.
   */
  | { t: 'proc-stop'; id: number; name: string; reason?: string; by?: ProcBy; waitMs?: number; force?: string; override?: boolean }
  /** Stop and start again with the stored recipe; answers once the new run is up. */
  | { t: 'proc-restart'; id: number; name: string; reason?: string; by?: ProcBy; waitMs?: number; force?: string; override?: boolean }
  /** Stopped only: card, history, run file, uses and logs go. */
  /** Bring a process that already runs outside tether into the board, with the COMPLETE recipe to restart it. Reply: `proc`. */
  | { t: 'proc-adopt'; id: number; name: string; pid: number; recipe: ProcRecipe; by?: ProcBy; note?: ProcNoteInput }
  /** Update the ficha of a process: purpose, owner, needs to add/renew and needs to drop (by `who`). Reply: `proc`. */
  | { t: 'proc-note'; id: number; name: string; note: ProcNoteInput; by?: ProcBy }
  /** `proc rm`: stopped only; the process goes to the person's reserve (out of every agent's sight), purged after the retention. */
  | { t: 'proc-forget'; id: number; name: string; by?: ProcBy; waitMs?: number; force?: string; override?: boolean }
  /** The lifecycle in numbers (app/shared/resource-life.ts): running, stopped, reserved. The app only. Reply: `resources`. */
  | { t: 'proc-resources'; id: number }
  /** The person's reserve: the processes agents deleted. The app only. Reply: `procs`. */
  | { t: 'proc-reserved'; id: number }
  /** The person takes a process back from the reserve (stopped, on the board again). The app only. Reply: `proc`. */
  | { t: 'proc-restore'; id: number; name: string }
  /** "Esvaziar agora": the reserve (all, or `names`) goes for good. The app only. Reply: `names` (what went). */
  | { t: 'proc-empty'; id: number; names?: string[] }
  /** Ask the others to wait: stop/restart/forget by anyone but the caller is refused (`proc-waiting`) until `until` (ISO) or `proc-unwait`. Reply: `proc`. */
  | { t: 'proc-wait'; id: number; name: string; reason: string; until?: string; by?: ProcBy }
  | { t: 'proc-unwait'; id: number; name: string; by?: ProcBy }
  /** Declare (or renew) the caller's use: `duration` like '15m' (default 15m, at most 60m), `purpose` required. Reply: `proc`. */
  | { t: 'proc-use'; id: number; name: string; duration?: string; purpose: string; by?: ProcBy }
  /** End the caller's use. Reply: `proc`, `released` (false: there was none). */
  | { t: 'proc-release'; id: number; name: string; by?: ProcBy }
  /** Another lease on a live run (app/shared/resource-lease.ts): `duration` from now ("8h", "90m"), with a reason. Reply: `proc`. */
  | { t: 'proc-lease'; id: number; name: string; duration: string; reason: string; by?: ProcBy }
  /** The ports view: listening ports (managed or outside tether) and declared ones; `check`: that port only. */
  | { t: 'proc-ports'; id: number; check?: number }
  /** The machine's memory now (os.freemem / os.totalmem, in MB): the board's header. Reply: `memory`. */
  | { t: 'proc-memory'; id: number }
  /** The problems no agent solved alone (src/daemon/proc-problems.ts). The app only. Reply: `problems`. */
  | { t: 'proc-problems'; id: number }
  /** The person answers a problem: an option applied (`option`) or "Adiar 1 h" (`snooze`). The app only. Reply: `problems`. */
  | { t: 'proc-problem'; id: number; problem: string; option?: string; snooze?: boolean }
  /** Someone looked: clears `attention`. */
  | { t: 'proc-seen'; id: number; name: string }
  /**
   * Watch a process' output (read only: no request writes to a process). Reply: `scrollback` of its current run, absent
   * when the host holds no run of it; then `proc-data` events go to THIS client. Asking again gives a fresh scrollback.
   */
  | { t: 'proc-attach'; id: number; name: string }
  | { t: 'proc-detach'; id: number; name: string }
  /** The host's state (`host: null` when none answers). */
  | { t: 'proc-host'; id: number }
  /** Ask the host to exit; refused with live processes unless `force` (they are stopped, recorded as asked by `by`). */
  | { t: 'proc-host-stop'; id: number; force?: boolean; by?: ProcBy }

/**
 * Fire-and-forget (no reply): keystrokes. `probe` (optional) times the key->echo path: the client's stamps so far
 * (epoch ms with fraction, see core/perf-probe.ts); tetherd appends arrive + write and hangs it on the slot's next `data`.
 * From a `remote` client (the person typing from afar, RR6) an `input` is taken only for a slot that same connection
 * observes, with the slot and the keys alone (src/remoted/reach.ts); it counts as the person's, like the app's.
 */
export type Notice =
  | { t: 'input'; slotId: string; data: string; probe?: Probe }
  /**
   * Keystrokes a `direct` client already wrote to the pane in the host: tetherd only feeds the slot's attention with them
   * (typing clears `attention`, Enter starts a turn); nothing is written to the PTY.
   */
  | { t: 'typed'; slotId: string; data: string }

export type ClientMessage = Request | Notice

// --- daemon → client ------------------------------------------------------------------------

/** A being as the person's clients see it. */
export interface BeingInfo {
  id: string
  name: string
  createdAt: string
  reach: BeingReach
  /** The folder it attaches files from, when it has one. */
  home?: string
  /** The file that holds its key. */
  keyPath: string
}

export type Reply =
  | {
      t: 'ok'
      id: number
      /** `exec`: the executable the daemon runs as (tetherd.exe, or the plain node when the copy failed). */
      /** `client`: the kind this connection was granted (a `remote` without its credential is `cli`). Absent on older daemons. */
      /** `acts`: as whom this connection acts now, when it said its pane (`asker`). Absent: the person, or an older daemon. */
      /** `extFailed`: the extensions that failed in tetherd, told only to the app (one that fails later on: the core event EXT_FAULT_EVENT). Absent on older daemons: not known.
       *  `extBuilds`: the build (id → digest) of each installed extension tetherd started with, told only to the app. Absent: not known. */
      hello?: { v: number; pid: number; version: string; exec?: string; client?: string; acts?: 'person' | 'agent' | 'unproven'; extFailed?: ReportedFailure[]; extBuilds?: Record<string, string> }
      /** auth: tetherd's nonce and its proof over both nonces (pipe-key.ts daemonProof). */
      auth?: { nonce: string; proof: string }
      slots?: SlotState[]
      /** sessions-summary. */
      summary?: SessionsSummary
      /** sessions-query. */
      sessions?: SessionsQueryResult
      /** context of one slot (null: not an agent the service reads). */
      context?: ContextAnswer | null
      /** context of a batch: `next` is the cursor of the next page, absent on the last. */
      contexts?: { rev: number; items: ContextAnswer[]; next?: string }
      /** context of one slot with `composition`: the pad's extras and the measured composition (soul/hands). */
      extras?: ContextExtras
      composition?: ContextComposition
      /** perf. */
      perf?: PerfSnapshot
      slot?: SlotState
      scrollback?: string
      profiles?: Profile[]
      profile?: Profile
      /** profile-save: things worth telling the user that did not block the save. */
      warnings?: string[]
      /** profiles-list: the file was unusable and repaired (backup kept), or had entries that were skipped. */
      problem?: string
      /** pause-start / pause-get: the batch (null = none). */
      pause?: PauseBatch | null
      /** ronda-set / ronda-get / ronda-off: the slot's ronda (null = off). */
      ronda?: (Ronda & { due?: boolean; channel?: 'listening' | 'none' }) | null
      rondaOutcome?: 'created' | 'updated' | 'unchanged' | 'off' | 'was-off'
      /** agents-reload: the extensions active in tetherd now. Absent on older daemons: they turn none on while running. */
      extActive?: string[]
      /** agent-names: slot id to the last name seen. */
      agentNames?: Record<string, string>
      /** proc-list. */
      procs?: ProcState[]
      /** proc-info / proc-start / proc-stop / proc-restart. */
      proc?: ProcState
      /** proc-info: the last events, oldest first. */
      events?: ProcEvent[]
      /** proc-ports. */
      ports?: PortRow[]
      /** proc-memory: free and total memory of the machine tetherd runs on. */
      memory?: { freeMB: number; totalMB: number }
      /** proc-forget: something worth telling the caller (an adopted process was left running). */
      note?: string
      /** proc-problems / proc-problem. */
      problems?: ProcProblem[]
      /** proc-resources. */
      resources?: { active: number; closed: number; reserved: number }
      /** proc-empty: the processes that went for good. */
      names?: string[]
      /** proc-release: whether the caller had a use. */
      released?: boolean
      /** proc-host: null when no host answers. */
      host?: { pid: number; version: string; startedAt: string; live: number } | null
      /** attach: the PTY's size now (an observer draws at it and never sets it; an attach without cols/rows leaves it as it is). */
      cols?: number
      rows?: number
      /** read-screen. */
      screen?: ScreenRead
      /** verb-list. */
      verbs?: { ns: string; name: string; help: string; input: Record<string, unknown>; positional?: string[] }[]
      /** verb. */
      verb?: { text: string; data?: unknown; isError?: boolean }
      /** being-list. */
      beings?: BeingInfo[]
      /** being-add / being-remove / being-renew / being-reach / being-home. */
      being?: BeingInfo
      /** user-card / user-card-set. */
      user?: { type: UserType; id: string; name: string; owner?: string }
      card?: Card
      /** object-get. */
      objects?: { desk: Record<string, Record<string, unknown>>; pane: Record<string, Record<string, unknown>> }
      /** ext-request: what the extension's handler returned (any JSON). */
      result?: unknown
      /** functions-offer: the functions left out of the offer, and why. */
      refused?: FunctionRefused[]
      /** place-for-agent: the desk and why (`core/desk-affinity`'s `PlacementWhy`); null when there is none. */
      placement?: { deskId: string; why: string } | null
      /** desks-get: the map as the `desks` event carries it; null before the first one. */
      desks?: DeskMap | null
      /** habits: the habit of the asked desk and the overall one (`src/daemon/door/habits.ts`). */
      habits?: { desk: { folders: string[]; profiles: string[]; note?: { id: 'project' | 'home' | 'other'; folder?: string } }; global: { folders: string[]; profiles: string[]; note?: { id: 'project' | 'home' | 'other'; folder?: string } } }
    }
  | { t: 'error'; id: number; code: ErrorCode; message: string }

export type Event =
  /**
   * Output of an attached slot. `probe`: the first `data` after a probed input carries its stamps plus tetherd's three
   * (arrive, write, out); a newer probe replaces a pending one, and one pending for over 5 s is dropped.
   */
  | { t: 'data'; slotId: string; data: string; probe?: Probe }
  /** The PTY of a slot changed size (any client's attach/resize). Sent only to the connections observing that slot (attach `observe`). */
  | { t: 'resized'; slotId: string; cols: number; rows: number }
  /** Any change of a slot (status, binding, title, pid). Sent to every client. */
  | { t: 'state'; slot: SlotState }
  | { t: 'removed'; slotId: string }
  /** The sessions summary changed (at most once a second, the last change is never lost): `v` is its new version; ask `sessions-summary` for the content. Sent to every client. */
  | { t: 'sessions-changed'; v: number }
  /** The profile list changed (save/delete through any client). Sent to every client. */
  | { t: 'profiles'; profiles: Profile[] }
  /** The pause batch changed (any state or entry). Sent to every client. */
  | { t: 'pause'; batch: PauseBatch }
  /** A background process changed (any client). */
  | { t: 'proc'; proc: ProcState }
  | { t: 'proc-removed'; name: string }
  /** The processes' problems changed (the whole list: a handful). Only to the app. */
  | { t: 'proc-problems'; problems: ProcProblem[] }
  /** Output of a process this client attached to (proc-attach). */
  | { t: 'proc-data'; name: string; data: string }
  /** Agent door: the desk map changed, in more than a title, a file or the desk on the screen (any client reads it). Never with a pane's `file`. */
  | { t: 'desks'; map: DeskMap }
  /** Agent door: one key of an extension's object data changed (`value` absent: deleted). */
  | { t: 'object'; ext: string; kind: ObjectKind; objectId: string; key: string; value?: unknown }
  /** Agent door: an event of the daemon half of extension `ext` (its `events.emit(name, payload)`), to every client. */
  | { t: 'ext-event'; ext: string; name: string; payload?: unknown }
  /** Run one of the functions this connection offered and answer with `function-result`. Only to that connection. */
  | ({ t: 'function-call' } & FunctionCall)

export type DaemonMessage = Reply | Event
