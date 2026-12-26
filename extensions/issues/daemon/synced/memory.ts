// What the store answers without a disk: the summary of every open issue, by id, number and channel, and what the clock follows. Of
// a closed one only what `#N` (with the words that tell two of one number apart), the channels and the acts need stays here; its summary is in the index file (index-file.ts) and
// passes through memory when a list asks for it, or while that file does not have it yet (`late`).
import type { Row, Stamps, Which } from './index-file.ts'
import type { IssueLocal } from './local.ts'
import type { Waiting } from './conflicts.ts'
import type { View } from './view.ts'
import type { PartProblem } from '../../parts-rules.ts'
import { isRoomElsewhere } from '../../room-ref.ts'
import { canReturn, IssueError, parseIssueRef, quoted, type IssueFinder } from '../../rules.ts'
import type { PlanItem, Stage, Summary, Watch } from '../../schema.ts'
import { issueNo, STAGE_NAME } from '../../words.ts'
import { byNewest, haystackOf, pick } from '../list-query.ts'
import type { ListPage, ListQuery, StoreOptions, Watched } from '../store.ts'

/** An issue in memory. `print`: what was read of its folder when this was made. */
export interface Entry {
  number: number; title: string; stage: Stage; created: string; channel?: string; closedAt?: string
  problems: readonly PartProblem[]; print: string
  /** Its files as they were when read; none after an act, until they are looked at again. */
  stamps?: Stamps
  /** Of an open one only. */
  open?: { summary: Summary; haystack: string; watch?: Watch; local?: IssueLocal }
}
/** Gives the summaries of the closed issues, from the index file. */
export type ReadClosed = () => Promise<ReadonlyMap<string, Summary>>

interface MemoryOptions { now: () => Date; log: (m: string) => void; ask?: StoreOptions['ask']; /** Whether a channel exists on this machine; absent, all are taken as here. */ hasChannel?: (id: string) => boolean }

export class IssueMemory {
  private readonly entries = new Map<string, Entry>()
  /** An issue with no number yet is not here. Two machines that numbered alone before they met may have given one number twice. */
  private readonly byNumber = new Map<number, Set<string>>()
  private readonly byChannel = new Map<string, Set<string>>()
  private readonly late = new Map<string, Summary>()
  private closed = 0
  /** What waits for the person to choose between two versions, by issue. This machine's, found again at every start: it is put on the summaries as they leave, and no index has it. */
  readonly waiting = new Map<string, Waiting>()
  /** Which of the two files does not say what is here. */
  readonly unsaved = new Set<Which>()
  private readonly o: MemoryOptions

  constructor(o: MemoryOptions) { this.o = o }

  /** Summaries in memory. */
  get size(): number { return this.entries.size - this.closed + this.late.size }
  get(id: string): Entry | undefined { return this.entries.get(id) }
  ids(): string[] { return [...this.entries.keys()] }
  readonly isClosed = (id: string): boolean => { const e = this.entries.get(id); return e !== undefined && e.open === undefined }

  /** The issue as it was read. `stamps`: its files then, when they are known. */
  put({ summary, watch, problems, local }: View, print: string, stamps?: Stamps): void {
    const was = this.entries.get(summary.id)
    const isClosed = summary.stage === 'closed'
    this.set(summary, { problems, print, ...(stamps ? { stamps } : {}), ...(isClosed ? {} : { open: { summary, haystack: haystackOf(summary), ...(watch ? { watch } : {}), local } }) })
    if (was && was.print === print && stamps && was.stamps?.mark === stamps.mark && was.stamps.own === stamps.own && (was.open === undefined) === isClosed) return
    if (isClosed) this.late.set(summary.id, summary)
    this.unsaved.add(isClosed ? 'closed' : 'open')
    // It left the other file.
    if (was && (was.open === undefined) !== isClosed) this.unsaved.add(isClosed ? 'open' : 'closed')
  }

  /** The issue as the index has it. */
  putRow({ summary, watch, print, mark, own }: Row): void {
    this.set(summary, { problems: [], print, stamps: { mark, own }, ...(summary.stage === 'closed' ? {} : { open: { summary, haystack: haystackOf(summary), ...(watch ? { watch } : {}) } }) })
  }

  /** Its files were looked at, and it is what they say. */
  stamp(id: string, stamps: Stamps): void {
    const e = this.entries.get(id)
    if (!e) return
    e.stamps = stamps
    this.unsaved.add(e.open ? 'open' : 'closed')
  }

