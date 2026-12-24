// The launcher going back to the previous version takes tetherd back too. It asks for the same handoff (handoff.ts); a new
// tetherd that hangs instead is stopped by the pid of <TETHER_HOME>/tetherd.pid, only once its command line shows it is a
// tetherd of the failed version's folder. Its panes live in tether-ptyd and stay. Only the launcher imports this.
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pidExists } from '../core/liveness.ts'
import { DaemonError } from '../daemon/client.ts'
import { pipePath } from '../daemon/protocol.ts'
import { requestHandoff, writeHandoff } from './handoff.ts'
import { samePath, versionDir } from './layout.ts'
import { readUpdateState, updateStatePath } from './state.ts'

/** How long a new tetherd has to hand back before it counts as hung. */
export const ROLLBACK_HANDOFF_MS = 15_000
const KILL_WAIT_MS = 5_000

/** The command line of a running process; undefined when it cannot be read. */
export function processCommandLine(pid: number): Promise<string | undefined> {
  const [exe, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter 'ProcessId=${Math.trunc(pid)}').CommandLine`]]
    : ['ps', ['-o', 'command=', '-p', String(Math.trunc(pid))]]
  return new Promise(resolve => {
    execFile(exe as string, args as string[], { windowsHide: true, timeout: 20_000, encoding: 'utf8' }, (error, stdout) => resolve(error ? undefined : stdout.trim() || undefined))
  })
}

/** Whether a command line runs the tetherd of <root>/versions/<version> (not its ptyd nor its procd). */
export function isTetherdOf(commandLine: string, root: string, version: string): boolean {
  const norm = (s: string): string => process.platform === 'win32' ? s.replaceAll('/', '\\').toLowerCase() : s
  return norm(commandLine).includes(norm(join(versionDir(root, version), 'resources', 'app.asar.unpacked', 'src', 'daemon', 'main.ts')))
}

export interface HandBackOptions {
  home: string
  root: string
  /** The version that did not prove itself, and the one going back. */
  failed: string
  to: string
  log?: (message: string) => void
  pipe?: string
  timeoutMs?: number
  commandLine?: (pid: number) => Promise<string | undefined>
  alive?: (pid: number) => boolean
  kill?: (pid: number) => void
}

/** True when the hung tetherd of the failed version was found and stopped. */
async function stopHung({ home, root, failed, log, commandLine = processCommandLine, alive = pidExists, kill = pid => { process.kill(pid) } }: HandBackOptions): Promise<boolean> {
  const pid = await readFile(join(home, 'tetherd.pid'), 'utf8').then(text => Number.parseInt(text, 10), () => Number.NaN)
  if (!(pid > 0) || !alive(pid)) return false
  const line = await commandLine(pid)
  if (line === undefined || !isTetherdOf(line, root, failed)) {
    log?.(`o pid ${pid} de tetherd.pid não se confirmou como o tetherd da ${failed}; nenhum processo foi encerrado`)
    return false
  }
  log?.(`o tetherd da ${failed} (pid ${pid}) não passou o bastão; encerrando o processo`)
  kill(pid)
  for (const deadline = Date.now() + KILL_WAIT_MS; alive(pid) && Date.now() < deadline;) await sleep(100)
  return true
}

/**
 * Hands tetherd back from `failed` to `to`, only when the apply recorded in this home is of the install at `root` (a
 * launcher over another folder, as a test's, never touches the tetherd of this home). A refusal is thrown and the tetherd
 * left alone: what it refuses to hand over would die with it.
 */
export async function handBackDaemon(options: HandBackOptions): Promise<void> {
  const { home, root, to, timeoutMs = ROLLBACK_HANDOFF_MS } = options
  const apply = (await readUpdateState(updateStatePath(home)))?.apply
  if (!apply || !samePath(apply.root, root)) return
  const pipe = options.pipe ?? pipePath(home, userInfo().username)
  let hung: Error | undefined
  try { await requestHandoff({ home, pipe, to, timeoutMs, ...(options.alive ? { alive: options.alive } : {}) }) } catch (e) {
    if (e instanceof DaemonError) throw e
    hung = e as Error
  }
  const stopped = await stopHung(options)
  if (!hung) return
  if (!stopped) throw hung
  await writeHandoff(home, to)
}
