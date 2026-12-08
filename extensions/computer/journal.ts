// The record of what each agent did with the computer, for the person to look back at:
//   - `<home>/computer/log/<slotId>.jsonl`: one line per tool call (tool, arguments with long text cut, a short result, ms, the
//     control's state, the refusal if any, the thumbnails it took). Past LOG_MAX_BYTES the file becomes `<slotId>.1.jsonl`
//     (replacing the older one) and a new one starts: at most two files per slot;
//   - `<home>/computer/shots/<slotId>/<epoch ms>-<n>.jpg`: a small JPEG of each capture the agent asked for, with a cap of
//     disk per slot and in total (the oldest go first);
//   - `<home>/computer/shots/<slotId>/<epoch ms>-<n>.png`: beside a thumbnail, the capture at its native size (the executor's
//     `original`), for the documentation and the large replay; never sent to the agent. Its own caps (ORIGINALS_*), larger and
//     spent first: an original goes before its thumbnail, never after (a thumbnail that goes takes its original with it).
// All disk work is asynchronous and goes through one chain (in order, one at a time): a tool call never waits for it and
// never fails because of it. The sizes are learned from the disk once (per slot for the log, once for the shots).
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SLOT_ID_RE } from '../../src/core/store-model.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import type { RefusalReason, ComputerControlMode } from './control.ts'
import { renderSessionHtml, stampOf } from './export.ts'

export const LOG_MAX_BYTES = 1_000_000
export const SHOTS_SLOT_MAX_BYTES = 20_000_000
export const SHOTS_TOTAL_MAX_BYTES = 200_000_000
/** The originals' caps (a PNG of a 1080p screen is ~0.3 to 1 MB): a few hundred per slot, about a thousand in all. */
export const ORIGINALS_SLOT_MAX_BYTES = 200_000_000
export const ORIGINALS_TOTAL_MAX_BYTES = 1_000_000_000
/** Longest side of a thumbnail the executor makes for the record. */
export const THUMB_SIDE = 480
/** Strings of the arguments longer than this are cut (the length is kept). */
export const ARG_TEXT_MAX = 80
/** The result's text in a line is cut at this many characters. */
export const RESULT_MAX = 240
export const LOG_PAGE_DEFAULT = 50
export const LOG_PAGE_MAX = 200
/** Slots whose log size is kept in memory (the least recently written goes first; it is read from disk again). */
const SIZE_CAP = 256

export const logDirOf = (home: string): string => join(home, 'computer', 'log')
export const logFileOf = (home: string, slotId: string): string => join(logDirOf(home), `${slotId}.jsonl`)
export const rotatedLogOf = (home: string, slotId: string): string => join(logDirOf(home), `${slotId}.1.jsonl`)
export const shotsDirOf = (home: string): string => join(home, 'computer', 'shots')
export const exportDirOf = (home: string): string => join(home, 'computer', 'export')
/** Exports kept per slot (the oldest go first); an export is a copy of what the caps already bound, so this bounds the folder. */
export const EXPORT_KEEP = 5
export const shotDirOf = (home: string, slotId: string): string => join(shotsDirOf(home), slotId)

/** One line of a slot's log. */
export interface JournalEntry {
  /** Epoch ms when the call ended. */
  at: number
  tool: string
  args: Record<string, unknown>
  ok: boolean
  /** A short text of the result or of the error. */
  result: string
  ms: number
  control: ComputerControlMode
  refused?: RefusalReason
  /** File names of the thumbnails (in the slot's shots folder). */
  shots?: string[]
  /** The session it belongs to (sessions.ts); absent on lines written before sessions existed. */
  session?: string
  /** Where the action aimed, in screen pixels (a click, a drag's start, a scroll at a point). */
  point?: { x: number; y: number }
  /** The screen rectangle its last thumbnail covers: the replay places `point` on that image. */
  frame?: { x: number; y: number; w: number; h: number }
  /** Its thumbnail is the record's own capture after the action (server.ts AUTO_SHOT_SIDE), not one the agent asked for. */
  auto?: true
}

export interface LogPage {
  /** Most recent first. */
  entries: JournalEntry[]
  /** Lines in the slot's log (both files). */
  total: number
  /** The `offset` of the next page; absent on the last one. */
  next?: number
}

