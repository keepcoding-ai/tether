// The API tetherd hands to each daemon extension's `activate` (F9 §3.4); the daemon's counterpart of
// app/renderer/ext-api.ts (TetherUi). Lives with the daemon because it speaks the daemon's own types.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { Brand } from '../../app/shared/brand.ts'
import type { AgentContribution, AgentMcp } from '../agents/registry.ts'
import type { LaunchPlan } from '../agents/types.ts'
import type { SlotMeta } from '../core/event.ts'
import type { Profile } from '../core/profile.ts'
import type { SlotState } from './protocol.ts'
import type { TraceSource } from '../trace/timeline.ts'
import type { DoorApi } from './door/types.ts'
import type { ContextListFilter, ContextQuery } from './context-service.ts'
import type { ContextGauge } from '../context/gauge.ts'
import type { RemoteCatalogEntry } from '../../app/shared/remote-catalog.ts'

export type { AgentContribution, AgentMcp, TraceSource, ContextGauge, ContextListFilter, ContextQuery }
export type * from './door/types.ts'

/** A doctor check an extension contributes (same shape `tether doctor` prints). */
export interface DaemonCheck {
  level: 'OK' | 'AVISO' | 'ERRO'
  name: string
  detail: string
  hint?: string
}

/**
 * `removed`: the slot was forgotten (its pane closed for good); after it no event of that slot comes. `changed`: the text
 * the pane's tab shows (app/shared/agent-info.ts slotTitle: the slot's name, else its session title, else its folder)
 * changed, live (a rename, a title the agent set); an agent slot only.
 */
export type SlotEventKind = 'spawned' | 'exited' | 'bound' | 'removed' | 'changed'

/**
 * The disk, as an extension may touch it (`api.io`): every call is asynchronous and, inside tetherd, runs on the executor's
 * worker, in order (one FIFO lane). Reads that find nothing reject with `code: 'ENOENT'`; `tryReadText` answers undefined.
 * `writeTextAtomic` creates the parent folders and writes temp + rename with owner-only mode.
 */
