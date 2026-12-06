// The closed tabs on disk: `<home>/browser/closed-tabs.json` ({ v: 1, items: [...] }, newest first), written in one move with
// owner-only mode inside the owner-only folder. The rules (entries, expiry, ceiling, credentials, the reserve) live in
// closed-rules.ts, which the renderer uses too; this file imports node and stays on the main side.
// Expiry (the shared retention, app/shared/resource-life.ts) runs at open and in `purge`, which main calls on a coarse timer:
// an ExpiryQueue by each entry's clock, so a tick where nothing expired costs nothing. Reads never expire anything.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { ExpiryQueue, type ResourceCounts } from '../../app/shared/resource-life.ts'
import { CLOSED_HISTORY_MAX, type ClosedTab, entryClock, isReserved, parseClosed, pruneClosed } from './closed-rules.ts'

export const CLOSED_HISTORY_FILE = 'closed-tabs.json'

/** The closed tabs (and the person's reserve of deleted ones), on disk. */
export class ClosedHistory {
  private readonly file: string
  private readonly retentionMs: () => number | undefined
  private readonly log: (msg: string) => void
  private readonly now: () => number
  private items: ClosedTab[]
  private readonly queue = new ExpiryQueue<string>()

  /** The writes, one after the other; each writes the list as it is when its turn comes. */
  private writing: Promise<void> = Promise.resolve()

  private constructor(o: ClosedHistoryOptions, items: ClosedTab[]) {
    this.file = o.file
    this.retentionMs = o.retentionMs
    this.log = o.log ?? (() => {})
    this.now = o.now ?? Date.now
    this.items = items
    for (const it of items) this.queue.set(it.id, entryClock(it))
  }

  /** The history read from its file (off the loop), the expired entries gone and the file written back without them. */
  static async open(o: ClosedHistoryOptions): Promise<ClosedHistory> {
    let raw: unknown
    try { raw = JSON.parse(await readFile(o.file, 'utf8')) } catch { raw = undefined }
    const read = parseClosed(raw)
    const h = new ClosedHistory(o, pruneClosed(read, (o.now ?? Date.now)(), o.retentionMs()))
    if (h.items.length !== read.length) h.save()
    return h
  }

  /** Resolves once every change so far reached the disk (or failed to, logged). */
  flush(): Promise<void> { return this.writing }

  /** Every entry, closed and reserved, newest first. */
  list(): ClosedTab[] { return this.items.map(it => ({ ...it })) }

  /** The closed entries (the pad "Fechadas"; the reserve is not in it), newest first. */
  closed(): ClosedTab[] { return this.items.filter(it => !isReserved(it)).map(it => ({ ...it })) }

  /** The person's reserve: the entries agents deleted, newest first. */
  reserved(): ClosedTab[] { return this.items.filter(isReserved).map(it => ({ ...it })) }

  /** What an agent sees of its own: its closed tabs, never the deleted ones. */
  closedOf(slotId: string): ClosedTab[] { return this.items.filter(it => it.ownerSlotId === slotId && !isReserved(it)).map(it => ({ ...it })) }

  counts(open = 0): ResourceCounts {
    let reserved = 0
    for (const it of this.items) if (isReserved(it)) reserved++
    return { active: open, closed: this.items.length - reserved, reserved }
  }

  /** Keeps a tab that closed; false when it is not kept (credential, no web address) or already is. */
  record(e: ClosedTab | undefined): boolean {
    if (!e || this.items.some(it => it.id === e.id)) return false
    // Newest first: an entry goes before the first one it is not older than (at the head, for a close that happens now).
    const at = this.items.findIndex(it => it.closedAt <= e.closedAt)
    this.items = at < 0 ? [...this.items, e] : [...this.items.slice(0, at), e, ...this.items.slice(at)]
    this.queue.set(e.id, entryClock(e))
    if (this.items.length > CLOSED_HISTORY_MAX) for (const gone of this.items.splice(CLOSED_HISTORY_MAX)) this.queue.delete(gone.id)
    this.save()
    return true
  }

