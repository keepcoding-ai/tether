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
  readBytes(path: string): Promise<Uint8Array>
  /**
   * `writeTextAtomic` for bytes; a file that already holds them is left alone, and it answers false. For a file that others write too,
   * `options.was` is what you last read from it (`null`: there was none): if it holds anything else, looked at again right before
   * the change, nothing is written and it rejects with `code: 'changed'`. Without `options` the file is replaced whatever it holds.
   */
  writeBytes(path: string, bytes: Uint8Array, options?: { was: Uint8Array | null }): Promise<boolean>
  appendText(path: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  /** Recursive and forgiving: a missing path is not an error. */
  rm(path: string): Promise<void>
  mkdirp(path: string): Promise<void>
  stat(path: string): Promise<{ size: number; mtimeMs: number; isFile: boolean; isDirectory: boolean }>
  readdir(path: string): Promise<Array<{ name: string; isFile: boolean; isDirectory: boolean }>>
  exists(path: string): Promise<boolean>
}

/**
 * The extension's folder in the synced area (`api.synced`): what is written here follows the person to her other machines once
 * she connects the sync, and is a plain local folder until then. Files travel byte for byte; two machines that change different
 * files keep both changes, and the same file changed on both is always a conflict, wherever in it each one wrote (nothing is joined
 * by lines): keep one thing per file. Paths are relative to the folder and use '/'. Each name has lower-case
 * letters, digits, `-`, `_` and `.`, does not start or end with a dot nor end in `.tmp`, and is not a name Windows reserves; any
 * other path rejects with `code: 'invalid-path'`. Writes of one extension run in the order they were called.
 * Never put a password, key or token here: the remote keeps every version.
 *
 * With the sync connected, what you write goes out by itself, about half a minute after the last write, while the app is open;
 * you ask for nothing. What comes from the other machines is told by `onDidChange`. When two machines changed the same file,
 * the version already on the remote stays in the folder and the other one goes to a trash folder on the machine that lost,
 * where nothing deletes it. Only that machine knows of it, and only you can tell the person: ask `conflicts` when you start and
 * after each `onDidChange`, show her the version of `readLost` beside the file, write the one she chooses (with `was`), and
 * `settle`. She sees both and chooses; none disappears without her knowing.
 *
 * To reserve something among the person's machines (a block of numbers, say), make each thing a file that only one can hold:
 * 1. write the claim, `write('blocks/7.json', JSON.stringify({ machine: await machine(), v: 1 }), { was: null })`; `changed` means it is
 *    taken: try the next one;
 * 2. wait for `onDidSend`, and look also when you start: the notice may be missed;
 * 3. read the file again. It still has your `machine()` and `isSent` says true: it is yours, for good. It has another machine's:
 *    try the next one. Otherwise keep waiting, and do not use it yet.
 * A claim that lost is a conflict too (`conflicts`): there is nothing to ask the person, `settle` it yourself.
 * With `connected()` false there is no one to wait for. What was taken that way may still be lost when the person connects: from
 * then on it is yours only by step 3.
 */
