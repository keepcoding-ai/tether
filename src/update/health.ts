// The proof that a version came up. The app, running from <root>/versions/<v>/ (layout.ts), writes <root>/health/<v>.json once
// all of HEALTH_STEPS happened; the launcher (launcher.ts) waits for that file and goes back to the previous version without
// it. An install with no such layout writes nothing.
import { access, mkdir, readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { basename, dirname } from 'node:path'
import type { SlotState } from '../daemon/protocol.ts'
import { writeAtomicPatient } from '../exec/atomic-write-async.ts'
import { currentPath, healthPath } from './layout.ts'
import { isVersion } from './manifest.ts'

/** The window drew, tetherd answered, every pane left running was adopted, a probe terminal wrote. */
export const HEALTH_STEPS = ['window', 'daemon', 'panes', 'probe'] as const
export type HealthStep = typeof HEALTH_STEPS[number]

/** The layout an executable runs from, when it is <root>/versions/<v>/<exe> and <root> has a current.json. */
export async function installedVersion(execPath: string): Promise<{ root: string; version: string } | undefined> {
  const folder = dirname(execPath)
  const versions = dirname(folder)
  const root = dirname(versions)
  const version = basename(folder)
  if (basename(versions) !== 'versions' || !isVersion(version)) return undefined
  return access(currentPath(root)).then(() => ({ root, version }), () => undefined)
}

/** Whether `version` left its proof. One that does not read, or names another version, is none. */
export async function isProven(root: string, version: string): Promise<boolean> {
  try { return (JSON.parse(await readFile(healthPath(root, version), 'utf8')) as { version?: unknown } | null)?.version === version } catch { return false }
}

/** How long the app keeps trying the last two steps: what the launcher waits (launcher.ts HEALTH_TIMEOUT_MS). */
export const VERIFY_TIMEOUT_MS = 60_000
const RETRY_MS = 500

/** The live runs of tether-ptyd named after a slot that tetherd does not show running on them yet. A run of no slot is not ours. */
export function unadopted(runs: readonly { name: string; exit?: unknown }[], slots: readonly Pick<SlotState, 'slotId' | 'status' | 'ptyHost'>[]): string[] {
  const byId = new Map(slots.map(s => [s.slotId, s]))
  return runs.filter(r => {
    const slot = byId.get(r.name)
    return !r.exit && slot !== undefined && !(slot.status === 'running' && slot.ptyHost)
  }).map(r => r.name)
}

export interface HealthChecks {
  /** The runs of tether-ptyd; none when no host answers. */
  hostRuns(): Promise<readonly { name: string; exit?: unknown }[]>
  /** tetherd's `list`. */
  slots(): Promise<readonly Pick<SlotState, 'slotId' | 'status' | 'ptyHost'>[]>
  /** tetherd's `probe`: rejects when the terminal did not write. */
  probe(): Promise<void>
}

export class HealthProof {
  private readonly at: ReturnType<typeof installedVersion>
  private readonly done = new Set<HealthStep>()
  private readonly log: (message: string) => void
  private written = false
  private verifying: Promise<void> | undefined

  constructor(execPath: string, log: (message: string) => void = () => {}) {
    this.at = installedVersion(execPath)
    this.log = log
  }

  /** Checks the panes, then the probe terminal, until both pass or the time is up; one run at a time. Never rejects. */
  verify(checks: HealthChecks, clock: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {}): Promise<void> {
    this.verifying ??= this.check(checks, clock).finally(() => { this.verifying = undefined })
    return this.verifying
  }

  private async check(checks: HealthChecks, { now = () => performance.now(), sleep = ms => new Promise<void>(r => { setTimeout(r, ms) }) }: { now?: () => number; sleep?: (ms: number) => Promise<void> }): Promise<void> {
    const at = await this.at
    if (!at || this.written) return
    const deadline = now() + VERIFY_TIMEOUT_MS
    let why: string
    for (;;) {
      try {
        const missing = unadopted(await checks.hostRuns(), await checks.slots())
        if (missing.length === 0) {
          await this.mark('panes')
          await checks.probe()
          await this.mark('probe')
          return
        }
        why = `painéis ainda não adotados: ${missing.join(', ')}`
      } catch (e) { why = (e as Error).message }
      if (now() >= deadline) break
      await sleep(RETRY_MS)
    }
    this.log(`atualizações: a versão ${at.version} não confirmou que subiu: ${why}`)
  }

  /** Records a step; the last one missing writes the file. Never rejects. */
  async mark(step: HealthStep): Promise<void> {
    this.done.add(step)
    const at = await this.at
    if (!at || this.written || this.done.size < HEALTH_STEPS.length) return
    this.written = true
    const { root, version } = at
    const path = healthPath(root, version)
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeAtomicPatient(`${path}.${process.pid}.tmp`, path, JSON.stringify({ version, pid: process.pid, at: new Date().toISOString() }) + '\n')
      this.log(`atualizações: a versão ${version} confirmou que subiu`)
    } catch (e) {
      this.written = false
      this.log(`atualizações: não consegui gravar a confirmação da ${version}: ${(e as Error).message}`)
    }
  }
}