/** The answer of an export. */
export interface ExportResult {
  /** Absolute path of the HTML page. */
  path: string
  entries: number
  /** Thumbnails embedded. */
  shots: number
}

export interface ComputerJournalOptions {
  home: string
  io: DaemonIo
  log?(msg: string): void
  logMaxBytes?: number
  slotShotBytes?: number
  totalShotBytes?: number
  slotOriginalBytes?: number
  totalOriginalBytes?: number
  /** Writes a binary file (the thumbnails). Default node's async writeFile. */
  writeBytes?(path: string, data: Uint8Array): Promise<void>
}

interface ShotFile { name: string; bytes: number }

/** One capture for the record: its thumbnail (base64 JPEG) and, when the executor gave it, the native-size PNG (base64). */
export interface Capture { thumb: string; original?: string }

/** The file name of a thumbnail's original (same stem, `.png`). */
export const originalNameOf = (shot: string): string => shot.replace(/\.jpg$/, '.png')

/** One kind of file of the shots folders, with its caps: per slot, its files oldest first; the bytes of all. */
class Shelf {
  map: Map<string, ShotFile[]> | undefined
  total = 0
  readonly re: RegExp
  readonly slotMax: number
  readonly totalMax: number
  constructor(re: RegExp, slotMax: number, totalMax: number) { this.re = re; this.slotMax = slotMax; this.totalMax = totalMax }
  /** Forgets `names` of a slot (their files already gone). */
  forget(slotId: string, names: ReadonlySet<string>): void {
    const list = this.map?.get(slotId)
    if (!list) return
    const left = list.filter(f => { if (!names.has(f.name)) return true; this.total -= f.bytes; return false })
    if (left.length) this.map!.set(slotId, left)
    else this.map!.delete(slotId)
  }
}

/** Arguments fit for the log: long strings cut (with their length), nested objects and lists kept short. */
export function briefArgs(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return v.length > ARG_TEXT_MAX ? `${v.slice(0, ARG_TEXT_MAX)}… (${v.length} chars)` : v
  if (Array.isArray(v)) {
    if (depth >= 2) return `[${v.length} items]`
    const head = v.slice(0, 20).map(x => briefArgs(x, depth + 1))
    return v.length > 20 ? [...head, `… (+${v.length - 20})`] : head
  }
  if (typeof v === 'object' && v !== null) {
    if (depth >= 3) return '{…}'
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = briefArgs(x, depth + 1)
    return out
  }
  return v
}

export const briefText = (s: string): string => (s.length > RESULT_MAX ? `${s.slice(0, RESULT_MAX)}…` : s)

const SHOT_NAME_RE = /^(\d+)-(\d+)\.jpg$/
const ORIGINAL_NAME_RE = /^(\d+)-(\d+)\.png$/

/** One log line parsed, or undefined (a torn line). */
function parseLine(l: string): JournalEntry | undefined {
  try { const v = JSON.parse(l) as unknown; return v && typeof v === 'object' ? v as JournalEntry : undefined } catch { return undefined }
}

/** A span of time, both ends included (epoch ms of the lines' `at`). */
export interface LineRange { start: number; end: number }

/**
 * What a filtered read keeps. `hide`: sessions whose lines are left out (the agent's deleted ones); `hideRanges`: the same for
 * the lines written before sessions existed (no `session`), by time; `session`: only that session's lines; `range`: only the
 * session-less lines in that span (an earlier session, sessions.ts `legacy`), the tools that never belong to a session left out.
 */
export interface LineFilter { hide?: ReadonlySet<string>; hideRanges?: readonly LineRange[]; session?: string; range?: LineRange }

/** The tools that read the agent's own record or session: their lines never belong to a session (server.ts). */
export const SESSIONLESS_TOOLS: ReadonlySet<string> = new Set(['ComputerSession', 'ComputerLog'])

const inRange = (at: unknown, r: LineRange): boolean => typeof at === 'number' && at >= r.start && at <= r.end

const isFiltering = (f: LineFilter): boolean =>
  (f.hide !== undefined && f.hide.size > 0) || (f.hideRanges !== undefined && f.hideRanges.length > 0) || f.session !== undefined || f.range !== undefined

