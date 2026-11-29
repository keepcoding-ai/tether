// Archived sessions: out of slots/, out of the working set, out of the boot, and back whole on request.
//
// Layout, under <home>/archive/:
//   <slotId>/        every file the slot had in slots/ (<slotId>.json, .jsonl, .run.json, .ronda.json, .attention, ...), moved
//                    by rename, byte for byte. Nothing is rewritten, nothing is dropped.
//   catalog.jsonl    append-only: `{"a": ArchivedEntry}` when a session is archived, `{"d": "<slotId>"}` when it comes back; the
//                    last line of an id wins. It is what the `archived` view reads, on demand only.
//   journal.json     present only while a batch is moving files: the ids in flight (and their catalog entries).
//
// Crash safety: the slot's meta (`<slotId>.json`) is always the LAST file to move, in both directions, and its location is the
// truth. Before a batch moves anything the journal is written; after the catalog lines are appended it is removed. At boot,
// before slots/ is scanned, a journal left behind is replayed: for each id in it, the other files follow the meta (meta in the
// archive -> every `<id>.*` still in slots/ goes into the archive and the catalog gets its entry; meta in slots/ -> everything
// in the archive folder comes back and the catalog gets a removal). So a session is never both archived and live, and no file
// is ever left where nobody looks.
//
// What the boot costs: one read of journal.json (absent in normal life). Nothing else under archive/ is opened, listed or
// watched until a query, an unarchive or a reopen asks for it.
//
// What one page of the `archived` view costs: the first query after ARCHIVE_IDLE_MS of silence reads and parses catalog.jsonl
// once (A entries of about 1 KB: about 2 MB for 2000); the folded catalog is kept in memory while queries keep coming and
// dropped after ARCHIVE_IDLE_MS without one. The query itself is then the usual scan, O(A + m log m) in memory.
import { join } from 'node:path'
import type { Executor } from '../exec/executor.ts'
import type { SlotState } from './protocol.ts'

export interface ArchivedEntry {
  slotId: string
  /** ISO time it was archived. */
  archivedAt: string
  /** The slot's state as it was when archived (what the `archived` view lists and searches). */
  state: SlotState
}

interface Journal {
  v: 1
  op: 'archive' | 'unarchive'
  ids: string[]
  entries?: ArchivedEntry[]
}

/** Why moving one session failed: a file was held open (Windows) or the disk said no. The session is left where it was. */
export interface MoveFailure { error: string }

/** How long the folded catalog stays in memory after the last use. */
export const ARCHIVE_IDLE_MS = 60_000

export function archiveDir(home: string): string { return join(home, 'archive') }
export function archiveSlotDir(home: string, slotId: string): string { return join(archiveDir(home), slotId) }
export function archiveCatalogPath(home: string): string { return join(archiveDir(home), 'catalog.jsonl') }
export function archiveJournalPath(home: string): string { return join(archiveDir(home), 'journal.json') }

export interface SessionArchiveOptions {
  log?: (msg: string) => void
  idleMs?: number
  /** Tests: told about every read of the archive (`journal` at boot, `catalog` on demand). */
  probe?: (op: 'archive:journal' | 'archive:catalog') => void
}

export class SessionArchive {
  private readonly ex: Executor
  private readonly home: string
  private readonly slots: string
  private readonly log: (msg: string) => void
  private readonly idleMs: number
  private readonly probe: SessionArchiveOptions['probe']
  /** Every disk operation of the archive runs in this chain: batches, recovery and the catalog load never interleave. */
  private chain: Promise<unknown> = Promise.resolve()
  private cache: Map<string, ArchivedEntry> | undefined
  /** Lines in catalog.jsonl as last read or appended (to know when it is worth compacting). */
  private lines = 0
  private idleTimer: NodeJS.Timeout | undefined

  constructor(ex: Executor, home: string, slotsDir: string, opts: SessionArchiveOptions = {}) {
    this.ex = ex
    this.home = home
    this.slots = slotsDir
    this.log = opts.log ?? (() => {})
    this.idleMs = opts.idleMs ?? ARCHIVE_IDLE_MS
    this.probe = opts.probe
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.catch(() => undefined)
    return run
  }

  close(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    this.cache = undefined
  }

  // ---- boot ----------------------------------------------------------------------------------

