// One pseudo-terminal owned by the daemon: spawn, write, resize, kill the whole tree, release the console.
// Wraps node-pty 1.2 with the Windows workarounds the E2E harness proved (test/e2e/harness.ts).
// Since node-pty 1.2.0-beta.11 (#763) the Windows pid is 0 right after spawn: ConPTY only creates the process once the
// conout worker is ready (~500 ms later). The handle therefore reports the pid as something that arrives (`pidReady`).
import { createRequire } from 'node:module'
import * as pty from 'node-pty'
import { agentExecutor } from '../agents/agent-exec.ts'
import type { LaunchPlan } from '../agents/types.ts'
import { describeSpawnFailure } from './spawn-failure.ts'

export interface PtyExit {
  exitCode: number
  signal?: number
}

export interface PtyHandle {
  /** The process id; undefined until the process exists (Windows: until ConPTY created it). Never 0. */
  readonly pid: number | undefined
  /** Resolves with the real pid once it is known, or undefined when the process ended (or was killed) before it existed. */
  readonly pidReady: Promise<number | undefined>
  readonly exited: Promise<PtyExit>
  /** undefined while the process runs. */
  readonly exit: PtyExit | undefined
  write(data: string): void
  resize(cols: number, rows: number): void
  /** Kills the process and every descendant, then releases the console. Resolves once the exit was observed (or after `timeoutMs`). */
  kill(timeoutMs?: number): Promise<void>
  /** Releases the ConPTY and handles WITHOUT killing the process tree. Idempotent. */
  release(): void
  /** Bytes written to the conin pipe and not yet flushed by Node (socket writableLength); 0 when unavailable. */
  pendingInput(): number
  /** Why ConPTY never created the process (node-pty's error, e.g. "error code: 206"); undefined otherwise. */
  readonly failure?: Error
}

/** CreateProcessW takes at most this many characters of command line, terminating NUL included. */
export const WINDOWS_CMDLINE_MAX = 32_767

let quoteArgs: ((file: string, args: string[] | string) => string) | undefined
/**
 * The command line ConPTY gets for a plan, in characters: node-pty's own quoting on Windows (its argsToCommandLine),
 * elsewhere the plain sum (no such limit there; reported for the logs).
 */
export function commandLineLength(plan: Pick<PtyPlan, 'command' | 'args'>, platform: NodeJS.Platform = process.platform): number {
  if (platform === 'win32') {
    try {
      quoteArgs ??= (createRequire(import.meta.url)('node-pty/lib/windowsPtyAgent.js') as { argsToCommandLine: typeof quoteArgs }).argsToCommandLine
      if (quoteArgs) return quoteArgs(plan.command, plan.args).length
    } catch { /* fall back to the estimate */ }
  }
  const args = typeof plan.args === 'string' ? [plan.args] : plan.args
  return plan.command.length + args.reduce((n, a) => n + a.length + 3, 0)
}

/**
 * Refuses, before node-pty, a Windows command line CreateProcessW would refuse: ConPTY fails it only after the conout
 * worker connected, and node-pty reports that as an exit with no process (no pid, no message on the caller's side).
 */
export function assertCommandLineFits(plan: Pick<PtyPlan, 'command' | 'args'>, platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'win32') return
  const len = commandLineLength(plan, platform)
  if (len < WINDOWS_CMDLINE_MAX) return
  const args = typeof plan.args === 'string' ? [plan.args] : plan.args
  let at = 0
  for (let i = 1; i < args.length; i++) if (args[i]!.length > args[at]!.length) at = i
  const big = args[at] ?? ''
  throw new Error(`a linha de comando de ${plan.command} tem ${len} caracteres, acima do limite de ${WINDOWS_CMDLINE_MAX} do Windows; o maior argumento é o ${at + 1}º, com ${big.length} caracteres (${JSON.stringify(big.slice(0, 60))}…)`)
}