/** Whether a line stays in a filtered read (LineFilter). */
function keepLine(l: string, f: LineFilter): boolean {
  // Cheap first: with no session nor span asked, a line that names none of the hidden ids is kept without parsing.
  if (f.session === undefined && f.range === undefined && !f.hideRanges?.length && f.hide && ![...f.hide].some(id => l.includes(id))) return true
  const e = parseLine(l)
  const s = e && typeof e.session === 'string' ? e.session : undefined
  if (f.range) return !!e && s === undefined && !SESSIONLESS_TOOLS.has(e.tool) && inRange(e.at, f.range)
  if (f.session !== undefined) return s === f.session
  if (s !== undefined) return !f.hide?.has(s)
  return !(e && f.hideRanges?.some(r => inRange(e.at, r)))
}

/** A run of session-less lines of one slot (journal.ts legacyRuns): the earlier sessions, cut by the idle window. */
export interface LegacyRun { startedAt: number; lastAt: number; actions: number; failures: number; lastShot?: string }

export class ComputerJournal {
  private readonly o: ComputerJournalOptions
  private readonly logMax: number
  private readonly writeBytes: (path: string, data: Uint8Array) => Promise<void>
  private chain: Promise<void> = Promise.resolve()
  private readonly sizes = new Map<string, number>()
  /** The thumbnails and the originals on disk; their maps are undefined until the shots folder was read once. */
  private readonly thumbs: Shelf
  private readonly originals: Shelf
  private seq = 0
  private readonly madeDirs = new Set<string>()

  constructor(o: ComputerJournalOptions) {
    this.o = o
    this.logMax = o.logMaxBytes ?? LOG_MAX_BYTES
    this.thumbs = new Shelf(SHOT_NAME_RE, o.slotShotBytes ?? SHOTS_SLOT_MAX_BYTES, o.totalShotBytes ?? SHOTS_TOTAL_MAX_BYTES)
    this.originals = new Shelf(ORIGINAL_NAME_RE, o.slotOriginalBytes ?? ORIGINALS_SLOT_MAX_BYTES, o.totalOriginalBytes ?? ORIGINALS_TOTAL_MAX_BYTES)
    this.writeBytes = o.writeBytes ?? ((p, d) => writeFile(p, d))
  }

  /**
   * Records one call of `slotId`: its thumbnails (base64 JPEG) are saved and named in the entry, each original beside its
   * thumbnail (same stem, `.png`; originalNameOf). Returns the entry as written (the names known at once); the disk work runs
   * later, in order. Never throws; a failure is logged.
   */
  record(slotId: string, entry: Omit<JournalEntry, 'shots'>, captures: readonly (string | Capture)[] = []): JournalEntry {
    const caps = captures.map(c => (typeof c === 'string' ? { thumb: c } : c))
    const names = caps.map(() => `${String(entry.at).padStart(13, '0')}-${String(++this.seq).padStart(9, '0')}.jpg`)
    const full: JournalEntry = { ...entry, ...(names.length ? { shots: names } : {}) }
    if (!SLOT_ID_RE.test(slotId)) return full
    this.enqueue(async () => {
      for (let i = 0; i < caps.length; i++) {
        await this.save(this.thumbs, slotId, names[i]!, caps[i]!.thumb)
        const original = caps[i]!.original
        if (original) await this.save(this.originals, slotId, originalNameOf(names[i]!), original)
      }
      await this.append(slotId, `${JSON.stringify(full)}\n`)
    })
    return full
  }

  /** Resolves when everything recorded so far is on disk (tests, close). */
  flush(): Promise<void> { return this.chain }

  /**
   * A page of a slot's log, most recent first: `offset` lines skipped from the newest, the rest as LineFilter says. `hide`: sessions whose lines are left
   * out (the agent's deleted ones); `session`: only that session's lines.
   */
  async read(slotId: string, opts: { offset?: number; limit?: number } & LineFilter = {}): Promise<LogPage> {
    if (!SLOT_ID_RE.test(slotId)) return { entries: [], total: 0 }
    await this.flush()
    const offset = Math.max(0, Math.floor(opts.offset ?? 0))
    const limit = Math.min(LOG_PAGE_MAX, Math.max(1, Math.floor(opts.limit ?? LOG_PAGE_DEFAULT)))
    const filtered = isFiltering(opts)
    const lines: string[] = []
    for (const f of [rotatedLogOf(this.o.home, slotId), logFileOf(this.o.home, slotId)]) {
      const text = await this.o.io.tryReadText(f).catch(() => undefined)
      if (text) for (const l of text.split('\n')) if (l.trim() && (!filtered || keepLine(l, opts))) lines.push(l)
    }
    const total = lines.length
    const end = total - offset
    const start = Math.max(0, end - limit)
    const entries: JournalEntry[] = []
    for (let i = end - 1; i >= start; i--) {
      try { entries.push(JSON.parse(lines[i]!) as JournalEntry) } catch { /* a torn line */ }
    }
    return { entries, total, ...(start > 0 ? { next: offset + (end - start) } : {}) }
  }

