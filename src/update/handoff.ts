// The baton between the tetherds of two versions. The requester leaves a note (<TETHER_HOME>/update/handoff.json) naming the
// version that comes, asks the running tetherd for `handoff` (it saves its state and leaves, the panes stay in tether-ptyd)
// and waits for its process to end: a new tetherd adopts no pane of one still alive. While the note is fresh, a tetherd of any
// other installed version refuses to start (daemon/main.ts), so a command from an old pane does not bring the old one back.
import { mkdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pidExists } from '../core/liveness.ts'
import { DaemonClient } from '../daemon/client.ts'
import { errorCode, writeAtomic } from '../exec/atomic-write-async.ts'
import { isVersion } from './manifest.ts'

/** How long the note holds: far more than the new version takes to start its tetherd, short if the requester died. */
export const HANDOFF_TTL_MS = 60_000
/** How long the old tetherd has to answer, accept and end. */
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

/** The version a tetherd running the code at `codeDir` must give way to; undefined when it may start. */
export async function refusedByHandoff(home: string, codeDir: string, now = Date.now()): Promise<string | undefined> {
  const mine = codeVersion(codeDir)
  if (mine === undefined) return undefined
  try {
    const { to, at } = JSON.parse(await readFile(handoffPath(home), 'utf8')) as { to?: unknown; at?: unknown }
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
  timeoutMs?: number
}

/**
 * `none`: no tetherd answers, there is nothing to hand over. A refusal (DaemonError), a tetherd that does not answer or one
 * that does not end in time throws, and the note goes.
 */
export async function requestHandoff({ home, pipe, to, alive = pidExists, timeoutMs = HANDOFF_EXIT_MS }: HandoffOptions): Promise<'handed' | 'none'> {
  await writeHandoff(home, to)
  const deadline = Date.now() + timeoutMs
  const slow = (): Error => new Error(`o tetherd não passou o bastão em ${timeoutMs / 1000} s`)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(slow()), timeoutMs) })
  late.catch(() => {})
  let client: DaemonClient | undefined
  let over = false
  try {
    const opening = DaemonClient.open(pipe, 'cli', { home })
    opening.then((c) => { if (over) c.close() }, () => {})
    try { client = await Promise.race([opening, late]) } catch (e) {
      const code = errorCode(e)
      if (code === 'ENOENT' || code === 'ECONNREFUSED') return 'none'
      throw e
    }
    const { pid } = client.hello
    await Promise.race([client.request({ t: 'handoff', to }), late])
    client.close()
    while (await alive(pid)) {
      if (Date.now() >= deadline) throw slow()
      await sleep(100)
    }
    return 'handed'
  } catch (e) {
    await clearHandoff(home)
    throw e
  } finally {
    over = true
    clearTimeout(timer)
    client?.close()
  }
}
