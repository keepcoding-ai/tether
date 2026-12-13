// The one small map of the shared workflows (id → name, line, rule count) behind the chips in channels and the names on the tabs.
// Read lazily, when something that is IN SIGHT asks (a chip scrolled into view, a tab drawn); never at rest, never on a timer. It is
// marked old (not dropped) by the daemon's event `workflow` (each save or removal, by anyone) and any issue event; the next ask reads
// it again. An id the map does not know on a map that is not old is gone: no timer, no second reading until an event.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { SharedInfo } from './wf-rules.ts'

export class WorkflowNames {
  private readonly read: () => Promise<readonly SharedInfo[]>
  private map: Map<string, SharedInfo> | undefined
  private old = false
  /** The last reading failed (offline): what the map says may be old. */
  private failed = false
  private reading: Promise<void> | undefined
  private readonly listeners = new Set<() => void>()
  private reads = 0

  constructor(read: () => Promise<readonly SharedInfo[]>) {
    this.read = read
  }

  /** How many readings of the list were made (for the tests). */
  get readings(): number { return this.reads }

  /** The name known now, no request: what a tab shows while it has nothing better. */
  nameOf(id: string): string | undefined { return this.map?.get(id)?.name }

  /** The workflow's entry, reading the list when the map is missing or old, or the id is not in it. `gone`: it does not exist; `failed`: the list could not be read (offline), nothing is known. */
  async get(id: string): Promise<SharedInfo | 'gone' | 'failed'> {
    // Read when the map is missing or old (an unknown id on a map that is not old is gone: the daemon's event marks it old at each save).
    if (this.map === undefined || this.old) await this.load()
    const found = this.map?.get(id)
    if (found !== undefined) return found
    return this.failed || this.map === undefined ? 'failed' : 'gone'
  }

  /** Something may have changed: the next ask reads again. A flag, nothing else. */
  invalidate(): void { this.old = true }

  /** Reads again now (for whoever shows names that are in sight: a tab's title after a rename). */
  refresh(): Promise<void> { this.old = true; this.failed = false; return this.load() }

  /** The map was replaced (a reading ended): for whoever shows a name (the tabs). */
  onDidChange(listener: () => void): IDisposable {
    this.listeners.add(listener)
    return { dispose: () => { this.listeners.delete(listener) } }
  }

  dispose(): void {
    this.listeners.clear()
    this.map = undefined
  }

  /** One reading at a time: whoever asks while it is out waits for the same one. A failed reading keeps the old map and the old flag. */
  private load(): Promise<void> {
    if (this.reading) return this.reading
    this.old = false
    this.reads++
    this.reading = this.read().then(
      (list) => {
        this.map = new Map(list.map((w) => [w.id, w]))
        this.failed = false
        for (const l of [...this.listeners]) l()
      },
      () => { this.old = true; this.failed = true },
    ).then(() => { this.reading = undefined })
    return this.reading
  }
}