export interface DaemonSynced {
  /** Rejects with `code: 'ENOENT'` when the file does not exist; so does `readBytes`. */
  readText(path: string): Promise<string>
  tryReadText(path: string): Promise<string | undefined>
  readBytes(path: string): Promise<Uint8Array>
  /** The entries of a folder, sorted by name; `''` is the extension's own folder. Empty when the folder does not exist. */
  readdir(path: string): Promise<Array<{ name: string; isFile: boolean; isDirectory: boolean }>>
  /**
   * Every file under a folder (`''` or nothing: all of yours), in its subfolders too, sorted by path; the paths are relative to your
   * own folder. Empty when the folder does not exist. One trip to the disk whatever the number of files: when you start, compare it
   * with an index you keep on this machine and read only what differs.
   */
  list(dir?: string): Promise<SyncedFile[]>
  /** Whether there is a file (or a folder) at the path. */
  exists(path: string): Promise<boolean>
  /**
   * Writes the whole file, creating its folders: a reader sees the old file or the new one, never half. A file that already
   * holds these bytes is left alone, and `changed` is false.
   *
   * `options.was` protects what another machine wrote: pass what you last read from the file (or last wrote to it), `null` when
   * there was no file. If the file holds anything else now, nothing is written and the promise rejects with `code: 'changed'`:
   * read it again, redo your change over it, and write. Without `options` the file is replaced whatever it holds. Use it for
   * every file you keep in memory: the sync may change one a moment before `onDidChange` tells you.
   *
   * Over 95 MB it rejects with `code: 'too-big'` and writes nothing: the remote may refuse such a file, and with it everything else.
   */
  write(path: string, data: string | Uint8Array, options?: SyncedWriteOptions): Promise<{ changed: boolean }>
  /**
   * Creates many files in one call, faster than one `write` each: a new thing with its parts, or a migration. All but the last are
   * written several at a time, in no order; the last of the order you give only after every other one is in its place. So put last
   * the file that says the thing is whole (`registro.json`), and nobody sees it without its parts.
   *
   * It only creates. A file that already holds the same bytes is left alone and comes in `there`; one that holds anything else
   * rejects with `code: 'changed'` and `paths`, the files it is about. Every path, content and size (95 MB, `too-big`) is checked,
   * and what exists compared, before anything is written; a path given twice is a `TypeError`.
   *
   * A failure midway (the disk, or a file that came meanwhile) leaves whole files only, never the last one: the error has `written`,
   * the files made until then, and `paths`, where it stopped. Calling again with the same files finishes it.
   */
  writeNew(files: Iterable<readonly [path: string, data: string | Uint8Array]>): Promise<SyncedNewFiles>
  /**
   * Adds one line to a file that only grows (one file per machine). `line` is one complete line without its line break. A line
   * an earlier crash cut short stays in the file, closed, above the new one: a reader skips a line it cannot parse. A file that would
   * pass 95 MB is left as it is, and it rejects with `code: 'too-big'`.
   */
  appendLine(path: string, line: string): Promise<void>
  /** Removes a file, or a folder with all it holds. A missing path is not an error. */
  rm(path: string): Promise<void>
  /**
   * Runs `listener` after a sync changed files of this extension's folder: read the ones it names again. Only what came from
   * another machine is told, never your own writes. It is called at least once per change: the same path may come again, also when
   * the file did not change since. What arrived while tetherd was not running may not be told: compare your folder (`list`) when you start.
   * Writing from the listener is a change like any other and is sent; to answer every arrival with a write would keep two
   * machines writing to each other.
   */
  onDidChange(listener: (e: SyncedChange) => void): IDisposable
  /** The random id of this machine, always the same one: made once, kept on this machine, never sent by the sync itself. */
  machine(): Promise<string>
  /** Whether the person connected the sync on this machine. */
  connected(): Promise<boolean>
  /**
   * Whether the remote has this file exactly as it is here now, by what this machine last sent or received (it does not go to the
   * network). False when the sync is not connected, when there is no such file, when it was never sent, and when it changed since.
   * It is right after a restart too. Each call asks git: call it when you need to know, not in a loop.
   */
  isSent(path: string): Promise<boolean>
  /**
   * Runs `listener` after a sync that ended with nothing left to send, whether it sent something or not. It does not say what was
   * sent: ask `isSent`. The notice may be missed (tetherd was not running), so ask when you start too.
   */
  onDidSend(listener: () => void): IDisposable
  /**
   * The versions of this extension's files that lost a conflict on this machine and are not settled, oldest first. The same file
   * may have more than one. Read from the disk at each call, so it is right after a restart: call it when you start and after each
   * `onDidChange` (which names the files where two machines collided), not in a loop. A version equal to what the file holds now is
   * not listed. The file may not exist: the other machine removed it while this one changed it.
   */
  conflicts(): Promise<SyncedConflict[]>
  /** The whole content of a version that lost, settled or not. Rejects with `code: 'ENOENT'` when there is none with this id. */
  readLost(id: string): Promise<Uint8Array>
  /**
   * The person decided about this version, or a rule of yours did: `conflicts` does not list it again on this machine. It writes
   * nothing in the folder: write the version she chose first, and settle also when she keeps the one that is there. The lost version
   * is not deleted. Settling twice, or an id that is not there, is not an error.
   */
  settle(id: string): Promise<void>
}

/** A file of the extension's folder, as `list` finds it. */
export interface SyncedFile {
  /** Relative to the extension's folder, as the other calls take it. */
  path: string
  size: number
  /**
   * When the file was written on this machine, by its clock: another machine has another date for the same content. One that is not
   * the date you kept says "read it again", and nothing more.
   */
  mtimeMs: number
}

/** What `writeNew` did, each in the order given. */
export interface SyncedNewFiles {
  written: string[]
  /** The ones that were already there, with the same bytes. */
  there: string[]
}

/** A version of a file that lost to another machine's. */
export interface SyncedConflict {
  /** Names this version for `readLost` and `settle`; its form may change, so take nothing from it. */
  id: string
  /** The file, relative to the folder, as the other calls take it. */
  path: string
  /** When it lost: ISO, UTC, by this machine's clock. */
  at: string
}

/** What a sync changed in the extension's synced folder. */
export interface SyncedChange {
  /**
   * The files that were added, changed or removed (one that is gone does not exist any more), and those where two machines
   * collided; relative to the folder, as the other calls take them. Absent when there are too many to list (over 500, as on the
   * first sync of a new machine) or when the sync was interrupted and cannot tell: read the whole folder again.
   */
  paths?: string[]
}

export interface SyncedWriteOptions {
  /** The content the file must still have for the write to happen: a text (compared as UTF-8) or bytes; `null` for no file. */
  was: string | Uint8Array | null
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
  settings: {
    get<T>(key: string): T | undefined
    /**
     * Runs `listener` after settings.json came to say something else, whoever wrote it: the settings page, the sync, a text editor.
     * It is about every setting, yours or not: read yours again with `get` and compare with what you had. Settings written again
     * with the same values are not told. Since API 1.23.
     */
    onDidChange(listener: () => void): IDisposable
  }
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
  /** The extension's folder that travels between the person's machines. */
  synced: DaemonSynced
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
