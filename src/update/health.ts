// The proof that a version came up. The app, running from <root>/versions/<v>/ (layout.ts), writes <root>/health/<v>.json once
// all of HEALTH_STEPS happened; the launcher (launcher.ts) waits for that file and goes back to the previous version without
// it. An install with no such layout writes nothing.
import { existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { writeAtomic } from '../exec/atomic-write-async.ts'
import { currentPath, healthPath } from './layout.ts'
import { isVersion } from './manifest.ts'

/** The window drew, tetherd answered, every pane left running was adopted, a probe terminal wrote. */
export const HEALTH_STEPS = ['window', 'daemon', 'panes', 'probe'] as const
export type HealthStep = typeof HEALTH_STEPS[number]

/** The layout an executable runs from, when it is <root>/versions/<v>/<exe> and <root> has a current.json. */
export function installedVersion(execPath: string): { root: string; version: string } | undefined {
  const folder = dirname(execPath)
  const versions = dirname(folder)
  const root = dirname(versions)
  const version = basename(folder)
  if (basename(versions) !== 'versions' || !isVersion(version) || !existsSync(currentPath(root))) return undefined
  return { root, version }
}

/** Whether `version` left its proof. One that does not read, or names another version, is none. */
export async function isProven(root: string, version: string): Promise<boolean> {
  try { return (JSON.parse(await readFile(healthPath(root, version), 'utf8')) as { version?: unknown } | null)?.version === version } catch { return false }
}

export class HealthProof {
  private readonly at: ReturnType<typeof installedVersion>
  private readonly done = new Set<HealthStep>()
  private readonly log: (message: string) => void
  private written = false

  constructor(execPath: string, log: (message: string) => void = () => {}) {
    this.at = installedVersion(execPath)
    this.log = log
  }

  /** Records a step; the last one missing writes the file. Never rejects. */
  async mark(step: HealthStep): Promise<void> {
    this.done.add(step)
    if (!this.at || this.written || this.done.size < HEALTH_STEPS.length) return
    this.written = true
    const { root, version } = this.at
    const path = healthPath(root, version)
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeAtomic(`${path}.${process.pid}.tmp`, path, JSON.stringify({ version, pid: process.pid, at: new Date().toISOString() }) + '\n')
      this.log(`atualizações: a versão ${version} confirmou que subiu`)
    } catch (e) {
      this.written = false
      this.log(`atualizações: não consegui gravar a confirmação da ${version}: ${(e as Error).message}`)
    }
  }
}