  /** Replays a journal a crash left behind (see the header). Returns the ids it reconciled; [] in normal life (one failed read). */
  recover(): Promise<string[]> {
    return this.serial(async () => {
      this.probe?.('archive:journal')
      let journal: Journal | undefined
      try { journal = parseJournal(await this.ex.run('readText', [archiveJournalPath(this.home)])) } catch { return [] }
      if (!journal) {
        this.log('archive: unreadable journal.json left as journal.bad.json')
        await this.ex.run('rename', [archiveJournalPath(this.home), join(archiveDir(this.home), 'journal.bad.json')]).catch(() => null)
        return []
      }
      const names = await this.slotNames()
      const entries = new Map((journal.entries ?? []).map((e) => [e.slotId, e]))
      const lines: string[] = []
      for (const id of journal.ids) {
        const dir = archiveSlotDir(this.home, id)
        if (await this.ex.run('exists', [join(dir, `${id}.json`)])) {
          for (const n of names) if (n.startsWith(`${id}.`)) await this.ex.run('rename', [join(this.slots, n), join(dir, n)]).catch((e: Error) => this.log(`archive: recover ${id}: ${e.message}`))
          const entry = entries.get(id)
          if (entry) lines.push(JSON.stringify({ a: entry }))
        } else {
          for (const n of await this.dirNames(dir)) await this.ex.run('rename', [join(dir, n), join(this.slots, n)]).catch((e: Error) => this.log(`archive: recover ${id}: ${e.message}`))
          await this.dropIfEmpty(dir)
          lines.push(JSON.stringify({ d: id }))
        }
      }
      if (lines.length) await this.append(lines)
      await this.ex.run('rm', [archiveJournalPath(this.home)])
      this.cache = undefined
      this.log(`archive: replayed an interrupted ${journal.op} of ${journal.ids.length} session(s)`)
      return journal.ids
    })
  }

  // ---- moving --------------------------------------------------------------------------------

  /**
   * Moves the sessions' files from slots/ into the archive and records them in the catalog. `names`: one listing of slots/
   * taken after the daemon's writes for these slots were flushed. Per id: undefined = archived, else why it stayed live.
   */
  archive(entries: ArchivedEntry[], names: readonly string[]): Promise<Map<string, MoveFailure | undefined>> {
    return this.serial(async () => {
      const out = new Map<string, MoveFailure | undefined>()
      if (!entries.length) return out
      await this.ex.run('mkdirp', [archiveDir(this.home)])
      await this.writeJournal({ v: 1, op: 'archive', ids: entries.map((e) => e.slotId), entries })
      const byId = groupById(names, new Set(entries.map((e) => e.slotId)))
      const lines: string[] = []
      for (const e of entries) {
        const id = e.slotId
        const dir = archiveSlotDir(this.home, id)
        const files = byId.get(id) ?? []
        const meta = `${id}.json`
        const failure = await this.move(files.filter((n) => n !== meta), meta, this.slots, dir, true)
        out.set(id, failure)
        if (!failure) lines.push(JSON.stringify({ a: e }))
      }
      if (lines.length) await this.append(lines)
      await this.ex.run('rm', [archiveJournalPath(this.home)])
      if (this.cache) for (const e of entries) if (!out.get(e.slotId)) this.cache.set(e.slotId, e)
      return out
    })
  }

  /**
   * Brings archived sessions back into slots/. Per id: the meta text it had (the caller loads it), 'unknown' when the archive
   * does not hold it, or why it stayed archived. `taken`: ids that already exist live (never overwritten).
   */
  restore(ids: readonly string[], taken: (slotId: string) => boolean): Promise<Map<string, { meta: string } | 'unknown' | MoveFailure>> {
    return this.serial(async () => {
      const out = new Map<string, { meta: string } | 'unknown' | MoveFailure>()
      const catalog = await this.catalogNow()
      const todo: { id: string; names: string[]; meta: string }[] = []
      for (const id of ids) {
        if (!catalog.has(id)) { out.set(id, 'unknown'); continue }
        if (taken(id)) { out.set(id, { error: 'conflict' }); continue }
        const dir = archiveSlotDir(this.home, id)
        const names = await this.dirNames(dir)
        let meta: string
        try { meta = await this.ex.run('readText', [join(dir, `${id}.json`)]) } catch { out.set(id, 'unknown'); continue }
        todo.push({ id, names, meta })
      }
      if (!todo.length) return out
      await this.writeJournal({ v: 1, op: 'unarchive', ids: todo.map((t) => t.id) })
      const lines: string[] = []
      for (const t of todo) {
        const dir = archiveSlotDir(this.home, t.id)
        const metaName = `${t.id}.json`
        const failure = await this.move(t.names.filter((n) => n !== metaName), metaName, dir, this.slots, false)
        if (failure) { out.set(t.id, failure); continue }
        await this.dropIfEmpty(dir)
        lines.push(JSON.stringify({ d: t.id }))
        out.set(t.id, { meta: t.meta })
      }
      if (lines.length) await this.append(lines)
      await this.ex.run('rm', [archiveJournalPath(this.home)])
      for (const t of todo) if (!('error' in (out.get(t.id) as object))) catalog.delete(t.id)
      return out
    })
  }

