// What the store answers without a disk: the summary of every issue, by id, number and channel, and what the clock follows.
import type { IssueLocal } from './local.ts'
import type { View } from './view.ts'
import type { PartProblem } from '../../parts-rules.ts'
import { canReturn, parseIssueRef, type IssueFinder } from '../../rules.ts'
import type { Summary, Watch } from '../../schema.ts'
import { issueNo } from '../../words.ts'
import { byNewest, haystackOf, pick } from '../list-query.ts'
import type { ListPage, ListQuery, StoreOptions, Watched } from '../store.ts'

/** An issue in memory. `print`: what was read of its folder when this was made. */
export interface Entry { summary: Summary; haystack: string; watch?: Watch; problems: PartProblem[]; print: string; local: IssueLocal }

export class IssueMemory {
  private readonly entries = new Map<string, Entry>()
  /** An issue with no number yet is not here. Two machines that numbered alone before they met may have given one number twice. */
  private readonly byNumber = new Map<number, Set<string>>()
  private readonly byChannel = new Map<string, Set<string>>()
  private readonly o: { now: () => Date; log: (m: string) => void; ask?: StoreOptions['ask'] }

  constructor(o: { now: () => Date; log: (m: string) => void; ask?: StoreOptions['ask'] }) { this.o = o }

  get size(): number { return this.entries.size }
  get(id: string): Entry | undefined { return this.entries.get(id) }
  ids(): string[] { return [...this.entries.keys()] }
  readonly isClosed = (id: string): boolean => this.entries.get(id)?.summary.stage === 'closed'

  put({ summary, watch, problems, local }: View, print: string): void {
    const { id, number, channel } = summary
    const known = this.entries.get(id)?.summary.number === number
    this.drop(id)
    this.entries.set(id, { summary, haystack: haystackOf(summary), ...(watch ? { watch } : {}), problems, print, local })
    if (number > 0) {
      this.byNumber.set(number, (this.byNumber.get(number) ?? new Set()).add(id))
      const first = this.idOfNumber(number)!
      if (!known && this.byNumber.get(number)!.size > 1) this.o.log(`issues: ${[...this.byNumber.get(number)!].join(' e ')} têm o mesmo número (${number}); ${issueNo(number)} abre ${first}, e a outra abre pelo id`)
    }
    if (channel !== undefined) this.byChannel.set(channel, (this.byChannel.get(channel) ?? new Set()).add(id))
  }

  drop(id: string): boolean {
    const was = this.entries.get(id)?.summary
    if (!was) return false
    this.entries.delete(id)
    const out = <K>(map: Map<K, Set<string>>, key: K): void => { const ids = map.get(key); ids?.delete(id); if (ids?.size === 0) map.delete(key) }
    out(this.byNumber, was.number)
    if (was.channel !== undefined) out(this.byChannel, was.channel)
    return true
  }

  /** Of two with one number, the one that was born first. */
  idOfNumber(number: number): string | undefined {
    const born = (id: string): string => `${this.entries.get(id)!.summary.created}|${id}`
    return [...this.byNumber.get(number) ?? []].sort((a, b) => (born(a) < born(b) ? -1 : 1))[0]
  }

  issuesOfChannel(channel: string): string[] { return [...this.byChannel.get(channel) ?? []] }

  readonly find: IssueFinder = (ref) => {
    const r = parseIssueRef(ref)
    const id = r.id ?? this.idOfNumber(r.number!)
    const number = id === undefined ? undefined : this.entries.get(id)?.summary.number
    return id === undefined || number === undefined ? undefined : { id, number, closed: this.isClosed(id) }
  }

  /** The summary as it leaves the store: a paused issue says whether it may come back now, and one stopped with nothing on the record when its owner is asked. Never stored. */
  readonly shown = (s: Summary): Summary => {
    if (s.pause) return { ...s, pause: { ...s.pause, canReturn: canReturn(s.pause, this.isClosed, this.o.now().getTime()) } }
    const stopped = this.entries.get(s.id)?.watch?.stopped
    const ask = stopped && this.o.ask?.(s, stopped)
    return ask ? { ...s, ask } : s
  }

  list(q: ListQuery): Omit<ListPage, 'broken'> {
    const picked = pick(q, this.isClosed, this.o.now().getTime())
    for (const { summary, haystack } of this.entries.values()) if (!picked.openOnly || summary.stage !== 'closed') picked.take(summary, haystack)
    return picked.page(this.shown)
  }

  followers(workflow: string): { open: Summary[]; closed: number } {
    const all = [...this.entries.values()].map((e) => e.summary).filter((s) => s.wfFrom?.includes(workflow))
    const open = all.filter((s) => s.stage !== 'closed').sort(byNewest)
    return { open, closed: all.length - open.length }
  }

  useCounts(): Map<string, number> {
    const counts = new Map<string, number>()
    for (const { summary } of this.entries.values()) if (summary.stage !== 'closed') for (const w of summary.wfFrom ?? []) counts.set(w, (counts.get(w) ?? 0) + 1)
    return counts
  }

  watches(): Watched[] {
    return [...this.entries.values()].flatMap(({ summary, watch }) => (summary.stage !== 'closed' && watch && (watch.holds.length > 0 || watch.stopped) ? [{ summary, watch }] : []))
  }
}
