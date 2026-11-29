// Starts the real executor: Windows PowerShell 5.1 running executor/executor.ps1, JSON lines over stdin and stdout.
// Kept apart from executor-host.ts so the host (queue, timeouts, restarts) is testable with a fake process and so the only
// node:child_process use of the extension is one small file.
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { ExecutorHost, resolveExecutorScript, type ExecutorHandlers, type ExecutorProcess, type ExecutorHostOptions } from './executor-host.ts'
import { LineSplitter } from './executor-protocol.ts'

/** What is left of the executor's stderr to explain a death. */
const STDERR_TAIL = 600
/** After closing stdin, the process gets this long to leave on its own before it is killed. */
const KILL_GRACE_MS = 1000

/** The arguments of the PowerShell process (exported for the tests and for the doctor). */
export function powershellArgs(script: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]
}

export function spawnPowerShellExecutor(script: string, h: ExecutorHandlers): ExecutorProcess {
  if (process.platform !== 'win32') throw new Error('computer use runs on Windows only')
  const child = spawn('powershell.exe', powershellArgs(script), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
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
  child.on('error', e => done(`could not run powershell.exe: ${e.message}`))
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

/** E2E hook: a script that stands in for executor.ps1 (a fake that touches no screen, mouse or keyboard). */
export const ENV_EXECUTOR_SCRIPT = 'TETHER_COMPUTER_EXECUTOR_SCRIPT'

/** The daemon's host: the real process, the script found by resolveExecutorScript (or the E2E hook's). */
export function createExecutorHost(o: { log?: (msg: string) => void } & Partial<Pick<ExecutorHostOptions, 'idleMs' | 'timeoutMs'>> = {}): ExecutorHost {
  return new ExecutorHost({ ...o, script: () => (process.env[ENV_EXECUTOR_SCRIPT] ? Promise.resolve(process.env[ENV_EXECUTOR_SCRIPT]) : resolveExecutorScript()), launch: spawnPowerShellExecutor })
}