  /** Every line of a slot's log (both files), oldest first. */
  private async lines(slotId: string): Promise<string[]> {
    await this.flush()
    const lines: string[] = []
    for (const f of [rotatedLogOf(this.o.home, slotId), logFileOf(this.o.home, slotId)]) {
      const text = await this.o.io.tryReadText(f).catch(() => undefined)
      if (text) for (const l of text.split('\n')) if (l.trim()) lines.push(l)
    }
    return lines
  }

  /**
   * The lines written before sessions existed (no `session`, the session tools' own left out), per slot, cut into runs by
   * the idle window as sessions are (sessions.ts): what the person's pad shows as earlier sessions. Reads every slot's log
   * once (the daemon asks it once, sessions.ts needsLegacyScan); a line with a session is told apart without parsing.
   */
  async legacyRuns(idleMs: number): Promise<Map<string, LegacyRun[]>> {
    const out = new Map<string, LegacyRun[]>()
    const files = await this.o.io.readdir(logDirOf(this.o.home)).catch(() => [])
    const slots = new Set<string>()
    for (const f of files) {
      const m = /^(.+?)(?:\.1)?\.jsonl$/.exec(f.name)
      if (f.isFile && m && SLOT_ID_RE.test(m[1]!)) slots.add(m[1]!)
    }
    for (const slotId of slots) {
      const runs: LegacyRun[] = []
      let run: LegacyRun | undefined
      for (const l of await this.lines(slotId)) {
        if (l.includes('"session":')) continue
        const e = parseLine(l)
        if (!e || typeof e.at !== 'number' || SESSIONLESS_TOOLS.has(e.tool)) continue
        if (!run || e.at - run.lastAt >= idleMs) { run = { startedAt: e.at, lastAt: e.at, actions: 0, failures: 0 }; runs.push(run) }
        run.lastAt = Math.max(run.lastAt, e.at)
        run.actions++
        if (!e.ok) run.failures++
        const shot = Array.isArray(e.shots) ? e.shots.filter(n => typeof n === 'string').at(-1) : undefined
        if (shot !== undefined) run.lastShot = shot
      }
      if (runs.length) out.set(slotId, runs)
    }
    return out
  }

  /**
   * Writes the slot's whole record as one self-contained HTML page, `<home>/computer/export/<slotId>-<date>.html` (renderSessionHtml),
   * with the thumbnails still on disk embedded; the folder keeps the EXPORT_KEEP newest of the slot. `filter`: what is kept
   * (LineFilter: the agent's sight, or one session the person's pad exports). Throws when the slot id is not valid or the write fails.
   */
  async exportSession(slotId: string, name: string = slotId, at: number = Date.now(), filter: LineFilter = {}): Promise<ExportResult> {
    if (!SLOT_ID_RE.test(slotId)) throw new Error('slot inválido')
    const entries: JournalEntry[] = []
    const filtered = isFiltering(filter)
    for (const l of await this.lines(slotId)) {
      if (filtered && !keepLine(l, filter)) continue
      try { entries.push(JSON.parse(l) as JournalEntry) } catch { /* a torn line */ }
    }
    const shots = new Map<string, string>()
    for (const e of entries) for (const n of Array.isArray(e.shots) ? e.shots : []) {
      if (typeof n !== 'string' || shots.has(n)) continue
      const b = await this.shot(slotId, n)
      if (b !== undefined) shots.set(n, b)
    }
    const dir = exportDirOf(this.o.home)
    const file = join(dir, `${slotId}-${stampOf(at)}.html`)
    await this.o.io.writeTextAtomic(file, renderSessionHtml({ name, slotId, at, entries, shots }))
    const mine = (await this.o.io.readdir(dir).catch(() => [])).filter(f => f.isFile && f.name.startsWith(`${slotId}-`) && f.name.endsWith('.html')).map(f => f.name).sort()
    for (const old of mine.slice(0, Math.max(0, mine.length - EXPORT_KEEP))) await this.o.io.rm(join(dir, old))
    return { path: file, entries: entries.length, shots: shots.size }
  }

