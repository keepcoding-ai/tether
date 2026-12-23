// tetherd's start of the extensions from outside: they join the catalog, the code of the ones that are on is imported one at a
// time under a mark on disk (src/core/ext-boot-mark.ts), and what is theirs to answer for is told to the app, the only one that
// writes settings.json (app/main/external-boot.ts), by the hello and, later on, by a core event. Here they are only left out.
import { pathToFileURL } from 'node:url'
import { addToCatalog, extensionCatalog } from '../../app/shared/ext-catalog.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { resolveExtensions, type ExtensionChoices } from '../../app/shared/ext-state.ts'
import { externalEntries, NO_EXTERNAL, opensWithoutExternal, ownFaults, stuckReason } from '../../app/shared/external-ext.ts'
import { captureThrown } from '../../app/shared/fault-sink.ts'
import { createExternalErrors, type ExternalErrors } from '../../app/shared/external-errors.ts'
import type { ReportedFailure } from '../../app/shared/external-faults.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import { BootMarkFile, type BootMark } from '../core/ext-boot-mark.ts'
import { importInstalled, readInstalledExtensions, type InstalledExtension } from '../core/installed-extensions.ts'
import { pidExists } from '../core/liveness.ts'
import type { Executor } from '../exec/executor.ts'
import type { TetherDaemon } from './ext-api.ts'
import type { DaemonExtensionHost } from './ext-host.ts'

/** A mark this old is of a start that will not end: each step of one (an import has 5 s) takes far less. */
export const STUCK_MS = 20_000
/** How long the loop must have turned after the start for it to count as alive. */
export const ALIVE_MS = 1_000
const POLL_MS = 250
/** How far the OS's start time of a process may be from the one it wrote in its mark. */
const SAME_START_MS = 5_000

export interface TetherdExternalsOptions {
  home: string
  exec: Pick<Executor, 'run'>
  log(msg: string): void
  choices: ExtensionChoices
  fromSource: boolean
  env: Readonly<Record<string, string | undefined>>
  /** Whether a tetherd answers on the pipe now. */
  answered(): Promise<boolean>
  now?(): number
  /** Overrides what is asked of the OS (tests). */
  processes?: { exists(pid: number): boolean; stop(pid: number): void }
}

export interface TetherdExternals {
  /** Their tetherd side, to go after the product's. */
  entries: ExtensionEntry<TetherDaemon>[]
  /** The person's choices, with the ones left out of this start off. */
  choices: ExtensionChoices
  ids: ReadonlySet<string>
  /** The build of each one (id → digest), on or off. */
  builds: Record<string, string>
  /** The host activated: their own failures, and the ones left out, are told as faults. */
  activated(host: DaemonExtensionHost): void
  /** The server is up: the mark goes once the loop has turned for a while. */
  alive(): void
  /** This process is leaving in order: its mark goes. */
  clear(): Promise<void>
  /** The loose errors of their code; undefined when none of it runs here. */
  errors(host: DaemonExtensionHost, tell: (f: ReportedFailure) => void): ExternalErrors | undefined
}

/** Whether a mark found on disk is of a start still going on (another tetherd, started at the same time) or of one that never ended. */
export function markVerdict(mark: BootMark, now: number, exists: (pid: number) => boolean): 'going' | 'left' {
  const age = now - mark.at
  return mark.pid !== process.pid && age >= 0 && age < STUCK_MS && exists(mark.pid) ? 'going' : 'left'
}