/**
 * What spawnPty runs: a LaunchPlan whose args may also be ONE raw string. On Windows node-pty passes a string
 * through without re-quoting it, which is the only way to hand `cmd.exe /d /s /c "<line>"` a line with inner quotes.
 */
export type PtyPlan = Omit<LaunchPlan, 'args'> & { args: string[] | string }

export interface SpawnOptions {
  cols: number
  rows: number
  onData(data: string): void
  onExit(exit: PtyExit): void
}

/** A pid that names one real process: a positive integer. 0 (System Idle Process), 4 (System) are never ours either. */
export function isRealPid(pid: number | undefined | null): pid is number {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 4
}

/**
 * Kills a process tree by pid (taskkill /T /F on Windows). The executor creates the child, never this loop; never rejects.
 * A pid that is not real (undefined, 0, negative, the System pids) is refused: `taskkill /PID 0 /T` aims at the whole machine.
 */
export function killTree(pid: number | undefined): Promise<void> {
  if (!isRealPid(pid)) return Promise.resolve()
  return agentExecutor().run('killTree', [pid]).then(() => undefined, () => undefined)
}

/**
 * Releases the ConPTY (closes the pseudo console, its reader thread and pipes). node-pty leaves these open
 * after the child exits, which keeps the Node event loop alive; its kill() releases them but forks a helper
 * that fails noisily ("AttachConsole failed") once the console is gone.
 */
function dispose(p: pty.IPty): void {
  const agent = (p as unknown as { _agent?: Record<string, any> })._agent
  if (!agent || process.platform !== 'win32') {
    try { p.kill() } catch { /* already gone */ }
    return
  }
  const noop = (): void => {}
  const steps: (() => void)[] = [
    () => cancelPending(agent),
    () => { for (const s of [agent._inSocket, agent._outSocket]) { s?.on('error', noop); if (s) s.readable = false } },
    () => agent._conoutSocketWorker?._worker?.on('error', noop),
    () => agent._ptyNative?.kill(agent._pty, agent._useConptyDll),
    () => agent._conoutSocketWorker?.dispose(),
    () => agent._inSocket?.destroy(),
  ]
  for (const s of steps) { try { s() } catch { /* best effort, in order */ } }
}

/**
 * Cancels a ConPTY connection that has not happened yet (the process is not created): what node-pty's own agent.kill()
 * does first. True when there was one to cancel, i.e. no process exists and none will.
 */
function cancelPending(agent: Record<string, any> | undefined): boolean {
  if (!agent?._pendingPtyInfo) return false
  try { agent._clearConnectionTimeout?.() } catch { /* best effort */ }
  agent._pendingPtyInfo = undefined
  return true
}

/**
 * Returns `env` with a UTF-8 locale guaranteed (non-Windows). An app launched from Finder has no LANG/LC_*, so its
 * children run in the C locale and tools like pbcopy read UTF-8 bytes as Mac Roman (mojibake). An explicit LC_ALL or
 * LC_CTYPE is never touched; a LANG without UTF-8 keeps its language part (pt_BR -> pt_BR.UTF-8). Pure: never mutates.
 */
export function withUtf8Locale(env: Record<string, string>, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (platform === 'win32' || env.LC_ALL || env.LC_CTYPE) return env
  const lang = env.LANG ?? ''
  if (/utf-?8/i.test(lang)) return env
  const base = lang.split(/[.@]/)[0]
  const language = base && base !== 'C' && base !== 'POSIX' ? base : 'en_US'
  return { ...env, LANG: `${language}.UTF-8` }
}

/** The pid of a node-pty terminal as something that arrives: `known()` now (undefined, never 0), `ready` once it is. */
export interface PidWatch {
  known(): number | undefined
  /** Resolves with the real pid, or undefined when the terminal ended (or was cancelled) before its process existed. */
  ready: Promise<number | undefined>
  /** Resolves `ready` with what is known now (the terminal ended or was cancelled). Idempotent. */
  settle(): void
}