  /** The base64 of one thumbnail of a slot, or undefined. */
  async shot(slotId: string, name: string): Promise<string | undefined> {
    if (!SLOT_ID_RE.test(slotId) || !SHOT_NAME_RE.test(name)) return undefined
    return readFile(join(shotDirOf(this.o.home, slotId), name)).then(b => b.toString('base64'), () => undefined)
  }

  /**
   * The original of one capture of a slot, by its thumbnail's name (an entry's `shots`): its path and base64 PNG, or undefined
   * (never kept, an older record, or removed by the caps). Waits for what was recorded before.
   */
  async original(slotId: string, name: string): Promise<{ path: string; base64: string } | undefined> {
    if (!SLOT_ID_RE.test(slotId) || !SHOT_NAME_RE.test(name)) return undefined
    await this.flush()
    const path = join(shotDirOf(this.o.home, slotId), originalNameOf(name))
    return readFile(path).then(b => ({ path, base64: b.toString('base64') }), () => undefined)
  }

  /**
   * The sessions `ids` of a slot leave the disk (purged: expired, or the person emptied her reserve): their lines are taken
   * out of both log files and their thumbnails removed; `ranges`: the earlier sessions among them, whose session-less lines
   * go by time. Runs on the journal's chain, after what was recorded before it.
   */
  dropSessions(slotId: string, ids: ReadonlySet<string>, ranges: readonly LineRange[] = []): Promise<void> {
    if (!SLOT_ID_RE.test(slotId) || (ids.size === 0 && ranges.length === 0)) return Promise.resolve()
    const done = this.chain.then(async () => {
      const shots: string[] = []
      for (const f of [rotatedLogOf(this.o.home, slotId), logFileOf(this.o.home, slotId)]) {
        const text = await this.o.io.tryReadText(f).catch(() => undefined)
        if (!text) continue
        const kept: string[] = []
        let dropped = 0
        for (const l of text.split('\n')) {
          if (!l.trim()) continue
          const e = parseLine(l)
          if (e && (typeof e.session === 'string' ? ids.has(e.session) : ranges.some(r => inRange(e.at, r)))) {
            dropped++
            for (const n of Array.isArray(e.shots) ? e.shots : []) if (typeof n === 'string') shots.push(n)
            continue
          }
          kept.push(l)
        }
        if (!dropped) continue
        if (kept.length) await this.o.io.writeTextAtomic(f, `${kept.join('\n')}\n`)
        else await this.o.io.rm(f)
      }
      this.sizes.delete(slotId)
      if (!shots.length) return
      const gone = new Set(shots.filter(n => SHOT_NAME_RE.test(n)))
      const goneOriginals = new Set([...gone].map(originalNameOf))
      const dir = shotDirOf(this.o.home, slotId)
      for (const n of gone) await this.o.io.rm(join(dir, n)).catch(() => {})
      for (const n of goneOriginals) await this.o.io.rm(join(dir, n)).catch(() => {})
      this.thumbs.forget(slotId, gone)
      this.originals.forget(slotId, goneOriginals)
    })
    this.chain = done.catch(e => { this.o.log?.(`registro do computer use: limpeza falhou (${e instanceof Error ? e.message : String(e)})`) })
    return done
  }

  /** The slot's run is over: its log size is forgotten (the files stay for the person). */
  forget(slotId: string): void { this.sizes.delete(slotId) }

  // ---- inside ----

  private enqueue(work: () => Promise<void>): void {
    this.chain = this.chain.then(work).catch(e => { this.o.log?.(`registro do computer use falhou: ${e instanceof Error ? e.message : String(e)}`) })
  }

  private async dir(path: string): Promise<void> {
    if (this.madeDirs.has(path)) return
    await this.o.io.mkdirp(path)
    if (this.madeDirs.size >= SIZE_CAP * 2) this.madeDirs.clear()
    this.madeDirs.add(path)
  }