export interface DaemonIo {
  readText(path: string): Promise<string>
  tryReadText(path: string): Promise<string | undefined>
  writeTextAtomic(path: string, text: string): Promise<void>
  appendText(path: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  /** Recursive and forgiving: a missing path is not an error. */
  rm(path: string): Promise<void>
  mkdirp(path: string): Promise<void>
  stat(path: string): Promise<{ size: number; mtimeMs: number; isFile: boolean; isDirectory: boolean }>
  readdir(path: string): Promise<Array<{ name: string; isFile: boolean; isDirectory: boolean }>>
  exists(path: string): Promise<boolean>
  /**
   * The end of a regular file, never reading nor allocating more than `maxBytes` (a positive integer, at most 1 MiB;
   * otherwise `code: 'EINVAL'`). `size` is the file's size when it was opened; `truncated` says there was more before
   * `text`. A UTF-8 character split by the cut is dropped. A folder rejects with `EISDIR`, any other non-file with `EINVAL`.
   * A file that grows or shrinks during the read answers what was read.
   */
  readTail(path: string, maxBytes: number): Promise<{ text: string; size: number; truncated: boolean }>
  /** The path with every link and junction resolved. */
  realpath(path: string): Promise<string>
  /**
   * At most `maxBytes` (an integer from 4 to 1 MiB) of a regular file starting at byte `from` (a safe integer, zero or
   * more); otherwise `code: 'EINVAL'`. `next` is the first byte not delivered: reading again with `from = next` neither
   * loses nor repeats anything. A UTF-8 character still unfinished at the end of the range, the end of the file included,
   * is left for the next read; invalid bytes become U+FFFD and are consumed. `size` is the file's size when it was
   * opened; `from` at or beyond it answers empty text with `next = from` (`from > size`: the file shrank).
   * A folder rejects with `EISDIR`, any other non-file with `EINVAL`.
   */
  readRange(path: string, from: number, maxBytes: number): Promise<{ text: string; next: number; size: number }>
  /**
   * Which processes have each file open right now, one answer per file in the order asked: whoever holds it plus their
   * descendants, once each, by pid; empty when nobody does. The service's own processes never count. At most 100 files
   * (otherwise `code: 'EINVAL'`). It only looks. A call costs about a second of a helper process and only one runs at a time,
   * the others wait: ask for all the files at once, and seldom.
   */
  holders(files: readonly string[]): Promise<readonly FileHolders[]>
}

/**
 * The door services (agent door, door/types.ts) are part of it: `slots`, `desks`, `verbs`, `delivery`, `attention`, `objects`.
 * Only the tetherd that owns the pipe has them live; elsewhere registering works and acting rejects with `door-unavailable`.
 */
export interface TetherDaemon extends DoorApi {
  /** The extension's id (manifest.id). */
  readonly id: string
  /** The product's identity (app/shared/brand.ts). */
  readonly brand: Brand
  /** TETHER_HOME. */
  readonly home: string
  agents: {
    register(agent: AgentContribution): IDisposable
    /** The contribution registered under `name` (any extension's), undefined for 'shell' or an unknown agent. */
    get(name: string): AgentContribution | undefined
    /**
     * The name to show for an agent slot id: its current name when it exists, else the last name seen, else the id itself
     * (src/core/agent-names.ts). Synchronous and cheap: memory only.
     */
    nameOf(slotId: string): string
  }
  /**
   * Runs `listener` once tetherd owns its pipe and pid file (after every extension activated): the place for side effects
   * such as files written at startup or a helper process warmed up. The loser of a pipe race never gets here, and the
   * CLI and Electron main (which activate the daemon extensions only to read their agents and checks) never fire it.
   * A listener registered after the start runs at once.
   */
  onStarted(listener: () => void): IDisposable
  /**
   * Rewrites every launch plan (agents and shells), in registration order. The web-bridge extension adds its --mcp-config to every
   * agent. `state` is the slot as the app sees it at that launch (its tab's text, a resumed session's title).
   * A middleware may return a promise: the next one waits for it. One that takes longer than the host's ceiling (10 s) is
   * logged and skipped (the launch goes on with the plan it was given).
   */
  launch: { use(mw: (plan: LaunchPlan, slot: SlotMeta, state?: SlotState) => LaunchPlan | Promise<LaunchPlan>): IDisposable }
  /** Checks `tether doctor` runs after the core's (src/doctor.ts, through src/agents/load.ts). */
  doctor: { register(check: () => Promise<DaemonCheck>): IDisposable }
  /** The logs `tether trace` reads (src/trace/timeline.ts, through src/agents/load.ts): the agents' browser tools register theirs. */
  traces: { register(source: TraceSource): IDisposable }
  /** Which extensions are active in this host right now (read live, at call time: one that activates later answers true from then on). */
  extensions: {
    isActive(id: string): boolean
    /**
     * What reaches the remote app (app/shared/remote-catalog.ts) from the manifests of the extensions the person has on, fixed
     * when tetherd activated its extensions. Memory only. The remote extension hands it to its portal (the pocket app).
     */
    remoteCatalog(): readonly RemoteCatalogEntry[]
  }
  /** Reads a key of <home>/settings.json (undefined when absent or unreadable). */
  settings: { get<T>(key: string): T | undefined }
  /** The launch profiles (<home>/profiles.json, re-read when it changes on disk). */
  profiles: {
    get(id: string): Profile | undefined
    /** The launch profile marked default for an engine (what opening a pane of that engine from the app uses). */
    defaultFor(agent: string): Profile | undefined
    /** Every launch profile, in the file's order. */
    list(): Profile[]
  }
  /** The disk facade: the only way a daemon extension reads or writes files. */
  io: DaemonIo
  /** tetherd.log, prefixed with the extension's id. */
  log(msg: string): void
  onSlot(listener: (ev: { kind: SlotEventKind; slot: SlotState }) => void): IDisposable
  /**
   * The context of the agent slots (src/daemon/context-service.ts): synchronous, memory only, never touches the disk. Only the
   * tetherd that owns the pipe has it live; elsewhere it knows no slot.
   */
  context: ContextQuery
  /** What an extension that serves MCP over HTTP (mcp-http.ts) needs so the agents adopted from the previous tetherd keep their tools. */
  mcpSwap: McpSwap
}

export interface McpSwap {
  /** The agents' slots adopted by this tetherd's boot, from the start on (`onStarted`); empty before it and in a satellite. */
  adopted(): readonly string[]
  /** The slot's agent was left without the server (`true`), or got it back (`false`): its state says so. */
  lost(slotId: string, server: string, lost: boolean): void
}

/** A process that has a file open, or descends from one that has (`DaemonIo.holders`). */
export interface HolderProcess {
  pid: number
  /** The image name (`node.exe`). */
  name: string
  /** When it was born, ISO 8601: with `pid` it names the process, since a pid is reused. */
  bornAt: string
  /** Processor time spent since its birth, user plus kernel. */
  cpuMs: number
  /** Write operations made since its birth, to anything. */
  writes: number
}

/**
 * Who has a file open, or why that is unknown: `unsupported` (not Windows, or outside tetherd), `missing` (no file there),
 * `failed` (the query itself failed or ran out of time; it says nothing about the processes).
 */
export type FileHolders = { processes: HolderProcess[] } | { unread: 'unsupported' | 'missing' | 'failed' }