/** Their start; undefined when another tetherd took the pipe meanwhile. Never throws. */
export async function startExternals(o: TetherdExternalsOptions): Promise<TetherdExternals | undefined> {
  const { home, exec, log } = o
  const now = o.now ?? Date.now
  const processes = o.processes ?? { exists: pidExists, stop: (pid: number) => { process.kill(pid, 'SIGKILL') } }
  const installed = await readInstalledExtensions(home, extensionCatalog().map((m) => m.id), opensWithoutExternal(o.env) ? NO_EXTERNAL : undefined)
  const list = installed.extensions
  for (const f of installed.failed) log(`installed extension ${f.id}: ${f.error}`)
  for (const x of list) if (x.blocked !== undefined) log(`installed extension ${x.manifest.id}: ${x.blocked}`)
  addToCatalog(list.map((x) => x.manifest))

  const mark = new BootMarkFile(exec, home, 'daemon', now)
  let choices = o.choices
  let isOn = (_id: string): boolean => false
  const resolve = (): void => {
    const states = resolveExtensions(extensionCatalog(), choices, PRODUCT_EXTENSIONS, { fromSource: o.fromSource })
    isOn = (id) => states.get(id)?.state === 'on'
  }
  const runs = (x: InstalledExtension): boolean => x.blocked === undefined && isOn(x.manifest.id)
  const fault = (x: InstalledExtension, error: string): ReportedFailure => ({ id: x.manifest.id, error, digest: x.digest, at: new Date(now()).toISOString() })
  const held: ReportedFailure[] = []
  if (list.length) resolve()

  if (list.some((x) => x.blocked === undefined)) {
    let left = await mark.read()
    while (left && markVerdict(left, now(), processes.exists) === 'going') {
      if (await o.answered()) return undefined
      await new Promise((r) => setTimeout(r, POLL_MS))
      left = await mark.read()
    }
    if (left) {
      await stopStuck(left)
      const { ids } = left
      const stuck = list.filter((x) => runs(x) && ids.includes(x.manifest.id))
      for (const x of stuck) {
        held.push(fault(x, stuckReason(stuck.length)))
        log(`installed extension ${x.manifest.id}: left out, the tetherd of pid ${left.pid} never ended the ${left.phase} step that names it`)
      }
      if (stuck.length) { choices = { enabled: choices.enabled, disabled: [...choices.disabled, ...held.map((f) => f.id)] }; resolve() }
      await mark.remove()
    }
  }

  /** A tetherd held by that code answers nobody and never leaves: it would keep a core busy and, past its start, the pipe. */
  async function stopStuck(left: BootMark): Promise<void> {
    if (left.pid === process.pid || !processes.exists(left.pid)) return
    const started = Date.parse(await exec.run('startTime', [left.pid]).catch(() => null) ?? '')
    if (!(Math.abs(started - left.startedAt) < SAME_START_MS)) return // the pid is another process' by now
    try { processes.stop(left.pid); log(`stopped the tetherd of pid ${left.pid}, stuck in an extension since ${new Date(left.at).toISOString()}`) } catch (e) { log(`could not stop the stuck tetherd of pid ${left.pid}: ${(e as Error).message}`) }
  }

  const { entries, loaded } = externalEntries<TetherDaemon, InstalledExtension>(list, 'daemon', (id) => isOn(id), importInstalled, {
    step: (phase, ids) => mark.write(phase, ids).catch((e: unknown) => { log(`installed extensions: no mark of this start: ${(e as Error).message}`) }),
  })
  if (loaded) await loaded

  return {
    entries,
    choices,
    ids: new Set(list.map((x) => x.manifest.id)),
    builds: Object.fromEntries(list.map((x) => [x.manifest.id, x.digest])),
    activated(host) {
      for (const f of ownFaults(list, isOn, host.failed)) Object.assign(f, fault(list.find((x) => x.manifest.id === f.id)!, f.error))
      host.failed.push(...held)
    },
    alive() { if (loaded) setTimeout(() => { void mark.clear(true) }, ALIVE_MS).unref() },
    clear: () => mark.clear(true),
    errors(host, tell) {
      const running = list.filter((x) => runs(x) && x.manifest.hosts.includes('daemon'))
      if (!running.length) return undefined
      return createExternalErrors({
        places: running.map((x) => ({ id: x.manifest.id, at: `${pathToFileURL(x.dir).href}/` })), log, now,
        onError: (id, error, what) => captureThrown(what === 'unhandled rejection' ? 'rejection' : 'uncaught', `ext:${id}`, error),
        onFault: (id, error) => {
          const f = fault(running.find((x) => x.manifest.id === id)!, error)
          host.discard(f)
          tell(f)
        },
      })
    },
  }
}
