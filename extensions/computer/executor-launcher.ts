// Starts the real executor, by system: on Windows, Windows PowerShell 5.1 running executor/executor.ps1; on macOS, the Swift
// binary built from executor-mac/main.swift. Both speak JSON lines over stdin and stdout (executor-protocol.ts).
// Kept apart from executor-host.ts so the host (queue, timeouts, restarts) is testable with a fake process and so the only
// node:child_process use of the extension is one small file.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdir, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { ExecutorHost, resolveExecutorFor, type ExecutorHandlers, type ExecutorProcess, type ExecutorHostOptions } from './executor-host.ts'
import { LineSplitter } from './executor-protocol.ts'

/** What is left of the executor's stderr to explain a death. */
const STDERR_TAIL = 600
/** After closing stdin, the process gets this long to leave on its own before it is killed. */
const KILL_GRACE_MS = 1000
/** Compiling the Swift executor takes about 10 s on an M-series Mac; this is the ceiling. */
const MAC_BUILD_TIMEOUT_MS = 180_000

/** The arguments of the PowerShell process (exported for the tests and for the doctor). */
export function powershellArgs(script: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]
}

/** The command line that runs the executor `target` on `platform`; throws on a system computer use does not run on. */
export function executorCommand(target: string, platform: NodeJS.Platform = process.platform): { cmd: string; args: string[] } {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: powershellArgs(target) }
  if (platform === 'darwin') return { cmd: target, args: [] }
  throw new Error(`computer use runs on Windows and macOS only (this system is ${platform})`)
}

/** Starts the executor `target` (executor.ps1 or the macOS binary) for this system and wires its lines to `h`. */
export function spawnExecutor(target: string, h: ExecutorHandlers, platform: NodeJS.Platform = process.platform): ExecutorProcess {
  const { cmd, args } = executorCommand(target, platform)
  const child: ChildProcessWithoutNullStreams = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const out = new StringDecoder('utf8')
  const lines = new LineSplitter()
  let tail = ''
  let exited = false
  child.stdout.on('data', (b: Buffer) => { for (const l of lines.push(out.write(b))) h.onLine(l) })
  child.stderr.on('data', (b: Buffer) => { tail = (tail + b.toString('utf8')).slice(-STDERR_TAIL) })
  child.stdin.on('error', () => { /* the process is gone: the exit event reports it */ })
  const done = (reason: string): void => {
    if (exited) return
    exited = true
    h.onExit(reason)
  }
  child.on('error', e => done(`could not run ${cmd}: ${e.message}`))
  // 'close' (not 'exit'): it fires after stdout and stderr ended, so the tail of stderr is complete.
  child.on('close', (code, signal) => done(`exit ${code ?? signal ?? '?'}${tail.trim() ? `: ${tail.trim()}` : ''}`))
  return {
    write: text => { child.stdin.write(text) },
    kill: () => {
      if (exited) return
      try { child.stdin.end() } catch { /* closed */ }
      const t = setTimeout(() => { if (!exited) child.kill() }, KILL_GRACE_MS)
      t.unref()
    },
  }
}

/** The Windows launcher (kept for the Windows-only tests): refuses any other system. */
export function spawnPowerShellExecutor(script: string, h: ExecutorHandlers): ExecutorProcess {
  if (process.platform !== 'win32') throw new Error('executor.ps1 runs on Windows only')
  return spawnExecutor(script, h, 'win32')
}

/** The swiftc arguments that build the macOS executor (exported for the tests). */
export function swiftcArgs(source: string, out: string): string[] {
  return ['swiftc', '-O', '-swift-version', '5', '-o', out, source]
}

/**
 * Builds the macOS executor from its Swift source with the Xcode toolchain (`xcrun swiftc`). The binary is written beside
 * its final name and renamed into place, so two daemons building at once never run a half-written file.
 */
export async function buildMacExecutor(source: string, binary: string): Promise<void> {
  await mkdir(dirname(binary), { recursive: true })
  const tmp = `${binary}.${process.pid}.tmp`
  // CreateProcess of the compiler runs in an executor worker, never on the loop of the daemon (src/exec/ops-os.ts).
  const { error } = await agentExecutor().run('runBuild', [['xcrun', ...swiftcArgs(source, tmp)], MAC_BUILD_TIMEOUT_MS, STDERR_TAIL])
  if (error !== null) throw new Error(`could not build the macOS executor (xcrun swiftc): ${error}`)
  await rename(tmp, binary)
}

/** E2E hook: a script that stands in for the real executor (a fake that touches no screen, mouse or keyboard). */
export const ENV_EXECUTOR_SCRIPT = 'TETHER_COMPUTER_EXECUTOR_SCRIPT'

/** The daemon's host: the real process for this system, found by resolveExecutorFor (or the E2E hook's script). */
export function createExecutorHost(o: { log?: (msg: string) => void } & Partial<Pick<ExecutorHostOptions, 'idleMs' | 'timeoutMs'>> = {}): ExecutorHost {
  return new ExecutorHost({
    ...o,
    script: () => (process.env[ENV_EXECUTOR_SCRIPT] ? Promise.resolve(process.env[ENV_EXECUTOR_SCRIPT]) : resolveExecutorFor(process.platform, { build: buildMacExecutor })),
    launch: (target, h) => spawnExecutor(target, h),
  })
}
