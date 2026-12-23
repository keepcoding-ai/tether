// The baton between the tetherds of two versions. The requester leaves a note (<TETHER_HOME>/update/handoff.json) naming the
// version that comes, asks the running tetherd for `handoff` (it saves its state and leaves, the panes stay in tether-ptyd)
// and waits for its process to end: a new tetherd adopts no pane of one still alive. While the note is fresh, a tetherd of any
// other installed version refuses to start (daemon/main.ts), so a command from an old pane does not bring the old one back.
import { readFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pidExists } from '../core/liveness.ts'
import { DaemonClient } from '../daemon/client.ts'
import { pipePath } from '../daemon/protocol.ts'
import { errorCode, writeAtomic } from '../exec/atomic-write-async.ts'
import { isVersion } from './manifest.ts'
import { readUpdateState, updateStatePath } from './state.ts'

/** How long the note holds: far more than the new version takes to start its tetherd, short if the requester died. */
export const HANDOFF_TTL_MS = 60_000
/** How long the old tetherd has to end after accepting. */
export const HANDOFF_EXIT_MS = 30_000

export const handoffPath = (home: string): string => join(home, 'update', 'handoff.json')

export async function writeHandoff(home: string, to: string, now = Date.now()): Promise<void> {
  if (!isVersion(to)) throw new Error(`versão inválida: ${JSON.stringify(to)}`)
  const path = handoffPath(home)
  await mkdir(dirname(path), { recursive: true })
  await writeAtomic(`${path}.${process.pid}.tmp`, path, JSON.stringify({ to, at: new Date(now).toISOString() }) + '\n')
}

export async function clearHandoff(home: string): Promise<void> {
  await rm(handoffPath(home), { force: true })
}

/** The version of the install whose code is at `path` (<root>/versions/<v>/resources/…); undefined anywhere else. */
export function codeVersion(path: string): string | undefined {
  const version = /[\\/]versions[\\/]([^\\/]+)[\\/]resources(?:[\\/]|$)/.exec(path)?.[1]
  return isVersion(version) ? version : undefined
}

/** The version a tetherd running the code at `codeDir` must give way to; undefined when it may start. Sync: the boot's path. */
export function refusedByHandoff(home: string, codeDir: string, now = Date.now()): string | undefined {
  const mine = codeVersion(codeDir)
  if (mine === undefined) return undefined
  try {
    const { to, at } = JSON.parse(readFileSync(handoffPath(home), 'utf8')) as { to?: unknown; at?: unknown }
    const age = now - Date.parse(String(at))
    return isVersion(to) && to !== mine && age < HANDOFF_TTL_MS ? to : undefined
  } catch { return undefined }
}

export interface HandoffOptions {
  home: string
  pipe: string
  /** The version whose tetherd takes over. */
  to: string
  /** Whether the old tetherd's process still lives (tests run it in their own process). */
  alive?: (pid: number) => boolean | Promise<boolean>
  exitMs?: number
}

/** `none`: no tetherd answers, there is nothing to hand over. A refusal or a tetherd that does not end throws, and the note goes. */
export async function requestHandoff({ home, pipe, to, alive = pidExists, exitMs = HANDOFF_EXIT_MS }: HandoffOptions): Promise<'handed' | 'none'> {
  await writeHandoff(home, to)
  try {
    let client: DaemonClient
    try { client = await DaemonClient.open(pipe, 'cli', { home }) } catch (e) {
      const code = errorCode(e)
      if (code === 'ENOENT' || code === 'ECONNREFUSED') return 'none'
      throw e
    }
    const { pid } = client.hello
    try { await client.request({ t: 'handoff', to }) } finally { client.close() }
    const deadline = Date.now() + exitMs
    while (await alive(pid)) {
      if (Date.now() >= deadline) throw new Error(`o tetherd (pid ${pid}) aceitou a troca mas não encerrou em ${exitMs / 1000} s`)
      await sleep(100)
    }
    return 'handed'
  } catch (e) {
    await clearHandoff(home)
    throw e
  }
}

const samePath = (a: string, b: string): boolean => process.platform === 'win32'
  ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
  : resolve(a) === resolve(b)

/**
 * The launcher going back to `to`: hands the tetherd back, but only when the apply recorded in this home is of the install at
 * `root` (a launcher over another folder, as a test's, never touches the tetherd of this home).
 */
export async function handBackDaemon(home: string, root: string, to: string): Promise<void> {
  const apply = (await readUpdateState(updateStatePath(home)))?.apply
  if (!apply || !samePath(apply.root, root)) return
  await requestHandoff({ home, pipe: pipePath(home, userInfo().username), to })
}