  get(id: string): ClosedTab | undefined { const it = this.items.find(x => x.id === id); return it ? { ...it } : undefined }

  /** Takes one entry out (it was opened again). */
  remove(id: string): void {
    const kept = this.items.filter(it => it.id !== id)
    if (kept.length === this.items.length) return
    this.items = kept
    this.queue.delete(id)
    this.save()
  }

  /** The agent threw a closed tab away: into the person's reserve. False when there is no such closed entry of `slotId`. */
  delete(id: string, slotId?: string): boolean {
    const it = this.items.find(x => x.id === id)
    if (!it || isReserved(it) || (slotId !== undefined && it.ownerSlotId !== slotId)) return false
    it.deletedAt = this.now()
    delete it.restoredAt
    this.queue.set(it.id, entryClock(it))
    this.save()
    return true
  }

  /**
   * "Liberar" (the person, in the pad): these closed entries of `slotId` go to the reserve, as if their agent had deleted them.
   * One pass over the list and one write, whatever the number; a reserved entry, another owner's or an unknown id is left alone.
   * Returns how many went.
   */
  release(ids: readonly string[], slotId: string): number {
    const want = new Set(ids)
    return want.size ? this.releaseWhere(it => want.has(it.id) && it.ownerSlotId === slotId) : 0
  }

  /** "Mandar as fechadas para a lixeira" (the pad's menu): every closed entry, of every owner, to the reserve; one write. */
  releaseAll(): number { return this.releaseWhere(() => true) }

  private releaseWhere(pick: (it: ClosedTab) => boolean): number {
    const at = this.now()
    let n = 0
    for (const it of this.items) {
      if (isReserved(it) || !pick(it)) continue
      it.deletedAt = at
      delete it.restoredAt
      this.queue.set(it.id, entryClock(it))
      n++
    }
    if (n) this.save()
    return n
  }

  /** The person takes an entry back from the reserve: closed again, its agent sees it again. */
  restore(id: string): boolean {
    const it = this.items.find(x => x.id === id)
    if (!it || !isReserved(it)) return false
    delete it.deletedAt
    it.restoredAt = this.now()
    this.queue.set(it.id, entryClock(it))
    this.save()
    return true
  }

  /** "Esvaziar agora": the reserve goes for good (all of it, or the ids given). Returns how many went. */
  emptyReserved(ids?: readonly string[]): number {
    const only = ids ? new Set(ids) : undefined
    const gone = this.items.filter(it => isReserved(it) && (!only || only.has(it.id)))
    if (!gone.length) return 0
    const goneIds = new Set(gone.map(it => it.id))
    this.items = this.items.filter(it => !goneIds.has(it.id))
    for (const id of goneIds) this.queue.delete(id)
    this.save()
    return gone.length
  }

  /** The expired entries go (closed or deleted for the retention). Costs the expired ones only. Returns how many went. */
  purge(): number {
    const ms = this.retentionMs()
    if (ms === undefined) return 0
    const due = new Set(this.queue.due(this.now() - ms))
    if (!due.size) return 0
    this.items = this.items.filter(it => !due.has(it.id))
    this.save()
    return due.size
  }

  private save(): void {
    this.writing = this.writing.then(async () => {
      const tmp = `${this.file}.${process.pid}.tmp`
      try {
        await mkdir(dirname(this.file), { recursive: true })
        await writeFile(tmp, `${JSON.stringify({ v: 1, items: this.items })}\n`, { mode: 0o600 })
        await rename(tmp, this.file)
      } catch (e) {
        // Kept in memory for this opening of the app; the next one starts from what last reached the disk.
        this.log(`histórico de guias fechadas não gravado (${(e as Error).message})`)
        await rm(tmp, { force: true }).catch(() => {})
      }
    })
  }
}

export interface ClosedHistoryOptions {
  file: string
  /** The shared retention now (app/shared/resource-life.ts); undefined: nothing expires (tests). */
  retentionMs: () => number | undefined
  log?: (msg: string) => void
  now?: () => number
}
