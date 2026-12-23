// The number on the Issues icon of the left rail: how many issues wait for the person (pad-rules `waitsForYou`). It must be right from
// the start, pad opened or not: the waiting issues are read once (`start`), then every event of the daemon updates ONE id in a Set
// (never a rescan, no timer). The host hears only when the number changes. An event heard while the reading is out wins over it.
import { NO_DAEMON } from '../../../app/shared/api.ts'
import type { OfflineRetry } from '../../../app/renderer/door/ext-requests.ts'
import type { Summary } from '../schema.ts'
import type { IssueListPage, ListArgs } from './client.ts'
import { waitsForYou } from './pad-rules.ts'
import { plural } from './view-rules.ts'

/** What the rail takes: `attention` is the core's orange "needs you" tone. */
export interface RailCount { count: number; attention: true; tooltip: string }

export const railCount = (n: number): RailCount | undefined =>
  n > 0 ? { count: n, attention: true, tooltip: plural(n, 'issue espera por você', 'issues esperam por você') } : undefined

const MOST_PAGES = 10

export class RailBadge {
  private readonly waiting = new Set<string>()
  private heard: Set<string> | undefined
  private last = 0
  private disposed = false
  private retry: OfflineRetry | undefined

  private readonly set: (badge: RailCount | undefined) => void
  constructor(set: (badge: RailCount | undefined) => void) { this.set = set }

  /** The daemon told the summary of an issue (undefined: gone). */
  seen(id: string, summary: Summary | undefined): void {
    if (this.disposed) return
    this.heard?.add(id)
    if (summary && waitsForYou(summary)) this.waiting.add(id)
    else this.waiting.delete(id)
    this.push()
  }

  start(read: (args: ListArgs) => Promise<IssueListPage>, retry?: OfflineRetry): void {
    this.retry = retry
    void this.reading(read)
  }

  async reading(read: (args: ListArgs) => Promise<IssueListPage>): Promise<void> {
    if (this.disposed) return
    this.heard = new Set()
    const rows: Summary[] = []
    try {
      let cursor: string | undefined
      for (let n = 0; n < MOST_PAGES; n++) {
        const page = await read({ with_you: true, limit: 200, ...(cursor ? { cursor } : {}) })
        rows.push(...page.issues)
        cursor = page.next
        if (!cursor) break
      }
    } catch (e) {
      this.heard = undefined
      const raw = (e as { offline?: unknown } | null)?.offline === true ? new Error(NO_DAEMON) : e
      if (!this.retry?.failed(raw)) console.error('issues rail: não consegui ler o que espera por você; o número segue pelos avisos do tetherd.', e)
      return
    }
    this.retry?.succeeded()
    const heard = this.heard
    this.heard = undefined
    if (this.disposed) return
    for (const s of rows) if (!heard.has(s.id) && waitsForYou(s)) this.waiting.add(s.id)
    this.push()
  }

  private push(): void {
    const n = this.waiting.size
    if (n === this.last) return
    this.last = n
    this.set(railCount(n))
  }

  dispose(): void { this.disposed = true; this.retry?.dispose(); this.waiting.clear() }
}