/**
 * Watches for a terminal's pid. node-pty >= 1.2.0-beta.11 sets the Windows pid only when ConPTY created the process,
 * on the conout socket's 'ready_datapipe' (its own listener runs before this one); data and exit also settle it, so a
 * terminal without that private socket still learns its pid without polling.
 */
export function watchPid(p: pty.IPty): PidWatch {
  const agent = (p as unknown as { _agent?: Record<string, any> })._agent
  const known = (): number | undefined => {
    if (isRealPid(p.pid)) return p.pid
    const inner = agent?._innerPid
    return isRealPid(inner) ? inner : undefined
  }
  let resolve!: (pid: number | undefined) => void
  const ready = new Promise<number | undefined>((r) => { resolve = r })
  const onKnown = (): void => { const pid = known(); if (pid !== undefined) resolve(pid) }
  onKnown()
  const sock = (p as unknown as { _socket?: { once?: (ev: string, fn: () => void) => void } })._socket
  sock?.once?.('ready_datapipe', onKnown)
  p.onData(onKnown)
  p.onExit(() => resolve(known()))
  return { known, ready, settle: () => resolve(known()) }
}

export function spawnPty(plan: PtyPlan, opts: SpawnOptions): PtyHandle {
  assertCommandLineFits(plan)
  let p: pty.IPty
  try {
    p = pty.spawn(plan.command, plan.args, {
      cols: opts.cols,
      rows: opts.rows,
      cwd: plan.cwd,
      env: withUtf8Locale(plan.env),
      useConpty: true,
      name: 'xterm-256color',
    })
  } catch (e) {
    throw new Error(describeSpawnFailure(plan, e), { cause: e })
  }
  const agent = (p as unknown as { _agent?: Record<string, any> })._agent
  // node-pty turns a ConPTY connect failure (CreateProcess refused) into an exit; its error is the only cause there is.
  let failure: Error | undefined
  try { agent?.onError?.((e: Error) => { failure ??= e }) } catch { /* not this node-pty */ }
  const pidOf = watchPid(p)
  const known = pidOf.known
  const pidReady = pidOf.ready
  let exit: PtyExit | undefined
  let disposed = false
  const release = (): void => {
    if (disposed) return
    disposed = true
    dispose(p)
  }
  let resolveExited!: (e: PtyExit) => void
  const exited = new Promise<PtyExit>((r) => { resolveExited = r })
  const settle = (e: PtyExit): void => {
    if (exit) return
    exit = e
    opts.onExit(exit)
    resolveExited(exit)
    pidOf.settle()
  }
  p.onExit((e) => {
    settle({ exitCode: e.exitCode ?? -1, signal: e.signal }) // killed trees report no code on Windows
    setTimeout(release, 1_100).unref() // after node-pty's own 1 s flush window
  })
  p.onData(opts.onData)
  return {
    get pid() { return known() },
    get failure() { return failure },
    pidReady,
    exited,
    get exit() { return exit },
    write(data) { if (!exit) p.write(data) },
    resize(cols, rows) {
      if (exit || cols < 1 || rows < 1) return
      try { p.resize(cols, rows) } catch { /* process may be dying */ }
    },
    release,
    pendingInput() {
      const sock = agent?._inSocket as { writableLength?: number } | undefined
      return sock?.writableLength ?? 0
    },
    async kill(timeoutMs = 10_000) {
      let timer: NodeJS.Timeout | undefined
      const timeout = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), timeoutMs) })
      if (!exit) {
        if (known() === undefined && cancelPending(agent)) {
          // ConPTY had not created the process yet: there is no tree to kill, and now there never will be.
          release()
          settle({ exitCode: -1 })
        } else {
          // The pid may still be on its way: wait for it (bounded) rather than kill a tree we cannot name.
          const pid = known() ?? await Promise.race([pidReady, timeout])
          if (pid !== undefined && !exit) await killTree(pid)
        }
      }
      release()
      await Promise.race([exited, timeout])
      clearTimeout(timer)
      if (!exit) settle({ exitCode: -1 })
    },
  }
}
