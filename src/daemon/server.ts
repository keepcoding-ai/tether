// tetherd: owns one PTY per slot, keeps each slot's scrollback, launches agents through the adapters and
// watches <home>/slots/*.jsonl so every client sees the current binding. Speaks protocol.ts over a named
// pipe / unix socket (NDJSON). "Running" means: this process holds the PTY and it has not exited.
import { isVersion } from '../update/manifest.ts'
import { PANE_LABELS_MAX } from '../../app/shared/label-rules.ts'
import { birthVersion, withTabEnv } from '../core/tab-env.ts'
import { parseSlotExt } from '../core/slot-ext.ts'
import type { AgentNames } from '../core/agent-names.ts'
import { chosenHue } from '../../app/shared/agent-color.ts'
import { slotTitle } from '../../app/shared/agent-info.ts'
import type { ReportedFailure } from '../../app/shared/external-faults.ts'
import type { SlotEventKind } from './ext-api.ts'
import { chmod, mkdir, readFile, stat as statAsync } from 'node:fs/promises'
import { watch, type FSWatcher } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { AttentionState, IDLE_MS, attentionOptions, parseAttentionReport, parseSoulReports, type SoulReport } from './attention.ts'
import { memoryChanged, sampleProcessTable, systemMemory, treeBytes } from './memory.ts'
import { checkKill, describeAge, describeCapReason, describeUnconfirmed, ScreenProgress, type Missing } from './stop-guard.ts'
import '../agents/load.ts'
import { agentChoices, agentRegistry, isAgentName, withAgentLaunch } from '../agents/registry.ts'
import { sameLeadArgs } from '../agents/led-claude.ts'
import { shellAdapter } from '../agents/shell.ts'
import type { AgentAdapter, LaunchPlan } from '../agents/types.ts'
import type { AgentName, Binding, RunInfo, SlotCreator, SlotMeta, SlotWant, TetherEvent } from '../core/event.ts'
import { typedLineStep } from '../core/session-facts.ts'
import { isSameProcess, pidExists, processStartTime } from '../core/liveness.ts'
import { canonicalDir, pausePath, slotAnswerPath, slotAttentionPath, slotEventsPath, slotMetaPath, slotPauseReportPath, slotPauseRequestPath, slotRondaPath, slotRunPath, slotsDir } from '../core/paths.ts'
import { cliScript } from '../core/tab-env.ts'
import { settleMcpState } from './mcp-state.ts'
import { RONDA_MCP_SERVER as RONDA_SERVER_NAME, RondaChannel, rondaChannelOf, showsConfirm, type RondaChannelAgent } from './ronda-channel.ts'
import type { ChannelConfirm } from '../agents/registry.ts'
import { applyChange, buildChannelText, criterionStimulus, ENV_RONDA_TEST_SECONDS, flatText, parseRonda, RondaError, type Ronda, type RondaChange } from './ronda.ts'
import { RONDA_TOOL_FORCE, type RondaOffReply, type RondaOps, type RondaSetReply } from './ronda-tools.ts'
import { answerMore, applyReportLine, buildRequestText, buildResumeText, canTransition, dueEntries, hasten, isLive, isPauseSeen, markInterrupted, markWithUser, newEntry, normalizeDeadlineMs, parsePauseFile, PAUSE_EXT, PAUSE_LOOK_REQUEST, PAUSE_NOTICE_REQUEST, requestDeadlineOf, transition, withSeen, type PauseBatch, type PauseEntry, type PauseSeen } from './pause.ts'
import { isProfileAgent, isUnsafe, ProfileError, ProfileStore, slotProfile, snapshotProfile, type Profile, type ProfileInput, type SlotProfile } from '../core/profile.ts'
import { readEventsFrom, scanSlotsAsync } from '../core/store-async.ts'
import { assertSlotId, currentBinding, parseEventLine, parseEvents, parseRunInfo, parseSlotMeta, randomSlotId, serializeMeta, serializeRun, SLOT_ID_RE, type EventsRead, type SlotsScan } from '../core/store-model.ts'
import { SlotStore } from '../core/slot-store.ts'
import { isAgentExecutor, setAgentExecutor } from '../agents/agent-exec.ts'
import { createExecutor, type Executor } from '../exec/executor.ts'
import { encode, guessId, LineParser } from './ndjson.ts'
import { forBroadcast } from './env-names.ts'
import { clientProof, daemonProof, discardKeyFile, fillKeyFile, folderIsPrivate, isNonce, newNonce, pipeKeyPath, prepareKeyFile, sameProof, servedHome, servePipeHome, unservePipeHome } from './pipe-key.ts'
import { isPortalCredential } from './handshake.ts'
import { SessionsIndex } from './sessions-index.ts'
import { ContextService } from './context-service.ts'
import { runQuery } from './sessions-query.ts'
import { withAge } from '../context/view.ts'
import { LAST_ANSWER_REQUEST } from '../remote/peek.ts'
import { PIPE_REACH, remoteMayAct, remoteMayObserve, remoteMayRequest, remoteMaySend } from '../remoted/reach.ts'
import {
  KILL_STALL_MS,
  KILL_WAIT_CAP_MS,
  MIN_AGENT_AGE_MS,
  PROTOCOL_VERSION,
  type ClientMessage,
  type DaemonMessage,
  type ErrorCode,
  type Event,
  type Reply,
  type Request,
  type SlotKind,
  type SlotState,
  type SlotStatus,
  type StopWhy,
} from './protocol.ts'
import { PROBE_NAME, runProbe } from './probe.ts'
import { commandLineLength, killTree, spawnPty, type PtyExit, type PtyHandle } from './pty.ts'
import { describePlanFailure, errorText, explainSpawnFailure } from './spawn-failure.ts'
import { Scrollback } from './scrollback.ts'
import { HostClient } from '../procd/client.ts'
import { PanelHost, type PanelCallbacks, type PtySize } from './panel-host.ts'
import { PTYD_TARGET, ptydKeyHome, ptydPipePath } from '../ptyd/paths.ts'
import { UserSettings } from '../core/user-settings.ts'
import { treeValueAt } from '../../app/shared/settings-file.ts'
import { limiter, mapLimit } from '../core/limit.ts'
import { perf } from '../core/perf.ts'
import { ECHO_INCIDENT_MS, PROBE_TTL_MS, extendProbe, isSlow, parseProbe, stamp, type Probe } from '../core/perf-probe.ts'
import { busyWait, DEBUG_BLOCK_MAX_MS } from './debug-block.ts'
import { procdPipePath, type HostRun } from '../procd/protocol.ts'
import { osUser, ProcManager, type GuardOptions, type ProcBeing } from './proc-manager.ts'
import { AfarCaps } from './afar-caps.ts'
import { ownerName, ProcError, WAIT_MAX_MS, type ProcAuthor, type ProcBy } from './procs.ts'
import { DoorHost } from './door/host.ts'
import { paneFunctions, type PaneFunctionsDeps } from './functions/panes.ts'
import { processFunctions, type ProcAskRequest } from './functions/processes.ts'
import { reserveFunctions, type ReserveFunctionsDeps } from './functions/reserve.ts'
import { profileFunctions, type ProfileFunctionsDeps } from './functions/profiles.ts'
import { retentionDaysIn, retentionMsOf } from '../../app/shared/resource-life.ts'
import { typingOf } from './door/typing.ts'
import { countsAsTyping } from './door/user-presence.ts'
import { isPaneAsker, parseAsker, type Asker } from './asker.ts'
import { askerClassOf, askerRefusal, askerRefusalMessage, BEING_PANE_EVENTS, BEING_PANE_RULES, madeByAgent, type AskerIdentity } from './asker-guard.ts'
import { bornOf, originOf, type OfBeing } from './beings/origin.ts'
import { DoorError, type DoorReplyBody, type DoorSeams, type InputMark, type InputOrigin, type SlotCreateInput, type SlotPort } from './door/port.ts'
import { callOver } from './door/ext-requests.ts'
import type { ActAuthor } from './door/types.ts'

/** The largest page of a `context` batch. */
const CONTEXT_PAGE_MAX = 500

/** The person's typing is written to the slot's meta at most this often. */
const PERSON_INPUT_SAVE_MS = 60_000
/** Longest emblem id a slot keeps (the app's ids are short: built-in names or `u-<time in base 36>`). */
const EMBLEM_ID_MAX = 64
/** Bounds of a slot's labels: how many, and the longest id (label-rules.ts ids are `l-<time in base 36>`). */
const LABELS_MAX = PANE_LABELS_MAX
const LABEL_ID_MAX = 64

export const DAEMON_VERSION = '0.3.8'

/** How long a claude/soul slot may stay 'starting' without its start event before it counts as running anyway. */
const READY_FALLBACK_MS = 15_000
/** Panes named in one line of the persisted ruler (about 3 KB a minute at the cap). */
const SLOT_MEMORY_CAP = 64
/** Period of the memory sample. One PowerShell process-table query for all slots costs ~0.9 s wall / ~0.9 s CPU on Windows (385 processes), so 60 s keeps it near 1.5 % of one core. */
export const MEMORY_INTERVAL_MS = 60_000
export { KILL_STALL_MS, KILL_WAIT_CAP_MS, MIN_AGENT_AGE_MS }
/** Agent processes allowed in 'starting' at the same time (PRD RA8); the rest wait as 'queued'. */
export const MAX_STARTING = 3
/** Boot relaunches of a `want: 'run'` slot in a row that did not prove healthy before the boot stops relaunching it. */
export const MAX_BOOT_TRIES = 3
/** A run that lived this long proved healthy (its slot's crash-loop count is cleared); checked at its exit, no timer. */
export const BOOT_HEALTHY_MS = 60_000
/** Keys held for a slot whose pty is not up yet (bytes); the excess is dropped and counted. */
export const INPUT_QUEUE_MAX_BYTES = 64 * 1024
/**
 * While keys keep coming from afar, the slot's state carries their instant again at most this often (`SlotState.afar`): the
 * app's mark "typing from afar" reads the instant and lets it age by its own clock, so each key is not an event to every client.
 */
export const AFAR_TYPED_REFRESH_MS = 2_000
/**
 * Keys from afar into one slot with no pause longer than this form one burst: one line in tetherd.log per burst (byte count and
 * first/last instant, never the keys), so the record tells what came from afar from what was typed at the machine. Closed lazily.
 */
export const AFAR_BURST_GAP_MS = 10_000

/** Args appended to every launch of an agent by this daemon, from `TETHER_CLAUDE_ARGS` / `TETHER_SOUL_ARGS`
 *  (whitespace-separated). The app's dialog has no args field; this is how a dev/E2E run pins `--model haiku`. */
export function defaultAgentArgs(agent: AgentName, env: NodeJS.ProcessEnv = process.env): string[] {
  const name = agentRegistry.get(agent)?.envArgsVar ?? `TETHER_${agent.toUpperCase().replace(/-/g, '_')}_ARGS`
  const raw = env[name]?.trim()
  return raw ? raw.split(/\s+/) : []
}
/** The "summary changed" push goes out at most this often (trailing). */
const SESSIONS_PUSH_MS = 1_000
const WATCH_DEBOUNCE_MS = 100
/** Boot: slots whose files load at once (each read is async; the sync fold of one slot is well under a millisecond). */
/** Pause between listening and the first slot load, so the clients that reconnect at once hear the loads as state broadcasts. */
const HYDRATE_GRACE_MS = 50
const HYDRATE_CONCURRENCY = 6
/** Boot: transcript lookups for titles in flight at once (each may list the projects directory). */
const TITLE_LOOKUPS = 4
/** A subagent marker older than this no longer counts (its SubagentStop was lost: a crash, a kill). */
const BG_MAX_AGE_MS = 6 * 60 * 60_000
/** Pause resume: slots typed into at once (the gap between the text and the Enter is the engine's typing). */
const PAUSE_RESUME_PARALLEL = 3
/** Pause deadline: a slot the person is typing in (or whose process is still coming up) is tried again after this long. */
const PAUSE_RETRY_MS = 5_000
/** Pause deadline: the last-answer read of an interrupted agent gives up after this long (the entry closes without a note). */
const PAUSE_LAST_ANSWER_MS = 5_000
/** Last answers read at once after an order: file reads, off the loop. */
const PAUSE_NOTE_PARALLEL = 16
/** After an order: when the screen is first looked at, and how long after a look that did not see the stop the last one comes. */
const PAUSE_LOOK_AFTER_MS = 2_000
const PAUSE_LOOK_AGAIN_MS = 3_000
/** The looks one order gets. */
const PAUSE_LOOKS = 2
/** Screens read at once: under the readers' own limit, so none is thrown out while another is read. */
const PAUSE_LOOK_PARALLEL = 4
/** A ring longer than this is not read whole by a look (ConPTY only: it paints the whole screen when asked). */
const PAUSE_WHOLE_RING_CHARS = 64 * 1024
/** A look that takes longer than this counts as `unread`. */
const PAUSE_LOOK_MS = 5_000
/** While notes and looks come in, the batch is written and broadcast at most this often. */
const PAUSE_SAVE_GAP_MS = 500
/**
 * Pause resume of a released (hibernated) slot: how long the woken agent has to be ready for text. Covers the start queue,
 * the terminal host coming up (PANEL_HOST_ENSURE_MS) and the ready fallback (READY_FALLBACK_MS), with room for a loaded machine.
 */
export const PAUSE_RESUME_READY_MS = 60_000
/** Pause resume of a released slot: how often the one waiting resume looks at the woken agent. */
const PAUSE_RESUME_POLL_MS = 200
/** A due ronda re-checks a busy agent (or one whose channel is not connected) this often. */
const RONDA_RETRY_MS = 2_000
/** Screen kept while looking for the channel's start dialog (chars of raw output). */
const CONFIRM_SCREEN_MAX = 16_000
/** Gap between seeing the dialog and answering it (the TUI must have finished drawing and be reading keys). */
const CONFIRM_DELAY_MS = 400
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const DEFAULT_COLS = 120
const DEFAULT_ROWS = 30
/** How long a launch waits for a tether-ptyd it had to start. */
const PANEL_HOST_ENSURE_MS = 20_000
/** A connection that has not completed its hello by then is dropped (the clients send it at once; see onConnection). */
export const HELLO_TIMEOUT_MS = 10_000

/**
 * Whether NEW panes are launched in the terminal-pane host (tether-ptyd) instead of inside tetherd: TETHER_PANEL_HOST=1|0
 * in tetherd's environment wins, else `daemon.panelHost` in settings.json, else on. Read once, at boot (the settings tree is the
 * snapshot's, loaded before the daemon listens).
 */
export function panelHostEnabled(settings: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.TETHER_PANEL_HOST?.trim()
  if (v === '1') return true
  if (v === '0') return false
  return treeValueAt(settings, 'daemon.panelHost') !== false
}

/** `extensions.for-agents.denyPermissionPrompts` in settings.json (the old `agents.claude.denyPermissionPrompts` still counts when it is unset): in bypass mode, tether refuses Claude's permission cards for the person. Default on. */
export function denyPermissionPromptsEnabled(settings: Record<string, unknown>): boolean {
  return (treeValueAt(settings, 'extensions.for-agents.denyPermissionPrompts') ?? treeValueAt(settings, 'agents.claude.denyPermissionPrompts')) !== false
}

export interface DaemonOptions {
  /** The pipe's key, once drawn, as written to its file: for whoever must keep it out of what it writes. */
  onKey?: (key: string) => void
  home: string
  pipe: string
  log?: (msg: string) => void
  /** Called after a client's `shutdown` request has been honoured (PTYs killed, server closed). */
  onShutdown?: () => void
  /** Replaces an agent's adapter (tests: a fake that launches an inert process instead of the agent). */
  adapters?: Partial<Record<AgentName, AgentAdapter>>
  /** Daemon extensions' launch middlewares (TetherDaemon.launch.use), applied in order to every agent/shell plan. */
  transformPlan?: (plan: LaunchPlan, meta: SlotMeta, state?: SlotState) => LaunchPlan | Promise<LaunchPlan>
  /** Slot lifecycle for daemon extensions (TetherDaemon.onSlot). */
  onSlot?: (kind: SlotEventKind, slot: SlotState) => void
  /** The extensions that failed, read at each hello: the app gets them. */
  extFailed?: ReportedFailure[]
  /** The build of each installed extension this process started with (id → digest): the app keeps those folders. */
  extBuilds?: Record<string, string>
  /** The registry of last names seen per slot (src/core/agent-names.ts): the daemon teaches it every tab title and answers `agent-names` from it. */
  agentNames?: AgentNames
  /** Brings the agent registry in step with what is on disk now (src/daemon/reload-agents.ts); `agents-reload`. Answers the active extensions. */
  reloadAgents?: () => Promise<readonly string[] | void>
  /** Overrides READY_FALLBACK_MS (tests). */
  readyFallbackMs?: number
  /** Overrides HELLO_TIMEOUT_MS (tests). */
  helloTimeoutMs?: number
  /** Overrides AFAR_BURST_GAP_MS (tests). */
  afarBurstGapMs?: number
  /** How often a running Claude slot's title is polled from its transcript (tests shorten it). */
  titlePollMs?: number
  /** Overrides the slots' scrollback size in characters (tests: a ring that overflows in seconds). */
  scrollbackChars?: number
  /** Overrides MIN_AGENT_AGE_MS (tests); 0 disables the young-agent guard. */
  minAgentAgeMs?: number
  /** Overrides KILL_WAIT_CAP_MS (tests). */
  killWaitCapMs?: number
  /** Overrides PAUSE_RESUME_READY_MS (tests). */
  pauseResumeReadyMs?: number
  /** How often live slots' memory is sampled (default MEMORY_INTERVAL_MS); 0 turns the sampler off (tests). */
  memoryIntervalMs?: number
  /** Ronda intervals in seconds are accepted (tests); default: TETHER_RONDA_TEST_SECONDS=1 in the daemon's env. */
  rondaAllowSeconds?: boolean
  /** How often a due ronda re-checks a busy agent (default RONDA_RETRY_MS). */
  rondaRetryMs?: number
  /**
   * How the ronda's channel is offered to an agent (undefined = it has none). Default: the agent's contribution (`channel`,
   * or `channelPlan` and `rondaPlan`, with `mcp.http`: rondaChannelOf), except for agents whose adapter is overridden (test
   * fakes speak no MCP unless the test says so here).
   */
  channelOf?: (agent: AgentName) => RondaChannelAgent | undefined
  /** tether-procd's pipe (default: procdPipePath of this daemon's pipe). */
  procdPipe?: string
  /** Connects to the process host (tests: one running in process, never launched). Default: HostClient, launching tether-procd detached. */
  connectProcHost?: (launch: boolean) => Promise<HostClient>
  /** How long a lost host connection is retried before its processes count as lost (default HOST_RECONNECT_MS). */
  procHostReconnectMs?: number
  /** Tests: the clock of the processes' lifecycle (stopped and reserved expire by it) and how often the purge runs. */
  procNow?: () => number
  procPurgeEveryMs?: number
  /** How often the process leases are swept (tests; default LEASE_SWEEP_MS). */
  procLeaseSweepMs?: number
  /** Launch new panes in the terminal-pane host. Default: panelHostEnabled(settings), once the settings snapshot is loaded. */
  panelHost?: boolean
  /**
   * Connects to the terminal-pane host (tests: one running in process, never launched). `launch` false: undefined when no
   * host answers; true: launches it first when needed. Default: HostClient on ptydPipePath, launching tether-ptyd detached.
   */
  connectPanelHost?: (launch: boolean) => Promise<HostClient | undefined>
  /** Tests: told about every disk read the daemon makes to follow the slots' files (what was read, and for which slot). */
  fsProbe?: (op: FsProbeOp, slotId?: string) => void
  /**
   * Boot: `startDaemon` returns once the daemon listens (slots known by their meta, status and run), while each slot's events,
   * binding, title and ronda load in the background (`Daemon.hydrated()` settles when all are in). Default false: `startDaemon`
   * also waits for that, so a test sees the settled state; tetherd itself passes true.
   */
  backgroundBoot?: boolean
  /**
   * The process' executor (tetherd passes its own and closes it itself). Default: one of the daemon's own, inline unless
   * TETHER_EXECUTOR=worker, closed by `close`/`abandon`.
   */
  executor?: Executor
  /** tetherd's snapshots of profiles.json and settings.json, shared with its extension host. Default: the daemon's own, on its executor. */
  profileStore?: ProfileStore
  userSettings?: UserSettings
  /** The agent door (door/host.ts): the daemon attaches its SlotPort to it and calls its hooks. Default: a door of its own, inert. */
  door?: DoorSeams
  /** The ceilings on what is made from afar (RR5 M-2, afar-caps.ts; tests lower them). Default: AFAR_CAPS. */
  afarCaps?: AfarCaps
  /**
   * The context service (context-service.ts): the daemon tells it every slot state and lifecycle event. tetherd passes the one
   * its extensions read as `api.context`. Default: one of the daemon's own, on its executor, disposed by `close`.
   */
  context?: ContextService
}

/** The disk reads `fsProbe` reports: the boot scan of slots/, an events file (whole or from an offset), a slot's marker listing and stats, a run file, the hook's attention and pause reports, a start's folder check. */
export type FsProbeOp = 'slots:scan' | 'events:full' | 'events:tail' | 'markers:list' | 'markers:stat' | 'run:read' | 'ronda:read' | 'attention:read' | 'pause:read' | 'cwd:check'

export interface Daemon {
  readonly home: string
  readonly pipe: string
  readonly pid: number
  slots(): SlotState[]
  /** Cheap counts for the persisted ruler: slots with a live process, and slots known (no state is built). */
  slotCounts(): { live: number; total: number }
  /** For the persisted ruler: MB of each live slot from the last memory sample (no new sample), the biggest SLOT_MEMORY_CAP. */
  slotMemory(): Record<string, number>
  /** The server still accepts connections and is not closing (the state can be trusted). */
  listening(): boolean
  /** The agents this boot adopted from the previous tetherd, still in that same run. */
  adopted(): string[]
  /** Settles when every slot known at boot has its events, binding, title and ronda loaded (a slot is also loaded on demand, ahead of this, when a request needs it). */
  hydrated(): Promise<void>
  /** Kills every PTY tree, drops the clients and closes the server. */
  close(): Promise<void>
  /** Tests: closes like a hard death would (server, clients, host connection) WITHOUT stopping any slot. */
  abandon(): Promise<void>
}

/** A reason as typed, flattened to one line; undefined when empty. */
function optText(v: unknown): string | undefined {
  const t = typeof v === 'string' ? flatText(v) : ''
  return t || undefined
}

/** The guard part of a stop / restart / forget: `waitMs` within 0..5 min, `force` a reason that is not empty. */
function guardOf(req: { waitMs?: unknown; force?: unknown; override?: unknown }): GuardOptions {
  const g: GuardOptions = {}
  if (req.override === true) g.override = true
  if (req.waitMs !== undefined) {
    if (typeof req.waitMs !== 'number' || !Number.isFinite(req.waitMs) || req.waitMs < 0) throw new RequestError('bad-request', 'waitMs inválido')
    if (req.waitMs > WAIT_MAX_MS) throw new RequestError('bad-request', 'espera longa demais: o máximo é 5m')
    g.waitMs = req.waitMs
  }
  if (req.force !== undefined) {
    const reason = optText(req.force)
    if (!reason) throw new RequestError('bad-request', 'forçar pede um motivo: --force "motivo" (ele chega a quem usa)')
    g.force = reason
  }
  if (g.force !== undefined && g.waitMs !== undefined) throw new RequestError('bad-request', 'escolha esperar (--wait) ou forçar (--force), não os dois')
  return g
}

/** A stop's `why`: absent is 'end' (the CLI, the door, clients from before it existed); anything else is refused. */
function stopWhyOf(v: unknown): StopWhy {
  if (v === undefined || v === 'end') return 'end'
  if (v === 'hibernate' || v === 'suspend' || v === 'quit') return v
  throw new RequestError('bad-request', 'why inválido: end, hibernate, suspend ou quit')
}

class RequestError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/** Typing in a slot (as the app's gestures see it) blocks the remote client's stop, restart and forget of it (RR6 B-4); other clients are not held. */
function refuseWithUser(door: DoorSeams, client: { kind?: string }, slotId: unknown): void {
  if (client.kind === 'remote' && typeof slotId === 'string' && door.userFree?.(slotId) === false) throw new RequestError('with-user', 'a pessoa está usando esta guia agora')
}

interface Slot {
  /** The tail of the last `paneExit` (the final events read, then the verdict and the broadcast); a stop answers after it. */
  exitTail?: Promise<void>
  meta: SlotMeta
  status: SlotStatus
  binding?: Binding
  title?: string
  error?: { code: ErrorCode; message: string }
  pty?: PtyHandle
  /** `pty` lives in the terminal-pane host (tether-ptyd), not in this process. */
  ptyHosted?: true
  /** A launch waiting for the terminal-pane host: holds the slot's 'starting' seat; a start or stop meanwhile waits for it. */
  launching?: Promise<void>
  /** ISO time of the last spawn; a start event at/after it confirms the agent is up. */
  spawnedAt?: string
  /** Epoch ms at which this run's process was seen to exist (pid known): the young-agent guard counts age from here. */
  aliveSince?: number
  /** What the last stop of this run still lacked when its wait ran out and it killed anyway (cleared at spawn). */
  capKill?: { missing: Missing[]; waitedMs: number }
  /** Why the run ended `unconfirmed`, in words (cleared at spawn); sent to clients in the state. */
  whyUnconfirmed?: string
  readyTimer?: NodeJS.Timeout
  /** The choice the queued start was asked with (status 'queued' only). */
  queuedChoice?: 'resume' | 'new'
  /** Stops the adapter's title watch (running claude slots). */
  stopTitleWatch?: () => void
  /** The text the pane's tab showed when the extensions last heard of the slot (slotTitle): a different one is a `changed`. */
  tabTitle?: string
  /** A `set-profile` restart in progress (waiting for the agent's minimum age, or relaunching). */
  restarting?: true
  /** A stop is waiting for the agent to be old enough to kill (see MIN_AGENT_AGE_MS). */
  stopping?: true
  /** `spawnedAt` of the run tetherd asked to stop (stop, restart, teardown): its exit is not the user leaving from inside. */
  stopAskedOf?: string
  /** The run this daemon adopted from the terminal-pane host at boot: its `spawnedAt` and when it was adopted (ms). */
  adopted?: { spawnedAt: string; at: number }
  /** A relaunch of the slot (boot, or after its adopted run ended) is between its checks and its start: a second one stands down. */
  relaunching?: true
  /** Whether the CURRENT process was launched with --dangerously-skip-permissions (set at spawn). */
  runUnsafe?: boolean
  /** Why the CURRENT process took no ronda channel (RondaChannelAgent.refusal of its plan; null = no refusal). Undefined: not launched by this daemon. */
  runRondaRefusal?: string | null
  scrollback: Scrollback
  /** The pty's real size is not known (adopted from a host that does not report it): `cols`/`rows` are a guess, so nothing resizes the pty on its own until a client sizes it. */
  sizeUnknown?: true
  /** `scrollback.end` when the pty was last asked to repaint (any resize): the repaint is in the ring while `scrollback.start` has not passed it. */
  repaintAskedAt?: number
  /** Finished / waiting for the user (see attention.ts); `attentionTimer` runs the idle heuristic. */
  attention: AttentionState
  /** Working set of the process tree in MB, from the last memory sample (live slots only). */
  memoryMB?: number
  attentionTimer?: NodeJS.Timeout
  /** ts of the last hook report applied (the file is rewritten per report; older ones are ignored). */
  attentionReportTs?: string
  /** Generation of the attention report read: a read that finishes after a newer one started is dropped. */
  attentionGen?: number
  /** Generation of the pause report read (see attentionGen). */
  pauseGen?: number
  /** The agent itself was working (turn busy, not just delegating) at the last state broadcast: the pause guard's edge. */
  pauseWorking?: boolean
  /** The id of the pause batch whose entry the daemon ordered to stop: only then the end of a turn says something of the order. */
  pauseOrdered?: string
  /** A subagent-marker refresh in flight; names that change meanwhile wait in `bgCarry` for the next pass. */
  bgRunning?: true
  bgCarry?: Set<string>
  /** The markers counted in `attention.background` at the last refresh: the subagent id and the marker's mtime (ms). */
  bgLive?: { id: string; seenAt: number }[]
  /**
   * The launch before its spawn (folder check, fresh config, plan, ronda file): it holds the slot's 'starting' seat. A stop
   * clears it (and releases its waiters) and the launch ends without spawning.
   */
  preLaunch?: PreLaunch
  /** A start of this slot in flight: a second one waits for it instead of launching again. */
  startPending?: Promise<void>
  /** The wake fallback after the last background subagent ended (see AttentionState.wakeDueAt). */
  wakeTimer?: NodeJS.Timeout
  /** What the slot's events file held when last read: the file is append-only, so only the appended bytes are read again. */
  events?: EventsView
  /** `turn` and `waiting` reports read but not yet applied (see applyTurnReports). */
  turnPending?: SoulReport[]
  /** The slot's boot load (events, binding, ronda) in flight or done; undefined until something asks for it. */
  hydrating?: Promise<void>
  /** An incremental read of the events file in flight; `pullAgain`: the file changed meanwhile, read once more. */
  pulling?: Promise<void>
  pullAgain?: true
  /** The slot's ronda (persisted in <home>/slots/<id>.ronda.json); `rondaDue`: its time came and it waits for an idle agent. */
  ronda?: Ronda
  rondaDue?: boolean
  /** Key->echo probe waiting for the slot's next output (one per slot; a newer one replaces it), with its write time. */
  probe?: { probe: Probe; at: number }
  rondaTimer?: NodeJS.Timeout
  /** Keys that arrived while the slot had no pty yet (see queueInput); written in order once it has one. */
  inputQueue?: { items: { data: string; probe?: unknown; arrive: number }[]; bytes: number; overflowed?: true }
  /** Bytes of input dropped because the queue was full (all runs of this daemon); logged once per slot. */
  inputDropped?: number
  /** Looking for the channel's start dialog: until it is answered once or the run reports its start. */
  confirmWatch?: { spec: ChannelConfirm; screen: string }
  attached: Set<Client>
  /**
   * Connections that only watch the slot (attach `observe`). Kept apart from `attached` on purpose: they get the output and
   * the size, but nothing that reads `attached` ("is somebody looking at this pane") may ever count them.
   */
  observers: Set<Client>
  /** When keys last came from a `remote` connection observing the slot (epoch ms); cleared when no such connection observes it. */
  afarTypedAt?: number
  /** The `afarTypedAt` the clients were last told (the state is broadcast again at most every AFAR_TYPED_REFRESH_MS of typing). */
  afarSaidAt?: number
  /** The open burst of keys from afar (AFAR_BURST_GAP_MS): present only while one is open; its line is written when it closes. */
  afarBurst?: { from: number; to: number; bytes: number }
  /** Text typed and not yet submitted while the slot has no conversation start (capped; dropped at the first submission). */
  pendingLine?: string
  /** Epoch ms of the last write of `meta.lastPersonInputAt` to disk: the person's typing is saved at most once per PERSON_INPUT_SAVE_MS. */
  personSavedAt?: number
  cols: number
  rows: number
}

/**
 * The part of a slot's events file the daemon keeps: the events from the last `start` on (all that `currentBinding` needs),
 * the timestamp of the very last one, and where the next read resumes (a byte offset on a line start).
 */
interface EventsView {
  resume: number
  kept: TetherEvent[]
  lastTs?: string
  /** The unterminated last line, read as an event when it parses (it counts until its newline arrives). */
  fragment: string
  transient?: TetherEvent
}

/** One launch's pre-spawn phase: identity for cancellation; `done` settles when it ends (spawned, failed or cancelled). */
interface PreLaunch { done: Promise<void>; release(): void }

/** A live run of the terminal-pane host held for a slot at boot (see holdAdoptions); `release` frees the slot's `launching`. */
interface Adoption {
  slot: Slot
  run: HostRun
  prior: { status: SlotStatus; error?: { code: ErrorCode; message: string } }
  release(): void
}

interface Client {
  socket: Socket
  parser: LineParser
  attached: Set<string>
  /** The slots this connection observes (attach `observe`); a slot is in `attached` or here, never both. */
  observing: Set<string>
  /** Background processes whose output this client watches (proc-attach). */
  procsWatched: Set<string>
  /** From the hello: 'app' | 'cli' | 'test' | 'remote' ('remote' only with the portal's credential, else 'cli'). */
  kind?: string
  /** This connection's number in this tetherd (never reused): lets an extension answer only the connection that asked. */
  conn: number
  /** From the hello: reads hosted panes straight from tether-ptyd, so no `data` or scrollback of them goes to it. */
  direct?: true
  /** The hello was answered `ok` (its proof checked): only then does the client get events and answers to anything else. */
  greeted?: true
  /** The nonces of this connection's `auth`, waiting for the hello's proof (used once). */
  challenge?: { client: string; daemon: string }
  /** Close the connection once the reply in flight is written (a refused hello). */
  closeAfterReply?: true
  /** From the hello: the pane of this tetherd (or the background process of an agent) the client runs in. Only then is the connection guarded (asker-guard.ts). */
  asker?: Asker
  /** The being its pane last turned out to come from: what still counts once that pane is forgotten. */
  ofBeing?: string
  /** A dropped keystroke of a guarded connection was logged: once is enough. */
  dropLogged?: true
  /** Drops the connection when the hello does not come (cleared by it). */
  helloTimer?: NodeJS.Timeout
}

export async function startDaemon(opts: DaemonOptions): Promise<Daemon> {
  const d = new DaemonImpl(opts)
  await d.listen()
  if (!opts.backgroundBoot) await d.hydrated()
  return d
}

/** The pane that acts, an agent's or a being's: undefined for the person and for one that proved nothing. */
const agentIn = (who: AskerIdentity | undefined): string | undefined => who?.who === 'agent' ? who.slotId : who?.who === 'being' ? who.pane : undefined