  private set(summary: Summary, rest: Pick<Entry, 'problems' | 'print' | 'stamps' | 'open'>): void {
    const { id, number, title, stage, channel, created, closedAt } = summary
    const known = this.entries.get(id)?.number === number
    const late = this.late.get(id)
    this.forget(id)
    this.entries.set(id, { number, title, stage, created, ...(channel === undefined ? {} : { channel }), ...(closedAt === undefined ? {} : { closedAt }), ...rest })
    if (!rest.open) { this.closed++; if (late) this.late.set(id, late) }
    if (number > 0) {
      this.byNumber.set(number, (this.byNumber.get(number) ?? new Set()).add(id))
      if (!known && this.byNumber.get(number)!.size > 1) this.o.log(`issues: ${[...this.byNumber.get(number)!].join(' e ')} têm o mesmo número (${number}), dado por duas máquinas antes de se juntarem; cada uma abre pelo id`)
    }
    if (channel !== undefined) this.byChannel.set(channel, (this.byChannel.get(channel) ?? new Set()).add(id))
  }

  private forget(id: string): Entry | undefined {
    const was = this.entries.get(id)
    if (!was) return undefined
    this.entries.delete(id)
    this.late.delete(id)
    if (!was.open) this.closed--
    const out = <K>(map: Map<K, Set<string>>, key: K): void => { const ids = map.get(key); ids?.delete(id); if (ids?.size === 0) map.delete(key) }
    out(this.byNumber, was.number)
    if (was.channel !== undefined) out(this.byChannel, was.channel)
    return was
  }

  drop(id: string): boolean {
    const was = this.forget(id)
    this.waiting.delete(id)
    if (was) this.unsaved.add(was.open ? 'open' : 'closed')
    return was !== undefined
  }

  // ---- what the index files get --------------------------------------------------------------

  /** The rows of the open issues: the ones whose files were looked at since they changed, and that were taken whole. */
  openRows(): Row[] {
    return [...this.entries.values()].flatMap(({ open, stamps, print, problems }) => (open && stamps && problems.length === 0 ? [{ ...stamps, print, summary: open.summary, ...(open.watch ? { watch: open.watch } : {}) }] : []))
  }

  /** The same for the closed ones, over the rows the file has. `saved` is called once they are there. */
  closedRows(there: readonly Row[]): { rows: Row[]; saved: () => void } {
    const file = new Map(there.map((r) => [r.summary.id, r]))
    const late = new Map(this.late)
    const rows: Row[] = []
    for (const [id, { open, stamps, print, problems }] of this.entries) {
      const row = file.get(id)
      const summary = late.get(id) ?? (row?.print === print ? row.summary : undefined)
      // One with no row keeps its summary here: the file cannot give it.
      if (open || !stamps || problems.length > 0 || !summary) late.delete(id)
      else rows.push({ ...stamps, print, summary })
    }
    return { rows, saved: () => { for (const [id, s] of late) if (this.late.get(id) === s) this.late.delete(id) } }
  }

  /** The summaries of the closed issues: what the file has with what it does not have yet on top; and the ones nobody has. */
  closedOver(there: readonly Row[]): { found: Map<string, Summary>; missing: string[] } {
    const file = new Map(there.map((r) => [r.summary.id, r]))
    const found = new Map<string, Summary>()
    const missing: string[] = []
    for (const [id, e] of this.entries) {
      if (e.open) continue
      const row = file.get(id)
      const summary = this.late.get(id) ?? (row?.print === e.print ? row.summary : undefined)
      if (summary) found.set(id, summary); else missing.push(id)
    }
    return { found, missing }
  }

  /** The summary of a closed issue the file should have and has not. */
  keep(summary: Summary): void {
    if (!this.isClosed(summary.id)) return
    this.late.set(summary.id, summary)
    this.unsaved.add('closed')
  }

  // ---- answers -------------------------------------------------------------------------------

  has(number: number): boolean { return this.byNumber.has(number) }

  /** The issues with no number yet, the first born first. */
  unnumbered(): string[] { return this.inBirth([...this.entries].flatMap(([id, { number }]) => (number > 0 ? [] : [id]))) }

  private inBirth(ids: string[]): string[] {
    const born = (id: string): string => `${this.entries.get(id)!.created}|${id}`
    return ids.sort((a, b) => (born(a) < born(b) ? -1 : 1))
  }

  /** Two machines that numbered alone before they met: which of the issues is meant is for whoever asks to say (`ambiguous`). */
  idOfNumber(number: number): string | undefined {
    const ids = this.inBirth([...this.byNumber.get(number) ?? []])
    if (ids.length < 2) return ids[0]
    const each = ids.map((id) => {
      const { title, stage, created, closedAt } = this.entries.get(id)!
      return `${id} ${quoted(title)} (${STAGE_NAME[stage]}, criada em ${created.slice(0, 10)}${closedAt ? `, encerrada em ${closedAt.slice(0, 10)}` : ''})`
    })
    throw new IssueError('ambiguous', `${issueNo(number)} é o número de ${ids.length} issues, numeradas em máquinas diferentes antes de se juntarem: ${each.join('; ')}. Repita com o id da que você quer`)
  }

