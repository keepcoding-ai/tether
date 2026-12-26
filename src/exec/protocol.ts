// Wire protocol between the coordinator (the tetherd loop) and the executor workers, plus the closed list of
// operations. Pure types and constants: no node:fs here, so the coordinator may import this file freely. The
// implementations live in ops-*.ts (the only place where `*Sync` is allowed) and are never imported by the loop.

import type { ExeName, ExeResult } from '../core/exe.ts'
import type { ProcRow } from '../daemon/memory.ts'
import type { Listener } from '../daemon/ports.ts'
import type { ProcPlan } from '../procd/protocol.ts'
import type { ContextCursor, ContextReadReply } from '../context/gauge.ts'
import type { ContextComposition } from '../context/composition.ts'
import type { ListedFile } from './synced-list.ts'
import type { NewFile, NewFileEnd } from './synced-new.ts'

/**
 * `io`: short, ordered operations (state, log, config), strictly FIFO. `work`: long ones (hashing, scans, agent launches), no
 * ordering promise. `context`: the context service's reads (transcripts, rollouts), in bounded slices on a worker of their own,
 * so a long first read never delays an agent launch on `work`.
 */
export type Lane = 'io' | 'work' | 'context'

/** An environment as the adapters see it (values may be missing). */
export type EnvMap = Record<string, string | undefined>
export interface CommandLine { command: string; args: string[] }
export interface CodexCmd { command: string; prefix: string[] }
export interface SkillRef { name: string; description: string; dir: string; text: string }
export interface SkillsLoad { skills: SkillRef[]; version: string; logs: string[] }
/** The shape of the skills' own agents in a `shared` copy: `files` = `<target>/agents/<name>.md`, `folders` = `<target>/agents/<name>/AGENT.md`. */
export type SubagentsFormat = 'files' | 'folders'
/** How to write an agent's copy of the skills: a Claude plugin (plugin.json + skills/) or a plain shared folder (skills/). */
export interface MaterializeSpec {
  target: string
  version: string
  layout: 'claude-plugin' | 'shared'
  /** `subagents`: the names of the skill's valid `agents/<name>.md` files (see TetherSkill.subagents). */
  skills: { name: string; dir: string; subagents?: string[] }[]
  pluginJson?: string
  /** `shared` layout only: write the skills' agents in this shape. Absent = none written (the claude-plugin layout always carries them). */
  agents?: SubagentsFormat
}
export type StartTimeMethod = 'helper' | 'one-shot' | 'ps' | 'none'
export interface StartTimeInfo { method: StartTimeMethod; stats: { helper: number; oneShot: number; helperRestarts: number }; helperPid: number | null }
export interface ProcPlanRecipe { command: string; args: string[]; cwd: string; env: Record<string, string> }
export interface RenamedNodeReply { result: ExeResult; logs: string[] }

/** What a node task said. `quietMs`: since it last wrote anything, an empty line included (which is not in `lines`). `end`: it is gone and `lines` has the last ones; `why` is the tail of its stderr, or why it did not start. */
export interface NodeTaskRead { lines: string[]; quietMs: number; end?: { code: number | null; why: string } }

export interface FileStat { size: number; mtimeMs: number; isFile: boolean; isDirectory: boolean }
export interface DirEntry { name: string; isFile: boolean; isDirectory: boolean }

/** A private file's text, or why there is none: `missing`, or `refused` (someone else owns it or can reach it), the reason in Portuguese. */
export type PrivateRead = { text: string } | { missing: true } | { refused: string }