  /** Whether the catalog holds the id (loads the catalog). */
  async has(slotId: string): Promise<boolean> {
    return (await this.entries()).has(slotId)
  }

  /** The archived sessions, folded from the catalog (read on demand, kept while used). */
  entries(): Promise<Map<string, ArchivedEntry>> {
    return this.serial(() => this.catalogNow())
  }

  // ---- inside the chain ----------------------------------------------------------------------

  private async catalogNow(): Promise<Map<string, ArchivedEntry>> {
    this.touch()
    if (this.cache) return this.cache
    this.probe?.('archive:catalog')
    let text = ''
    try { text = await this.ex.run('readText', [archiveCatalogPath(this.home)]) } catch { /* none yet */ }
    const map = new Map<string, ArchivedEntry>()
    let lines = 0
    for (const line of text.split('\n')) {
      if (!line) continue
      lines++
      let x: unknown
      try { x = JSON.parse(line) } catch { continue }
      if (typeof x !== 'object' || x === null) continue
      const o = x as { a?: ArchivedEntry; d?: string }
      if (typeof o.d === 'string') map.delete(o.d)
      else if (o.a && typeof o.a.slotId === 'string' && o.a.state && typeof o.a.state === 'object') map.set(o.a.slotId, o.a)
    }
    this.lines = lines
    // Compaction: more than half of the lines are history (removals and replaced entries).
    if (lines > 64 && lines > map.size * 2) {
      const compact = [...map.values()].map((e) => JSON.stringify({ a: e }) + '\n').join('')
      await this.ex.run('writeTextAtomic', [archiveCatalogPath(this.home), compact]).then(() => { this.lines = map.size }, (e: Error) => this.log(`archive: catalog compaction failed: ${e.message}`))
    }
    this.cache = map
    return map
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => { this.idleTimer = undefined; this.cache = undefined }, this.idleMs)
    this.idleTimer.unref()
  }

  /**
   * Moves `others` then `meta` from `from` to `to`. A failure moves back what already went and reports it: the session stays
   * whole where it was. `mkdir`: create `to` first (the archive folder of the slot).
   */
  private async move(others: string[], meta: string, from: string, to: string, mkdir: boolean): Promise<MoveFailure | undefined> {
    const moved: string[] = []
    try {
      if (mkdir) await this.ex.run('mkdirp', [to])
      for (const n of others) { await this.ex.run('rename', [join(from, n), join(to, n)]); moved.push(n) }
      await this.ex.run('rename', [join(from, meta), join(to, meta)])
      return undefined
    } catch (e) {
      for (const n of moved.reverse()) await this.ex.run('rename', [join(to, n), join(from, n)]).catch((err: Error) => this.log(`archive: could not move ${n} back: ${err.message}`))
      return { error: (e as Error).message }
    }
  }

  private async writeJournal(j: Journal): Promise<void> {
    await this.ex.run('mkdirp', [archiveDir(this.home)])
    await this.ex.run('writeTextAtomic', [archiveJournalPath(this.home), JSON.stringify(j)])
  }

  private async append(lines: string[]): Promise<void> {
    await this.ex.run('mkdirp', [archiveDir(this.home)])
    await this.ex.run('appendText', [archiveCatalogPath(this.home), lines.join('\n') + '\n'])
    this.lines += lines.length
  }

  private async slotNames(): Promise<string[]> {
    try { return (await this.ex.run('readdir', [this.slots])).map((d) => d.name) } catch { return [] }
  }

  private async dirNames(dir: string): Promise<string[]> {
    try { return (await this.ex.run('readdir', [dir])).filter((d) => d.isFile).map((d) => d.name) } catch { return [] }
  }

  /** Removes a slot's archive folder only when nothing is left in it. */
  private async dropIfEmpty(dir: string): Promise<void> {
    try {
      if ((await this.ex.run('readdir', [dir])).length === 0) await this.ex.run('rm', [dir])
    } catch { /* gone or not empty */ }
  }
}

/** The names in a slots/ listing that belong to each wanted id (`<id>.<anything>`). */
function groupById(names: readonly string[], ids: ReadonlySet<string>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const n of names) {
    const dot = n.indexOf('.')
    if (dot <= 0) continue
    const id = n.slice(0, dot)
    if (!ids.has(id)) continue
    const list = out.get(id)
    if (list) list.push(n)
    else out.set(id, [n])
  }
  return out
}

function parseJournal(text: string): Journal | undefined {
  let x: unknown
  try { x = JSON.parse(text) } catch { return undefined }
  if (typeof x !== 'object' || x === null) return undefined
  const j = x as Journal
  if ((j.op !== 'archive' && j.op !== 'unarchive') || !Array.isArray(j.ids) || !j.ids.every((i) => typeof i === 'string' && /^[A-Za-z0-9_-]+$/.test(i))) return undefined
  return j
}