/** As the hello says it: for the client, a being is an agent. */
const actsAs = ({ who }: AskerIdentity): 'person' | 'agent' | 'unproven' => who === 'being' ? 'agent' : who

const unknownSlot = (slotId: unknown): RequestError => new RequestError('unknown-slot', `slot desconhecido: ${String(slotId)}`)

/** The being a function's caller is, for the recipes it gives. */
function procBeing(door: DoorSeams, id: string | undefined): { being?: ProcBeing } {
  return id === undefined ? {} : { being: { id, isolated: door.sees?.(id, 'person', 'person') !== true } }
}

class DaemonImpl implements Daemon {
  readonly home: string
  readonly pipe: string
  readonly pid = process.pid
  private readonly log: (msg: string) => void
  private readonly onShutdown: (() => void) | undefined
  private readonly extFailed: DaemonOptions['extFailed']
  private readonly extBuilds: DaemonOptions['extBuilds']
  private readonly server: Server
  private readonly clients = new Set<Client>()
  private connSeq = 0
  private readonly slotMap = new Map<string, Slot>()
  private watcher: FSWatcher | undefined
  private readonly pending = new Map<string, NodeJS.Timeout>()
  /** The background load of the slots known at boot (see hydrateAll). */
  private booting: Promise<void> = Promise.resolve()
  private readonly titleLookups = limiter(TITLE_LOOKUPS)
  /** Slots whose events file changed since their debounce timer was armed (a change of the slot's .json alone needs no read). */
  private readonly eventsDirty = new Set<string>()
  /** Per slot, its subagent markers (`<slot>.bg.<id>` -> mtime) as the watcher reported them; a slot with no entry is unknown and gets listed once. */
  private readonly bgMarkers = new Map<string, Map<string, number>>()
  /** Marker files the watcher reported since the slot's last debounce. */
  private readonly bgTouched = new Map<string, Set<string>>()
  private readonly bgListing = new Map<string, Promise<Map<string, number>>>()
  private readonly fsProbe: ((op: FsProbeOp, slotId?: string) => void) | undefined
  /** The door to the disk: every file this daemon writes by itself goes through the store (memory first, the io lane behind). */
  private readonly executor: Executor
  private readonly ownExecutor: boolean
  private readonly store: SlotStore
  /** Slots forgotten by this daemon: none of their files is written again, and the watcher never adopts them back. */
  private readonly forgotten = new Set<string>()
  /** Slots whose run file this daemon wrote (dropping it then needs no read). */
  private readonly ownRuns = new Set<string>()
  /** Test overrides; everything else comes from the agent registry at the time of use. */
  private readonly adapterOverrides: Partial<Record<AgentName, AgentAdapter>>
  private readonly transformPlan: ((plan: LaunchPlan, meta: SlotMeta, state?: SlotState) => LaunchPlan | Promise<LaunchPlan>) | undefined
  private readonly onSlot: ((kind: SlotEventKind, slot: SlotState) => void) | undefined
  private readonly agentNames: AgentNames | undefined
  private readonly reloadAgents: (() => Promise<readonly string[] | void>) | undefined
  private readonly readyFallbackMs: number
  private readonly helloTimeoutMs: number
  private readonly afarBurstGapMs: number
  /** The pipe key (pipe-key.ts), drawn and written once this daemon owns the pipe; `auth` waits for it. */
  private pipeKey: Promise<Buffer> = new Promise(() => {})
  private readonly minAgentAgeMs: number
  private readonly killWaitCapMs: number
  private readonly pauseResumeReadyMs: number
  private readonly titlePollMs: number | undefined
  private readonly scrollbackChars: number | undefined
  private readonly memoryIntervalMs: number
  private readonly rondaAllowSeconds: boolean
  private readonly rondaRetryMs: number
  private readonly channelOf: (agent: AgentName) => RondaChannelAgent | undefined
  /** The ronda's channel: the daemon's own MCP server, one route per slot. */
  private readonly rondaChannel: RondaChannel
  private memoryTimer: NodeJS.Timeout | undefined
  private memorySampling = false
  private memoryKick: NodeJS.Timeout | undefined
  /** <home>/profiles.json, re-read when it changes on disk (the CLI edits it while tetherd runs). */
  private readonly profileStore: ProfileStore
  private readonly onKey: DaemonOptions['onKey']
  /** settings.json, in memory like the profiles: reloaded by the executor, awaited fresh at every launch. */
  private readonly userSettings: UserSettings
  /** Slots waiting for a 'starting' seat, in request order. */
  private readonly queue: Slot[] = []
  private closing = false
  /** The sessions index: one entry per slot, updated where a slot's state is built (load, broadcastState, forget); never rebuilt by a scan. */
  private readonly sessions = new SessionsIndex()
  /** The last state indexed per slot: what the sessions query reads (kept, so the query's per-object search cache holds). */
  private readonly sessionStates = new Map<string, SlotState>()
  /** The one timer of the "summary changed" push: set only while a push is pending. */
  private sessionsTimer: NodeJS.Timeout | undefined
  private sessionsPushedV = 0
  private sessionsPushedAt = 0
  /** The pause batch (<home>/pause.json); a closed one is kept on disk but not here. */
  private batch: PauseBatch | undefined
  /** This process' OS start time: goes into every run file so a later tetherd can tell this one is gone. */
  private startedAt = new Date().toISOString()
  /** Background processes (tether proc): the model and the link to tether-procd. */
  private readonly procs: ProcManager
  /** Who watches each background process' output (one host attachment per name, shared). */
  private readonly procWatchers = new Map<string, Set<Client>>()
  /** New panes go to tether-ptyd (read once at boot; panes already running stay where they are). */
  private panelHostOn: boolean
  /** `DaemonOptions.panelHost` when given: the settings never override it. */
  private readonly panelHostForced: boolean | undefined
  private readonly connectPanelHost: (launch: boolean) => Promise<HostClient | undefined>
  /** The link to tether-ptyd, created at the first hosted launch. */
  private panelHost: PanelHost | undefined
  /** The probe terminal in course: callers meanwhile share it. */
  private probing: Promise<void> | undefined
  /** pid of the tether-ptyd last connected to (from its hello). */
  private panelHostPid: number | undefined
  /** The agent door's hooks (door/port.ts); no-ops while no door service is on. */
  private readonly door: DoorSeams
  private readonly context: ContextService
  private readonly ownContext: boolean
  /** The ceilings on what is made from afar: here, the live one on a `remote` client's start of a slot made from afar. */
  private readonly afarCaps: AfarCaps

  constructor(opts: DaemonOptions) {
    this.home = opts.home
    this.pipe = opts.pipe
    const sink = opts.log
    this.log = sink ? (msg: string) => perf.timed('log', () => sink(msg)) : () => {}
    this.onShutdown = opts.onShutdown
    this.extFailed = opts.extFailed
    this.extBuilds = opts.extBuilds
    this.adapterOverrides = { ...opts.adapters }
    this.transformPlan = opts.transformPlan
    this.onSlot = opts.onSlot
    this.agentNames = opts.agentNames
    this.reloadAgents = opts.reloadAgents
    this.fsProbe = opts.fsProbe
    this.ownExecutor = opts.executor === undefined
    this.executor = opts.executor ?? createExecutor({ mode: process.env.TETHER_EXECUTOR === 'worker' ? 'worker' : 'inline', log: this.log })
    setAgentExecutor(this.executor) // the launch middlewares (skills) and the doctor's resolvers reach the adapters' operations through it
    this.store = new SlotStore(this.executor, { log: this.log })
    this.readyFallbackMs = opts.readyFallbackMs ?? READY_FALLBACK_MS
    this.helloTimeoutMs = opts.helloTimeoutMs ?? HELLO_TIMEOUT_MS
    this.afarBurstGapMs = opts.afarBurstGapMs ?? AFAR_BURST_GAP_MS
    this.minAgentAgeMs = opts.minAgentAgeMs ?? MIN_AGENT_AGE_MS
    this.killWaitCapMs = opts.killWaitCapMs ?? KILL_WAIT_CAP_MS
    this.pauseResumeReadyMs = opts.pauseResumeReadyMs ?? PAUSE_RESUME_READY_MS
    this.titlePollMs = opts.titlePollMs
    this.scrollbackChars = opts.scrollbackChars
    this.memoryIntervalMs = opts.memoryIntervalMs ?? MEMORY_INTERVAL_MS
    this.rondaAllowSeconds = opts.rondaAllowSeconds ?? process.env[ENV_RONDA_TEST_SECONDS] === '1'
    this.rondaRetryMs = opts.rondaRetryMs ?? RONDA_RETRY_MS
    this.channelOf = opts.channelOf ?? ((agent) => {
      if (this.adapterOverrides[agent]) return undefined
      return rondaChannelOf(agentRegistry.get(agent))
    })
    this.rondaChannel = new RondaChannel({
      home: opts.home,
      log: this.log,
      store: this.store,
      onChange: (slotId) => {
        const slot = this.slotMap.get(slotId)
        if (!slot) return
        this.log(`slot ${slotId}: ronda channel ${this.rondaChannel.connected(slotId) ? 'listening' : 'closed'}`)
        this.broadcastState(slot)
      },
      onLost: (slotId, lost) => this.door.mcpLost?.(slotId, RONDA_SERVER_NAME, lost),
      ops: this.rondaOps(),
    })
    this.onKey = opts.onKey
    this.profileStore = opts.profileStore ?? new ProfileStore(opts.home, this.executor, this.log)
    this.profileStore.attachWriter({ put: (p, t) => this.store.put(p, t), flush: (p) => this.store.flush(p) })
    this.userSettings = opts.userSettings ?? new UserSettings(opts.home, this.executor, process.env, this.log)
    this.panelHostForced = opts.panelHost
    this.panelHostOn = opts.panelHost ?? panelHostEnabled(this.userSettings.get())
    // The hosts' keys live in the home of the host on that pipe: this daemon's, unless the host runs in this process with
    // its own home, or TETHER_PTYD_PIPE points at one that does (TETHER_PTYD_HOME: tests).
    const hostHome = (pipe: string): string => servedHome(pipe) ?? opts.home
    this.connectPanelHost = opts.connectPanelHost ?? ((launch) => {
      const pipe = ptydPipePath(opts.pipe, opts.home)
      const keyHome = servedHome(pipe) ?? ptydKeyHome(opts.home)
      return launch
        ? HostClient.ensure({ home: opts.home, keyHome, pipe, node: process.env.TETHER_NODE?.trim() || process.execPath, env: process.env, log: this.log }, PANEL_HOST_ENSURE_MS, PTYD_TARGET)
        : HostClient.tryOpen(pipe, 5_000, { home: keyHome, log: this.log })
    })
    this.server = createServer((socket) => this.onConnection(socket))
    this.afarCaps = opts.afarCaps ?? new AfarCaps()
    const procdPipe = opts.procdPipe ?? procdPipePath(opts.pipe, opts.home)
    this.procs = new ProcManager({
      home: opts.home,
      exec: this.executor,
      store: this.store,
      log: this.log,
      broadcast: (msg) => {
        // A forgotten process takes its watchers with it: a later process of the same name is not watched (nor "seen from
        // afar") by whoever watched the old one.
        if (msg.t === 'proc-removed') this.dropProcWatchers(msg.name)
        this.broadcast(msg)
      },
      author: (by, client) => this.procAuthor(by, client),
      connectHost: opts.connectProcHost ?? ((launch) => launch
        ? HostClient.ensure({ home: opts.home, keyHome: hostHome(procdPipe), pipe: procdPipe, node: process.env.TETHER_NODE?.trim() || process.execPath, env: process.env, log: this.log })
        : HostClient.open(procdPipe, 5_000, { home: hostHome(procdPipe) })),
      openLegacyHost: () => HostClient.open(procdPipe, 5_000, { home: hostHome(procdPipe), legacy: true }),
      ...(opts.procHostReconnectMs !== undefined ? { reconnectMs: opts.procHostReconnectMs } : {}),
      allowSeconds: this.rondaAllowSeconds,
      slotExists: (slotId) => this.slotMap.has(slotId),
      slotsNamed: (name) => [...this.slotMap.values()].filter((sl) => sl.meta.name?.toLowerCase() === name.toLowerCase()).map((sl) => sl.meta.slotId),
      protectedPids: () => {
        const pids = [...this.slotMap.values()].filter((s) => s.pty && !s.pty.exit).map((s) => s.pty!.pid).filter((p): p is number => p !== undefined)
        if (this.panelHost?.connected && this.panelHostPid !== undefined) pids.push(this.panelHostPid)
        return pids
      },
      sampleSoon: () => this.kickMemory(),
      onData: (name, data) => { for (const c of this.procWatchers.get(name) ?? []) this.tell(c, { t: 'proc-data', name, data }) },
      watchedFromAfar: (name) => this.procWatchedFromAfar(name),
      afarCaps: this.afarCaps,
      // The shared retention of agent resources, read from the settings snapshot at each purge.
      retentionMs: () => retentionMsOf(retentionDaysIn(this.userSettings.get())),
      ...(opts.procNow ? { now: opts.procNow } : {}),
      ...(opts.procPurgeEveryMs !== undefined ? { purgeEveryMs: opts.procPurgeEveryMs } : {}),
      ...(opts.procLeaseSweepMs !== undefined ? { leaseSweepMs: opts.procLeaseSweepMs } : {}),
    })
    this.door = opts.door ?? new DoorHost({ log: this.log })
    this.ownContext = opts.context === undefined
    this.context = opts.context ?? new ContextService({ exec: this.executor, home: opts.home, log: this.log, compose: (...a) => this.executor.run('contextComposition', a) })
    this.door.attach(this.slotPort())
    this.door.functions?.declare(processFunctions((req, caller) => this.procAsk({ ...req, id: 0, by: caller.by } as ProcAskRequest, 'cli', () => true, procBeing(this.door, caller.verb.being?.id)), this.home))
    const person = this.personDeps()
    this.door.functions?.declare([...profileFunctions(person), ...paneFunctions(person), ...reserveFunctions(person)])
  }

  /** What the functions of the person's own things run on: the code of the requests of the same name. */
  private personDeps(): ProfileFunctionsDeps & PaneFunctionsDeps & ReserveFunctionsDeps {
    const flushed = async (batch: PauseBatch): Promise<PauseBatch> => { await this.flushPause(); return batch }
    const ronda = this.rondaOps()
    return {
      total: (id) => this.door.isolated?.(id) === false,
      log: this.log,
      profiles: async () => { await this.profileStore.fresh(); const { profiles, problem } = this.profileStore.read(); return { profiles, problem: problem !== undefined } },
      saveProfile: (input) => this.saveProfile(input),
      deleteProfile: async (id) => { await this.deleteProfile(id) },
      pane: (id) => this.stateOf(this.slot(id)),
      pause: {
        get: () => this.batch,
        remove: async (pane) => flushed(this.pauseRemove(pane)),
        cancel: async () => flushed(this.pauseCancel()),
        resume: async (panes) => flushed(this.pauseResume(panes)),
        moreAnswer: async (pane, accept) => flushed(this.pauseMoreAnswer(pane, accept)),
      },
      ronda: { get: async (pane) => ronda.get(pane), set: async (pane, change) => ronda.set(pane, change), off: async (pane, force) => ronda.off(pane, force) },
      identity: (pane, emblem, hue) => this.setIdentityById(pane, emblem, hue),
      unread: (pane, on) => this.setUnread(this.slot(pane), on),
      processes: {
        problems: () => this.procs.problemList(),
        counts: () => this.procs.resources(),
        reserved: () => this.procs.reservedList(),
        empty: (names) => this.procAct(() => this.procs.emptyReserved(names)),
        seen: (name) => this.procAct(() => this.procs.seen(name)),
      },
      perf: (since) => perf.snapshot(since),
    }
  }

  /** The slot operations the agent door drives: the same methods the pipe's requests run. */
  private slotPort(): SlotPort {
    return {
      home: this.home,
      create: async ({ meta, ...input }) => this.stateOf(await this.createSlot(input, meta)),
      start: async (slotId, choice) => {
        const slot = this.slot(slotId)
        const agent = this.door.commanderOf?.(slotId) // the door does not say for whom it starts
        if (agent !== undefined) await this.noteStarter(slot, { who: 'agent', slotId: agent })
        await this.manualStart(slot, choice)
        return this.stateOf(slot)
      },
      stop: (slotId) => this.stopById(slotId),
      sleep: (slotId, want) => this.stopById(slotId, want === 'asleep' ? 'hibernate' : 'suspend'),
      restart: (slotId) => this.restartById(slotId),
      forget: (slotId) => this.forgetById(slotId),
      rename: (slotId, name) => this.renameById(slotId, name),
      write: (slotId, data, origin, mark) => {
        const slot = this.slot(slotId)
        if (!isAlive(slot) && !this.awaitsPty(slot)) throw new DoorError('door-no-pty', `o slot ${slotId} não tem processo rodando`)
        if (origin === 'agent') this.agentUsed(slot, this.door.commanderOf?.(slotId))
        this.typeInto(slot, data, undefined, 0, origin, mark)
      },
      readScreen: (slotId, since) => {
        const slot = this.slot(slotId)
        const sb = slot.scrollback
        const r = since === undefined ? { data: sb.text(), reset: false } : sb.since(since)
        // A reader born from the whole ring when its front already fell off may miss the last full paint (Claude rewrites
        // only the cells that change): ask for one, unless the last one asked is still in the ring. The next read has it.
        if ((since === undefined || r.reset) && sb.start > 0 && !(slot.repaintAskedAt !== undefined && slot.repaintAskedAt >= sb.start)) this.repaint(slot)
        return { data: r.data, cols: slot.cols, rows: slot.rows, start: sb.start, end: sb.end, reset: r.reset }
      },
      stateOf: (slotId) => {
        const slot = this.slotMap.get(slotId)
        return slot ? this.stateOf(slot) : undefined
      },
      actingBeing: (slotId) => this.beingActing(slotId),
      paintedAt: (slotId) => this.slotMap.get(slotId)?.attention.lastPaintAt,
      list: () => this.slots(),
      isAlive: (slotId) => {
        const slot = this.slotMap.get(slotId)
        return slot !== undefined && isAlive(slot)
      },
      meta: (slotId) => this.slotMap.get(slotId)?.meta,
      saveMeta: async (slotId) => {
        const slot = this.slot(slotId)
        this.saveMeta(slot.meta)
        await this.store.flush(slotMetaPath(this.home, slotId))
      },
      seen: (slotId) => {
        const slot = this.slot(slotId)
        if (slot.attention.seen(true)) this.broadcastState(slot) // the owner clears a pending request too
      },
      signal: (slotId, kind) => {
        const slot = this.slot(slotId)
        if (slot.attention.hook(kind)) this.broadcastState(slot)
      },
      broadcastState: (slotId) => this.broadcastState(this.slot(slotId)),
      broadcast: (event, kinds) => this.broadcast(event, kinds),
      paused: (slotId) => this.pauseHolds(slotId),
      pausedSince: (slotId) => (this.pauseHolds(slotId) ? this.batch?.createdAt : undefined),
    }
  }

  /** The portrait of whoever asks for a process act: their slot when it is one of ours, else external (or the app). */
  private procAuthor(by: ProcBy | undefined, client: string | undefined): ProcAuthor {
    const label = typeof by?.as === 'string' && by.as.trim() ? by.as.trim() : undefined
    const user = typeof by?.user === 'string' && by.user ? by.user : osUser()
    // The portal acts for the person (RR5 5.2): her use is the app's, and it never carries `by` (reach.ts REMOTE_ACT_ARGS).
    if (!by && (client === 'app' || client === 'remote')) return { kind: 'app', ...(user ? { user } : {}) }
    const slotId = typeof by?.slotId === 'string' && by.slotId ? by.slotId : undefined
    const slot = slotId ? this.slotMap.get(slotId) : undefined
    const a: ProcAuthor = slot ? { kind: slot.meta.agent === 'shell' ? 'shell' : 'agent', slotId: slot.meta.slotId } : { kind: 'external', ...(slotId ? { slotId } : {}) }
    if (slot?.meta.name) a.name = slot.meta.name
    if (slot && slot.meta.agent !== 'shell') a.agent = slot.meta.agent
    if (slot?.binding?.sessionId) a.sessionId = slot.binding.sessionId
    if (user) a.user = user
    if (label) a.label = label
    return a
  }

  /** Runs a process act, turning the model's refusals into replies. */
  /** The person's app only (the reserve of agent resources): an agent's CLI or another client is refused. */
  private appOnly(kind: string | undefined): void {
    if (kind !== 'app') throw new RequestError('app-only', 'só o app da pessoa vê e mexe na reserva')
  }