/** Argument tuple and result of every operation. Extend together with OP_META and the table in table.ts. */
export interface OpTypes {
  readText: { args: [path: string]; value: string }
  writeTextAtomic: { args: [path: string, text: string]; value: null }
  appendText: { args: [path: string, text: string]; value: null }
  rename: { args: [from: string, to: string]; value: null }
  rm: { args: [path: string]; value: null }
  mkdirp: { args: [path: string]; value: null }
  stat: { args: [path: string]; value: FileStat }
  readdir: { args: [path: string]; value: DirEntry[] }
  exists: { args: [path: string]; value: boolean }
  hashFile: { args: [path: string]; value: string }
  readPrivateFile: { args: [path: string, max?: number]; value: PrivateRead }
  writePrivateFile: { args: [path: string, text: string]; value: null }
  resolveClaude: { args: [env: EnvMap]; value: string }
  resolveCodex: { args: [env: EnvMap]; value: CodexCmd }
  ensureSettingsFile: { args: [file: string, content: string]; value: string }
  userNotify: { args: [home: string]; value: string[] | undefined }
  resolveShell: { args: [slotArgs: string[], profileArgs: string[] | undefined, env: EnvMap]; value: CommandLine }
  resolveSoul: { args: [env: EnvMap]; value: CommandLine }
  soulLaunch: { args: [env: EnvMap, home: string]; value: { command: CommandLine; logs: string[] } }
  resolveHands: { args: [env: EnvMap]; value: CommandLine }
  handsLaunch: { args: [env: EnvMap, home: string]; value: { command: CommandLine; logs: string[] } }
  renamedNode: { args: [home: string, name: ExeName, source: string, platform: NodeJS.Platform]; value: RenamedNodeReply }
  loadSkills: { args: [library: string]; value: SkillsLoad }
  materializeSkills: { args: [spec: MaterializeSpec]; value: string }
  writeTextAtomicDir: { args: [path: string, text: string]; value: null }
  readBytes: { args: [path: string]; value: Uint8Array }
  writeBytesDir: { args: [path: string, bytes: Uint8Array, was?: Uint8Array | null]; value: boolean }
  appendLineDir: { args: [path: string, line: string, max: number]; value: null }
  /** Starts a node child on a script of ours, with `input` as its whole stdin; the value names the task. */
  nodeTaskStart: { args: [script: string, input: string]; value: number }
  /** The task's stdout lines from the `from`th on; waits up to `waitMs` for something new. `null`: no such task (its worker died, or it ended over a minute ago). */
  nodeTaskRead: { args: [task: number, from: number, waitMs: number]; value: NodeTaskRead | null }
  /** Forgets the task, ending its child when it is still there. */
  nodeTaskEnd: { args: [task: number]; value: null }
  killTree: { args: [pid: number]; value: null }
  sampleProcessTable: { args: []; value: ProcRow[] }
  listListeners: { args: []; value: Listener[] }
  startTime: { args: [pid: number]; value: string | null }
  startTimeInfo: { args: []; value: StartTimeInfo }
  stopStartTimeHelper: { args: []; value: null }
  ensurePrivateDir: { args: [dir: string]; value: null }
  procPlan: { args: [recipe: ProcPlanRecipe, base: EnvMap, platform: NodeJS.Platform]; value: ProcPlan }
  identifyProcess: { args: [pid: number]; value: { pid: number; name?: string; cmd?: string } | null }
  listeningOwner: { args: [port: number]; value: number | null }
  /** Windows: a new key file born private; the value is its open handle, ended by placeKeyFile or dropKeyFile. */
  createKeyFile: { args: [path: string]; value: number }
  placeKeyFile: { args: [handle: number, path: string, text: string]; value: null }
  dropKeyFile: { args: [handle: number]; value: null }
  restrictKeyFile: { args: [path: string]; value: null }
  isPrivateFolder: { args: [dir: string]; value: boolean }
  runBuild: { args: [argv: string[], timeoutMs: number, tail: number]; value: { error: string | null } }
  gitRun: { args: [cwd: string, args: string[]]; value: { code: number | null; out: string } }
  /** Every file under a folder, with its size and date (synced-list.ts). */
  syncedList: { args: [dir: string]; value: ListedFile[] }
  /** Creates many files of the synced folder, or (`write` false) only looks at what is there; never over one that exists (synced-new.ts). */
  syncedNew: { args: [files: readonly NewFile[], write: boolean]; value: NewFileEnd[] }
  /** The versions of an extension's files that lost a conflict and wait for a decision (synced-lost.ts). */
  syncedLost: { args: [trash: string, sub: string, folder: string, settled: readonly string[]]; value: string[] }
  /** Whether the remote of a sync folder, as last seen here, holds the bytes a file of it has now. */
  syncedIsSent: { args: [dir: string, path: string]; value: boolean }
  /** One slice of a slot's context read: the cursor travels in and out (the worker keeps no state); `done` false = call again. */
  contextRead: { args: [engine: string, slotId: string, home: string, cursor: ContextCursor | null, budgetBytes: number]; value: ContextReadReply }
  /** The composition a soul/hands slot measured: the bytes of its last `context` line, at the place the read left in the cursor. */
  contextComposition: { args: [engine: string, slotId: string, home: string, line: { offset: number; length: number }]; value: ContextComposition | null }
}

export type OpName = keyof OpTypes
export type OpArgs<K extends OpName> = OpTypes[K]['args']
export type OpValue<K extends OpName> = OpTypes[K]['value']