  private async append(slotId: string, line: string): Promise<void> {
    const file = logFileOf(this.o.home, slotId)
    await this.dir(logDirOf(this.o.home))
    let size = this.sizes.get(slotId)
    if (size === undefined) size = await this.o.io.stat(file).then(s => s.size, () => 0)
    const bytes = Buffer.byteLength(line)
    if (size > 0 && size + bytes > this.logMax) {
      await this.o.io.rm(rotatedLogOf(this.o.home, slotId))
      await this.o.io.rename(file, rotatedLogOf(this.o.home, slotId))
      size = 0
    }
    await this.o.io.appendText(file, line)
    this.sizes.delete(slotId)
    this.sizes.set(slotId, size + bytes)
    while (this.sizes.size > SIZE_CAP) this.sizes.delete(this.sizes.keys().next().value as string)
  }

  /** Writes one file of a shelf and keeps the shelf's caps, oldest first (the slot's own, then the total). */
  private async save(shelf: Shelf, slotId: string, name: string, base64: string): Promise<void> {
    const index = await this.index(shelf)
    const data = Buffer.from(base64, 'base64')
    const dir = shotDirOf(this.o.home, slotId)
    await this.dir(dir)
    await this.writeBytes(join(dir, name), data)
    let list = index.get(slotId)
    if (!list) { list = []; index.set(slotId, list) }
    list.push({ name, bytes: data.length })
    shelf.total += data.length
    let slotBytes = list.reduce((n, f) => n + f.bytes, 0)
    while (slotBytes > shelf.slotMax && list.length > 1) slotBytes -= await this.dropOldest(shelf, slotId)
    while (shelf.total > shelf.totalMax) {
      const oldest = oldestSlot(index)
      if (!oldest || (oldest === slotId && list.length <= 1)) break
      await this.dropOldest(shelf, oldest)
    }
  }

  /** Removes the oldest file of a slot on a shelf; returns its size. A thumbnail takes its original with it. */
  private async dropOldest(shelf: Shelf, slotId: string): Promise<number> {
    const list = shelf.map?.get(slotId)
    const f = list?.shift()
    if (!f) return 0
    if (list!.length === 0) shelf.map!.delete(slotId)
    shelf.total -= f.bytes
    const dir = shotDirOf(this.o.home, slotId)
    await this.o.io.rm(join(dir, f.name))
    if (shelf === this.thumbs) {
      const twin = originalNameOf(f.name)
      const olist = this.originals.map?.get(slotId)
      const at = olist ? olist.findIndex(o => o.name === twin) : -1
      if (at >= 0) {
        const [o] = olist!.splice(at, 1)
        this.originals.total -= o!.bytes
        if (olist!.length === 0) this.originals.map!.delete(slotId)
        await this.o.io.rm(join(dir, twin)).catch(() => {})
      }
    }
    return f.bytes
  }

  /** A shelf's files on disk: the shots folders are read once for both shelves (a daemon restart keeps counting what an earlier one left). */
  private async index(shelf: Shelf): Promise<Map<string, ShotFile[]>> {
    if (shelf.map) return shelf.map
    const shelves = [this.thumbs, this.originals]
    for (const sh of shelves) { sh.map = new Map(); sh.total = 0 }
    const root = shotsDirOf(this.o.home)
    const slots = await this.o.io.readdir(root).catch(() => [])
    for (const d of slots) {
      if (!d.isDirectory || !SLOT_ID_RE.test(d.name)) continue
      const files = await this.o.io.readdir(join(root, d.name)).catch(() => [])
      for (const sh of shelves) {
        const list: ShotFile[] = []
        for (const f of files) {
          if (!f.isFile || !sh.re.test(f.name)) continue
          const bytes = await this.o.io.stat(join(root, d.name, f.name)).then(st => st.size, () => 0)
          list.push({ name: f.name, bytes })
          sh.total += bytes
        }
        list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        if (list.length) sh.map!.set(d.name, list)
      }
    }
    return shelf.map!
  }
}

/** The slot whose oldest file is the oldest of all (names start with the epoch ms, zero-padded). */
function oldestSlot(index: Map<string, ShotFile[]>): string | undefined {
  let best: string | undefined
  let bestName = ''
  for (const [slot, list] of index) {
    const n = list[0]?.name
    if (n !== undefined && (best === undefined || n < bestName)) { best = slot; bestName = n }
  }
  return best
}