  private async procAct<T>(fn: () => Promise<T> | T): Promise<T> {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof ProcError) throw new RequestError(e.code, e.message)
      throw e
    }
  }

  async listen(): Promise<void> {
    await mkdir(slotsDir(this.home), { recursive: true })
    // First of all: a key that cannot be private stops the boot here, before anything is watched, reaped or served.
    const staged = await prepareKeyFile(this.home, pipeKeyPath(this.home), this.log)
    try {
      await this.boot(staged)
    } catch (e) {
      await discardKeyFile(staged)
      throw e
    }
  }

  /** The boot once the key file is staged (`staged`): what listen does after prepareKeyFile. */
  private async boot(staged: string): Promise<void> {
    this.startedAt = (await processStartTime(process.pid)) ?? this.startedAt
    this.fsProbe?.('slots:scan')
    const scan = await scanSlotsAsync(this.home)
    const metas = scan.metas
    // Panes a previous tetherd left alive in tether-ptyd: listed now (read only), so the reaper spares them, and adopted
    // once this daemon owns the pipe (a loser of the race never touches them).
    const hostRuns = metas.length > 0 ? await this.hostRunsAtBoot() : undefined
    const ownedElsewhere = await perf.timedAsync('boot:reap', () => this.reapOrphans(new Set((hostRuns ?? []).map((r) => r.pid)), scan))
    await Promise.all([this.profileStore.fresh(), this.userSettings.fresh()])
    if (this.panelHostForced === undefined) this.panelHostOn = panelHostEnabled(this.userSettings.get())
    this.profileStore.start()
    this.userSettings.start()
    const profiles = this.profileStore.read()
    if (profiles.problem) this.log(`profiles: ${profiles.problem}`)
    perf.timed('boot:load', () => { for (const meta of metas) this.load(meta) })
    await this.seedMarkers(scan)
    this.dropDeadTemps(scan.names)
    // These two reads go before the slots' files are queued: the io lane is FIFO, and listening must not wait behind the hydration.
    await this.loadPause()
    if (process.platform !== 'win32' && await this.executor.run('exists', [this.pipe]).catch(() => false)) await this.executor.run('rm', [this.pipe]).catch(() => null)
    const adoptions = this.holdAdoptions(hostRuns ?? [], ownedElsewhere)
    // The procs' own files go first for the same reason: queued behind 200 slots, init (and so listening) would wait for the whole hydration.
    await this.procs.init()
    // Boot barrier: what the boot rewrote (reaped run files, the pause requests of listening entries) is on disk before serving.
    await this.store.flush()
    perf.start()
    this.startWatching()
    // Unix: the socket lives in the home; only the user may enter it (the socket itself is made 0600 below).
    if (process.platform !== 'win32') await chmod(this.home, 0o700).catch((e: Error) => this.log(`home: could not make it private (${e.message})`))
    try {
      await new Promise<void>((resolve, reject) => {
        this.server.once('error', reject)
        this.server.listen(this.pipe, () => {
          this.server.off('error', reject)
          resolve()
        })
      })
      if (process.platform !== 'win32') await chmod(this.pipe, 0o600)
      // Only the owner of the pipe draws the key: a tetherd that lost the race never replaces the winner's.
      this.pipeKey = fillKeyFile(pipeKeyPath(this.home), staged)
      const key = await this.pipeKey
      this.onKey?.(key.toString('hex'))
      servePipeHome(this.pipe, this.home)
      // The pause deadlines run only in the tetherd that won the pipe: a loser never interrupts anyone.
      this.armPause()
      // An open home is not refused (the key file carries its own checked ACL), but what else it holds (profiles.json with
      // its values) is as open as the folder. Said once per boot, by the tetherd that won the pipe and serves (a loser exits
      // with its own last line), off the boot's path.
      void folderIsPrivate(this.home).then((p) => { if (!p) this.log(`home: ${this.home} is not private to the user; other accounts of the machine may read what it holds (profiles, recipes)`) })
    } catch (e) {
      for (const a of adoptions) a.release()
      if (this.server.listening) this.server.close()
      throw e
    }
    this.server.on('error', (e) => this.log(`server error: ${e.message}`))
    // Hydration starts once the pipe is served, so the clients that connect first hear the loaded bindings.
    const hydration = this.hydrateAll(adoptions.map((a) => a.slot), metas)
    this.booting = hydration
    await perf.timedAsync('boot:adopt', () => Promise.all(adoptions.map((a) => this.adoptSlot(a))))
    // The adopted agents are trying to reach their MCP servers again, for about 30 s: the same ports and keys, as soon as their
    // panes are known. Only the owner of the pipe serves them (a loser of the race never gets here).
    const adopted = this.adopted()
    const served = Promise.all([
      this.rondaChannel.listen(adopted).then(
        (port) => this.log(`ronda channel served on 127.0.0.1:${port}`),
        (e: Error) => this.log(`ronda channel not served (${e.message}); the ronda is unavailable this run`),
      ),
      this.door.adopted?.(adopted),
    ])
    if (adoptions.length > 0) this.pump()
    // Slots meant to run that nothing brought back (no adoption, no other tetherd): relaunched through the queue, off the
    // boot's path. `hydrated()` settles once each of them is launched, queued or left alone.
    const relaunch = this.relaunchAtBoot(metas, ownedElsewhere)
    this.booting = Promise.all([hydration, relaunch]).then(() => undefined)
    await served
    if (this.memoryIntervalMs > 0) {
      this.memoryTimer = setInterval(perf.wrap('timer:memory', () => void this.sampleMemory()), this.memoryIntervalMs)
      this.memoryTimer.unref()
    }
    this.log(`listening on ${this.pipe} (${this.slotMap.size} slots)`)
    void this.booting.then(() => this.lookAfterBoot())
    if (this.panelHostOn) this.log('new panes launch in the terminal-pane host (tether-ptyd)')
  }

  hydrated(): Promise<void> {
    return this.booting
  }

  adopted(): string[] {
    return [...this.slotMap.values()].filter((s) => s.adopted !== undefined && s.adopted.spawnedAt === s.spawnedAt && isAlive(s) && s.meta.agent !== 'shell').map((s) => s.meta.slotId)
  }

  slotCounts(): { live: number; total: number } {
    let live = 0
    for (const s of this.slotMap.values()) if (isAlive(s)) live++
    return { live, total: this.slotMap.size }
  }

  slotMemory(): Record<string, number> {
    const sampled: Array<[string, number]> = []
    for (const s of this.slotMap.values()) if (isAlive(s) && s.memoryMB !== undefined) sampled.push([s.meta.slotId, s.memoryMB])
    return Object.fromEntries(sampled.sort((a, b) => b[1] - a[1]).slice(0, SLOT_MEMORY_CAP))
  }

  slots(): SlotState[] {
    const profiles = this.profileStore.profiles()
    return [...this.slotMap.values()].map((s) => this.stateOf(s, profiles))
  }

  // ---- profiles --------------------------------------------------------------------------------

  /** The slot's profile as it applies now (current profile, else the snapshot). */
  private profileOf(meta: SlotMeta, profiles = this.profileStore.profiles()): SlotProfile {
    return slotProfile(meta, profiles)
  }

  /** Where the adapter looks for the slot's session files (the profile may point Claude at another CLAUDE_CONFIG_DIR). */
  private lookupOf(slot: Slot): { env?: Record<string, string> } {
    const env = this.profileOf(slot.meta).launch?.env
    return env ? { env } : {}
  }

  /** Timestamp of the slot's last logged event (kept in memory by foldEvents): the best idle-since for a slot that had no turn since the daemon booted. */
  private lastEventTs(slot: Slot): string | undefined {
    return slot.events?.transient?.ts ?? slot.events?.lastTs
  }

  private stateOf(slot: Slot, profiles = this.profileStore.profiles()): SlotState {
    const s: SlotState = {
      slotId: slot.meta.slotId,
      kind: slot.meta.agent,
      cwd: slot.binding?.cwd ?? slot.meta.cwd,
      folder: slot.meta.cwd,
      status: slot.status,
    }
    if (slot.meta.name) s.name = slot.meta.name
    if (slot.pty && !slot.pty.exit) {
      if (slot.pty.pid !== undefined) s.pid = slot.pty.pid
      if (slot.ptyHosted) s.ptyHost = true
    }
    if (slot.binding) s.binding = slot.binding
    if (slot.meta.bornVersion) s.bornVersion = slot.meta.bornVersion
    if (slot.title) s.title = slot.title
    if (slot.error) s.error = slot.error
    if (slot.status === 'unconfirmed' && slot.whyUnconfirmed) s.whyUnconfirmed = slot.whyUnconfirmed
    const profile = this.profileOf(slot.meta, profiles)
    if (profile.id) s.profileId = profile.id
    if (profile.name) s.profileName = profile.name
    if (slot.meta.ext) s.ext = slot.meta.ext
    const extra = slot.meta.agent === 'shell' ? [] : defaultAgentArgs(slot.meta.agent)
    // While a process runs, the badge describes THAT launch (a profile switched "for the next start" does not
    // make a Claude that still skips permissions look safe); otherwise it describes what the next start gets.
    const unsafe = isAlive(slot) && slot.runUnsafe !== undefined ? slot.runUnsafe : isUnsafe([...(profile.launch?.args ?? []), ...slot.meta.args, ...extra])
    if (unsafe) s.unsafe = true
    if (slot.restarting) s.restarting = true
    if (slot.stopping) s.stopping = true
    if (this.adapterOf(slot.meta.agent)?.resumes && isAlive(slot) && this.reportedThisRun(slot) && !slot.restarting && !slot.stopping) s.canRestart = true
    if (this.watchedFromAfar(slot)) s.afar = slot.afarTypedAt !== undefined ? { typedAt: slot.afarTypedAt } : {}
    if (slot.attention.value) s.attention = slot.attention.value
    if (slot.attention.pending) s.attentionHeld = true
    if (slot.attention.turn === 'busy') {
      s.turn = 'busy'
      if (slot.attention.busySince) s.busySince = slot.attention.busySince
      if (slot.attention.background > 0) {
        s.background = slot.attention.background
        if (slot.bgLive?.length) s.backgroundAgents = slot.bgLive.map((a) => ({ id: a.id, seenAt: new Date(a.seenAt).toISOString() }))
      }
      if (slot.attention.delegating) s.delegating = true
    }
    else {
      const idleSince = slot.attention.idleSince ?? slot.spawnedAt ?? this.lastEventTs(slot)
      if (idleSince) s.idleSince = idleSince
    }
    if (slot.status === 'exited' || slot.status === 'error' || slot.status === 'unconfirmed') {
      const endedAt = slot.meta.endedAt ?? this.lastEventTs(slot)
      if (endedAt) s.endedAt = endedAt
    } else if (slot.memoryMB !== undefined) s.memoryMB = slot.memoryMB
    if (slot.ronda) s.ronda = { ...slot.ronda, ...(slot.rondaDue ? { due: true } : {}), channel: this.rondaChannel.connected(slot.meta.slotId) ? 'listening' : 'none' }
    // The agent door's meta fields, mirrored only when set: a slot the door never touched reads exactly as before.
    if (slot.meta.createdBy) s.createdBy = slot.meta.createdBy
    s.createdAt = slot.meta.createdAt
    if (slot.meta.creator) s.creator = slot.meta.creator
    if (slot.meta.lastPersonInputAt) s.lastPersonInputAt = slot.meta.lastPersonInputAt
    if (slot.meta.conversationStart) s.conversationStart = slot.meta.conversationStart
    if (slot.meta.hadConversation !== undefined) s.hadConversation = slot.meta.hadConversation
    if (slot.meta.conversationElsewhere) s.conversationElsewhere = true
    if (slot.meta.paneRequest) s.paneRequest = slot.meta.paneRequest
    if (slot.meta.held) s.held = slot.meta.held
    if (slot.meta.want) s.want = slot.meta.want
    if (typeof slot.meta.emblem === 'string' && slot.meta.emblem) s.emblem = slot.meta.emblem
    const hue = chosenHue(slot.meta.hue)
    if (hue !== undefined) s.hue = hue
    if (slot.meta.labels?.length) s.labels = slot.meta.labels
    this.door.decorate(slot.meta, s)
    return s
  }

  /** A fresh slot should not wait a whole interval for its first reading: one sample a few seconds after a spawn (coalesced). */
  private kickMemory(): void {
    if (this.memoryIntervalMs <= 0 || this.memoryKick) return
    this.memoryKick = setTimeout(perf.wrap('timer:memory-kick', () => { this.memoryKick = undefined; void this.sampleMemory() }), Math.min(5_000, this.memoryIntervalMs))
    this.memoryKick.unref()
  }

  /** One process-table query for every live slot and background process; broadcasts those whose memory moved enough. Never overlaps itself. */
  private async sampleMemory(): Promise<void> {
    if (this.memorySampling || this.closing) return
    const live = [...this.slotMap.values()].filter((s) => s.pty && !s.pty.exit)
    const procRoots = this.procs.liveRoots()
    if (!live.length && !procRoots.length) return
    this.memorySampling = true
    // The pids are taken before the first await: a stop may clear `slot.pty` while the sample runs.
    const livePids = live.map((s) => s.pty!.pid).filter((p): p is number => p !== undefined)
    try {
      await this.procs.observeExternals()
      const sums = treeBytes(await sampleProcessTable(), [...livePids, ...procRoots.map((r) => r.pid)])
      this.procs.setMemory(sums, memoryChanged)
      for (const slot of live) {
        if (!slot.pty || slot.pty.exit) continue
        const bytes = slot.pty.pid === undefined ? undefined : sums.get(slot.pty.pid)
        if (bytes === undefined) continue
        const mb = Math.round(bytes / 1048576)
        if (memoryChanged(slot.memoryMB, mb)) {
          slot.memoryMB = mb
          this.broadcastState(slot)
        }
      }
    } catch (e) {
      this.log(`memory sample failed: ${(e as Error).message}`)
    } finally {
      this.memorySampling = false
    }
  }

  /**
   * Points the slot at another profile (or none) and rewrites its meta: the id plus a fresh snapshot of the
   * profile's launch, or no profile fields at all. The next start applies it (planFor). Returns true when
   * something changed.
   */
  private assignProfile(slot: Slot, profile: Profile | undefined): boolean {
    const { meta } = slot
    let changed: boolean
    // Another profile (or none): the args that replaced the old one's go with it.
    const overridden = meta.launchArgs !== undefined && meta.profileId !== profile?.id
    if (overridden) delete meta.launchArgs
    if (profile) changed = snapshotProfile(meta, profile) || overridden
    else {
      changed = meta.profileId !== undefined || meta.profileArgs !== undefined || meta.profileEnv !== undefined || overridden
      delete meta.profileId
      delete meta.profileArgs
      delete meta.profileEnv
    }
    if (changed) this.saveMeta(meta)
    this.broadcastState(slot)
    return changed
  }

  /** Puts the profile fields back as they were (a refused restart undoes the assignment). */
  private restoreProfileFields(slot: Slot, saved: Pick<SlotMeta, 'profileId' | 'profileArgs' | 'profileEnv' | 'launchArgs'>): void {
    const { meta } = slot
    if (saved.launchArgs === undefined) delete meta.launchArgs; else meta.launchArgs = saved.launchArgs
    if (saved.profileId === undefined) delete meta.profileId; else meta.profileId = saved.profileId
    if (saved.profileArgs === undefined) delete meta.profileArgs; else meta.profileArgs = saved.profileArgs
    if (saved.profileEnv === undefined) delete meta.profileEnv; else meta.profileEnv = saved.profileEnv
    this.saveMeta(meta)
    this.broadcastState(slot)
  }

  /**
   * Relaunches a live slot so the new profile's args take effect, resuming the SAME session: waits until the
   * agent may be killed (awaitKillable: never kill a young Claude), requires the running agent to have
   * reported its session (else `unconfirmed`: the restart would have to guess, and a guess can lose the
   * conversation), kills the PTY tree, then starts the slot with its confirmed binding. A slot that exits by
   * itself meanwhile is left exited: its next start already uses the new profile. `by`: who asked, when the connection said.
   */
  private async restartSlot(slot: Slot, by?: AskerIdentity): Promise<void> {
    const pty = slot.pty
    if (!pty || pty.exit) return
    if (slot.restarting) throw new RequestError('bad-request', `o slot ${slot.meta.slotId} já está reiniciando`)
    slot.restarting = true
    this.broadcastState(slot)
    try {
      if (slot.meta.agent !== 'shell') {
        await this.awaitKillable(slot, pty)
        if (slot.pty !== pty || pty.exit) return // exited by itself: the next start uses the new profile
        if (!this.reportedThisRun(slot)) {
          throw new RequestError('unconfirmed', `o ${slot.meta.agent} deste slot não registrou a sessão desta execução: reiniciar agora poderia perder a conversa. Troque o perfil na próxima abertura, ou encerre o slot e escolha a sessão ao iniciar`)
        }
      }
      this.log(`slot ${slot.meta.slotId}: restarting pid ${pty.pid ?? '?'} (profile ${slot.meta.profileId ?? '(none)'})`)
      if (agentIn(by) !== undefined) await this.noteStarter(slot, by) // before the stop: the old run still acts meanwhile
      await this.stopSlot(slot)
      if (agentIn(by) === undefined) await this.noteStarter(slot, by)
      await this.startSlot(slot, slot.meta.agent === 'shell' ? undefined : 'resume')
    } finally {
      slot.restarting = undefined
      this.broadcastState(slot)
    }
  }

  /** Every slot that uses the profile gets a fresh state (its name / unsafe badge may have changed). */
  private broadcastProfiles(): void {
    const profiles = this.profileStore.profiles()
    this.broadcast({ t: 'profiles', profiles })
    for (const slot of this.slotMap.values()) {
      if (!slot.meta.profileId) continue
      const state = this.stateOf(slot, profiles)
      this.broadcast({ t: 'state', slot: state })
      this.indexSlot(state)
      this.door.stateChanged(state)
    }
  }

  listening(): boolean {
    return this.server.listening && !this.closing
  }

  // ---- run files: who runs each slot, so a later tetherd can reap what this one leaves behind ----------

  /** Records the agent's identity (pid + OS start time) once it is known; nothing is written if it already exited. */
  private async recordRun(slot: Slot, pty: PtyHandle): Promise<void> {
    const agentPid = await pty.pidReady // Windows: the pid arrives once ConPTY created the process
    if (agentPid === undefined || slot.pty !== pty || pty.exit) return
    const agentStartedAt = await processStartTime(agentPid)
    if (agentStartedAt === undefined || slot.pty !== pty || pty.exit) return
    const run: RunInfo = { pid: this.pid, startedAt: this.startedAt, agentPid, agentStartedAt, by: 'tetherd' }
    const slotId = slot.meta.slotId
    if (this.forgotten.has(slotId)) return
    this.ownRuns.add(slotId)
    this.store.put(slotRunPath(this.home, slotId), serializeRun(run))
  }

  /** Drops the slot's run file when it is this daemon's (a CLI `--here` launcher's file is left alone). */
  private forgetRun(slotId: string): void {
    if (this.ownRuns.delete(slotId)) { this.store.remove(slotRunPath(this.home, slotId)); return }
    // Not written by this daemon (a previous tetherd's): the file tells whose it is. Read by the executor; a run this daemon
    // wrote meanwhile (a relaunch of the slot) is its own and stays.
    void this.executor.run('readText', [slotRunPath(this.home, slotId)]).then(parseRunInfo, () => undefined).then((run) => {
      if (run && run.by === 'tetherd' && !this.ownRuns.has(slotId)) this.store.remove(slotRunPath(this.home, slotId))
    })
  }

  // ---- slot files: memory is the truth, the store puts it on disk behind the loop ------------------

  /** Queues the slot's meta. Never for a forgotten slot (a late write must not bring its file back). */
  private saveMeta(meta: SlotMeta): void {
    if (this.forgotten.has(meta.slotId)) return
    perf.timed('store:slot-write', () => this.store.put(slotMetaPath(this.home, meta.slotId), serializeMeta(meta)), meta.slotId)
  }

  /** Queues the slot's ronda, or its removal when the slot has none. */
  private saveRonda(slot: Slot): void {
    const id = slot.meta.slotId
    if (this.forgotten.has(id)) return
    const path = slotRondaPath(this.home, id)
    if (slot.ronda) perf.timed('store:ronda-write', () => this.store.put(path, JSON.stringify(slot.ronda, null, 2) + '\n'), id)
    else this.store.remove(path)
  }

  /** Forgets the slot's files (tether's own, never the agent's session): queued behind their writes, awaited as a barrier. */
  private async removeSlotFiles(slotId: string): Promise<void> {
    this.forgotten.add(slotId)
    this.ownRuns.delete(slotId)
    const paths = [slotMetaPath(this.home, slotId), slotEventsPath(this.home, slotId), slotRunPath(this.home, slotId), slotAttentionPath(this.home, slotId), slotAnswerPath(this.home, slotId), slotRondaPath(this.home, slotId)]
    for (const p of paths) this.store.remove(p)
    await Promise.all(paths.map((p) => this.store.flush(p)))
  }

  /**
   * An atomic write cut short by a hard death leaves its temp file (`<file>.<pid>.<n>.tmp`, or `<file>.<pid>.tmp` from the CLI)
   * behind. Removed at boot when its writer is gone; a live writer's temp is left alone (its rename is still coming).
   */
  private dropDeadTemps(names: string[]): void {
    for (const name of names) {
      const m = /\.(\d+)(?:\.\d+)?\.tmp$/.exec(name)
      if (!m || pidExists(Number(m[1]))) continue
      this.executor.run('rm', [join(slotsDir(this.home), name)]).catch(() => { /* gone */ })
    }
  }

  /** A fresh slot id: unique among the slots this daemon knows (memory, not the disk) and never one it forgot. */
  private newSlotId(): string {
    for (let i = 0; i < 100; i++) {
      const id = randomSlotId()
      if (!this.slotMap.has(id) && !this.forgotten.has(id)) return id
    }
    throw new Error('could not find a free slot id')
  }

  /** A meta the watcher reported for a slot this daemon does not know (the CLI created it): read off the loop and adopted. */
  private async adoptForeign(slotId: string): Promise<void> {
    const path = slotMetaPath(this.home, slotId)
    let text: string
    try { text = await readFile(path, 'utf8') } catch { return }
    if (this.closing || this.slotMap.has(slotId) || this.forgotten.has(slotId) || this.store.isEcho(path, text)) return
    const meta = parseSlotMeta(text, slotId)
    if (!meta) return
    const adopted = this.load(meta)
    this.broadcastState(adopted)
    void this.hydrate(adopted)
  }

  /**
   * A tetherd that died hard (killed, crashed) may leave its agents alive when ConPTY does not take them down.
   * Each slot's run file names the agent by pid AND start time: a process that matches both is provably the one
   * that tetherd launched and is killed with its tree; a pid that now belongs to something else is never touched.
   * Runs whose owning tetherd is still alive (same pid and start time) are left alone; their slots are returned, so they
   * are not adopted either. Runs the terminal-pane host holds (`hostHeld`, by agent pid) are spared for adoption.
   */
  private async reapOrphans(hostHeld: ReadonlySet<number>, scan: SlotsScan): Promise<Set<string>> {
    const ownedElsewhere = new Set<string>()
    const withRun = new Set(scan.names.filter((n) => n.endsWith('.run.json')).map((n) => n.slice(0, -'.run.json'.length)))
    for (const meta of scan.metas) {
      const id = meta.slotId
      if (!withRun.has(id)) continue
      this.fsProbe?.('run:read', id)
      const run = await this.executor.run('readText', [slotRunPath(this.home, id)]).then(parseRunInfo, () => undefined)
      if (!run || run.by !== 'tetherd' || run.pid === this.pid) continue
      if (run.agentPid === undefined || run.agentStartedAt === undefined) { this.store.remove(slotRunPath(this.home, id)); continue }
      if (await isSameProcess(run.pid, run.startedAt)) {
        this.log(`slot ${id}: run owned by live tetherd pid ${run.pid}; leaving it`)
        ownedElsewhere.add(id)
        continue
      }
      // The terminal-pane host still holds it: adopted after boot, never reaped (its run file is rewritten then).
      if (hostHeld.has(run.agentPid)) {
        this.log(`slot ${id}: pid ${run.agentPid} of dead tetherd pid ${run.pid} is held by the terminal-pane host; adopting, not reaping`)
        continue
      }
      if (await isSameProcess(run.agentPid, run.agentStartedAt)) {
        await killTree(run.agentPid)
        this.log(`slot ${id}: reaped orphan pid ${run.agentPid} (started ${run.agentStartedAt}) left by tetherd pid ${run.pid}`)
      } else if (pidExists(run.agentPid)) {
        this.log(`slot ${id}: pid ${run.agentPid} is not the agent tetherd pid ${run.pid} launched (start time differs); not touched`)
      } else {
        this.log(`slot ${id}: agent pid ${run.agentPid} of dead tetherd pid ${run.pid} is already gone`)
      }
      this.store.remove(slotRunPath(this.home, id))
    }
    return ownedElsewhere
  }

  // ---- adoption: panes a previous tetherd left alive in the terminal-pane host -----------------------

  /** The host's live runs, when one answers (never launched for this); undefined otherwise. */
  private async hostRunsAtBoot(): Promise<HostRun[] | undefined> {
    try {
      return await this.panels().list()
    } catch (e) {
      this.log(`terminal-pane host: cannot list its runs (${(e as Error).message}); nothing adopted`)
      return undefined
    }
  }

  /**
   * Each live run named after one of our slots is held for adoption: the slot shows 'starting' and `launching` makes a
   * start or stop wait for the adoption, so nothing launches a second agent meanwhile. A run named after no slot is left
   * running (it is not ours to kill) and logged; so is the run of a slot another live tetherd owns (`ownedElsewhere`).
   */
  private holdAdoptions(runs: HostRun[], ownedElsewhere: ReadonlySet<string>): Adoption[] {
    const held: Adoption[] = []
    for (const run of runs) {
      const slot = this.slotMap.get(run.name)
      if (!slot) {
        this.log(`terminal-pane host runs pid ${run.pid} as "${run.name}", which is no slot of this home; left running`)
        continue
      }
      if (ownedElsewhere.has(run.name)) {
        this.log(`slot ${run.name}: pid ${run.pid} in the terminal-pane host belongs to another live tetherd; not adopted`)
        continue
      }
      if (slot.launching) continue // a second live run of the same name: adopt() takes the first
      const prior = { status: slot.status, error: slot.error }
      let done!: () => void
      slot.launching = new Promise<void>((r) => { done = r })
      slot.status = 'starting'
      slot.error = undefined
      let released = false
      held.push({
        slot,
        run,
        prior,
        release: () => {
          if (released) return
          released = true
          slot.launching = undefined
          done()
        },
      })
    }
    return held
  }

  /**
   * Adopts the run the host holds for the slot: a remote handle, `running`, the host's spawn time (the kill guard measures
   * age from it), the host's ring as scrollback and a fresh run file naming this daemon. Attention and ronda are not rebuilt
   * here; the agent's MCP servers come back right after (boot). A run that ended before the attach leaves the slot as it was loaded.
   */
  private async adoptSlot(a: Adoption): Promise<void> {
    const { slot } = a
    const { meta } = slot
    let mine: PtyHandle | undefined
    let ended = false
    // Output that arrives before adopt() returns follows the ring it returns: held until the ring is in.
    let early: string[] | undefined = []
    let ring: string | undefined
    try {
      slot.scrollback.clear()
      const adopted = await this.panels().adopt(meta.slotId, {
        onData: perf.wrap('pane:data', (data: string) => { if (early) early.push(data); else this.paneData(slot, data, true) }, meta.slotId),
        onExit: (exit) => {
          ended = true
          if (slot.pty !== undefined && mine !== undefined && slot.pty !== mine) return
          this.paneExit(slot, exit)
        },
        onReset: (text, size) => {
          if (early) { early = []; ring = text; return } // the adoption that follows takes the size and repaints
          this.ringReset(slot, text, size)
        },
      })
      if (!adopted) {
        this.log(`slot ${meta.slotId}: the terminal-pane host's run (pid ${a.run.pid}) ended before it was adopted`)
        if (!ended) { slot.status = a.prior.status; slot.error = a.prior.error }
        this.dropInput(slot)
        this.forgetRun(meta.slotId)
        return
      }
      mine = adopted.handle
      slot.scrollback.push(ring ?? adopted.scrollback)
      const pending = early
      early = undefined
      if (ended) return // its exit already came through onExit
      slot.pty = mine
      slot.ptyHosted = true
      // The ring may start after the last full paint: take the pty's size and ask for a repaint at it. A host that does
      // not report the size leaves the slot's guess, and nothing is resized.
      if (adopted.size) { this.takeSize(slot, adopted.size); this.repaint(slot) } else slot.sizeUnknown = true
      this.flushInput(slot)
      slot.spawnedAt = adopted.spawnedAt
      slot.adopted = { spawnedAt: adopted.spawnedAt, at: Date.now() }
      slot.status = 'running'
      slot.error = undefined
      if (meta.endedAt || meta.want !== 'run') {
        delete meta.endedAt
        meta.want = 'run'
        this.saveMeta(meta)
      }
      this.log(`slot ${meta.slotId}: adopted pid ${mine.pid} from the terminal-pane host (spawned ${adopted.spawnedAt})`)
      void this.recordRun(slot, mine)
      this.broadcastState(slot)
      for (const data of pending) this.paneData(slot, data, true)
      this.watchTitle(slot)
      this.kickMemory()
    } catch (e) {
      this.log(`slot ${meta.slotId}: adopting pid ${a.run.pid} failed (${(e as Error).message}); left running in the host`)
      if (!ended && slot.pty === undefined) { slot.status = a.prior.status; slot.error = a.prior.error }
      if (slot.pty === undefined) this.dropInput(slot)
    } finally {
      a.release()
      if (slot.status !== 'starting') this.broadcastState(slot)
    }
  }

  async close(): Promise<void> {
    await this.teardown(true)
  }

  /**
   * The update's handoff (and, in tests, what a hard death leaves behind). Server, clients, watchers and the host connection
   * close like in `close`, but no slot is stopped: hosted panes keep running in tether-ptyd (and in-process ones in this
   * process).
   */
  async abandon(): Promise<void> {
    await this.teardown(false)
  }

  /**
   * `handoff`: leaves for the tetherd of another version. What is on disk says everything it needs; the panes stay in
   * tether-ptyd. A pane in this process would die with it, so the handoff is refused while one runs.
   */
  private async handOff(to: unknown): Promise<void> {
    if (!isVersion(to)) throw new RequestError('bad-request', 'versão inválida')
    if (this.closing) throw new RequestError('bad-request', 'o tetherd já está encerrando')
    // A launch or an adoption in flight settles first: its pane is then the host's, or in process and counted below.
    await Promise.all([...this.slotMap.values()].map((s) => s.launching))
    const inside = [...this.slotMap.values()].filter((s) => s.pty && !s.pty.exit && !s.ptyHosted)
    if (inside.length > 0) {
      throw new RequestError('handoff-refused', `${inside.length} painel(is) rodando dentro do tetherd morreriam na troca de versão: pare-os e tente de novo`)
    }
    await this.store.flush()
    this.log(`handoff to ${to}: leaving, the panes stay in the terminal-pane host`)
    setImmediate(() => void this.abandon().then(() => this.onShutdown?.()))
  }

  private async teardown(stopSlots: boolean): Promise<void> {
    if (this.closing) return
    this.closing = true
    perf.stop()
    try { await this.door.closing?.() } catch (e) { this.log(`door closing: ${(e as Error).message}`) }
    if (this.memoryTimer) clearInterval(this.memoryTimer)
    if (this.memoryKick) clearTimeout(this.memoryKick)
    if (this.sessionsTimer) { clearTimeout(this.sessionsTimer); this.sessionsTimer = undefined }
    if (this.pauseTimer) { clearTimeout(this.pauseTimer); this.pauseTimer = undefined }
    for (const s of this.slotMap.values()) { if (s.rondaTimer) clearTimeout(s.rondaTimer); this.afarBurstClose(s) }
    this.queue.length = 0
    // Background processes live in tether-procd and outlive this daemon: only the connection to it closes.
    this.procs.close()
    // Every slot is stopped in parallel (each waits for its own agent to be old enough) while the event files
    // are still watched: a young Claude's start report must be seen to let its kill go ahead.
    if (stopSlots) await Promise.all([...this.slotMap.values()].map((s) => this.stopSlot(s)))
    else {
      for (const s of this.slotMap.values()) {
        for (const t of [s.readyTimer, s.attentionTimer, s.wakeTimer]) if (t) clearTimeout(t)
        this.clearBackground(s.meta.slotId)
        this.unwatchTitle(s)
      }
    }
    this.watcher?.close()
    this.profileStore.stop()
    this.userSettings.stop()
    this.eventsDirty.clear()
    for (const t of this.pending.values()) clearTimeout(t)
    await this.rondaChannel.close({ keep: !stopSlots })
    await settleMcpState() // the revokes of the agents stopped above
    this.panelHost?.close() // the host outlives tetherd: only the connection closes
    for (const c of this.clients) c.socket.destroy()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
    unservePipeHome(this.pipe, this.home)
    // What is queued for the disk lands before `closed` (a hard death loses only this queue). The executor is closed here
    // only when it is the daemon's own; tetherd's main closes the process' one after the log is flushed.
    if (this.ownContext) this.context.dispose()
    await this.store.drain()
    await this.executor.drain()
    if (isAgentExecutor(this.executor)) setAgentExecutor(undefined)
    if (this.ownExecutor) await this.executor.close()
    this.log('closed')
  }

  // ---- slots ---------------------------------------------------------------------------------

  /** The agent's adapter, or undefined when the agent is not registered (its extension is off or gone). */
  private adapterOf(agent: AgentName): AgentAdapter | undefined {
    return this.adapterOverrides[agent] ?? agentRegistry.get(agent)?.adapter
  }

  private unavailableError(meta: SlotMeta): { code: ErrorCode; message: string } | undefined {
    if (meta.agent === 'shell' || this.adapterOf(meta.agent)) return undefined
    return { code: 'agent-unavailable', message: `o agente ${meta.agent} não está disponível (extensão desativada ou ausente); o slot continua guardado` }
  }

  private emitSlot(kind: SlotEventKind, slot: Slot, state = this.stateOf(slot)): void {
    this.context.noteSlot(kind, state)
    if (slot.meta.agent !== 'shell') this.agentNames?.learn(slot.meta.slotId, slotTitle(state))
    if (!this.onSlot) return
    if (slot.meta.agent !== 'shell') slot.tabTitle = slotTitle(state)
    try { this.onSlot(kind, state) } catch (e) { this.log(`onSlot listener failed: ${(e as Error).message}`) }
  }

  /**
   * The text of the pane's tab (slot name, else session title, else folder) changed since the extensions last heard of the
   * slot: they get a `changed` (the web-bridge renames the agent at the bridge). Every path that changes it (rename, title
   * read or polled, new binding) broadcasts the state, so this one check covers them; the first sight of a slot is no change.
   */
  private noteTabTitle(slot: Slot, state: SlotState): void {
    if (slot.meta.agent === 'shell') return
    const title = slotTitle(state)
    this.agentNames?.learn(slot.meta.slotId, title)
    if (!this.onSlot) return
    if (slot.tabTitle === undefined) { slot.tabTitle = title; return }
    if (slot.tabTitle !== title) this.emitSlot('changed', slot, state)
  }

  private load(meta: SlotMeta): Slot {
    const unavailable = this.unavailableError(meta)
    const slot: Slot = {
      meta,
      status: unavailable ? 'error' : 'exited',
      ...(unavailable ? { error: unavailable } : {}),
      scrollback: new Scrollback(this.scrollbackChars),
      attention: new AttentionState(attentionOptions(meta.agent)),
      attached: new Set(),
      observers: new Set(),
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
    }
    this.slotMap.set(meta.slotId, slot)
    this.indexSlot(this.stateOf(slot))
    return slot
  }

  /** Puts a slot's state in the sessions index and schedules the push when the summary may have changed. */
  private indexSlot(state: SlotState): void {
    this.context.noteState(state) // constant work: a transition (end of turn, new session) queues a read on the context lane
    this.sessions.upsert(state)
    this.sessionStates.set(state.slotId, state)
    this.noteSessionsChanged()
  }

  /**
   * Tells the clients the summary changed: at most once a second, trailing (the last change always goes out). The single
   * timer exists only while a push is pending; the flush compares versions, so a change that left the summary as it was sends nothing.
   */
  private noteSessionsChanged(): void {
    if (this.sessionsTimer || this.closing) return
    const wait = Math.max(0, SESSIONS_PUSH_MS - (Date.now() - this.sessionsPushedAt))
    this.sessionsTimer = setTimeout(() => {
      this.sessionsTimer = undefined
      if (this.closing) return
      const v = this.sessions.summaryVersion
      if (v === this.sessionsPushedV) return
      this.sessionsPushedV = v
      this.sessionsPushedAt = Date.now()
      this.broadcast({ t: 'sessions-changed', v })
    }, wait)
    this.sessionsTimer.unref()
  }

  /**
   * Loads what the slot's files hold beyond its meta: the events (binding, last event time), the title and the ronda. The boot
   * does not wait for it: until it lands the slot's state lacks those fields (nothing is guessed), and clients get the state
   * again when it changes. One call per slot; a request that needs the binding awaits it.
   */
  private hydrate(slot: Slot): Promise<void> {
    slot.hydrating ??= this.hydrateNow(slot).catch((e: Error) => this.log(`slot ${slot.meta.slotId}: cannot load its files: ${e.message}`))
    return slot.hydrating
  }

  private async hydrateNow(slot: Slot): Promise<void> {
    const slotId = slot.meta.slotId
    const before = JSON.stringify(this.stateOf(slot))
    await this.pullEvents(slot, false)
    this.fsProbe?.('ronda:read', slotId)
    const ronda = await this.executor.run('readText', [slotRondaPath(this.home, slotId)]).then(parseRonda, () => undefined)
    if (this.slotMap.get(slotId) !== slot) return
    if (ronda && !slot.ronda) { slot.ronda = ronda; this.armRonda(slot) }
    if (JSON.stringify(this.stateOf(slot)) !== before) this.broadcastState(slot)
  }

  /** Loads every known slot's files in the background: the live (adopted) ones first, then the newest, a few at a time. */
  private async hydrateAll(live: Slot[], metas: SlotMeta[]): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, HYDRATE_GRACE_MS)) // the clients that connect as the boot ends are there for the first loads
    const order = [...live]
    const seen = new Set(live)
    for (let i = metas.length - 1; i >= 0; i--) {
      const slot = this.slotMap.get(metas[i]!.slotId)
      if (slot && !seen.has(slot)) order.push(slot)
    }
    await perf.timedAsync('boot:hydrate', () => mapLimit(order, HYDRATE_CONCURRENCY, async (slot) => {
      await this.hydrate(slot)
      await new Promise<void>((resolve) => setImmediate(resolve)) // the loop serves its clients between slots
    }))
  }

  /**
   * Boot: every slot whose intent is 'run' and that is not up (not adopted, not owned by another live tetherd) is started
   * again, one after another in a stable order (creation time, then id), through the start queue (MAX_STARTING). An agent
   * resumes only a CONFIRMED binding; without one it is left 'unconfirmed' for the user to choose (a guess can lose the
   * conversation). A shell starts anew. A slot relaunched MAX_BOOT_TRIES times in a row without a healthy run is left
   * exited. Legacy slots (no `want`) are never relaunched. A failing launch fails only its slot.
   */
  private async relaunchAtBoot(metas: SlotMeta[], ownedElsewhere: ReadonlySet<string>): Promise<void> {
    const order = metas
      .filter((m) => m.want === 'run' && !ownedElsewhere.has(m.slotId))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.slotId < b.slotId ? -1 : a.slotId > b.slotId ? 1 : 0))
    for (const m of order) {
      if (this.closing) return
      const slot = this.slotMap.get(m.slotId)
      if (!slot || slot.meta.want !== 'run' || this.unavailableError(slot.meta)) continue
      try {
        await this.hydrate(slot) // the binding to resume comes from the events file
        if (this.closing || this.slotMap.get(m.slotId) !== slot || slot.meta.want !== 'run') continue
        await this.relaunch(slot, 'at boot')
      } catch (e) {
        this.log(`slot ${m.slotId}: boot relaunch failed: ${(e as Error).message}`)
      }
    }
  }

  /**
   * Starts again, through the start queue, a slot meant to run that is exited (`why` names the occasion in the log): an
   * agent only on a CONFIRMED binding (resumed), a shell anew; counted against MAX_BOOT_TRIES. Shared by the boot and by the
   * exit of a run adopted at boot, so the two never launch the same slot twice (`relaunching`).
   */
  private async relaunch(slot: Slot, why: string): Promise<void> {
    const { meta } = slot
    if (slot.relaunching || isAlive(slot) || slot.preLaunch || slot.launching || slot.startPending || slot.status !== 'exited') return // up, or a client started it first
    let choice: 'resume' | undefined
    if (meta.agent !== 'shell') {
      if (!slot.binding) {
        // No session to resume: not relaunched, and the status stays as is (a plain start opens a new session).
        this.log(`slot ${meta.slotId}: meant to run, but it has no session to resume; not relaunched`)
        return
      }
      if (!slot.binding.confirmed) {
        slot.status = 'unconfirmed'
        this.log(`slot ${meta.slotId}: meant to run, but its binding is not confirmed; not relaunched (the user chooses)`)
        this.broadcastState(slot)
        return
      }
      choice = 'resume'
    }
    const tries = meta.bootTries ?? 0
    if (tries >= MAX_BOOT_TRIES) {
      this.log(`slot ${meta.slotId}: relaunched ${tries} boots in a row without a healthy run; not relaunched (a manual start resets it)`)
      return
    }
    slot.relaunching = true
    try {
      meta.bootTries = tries + 1
      this.saveMeta(meta)
      await this.store.flush(slotMetaPath(this.home, meta.slotId)) // the try is on disk before the launch (a crash in it counts)
      if (this.closing || this.slotMap.get(meta.slotId) !== slot || meta.want !== 'run') return
      this.log(`slot ${meta.slotId}: relaunching ${why} (${choice ? 'resume ' + slot.binding!.sessionId : 'new shell'}, try ${meta.bootTries})`)
      const session = choice ? `session ${slot.binding!.sessionId}` : 'a new shell'
      this.startSlot(slot, choice).catch((e: Error) => this.log(`slot ${meta.slotId}: relaunch ${why} failed: ${e.message} (${session}, cwd ${meta.cwd}); it stays exited with want run: start it by hand, or the next boot tries again`))
    } finally {
      slot.relaunching = undefined
    }
  }

  /**
   * A run adopted at boot from the terminal-pane host ended before it proved healthy (within BOOT_HEALTHY_MS of the
   * adoption): the host listed it alive, but it was already on its way out (killed meanwhile, or a crash). The boot's own
   * relaunch had already passed it as up, so it is relaunched now, the same way. A stop asked by tetherd, the user leaving
   * from inside (want 'ended') or any intent other than 'run' leave it exited.
   */
  private relaunchAdoptedExit(slot: Slot): void {
    const { adopted } = slot
    if (!adopted || adopted.spawnedAt !== slot.spawnedAt) return
    slot.adopted = undefined
    if (Date.now() - adopted.at >= BOOT_HEALTHY_MS) return
    if (this.closing || slot.restarting || slot.stopAskedOf === slot.spawnedAt || slot.meta.want !== 'run' || this.unavailableError(slot.meta)) return
    this.log(`slot ${slot.meta.slotId}: its run adopted from the terminal-pane host ended ${Date.now() - adopted.at} ms after the adoption, still meant to run`)
    this.relaunch(slot, 'after its adopted run ended').catch((e: Error) => this.log(`slot ${slot.meta.slotId}: relaunch after its adopted run ended failed: ${e.message}; it stays exited with want run: start it by hand, or the next boot tries again`))
  }

  /** A start asked by a client or the door: an exited slot started by hand clears its crash-loop count first. */
  private async manualStart(slot: Slot, choice: 'resume' | 'new' | undefined): Promise<void> {
    if (slot.meta.bootTries !== undefined && !isAlive(slot) && !slot.preLaunch && !slot.launching && !slot.startPending && slot.status !== 'queued' && slot.status !== 'starting') {
      delete slot.meta.bootTries
      this.saveMeta(slot.meta)
    }
    await this.startSlot(slot, choice)
  }

  /** Records the slot's intent (meta.want); true when it changed (the meta is queued for the disk). */
  private setWant(slot: Slot, want: SlotWant): boolean {
    if (slot.meta.want === want) return false
    slot.meta.want = want
    this.saveMeta(slot.meta)
    return true
  }

  /** The run proved healthy (it reported its session, or lived BOOT_HEALTHY_MS): the crash-loop count starts over. */
  private clearBootTries(slot: Slot): void {
    if (slot.meta.bootTries === undefined) return
    delete slot.meta.bootTries
    this.saveMeta(slot.meta)
  }

  private slot(slotId: unknown): Slot {
    const s = typeof slotId === 'string' ? this.slotMap.get(slotId) : undefined
    if (!s) throw unknownSlot(slotId)
    return s
  }

  /**
   * Folds a read of the events file into the slot's view; false when nothing new arrived. Only the events from the last
   * `start` on are kept (`currentBinding` looks at nothing older); a read that starts at 0 means the file was rewritten.
   */
  private foldEvents(slot: Slot, r: EventsRead): boolean {
    let v = slot.events
    if (r.start === 0 || !v) {
      v = slot.events = { resume: 0, kept: [], fragment: '' }
      slot.turnPending = undefined
    } else if (r.complete === '' && r.fragment === v.fragment) return false
    const added = parseEvents(r.complete)
    if (added.length) {
      v.lastTs = added[added.length - 1]!.ts
      v.kept = v.kept.concat(added)
      for (let i = v.kept.length - 1; i > 0; i--) if (v.kept[i]!.kind === 'start') { v.kept = v.kept.slice(i); break }
    }
    const turns = parseSoulReports(r.complete)
    if (turns.length) slot.turnPending = (slot.turnPending ?? []).concat(turns)
    v.resume = r.resume
    v.fragment = r.fragment
    const transient = r.fragment ? parseEventLine(r.fragment) : undefined
    if (transient) v.transient = transient
    else delete v.transient
    return true
  }

  /**
   * The same read, off the event loop, from where the last one stopped: the debounced watcher path. A synchronous refresh
   * that lands meanwhile moves the offset, and the read that lost the race is dropped and repeated.
   */
  private pullEvents(slot: Slot, broadcast = true): Promise<void> {
    if (slot.pulling) { slot.pullAgain = true; return slot.pulling }
    const slotId = slot.meta.slotId
    const run = async (): Promise<void> => {
      do {
        slot.pullAgain = undefined
        const from = slot.events?.resume ?? 0
        this.fsProbe?.(from === 0 ? 'events:full' : 'events:tail', slotId)
        const r = await readEventsFrom(this.home, slotId, from)
        if (this.slotMap.get(slotId) !== slot) return
        if ((slot.events?.resume ?? 0) !== from) { slot.pullAgain = true; continue }
        if (this.foldEvents(slot, r)) {
          this.applyBinding(slot, broadcast)
          this.applyTurnReports(slot)
        }
      } while (slot.pullAgain)
    }
    const p: Promise<void> = run().catch((e: Error) => this.log(`slot ${slotId}: cannot read the events file: ${e.message}`)).finally(() => { if (slot.pulling === p) slot.pulling = undefined })
    slot.pulling = p
    return p
  }

  /** Derives the binding from the kept events; broadcasts `state` when binding or title changed. */
  private applyBinding(slot: Slot, broadcast: boolean): void {
    const v = slot.events
    const binding = currentBinding(v?.transient ? [...v.kept, v.transient] : (v?.kept ?? []), slot.meta)
    const changed = JSON.stringify(binding) !== JSON.stringify(slot.binding)
    if (!changed) return
    slot.binding = binding
    slot.title = binding?.title
    if (slot.meta.bootTries !== undefined && isAlive(slot) && this.reportedThisRun(slot)) this.clearBootTries(slot) // a healthy run
    if (slot.status === 'starting' && binding && slot.spawnedAt && binding.since >= slot.spawnedAt) this.setRunning(slot) // broadcasts
    else if (broadcast) this.broadcastState(slot)
    this.unwatchTitle(slot) // the watch follows one binding; this one changed
    if (isAlive(slot)) this.watchTitle(slot)
    this.emitSlot('bound', slot)
    const titleAdapter = binding && !binding.title ? this.adapterOf(binding.agent) : undefined
    if (binding && titleAdapter) {
      void this.titleLookups(() => titleAdapter.title(binding, this.lookupOf(slot))).then((title) => {
        if (!title || slot.binding !== binding || slot.title === title) return
        slot.title = title
        this.broadcastState(slot)
      })
    }
  }

  /**
   * The agent confirmed it is up (its start event arrived) or the fallback expired: frees a 'starting' seat.
   * The slot's `running` state goes out BEFORE the queue is pumped, or clients would see the next slot's
   * `starting` first and count MAX_STARTING + 1 in 'starting' for a moment.
   */
  private setRunning(slot: Slot): void {
    if (slot.readyTimer) clearTimeout(slot.readyTimer)
    slot.readyTimer = undefined
    slot.status = 'running'
    this.broadcastState(slot)
    this.pump()
  }

  // ---- title watch (agents whose renames bypass the slot jsonl) --------------------------------

  private watchTitle(slot: Slot): void {
    const binding = slot.binding
    if (slot.stopTitleWatch || !binding || slot.meta.agent === 'shell') return
    const adapter = this.adapterOf(slot.meta.agent)
    if (!adapter?.watchTitle) return
    const stop = adapter.watchTitle(binding, perf.wrap('watch:title', (title: string) => {
      if (slot.binding !== binding || slot.title === title) return
      slot.title = title
      this.broadcastState(slot)
    }, slot.meta.slotId), this.titlePollMs, this.lookupOf(slot))
    slot.stopTitleWatch = (): void => {
      slot.stopTitleWatch = undefined
      stop()
    }
  }

  private unwatchTitle(slot: Slot): void {
    slot.stopTitleWatch?.()
  }

  // ---- starting, queueing, stopping ----------------------------------------------------------

  /** Validates the start and returns the binding to resume (undefined = new session). */
  private resumeFor(slot: Slot, choice: 'resume' | 'new' | undefined): Binding | undefined {
    const { meta } = slot
    const resume = choice === 'new' ? undefined : slot.binding
    if ((slot.status === 'unconfirmed' || (resume && !resume.confirmed)) && !choice) {
      throw new RequestError('unconfirmed', 'vínculo não confirmado: escolha retomar ou iniciar nova sessão')
    }
    if (resume) {
      for (const other of this.slotMap.values()) {
        if (other !== slot && (other.preLaunch || other.launching || (other.pty && !other.pty.exit)) && other.binding?.sessionId === resume.sessionId) {
          throw new RequestError('already-open', `a sessão já está aberta no slot ${other.meta.slotId}`)
        }
      }
    }
    return resume
  }

  /** The folder the start runs in, or undefined when it exists (checked by the executor, never in the loop). */
  private async missingCwd(slot: Slot, resume: Binding | undefined): Promise<string | undefined> {
    const cwd = resume ? resume.cwd : slot.meta.cwd
    this.fsProbe?.('cwd:check', slot.meta.slotId)
    // An executor failure is not a missing folder: the spawn itself will say what is wrong.
    return (await this.executor.run('exists', [cwd]).catch(() => true)) ? undefined : cwd
  }

  /** Read through a method so a check made before an await is not narrowed away. */
  private isQueued(slot: Slot): boolean {
    return slot.status === 'queued'
  }

  private preLaunchOf(slot: Slot): PreLaunch | undefined {
    return slot.preLaunch
  }

  private startingCount(): number {
    let n = 0
    for (const s of this.slotMap.values()) if (s.status === 'starting') n++
    return n
  }

  /**
   * Starts the slot now, or queues it when MAX_STARTING agents are already 'starting' (a layout being
   * restored launches many at once). Shell slots never queue: they are up as soon as they spawn.
   */
  private startSlot(slot: Slot, choice: 'resume' | 'new' | undefined): Promise<void> {
    // Concurrent starts of one slot share the first one's outcome (the folder check and the hydration are awaits now).
    if (slot.startPending) return slot.startPending
    const p: Promise<void> = this.startSlotNow(slot, choice).finally(() => { if (slot.startPending === p) slot.startPending = undefined })
    slot.startPending = p
    return p
  }

  private async startSlotNow(slot: Slot, choice: 'resume' | 'new' | undefined): Promise<void> {
    if (slot.preLaunch) { await slot.preLaunch.done; return } // idempotent: already being launched
    if (slot.launching) { await slot.launching; return }
    if (slot.pty && !slot.pty.exit) return // idempotent: already up
    if (slot.status === 'queued') return // already waiting its turn
    await this.hydrate(slot) // the binding to resume comes from the events file
    const pre = this.preLaunchOf(slot) // read through a method: the check above would narrow it away
    if (pre) { await pre.done; return }
    if (slot.launching) { await slot.launching; return }
    if (slot.pty && !slot.pty.exit) return
    if (this.isQueued(slot)) return
    const unavailable = this.unavailableError(slot.meta)
    if (unavailable) throw this.fail(slot, unavailable.code, unavailable.message)
    this.resumeFor(slot, choice) // a start that cannot be made is refused before it takes a seat or a queue place
    if (slot.meta.agent !== 'shell' && this.startingCount() >= MAX_STARTING) {
      slot.status = 'queued'
      slot.error = undefined
      slot.queuedChoice = choice
      this.queue.push(slot)
      this.log(`slot ${slot.meta.slotId}: queued (${this.queue.length} waiting)`)
      this.broadcastState(slot)
      return
    }
    await this.seatAndLaunch(slot, choice)
  }

  /**
   * Takes the slot's 'starting' seat NOW, synchronously (the caller saw it free), and only then runs the launch's awaits:
   * folder check, fresh config, session check, plan, ronda file, spawn. A burst of starts therefore never counts more than
   * MAX_STARTING in 'starting'. The seat is taken silently (clients hear 'starting' once, with the pid). A stop meanwhile
   * cancels (stopSlot); a failure goes to the slot's error state. Either way the seat frees and the queue is pumped.
   */
  private async seatAndLaunch(slot: Slot, choice: 'resume' | 'new' | undefined): Promise<void> {
    let release!: () => void
    const pre: PreLaunch = { done: new Promise<void>((r) => { release = r }), release: () => release() }
    slot.preLaunch = pre
    slot.status = 'starting'
    try {
      // A stop releases `pre` at once: the start answers then, without waiting for a plan that may still be pending
      // (the launch ends by itself when it comes, spawning nothing; it never rejects once cancelled).
      const launching = this.launch(slot, choice, pre)
      launching.catch(() => { /* raced below */ })
      await Promise.race([launching, pre.done])
    } catch (e) {
      // launch fails the slot itself; anything else (a refused resume, an unexpected error) still must free the seat
      if (slot.preLaunch === pre && slot.status === 'starting' && !slot.pty && !slot.launching) {
        const err = e instanceof RequestError ? e : new RequestError('spawn-failed', errorText(e))
        slot.preLaunch = undefined
        throw this.fail(slot, err.code, err.message)
      }
      throw e
    } finally {
      if (slot.preLaunch === pre) slot.preLaunch = undefined
      pre.release()
      this.pump() // a seat may be free again (failure, cancel); a no-op otherwise
    }
  }

  /** The newest profiles and settings, awaited before a plan is made (the snapshots may lag the file by a watcher tick). */
  private async freshLaunchConfig(): Promise<void> {
    await Promise.all([this.profileStore.fresh(), this.userSettings.fresh()])
  }

  /** Launches queued slots while seats are free. A start that fails now is reported through the slot's state. */
  private pump(): void {
    perf.timed('pump', () => this.pumpQueue())
  }

  private pumpQueue(): void {
    while (this.queue.length > 0 && this.startingCount() < MAX_STARTING) {
      const slot = this.queue.shift()!
      if (slot.status !== 'queued') continue
      const choice = slot.queuedChoice
      slot.queuedChoice = undefined
      try {
        this.resumeFor(slot, choice)
      } catch (e) {
        const err = e instanceof RequestError ? e : new RequestError('spawn-failed', errorText(e))
        this.fail(slot, err.code, err.message)
        continue
      }
      // The seat is taken synchronously (the next turn of this loop counts it); the outcome is reported through the slot's state.
      this.seatAndLaunch(slot, choice).catch(() => { /* failed or cancelled: the slot says so */ })
    }
  }

  /** A launch failure while the launch still holds its seat: the seat goes with the error state. */
  private failLaunch(slot: Slot, pre: PreLaunch, code: ErrorCode, message: string): RequestError {
    if (slot.preLaunch === pre) slot.preLaunch = undefined
    return this.fail(slot, code, message)
  }

  /** Takes the slot out of the queue (stop/forget while waiting). */
  private dequeue(slot: Slot): void {
    const i = this.queue.indexOf(slot)
    if (i >= 0) this.queue.splice(i, 1)
    if (slot.status === 'queued') {
      slot.status = 'exited'
      slot.queuedChoice = undefined
      this.broadcastState(slot)
    }
  }

  /**
   * Launches the slot's process. In process (spawnPty) everything happens before this returns. In the terminal-pane host the
   * slot turns 'starting' (its seat counted) BEFORE the host is awaited, and `launching` makes a start or stop meanwhile
   * wait for the handle. The callbacks are the same either way; output may arrive before the handle does.
   */
  private async launch(slot: Slot, choice: 'resume' | 'new' | undefined, pre: PreLaunch): Promise<void> {
    const { meta } = slot
    // Every await below may end with the launch cancelled (a stop cleared `preLaunch`): then nothing more happens.
    const cancelled = (): boolean => slot.preLaunch !== pre
    let resume = this.resumeFor(slot, choice)
    const [missing] = await Promise.all([this.missingCwd(slot, resume), this.freshLaunchConfig()])
    if (cancelled()) return
    if (missing !== undefined) throw this.failLaunch(slot, pre, 'cwd-missing', `a pasta não existe: ${missing}`)
    resume = this.resumeFor(slot, choice) // what the wait may have changed (another slot opened the session)
    if (resume) {
      // PRD C15: a resume of a session the agent no longer has must fail here, not inside the agent's TUI.
      const exists = await (this.adapterOf(resume.agent)?.sessionExists(resume, this.lookupOf(slot)) ?? 'unknown')
      if (cancelled()) return
      if (exists === false) throw this.failLaunch(slot, pre, 'session-missing', `a sessão ${resume.sessionId} não existe mais no ${resume.agent}`)
    }
    let plan: LaunchPlan
    try {
      plan = await this.planFor(slot, resume)
    } catch (e) {
      if (cancelled()) return
      throw this.failLaunch(slot, pre, e instanceof RequestError ? e.code : 'spawn-failed', e instanceof RequestError ? errorText(e) : describePlanFailure(meta.agent, e))
    }
    if (cancelled()) return
    // The ronda's channel, offered at every launch of an agent that takes one (a new key per run); its MCP file is on disk
    // when this resolves (the CLI reads it as it starts).
    const channel = meta.agent === 'shell' ? undefined : this.channelOf(meta.agent)
    const offer = await this.rondaChannel.prepare(plan, meta.slotId, channel)
    // The agent door's offer, after the ronda's (it may add its own server to the plan); awaited only when it is a promise.
    let grant = cancelled() ? undefined : this.door.prepareLaunch(offer.plan, {
      meta,
      agent: meta.agent === 'shell' ? undefined : agentRegistry.get(meta.agent),
      channel,
      rondaOffered: offer.offered,
    })
    if (grant instanceof Promise) grant = await grant
    if (cancelled() || !grant) {
      if (offer.offered) this.rondaChannel.revoke(meta.slotId, offer.run) // only this grant: a newer launch keeps its own
      grant?.revoke()
      return
    }
    // From here the spawn holds the seat (no await before it in process; `launching` in the host): a stop waits for it.
    slot.preLaunch = undefined
    plan = grant.plan
    // The start dialog of the channel flag, whether the ronda's (alone or joined by the door's) or the door's alone.
    const confirm = channel?.confirm ?? (meta.agent === 'shell' ? undefined : agentRegistry.get(meta.agent)?.channelConfirm)
    slot.confirmWatch = (offer.offered || grant.channel) && confirm ? { spec: confirm, screen: '' } : undefined
    slot.scrollback.clear()
    slot.attention.reset()
    this.clearBackground(meta.slotId)
    this.clearAsks(meta.slotId)
    slot.error = undefined
    slot.memoryMB = undefined
    // A launch that happens means the slot is meant to run (whoever asked: a client, the door, the boot).
    const born = birthVersion()
    if (meta.endedAt || meta.want !== 'run' || meta.bornVersion !== born) {
      delete meta.endedAt
      meta.want = 'run'
      if (born === undefined) delete meta.bornVersion; else meta.bornVersion = born
      this.saveMeta(meta)
    }
    slot.spawnedAt = new Date().toISOString()
    slot.aliveSince = undefined
    slot.capKill = undefined
    slot.whyUnconfirmed = undefined
    slot.runUnsafe = isUnsafe(plan.args)
    slot.runRondaRefusal = channel?.refusal?.(plan.args) ?? null
    slot.sizeUnknown = undefined // a pty spawned here has the slot's size
    slot.repaintAskedAt = undefined
    const hosted = this.panelHostOn
    let ended = false
    let mine: PtyHandle | undefined
    const callbacks: PanelCallbacks = {
      onData: perf.wrap('pane:data', (data: string) => this.paneData(slot, data, hosted), slot.meta.slotId),
      onExit: (exit) => {
        ended = true
        // A hosted run that is no longer the slot's (it ended after a relaunch) changes nothing.
        if (hosted && slot.pty !== undefined && mine !== undefined && slot.pty !== mine) return
        this.paneExit(slot, exit)
      },
    }
    if (!hosted) {
      try {
        mine = spawnPty(plan, { cols: slot.cols, rows: slot.rows, onData: callbacks.onData, onExit: callbacks.onExit })
      } catch (e) {
        throw this.fail(slot, 'spawn-failed', await explainSpawnFailure(e))
      }
      slot.pty = mine
      slot.ptyHosted = undefined
      this.flushInput(slot)
    } else {
      // The seat is taken now (startingCount, pump) but not announced: clients hear 'starting' once, with the pid, as before.
      slot.status = 'starting'
      let done!: () => void
      slot.launching = new Promise<void>((r) => { done = r })
      const { cols, rows } = slot
      this.log(`slot ${meta.slotId}: asking tether-ptyd to spawn ${plan.command} (${plan.args.length} args, command line ${commandLineLength(plan)} chars, ${Object.keys(plan.env).length} env vars, cwd ${plan.cwd}, ${cols}x${rows})`)
      try {
        mine = await this.panels().spawn(meta.slotId, plan, {
          cols,
          rows,
          ...callbacks,
          // The host's ring no longer continues what the slot has: start the scrollback over from it.
          onReset: (text, size) => this.ringReset(slot, text, size),
        })
        slot.pty = mine
        slot.ptyHosted = true
        if (!ended) this.flushInput(slot)
      } catch (e) {
        this.log(`slot ${meta.slotId}: tether-ptyd refused the spawn: ${errorText(e)}`)
        const err = this.fail(slot, 'spawn-failed', `não foi possível abrir o terminal no anfitrião de terminais (tether-ptyd): ${errorText(e)}`)
        this.pump() // the 'starting' seat it held is free again
        throw err
      } finally {
        slot.launching = undefined
        done()
      }
      if (slot.cols !== cols || slot.rows !== rows) mine.resize(slot.cols, slot.rows)
      if (ended) { // it ended before its handle came back: onExit already reported it
        this.log(`slot ${meta.slotId}: pid ${mine.pid ?? '?'} ended before its launch finished`)
        return
      }
    }
    const spawned = mine
    const what = `${meta.agent}${hosted ? ', host' : ''}${resume ? ', resume ' + resume.sessionId : ''}`
    if (spawned.pid !== undefined) {
      slot.aliveSince = Date.now()
      this.log(`slot ${meta.slotId}: spawned pid ${spawned.pid} (${what})`)
    } else {
      // Windows in process: the pid arrives once ConPTY created the process; clients hear it in a fresh state.
      void spawned.pidReady.then((pid) => {
        if (pid !== undefined && slot.pty === spawned) slot.aliveSince = Date.now()
        this.log(pid !== undefined ? `slot ${meta.slotId}: spawned pid ${pid} (${what})` : `slot ${meta.slotId}: ended before its process existed (${what})`)
        if (pid !== undefined && slot.pty === spawned && !spawned.exit) this.broadcastState(slot)
      })
    }
    void this.recordRun(slot, mine)
    if (meta.agent === 'shell') slot.status = 'running'
    else {
      slot.status = 'starting'
      slot.readyTimer = setTimeout(perf.wrap('timer:ready', () => {
        if (slot.status === 'starting') this.setRunning(slot)
      }), this.readyFallbackMs)
      slot.readyTimer.unref()
    }
    this.broadcastState(slot)
    this.watchTitle(slot)
    this.kickMemory()
    this.emitSlot('spawned', slot)
  }

  /** Output of the slot's pane (in process or hosted): scrollback, attention, then the attached clients (a direct client reads a hosted pane from the host). */
  private paneData(slot: Slot, data: string, hosted: boolean): void {
    slot.scrollback.push(data)
    let probe: Probe | undefined
    if (slot.probe) probe = this.takeProbe(slot)
    if (slot.confirmWatch) this.watchConfirm(slot, data)
    if (slot.attention.output(data, Date.now())) this.broadcastState(slot)
    this.scheduleAttention(slot)
    const slotId = slot.meta.slotId
    this.door.output?.(slotId)
    for (const set of [slot.attached, slot.observers]) {
      for (const c of set) {
        if (hosted && c.direct) continue
        this.tell(c, probe ? { t: 'data', slotId, data, probe } : { t: 'data', slotId, data })
      }
    }
  }

  /** The slot's current process ended (the caller already checked it is the slot's run). */
  private paneExit(slot: Slot, exit: PtyExit): void {
    const { meta } = slot
    this.dropInput(slot)
    this.afarBurstClose(slot)
    this.log(`slot ${meta.slotId}: exited (code ${exit.exitCode})`)
    this.forgetRun(meta.slotId)
    this.rondaChannel.revoke(meta.slotId)
    this.door.exited(meta.slotId)
    slot.confirmWatch = undefined
    if (slot.readyTimer) clearTimeout(slot.readyTimer)
    slot.readyTimer = undefined
    slot.status = 'exited'
    slot.memoryMB = undefined
    slot.attention.reset()
    this.clearBackground(meta.slotId)
    this.clearAsks(meta.slotId)
    if (slot.wakeTimer) { clearTimeout(slot.wakeTimer); slot.wakeTimer = undefined }
    this.markEnded(slot)
    if (slot.attentionTimer) clearTimeout(slot.attentionTimer)
    this.unwatchTitle(slot)
    // The hook's last line may land right before the exit: the events file is read once more (off the loop) before the verdict.
    const tail: Promise<void> = this.pullEvents(slot, false).then(() => this.finishExit(slot)).catch((e: Error) => this.log(`slot ${slot.meta.slotId}: exit handling failed: ${e.message}`)).finally(() => { if (slot.exitTail === tail) slot.exitTail = undefined })
    slot.exitTail = tail
  }

  /** The tail of `paneExit`, once the events file has been read for the last time of this run. */
  private finishExit(slot: Slot): void {
    const { meta } = slot
    // PRD C18: an agent run that never reported its session (old version, hook removed, crashed before the
    // hook) leaves the binding unconfirmed: the next start must be an explicit choice, never a silent guess.
    // A relaunch that began meanwhile owns the status now.
    if (slot.status === 'exited' && meta.agent !== 'shell' && !this.reportedThisRun(slot)) {
      slot.status = 'unconfirmed'
      slot.whyUnconfirmed = describeUnconfirmed(slot, { minAgeMs: this.minAgentAgeMs, now: Date.now(), missing: slot.capKill?.missing ?? [], waitedMs: slot.capKill?.waitedMs })
      this.log(`slot ${meta.slotId}: no start event for this run; binding unconfirmed: ${slot.whyUnconfirmed}`)
    }
    // Crash-loop guard: a run that reported its session or lived long enough was healthy (measured at its exit, no timer).
    // The user left from inside the agent (`/exit`, logout): the same as ending it here, so it does not come back at boot.
    // A run tetherd stopped, a crash or a kill by the system (taskkill /F runs no hook: no end event) keeps its intent.
    if ((slot.status === 'exited' || slot.status === 'unconfirmed') && !this.closing && !slot.restarting && slot.stopAskedOf !== slot.spawnedAt && this.userLeftThisRun(slot) && this.setWant(slot, 'ended')) {
      this.log(`slot ${meta.slotId}: the user left from inside the agent; ended`)
    }
    if (meta.bootTries !== undefined && (this.reportedThisRun(slot) || (slot.spawnedAt !== undefined && Date.now() - Date.parse(slot.spawnedAt) >= BOOT_HEALTHY_MS))) this.clearBootTries(slot)
    this.broadcastState(slot)
    this.relaunchAdoptedExit(slot)
    this.emitSlot('exited', slot)
    // The panel's agent left: its process uses end. A restart in place (restartSlot, set-profile) and tetherd
    // closing are not leaving.
    if (!slot.restarting && !this.closing) this.procs.slotGone(meta.slotId)
    this.pump()
  }

  /** The probe terminal (probe.ts), through the path a new pane takes: tether-ptyd, else in process. */
  private probe(): Promise<void> {
    this.probing ??= runProbe(async (plan, onData, onExit) => {
      const opts = { cols: 80, rows: 24, onData, onExit }
      if (!this.panelHostOn) return spawnPty(plan, opts)
      // A tetherd that ended mid-probe left its shell in the host, which refuses a second run of the name.
      await this.panels().stopRun(PROBE_NAME)
      return this.panels().spawn(PROBE_NAME, plan, opts)
    }, this.home).finally(() => { this.probing = undefined })
    return this.probing
  }

  /** The link to tether-ptyd (created once; it reconnects, and relaunches the host, at the next spawn after a drop). */
  private panels(): PanelHost {
    this.panelHost ??= new PanelHost({
      log: this.log,
      connector: {
        tryOpen: () => this.openPanelHost(false),
        ensure: async () => {
          const c = await this.openPanelHost(true)
          if (!c) throw new Error('o anfitrião de terminais não respondeu')
          return c
        },
      },
    })
    return this.panelHost
  }

  private async openPanelHost(launch: boolean): Promise<HostClient | undefined> {
    const c = await this.connectPanelHost(launch)
    if (c) this.panelHostPid = c.hello.pid
    return c
  }

  /**
   * The plan applies the slot's profile AS IT IS NOW (an edit takes effect on the next start) and refreshes the
   * slot's snapshot of it, so a profile deleted later still launches the slot the way it last ran.
   */
  private async planFor(slot: Slot, resume: Binding | undefined): Promise<LaunchPlan> {
    const { meta } = slot
    const profiles = this.profileStore.profiles()
    const current = profiles.find((p) => p.id === meta.profileId)
    if (current && snapshotProfile(meta, current)) {
      this.saveMeta(meta)
    }
    const profile = withAgentLaunch(meta.agent, this.profileOf(meta, profiles).launch)
    let plan: LaunchPlan
    if (meta.agent === 'shell') plan = await shellAdapter.plan({ slot: meta, cwd: resume?.cwd, profile, exec: this.executor })
    else {
      const adapter = this.adapterOf(meta.agent)
      if (!adapter) throw new RequestError('agent-unavailable', `o agente ${meta.agent} não está disponível`)
      plan = await adapter.plan({ slot: meta, home: this.home, resume, extraArgs: defaultAgentArgs(meta.agent), profile, exec: this.executor, denyPermissionPrompts: denyPermissionPromptsEnabled(this.userSettings.get()) })
    }
    plan = withTabEnv(plan, meta)
    return this.transformPlan ? await this.transformPlan(plan, meta, this.stateOf(slot)) : plan
  }

  /**
   * The channel's start dialog (Claude Code asks to confirm `--dangerously-load-development-channels`): answered once, only
   * while this run has not reported its start, only when the screen shows exactly the dialog the agent described. Anything
   * else gets no key: the slot shows what the agent shows.
   */
  private watchConfirm(slot: Slot, data: string): void {
    const w = slot.confirmWatch!
    if (this.reportedThisRun(slot)) { slot.confirmWatch = undefined; return }
    w.screen = (w.screen + data).slice(-CONFIRM_SCREEN_MAX)
    if (!showsConfirm(w.screen, w.spec)) return
    slot.confirmWatch = undefined
    const pty = slot.pty
    this.log(`slot ${slot.meta.slotId}: channel confirmation recognized; answering`)
    setTimeout(perf.wrap('timer:confirm', () => {
      if (slot.pty !== pty || !isAlive(slot) || this.reportedThisRun(slot)) return
      pty?.write(w.spec.keys)
    }), CONFIRM_DELAY_MS).unref()
  }

  /** A start event of the agent arrived at/after the last spawn (the binding describes what this run opened). */
  private reportedThisRun(slot: Slot): boolean {
    return slot.binding !== undefined && slot.spawnedAt !== undefined && slot.binding.since >= slot.spawnedAt
  }

  /** The last end event of this run says the user left from inside (Claude's SessionEnd reasons; `clear` keeps it alive). */
  private userLeftThisRun(slot: Slot): boolean {
    const since = slot.spawnedAt
    const kept = slot.events?.kept
    if (!since || !kept) return false
    for (let i = kept.length - 1; i >= 0; i--) {
      const e = kept[i]!
      if (e.ts < since) return false
      if (e.kind === 'end') return e.source === 'prompt_input_exit' || e.source === 'logout'
    }
    return false
  }

  /** Records when the run ended (in the meta, so a restarted daemon still knows). */
  private markEnded(slot: Slot): void {
    slot.meta.endedAt = new Date().toISOString()
    this.saveMeta(slot.meta)
  }

  private fail(slot: Slot, code: ErrorCode, message: string): RequestError {
    slot.status = 'error'
    slot.error = { code, message }
    this.dropInput(slot)
    this.markEnded(slot)
    this.log(`slot ${slot.meta.slotId}: ${code}: ${message}`)
    this.broadcastState(slot)
    return new RequestError(code, message)
  }

  /** Agents whose young death counts against the user (Claude's boot strikes); shells are killed at once. */
  private guardsAge(slot: Slot): boolean {
    return slot.meta.agent !== 'shell' && this.minAgentAgeMs > 0
  }

  /**
   * The one wait before any kill of an agent: returns once the process is at least minAgentAgeMs old AND has
   * reported this run (its start event was seen: the agent finished starting); or when the process is gone; or
   * after killWaitCapMs, so a stop can never hang. The ready fallback does NOT release the kill: on a loaded
   * machine Claude takes longer than READY_FALLBACK_MS to report, and killing it then is the boot strike this
   * wait exists to prevent. Polls: the report arrives through the file watcher, which already updates the slot.
   */
  private async awaitKillable(slot: Slot, pty: PtyHandle, onWait?: () => void): Promise<void> {
    if (!this.guardsAge(slot)) return
    const t0 = Date.now()
    const capAt = t0 + this.killWaitCapMs
    const progress = new ScreenProgress(t0)
    let waiting = false
    while (slot.pty === pty && !pty.exit) {
      const now = Date.now()
      // re-read every turn: the pid may arrive (Windows) and the report may land while it waits
      progress.sample(now, slot.scrollback.end) // the screen's byte counter: moves whenever the pane paints
      const check = checkKill(slot, { minAgeMs: this.minAgentAgeMs, now, reported: this.reportedThisRun(slot), capAt, lastChangeAt: progress.lastChangeAt, stallMs: KILL_STALL_MS })
      if (check.verdict === 'release') return
      if (check.verdict === 'cap') {
        slot.capKill = { missing: check.missing, waitedMs: now - t0 }
        this.log(`slot ${slot.meta.slotId}: pid ${pty.pid ?? '?'} still not safe to kill (missing: ${check.missing.join(' + ')}; ${describeAge(slot, this.minAgentAgeMs, now)}, ${slot.status}); killing anyway: ${describeCapReason({ reason: check.reason!, waitedMs: now - t0, capMs: this.killWaitCapMs, stallMs: KILL_STALL_MS, now, lastChangeAt: progress.lastChangeAt })}`)
        return
      }
      if (!waiting) {
        waiting = true
        this.log(`slot ${slot.meta.slotId}: pid ${pty.pid ?? '?'} is too young to kill (${describeAge(slot, this.minAgentAgeMs, now)}, ${slot.status}); waiting`)
        onWait?.()
      }
      await new Promise((r) => setTimeout(r, 250))
    }
  }

  /** Stops the slot's process: dequeues it, waits until its agent may be killed, then kills the PTY tree. */
  private async stopSlot(slot: Slot): Promise<void> {
    this.dequeue(slot)
    if (slot.preLaunch) { // still before its spawn (checks, plan, ronda file): the launch will not happen
      const pre = slot.preLaunch
      slot.preLaunch = undefined
      pre.release()
      if (slot.status === 'starting' && !slot.pty && !slot.launching) {
        slot.status = 'exited'
        this.broadcastState(slot)
        this.pump()
      }
    }
    if (slot.launching) await slot.launching // stop what the host is spawning, not nothing
    const pty = slot.pty
    if (pty) slot.stopAskedOf = slot.spawnedAt
    if (!pty) {
      this.dropInput(slot)
      this.unwatchTitle(slot)
      return
    }
    if (!pty.exit) {
      // The first stop flags the slot `stopping` while it waits (clients show it); a second one joins the wait.
      const first = !slot.stopping
      try {
        await this.awaitKillable(slot, pty, first ? () => { slot.stopping = true; this.broadcastState(slot) } : undefined)
      } finally {
        if (first && slot.stopping) {
          slot.stopping = undefined
          this.broadcastState(slot)
        }
      }
    }
    if (slot.pty !== pty) return // exited by itself and started again meanwhile: that run was not asked to stop
    this.unwatchTitle(slot)
    await pty.kill()
    if (slot.pty === pty) slot.pty = undefined
    await slot.exitTail // the verdict of the run that just ended (unconfirmed or not) is what the stop answers with
  }

  // ---- connections ---------------------------------------------------------------------------

  private onConnection(socket: Socket): void {
    const client: Client = { socket, parser: new LineParser(), attached: new Set(), observing: new Set(), procsWatched: new Set(), conn: ++this.connSeq }
    this.clients.add(client)
    // The pipe can be opened by other accounts of the machine (Windows gives Everyone read on a named pipe Node creates):
    // a connection that never says hello is dropped. The check runs on the next turn of the loop, after the poll phase, so a
    // hello already read but not yet handled (the loop was busy) is not lost to the timer.
    client.helloTimer = setTimeout(() => setImmediate(() => {
      if (client.greeted || socket.destroyed) return
      this.log(`client dropped: no hello in ${this.helloTimeoutMs} ms`)
      socket.destroy()
    }), this.helloTimeoutMs)
    client.helloTimer.unref()
    socket.setEncoding('utf8')
    socket.on('data', perf.wrap('net:client-data', (chunk: string) => {
      for (const line of client.parser.push(chunk)) void this.onLine(client, line.value, line.raw)
    }))
    socket.on('error', (e) => this.log(`client error: ${e.message}`))
    socket.on('close', () => {
      clearTimeout(client.helloTimer)
      this.clients.delete(client)
      for (const id of client.attached) this.slotMap.get(id)?.attached.delete(client)
      for (const id of client.observing) {
        const slot = this.slotMap.get(id)
        if (!slot) continue
        const afar = this.watchedFromAfar(slot)
        slot.observers.delete(client)
        this.afarChanged(slot, afar)
      }
      for (const name of client.procsWatched) this.unwatchProc(client, name)
      this.door.connClosed(client.conn)
    })
  }

  /** A `remote` connection (the portal, on a device's behalf) observes the slot now: what the pane's mark "seen from afar" reads. */
  private watchedFromAfar(slot: Slot): boolean {
    for (const c of slot.observers) if (c.kind === 'remote') return true
    return false
  }

  /** The slot began or stopped being watched from afar: every client is told by the slot's state (`afar`), and only then. */
  private afarChanged(slot: Slot, before: boolean): void {
    const now = this.watchedFromAfar(slot)
    if (now === before) return
    if (!now) { slot.afarTypedAt = undefined; slot.afarSaidAt = undefined; this.afarBurstClose(slot) }
    this.broadcastState(slot)
  }

  /** Counts keys from afar into the slot's burst; a pause longer than AFAR_BURST_GAP_MS closes the open one first (no timer). */
  private afarBurstAdd(slot: Slot, bytes: number, now: number): void {
    const b = slot.afarBurst
    if (b && now - b.to > this.afarBurstGapMs) this.afarBurstClose(slot)
    if (!slot.afarBurst) slot.afarBurst = { from: now, to: now, bytes }
    else { slot.afarBurst.to = now; slot.afarBurst.bytes += bytes }
  }

  /** Writes the open burst's line (counts and instants only, never the keys) and forgets it. */
  private afarBurstClose(slot: Slot): void {
    const b = slot.afarBurst
    if (!b) return
    slot.afarBurst = undefined
    this.log(`slot ${slot.meta.slotId}: afar typed: bytes=${b.bytes} from=${new Date(b.from).toISOString()} to=${new Date(b.to).toISOString()}`)
  }

  /** Keys came from afar: the state says it again only when the instant it carries is older than AFAR_TYPED_REFRESH_MS. */
  private afarTyped(slot: Slot): void {
    const at = slot.afarTypedAt
    if (at === undefined || (slot.afarSaidAt !== undefined && at - slot.afarSaidAt < AFAR_TYPED_REFRESH_MS)) return
    slot.afarSaidAt = at
    this.broadcastState(slot)
  }

  /** The slot has no pty yet but is about to: reserved by a launch (host spawn in flight) or by the boot's adoption. */
  private awaitsPty(slot: Slot): boolean {
    return !slot.pty && (slot.status === 'starting' || slot.launching !== undefined)
  }

  /** Writes input to the slot's pty, or holds it (bounded) while the pty is still coming; an exited or stopped slot drops it as before. */
  private writeInput(slot: Slot, data: string, probe: unknown, arrive: number): void {
    if (this.awaitsPty(slot)) { this.queueInput(slot, data, probe, arrive); return }
    if (probe) this.writeProbed(slot, data, probe, arrive)
    else slot.pty?.write(data)
  }

  /** Keystrokes for the slot: to its pty (writeInput), to its attention, and to the agent door with who typed them. */
  private typeInto(slot: Slot, data: string, probe: unknown, arrive: number, origin: InputOrigin, mark?: InputMark): void {
    this.writeInput(slot, data, probe, arrive)
    if (!mark?.answer) this.noteSubmission(slot, data)
    if (slot.attention.input(data)) this.broadcastState(slot)
    this.door.input(slot.meta.slotId, data, origin, mark)
    if (data === '\x1b' && !mark?.answer) this.pauseEscByHand(slot)
  }

  /** Keys came through the pipe: whose they are, for the slot's last person input and for who used the shell. */
  private noteTypist(slot: Slot, data: string, asker: AskerIdentity | undefined): void {
    const agent = agentIn(asker)
    if (agent !== undefined) { this.agentUsed(slot, agent); return }
    this.notePersonInput(slot)
    if (countsAsTyping(data)) this.personUsed(slot) // an answer of the person's terminal emulator is not her typing
  }

  /** An agent's act is about to reach the shell's run. In memory at once (and queued for the disk, only when it changes). */
  private agentUsed(slot: Slot, agent: string | undefined): void {
    const used = slot.meta.usedByAgents ?? []
    if (slot.meta.agent !== 'shell' || agent === undefined || used.includes(agent)) return
    slot.meta.usedByAgents = [...used, agent]
    this.saveMeta(slot.meta)
  }

  private personUsed(slot: Slot): void {
    if (!slot.meta.usedByAgents) return
    delete slot.meta.usedByAgents
    this.saveMeta(slot.meta)
  }

  /** The same for a start: an agent's is on disk before the process is; the person's clears it, once no older run is alive. */
  private async noteStarter(slot: Slot, by: AskerIdentity | undefined): Promise<void> {
    const agent = agentIn(by)
    if (agent !== undefined) {
      this.agentUsed(slot, agent)
      await this.store.flush(slotMetaPath(this.home, slot.meta.slotId))
    } else if (!isAlive(slot) && !this.awaitsPty(slot)) this.personUsed(slot)
  }

  /** Keys typed by a person's client: the slot's last-person-input moves in memory at once, to disk (and the clients) at most once a minute. */
  private notePersonInput(slot: Slot): void {
    const now = Date.now()
    slot.meta.lastPersonInputAt = new Date(now).toISOString()
    if (slot.personSavedAt !== undefined && now - slot.personSavedAt < PERSON_INPUT_SAVE_MS) return
    slot.personSavedAt = now
    this.saveMeta(slot.meta)
    this.broadcastState(slot)
  }

  /**
   * The first line submitted to a slot (by anyone) is its conversation start; later input costs nothing. A shell slot only
   * learns THAT something was submitted: what is typed there may be a secret, so no excerpt is kept, stored or sent (the pending
   * line is held as a length of placeholders, only to tell an empty Enter from a real one).
   */
  private noteSubmission(slot: Slot, data: string): void {
    if (slot.meta.hadConversation === true) return
    const shell = slot.meta.agent === 'shell'
    const step = typedLineStep(slot.pendingLine ?? '', data)
    if (step.submitted === undefined) { slot.pendingLine = step.pending ? (shell ? 'x'.repeat(step.pending.length) : step.pending) : undefined; return }
    slot.pendingLine = undefined
    slot.meta.hadConversation = true
    delete slot.meta.conversationElsewhere // it has a conversation of its own now
    if (!shell) slot.meta.conversationStart = step.submitted
    this.saveMeta(slot.meta)
    this.broadcastState(slot)
  }

  private queueInput(slot: Slot, data: string, probe: unknown, arrive: number): void {
    const q = (slot.inputQueue ??= { items: [], bytes: 0 })
    const size = Buffer.byteLength(data)
    // Once something is dropped, nothing later is kept: a gap in the middle of the typed text would write garbage.
    if (q.overflowed || q.bytes + size > INPUT_QUEUE_MAX_BYTES) {
      if (slot.inputDropped === undefined) this.log(`slot ${slot.meta.slotId}: input queue full (${INPUT_QUEUE_MAX_BYTES} bytes) while the terminal is not ready; dropping the excess`)
      slot.inputDropped = (slot.inputDropped ?? 0) + size
      q.overflowed = true
      return
    }
    q.items.push({ data, probe, arrive })
    q.bytes += size
  }

  /** The pty just became the slot's: writes what waited for it, in order, before any newer input can. */
  private flushInput(slot: Slot): void {
    const q = slot.inputQueue
    slot.inputQueue = undefined
    if (!q || !slot.pty) return
    for (const it of q.items) {
      if (it.probe) this.writeProbed(slot, it.data, it.probe, it.arrive)
      else slot.pty.write(it.data)
    }
  }

  /** The run the queued input was meant for is not coming (launch failed, slot stopped, exited or removed). */
  private dropInput(slot: Slot): void {
    slot.inputQueue = undefined
  }

  /** Input with a probe: stamps arrival and the PTY write, and leaves the probe pending for the slot's next output. */
  private writeProbed(slot: Slot, data: string, raw: unknown, arrive: number): void {
    const probe = parseProbe(raw)
    if (!probe || !slot.pty) { slot.pty?.write(data); return }
    slot.pty.write(data)
    const written = extendProbe(extendProbe(probe, arrive), stamp())
    slot.probe = { probe: written, at: Date.now() }
  }

  /** The pending probe leaving with an output: its `out` stamp is added; a slow one raises the `key-echo` incident. */
  private takeProbe(slot: Slot): Probe | undefined {
    const pending = slot.probe!
    slot.probe = undefined
    if (Date.now() - pending.at > PROBE_TTL_MS) return undefined
    const probe = extendProbe(pending.probe)
    if (isSlow(probe, ECHO_INCIDENT_MS)) perf.incident('key-echo', { slotId: slot.meta.slotId, seq: probe.seq, t: probe.t })
    return probe
  }

  /** The client no longer watches the process' output; the host attachment goes with the last watcher. */
  private unwatchProc(client: Client, name: string): void {
    client.procsWatched.delete(name)
    const set = this.procWatchers.get(name)
    const afar = this.procWatchedFromAfar(name)
    if (!set?.delete(client)) return
    this.procAfarChanged(name, afar)
    if (set.size) return
    this.procWatchers.delete(name)
    this.procs.detachOutput(name)
  }

  /** The process is gone from the board: nobody watches its name any more (the host already forgot its run). */
  private dropProcWatchers(name: string): void {
    const set = this.procWatchers.get(name)
    if (!set) return
    for (const c of set) c.procsWatched.delete(name)
    this.procWatchers.delete(name)
    this.procs.detachOutput(name)
  }

  /** A `remote` connection (the portal, on a device's behalf) watches the process' output now: the state's `afar`. */
  private procWatchedFromAfar(name: string): boolean {
    for (const c of this.procWatchers.get(name) ?? []) if (c.kind === 'remote') return true
    return false
  }

  /** The process began or stopped being watched from afar: its state goes out again (the `proc` event), and only then. */
  private procAfarChanged(name: string, before: boolean): void {
    if (this.procWatchedFromAfar(name) !== before) this.procs.afarChanged(name)
  }

  private send(client: Client, msg: DaemonMessage): void {
    if (client.socket.destroyed || !client.socket.writable) return
    client.socket.write(encode(msg))
  }

  /**
   * Events go only to clients that completed the hello: a connection that did not is nobody's. And never with a value of an
   * environment variable (env-names.ts).
   */
  private broadcast(msg: Event, kinds?: readonly string[]): void {
    const out = forBroadcast(msg)
    for (const c of this.clients) if (c.greeted && (!kinds || (c.kind !== undefined && kinds.includes(c.kind)))) this.tell(c, out)
  }

  /** Sends an event to a client; to a pane that has only the sight of a being, what the being reaches of it. */
  private tell(client: Client, event: Event): void {
    const being = client.asker && this.sightOf(client)
    const out = being === undefined ? event : this.eventSeen(client, being, event)
    if (out) this.send(client, out)
  }

  private eventSeen(client: Client, being: string, event: Event): Event | undefined {
    if (BEING_PANE_EVENTS[event.t] === 'never') return undefined
    switch (event.t) {
      case 'state': return this.reaches(client, being, event.slot.slotId) ? { ...event, slot: this.stateSeen(being, event.slot) } : undefined
      case 'data': case 'resized': case 'removed': return this.reaches(client, being, event.slotId) ? event : undefined
      case 'desks': { const map = this.door.mapSeen?.(being); return map && { ...event, map } }
      case 'object': return this.door.sees?.(being, event.kind, event.objectId) ? event : undefined
      case 'pause': { const batch = this.pauseSeen(client, being, event.batch); return batch && { ...event, batch } }
      case 'proc': return this.procs.comesFrom(being, event.proc.name) ? event : undefined
      case 'proc-data': return this.procs.comesFrom(being, event.name) ? event : undefined
      default: return undefined
    }
  }

  /**
   * The isolated being whose sight is all this guarded connection has, asked anew each time; undefined: no limit. A process
   * says which being it comes from; a pane forgotten since the hello stays with the being it came from.
   */
  private sightOf(client: Client): string | undefined {
    const { asker } = client
    if (!asker) return undefined
    if (isPaneAsker(asker)) {
      const slot = this.slotMap.get(asker.slotId)
      if (slot) {
        const being = this.door.isolatedIn?.(asker.slotId)
        client.ofBeing = being ?? originOf(slot.meta)
        return being
      }
    } else client.ofBeing = asker.being
    return client.ofBeing !== undefined && this.door.isolated?.(client.ofBeing) !== false ? client.ofBeing : undefined
  }

  /** The connection's own pane, or one its being reaches. */
  private reaches(client: Client, being: string, slotId: unknown): boolean {
    if (typeof slotId !== 'string') return false
    return (isPaneAsker(client.asker) && client.asker.slotId === slotId && this.slotMap.has(slotId)) || this.door.sees?.(being, 'pane', slotId) === true
  }

  private stateSeen(being: string, state: SlotState): SlotState { return this.door.asSeen?.(being, state) ?? state }

  private statesSeen(client: Client, being: string): SlotState[] {
    return this.slots().filter((s) => this.reaches(client, being, s.slotId)).map((s) => this.stateSeen(being, s))
  }

  /** The batch with the panes the being reaches; none of them in it: as when there is no batch. */
  private pauseSeen(client: Client, being: string, batch: PauseBatch | undefined): PauseBatch | undefined {
    const entries = batch?.entries.filter((e) => this.reaches(client, being, e.slotId)) ?? []
    return batch && entries.length > 0 ? { ...batch, entries } : undefined
  }

  private broadcastState(slot: Slot): void {
    const state = this.stateOf(slot)
    this.broadcast({ t: 'state', slot: state })
    this.indexSlot(state)
    this.noteTabTitle(slot, state)
    this.door.stateChanged(state)
    // A due ronda goes as soon as the agent turns idle, not at the next retry.
    if (slot.rondaDue && this.rondaBlocker(slot) === undefined) setImmediate(() => this.rondaTick(slot))
    // The pause guard sees the agent start working: checked once the caller's synchronous step is over.
    const working = slot.attention.turn === 'busy' && !slot.attention.delegating
    const was = slot.pauseWorking === true
    slot.pauseWorking = working
    if (working !== was && this.batch) queueMicrotask(() => { if (working) this.pauseGuard(slot); else this.pauseTurnEnded(slot) })
  }

  private async onLine(client: Client, value: Record<string, unknown> | undefined, raw: string): Promise<void> {
    if (!value) {
      const id = guessId(raw)
      if (id !== undefined) this.send(client, { t: 'error', id, code: 'bad-request', message: 'linha não é JSON válido' })
      return
    }
    const msg = value as Partial<ClientMessage>
    if (!client.greeted && msg.t !== 'auth' && msg.t !== 'hello') {
      // Before the hello nothing is done: keystrokes are dropped, any other request is refused.
      const id = (msg as { id?: unknown }).id
      if (typeof id === 'number') this.send(client, { t: 'error', id, code: 'auth-required', message: 'identifique-se primeiro (hello)' })
      return
    }
    if (client.kind === 'remote' && !this.withinRemoteReach(client, msg)) return
    const asker = client.asker ? this.identityOf(client.asker) : undefined
    const sight = client.asker && this.sightOf(client)
    if (client.asker && asker && !this.withinAskerReach(client, client.asker, asker, msg, sight)) return
    const byAgent = agentIn(asker) !== undefined
    if (asker?.who === 'being' && typeof (msg as { id?: unknown }).id === 'number') {
      // What only the person's power lets it do leaves its author in the log.
      const cls = askerClassOf(msg as Record<string, unknown>)
      const on = (msg as { slotId?: unknown }).slotId
      if (cls === 'person' || ((cls === 'pane' || cls === 'pane-open-close') && on !== asker.pane)) this.log(`${msg.t}${typeof on === 'string' ? ` on slot ${on.slice(0, 64)}` : ''} by ${asker.being} in slot ${asker.pane}`)
    }
    if (msg.t === 'input') {
      const arrive = msg.probe ? stamp() : 0 // line received: the first daemon stamp
      const slot = typeof msg.slotId === 'string' ? this.slotMap.get(msg.slotId) : undefined
      if (slot && typeof msg.data === 'string') {
        // Keys from afar are the person's (origin `user`, like the app's); the slot's state says when they last came.
        const afar = client.kind === 'remote'
        if (afar) { slot.afarTypedAt = Date.now(); this.afarBurstAdd(slot, Buffer.byteLength(msg.data, 'utf8'), slot.afarTypedAt) }
        this.noteTypist(slot, msg.data, asker)
        this.typeInto(slot, msg.data, msg.probe, arrive, byAgent ? 'agent' : 'user')
        if (afar) this.afarTyped(slot)
      }
      return
    }
    if (msg.t === 'typed') {
      // Already written to the pane in the host by a direct client: only the attention hears it, the PTY is not touched.
      const slot = typeof msg.slotId === 'string' ? this.slotMap.get(msg.slotId) : undefined
      if (slot && typeof msg.data === 'string') {
        this.noteTypist(slot, msg.data, asker)
        this.noteSubmission(slot, msg.data)
        if (slot.attention.input(msg.data)) this.broadcastState(slot)
        this.door.input(slot.meta.slotId, msg.data, byAgent ? 'agent' : 'user')
        if (msg.data === '\x1b') this.pauseEscByHand(slot)
      }
      return
    }
    const id = (msg as { id?: unknown }).id
    if (typeof id !== 'number') return // not a request we can answer
    let reply: Reply
    try {
      // `req:<t>` is the synchronous part (to the first await); `req:<t>:wall` the clock time until the answer is ready.
      const label = `req:${String(msg.t)}`
      const asked = (msg as { slotId?: unknown }).slotId
      const slotId = typeof asked === 'string' && this.slotMap.has(asked) ? asked : undefined
      reply = await perf.timedAsync(`${label}:wall`, () => perf.timed(label, () => this.handle(client, msg as Request, sight), slotId))
      if (sight !== undefined && reply.t === 'ok' && reply.slot) reply = { ...reply, slot: this.stateSeen(sight, reply.slot) }
    } catch (e) {
      const err = e instanceof RequestError ? e : e instanceof DoorError ? new RequestError(e.code, e.message) : new RequestError('bad-request', (e as Error).message)
      reply = { t: 'error', id, code: err.code, message: err.message }
    }
    this.send(client, reply)
    if (client.closeAfterReply) client.socket.end()
  }

  /**
   * Who a connection with an `asker` is now: the key is checked every time (its run may have ended since the hello). A shell pane
   * is the person's own terminal. A pane forgotten since the hello proves nothing: it never becomes the person.
   */
  private identityOf(asker: Asker): AskerIdentity {
    if (!isPaneAsker(asker)) return { who: 'unproven', why: 'agent-process' }
    const slot = this.slotMap.get(asker.slotId)
    if (!slot || this.door.proves?.(asker.slotId, asker.key) !== true) return { who: 'unproven', ...(slot?.meta.agent === 'shell' ? { why: 'shell-ended' as const } : {}) }
    return this.actorOf(slot)
  }

  /** The connection is not the person's: what it starts in the background does not become hers. */
  private byAgent(client: Client): boolean { return client.asker !== undefined && this.identityOf(client.asker).who !== 'person' }

  /**
   * Whose acts are those of a pane that proved itself: an agent's pane is that agent; a shell is the person, unless an agent
   * created it (whoever types there), used it since the person last did, or commands it now with the hand: then it is that agent.
   * Nobody, once that agent's pane is gone, or when they are more than one (each would borrow the other's panes).
   * A pane that comes from a being with the person's power acts with it, whatever its kind, unless someone who does not come
   * from that being used the shell, or the pane is limited by an isolated being it was given to; `pane` is the agent that opened the shell, else the pane itself. Of a being without that power,
   * a shell no agent opened is itself alone.
   */
  private actorOf(slot: Slot, depth = 0): AskerIdentity {
    const { slotId, agent, creator } = slot.meta
    const origin = originOf(slot.meta)
    const total = origin !== undefined && this.door.isolated?.(origin) === false
    // Given to an isolated being, it has that one's limit and not the power it was born with.
    const powered = total && this.door.isolatedIn?.(slotId) === undefined
    if (agent !== 'shell') return powered ? { who: 'being', being: origin, pane: slotId } : { who: 'agent', slotId }
    const maker = creator?.slotId !== undefined ? this.slotMap.get(creator.slotId) : undefined
    const commander = this.door.commanderOf?.(slotId)
    const users = [...(slot.meta.usedByAgents ?? []), ...(commander !== undefined ? [commander] : [])]
    const byAgent = maker !== undefined && maker.meta.agent !== 'shell'
    if (total) {
      const foreign = users.some((id) => id !== origin && id !== slotId && originOf(this.slotMap.get(id)?.meta) !== origin)
      if (foreign) return { who: 'unproven', why: 'two-agents' }
      if (powered) return { who: 'being', being: origin, pane: byAgent ? maker.meta.slotId : slotId }
    }
    if (origin !== undefined && !byAgent) return { who: 'agent', slotId }
    const actors = new Map<string | undefined, AskerIdentity>()
    const agentOf = (id: string | undefined): string | undefined => {
      const from = id !== undefined && depth < 8 ? this.slotMap.get(id) : undefined
      const by = from ? this.actorOf(from, depth + 1) : undefined
      if (by) actors.set(agentIn(by), by)
      return agentIn(by)
    }
    const ids = [...(madeByAgent(creator) ? [creator.slotId] : []), ...(origin === undefined ? users : users.filter((id) => id !== origin && id !== slotId))]
    if (ids.length === 0) return { who: 'person' }
    const by = [...new Set(ids.map(agentOf))]
    if (by.includes(undefined)) return { who: 'unproven', why: 'agent-gone' }
    const only = by.length === 1 ? actors.get(by[0]) : undefined
    if (only?.who === 'being') return only
    return by.length === 1 ? { who: 'agent', slotId: by[0]!, shell: slotId } : { who: 'unproven', why: 'two-agents' }
  }

  private beingActing(slotId: string): string | undefined {
    const slot = this.slotMap.get(slotId)
    const who = slot && this.actorOf(slot)
    return who?.who === 'being' ? who.being : undefined
  }

  /** The name what the pane makes is signed with: its own, after the being's when it acts with the power of one. */
  private signatureOf(slotId: string): string | undefined {
    const own = this.slotMap.get(slotId)?.meta.name
    const being = this.beingActing(slotId)
    return being === undefined ? own : `${this.door.beingName?.(being) ?? being}, na guia ${own ?? slotId}`
  }

  /** The one guard of what a pane asks through the pipe: a refusal answers `door-denied` to a request and drops a keystroke. Logs the type and the slot alone. */
  private withinAskerReach(client: Client, asker: Asker, who: AskerIdentity, msg: Partial<ClientMessage>, sight?: string): boolean {
    const why = askerRefusal(who, msg as Record<string, unknown>, (slotId, paneId, act) =>
      (sight !== undefined && !this.reaches(client, sight, paneId) ? undefined : this.door.actOn?.(slotId, paneId, act)) ?? 'not-commanded', sight !== undefined)
    if (!why) return true
    const id = (msg as { id?: unknown }).id
    const answered = typeof id === 'number'
    if (answered || !client.dropLogged) this.log(`${isPaneAsker(asker) ? `slot ${asker.slotId}` : 'a process of an agent'}: ${why === 'unknown-type' ? 'a message of unknown type' : msg.t} refused to its pane (${why})`)
    const limit = answered && isPaneAsker(asker) ? this.door.limitReason?.(asker.slotId) : undefined
    if (answered) this.send(client, { t: 'error', id, code: 'door-denied', message: askerRefusalMessage(why, who) + (limit ? `. Esta guia está ${limit}` : '') })
    else client.dropLogged = true
    return false
  }

  /**
   * The portal's reach (RR3 gate B-8), checked here and not only in the portal: a `remote` client sends only a type that
   * PIPE_REACH does not mark `never`, and `ext-request` only as a pair of the remote's reach (src/remoted/reach.ts, the
   * table the portal sends by). A refusal answers `door-denied` to a request, drops a keystroke, keeps the connection,
   * and logs the type alone: never the extension, the name nor the arguments the client sent.
   */
  private withinRemoteReach(client: Client, msg: Partial<ClientMessage>): boolean {
    const t = (msg as { t?: unknown }).t
    const typeOk = remoteMaySend(t)
    // An act (class `op`, RR5 5.2) only with the fields and values its rule lists: never `by` nor a wait, and a recipe only in
    // the form of "Novo processo" from afar (RR5 5.5, src/remoted/recipe.ts remoteRecipeOk: no secret-looking variable).
    const isAct = typeOk && PIPE_REACH[t as keyof typeof PIPE_REACH] === 'op'
    // Peeking (RR6 6.1): `attach` only as an observer, `detach` as is; fields by REMOTE_OBSERVE_ARGS, so a device never sets a size.
    const isObserve = typeOk && PIPE_REACH[t as keyof typeof PIPE_REACH] === 'observe'
    // Typing from afar (RR6 6.2): `input` only into a slot THIS connection observes now, by the list tetherd keeps itself.
    const observed = t !== 'input' || client.observing.has((msg as { slotId?: unknown }).slotId as string)
    const fieldsOk = isAct ? remoteMayAct(msg as Record<string, unknown>) : isObserve ? remoteMayObserve(msg as Record<string, unknown>) && observed : true
    if (typeOk && (t === 'ext-request' ? remoteMayRequest((msg as { ext?: unknown }).ext, (msg as { name?: unknown }).name) : fieldsOk)) return true
    const what = typeOk ? (isAct || isObserve ? `a ${String(t)} outside its reach` : 'an ext-request outside its reach') : typeof t === 'string' && Object.hasOwn(PIPE_REACH, t) ? t : 'a message of unknown type'
    this.log(`remote client: ${what} refused`)
    const id = (msg as { id?: unknown }).id
    if (typeof id === 'number') this.send(client, { t: 'error', id, code: 'door-denied', message: 'fora do alcance do portal remoto' })
    return false
  }

  /** `auth`: the first step of the handshake (pipe-key.ts). Answers before the hello; never twice for a greeted client. */
  private async auth(client: Client, req: Extract<Request, { t: 'auth' }>): Promise<Reply> {
    if (client.greeted) throw new RequestError('bad-request', 'conexão já identificada')
    if (!isNonce(req.nonce)) throw new RequestError('bad-request', 'nonce inválido (64 dígitos hexadecimais)')
    const key = await this.pipeKey
    const daemon = newNonce()
    client.challenge = { client: req.nonce, daemon }
    return { t: 'ok', id: req.id, auth: { nonce: daemon, proof: daemonProof(key, req.nonce, daemon) } }
  }

  /**
   * The hello's proof, once per connection; a refusal closes the connection after its reply. The first hello fixes who the
   * client is (RR4 B-1): another one is refused and logged, so a `remote` never relabels itself `app` past its reach.
   */
  private async checkHello(client: Client, req: Extract<Request, { t: 'hello' }>): Promise<void> {
    if (client.greeted) {
      this.log(`client refused: a second hello (${client.kind ?? 'unlabelled'})`)
      throw new RequestError('bad-request', 'conexão já identificada')
    }
    const challenge = client.challenge
    client.challenge = undefined
    if (req.proof === undefined || !challenge) {
      client.closeAfterReply = true
      this.log(`client refused: hello without proof (${String(req.client)}, protocol ${String(req.v)})`)
      throw new RequestError('auth-required', `este tetherd (versão ${DAEMON_VERSION}) só atende quem prova ser o mesmo usuário, e este cliente é de uma versão anterior do tether: atualize o tether e abra de novo o app ou o terminal`)
    }
    if (!sameProof(req.proof, clientProof(await this.pipeKey, challenge.client, challenge.daemon))) {
      client.closeAfterReply = true
      this.log(`client refused: the hello's proof does not match (${String(req.client)})`)
      throw new RequestError('auth-failed', 'a identificação não confere com a chave deste tetherd')
    }
  }

  /** `sight`: the isolated being whose sight is all the asking pane has (BEING_PANE_RULES); undefined: no limit. */
  private async handle(client: Client, req: Request, sight?: string): Promise<Reply> {
    const { id } = req
    const rule = sight !== undefined ? BEING_PANE_RULES[req.t] : undefined
    if (sight !== undefined && rule === 'slot') {
      const { slotId } = req as { slotId?: unknown }
      if (typeof slotId === 'string' && slotId && !this.reaches(client, sight, slotId)) throw unknownSlot(slotId)
    }
    if (sight !== undefined && rule === 'proc') await this.procAct(() => this.procs.assertOf(sight, String((req as { name?: unknown }).name)))
    if (client.asker && req.t.startsWith('proc-')) req = { ...req, by: this.byOf(client, sight, (req as { by?: ProcBy }).by) } as Request
    switch (req.t) {
      case 'auth':
        return await this.auth(client, req)
      case 'hello':
        await this.checkHello(client, req)
        if (typeof req.client === 'string') {
          // The portal's label needs the portal's credential (M-5): without it the connection is a plain cli.
          client.kind = req.client === 'remote' && !isPortalCredential(this.home, req.cred) ? 'cli' : req.client
          if (req.client === 'remote' && client.kind !== 'remote') this.log('client: a hello as remote without the portal credential; treated as cli')
        }
        if (req.asker !== undefined) {
          const asker = parseAsker(req.asker)
          if (!asker) {
            client.closeAfterReply = true
            throw new RequestError('bad-request', 'identidade do painel inválida')
          }
          await this.door.keysReady?.()
          // A pane of another tether (its environment names a slot unknown here) is the person's client, as one with no asker.
          if (!isPaneAsker(asker) || this.slotMap.has(asker.slotId)) client.asker = asker
        }
        if (req.direct === true) client.direct = true
        client.greeted = true
        clearTimeout(client.helloTimer)
        return { t: 'ok', id, hello: { v: PROTOCOL_VERSION, pid: this.pid, version: DAEMON_VERSION, exec: process.execPath, ...(client.kind ? { client: client.kind } : {}), ...(client.asker ? { acts: actsAs(this.identityOf(client.asker)) } : {}), ...(client.kind === 'app' && this.extFailed ? { extFailed: this.extFailed } : {}), ...(client.kind === 'app' && this.extBuilds ? { extBuilds: this.extBuilds } : {}) } }
      case 'list':
        return { t: 'ok', id, slots: sight === undefined ? this.slots() : this.statesSeen(client, sight) }
      case 'probe':
        try { await this.probe() } catch (e) {
          this.log(`probe terminal: ${errorText(e)}`)
          throw new RequestError('spawn-failed', errorText(e))
        }
        return { t: 'ok', id }
      case 'sessions-summary':
        return { t: 'ok', id, summary: (sight === undefined ? this.sessions : this.sessionsSeen(client, sight).index).summary() }
      case 'sessions-query':
        if (sight !== undefined) return { t: 'ok', id, sessions: runQuery(this.sessionsSeen(client, sight), req.query ?? {}, Date.now()) }
        return { t: 'ok', id, sessions: runQuery({ index: this.sessions, slot: (s) => this.sessionStates.get(s), slots: () => this.sessionStates.values() }, req.query ?? {}, Date.now()) }
      case 'context': {
        const now = Date.now()
        const hidden = (slotId: string): boolean => sight !== undefined && !this.reaches(client, sight, slotId)
        if (typeof req.slot === 'string' && req.all !== true) {
          if (hidden(req.slot)) return { t: 'ok', id, context: null }
          const g = await this.context.fresh(req.slot)
          if (!g || req.composition !== true) return { t: 'ok', id, context: g ? withAge(g, now) : null }
          const extras = this.context.extras(req.slot)
          const composition = await this.context.composition(req.slot)
          return { t: 'ok', id, context: withAge(g, Date.now()), ...(extras ? { extras } : {}), ...(composition ? { composition } : {}) }
        }
        if (req.all !== true) throw new RequestError('bad-request', 'context pede slot ou all')
        const limit = typeof req.limit === 'number' && Number.isInteger(req.limit) && req.limit > 0 ? Math.min(req.limit, CONTEXT_PAGE_MAX) : CONTEXT_PAGE_MAX
        const asked = Array.isArray(req.slots) ? req.slots.filter((s): s is string => typeof s === 'string') : undefined
        // A hidden one keeps its place in the list, where the page's cursor counts, as one that does not exist.
        const slots = sight === undefined ? asked : (asked ?? [...this.slotMap.keys()]).map((s) => (hidden(s) ? '' : s))
        const r = this.context.list({ limit, ...(slots ? { slots } : {}), ...(typeof req.since === 'number' ? { since: req.since } : {}), ...(typeof req.cursor === 'string' ? { after: req.cursor } : {}) })
        const items = r.items.map((g) => withAge(g, now))
        return { t: 'ok', id, contexts: { rev: r.rev, items, ...(r.next !== undefined ? { next: r.next } : {}) } }
      }
      case 'perf':
        return { t: 'ok', id, perf: perf.snapshot(typeof req.since === 'number' ? req.since : 0) }
      case 'debug-block': {
        if (process.env.TETHER_TEST_BLOCK !== '1') throw new RequestError('bad-request', 'debug-block indisponível')
        const ms = req.ms
        if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0 || ms > DEBUG_BLOCK_MAX_MS) throw new RequestError('bad-request', `ms inválido (0 < ms <= ${DEBUG_BLOCK_MAX_MS})`)
        setImmediate(perf.wrap('req:debug-block', () => {
          perf.incident('debug-block', { ms })
          busyWait(ms)
        }))
        return { t: 'ok', id }
      }
      case 'create': {
        // `desk` (optional): the pane is asked into that desk. The CLI (`tether new`) without it lets the affinity rule choose
        // (the desk of the agent that asks, or the person's screen); any other client without it is exactly as before.
        // A connection that said its pane creates as who it is; the message's own `slotId` counts only for one that did not.
        const who = client.asker ? this.identityOf(client.asker) : undefined
        const author = req.call === undefined ? undefined : this.door.functions?.authorOf(client.conn, req.call)
        if (req.call !== undefined && !author) throw callOver()
        if (sight !== undefined && !this.reaches(client, sight, req.sameLeadAs)) delete req.sameLeadAs
        const auto = req.desk === undefined && client.kind === 'cli'
        if (req.desk === undefined && !auto) return { t: 'ok', id, slot: this.stateOf(await this.createSlot(req, undefined, who, author)) }
        if (req.desk !== undefined && (typeof req.desk !== 'string' || !req.desk)) throw new RequestError('bad-request', 'desk inválido')
        if (req.slotId !== undefined && (typeof req.slotId !== 'string' || !req.slotId || (req.key !== undefined && typeof req.key !== 'string'))) throw new RequestError('bad-request', 'identidade inválida')
        const asker = isPaneAsker(client.asker) ? client.asker : (req.slotId !== undefined ? { slotId: req.slotId, ...(req.key !== undefined ? { key: req.key } : {}) } : undefined)
        const request = () => this.door.deskRequest!(req.desk as string | undefined, asker, auto, who?.who === 'agent' ? who.slotId : who?.who === 'being' && this.slotMap.get(who.pane)?.meta.agent !== 'shell' ? who.pane : undefined)
        const placed = this.door.deskRequest ? (sight !== undefined && this.door.within ? this.door.within(sight, request) : request()) : req.desk !== undefined ? { paneRequest: { deskId: req.desk } } : undefined
        const slot = await this.createSlot(req, placed ? { paneRequest: placed.paneRequest } : undefined, who, author)
        placed?.opened?.()
        if (placed) this.door.noteHabit?.(placed.paneRequest.deskId, { folder: req.cwd, ...(req.profileId ? { profileId: req.profileId } : {}) })
        return { t: 'ok', id, slot: this.stateOf(slot) }
      }
      case 'start': {
        const slot = this.slot(req.slotId)
        // RR5 M-2: a slot made from afar started again from afar holds the live ceiling of its creation (afar-caps.ts); its
        // place is held until the start is done (S-4: starts at once see each other).
        const held = client.kind === 'remote' ? this.afarCaps.wakeSlots([this.stateOf(slot)], () => this.slots()) : undefined
        if (client.kind === 'remote' && !held) throw new RequestError('too-many', 'agentes de longe demais rodando agora')
        try {
          await this.noteStarter(slot, client.asker && this.identityOf(client.asker))
          await this.manualStart(slot, req.choice === 'new' || req.choice === 'resume' ? req.choice : undefined)
        } finally { held?.() }
        return { t: 'ok', id, slot: this.stateOf(slot) }
      }
      case 'attach': {
        const slot = this.slot(req.slotId)
        const slotId = slot.meta.slotId
        const observe = req.observe === true
        const afar = this.watchedFromAfar(slot)
        // One role per slot and connection: a second attach of the other kind moves the connection to it.
        if (observe) {
          client.attached.delete(slotId)
          slot.attached.delete(client)
          client.observing.add(slotId)
          slot.observers.add(client)
        } else {
          client.observing.delete(slotId)
          slot.observers.delete(client)
          client.attached.add(slotId)
          slot.attached.add(client)
          this.resize(slot, req.cols, req.rows)
        }
        this.afarChanged(slot, afar)
        // Every reply carries the size the PTY has now: the observer draws at it (it never sets it), and an attach sent
        // without cols/rows (a window pane that has not measured yet) leaves the PTY as it is and sizes its xterm by it.
        const size = { cols: slot.cols, rows: slot.rows }
        // A direct client takes a hosted pane's scrollback from the host's ring, as it takes its output.
        if (client.direct && slot.ptyHosted && slot.pty && !slot.pty.exit) return { t: 'ok', id, slot: this.stateOf(slot), ...size }
        return { t: 'ok', id, slot: this.stateOf(slot), scrollback: slot.scrollback.text(), ...size }
      }
      case 'seen': {
        const slot = this.slot(req.slotId)
        // Attention rerouted to a live owner is the owner's to clear (`attention.seen`): a pipe client's `seen` leaves it alone.
        if (this.stateOf(slot).attentionFor) return { t: 'ok', id }
        if (slot.attention.seen()) this.broadcastState(slot)
        return { t: 'ok', id }
      }
      case 'unseen': {
        this.setUnread(this.slot(req.slotId), !req.off)
        return { t: 'ok', id }
      }
      case 'detach': {
        const slot = this.slot(req.slotId)
        const afar = this.watchedFromAfar(slot)
        client.attached.delete(slot.meta.slotId)
        slot.attached.delete(client)
        client.observing.delete(slot.meta.slotId)
        slot.observers.delete(client)
        this.afarChanged(slot, afar)
        return { t: 'ok', id }
      }
      case 'resize': {
        const slot = this.slot(req.slotId)
        // A connection that only observes the slot never sets its size (attach `observe`).
        if (client.observing.has(slot.meta.slotId)) throw new RequestError('door-denied', 'esta conexão só observa a guia: não redimensiona')
        this.resize(slot, req.cols, req.rows)
        return { t: 'ok', id }
      }
      case 'stop':
        refuseWithUser(this.door, client, req.slotId)
        return { t: 'ok', id, slot: await this.stopById(req.slotId, stopWhyOf(req.why)) }
      case 'set-want': {
        const slot = this.slot(req.slotId)
        if (req.want !== 'asleep' && req.want !== 'suspended') throw new RequestError('bad-request', 'want inválido: asleep ou suspended')
        if (this.setWant(slot, req.want)) {
          await this.store.flush(slotMetaPath(this.home, slot.meta.slotId))
          this.broadcastState(slot)
        }
        return { t: 'ok', id, slot: this.stateOf(slot) }
      }
      case 'forget':
        refuseWithUser(this.door, client, req.slotId)
        await this.forgetById(req.slotId)
        return { t: 'ok', id }
      case 'rename-slot':
        return { t: 'ok', id, slot: await this.renameById(req.slotId, req.name) }
      case 'set-slot-identity':
        return { t: 'ok', id, slot: await this.setIdentityById(req.slotId, req.emblem, req.hue) }
      case 'set-slot-labels':
        return { t: 'ok', id, slot: await this.setLabelsById(req.slotId, req.labels) }
      case 'shutdown': {
        this.log('shutdown requested')
        setImmediate(() => void this.close().then(() => this.onShutdown?.()))
        return { t: 'ok', id }
      }
      case 'handoff':
        await this.handOff(req.to)
        return { t: 'ok', id }
      case 'agents-reload': {
        const active = await this.reloadAgents?.()
        return { t: 'ok', id, ...(active ? { extActive: [...active] } : {}) }
      }
      case 'profiles-list': {
        if (sight !== undefined) return { t: 'ok', id, profiles: [] }
        await this.profileStore.fresh() // an answer to the person: whatever the CLI wrote a moment ago is in it
        const read = this.profileStore.read()
        return { t: 'ok', id, profiles: read.profiles, ...(read.problem ? { problem: read.problem } : {}) }
      }
      case 'profile-save': {
        const saved = await this.saveProfile(req.profile as Partial<ProfileInput> | undefined)
        return { t: 'ok', id, profile: saved.profile, warnings: saved.warnings }
      }
      case 'profile-delete': {
        await this.deleteProfile(req.profileId)
        return { t: 'ok', id }
      }
      case 'pause-start':
        { const pause = this.pauseStart(req.slotIds, req.deadlineMs, req.release); await this.flushPause(); return { t: 'ok', id, pause } }
      case 'pause-get':
        return { t: 'ok', id, pause: (sight === undefined ? this.batch : this.pauseSeen(client, sight, this.batch)) ?? null }
      case 'pause-remove':
        { const pause = this.pauseRemove(req.slotId); await this.flushPause(); return { t: 'ok', id, pause } }
      case 'pause-cancel':
        { const pause = this.pauseCancel(); await this.flushPause(); return { t: 'ok', id, pause } }
      case 'pause-resume':
        { const pause = this.pauseResume(req.slotIds); await this.flushPause(); return { t: 'ok', id, pause } }
      case 'pause-more-answer':
        { const pause = this.pauseMoreAnswer(req.slotId, req.accept); await this.flushPause(); return { t: 'ok', id, pause } }
      case 'ronda-set':
        return { t: 'ok', id, ...await this.setRonda(this.slot(req.slotId), { ...(req.interval !== undefined ? { interval: req.interval } : {}), ...(req.nudge !== undefined ? { nudge: req.nudge } : {}), ...(req.criterion !== undefined ? { criterion: req.criterion } : {}) }, client.kind === 'remote' ? 'remote' : undefined) }
      case 'agent-names':
        {
          const names = this.agentNames?.snapshot() ?? {}
          return { t: 'ok', id, agentNames: sight === undefined ? names : Object.fromEntries(Object.entries(names).filter(([s]) => this.reaches(client, sight, s))) }
        }
      case 'ronda-get': {
        const slot = this.slot(req.slotId)
        return { t: 'ok', id, ronda: this.stateOf(slot).ronda ?? null }
      }
      case 'ronda-off':
        return { t: 'ok', id, ...await this.stopRonda(this.slot(req.slotId), req.force === true) }
      case 'restart':
        refuseWithUser(this.door, client, req.slotId)
        return { t: 'ok', id, slot: await this.restartById(req.slotId) }
      case 'set-profile': {
        const slot = this.slot(req.slotId)
        if (req.profileId !== null && typeof req.profileId !== 'string') throw new RequestError('bad-request', 'profileId obrigatório (ou null para nenhum perfil)')
        const profile = req.profileId === null ? undefined : await this.requireProfile(req.profileId)
        if (profile && profile.agent !== slot.meta.agent) throw new RequestError('bad-request', `o perfil "${profile.name}" é de ${profile.agent}, não de ${slot.meta.agent}`)
        const live = isAlive(slot)
        // The refusal comes before anything is written: a slot whose agent never reported is left exactly as it was.
        if (req.restart && live && slot.meta.agent !== 'shell' && slot.status === 'running' && !this.reportedThisRun(slot)) {
          throw new RequestError('unconfirmed', `o ${slot.meta.agent} deste slot não registrou a sessão desta execução: reiniciar agora poderia perder a conversa. Troque o perfil na próxima abertura, ou encerre o slot e escolha a sessão ao iniciar`)
        }
        const before = { profileId: slot.meta.profileId, profileArgs: slot.meta.profileArgs, profileEnv: slot.meta.profileEnv, launchArgs: slot.meta.launchArgs }
        const changed = this.assignProfile(slot, profile)
        this.log(`slot ${slot.meta.slotId}: profile ${profile ? profile.id : '(none)'}${changed ? '' : ' (unchanged)'}${req.restart && live ? ', restarting' : ''}`)
        if (req.restart && live) {
          try {
            await this.restartSlot(slot, client.asker && this.identityOf(client.asker))
          } catch (e) {
            // A refusal (the agent turned out not to have reported) leaves the slot as it was, like the pre-flight one.
            if (e instanceof RequestError && e.code === 'unconfirmed' && changed) this.restoreProfileFields(slot, before)
            await this.store.flush(slotMetaPath(this.home, slot.meta.slotId))
            throw e
          }
        }
        await this.store.flush(slotMetaPath(this.home, slot.meta.slotId)) // barrier: the profile is on disk before the reply
        return { t: 'ok', id, slot: this.stateOf(slot) }
      }
      case 'proc-list':
      case 'proc-info':
      case 'proc-start':
      case 'proc-stop':
      case 'proc-restart':
      case 'proc-note':
      case 'proc-use':
      case 'proc-release':
      case 'proc-wait':
      case 'proc-unwait':
      case 'proc-lease':
      case 'proc-adopt':
      case 'proc-forget':
      case 'proc-ports':
      case 'proc-memory':
        return { t: 'ok', id, ...await this.procAsk(req, client.kind, () => this.byAgent(client), { ...(sight !== undefined ? { sight } : {}), being: this.beingBehind(client, sight) }) }
      case 'proc-seen':
        await this.procAct(() => this.procs.seen(req.name))
        return { t: 'ok', id }
      // The reserve is the person's: no agent sees or touches it (app/shared/resource-life.ts).
      case 'proc-problems':
        this.appOnly(client.kind)
        return { t: 'ok', id, problems: this.procs.problemList() }
      case 'proc-problem':
        this.appOnly(client.kind)
        return { t: 'ok', id, problems: await this.procAct(() => this.procs.problemAct(String(req.problem), { ...(typeof req.option === 'string' ? { option: req.option } : {}), ...(req.snooze === true ? { snooze: true } : {}) }, client.kind)) }
      case 'proc-resources':
        this.appOnly(client.kind)
        return { t: 'ok', id, resources: this.procs.resources() }
      case 'proc-reserved':
        this.appOnly(client.kind)
        return { t: 'ok', id, procs: this.procs.reservedList() }
      case 'proc-restore':
        this.appOnly(client.kind)
        return { t: 'ok', id, proc: await this.procAct(() => this.procs.restore(String(req.name))) }
      case 'proc-empty':
        this.appOnly(client.kind)
        return { t: 'ok', id, names: await this.procAct(() => this.procs.emptyReserved(Array.isArray(req.names) ? req.names.filter((n): n is string => typeof n === 'string') : undefined)) }
      case 'proc-attach': {
        // Watching before the host answers: output that follows the scrollback may arrive in the same read as the reply.
        const name = String(req.name)
        const known = client.procsWatched.has(name)
        client.procsWatched.add(name)
        const afar = this.procWatchedFromAfar(name)
        let set = this.procWatchers.get(name)
        if (!set) this.procWatchers.set(name, set = new Set())
        set.add(client)
        this.procAfarChanged(name, afar)
        let scrollback: string | undefined
        try {
          scrollback = await this.procAct(() => this.procs.attachOutput(name))
        } catch (e) {
          if (!known) this.unwatchProc(client, name)
          throw e
        }
        if (client.socket.destroyed) this.unwatchProc(client, name)
        return { t: 'ok', id, ...(scrollback !== undefined ? { scrollback } : {}) }
      }
      case 'proc-detach':
        this.unwatchProc(client, req.name)
        return { t: 'ok', id }
      case 'proc-host':
        return { t: 'ok', id, host: await this.procAct(() => this.procs.hostStatus()) }
      case 'proc-host-stop':
        await this.procAct(() => this.procs.hostStop(req.force === true, req.by, client.kind))
        return { t: 'ok', id }
      default: {
        // Request types the core does not answer itself go to the agent door's registry (door/host.ts).
        const t = String((req as { t?: unknown }).t)
        const handler = this.door.requestHandler(t)
        if (!handler) throw new RequestError('bad-request', `mensagem desconhecida: ${t}`)
        const who = client.asker ? this.identityOf(client.asker) : undefined
        const as = who?.who === 'being' ? { as: { id: who.being, pane: who.pane } } : {}
        const answer = () => handler(req as unknown as { t: string; id: number } & Record<string, unknown>, { client: client.kind, conn: client.conn, send: (event) => this.send(client, event), ...as })
        const body = await (sight !== undefined && this.door.within ? this.door.within(sight, answer) : answer())
        return { ...body, t: 'ok', id }
      }
    }
  }

  /**
   * The acts on processes that an agent may do: one body for the pipe's requests and for the functions (functions/processes.ts).
   * `byAgent`: whoever asks is an agent, or proves nothing. `sight`: the isolated being whose processes alone are there; `being`:
   * the one a new process comes from.
   */
  private async procAsk(req: ProcAskRequest, kind: string | undefined, byAgent: () => boolean, of: { sight?: string; being?: ProcBeing } = {}): Promise<DoorReplyBody> {
    switch (req.t) {
      case 'proc-list': {
        // `mine`: the caller's own name decides; a caller with no name owns nothing (never "all").
        const mine = req.mine === true ? (ownerName(this.procAuthor(req.by, kind)) ?? '') : undefined
        const owner = mine ?? (typeof req.owner === 'string' ? req.owner : undefined)
        if (owner !== undefined && !owner.trim()) return { procs: [] }
        return { procs: await this.procs.list({ ...(owner !== undefined ? { owner } : {}), ...(of.sight !== undefined ? { being: of.sight } : {}) }) }
      }
      case 'proc-info': {
        const { proc, events } = await this.procAct(() => this.procs.info(req.name))
        return { proc, events }
      }
      case 'proc-start':
        return { proc: await this.procAct(() => this.procs.start(req.name, req.recipe, req.by, kind, req.force === true, kind === 'remote' ? req.device : undefined, kind === 'remote' ? undefined : req.note, kind !== 'remote' && typeof req.lease === 'string' ? { duration: req.lease, reason: typeof req.leaseReason === 'string' ? req.leaseReason : '' } : undefined, byAgent(), of.being)) }
      case 'proc-note':
        return { proc: await this.procAct(() => this.procs.note(String(req.name), req.note, req.by, kind)) }
      case 'proc-stop':
        return { proc: await this.procAct(() => this.procs.stop(req.name, optText(req.reason), req.by, kind, guardOf(req))) }
      case 'proc-restart':
        return { proc: await this.procAct(() => this.procs.restart(req.name, optText(req.reason), req.by, kind, guardOf(req), byAgent())) }
      case 'proc-wait':
        return { proc: await this.procAct(() => this.procs.wait(req.name, { reason: req.reason, until: req.until }, req.by, kind)) }
      case 'proc-unwait':
        return { proc: await this.procAct(() => this.procs.unwait(req.name, req.by, kind)) }
      case 'proc-use':
        return { proc: await this.procAct(() => this.procs.use(req.name, typeof req.duration === 'string' ? req.duration : undefined, typeof req.purpose === 'string' ? req.purpose : undefined, req.by, kind)) }
      case 'proc-lease':
        return { proc: await this.procAct(() => this.procs.lease(req.name, typeof req.duration === 'string' ? req.duration : undefined, typeof req.reason === 'string' ? req.reason : undefined, req.by, kind)) }
      case 'proc-release': {
        const r = await this.procAct(() => this.procs.release(req.name, req.by, kind))
        return { proc: r.proc, released: r.released }
      }
      case 'proc-memory':
        return { memory: systemMemory() }
      case 'proc-ports':
        return { ports: await this.procAct(() => this.procs.ports(req.check)) }
      case 'proc-adopt':
        return { proc: await this.procAct(() => this.procs.adoptExternal(String(req.name), Number(req.pid), req.recipe, req.by, kind, kind === 'remote' ? undefined : req.note, byAgent())) }
      case 'proc-forget': {
        const note = await this.procAct(() => this.procs.forget(req.name, req.by, kind, guardOf(req)))
        return { ...(note ? { note } : {}) }
      }
    }
  }

  /** The sessions the being reaches, indexed for this one answer. */
  private sessionsSeen(client: Client, being: string): { index: SessionsIndex; slot(slotId: string): SlotState | undefined; slots(): Iterable<SlotState> } {
    const index = new SessionsIndex()
    const states = new Map(this.statesSeen(client, being).map((s) => [s.slotId, s]))
    for (const s of states.values()) index.upsert(s)
    return { index, slot: (s) => states.get(s), slots: () => states.values() }
  }

  /** The being a guarded connection comes from, for the recipes it gives. */
  private beingBehind(client: Client, sight: string | undefined): ProcBeing | undefined {
    if (sight !== undefined) return { id: sight, isolated: true }
    return client.asker && client.ofBeing !== undefined ? { id: client.ofBeing, isolated: false } : undefined
  }

  /** Who signs a process act: a pane that comes from a being is itself, whatever the message says; one that acts with the power of a being says both. */
  private byOf(client: Client, sight: string | undefined, said: ProcBy | undefined): ProcBy | undefined {
    const { asker } = client
    const who = asker && this.identityOf(asker)
    if (sight === undefined && who?.who !== 'being') return said
    const label = who?.who === 'being' ? this.signatureOf(who.pane) : isPaneAsker(asker) ? said?.as : sight
    return { ...(isPaneAsker(asker) ? { slotId: asker.slotId } : {}), ...(label !== undefined ? { as: label } : {}) }
  }

  // ---- slot operations: one body for the pipe's requests and the agent door's SlotPort ------------

  /** `door`: the agent door's meta fields, passed by its SlotPort only (never read from a pipe request). `who`: the asker's identity, when the connection has one. `author`: the agent whose command of the app asks. */
  private async createSlot(req: Omit<SlotCreateInput, 'kind' | 'meta'> & { kind: unknown; slotId?: unknown; cols?: unknown; rows?: unknown; sameLeadAs?: unknown }, door?: SlotCreateInput['meta'], who?: AskerIdentity, author?: ActAuthor): Promise<Slot> {
    if (!isKind(req.kind)) throw new RequestError('bad-request', `tipo inválido: ${String(req.kind)}`)
    if (req.kind !== 'shell' && !this.adapterOf(req.kind)) throw new RequestError('bad-request', `tipo inválido: ${req.kind} (use ${agentChoices()})`)
    if (typeof req.cwd !== 'string' || !req.cwd) throw new RequestError('bad-request', 'cwd obrigatório')
    const ext = req.ext === undefined ? undefined : parseSlotExt(req.ext)
    if (ext && 'error' in ext) throw new RequestError('bad-request', ext.error)
    // Before the id is drawn: nothing awaits between the new slot's id and its entry in the map.
    const profile = req.profileId !== undefined ? await this.requireProfile(req.profileId) : undefined
    const cwd = await canonicalDir(req.cwd)
    const creator: SlotCreator = author ? { kind: 'agent', ext: 'app', slotId: author.id, name: author.name } : this.creatorOf(req.slotId, door, who)
    const model = typeof req.sameLeadAs === 'string' ? this.slotMap.get(req.sameLeadAs)?.meta : undefined
    const meta: OfBeing<SlotMeta> = {
      v: 1,
      slotId: this.newSlotId(),
      agent: req.kind,
      cwd,
      args: Array.isArray(req.args) ? req.args.filter((a): a is string => typeof a === 'string') : model && model.agent === req.kind ? sameLeadArgs(model) : [],
      createdAt: new Date().toISOString(),
      creator,
      ...bornOf(creator, (slotId) => this.slotMap.get(slotId)?.meta, (slotId) => this.door.isolatedIn?.(slotId)),
      hadConversation: false,
    }
    if (typeof req.name === 'string' && req.name) meta.name = req.name
    if (ext) meta.ext = ext.ext
    if (profile) {
      if (profile.agent !== req.kind) throw new RequestError('bad-request', `o perfil "${profile.name}" é de ${profile.agent}, não de ${req.kind}`)
      snapshotProfile(meta, profile)
      // "Só desta vez": this slot's args in place of the profile's (the profile's env stays; the profile is not written).
      if (req.launchArgs !== undefined) {
        if (!Array.isArray(req.launchArgs) || !req.launchArgs.every((a): a is string => typeof a === 'string')) throw new RequestError('bad-request', 'launchArgs deve ser uma lista de textos')
        if (profile.agent === 'shell' && req.launchArgs.length === 0) throw new RequestError('bad-request', 'launchArgs de um shell começa pelo executável')
        meta.launchArgs = [...req.launchArgs]
      }
    } else if (req.launchArgs !== undefined) throw new RequestError('bad-request', 'launchArgs só vale com um perfil')
    // The agent door's fields: on disk with the rest, before the reply.
    if (door) Object.assign(meta, door)
    Object.assign(meta, this.door.originFor(meta.paneRequest?.deskId))
    assertSlotId(meta.slotId)
    const slot = this.load(meta)
    slot.hydrating = Promise.resolve() // brand new: no files yet
    this.resize(slot, req.cols, req.rows) // the grid the client measured for its pane, before any spawn (no pty yet: the slot's size only)
    this.saveMeta(meta)
    this.broadcastState(slot)
    await this.store.flush(slotMetaPath(this.home, meta.slotId)) // barrier: on disk before the reply (and before any launch)
    if (req.start) await this.startSlot(slot, undefined)
    return slot
  }

  /**
   * Who is creating a slot. The agent door (`door.createdBy`) is an agent: its extension, the slot it acted for and that slot's
   * name. A pipe request is who its connection is (`who`); one that did not say is the person (app, portal, an older CLI) unless it
   * names, as `slotId`, a live agent slot of ours: then that agent.
   */
  private creatorOf(askerId: unknown, door: SlotCreateInput['meta'], who?: AskerIdentity): SlotCreator {
    const acting = door?.createdBy
    const id = acting ? acting.slotId : typeof askerId === 'string' ? askerId : undefined
    const asker = id ? this.slotMap.get(id) : undefined
    const named = (slotId: string | undefined): { name?: string } => { const name = slotId === undefined ? undefined : this.signatureOf(slotId); return name ? { name } : {} }
    if (acting) return { kind: 'agent', ext: acting.ext, ...(id ? { slotId: id } : {}), ...named(id) }
    const by = who ?? (asker ? this.actorOf(asker) : undefined)
    if (!by || by.who === 'person') return { kind: 'person' }
    if (by.who === 'being') return { kind: 'agent', ext: 'cli', slotId: by.pane, ...named(by.pane) }
    const agent = by.who === 'agent' ? this.slotMap.get(by.slotId) : undefined
    return { kind: 'agent', ext: 'cli', ...(agent ? { slotId: agent.meta.slotId, ...(agent.meta.name ? { name: agent.meta.name } : {}) } : {}) }
  }

  /** A stop asked by a client or the door: the intent `why` leaves is on disk before the kill (a crash meanwhile keeps it). */
  private async stopById(slotId: unknown, why: StopWhy = 'end'): Promise<SlotState> {
    const slot = this.slot(slotId)
    if (why === 'quit') { // the app quitting: the process goes, the intent stays (the boot relaunches what ran)
      await this.stopSlot(slot)
      return this.stateOf(slot)
    }
    const want: SlotWant = why === 'hibernate' ? 'asleep' : why === 'suspend' ? 'suspended' : 'ended'
    if (this.setWant(slot, want)) {
      await this.store.flush(slotMetaPath(this.home, slot.meta.slotId))
      if (!isAlive(slot)) this.broadcastState(slot) // a live one is broadcast by its exit
    }
    await this.stopSlot(slot)
    // A launch that reached its spawn during the flush wrote 'run'; this stop killed it, so the stop's intent stands.
    if (!isAlive(slot) && this.setWant(slot, want)) this.broadcastState(slot)
    return this.stateOf(slot)
  }

  private async restartById(slotId: unknown): Promise<SlotState> {
    const slot = this.slot(slotId)
    if (!this.adapterOf(slot.meta.agent)?.resumes) throw new RequestError('bad-request', `o ${slot.meta.agent} não retoma sessão: não há como reiniciar o slot ${slot.meta.slotId}`)
    if (!isAlive(slot)) throw new RequestError('bad-request', `o slot ${slot.meta.slotId} não está rodando`)
    // Same early refusal as set-profile: nothing is touched when the agent never reported its session.
    if (slot.status === 'running' && !this.reportedThisRun(slot)) {
      throw new RequestError('unconfirmed', `o ${slot.meta.agent} deste slot não registrou a sessão desta execução: reiniciar agora poderia perder a conversa`)
    }
    await this.restartSlot(slot)
    return this.stateOf(slot)
  }

  private async forgetById(slotId: unknown): Promise<void> {
    const slot = this.slot(slotId)
    await this.stopSlot(slot)
    // Asked while the pane still says where it comes from.
    const blind = new Set([...this.clients].filter((c) => { const being = c.asker && this.sightOf(c); return being !== undefined && !this.reaches(c, being, slot.meta.slotId) }))
    this.afarBurstClose(slot)
    this.slotMap.delete(slot.meta.slotId)
    this.sessions.remove(slot.meta.slotId)
    this.sessionStates.delete(slot.meta.slotId)
    this.noteSessionsChanged()
    this.bgMarkers.delete(slot.meta.slotId)
    this.dropInput(slot)
    this.rondaChannel.revoke(slot.meta.slotId)
    const gone = this.door.forgotten(slot.meta.slotId)
    if (gone) await gone
    if (slot.rondaTimer) clearTimeout(slot.rondaTimer)
    slot.ronda = undefined
    for (const c of slot.attached) c.attached.delete(slot.meta.slotId)
    for (const c of slot.observers) c.observing.delete(slot.meta.slotId)
    await this.removeSlotFiles(slot.meta.slotId) // barrier: the files are gone before the reply
    // The slot is gone for good (its pane was closed): extensions drop what they kept with it.
    this.emitSlot('removed', slot)
    this.procs.slotGone(slot.meta.slotId)
    // Gone for good: the runs its agent started pass to an heir, or the tether stops them ("dono sumiu").
    this.procs.ownerRemoved(slot.meta.slotId)
    for (const c of this.clients) if (c.greeted && !blind.has(c)) this.send(c, { t: 'removed', slotId: slot.meta.slotId })
  }

  private async renameById(slotId: unknown, name: unknown): Promise<SlotState> {
    const slot = this.slot(slotId)
    if (typeof name !== 'string') throw new RequestError('bad-request', 'nome obrigatório')
    if (name) slot.meta.name = name
    else delete slot.meta.name
    this.saveMeta(slot.meta)
    this.broadcastState(slot)
    await this.store.flush(slotMetaPath(this.home, slot.meta.slotId)) // barrier: renamed on disk before the reply
    return this.stateOf(slot)
  }

  /** The emblem and hue the person chose for the agent: a field left out stays, `null` removes it. */
  private async setIdentityById(slotId: unknown, emblem: unknown, hue: unknown): Promise<SlotState> {
    const slot = this.slot(slotId)
    if (emblem !== undefined && emblem !== null && !(typeof emblem === 'string' && emblem.length > 0 && emblem.length <= EMBLEM_ID_MAX)) throw new RequestError('bad-request', 'emblema inválido')
    if (hue !== undefined && hue !== null && chosenHue(hue) === undefined) throw new RequestError('bad-request', 'cor inválida: inteiro de 0 a 359')
    const meta = slot.meta
    const before = `${meta.emblem}|${meta.hue}`
    if (typeof emblem === 'string') meta.emblem = emblem
    else if (emblem === null) delete meta.emblem
    if (typeof hue === 'number') meta.hue = hue
    else if (hue === null) delete meta.hue
    if (`${meta.emblem}|${meta.hue}` !== before) {
      this.saveMeta(meta)
      this.broadcastState(slot)
      await this.store.flush(slotMetaPath(this.home, meta.slotId)) // barrier: on disk before the reply
    }
    return this.stateOf(slot)
  }

  /** Replaces the labels on the pane; repeated ids count once. */
  private async setLabelsById(slotId: unknown, labels: unknown): Promise<SlotState> {
    const slot = this.slot(slotId)
    if (!(Array.isArray(labels) && labels.every((l): l is string => typeof l === 'string' && l.length > 0 && l.length <= LABEL_ID_MAX))) throw new RequestError('bad-request', 'etiquetas inválidas')
    const next = [...new Set(labels)]
    if (next.length > LABELS_MAX) throw new RequestError('bad-request', `no máximo ${LABELS_MAX} etiquetas por guia`)
    const meta = slot.meta
    if (JSON.stringify(meta.labels) !== JSON.stringify(next)) {
      meta.labels = next
      this.saveMeta(meta)
      this.broadcastState(slot)
      await this.store.flush(slotMetaPath(this.home, meta.slotId)) // barrier: on disk before the reply
    }
    return this.stateOf(slot)
  }

  /** The size the host reports for the slot's pty becomes the slot's; observers hear of a change. */
  private takeSize(slot: Slot, size: PtySize): void {
    const changed = slot.cols !== size.cols || slot.rows !== size.rows
    slot.cols = size.cols
    slot.rows = size.rows
    slot.sizeUnknown = undefined
    if (changed) for (const c of slot.observers) this.send(c, { t: 'resized', slotId: slot.meta.slotId, cols: slot.cols, rows: slot.rows })
  }

  /** The host's ring no longer continues the slot's scrollback: restart it from the ring, which may start after the last full paint. */
  private ringReset(slot: Slot, text: string, size: PtySize | undefined): void {
    slot.scrollback.clear()
    slot.scrollback.push(text)
    if (size) this.takeSize(slot, size)
    this.repaint(slot)
  }

  /**
   * Asks the pty to paint its whole screen again: a resize to the size it already has, which the child does not hear of.
   * Only ConPTY (Windows) repaints on a same-size resize; elsewhere it is a no-op and no round trip is needed.
   */
  private repaint(slot: Slot): void {
    const pty = slot.pty
    if (!pty || pty.exit || slot.sizeUnknown) return
    slot.repaintAskedAt = slot.scrollback.end
    pty.resize(slot.cols, slot.rows)
  }

  /** `unseen`: whether the mark changed. A commanded pane keeps its own: who commands it hears from it. */
  private setUnread(slot: Slot, on: boolean): boolean {
    if (this.stateOf(slot).attentionFor) return false
    const changed = on ? slot.attention.defer() : slot.attention.seen(true)
    if (changed) this.broadcastState(slot)
    return changed
  }

  private async saveProfile(input: Partial<ProfileInput> | undefined): Promise<{ profile: Profile; warnings: string[] }> {
    if (!input || typeof input !== 'object') throw new RequestError('bad-request', 'perfil obrigatório')
    if (!isProfileAgent(input.agent)) throw new RequestError('invalid-profile', `agente inválido: ${String(input.agent)} (use ${agentChoices()})`)
    // An agent derived a moment ago (agents.json) may not have reached this registry yet: read the file before refusing.
    if (input.agent !== 'shell' && !agentRegistry.has(input.agent)) await this.reloadAgents?.()
    let saved: { profile: Profile; warnings: string[] }
    try {
      saved = this.profileStore.save({ ...input, agent: input.agent, name: String(input.name ?? ''), args: Array.isArray(input.args) ? input.args : [] })
    } catch (e) {
      if (e instanceof ProfileError) throw new RequestError('invalid-profile', e.message)
      throw e
    }
    await this.profileStore.flush()
    this.log(`profile ${saved.profile.id} saved (${saved.profile.agent} "${saved.profile.name}")`)
    this.broadcastProfiles()
    return saved
  }

  private async deleteProfile(profileId: unknown): Promise<void> {
    const profile = await this.requireProfile(profileId)
    this.profileStore.delete(profile.id)
    await this.profileStore.flush()
    this.log(`profile ${profile.id} deleted`)
    this.broadcastProfiles()
  }

  /** A profile the memory does not know is looked up again on disk before the request fails (the CLI may have just written it). */
  private async requireProfile(profileId: unknown): Promise<Profile> {
    const byId = (list: Profile[]): Profile | undefined => (typeof profileId === 'string' ? list.find((x) => x.id === profileId) : undefined)
    const p = byId(this.profileStore.profiles()) ?? byId(await this.profileStore.fresh())
    if (!p) throw new RequestError('unknown-profile', `perfil desconhecido: ${String(profileId)}`)
    return p
  }

  private resize(slot: Slot, cols: unknown, rows: unknown): void {
    if (typeof cols !== 'number' || typeof rows !== 'number' || cols < 1 || rows < 1) return
    const before = { cols: slot.cols, rows: slot.rows }
    slot.cols = Math.floor(cols)
    slot.rows = Math.floor(rows)
    slot.sizeUnknown = undefined
    if (slot.pty) { slot.repaintAskedAt = slot.scrollback.end; slot.pty.resize(slot.cols, slot.rows) }
    // The observers learn the size the pane has now (only on a change: a repeated resize says nothing new).
    if (slot.observers.size > 0 && (slot.cols !== before.cols || slot.rows !== before.rows)) {
      for (const c of slot.observers) this.send(c, { t: 'resized', slotId: slot.meta.slotId, cols: slot.cols, rows: slot.rows })
    }
  }

  // ---- watching the event files --------------------------------------------------------------

  private startWatching(): void {
    try {
      this.watcher = watch(slotsDir(this.home), perf.wrap('watch:slots', (_event, filename: string | null) => {
        if (!this.watcher) return
        if (typeof filename !== 'string') { this.watchGone(); return } // a vanished folder reports no name
        const pr = /^([^.]+)\.pause\.jsonl$/.exec(filename)
        if (pr && SLOT_ID_RE.test(pr[1]!)) { this.schedulePauseReport(pr[1]!); return }
        const bg = /^([^.]+)\.bg\./.exec(filename)
        if (bg && SLOT_ID_RE.test(bg[1]!)) { this.scheduleBackground(bg[1]!, filename); return }
        const a = /^([^.]+)\.attention$/.exec(filename)
        if (a && SLOT_ID_RE.test(a[1]!)) { this.scheduleAttentionReport(a[1]!); return }
        const m = /^([^.]+)\.(jsonl|json)$/.exec(filename)
        if (!m || !SLOT_ID_RE.test(m[1]!)) {
          // A vanished folder reports itself by its absolute path (a string test, no disk): only then is the folder looked at, asynchronously.
          if (isAbsolute(filename)) this.watchGone()
          return
        }
        this.schedule(m[1]!, m[2] === 'jsonl')
      }))
      this.watcher.on('error', (e) => {
        this.log(`watch error: ${e.message}`)
        this.watchGone()
        this.bgMarkers.clear() // events may have been lost: the markers are listed again on next use
      })
    } catch (e) {
      this.log(`cannot watch ${slotsDir(this.home)}: ${(e as Error).message}`)
    }
  }

  /**
   * The slots folder vanished under the watcher (the home was deleted): on Windows the watch then fires without stopping and
   * spins a core. Stop it, say so once, and let the daemon go: a tetherd without its home has nothing left to serve.
   */
  private watchGone(): void {
    if (!this.watcher || this.goneChecking) return
    this.goneChecking = true
    const dir = slotsDir(this.home)
    // Asynchronous on purpose: only the rare nameless event or watcher error gets here, never the hot per-file path.
    void statAsync(dir).then(() => undefined, () => 'gone' as const).then((gone) => {
      this.goneChecking = false
      if (gone !== 'gone' || !this.watcher) return
      this.watcher.close()
      this.watcher = undefined
      this.log(`slots folder gone (${dir}): watcher stopped`)
      setImmediate(() => void this.close().then(() => this.onShutdown?.()))
    })
  }
  private goneChecking = false

  /** Debounces the subagent markers per slot (<slot>.bg.<agentId>, written and removed by Claude's Subagent hooks). */
  private scheduleBackground(slotId: string, file: string): void {
    const key = `${slotId}.bg`
    const touched = this.bgTouched.get(slotId)
    if (touched) touched.add(file)
    else this.bgTouched.set(slotId, new Set([file]))
    const prev = this.pending.get(key)
    if (prev) clearTimeout(prev)
    const t = setTimeout(perf.wrap('timer:background', () => {
      this.pending.delete(key)
      const files = this.bgTouched.get(slotId)
      this.bgTouched.delete(slotId)
      const slot = this.slotMap.get(slotId)
      if (slot) this.applyBackground(slot, files)
    }, slotId), WATCH_DEBOUNCE_MS)
    this.pending.set(key, t)
  }

  /**
   * Counts the slot's live subagent markers: written in this run and younger than BG_MAX_AGE_MS (a lost Stop must not pin it).
   * The stats go through the executor; one refresh per slot at a time, and the names that change meanwhile wait for the next
   * pass (nothing is dropped, and a stat that finishes late never overwrites a newer one).
   */
  private applyBackground(slot: Slot, touched?: Set<string>): void {
    if (slot.bgRunning) {
      if (touched?.size) { slot.bgCarry ??= new Set(); for (const f of touched) slot.bgCarry.add(f) }
      return
    }
    slot.bgRunning = true
    const slotId = slot.meta.slotId
    void (async () => {
      let names = touched
      try {
        for (;;) {
          const markers = await this.markersOf(slotId, names)
          if (this.slotMap.get(slotId) !== slot) return
          if (isAlive(slot)) {
            const since = slot.spawnedAt ? Date.parse(slot.spawnedAt) : 0
            const now = Date.now()
            const live: { id: string; seenAt: number }[] = []
            const prefix = `${slotId}.bg.`
            for (const [name, m] of markers) if (m >= since - 1000 && now - m < BG_MAX_AGE_MS) live.push({ id: name.slice(prefix.length), seenAt: m })
            const n = live.length
            const named = live.map((a) => a.id).join() !== (slot.bgLive ?? []).map((a) => a.id).join()
            slot.bgLive = live
            if (slot.attention.setBackground(n, now) || (named && n > 0)) {
              this.broadcastState(slot)
              if (n === 0) this.pauseBackgroundEnded(slotId)
            }
            this.scheduleWake(slot)
          }
          names = slot.bgCarry
          slot.bgCarry = undefined
          if (names === undefined) break
        }
      } catch (e) {
        this.log(`slot ${slotId}: cannot refresh its subagent markers: ${(e as Error).message}`)
      } finally {
        slot.bgRunning = undefined
      }
    })()
  }

  /** Arms the wake fallback: the last subagent ended and the agent must finish its turn within WAKE_MS, or it counts as done. */
  private scheduleWake(slot: Slot): void {
    if (slot.wakeTimer) { clearTimeout(slot.wakeTimer); slot.wakeTimer = undefined }
    const due = slot.attention.wakeDueAt()
    if (due === undefined) return
    slot.wakeTimer = setTimeout(perf.wrap('timer:wake', () => {
      slot.wakeTimer = undefined
      if (slot.attention.wakeExpired(Date.now())) this.broadcastState(slot)
    }, slot.meta.slotId), Math.max(50, due - Date.now()))
    slot.wakeTimer.unref()
  }

  /**
   * The slot's subagent markers with their mtimes, from memory: the boot scan seeded it and the watcher's events (the files it
   * names, `touched`) keep it current, one executor stat per file. A slot the memory does not know is listed from disk once
   * (concurrent callers share the listing).
   */
  private async markersOf(slotId: string, touched?: Set<string>): Promise<Map<string, number>> {
    const dir = slotsDir(this.home)
    const known = this.bgMarkers.get(slotId)
    if (known) {
      const names = [...(touched ?? [])]
      if (names.length) this.fsProbe?.('markers:stat', slotId)
      const mtimes = await Promise.all(names.map((name) => this.markerMtime(name)))
      if (this.bgMarkers.get(slotId) !== known) return this.markersOf(slotId, touched) // forgotten or reset meanwhile: start over
      names.forEach((name, i) => {
        const m = mtimes[i]
        if (m === undefined) known.delete(name) // removed
        else known.set(name, m)
      })
      return known
    }
    const inFlight = this.bgListing.get(slotId)
    if (inFlight) return inFlight
    this.fsProbe?.('markers:list', slotId)
    const listing = (async (): Promise<Map<string, number>> => {
      const listed = new Map<string, number>()
      const prefix = `${slotId}.bg.`
      try {
        const entries = await this.executor.run('readdir', [dir])
        const names = entries.map((e) => e.name).filter((name) => name.startsWith(prefix))
        const mtimes = await Promise.all(names.map((name) => this.markerMtime(name)))
        names.forEach((name, i) => { const m = mtimes[i]; if (m !== undefined) listed.set(name, m) })
      } catch { /* no dir */ }
      if (this.slotMap.has(slotId)) this.bgMarkers.set(slotId, listed)
      return listed
    })().finally(() => { this.bgListing.delete(slotId) })
    this.bgListing.set(slotId, listing)
    return listing
  }

  /** A marker file's mtime; undefined when it is gone. */
  private markerMtime(name: string): Promise<number | undefined> {
    return this.executor.run('stat', [join(slotsDir(this.home), name)]).then((st) => st.mtimeMs, () => undefined)
  }

  /** Fills the marker memory from the boot scan: every slot known, with the markers already on disk. */
  private async seedMarkers(scan: SlotsScan): Promise<void> {
    const found: { markers: Map<string, number>; name: string }[] = []
    for (const meta of scan.metas) this.bgMarkers.set(meta.slotId, new Map())
    for (const name of scan.names) {
      const m = /^([^.]+)\.bg\./.exec(name)
      const markers = m ? this.bgMarkers.get(m[1]!) : undefined
      if (markers) found.push({ markers, name })
    }
    const mtimes = await Promise.all(found.map((f) => this.markerMtime(f.name)))
    found.forEach((f, i) => { const mtime = mtimes[i]; if (mtime !== undefined) f.markers.set(f.name, mtime) })
  }

  /** Removes the slot's question files (`<slot>.ask.*`, claude-hook.mjs): a hook still waiting on one ends. */
  private clearAsks(slotId: string): void {
    const dir = slotsDir(this.home)
    const prefix = `${slotId}.ask.`
    void this.executor.run('readdir', [dir]).then((entries) => {
      for (const e of entries) {
        if (e.name.startsWith(prefix)) this.executor.run('rm', [join(dir, e.name)]).catch((err: Error) => this.log(`slot ${slotId}: cannot remove question file ${e.name}: ${err.message}`))
      }
    }, () => undefined) // no folder yet
  }

  /** Removes the slot's subagent markers (a launch or exit: whatever ran belonged to the old process). */
  private clearBackground(slotId: string): void {
    // Straight to the executor, not the store: marker names are one per subagent (the store keeps state per path) and the
    // daemon never writes a marker, so there is nothing to order them behind.
    const remove = (name: string): void => {
      this.executor.run('rm', [join(slotsDir(this.home), name)]).catch((e: Error) => this.log(`slot ${slotId}: cannot remove marker ${name}: ${e.message}`))
    }
    const known = this.bgMarkers.get(slotId)
    if (known) {
      for (const name of known.keys()) remove(name)
      known.clear()
      return
    }
    // Not in memory: list them first. Only what already existed goes; a marker the new run writes meanwhile stays.
    const cutoff = Date.now()
    void this.markersOf(slotId).then((markers) => {
      for (const [name, mtime] of [...markers]) if (mtime <= cutoff) { remove(name); markers.delete(name) }
    })
  }

  /** Debounces the hook's attention file per slot (the write may be seen as several change events). */
  private scheduleAttentionReport(slotId: string): void {
    const key = `${slotId}.attention`
    const prev = this.pending.get(key)
    if (prev) clearTimeout(prev)
    const t = setTimeout(perf.wrap('timer:attention-report', () => {
      this.pending.delete(key)
      const slot = this.slotMap.get(slotId)
      if (slot) this.applyAttentionReport(slot)
    }, slotId), WATCH_DEBOUNCE_MS)
    this.pending.set(key, t)
  }

  /**
   * Applies the hook's last report when it is new and belongs to the current run of a live process. The file is read by the
   * executor; a read that finishes after a newer one started is dropped (the newer one saw the later text).
   */
  private applyAttentionReport(slot: Slot): void {
    const slotId = slot.meta.slotId
    const gen = slot.attentionGen = (slot.attentionGen ?? 0) + 1
    this.fsProbe?.('attention:read', slotId)
    void this.executor.run('readText', [slotAttentionPath(this.home, slotId)]).then((text) => {
      if (slot.attentionGen !== gen || this.slotMap.get(slotId) !== slot) return
      const report = parseAttentionReport(text)
      if (!report || (slot.attentionReportTs && report.ts <= slot.attentionReportTs)) return
      slot.attentionReportTs = report.ts
      if (!isAlive(slot) || (slot.spawnedAt && report.ts < slot.spawnedAt)) return
      if (slot.attention.hook(report.kind, report.reason)) this.broadcastState(slot)
      this.scheduleWake(slot)
    }, () => undefined) // no file (yet): nothing to apply
  }

  /**
   * The soul's `turn` events (busy|idle, in the slot's events file next to start/rename/end): applied in order, only the
   * ones written by the current run of a live process. They feed the attention turn, replacing the Enter / quiet heuristic.
   */
  private applyTurnReports(slot: Slot): void {
    const reports = slot.turnPending
    if (!reports?.length) return
    slot.turnPending = undefined
    if (!isAlive(slot)) return
    let changed = false
    for (const report of reports) {
      if (slot.spawnedAt && report.ts < slot.spawnedAt) continue
      const moved = report.kind === 'turn' ? slot.attention.signal(report.state) : slot.attention.waitSignal(report.state, report.reason)
      if (moved) changed = true
    }
    if (changed) this.broadcastState(slot)
  }

  /** Arms the idle heuristic's timer (soul) for the slot's next due time. */
  private scheduleAttention(slot: Slot): void {
    const due = slot.attention.dueAt()
    if (due === undefined || slot.attentionTimer) return
    slot.attentionTimer = setTimeout(perf.wrap('timer:attention', () => {
      slot.attentionTimer = undefined
      if (slot.attention.poll(Date.now())) this.broadcastState(slot)
      else this.scheduleAttention(slot)
    }, slot.meta.slotId), Math.max(50, due - Date.now()))
    slot.attentionTimer.unref()
  }

  // ---- ronda ------------------------------------------------------------------------------------

  /**
   * Why a due ronda cannot be sent now; undefined = go. It goes through the channel, never the terminal, so the user's
   * typing is no concern: only a running agent whose channel is connected, not in a turn (a nudge mid-turn would only queue
   * behind the work it asks about), and not in a polite pause.
   */
  private rondaBlocker(slot: Slot): string | undefined {
    if (slot.meta.agent === 'shell') return 'shell'
    if (!isAlive(slot) || slot.status !== 'running') return 'not-running'
    if (slot.restarting || slot.stopping) return 'restarting'
    if (!this.rondaChannel.connected(slot.meta.slotId)) return 'no-channel'
    // Claude: a permission prompt keeps the turn busy; the idle prompt (Notification after a finished turn) does not.
    if (slot.attention.turn === 'busy') return 'busy'
    // An extension reserved the window for a command of its own (the delivery's claim): the nudge waits for it and its settle.
    if (this.door.claimed?.(slot.meta.slotId)) return 'claimed'
    if (this.pauseHolds(slot.meta.slotId)) return 'paused'
    return undefined
  }

  /**
   * Why the ronda cannot be switched on in this slot at all (an agent with no channel, or a command line that takes none);
   * undefined = it can. A process this daemon launched answers by its own plan; otherwise (stopped, or adopted from a previous
   * tetherd) by the args the slot's files hold.
   */
  private rondaUnavailable(slot: Slot): string | undefined {
    if (slot.meta.agent === 'shell') return 'a ronda não está disponível num terminal sem agente: ela acorda um agente por um canal dele, e um shell não tem canal.'
    const channel = this.channelOf(slot.meta.agent)
    if (!channel) return `a ronda não está disponível para o agente ${slot.meta.agent}: ele não recebe mensagens por canal, e o tether não digita no terminal.`
    if (isAlive(slot) && slot.runRondaRefusal !== undefined) return slot.runRondaRefusal ?? undefined
    return channel.refusal?.(this.launchArgsOf(slot))
  }

  /** The args the slot's launch carries, from its files: the profile (an adopted run's snapshot of it), the session's recipe, its own and the daemon's. */
  private launchArgsOf(slot: Slot): string[] {
    const { meta } = slot
    const profile = withAgentLaunch(meta.agent, (isAlive(slot) ? this.profileOf(meta, []) : this.profileOf(meta)).launch)
    return [...(profile?.args ?? []), ...(slot.binding?.resume?.args ?? []), ...meta.args, ...(meta.agent === 'shell' ? [] : defaultAgentArgs(meta.agent))]
  }

  /** (Re)arms the slot's ronda timer: at nextAt, or a retry while it is due. */
  private armRonda(slot: Slot): void {
    if (slot.rondaTimer) clearTimeout(slot.rondaTimer)
    slot.rondaTimer = undefined
    if (!slot.ronda || this.closing) return
    const wait = slot.rondaDue ? this.rondaRetryMs : Math.max(0, Date.parse(slot.ronda.nextAt) - Date.now())
    slot.rondaTimer = setTimeout(perf.wrap('timer:ronda', () => { slot.rondaTimer = undefined; this.rondaTick(slot) }, slot.meta.slotId), Math.min(wait, 2 ** 31 - 1))
    slot.rondaTimer.unref()
  }

  private rondaTick(slot: Slot): void {
    const ronda = slot.ronda
    if (!ronda || this.closing || this.slotMap.get(slot.meta.slotId) !== slot) return
    if (!slot.rondaDue && Date.now() < Date.parse(ronda.nextAt)) { this.armRonda(slot); return }
    const blocker = this.rondaBlocker(slot)
    // A pane the app suspended to save resources is resumed for its ronda; the nudge goes once the agent is up and listening.
    if (blocker === 'not-running' && !this.pauseHolds(slot.meta.slotId)) this.door.resumeSuspended?.(slot.meta.slotId, 'ronda')
    if (blocker !== undefined || !this.rondaChannel.send(slot.meta.slotId, buildChannelText(ronda))) {
      if (!slot.rondaDue) { slot.rondaDue = true; this.log(`slot ${slot.meta.slotId}: ronda due, waiting (${blocker ?? 'no-channel'})`); this.broadcastState(slot) }
      this.armRonda(slot)
      return
    }
    slot.ronda = { ...ronda, lastAt: new Date().toISOString(), nextAt: new Date(Date.now() + ronda.intervalMs).toISOString() }
    slot.rondaDue = false
    this.saveRonda(slot)
    this.log(`slot ${slot.meta.slotId}: ronda sent through the channel`)
    this.armRonda(slot)
    this.broadcastState(slot)
  }

  /** `ronda-set` and the MCP tool: switches the slot's ronda on or reassembles it. `by`: the change came from the remote device. */
  private async setRonda(slot: Slot, change: RondaChange, by?: 'remote'): Promise<RondaSetReply> {
    await this.hydrate(slot) // the session's recipe (events file) may name a remote host, and the ronda on disk must not be missed
    const unavailable = this.rondaUnavailable(slot)
    if (unavailable) throw new RequestError('ronda-unavailable', unavailable)
    for (const k of ['interval', 'nudge', 'criterion'] as const) {
      if (change[k] !== undefined && typeof change[k] !== 'string') throw new RequestError('bad-request', `${k} deve ser texto`)
    }
    let r: ReturnType<typeof applyChange>
    try {
      r = applyChange(slot.ronda, change, Date.now(), this.rondaAllowSeconds, by)
    } catch (e) {
      if (e instanceof RondaError) throw new RequestError('bad-request', e.message)
      throw e
    }
    if (r.outcome !== 'unchanged') {
      if (r.outcome === 'created' || r.ronda.nextAt !== slot.ronda?.nextAt) slot.rondaDue = false
      slot.ronda = r.ronda
      this.saveRonda(slot)
      this.log(`slot ${slot.meta.slotId}: ronda ${r.outcome} (${r.ronda.intervalMs} ms${r.ronda.criterion ? ', com critério' : ''})`)
      this.armRonda(slot)
      this.broadcastState(slot)
      await this.store.flush(slotRondaPath(this.home, slot.meta.slotId)) // barrier: on disk before the reply
    }
    return { ronda: this.stateOf(slot).ronda ?? null, rondaOutcome: r.outcome }
  }

  /** `ronda-off` and the MCP tool: with a criterion and no `force`, the stimulus (`forceHint`: how this caller forces it). */
  private async stopRonda(slot: Slot, force: boolean, forceHint?: string): Promise<RondaOffReply> {
    if (!slot.ronda) return { ronda: null, rondaOutcome: 'was-off' }
    if (slot.ronda.criterion && !force) throw new RequestError('ronda-criterion', criterionStimulus(slot.ronda.criterion, forceHint))
    this.rondaOff(slot)
    await this.store.flush(slotRondaPath(this.home, slot.meta.slotId)) // barrier: removed before the reply
    return { ronda: null, rondaOutcome: 'off' }
  }

  /**
   * The slot's ronda for the tools of its own MCP server: the caller is the slot of the route (its key), never an argument.
   * Each waits for the slot's files: an agent adopted at boot may call before its ronda is loaded.
   */
  private rondaOps(): RondaOps {
    const own = async (slotId: string): Promise<Slot> => { const slot = this.slot(slotId); await this.hydrate(slot); return slot }
    return {
      set: async (slotId, change) => this.setRonda(await own(slotId), change),
      get: async (slotId) => this.stateOf(await own(slotId)).ronda ?? null,
      off: async (slotId, force) => this.stopRonda(await own(slotId), force, RONDA_TOOL_FORCE),
    }
  }

  private rondaOff(slot: Slot): void {
    if (slot.rondaTimer) clearTimeout(slot.rondaTimer)
    slot.rondaTimer = undefined
    slot.ronda = undefined
    slot.rondaDue = false
    this.saveRonda(slot)
    this.log(`slot ${slot.meta.slotId}: ronda off`)
    this.broadcastState(slot)
  }

  // ---- polite pause ----------------------------------------------------------------------------

  /** Entries still waiting for the agent (the request file stays until they are out of these states). */
  private static readonly PAUSE_LIVE: ReadonlySet<string> = new Set(['queued', 'listening', 'delivered', 'preparing'])

  /** Entries that are over: a new pause-start over their slot replaces them with a fresh entry. */
  private static readonly PAUSE_REPLACEABLE: ReadonlySet<string> = new Set(['removed', 'resumed', 'resume-skipped'])

  /**
   * The active batch holds the slot: nothing reaches it (the door's delivery and the ronda) until the pause lets go. An entry
   * holds until it is removed, resumed or resume-skipped; a general pause (`scope: 'all'`) also holds every agent slot without
   * an entry, including one born during the pause. Asked at every delivery: one lookup in the batch's entries, no disk.
   */
  private pauseHolds(slotId: string): boolean {
    const batch = this.batch
    if (!batch || batch.state === 'closed') return false
    const entry = batch.entries.find((e) => e.slotId === slotId)
    if (entry) return !DaemonImpl.PAUSE_REPLACEABLE.has(entry.state)
    if (batch.scope !== 'all') return false
    const slot = this.slotMap.get(slotId)
    return slot !== undefined && slot.meta.agent !== 'shell'
  }

  /**
   * Starts a batch, or adds to the active one the slots not yet in it (each with its own deadline counted from now).
   * Without a list: every agent slot mid-turn with a live process. With a list: unknown, shell, dead, asleep or suspended
   * slots stay out; an idle agent enters already stopped (no request file).
   * Without a list and with an explicit deadline, an active batch is also hastened: live entries due later than it are
   * brought forward to it (never put off), and stopped ones mid-turn again are interrupted now (hastenPause).
   * `pause-active` when the request changed nothing.
   */
  private pauseStart(slotIds: unknown, deadlineMs?: unknown, release?: unknown): PauseBatch {
    if (slotIds !== undefined && (!Array.isArray(slotIds) || slotIds.some((x) => typeof x !== 'string'))) throw new RequestError('bad-request', 'slotIds deve ser uma lista de ids')
    if (release !== undefined && typeof release !== 'boolean') throw new RequestError('bad-request', 'release deve ser verdadeiro ou falso')
    const active = this.batch && this.batch.state !== 'closed' ? this.batch : undefined
    const taken = new Set((active?.entries ?? []).filter((e) => !DaemonImpl.PAUSE_REPLACEABLE.has(e.state)).map((e) => e.slotId))
    const pausable = (s: Slot): boolean => s.meta.agent !== 'shell' && isAlive(s) && s.meta.want !== 'asleep' && s.meta.want !== 'suspended'
    const chosen: Slot[] = (slotIds === undefined
      ? [...this.slotMap.values()].filter((s) => s.attention.turn === 'busy' && pausable(s))
      : [...new Set(slotIds as string[])].map((x) => this.slotMap.get(x)).filter((s): s is Slot => s !== undefined && pausable(s)))
      .filter((s) => !taken.has(s.meta.slotId))
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    const ms = normalizeDeadlineMs(deadlineMs)
    const explicit = typeof deadlineMs === 'number' && Number.isFinite(deadlineMs) && deadlineMs > 0
    const hastened = active !== undefined && slotIds === undefined && explicit && this.hastenPause(active, new Date(nowMs + ms).toISOString())
    if (chosen.length === 0 && !hastened) {
      if (active) throw new RequestError('pause-active', 'já existe uma pausa em andamento')
      throw new RequestError('bad-request', 'nenhum agente em andamento para pausar')
    }
    const opts = { deadlineAt: new Date(nowMs + ms).toISOString(), ...(release === true ? { release: true } : {}) }
    const entries = chosen.map((s) => {
      const idle = slotIds !== undefined && s.attention.turn !== 'busy'
      const e = newEntry(s.meta.slotId, s.meta.agent, now, s.binding?.sessionId, idle ? { ...opts, idle: true } : opts)
      return idle ? e : transition(e, 'listening', now)
    })
    let batch: PauseBatch
    if (active) {
      batch = active
      for (const e of entries) {
        const idx = batch.entries.findIndex((x) => x.slotId === e.slotId)
        if (idx >= 0) batch.entries[idx] = e
        else batch.entries.push(e)
      }
      if (slotIds === undefined) batch.scope = 'all'
      if (batch.state === 'paused' && entries.some(isLive)) batch.state = 'pausing'
    } else {
      batch = {
        v: 1,
        id: `p-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: now,
        state: 'pausing',
        entries,
        scope: slotIds === undefined ? 'all' : 'list',
        deadlineMs: ms,
      }
      this.batch = batch
    }
    for (const e of entries) this.forgetPauseOrder(e.slotId)
    for (const e of entries) if (isLive(e)) { this.writePauseRequest(batch, e); this.noticePause(batch, e) }
    this.settlePause(batch)
    this.savePause()
    this.log(`pause ${batch.id}: ${active ? 'added' : 'started with'} ${entries.length} slot(s)`)
    this.releaseIfDue(batch, ...entries.filter((e) => !isLive(e)).map((e) => e.slotId))
    return batch
  }

  /**
   * Hastens the active batch to `deadlineAt`; true when any entry was brought forward or interrupted. The caller saves the
   * batch, which re-arms the deadline timer. An interrupt here is the person's order, so it neither counts towards
   * PAUSE_REWAKE_MAX nor is stopped by it. A slot being resumed or released, or where the person is typing, is left alone.
   */
  private hastenPause(batch: PauseBatch, deadlineAt: string): boolean {
    let sooner = 0
    let interrupted = 0
    for (const { slotId, state, releasedAt } of [...batch.entries]) {
      const next = this.setPauseEntry(batch, slotId, (e) => hasten(e, deadlineAt))
      if (next) {
        sooner++
        // The agent has not read the request yet: the file must name the new deadline.
        if (next.state === 'listening') this.writePauseRequest(batch, next)
        continue
      }
      if ((state !== 'stopped' && state !== 'stopped-silent') || releasedAt !== undefined || this.resuming.has(slotId) || this.pauseReleasing.has(slotId)) continue
      const slot = this.slotMap.get(slotId)
      if (!slot || !isAlive(slot) || slot.attention.turn !== 'busy' || this.door.userFree?.(slotId) === false) continue
      this.orderStop(batch, slot)
      interrupted++
    }
    if (sooner + interrupted === 0) return false
    this.log(`pause ${batch.id}: hastened, ${sooner} deadline(s) brought forward, ${interrupted} stopped slot(s) interrupted again`)
    return true
  }

  /** Takes one slot out of the batch. */
  private pauseRemove(slotId: unknown): PauseBatch {
    const batch = this.activeBatch()
    const idx = batch.entries.findIndex((e) => e.slotId === slotId)
    if (idx < 0) throw new RequestError('unknown-slot', `slot fora do lote: ${String(slotId)}`)
    const entry = batch.entries[idx]!
    if (!canTransition(entry.state, 'removed')) throw new RequestError('bad-request', `o slot ${entry.slotId} já está em "${entry.state}" e não sai mais do lote`)
    batch.entries[idx] = transition(entry, 'removed', new Date().toISOString())
    this.forgetPauseOrder(entry.slotId)
    this.clearPauseRequest(entry.slotId)
    this.settlePause(batch)
    const closed = this.closeIfSpent(batch)
    this.savePause()
    if (closed) this.batch = undefined
    this.door.pauseReleased?.(closed ? undefined : [entry.slotId])
    return batch
  }

  /** Drops the batch. Agents that already got the request carry on as they see fit; there is just no resume. */
  private pauseCancel(): PauseBatch {
    const batch = this.activeBatch()
    for (const e of batch.entries) { this.forgetPauseOrder(e.slotId); this.clearPauseRequest(e.slotId) }
    batch.state = 'closed'
    this.savePause()
    this.batch = undefined
    this.door.pauseReleased?.()
    this.log(`pause ${batch.id}: cancelled`)
    return batch
  }

  private activeBatch(): PauseBatch {
    if (!this.batch || this.batch.state === 'closed') throw new RequestError('no-pause', 'não há pausa em andamento')
    return this.batch
  }

  /** The batch is spent when nothing is awaited and nothing is left to resume. */
  private closeIfSpent(batch: PauseBatch): boolean {
    const pending = batch.entries.some((e) => DaemonImpl.PAUSE_LIVE.has(e.state) || e.state === 'stopped' || e.state === 'stopped-silent')
    if (!pending) batch.state = 'closed'
    return !pending
  }

  /** In-flight resumes, so two requests never type into the same slot twice. */
  private readonly resuming = new Set<string>()

  private pauseResume(slotIds: unknown): PauseBatch {
    const batch = this.activeBatch()
    if (slotIds !== undefined && (!Array.isArray(slotIds) || slotIds.some((x) => typeof x !== 'string'))) throw new RequestError('bad-request', 'slotIds deve ser uma lista de ids')
    const only = slotIds === undefined ? undefined : new Set(slotIds as string[])
    const targets = batch.entries
      .filter((e) => (e.state === 'stopped' || e.state === 'stopped-silent') && (!only || only.has(e.slotId)) && !this.resuming.has(e.slotId))
      .map((e) => e.slotId)
    if (targets.length === 0) throw new RequestError('bad-request', 'nenhum agente parado para retomar')
    for (const id of targets) { this.resuming.add(id); this.forgetPauseOrder(id) }
    if (batch.state === 'paused') batch.state = 'resuming'
    this.savePause()
    void this.runResume(batch, targets)
    return batch
  }

  /** The person's answer to an entry's `more`: recorded; a denial makes a live entry due now (the tick interrupts it). */
  private pauseMoreAnswer(slotId: unknown, accept: unknown): PauseBatch {
    const batch = this.activeBatch()
    if (typeof accept !== 'boolean') throw new RequestError('bad-request', 'accept deve ser verdadeiro ou falso')
    const entry = batch.entries.find((e) => e.slotId === slotId)
    if (!entry) throw new RequestError('bad-request', `slot fora do lote: ${String(slotId)}`)
    if (!entry.more) throw new RequestError('bad-request', `o agente do slot ${entry.slotId} não pediu mais tempo`)
    this.setPauseEntry(batch, entry.slotId, (e) => answerMore(e, accept, new Date().toISOString()))
    this.savePause()
    this.log(`pause ${batch.id}: extra time of ${entry.slotId} ${accept ? 'accepted' : 'denied'}`)
    return batch
  }

  /** Interruptions of one entry by the pause guard; past this the guard only logs. */
  private static readonly PAUSE_REWAKE_MAX = 5
  /** Slot -> id of the batch whose guard cap was already logged for it, so the cap is logged once per entry. */
  private readonly pauseRewakeCapped = new Map<string, string>()

  /**
   * The pause guard: an agent whose entry is stopped, still awake, starts working again without the daemon's resume (a
   * background agent's result wakes it). When the person is typing there she put it to work: the entry turns resumed and
   * the slot's queue is let go. Otherwise it gets the deadline's interrupt again, up to PAUSE_REWAKE_MAX times per entry.
   * An agent already seen ignoring the order (`seen: 'working'`) is left alone: the person decides.
   * Called from broadcastState on the rising edge of "working", after the caller's step; a lookup in the batch, no scan.
   */
  private pauseGuard(slot: Slot): void {
    const batch = this.batch
    if (!batch || batch.state === 'closed') return
    const slotId = slot.meta.slotId
    const entry = batch.entries.find((e) => e.slotId === slotId)
    if (!entry || (entry.state !== 'stopped' && entry.state !== 'stopped-silent')) return
    if (entry.releasedAt !== undefined || this.resuming.has(slotId) || this.pauseReleasing.has(slotId)) return
    if (this.slotMap.get(slotId) !== slot || !isAlive(slot) || !slot.pauseWorking || entry.seen === 'working') return
    if (this.door.userFree?.(slotId) === false) {
      this.forgetPauseOrder(slotId)
      this.setPauseEntry(batch, slotId, (e) => transition(e, 'resumed', new Date().toISOString()))
      const closed = this.closeIfSpent(batch)
      this.savePause()
      if (closed) this.batch = undefined
      this.door.pauseReleased?.(closed ? undefined : [slotId])
      this.log(`pause ${batch.id}: slot ${slotId} went back to work with the person typing there; taken as resumed by hand`)
      return
    }
    const count = entry.rewoken ?? 0
    if (count >= DaemonImpl.PAUSE_REWAKE_MAX) {
      if (this.pauseRewakeCapped.get(slotId) !== batch.id) {
        this.pauseRewakeCapped.set(slotId, batch.id)
        this.log(`pause ${batch.id}: slot ${slotId} went back to work again; ${DaemonImpl.PAUSE_REWAKE_MAX} interrupts already, left running`)
      }
      // Its own report says it works. A look still owed settles it instead.
      if (!this.pauseOrders.has(slotId) && this.setPauseEntry(batch, slotId, (e) => withSeen(e, 'working'))) this.savePause()
      return
    }
    this.orderStop(batch, slot)
    this.setPauseEntry(batch, slotId, (e) => ({ ...e, rewoken: count + 1 }))
    this.savePause()
    this.log(`pause ${batch.id}: slot ${slotId} went back to work while stopped; interrupted again (${count + 1}/${DaemonImpl.PAUSE_REWAKE_MAX})`)
  }

  /** 3 at a time. A failure on one slot never stops the others. */
  private async runResume(batch: PauseBatch, slotIds: string[]): Promise<void> {
    try {
      for (let i = 0; i < slotIds.length; i += PAUSE_RESUME_PARALLEL) {
        if (this.batch !== batch || batch.state === 'closed') return
        await Promise.all(slotIds.slice(i, i + PAUSE_RESUME_PARALLEL).map((id) =>
          this.resumeOne(batch, id).catch((e: Error) => this.log(`pause: resume of ${id} failed: ${e.message}`))))
      }
    } finally {
      for (const id of slotIds) this.resuming.delete(id)
      if (this.batch === batch && batch.state !== 'closed') {
        const closed = this.closeIfSpent(batch)
        // Entries added while resuming may still be awaited: then the batch is pausing again.
        if (!closed && batch.state === 'resuming' && this.resuming.size === 0) batch.state = batch.entries.some((e) => DaemonImpl.PAUSE_LIVE.has(e.state)) ? 'pausing' : 'paused'
        this.savePause()
        if (closed) { this.batch = undefined; this.door.pauseReleased?.() }
      }
    }
  }

  private async resumeOne(batch: PauseBatch, slotId: string): Promise<void> {
    // A release still hibernating the slot finishes first: the resume then wakes it instead of typing into a dying process.
    await this.pauseReleasing.get(slotId)
    const first = batch.entries.find((e) => e.slotId === slotId)
    if (!first || (first.state !== 'stopped' && first.state !== 'stopped-silent') || this.batch !== batch) return
    const slot = this.slotMap.get(slotId)
    // A slot asleep (released by the pause, or hibernated since) is started, in the same session, and waited for; the entry
    // keeps holding the slot meanwhile, so nothing queued for it goes before the note.
    const asleep = slot !== undefined && !isAlive(slot) && (first.releasedAt !== undefined || slot.meta.want === 'asleep')
    if (asleep && this.setPauseEntry(batch, slotId, (e) => ({ ...e, wakingAt: new Date().toISOString() }))) this.savePause()
    const wake = asleep ? await this.wakeForResume(slot) : undefined
    const idx = batch.entries.findIndex((e) => e.slotId === slotId)
    const entry = batch.entries[idx]
    if (!entry || (entry.state !== 'stopped' && entry.state !== 'stopped-silent') || this.batch !== batch) return
    const skip = wake ?? (!slot ? 'o slot não existe mais'
      : !isAlive(slot) ? 'o processo do slot não está rodando'
      : this.busyForResume(slot) ? 'o agente está ocupado com outro turno'
      : slot.attention.value === 'waiting' ? 'o agente está esperando uma resposta sua'
      : undefined)
    const now = (): string => new Date().toISOString()
    if (skip || !slot) {
      batch.entries[idx] = transition(entry, 'resume-skipped', now(), { skipReason: skip ?? 'slot indisponível' })
      this.savePause()
      this.door.pauseReleased?.([slotId])
      return
    }
    // Typed as the engine types (door/typing.ts: text and Enter in separate chunks, the engine's wait between them), and told
    // to the door at each write: the delivery's interlock sees it, so a delivery never lands between the text and the Enter.
    // Under a claim of the slot's window: the entry stops holding the slot once resumed, and what waited for it starts only
    // after the claim's settle, so the note is the first thing the agent gets.
    const claim = this.door.claim?.(slotId, 'retomada da pausa')
    let typed = false
    try {
      const agent = slot.meta.agent === 'shell' ? undefined : agentRegistry.get(slot.meta.agent)
      const chunks = typingOf(agent).submit(buildResumeText(entry.note))
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i]!
        if (chunk.waitMs && chunk.waitMs > 0) await sleep(chunk.waitMs)
        if (i > 0 && !isAlive(slot)) break
        slot.pty?.write(chunk.data)
        typed = true
        if (i > 0 && slot.attention.input(chunk.data)) this.broadcastState(slot)
        this.door.input(slotId, chunk.data, 'agent')
      }
      batch.entries[idx] = transition(batch.entries[idx]!, 'resumed', now())
      this.savePause()
    } finally {
      claim?.release(typed)
    }
    this.door.pauseReleased?.([slotId])
  }

  /**
   * Busy for the resume's purpose. The turn is kept busy while background agents run (`delegating`) and, once they end, while
   * the agent may be waking to read their results (`wakeDueAt`). The second is taken as stopped when the screen has been quiet
   * for the idle heuristic's time: a waking agent paints. Background agents still alive keep it busy.
   */
  private busyForResume(slot: Slot): boolean {
    const a = slot.attention
    if (a.turn !== 'busy') return false
    const waking = a.background === 0 && a.wakeDueAt() !== undefined
    return !(waking && Date.now() - a.lastPaintAt >= IDLE_MS)
  }

  /**
   * Starts an asleep slot for its resume (resuming its session) and waits, up to pauseResumeReadyMs, until the agent can take
   * text: process up, confirmed running (its start event, or the ready fallback, as the door's terminal path requires) and not
   * mid-turn. Returns why the resume is skipped, or undefined once ready.
   */
  private async wakeForResume(slot: Slot): Promise<string | undefined> {
    const slotId = slot.meta.slotId
    const end = Date.now() + this.pauseResumeReadyMs
    try {
      await this.manualStart(slot, 'resume')
    } catch (e) {
      this.log(`pause: wake of ${slotId} for its resume failed: ${(e as Error).message}`)
      return `o agente não acordou: ${(e as Error).message}`
    }
    while (!(isAlive(slot) && slot.status === 'running' && !this.busyForResume(slot))) {
      if (Date.now() >= end || this.closing || this.slotMap.get(slotId) !== slot) {
        this.log(`pause: ${slotId} not ready ${this.pauseResumeReadyMs} ms after waking for its resume`)
        return `o agente acordou mas não ficou pronto para receber a nota em ${Math.round(this.pauseResumeReadyMs / 1000)} s`
      }
      await sleep(PAUSE_RESUME_POLL_MS)
    }
    this.log(`pause: ${slotId} woke for its resume`)
    return undefined
  }

  /** Releases in flight (slot -> its hibernate), so a resume never types into a slot being put to sleep. */
  private readonly pauseReleasing = new Map<string, Promise<void>>()

  /**
   * Hibernates the slots whose entries asked for `release`, once stopped (with the note and the look on the entry and the batch
   * on disk; one save for all of them): the same stop as `why: 'hibernate'`, so only a start wakes it. Waits for the slot's background agents unless the
   * entry was interrupted at the deadline (stopping the process ends them too); `pauseBackgroundEnded` calls again when they
   * end. A slot the person is typing in stays stopped and awake. Called at every way an entry stops; a no-op otherwise.
   */
  private releaseIfDue(batch: PauseBatch, ...slotIds: string[]): void {
    const going = slotIds.filter((id) => this.mayRelease(batch, id))
    if (going.length === 0) return
    const releasedAt = new Date().toISOString()
    for (const id of going) this.setPauseEntry(batch, id, (e) => ({ ...e, releasedAt }))
    this.savePause()
    const saved = this.store.flush(pausePath(this.home))
    for (const slotId of going) {
      const p = saved
        .then(async () => { await this.stopById(slotId, 'hibernate') })
        .then(() => this.log(`pause ${batch.id}: slot ${slotId} released (hibernated)`))
        .catch((e: Error) => this.log(`pause ${batch.id}: release of ${slotId} failed: ${e.message}`))
        .finally(() => this.pauseReleasing.delete(slotId))
      this.pauseReleasing.set(slotId, p)
    }
  }

  private mayRelease(batch: PauseBatch, slotId: string): boolean {
    const entry = batch.entries.find((e) => e.slotId === slotId)
    if (!entry?.release || entry.releasedAt !== undefined || (entry.state !== 'stopped' && entry.state !== 'stopped-silent')) return false
    if (this.batch !== batch || this.resuming.has(slotId) || this.pauseReleasing.has(slotId)) return false
    // An order still owes its note or its look; an agent seen working has not stopped.
    if (this.pauseOrders.has(slotId) || entry.seen === 'working') return false
    const slot = this.slotMap.get(slotId)
    if (!slot || !isAlive(slot) || slot.meta.want === 'asleep') return false
    if (entry.interruptedAt === undefined && slot.attention.background > 0) return false
    if (this.door.userFree?.(slotId) === false) {
      this.log(`pause ${batch.id}: slot ${slotId} not released, the person is typing there; it stays stopped and awake`)
      return false
    }
    return true
  }

  /** Atomic (temp + rename): the hook may read the file at any moment. */
  private writePauseRequest(batch: PauseBatch, entry: PauseEntry): void {
    const cli = `node "${cliScript().replaceAll('\\', '/')}"`
    this.store.put(slotPauseRequestPath(this.home, entry.slotId), JSON.stringify({ batchId: batch.id, text: buildRequestText(cli, requestDeadlineOf(entry)) }) + '\n')
  }

  /**
   * The same request told mid-turn through the door by the pause extension (inside only, dropped at the deadline), once
   * pause.json and the request file are on disk: the extension reads both and trusts nothing else of the call. One per entry
   * created; a refusal or a failure is logged and the pause goes on (the deadline's interrupt covers that agent).
   */
  private noticePause(batch: PauseBatch, entry: PauseEntry): void {
    const handler = this.door.requestHandler('ext-request')
    if (!handler) return
    const args = { slotId: entry.slotId, batchId: batch.id }
    // A microtask later: pauseStart has saved the batch by then, so the flush covers this entry.
    void Promise.resolve()
      .then(() => Promise.all([pausePath(this.home), slotPauseRequestPath(this.home, entry.slotId)].map((p) => this.store.flush(p))))
      .then(() => handler({ t: 'ext-request', id: 0, ext: PAUSE_EXT, name: PAUSE_NOTICE_REQUEST, args }, { client: 'tetherd' }))
      .then((body) => this.log(`pause ${batch.id}: notice to ${entry.slotId}: ${String((body?.result as { state?: unknown } | undefined)?.state ?? 'no receipt')}`))
      .catch((e: Error) => this.log(`pause ${batch.id}: notice to ${entry.slotId} not delivered: ${e.message}`))
  }

  private clearPauseRequest(slotId: string): void {
    this.store.remove(slotPauseRequestPath(this.home, slotId))
  }

  /** Persists and tells every client. */
  private savePause(): void {
    const batch = this.batch
    if (!batch) return
    perf.timed('store:pause-write', () => this.store.put(pausePath(this.home), JSON.stringify(batch, null, 2) + '\n'))
    this.broadcast({ t: 'pause', batch })
    this.armPause()
  }

  // ---- pause deadline: one timer for the whole batch -------------------------------------------

  private pauseTimer: ReturnType<typeof setTimeout> | undefined
  /** Slots the last tick put off (the person typing there, or the process still coming up): tried again at `pauseRetryAt`. */
  private readonly pauseDeferred = new Set<string>()
  private pauseRetryAt: number | undefined
  private pauseTicking = false

  /**
   * (Re)arms the batch's one timer for the nearest deadline among its live entries. Called on every save, after the boot
   * and after a tick; without a live entry with a deadline (or with the batch closed, or the daemon closing) it is cleared.
   */
  private armPause(): void {
    if (this.pauseTimer) { clearTimeout(this.pauseTimer); this.pauseTimer = undefined }
    const batch = this.batch
    if (!batch || batch.state === 'closed' || this.closing || this.pauseTicking) return
    let next: number | undefined
    for (const e of batch.entries) {
      if (!isLive(e) || e.deadlineAt === undefined || this.pauseOrders.has(e.slotId)) continue
      const due = Date.parse(e.deadlineAt)
      const at = this.pauseDeferred.has(e.slotId) ? Math.max(due, this.pauseRetryAt ?? 0) : due
      if (next === undefined || at < next) next = at
    }
    if (next === undefined) return
    const wait = Math.min(Math.max(0, next - Date.now()), 2 ** 31 - 1)
    this.pauseTimer = setTimeout(perf.wrap('timer:pause-deadline', () => { this.pauseTimer = undefined; this.pauseTick() }), wait)
    this.pauseTimer.unref()
  }

  private pauseTick(): void {
    this.pauseTicking = true
    try {
      this.pauseDue()
    } catch (e) {
      this.log(`pause: deadline tick failed: ${(e as Error).message}`)
    } finally {
      this.pauseTicking = false
      this.armPause()
    }
  }

  /**
   * The due entries: one the person is typing in is marked withUser and tried again later; one whose process is still coming
   * up waits too; otherwise the agent gets the engine's interrupt (Esc). Nothing is awaited between one order and the next: the
   * last answer that becomes the note, the end of the entry (stopped-silent) and the look at the screen come from the run that
   * follows (runPauseOrders). A slot with no live process is closed here, without a note and never ordered.
   */
  private pauseDue(): void {
    const batch = this.batch
    this.pauseDeferred.clear()
    if (!batch || batch.state === 'closed' || this.closing) return
    this.pauseRetryAt = Date.now() + PAUSE_RETRY_MS
    let changed = false
    for (const due of dueEntries(batch, Date.now())) {
      const slotId = due.slotId
      if (this.pauseOrders.has(slotId)) continue
      const slot = this.slotMap.get(slotId)
      if (slot && this.awaitsPty(slot)) { this.pauseDeferred.add(slotId); continue }
      const alive = slot !== undefined && isAlive(slot)
      if (alive && this.door.userFree?.(slotId) === false) {
        this.pauseDeferred.add(slotId)
        if (!due.withUser && this.setPauseEntry(batch, slotId, (e) => markWithUser(e, true))) {
          changed = true
          this.log(`pause ${batch.id}: slot ${slotId} due, the person is typing there; trying again`)
        }
      } else if (alive) this.orderStop(batch, slot, true)
      else if (this.closeInterrupted(batch, slotId)) {
        changed = true
        this.log(`pause ${batch.id}: slot ${slotId} interrupted at the deadline (no live process)`)
      }
    }
    if (!changed) return
    this.settlePause(batch)
    this.savePause()
  }

  /** A live entry ends here as stopped-silent, with the note when there is one. True when it did. The caller saves. */
  private closeInterrupted(batch: PauseBatch, slotId: string, note?: string): boolean {
    const after = this.setPauseEntry(batch, slotId, (e) => markInterrupted(e, new Date().toISOString(), note))
    if (after) this.clearPauseRequest(slotId)
    return after !== undefined
  }

  // ---- after an order: the note and the look ---------------------------------------------------

  /** The orders whose note or look is still owed, by slot. A newer order replaces the older; a result for a replaced one is dropped. */
  private readonly pauseOrders = new Map<string, PauseOrder>()
  private pauseNoting = false
  private pauseLooking = false
  /** Notes or looks are on the entries and not saved yet; `pauseSavedAt` is when this run last saved. */
  private pauseUnsaved = false
  private pauseSavedAt = 0
  /** Slots whose order owes nothing more, released (if they asked) after the next save. */
  private pauseSettled: string[] = []

  /** Orders the agent to stop: the interrupt goes now, what was seen before is forgotten and the look is queued. The caller saves. */
  private orderStop(batch: PauseBatch, slot: Slot, owesNote = false): void {
    this.interruptForPause(slot)
    this.setPauseEntry(batch, slot.meta.slotId, (e) => withSeen(e, undefined))
    this.queuePauseLook(batch, slot, owesNote)
  }

  private queuePauseLook(batch: PauseBatch, slot: Slot, owesNote: boolean): void {
    const slotId = slot.meta.slotId
    slot.pauseOrdered = batch.id
    owesNote ||= this.pauseOrders.get(slotId)?.owesNote === true
    // A long ring is slow to read, and one whose front is gone may lack the last full paint: a paint asked now is there when the
    // screen is looked at, which is then read from it on.
    let paintFrom: number | undefined
    if (process.platform === 'win32' && slot.scrollback.length > PAUSE_WHOLE_RING_CHARS) {
      const { end } = slot.scrollback
      this.repaint(slot)
      if (slot.repaintAskedAt === end) paintFrom = end
    }
    this.pauseOrders.set(slotId, { batch, slotId, owesNote, lookAt: Date.now() + PAUSE_LOOK_AFTER_MS, looks: 0, paintFrom })
    this.runPauseOrders()
  }

  private forgetPauseOrder(slotId: string): void {
    this.pauseOrders.delete(slotId)
    const slot = this.slotMap.get(slotId)
    if (slot) slot.pauseOrdered = undefined
  }

  /**
   * The one run that settles the orders: a reader of notes and a looker at screens, each at most once at a time, started by an
   * order and over when nothing is owed; orders that come meanwhile join them. The two are apart so that an agent slow to give
   * its last answer never holds the looks back.
   */
  private runPauseOrders(): void {
    const failed = (e: Error): void => {
      this.log(`pause: settling the orders failed: ${e.message}`)
      this.pauseOrders.clear()
      this.armPause()
    }
    if (!this.pauseNoting) void this.readPauseNotes().catch(failed)
    if (!this.pauseLooking) void this.lookAtOrdered().catch(failed)
  }

  private async readPauseNotes(): Promise<void> {
    this.pauseNoting = true
    try {
      for (;;) {
        await nextTurn() // every order of this step is in, and the loop serves its clients between groups
        const group = [...this.pauseOrders.values()].filter((o) => o.owesNote).slice(0, PAUSE_NOTE_PARALLEL)
        if (group.length === 0 || this.closing) break
        const notes = await Promise.all(group.map((o) => this.lastAnswerForPause(o.slotId)))
        if (this.closing) break
        group.forEach((o, i) => {
          o.owesNote = false
          if (this.pauseOrders.get(o.slotId) !== o) return
          this.noteOrdered(o, notes[i])
          this.settleOrder(o)
        })
        this.savePauseRun()
      }
      this.savePauseRun(true)
    } finally {
      this.pauseNoting = false
    }
  }

  private async lookAtOrdered(): Promise<void> {
    this.pauseLooking = true
    try {
      for (;;) {
        await nextTurn()
        const owed = [...this.pauseOrders.values()].filter((o) => o.lookAt !== undefined)
        if (owed.length === 0 || this.closing) break
        const now = Date.now()
        const group = owed.filter((o) => o.lookAt! <= now).slice(0, PAUSE_LOOK_PARALLEL)
        if (group.length === 0) {
          this.savePauseRun(true)
          const wait = owed.reduce((least, o) => Math.min(least, o.lookAt!), Infinity) - now
          await new Promise<void>((resolve) => { setTimeout(resolve, wait).unref() })
          continue
        }
        const seen = await Promise.all(group.map((o) => this.lookForPause(o)))
        if (this.closing) break
        group.forEach((o, i) => {
          if (this.pauseOrders.get(o.slotId) === o) this.lookedAt(o, seen[i]!)
        })
        this.savePauseRun()
      }
      this.savePauseRun(true)
    } finally {
      this.pauseLooking = false
    }
  }

  /** The note of an ordered entry: it ends the entry, or lands on one its look ended first. One that says it itself keeps its own. */
  private noteOrdered(o: PauseOrder, note: string | undefined): void {
    if (this.endOrdered(o, note) || note === undefined) return
    const late = (e: PauseEntry): boolean => e.state === 'stopped-silent' && e.interruptedAt !== undefined && e.note === undefined
    if (this.setPauseEntry(o.batch, o.slotId, (e) => (late(e) ? { ...e, note } : e))) this.pauseUnsaved = true
  }

  private endOrdered(o: PauseOrder, note?: string): boolean {
    if (!this.closeInterrupted(o.batch, o.slotId, note)) return false
    this.pauseUnsaved = true
    this.log(`pause ${o.batch.id}: slot ${o.slotId} interrupted at the deadline`)
    return true
  }

  /** One look came in. Only the last one goes on the entry: an engine takes a moment to redraw after the key. */
  private lookedAt(o: PauseOrder, seen: PauseSeen): void {
    o.looks++
    if (seen !== 'stopped' && o.looks < PAUSE_LOOKS) { o.lookAt = Date.now() + PAUSE_LOOK_AGAIN_MS; return }
    o.lookAt = undefined
    this.endOrdered(o)
    const after = this.setPauseEntry(o.batch, o.slotId, (e) => (e.state === 'stopped' || e.state === 'stopped-silent' ? withSeen(e, seen) : e))
    if (after) this.pauseUnsaved = true
    this.settleOrder(o)
    if (after && seen === 'working') this.reopenTurn(o)
  }

  /** The agent goes on in spite of the order: the turn the order closed is open again, as the engine's start hook opens it. */
  private reopenTurn(o: PauseOrder): void {
    this.log(`pause ${o.batch.id}: slot ${o.slotId} did not stop; it goes on working`)
    const slot = this.slotMap.get(o.slotId)
    if (!slot || !isAlive(slot) || (slot.attention.turn === 'busy' && !slot.attention.delegating)) return
    if (slot.attention.hook('start')) this.broadcastState(slot)
  }

  /** Lets go of an order that owes nothing more; its slot may then be released, after the next save. */
  private settleOrder(o: PauseOrder): void {
    if (o.owesNote || o.lookAt !== undefined) return
    this.pauseOrders.delete(o.slotId)
    this.pauseSettled.push(o.slotId)
  }

  /** One save and broadcast for all that came in since the last one, at most every PAUSE_SAVE_GAP_MS unless `now`. */
  private savePauseRun(now = false): void {
    if (!now && Date.now() - this.pauseSavedAt < PAUSE_SAVE_GAP_MS) return
    const batch = this.batch
    const settled = this.pauseSettled.splice(0)
    if (this.pauseUnsaved && batch) {
      this.settlePause(batch)
      this.savePause()
      this.pauseSavedAt = Date.now()
    }
    this.pauseUnsaved = false
    if (batch && settled.length > 0) this.releaseIfDue(batch, ...settled)
  }

  /**
   * What the screen of an ordered agent shows, from its own conductor (the for-agents look, answered to tetherd alone). No live
   * process: nothing runs there. That extension off, a failure or a look that takes too long: `unread`.
   */
  private async lookForPause({ slotId, paintFrom }: PauseOrder): Promise<PauseSeen> {
    const slot = this.slotMap.get(slotId)
    if (!slot || (!isAlive(slot) && !this.awaitsPty(slot))) return 'stopped'
    const seen = (await this.askForAgents(PAUSE_LOOK_REQUEST, { slotId, ...(paintFrom === undefined ? {} : { from: paintFrom }) }, PAUSE_LOOK_MS) as { seen?: unknown } | undefined)?.seen
    return isPauseSeen(seen) ? seen : 'unread'
  }

  /**
   * An ordered agent's turn ended by itself: it has stopped, whatever was seen before. The end that the order itself makes does
   * not count (its look is still owed).
   */
  private pauseTurnEnded(slot: Slot): void {
    const batch = this.batch
    const slotId = slot.meta.slotId
    if (!batch || batch.state === 'closed' || slot.pauseOrdered !== batch.id || slot.pauseWorking) return
    if (this.pauseOrders.has(slotId) || this.resuming.has(slotId)) return
    if (!this.setPauseEntry(batch, slotId, (e) => (e.state === 'stopped' || e.state === 'stopped-silent' ? withSeen(e, 'stopped') : e))) return
    this.savePause()
    this.releaseIfDue(batch, slotId)
  }

  /** Esc by another hand (the person, an owner) is an order of its own: what was seen before it says nothing any more. An agent seen stopped had nothing to interrupt. */
  private pauseEscByHand(slot: Slot): void {
    const batch = this.batch
    if (!batch || batch.state === 'closed' || slot.pauseOrdered !== batch.id) return
    if (this.setPauseEntry(batch, slot.meta.slotId, (e) => (e.seen === 'stopped' ? e : withSeen(e, undefined)))) this.savePause()
  }

  /**
   * After a boot, once the panes are back: a last look the previous tetherd did not get to, and another at an agent it saw
   * working (whose turn this one does not know). Nothing is sent to them.
   */
  private lookAfterBoot(): void {
    const batch = this.batch
    if (!batch || batch.state === 'closed' || this.closing) return
    for (const e of batch.entries) {
      const ordered = e.interruptedAt !== undefined || e.rewoken !== undefined || e.seen !== undefined
      if ((e.state !== 'stopped' && e.state !== 'stopped-silent') || !ordered || e.releasedAt !== undefined) continue
      const slot = this.slotMap.get(e.slotId)
      if (!slot || this.pauseOrders.has(e.slotId) || this.resuming.has(e.slotId)) continue
      if (e.seen === undefined || e.seen === 'working') this.queuePauseLook(batch, slot, e.seen === undefined && e.note === undefined && e.interruptedAt !== undefined)
      else slot.pauseOrdered = batch.id
    }
  }

  /** Applies `f` to the slot's entry; returns the new entry, or undefined when it did not change (or is not in the batch). */
  private setPauseEntry(batch: PauseBatch, slotId: string, f: (e: PauseEntry) => PauseEntry): PauseEntry | undefined {
    const idx = batch.entries.findIndex((e) => e.slotId === slotId)
    if (idx < 0) return undefined
    const before = batch.entries[idx]!
    const next = f(before)
    if (next === before) return undefined
    batch.entries[idx] = next
    return next
  }

  /**
   * The engine's interrupt, the same key every conductor sends (Esc), written by the daemon itself: no owner, no write gate.
   * No engine reports an interrupted turn, so the turn is closed here, as `agents interrupt` does once it sees the stop.
   */
  private interruptForPause(slot: Slot): void {
    const esc = '\x1b'
    slot.pty?.write(esc)
    if (slot.attention.input(esc)) this.broadcastState(slot)
    this.door.input(slot.meta.slotId, esc, 'agent')
    if (slot.attention.hook('done')) this.broadcastState(slot)
  }

  /**
   * The agent's last answer from the same source as `agents last-answer` (the for-agents read, through its extension
   * request); undefined when that extension is off, there is no answer, or the read fails or takes too long.
   */
  private async lastAnswerForPause(slotId: string): Promise<string | undefined> {
    const text = (await this.askForAgents(LAST_ANSWER_REQUEST, { slotId }, PAUSE_LAST_ANSWER_MS) as { text?: unknown } | undefined)?.text
    return typeof text === 'string' && text.trim() ? text : undefined
  }

  /** A request of the for-agents extension about one slot, asked by tetherd itself; undefined when it is off, fails or passes `ms`. */
  private async askForAgents(name: string, args: { slotId: string; from?: number }, ms: number): Promise<unknown> {
    const handler = this.door.requestHandler('ext-request')
    if (!handler) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const read = Promise.resolve(handler({ t: 'ext-request', id: 0, ext: 'for-agents', name, args }, { client: 'tetherd' }))
      const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); timer.unref() })
      return (await Promise.race([read, late]))?.result
    } catch {
      return undefined
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /**
   * The slot's background agents all ended: an entry that stayed live only for them (a `stop` came with background > 0)
   * closes as a stop without a note, the same as the `stop` line would with no background.
   */
  private pauseBackgroundEnded(slotId: string): void {
    const batch = this.batch
    if (!batch || batch.state === 'closed') return
    const after = this.setPauseEntry(batch, slotId, (e) =>
      isLive(e) && (e.background ?? 0) > 0 ? applyReportLine(e, { ts: new Date().toISOString(), batchId: batch.id, kind: 'stop', background: 0 }, batch.id) : e)
    // An entry already stopped (a `done` while they ran) may have been waiting for them to be released.
    if (!after) { this.releaseIfDue(batch, slotId); return }
    if (!DaemonImpl.PAUSE_LIVE.has(after.state)) this.clearPauseRequest(slotId)
    this.settlePause(batch)
    this.savePause()
    this.log(`pause ${batch.id}: slot ${slotId} stopped once its background agents ended`)
    this.releaseIfDue(batch, slotId)
  }

  /** Barrier of the pause requests: pause.json and the request files are on disk before the reply. */
  private async flushPause(): Promise<void> {
    const paths = [pausePath(this.home), ...(this.batch?.entries ?? []).map((e) => slotPauseRequestPath(this.home, e.slotId))]
    await Promise.all(paths.map((p) => this.store.flush(p)))
  }

  private async loadPause(): Promise<void> {
    const batch = await this.executor.run('readText', [pausePath(this.home)]).then(parsePauseFile, () => undefined)
    if (!batch || batch.state === 'closed') return
    this.batch = batch
    // The request file may be gone or stale after a crash: entries still listening get it again.
    for (const e of batch.entries) if (e.state === 'listening') this.writePauseRequest(batch, e)
    // Its deadline timer is armed once this tetherd owns the pipe (boot); a deadline that ran out meanwhile is due at once.
    this.log(`pause ${batch.id}: reloaded (${batch.state})`)
  }

  private schedulePauseReport(slotId: string): void {
    const key = `${slotId}.pause.jsonl`
    const prev = this.pending.get(key)
    if (prev) clearTimeout(prev)
    const t = setTimeout(perf.wrap('timer:pause-report', () => {
      this.pending.delete(key)
      this.applyPauseReports(slotId)
    }), WATCH_DEBOUNCE_MS)
    this.pending.set(key, t)
  }

  /**
   * Reads the slot's report file (executor) and folds it into its entry; a read that finishes after a newer one started is
   * dropped. The whole file is replayed each time: applyReportLine ignores lines of other batches, older than the entry, or
   * that no longer apply, so replaying is idempotent.
   */
  private applyPauseReports(slotId: string): void {
    const slot = this.slotMap.get(slotId)
    if (!slot || !this.batch || this.batch.state === 'closed' || !this.batch.entries.some((e) => e.slotId === slotId)) return
    const gen = slot.pauseGen = (slot.pauseGen ?? 0) + 1
    this.fsProbe?.('pause:read', slotId)
    void this.executor.run('readText', [slotPauseReportPath(this.home, slotId)]).then((text) => {
      if (slot.pauseGen !== gen) return
      this.foldPauseReport(slotId, text)
    }, () => undefined) // no report file: nothing to fold
  }

  private foldPauseReport(slotId: string, text: string): void {
    const batch = this.batch // the batch and the entry are looked up again: they may have moved while the file was read
    if (!batch || batch.state === 'closed') return
    const idx = batch.entries.findIndex((e) => e.slotId === slotId)
    if (idx < 0) return
    const before = batch.entries[idx]!
    let entry = before
    // One transition per broadcast, so clients see delivered, preparing, stopped in order even when the lines arrive together.
    const steps: PauseEntry[] = []
    // The daemon knows the slot's background agents: a `stop` that does not say gets that count, so it is not taken as a stop.
    const background = this.slotMap.get(slotId)?.attention.background ?? 0
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      const next = applyReportLine(entry, background > 0 ? withBackground(line, background) : line, batch.id)
      if (next !== entry) { entry = next; steps.push(next) }
    }
    if (steps.length === 0) return
    for (const step of steps) {
      batch.entries[idx] = step
      this.settlePause(batch)
      this.savePause()
    }
    if (!DaemonImpl.PAUSE_LIVE.has(entry.state)) this.clearPauseRequest(slotId)
    this.releaseIfDue(batch, slotId)
  }

  /** The batch is 'paused' once no entry is still being waited for. */
  private settlePause(batch: PauseBatch): void {
    if (batch.state === 'pausing' && !batch.entries.some((e) => DaemonImpl.PAUSE_LIVE.has(e.state))) batch.state = 'paused'
  }

  /** Debounces per slot: the hook writes a line and the editor/CLI may write more right after. */
  private schedule(slotId: string, eventsChanged: boolean): void {
    if (eventsChanged) this.eventsDirty.add(slotId)
    const prev = this.pending.get(slotId)
    if (prev) clearTimeout(prev)
    const t = setTimeout(perf.wrap('timer:slot-events', () => {
      this.pending.delete(slotId)
      const dirty = this.eventsDirty.delete(slotId)
      const slot = this.slotMap.get(slotId)
      if (slot) {
        if (dirty) void this.pullEvents(slot)
        return
      }
      // A slot created by another process (the CLI): adopt it. Never one this daemon forgot (a late event of its own removal),
      // and never on its own echo (the text it last wrote there).
      if (this.forgotten.has(slotId)) return
      void this.adoptForeign(slotId)
    }, slotId), WATCH_DEBOUNCE_MS)
    this.pending.set(slotId, t)
  }
}

function isKind(x: unknown): x is SlotKind {
  return x === 'shell' || isAgentName(x)
}

/** A pause report line, with `background` filled in when it is a `stop` that does not carry one; any other line as it came. */
function withBackground(line: string, background: number): unknown {
  let x: unknown
  try { x = JSON.parse(line) } catch { return line }
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return line
  const o = x as Record<string, unknown>
  return o.kind === 'stop' && o.background === undefined ? { ...o, background } : line
}

/** What an order to stop still owes its entry: the agent's last answer, and a look at its screen. */
interface PauseOrder {
  readonly batch: PauseBatch
  readonly slotId: string
  owesNote: boolean
  /** When the next look is due (ms epoch); undefined once the last one is in. */
  lookAt: number | undefined
  looks: number
  /** The ring's offset where a full paint was asked for the look (a long ring); undefined: the whole ring is read. */
  readonly paintFrom: number | undefined
}

/** Lets the loop serve what waits before going on. */
const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** The slot's process is up (spawned and not exited). */
function isAlive(slot: Slot): boolean {
  return slot.pty !== undefined && slot.pty.exit === undefined
}