/** Lane of each operation and whether running it twice is harmless (a dead worker's pending request is retried once only then). */
export const OP_META = {
  readText: { lane: 'io', idempotent: true },
  writeTextAtomic: { lane: 'io', idempotent: true },
  appendText: { lane: 'io', idempotent: false },
  rename: { lane: 'io', idempotent: false },
  rm: { lane: 'io', idempotent: true },
  mkdirp: { lane: 'io', idempotent: true },
  stat: { lane: 'io', idempotent: true },
  readdir: { lane: 'io', idempotent: true },
  exists: { lane: 'io', idempotent: true },
  hashFile: { lane: 'work', idempotent: true },
  readPrivateFile: { lane: 'io', idempotent: true },
  writePrivateFile: { lane: 'io', idempotent: true },
  resolveClaude: { lane: 'work', idempotent: true },
  resolveCodex: { lane: 'io', idempotent: true },
  ensureSettingsFile: { lane: 'io', idempotent: true },
  userNotify: { lane: 'io', idempotent: true },
  resolveShell: { lane: 'io', idempotent: true },
  resolveSoul: { lane: 'work', idempotent: true },
  soulLaunch: { lane: 'work', idempotent: true },
  resolveHands: { lane: 'work', idempotent: true },
  handsLaunch: { lane: 'work', idempotent: true },
  renamedNode: { lane: 'work', idempotent: true },
  loadSkills: { lane: 'work', idempotent: true },
  materializeSkills: { lane: 'work', idempotent: true },
  writeTextAtomicDir: { lane: 'io', idempotent: true },
  readBytes: { lane: 'io', idempotent: true },
  writeBytesDir: { lane: 'io', idempotent: false }, // a second run would answer "nothing changed" about a write that did happen
  appendLineDir: { lane: 'io', idempotent: false },
  nodeTaskStart: { lane: 'work', idempotent: false },
  nodeTaskRead: { lane: 'work', idempotent: true },
  nodeTaskEnd: { lane: 'work', idempotent: true },
  killTree: { lane: 'work', idempotent: true },
  sampleProcessTable: { lane: 'work', idempotent: true },
  listListeners: { lane: 'work', idempotent: true },
  startTime: { lane: 'work', idempotent: true },
  startTimeInfo: { lane: 'work', idempotent: true },
  stopStartTimeHelper: { lane: 'work', idempotent: true },
  ensurePrivateDir: { lane: 'work', idempotent: true },
  procPlan: { lane: 'work', idempotent: true },
  identifyProcess: { lane: 'work', idempotent: true },
  listeningOwner: { lane: 'work', idempotent: true },
  createKeyFile: { lane: 'work', idempotent: false },
  placeKeyFile: { lane: 'work', idempotent: false },
  dropKeyFile: { lane: 'work', idempotent: false },
  restrictKeyFile: { lane: 'work', idempotent: true },
  isPrivateFolder: { lane: 'work', idempotent: true },
  runBuild: { lane: 'work', idempotent: true },
  gitRun: { lane: 'work', idempotent: true },
  syncedList: { lane: 'work', idempotent: true },
  syncedNew: { lane: 'work', idempotent: false }, // like writeBytesDir
  syncedLost: { lane: 'work', idempotent: true },
  syncedIsSent: { lane: 'work', idempotent: true },
  contextRead: { lane: 'context', idempotent: true },
  contextComposition: { lane: 'context', idempotent: true },
} as const satisfies Record<OpName, { lane: Lane; idempotent: boolean }>

export interface ExecRequest { id: number; op: string; args: unknown[] }
export interface SerializedError { name: string; message: string; code?: string }
export type ExecReply =
  | { id: number; ok: true; value: unknown; ms: number }
  | { id: number; ok: false; error: SerializedError; ms: number }

/** An error that crossed the worker boundary: keeps name, message and errno `code` (ENOENT...) of the original. */
export class ExecError extends Error {
  code: string | undefined
  constructor(e: SerializedError) {
    super(e.message)
    this.name = e.name
    this.code = e.code
  }
}

/** The worker died (or the executor was closed) while the request was pending and it was not safe to repeat. */
export class ExecutorDown extends Error {
  constructor(message = 'executor worker died') { super(message); this.name = 'ExecutorDown' }
}

/** `run` waited longer than its `timeoutMs`. The operation itself may still finish in the worker; its reply is dropped. */
export class ExecTimeout extends Error {
  constructor(op: string, ms: number) { super(`exec ${op} timed out after ${ms} ms`); this.name = 'ExecTimeout' }
}

export function serializeError(e: unknown): SerializedError {
  if (e instanceof Error) {
    const code = (e as NodeJS.ErrnoException).code
    return code === undefined ? { name: e.name, message: e.message } : { name: e.name, message: e.message, code: String(code) }
  }
  return { name: 'Error', message: String(e) }
}
