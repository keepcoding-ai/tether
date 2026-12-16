// The mark a process leaves on disk before it runs code from outside (app/shared/external-ext.ts LoadSteps) and takes back once
// it proves it lived: `<TETHER_HOME>/extensions/boot-<process>.json`. Code that loops forever or takes the process down leaves
// the mark behind, and the next start reads in it which extensions not to run. Nothing is written when none is about to run.
// Every write goes through the executor, whose worker finishes it whatever the loop is doing.
import { join } from 'node:path'
import type { LoadPhase } from '../../app/shared/external-ext.ts'
import { EXTENSIONS_DIR, isPlainObject } from '../../app/shared/installed-extensions.ts'
import type { Executor } from '../exec/executor.ts'

/** The process whose loop runs the code. The window's mark is kept by Electron main. */
export type BootProcess = 'daemon' | 'main' | 'window'

export interface BootMark {
  pid: number
  /** When the process `pid` started, in ms: a pid alone may be another process by now. */
  startedAt: number
  /** When the mark was written, in ms. */
  at: number
  phase: LoadPhase
  ids: string[]
}

/** The mark's text; undefined when it is not one. */
export function parseMark(text: string): BootMark | undefined {
  let m: unknown
  try { m = JSON.parse(text) } catch { return undefined }
  if (!isPlainObject(m) || !Array.isArray(m.ids) || !m.ids.every(id => typeof id === 'string')) return undefined
  if (!(['pid', 'startedAt', 'at'] as const).every(k => typeof m[k] === 'number' && Number.isFinite(m[k]))) return undefined
  return m.phase === 'import' || m.phase === 'activate' ? m as unknown as BootMark : undefined
}

export class BootMarkFile {
  readonly path: string
  private readonly exec: Pick<Executor, 'run'>
  private readonly now: () => number
  private written = false
  /** The writes and removals of this process, one after the other: the last one asked for is what stays. */
  private last: Promise<void> = Promise.resolve()

  constructor(exec: Pick<Executor, 'run'>, home: string, process: BootProcess, now: () => number = Date.now) {
    this.exec = exec
    this.path = join(home, EXTENSIONS_DIR, `boot-${process}.json`)
    this.now = now
  }

  async read(): Promise<BootMark | undefined> {
    return parseMark(await this.exec.run('readText', [this.path]).catch(() => ''))
  }

  /** On disk when it resolves. */
  write(phase: LoadPhase, ids: readonly string[]): Promise<void> {
    this.written = true
    const mark: BootMark = { pid: process.pid, startedAt: Math.round(performance.timeOrigin), at: this.now(), phase, ids: [...ids] }
    return this.inOrder(async () => { await this.exec.run('writeTextAtomicDir', [this.path, JSON.stringify(mark)]) })
  }

  /** Takes back a mark of this process; nothing when it wrote none. `shared`: another process may have written over it, and that one stays. */
  async clear(shared = false): Promise<void> {
    if (!this.written) return
    this.written = false
    await this.inOrder(async () => {
      if (shared && (await this.read())?.pid !== process.pid) return
      await this.delete()
    })
  }

  /** Removes the mark, whoever wrote it. */
  remove(): Promise<void> { return this.inOrder(() => this.delete()) }

  private async delete(): Promise<void> { await this.exec.run('rm', [this.path]).catch(() => { /* read again, and judged again, at the next start */ }) }

  private inOrder(act: () => Promise<void>): Promise<void> {
    const done = this.last.then(act)
    this.last = done.catch(() => {})
    return done
  }
}