  /** Whether another issue has its number too. */
  isTwin(id: string): boolean { return (this.byNumber.get(this.entries.get(id)?.number ?? 0)?.size ?? 0) > 1 }
  /** An issue as it leaves the store. */
  readonly issueNow = <T extends { id: string }>(issue: T): T & { twin?: true } => (this.isTwin(issue.id) ? { ...issue, twin: true as const } : issue)

  issuesOfChannel(channel: string): string[] { return [...this.byChannel.get(channel) ?? []] }

  readonly find: IssueFinder = (ref) => {
    const r = parseIssueRef(ref)
    const id = r.id ?? this.idOfNumber(r.number!)
    const number = id === undefined ? undefined : this.entries.get(id)?.number
    return id === undefined || number === undefined ? undefined : this.issueNow({ id, number, closed: this.isClosed(id) })
  }

  /** What waits for an issue, with the number that issue has now: the one written down is of then, when it may have had none. */
  private waitNow<T extends { issue?: string | undefined; number?: number | undefined }>(wait: T): T {
    const number = wait.issue === undefined ? undefined : this.entries.get(wait.issue)?.number
    return number === undefined || number === wait.number ? wait : { ...wait, number }
  }

  /** The items as they leave the store. */
  readonly itemsNow = <T extends object>(items: readonly T[]): T[] => items.map((item) => {
    const hold = (item as Partial<PlanItem>).hold
    const wait = hold && this.waitNow(hold.wait)
    return wait === hold?.wait ? item : { ...item, hold: { ...hold, wait } }
  })

  /** The summary as it leaves the store: a paused issue says whether it may come back now, and one stopped with nothing on the record when its owner is asked. Never stored. */
  readonly shown = (stored: Summary): Summary => this.dressed(this.counted(stored))

  /** With the choices that wait for the person among what waits for her, also in an issue that is paused or closed: nobody else can tell her. */
  private readonly counted = (s: Summary): Summary => {
    const w = this.waiting.get(s.id)
    return w ? { ...s, withYou: s.withYou + w.count, choices: w.count, askSince: s.askSince !== undefined && s.askSince < w.since ? s.askSince : w.since } : s
  }

  /** Without the channel among what is away, when it is here. */
  private placed(s: Summary): Summary {
    if (s.away?.channel === undefined || isRoomElsewhere(s.channel!) || (this.o.hasChannel && !this.o.hasChannel(s.channel!))) return s
    const { away, ...rest } = s
    const { channel: _, ...others } = away!
    return Object.keys(others).length > 0 ? { ...rest, away: others } : rest
  }

  private readonly dressed = (stored: Summary): Summary => {
    const here = this.issueNow(this.placed(stored))
    const s = here.hold?.issue === undefined ? here : { ...here, hold: this.waitNow(here.hold) }
    if (s.pause) return { ...s, pause: { ...s.pause, canReturn: canReturn(s.pause, this.isClosed, this.o.now().getTime()) } }
    const stopped = this.entries.get(s.id)?.open?.watch?.stopped
    const ask = stopped && this.o.ask?.(s, stopped)
    return ask ? { ...s, ask } : s
  }

  async list(q: ListQuery, readClosed: ReadClosed): Promise<Omit<ListPage, 'broken'>> {
    const picked = pick(q, this.isClosed, this.o.now().getTime())
    const read = picked.needsClosed ? await readClosed() : undefined
    // From here on nothing awaits: the open and the closed are taken in the same instant, whatever an act did meanwhile.
    for (const [id, { open }] of this.entries) {
      if (open) { picked.take(this.counted(open.summary), open.haystack); continue }
      const summary = read && (this.late.get(id) ?? read.get(id))
      if (summary) picked.take(this.counted(summary), haystackOf(summary))
    }
    if (!read) picked.counts.closed = picked.openOnly ? 0 : this.closed
    return picked.page(this.dressed)
  }

  followersOpen(workflow: string): Summary[] {
    return this.openSummaries().filter((s) => s.wfFrom?.includes(workflow)).map(this.shown).sort(byNewest)
  }
  async followersClosed(workflow: string, readClosed: ReadClosed): Promise<number> {
    const read = await readClosed()
    return this.ids().filter((id) => this.isClosed(id) && (this.late.get(id) ?? read.get(id))?.wfFrom?.includes(workflow)).length
  }

  useCounts(): Map<string, number> {
    const counts = new Map<string, number>()
    for (const summary of this.openSummaries()) for (const w of summary.wfFrom ?? []) counts.set(w, (counts.get(w) ?? 0) + 1)
    return counts
  }

  watches(): Watched[] {
    return [...this.entries.values()].flatMap(({ open }) => (open?.watch && (open.watch.holds.length > 0 || open.watch.stopped) ? [{ summary: open.summary, watch: open.watch }] : []))
  }

  private openSummaries(): Summary[] { return [...this.entries.values()].flatMap(({ open }) => (open ? [open.summary] : [])) }
}
