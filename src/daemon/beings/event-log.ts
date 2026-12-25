// The numbered events of one being (an agent living outside the tether), kept on disk so that nothing is lost while it is away.
// The folder holds:
// - epoch: a random id made with the log. A cursor is `<epoch>-<seq>`, and so is an event's id: numbers of another log never match.
// - <first seq, 16 digits>.jsonl: the segments, one event per line, each named by the first seq it may hold. Only the last one
//   grows. It always stays, even empty: its name alone keeps the numbering when everything older expired.
//
// Order and crashes: appends, reads and removals run one at a time, in call order. `append` resolves only once the write
// finished and the disk has it (datasync), so a caller that sends afterwards never shows a seq that, after a crash or a power
// cut, would be given to another event. The appends that wait together share one write and one datasync. A write that failed may
// have left its lines whole on disk, so their seqs are spent; the running log never returns those lines, a log opened later may.
//
// One instance per folder: two would write over each other. There is no timer: retention runs when a segment turns, on open
// and on read. In memory there is one small record per segment, never an event.
import { randomBytes } from 'node:crypto'
import { mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errorCode, removeBusy, retryBusy, writeAtomic } from '../../exec/atomic-write-async.ts'

export const MAX_TOTAL_BYTES = 16 * 1024 * 1024
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
export const SEGMENT_BYTES = 1024 * 1024
export const MAX_LINE_BYTES = 256 * 1024

const EPOCH_FILE = 'epoch'
const EPOCH = /^[0-9a-f]{12}$/
const SEGMENT = /^(\d{16})\.jsonl$/
const CURSOR = /^([0-9a-f]{12})-(0|[1-9]\d{0,15})$/
/** The start of every line; the seq is read from it without parsing the event. */
const LINE_SEQ = /^\{"seq":(\d{1,16}),/
const NEWLINE = 0x0a

export type EventCursor = { epoch: string; seq: number }

/** `<epoch>-<seq>`: the point just after event `seq`, and that event's id. */
export function formatCursor(cursor: EventCursor): string {
  return `${cursor.epoch}-${cursor.seq}`
}

/** Undefined when `text` is no cursor. Seq 0 is the point before the first event. */
export function parseCursor(text: string): EventCursor | undefined {
  const m = CURSOR.exec(text)
  const seq = Number(m?.[2])
  return m && Number.isSafeInteger(seq) ? { epoch: m[1]!, seq } : undefined
}

export type EventStamp = {
  /** The event's cursor text: unique across logs, so a client can discard repeats by it. */
  id: string
  seq: number
  /** When it was appended (ms since epoch). */
  at: number
}

export type LoggedEvent = EventStamp & { event: unknown }

export type EventGap = {
  /** 'expired': events after the asked point are no longer kept. 'other-log': the point is not of this log (or is no cursor). */
  reason: 'expired' | 'other-log'
  /** The oldest seq kept; when nothing is kept, the seq the next event gets. */
  oldest: number
}

export type EventPage = {
  events: LoggedEvent[]
  /** Where to go on from; it moves past a gap even when the page is empty. */
  cursor: string
  /** The page was filled and there are later events. */
  more: boolean
  /** Set when the page does not follow the asked point: it starts at the oldest event kept. */
  gap?: EventGap
}

export type EventLogErrorCode = 'EVENT_TOO_LARGE' | 'EVENT_NOT_JSON'

export class EventLogError extends Error {
  readonly code: EventLogErrorCode
  constructor(code: EventLogErrorCode, message: string) {
    super(message)
    this.name = 'EventLogError'
    this.code = code
  }
}

/** The file operations on the segments (tests inject failures). */
export type EventLogFs = {
  /** Makes an empty file. */
  create(path: string): Promise<void>
  /** Leaves the file as its first `at` bytes followed by `data`, on the disk itself; safe to repeat after a failure. */
  write(path: string, data: Uint8Array, at: number): Promise<void>
  read(path: string): Promise<Buffer>
  /** Removes the file; absent is fine. */
  rm(path: string): Promise<void>
}

export const realEventLogFs: EventLogFs = {
  create: (path) => retryBusy(() => writeFile(path, '')),
  write: (path, data, at) => retryBusy(async () => {
    const file = await open(path, 'r+')
    try {
      await file.truncate(at)
      for (let done = 0; done < data.length;) {
        done += (await file.write(data, done, data.length - done, at + done)).bytesWritten
      }
      await file.datasync()
    } finally {
      await file.close()
    }
  }),
  read: (path) => retryBusy(() => readFile(path)),
  rm: (path) => removeBusy(path),
}

export type EventLogOptions = {
  /** Ceiling of all the segments together. */
  maxTotalBytes?: number
  /** An event younger than this never expires by age; an older one goes when its whole segment is older. */
  maxAgeMs?: number
  /** A segment turns before it would pass this size. */
  segmentBytes?: number
  /** Ceiling of one line (the event as JSON and its stamp). */
  maxLineBytes?: number
  now?: () => number
  /** Never gets an event's body. */
  log?: (line: string) => void
  fs?: EventLogFs
}

type Segment = {
  first: number
  /** Bytes of finished writes; whatever the file has after them is not part of the log. */
  size: number
  /** When its first event was appended; known only for the last segment. */
  oldestAt?: number
  /** When its last event was appended (the file's mtime for a segment found closed on open). */
  newestAt: number
}

/** An append waiting for its write. */
type Waiting = { body: string; resolve: (stamp: EventStamp) => void; reject: (e: unknown) => void }

export class BeingEventLog {
  readonly epoch: string
  private readonly folder: string
  private readonly opts: Required<EventLogOptions>
  /** In seq order, never empty; the last one is the one that grows. */
  private readonly segments: Segment[]
  private nextSeq: number
  /** The last segment must be followed by a new one before anything else is written: the new file may already exist. */
  private turning = false
  private tail: Promise<unknown> = Promise.resolve()
  /** The appends the last operation of the queue will write; undefined when that one is not a write still to start. */
  private batch: Waiting[] | undefined

  private constructor(folder: string, epoch: string, segments: Segment[], nextSeq: number, opts: Required<EventLogOptions>) {
    this.folder = folder
    this.epoch = epoch
    this.segments = segments
    this.nextSeq = nextSeq
    this.opts = opts
  }

  /** Opens the log in `folder`, or makes it. Reads the segments' names, sizes and dates, and the content of the last one only. */
  static async open(folder: string, options: EventLogOptions = {}): Promise<BeingEventLog> {
    const opts: Required<EventLogOptions> = {
      maxTotalBytes: options.maxTotalBytes ?? MAX_TOTAL_BYTES,
      maxAgeMs: options.maxAgeMs ?? MAX_AGE_MS,
      segmentBytes: options.segmentBytes ?? SEGMENT_BYTES,
      maxLineBytes: options.maxLineBytes ?? MAX_LINE_BYTES,
      now: options.now ?? Date.now,
      log: options.log ?? (() => {}),
      fs: options.fs ?? realEventLogFs,
    }
    await mkdir(folder, { recursive: true })
    const firsts = (await readdir(folder)).flatMap((name) => SEGMENT.exec(name)?.[1] ?? []).map(Number).sort((a, b) => a - b)
    // The first segment is made before the epoch: an epoch with no segment means the numbering was lost, and a new epoch keeps
    // the seqs that start over from passing for the old ones.
    let epoch = firsts.length > 0 ? await readEpoch(folder) : undefined
    if (firsts.length === 0) {
      await opts.fs.create(segmentPath(folder, 1))
      firsts.push(1)
    }
    if (epoch === undefined) {
      epoch = randomBytes(6).toString('hex')
      const path = join(folder, EPOCH_FILE)
      await writeAtomic(`${path}.tmp`, path, epoch + '\n')
    }
    const segments = await Promise.all(firsts.map(async (first): Promise<Segment> => {
      const { size, mtimeMs } = await stat(segmentPath(folder, first))
      return { first, size, newestAt: mtimeMs }
    }))
    const nextSeq = await recoverLast(folder, segments.at(-1)!, opts)
    const log = new BeingEventLog(folder, epoch, segments, nextSeq, opts)
    await log.expire()
    return log
  }

  /**
   * Gives `event` the next seq and writes it; resolves once it is on the disk. Rejects with EventLogError when the event is
   * no JSON or passes the ceiling, and with the file error when the write failed; the next append is not affected.
   */
  async append(event: unknown): Promise<EventStamp> {
    // Turned into text at the call: a later change of the object by the caller is not logged.
    const body = toJson(event)
    const { maxLineBytes } = this.opts
    if (Buffer.byteLength(body) > maxLineBytes) throw tooLarge(maxLineBytes)
    return new Promise((resolve, reject) => {
      const waiting: Waiting = { body, resolve, reject }
      if (this.batch) { this.batch.push(waiting); return }
      const batch = [waiting]
      void this.run(async () => {
        if (this.batch === batch) this.batch = undefined
        await this.write(batch)
      })
      this.batch = batch
    })
  }

  /** The point after the last event: where a reader of only what comes next starts. */
  head(): Promise<string> {
    return this.run(async () => formatCursor({ epoch: this.epoch, seq: this.nextSeq - 1 }))
  }

  /** Writes the batch in order, in as few writes as the segments allow. Never rejects: each append gets its own outcome. */
  private async write(batch: readonly Waiting[]): Promise<void> {
    const { maxLineBytes, now, fs } = this.opts
    let lines: { line: Buffer; stamp: EventStamp; to: Waiting }[] = []
    let bytes = 0
    const flush = async (): Promise<void> => {
      if (lines.length === 0) return
      const done = lines
      const data = Buffer.concat(done.map((l) => l.line), bytes)
      lines = []
      bytes = 0
      const last = this.segments.at(-1)!
      const put = async (data: Buffer, first: EventStamp, newest: EventStamp): Promise<void> => {
        await fs.write(segmentPath(this.folder, last.first), data, last.size)
        last.size += data.length
        last.oldestAt ??= first.at
        last.newestAt = newest.at
      }
      try {
        await put(data, done[0]!.stamp, done.at(-1)!.stamp)
        for (const l of done) l.to.resolve(l.stamp)
      } catch (e) {
        if (done.length === 1) { done[0]!.to.reject(e); return }
        // One by one, so each append has its own outcome.
        for (const { line, stamp, to } of done) {
          try { await put(line, stamp, stamp); to.resolve(stamp) } catch (own) { to.reject(own) }
        }
      }
    }
    for (const to of batch) {
      try {
        const at = now()
        const line = Buffer.from(`{"seq":${this.nextSeq},"at":${at},"event":${to.body}}\n`)
        if (line.length > maxLineBytes) throw tooLarge(maxLineBytes)
        if (bytes > 0 && this.mustTurn(line.length, bytes)) await flush()
        if (bytes === 0 && this.mustTurn(line.length)) {
          await this.turn()
          await this.trim()
        }
        const seq = this.nextSeq++
        lines.push({ line, stamp: { id: formatCursor({ epoch: this.epoch, seq }), seq, at }, to })
        bytes += line.length
      } catch (e) { to.reject(e) }
    }
    await flush()
  }

  /** Up to `limit` events after the cursor text `after`, in order; from the oldest kept when it is undefined. */
  async read(after: string | undefined, limit: number): Promise<EventPage> {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`limit must be a positive integer: ${limit}`)
    return this.run(async () => {
      await this.expire()
      const oldest = this.segments[0]!.first
      const { from, reason } = this.startOf(after, oldest)
      const events: LoggedEvent[] = []
      // The last segment that starts at or before the asked seq is the first that may hold it.
      let i = this.segments.findLastIndex((s) => s.first <= from)
      for (; i < this.segments.length && events.length < limit; i++) await this.readSegment(this.segments[i]!, from, limit, events)
      const seen = events.at(-1)?.seq ?? from - 1
      return {
        events,
        cursor: formatCursor({ epoch: this.epoch, seq: seen }),
        more: events.length === limit && seen < this.nextSeq - 1,
        ...(reason ? { gap: { reason, oldest } } : {}),
      }
    })
  }

  private startOf(after: string | undefined, oldest: number): { from: number; reason?: EventGap['reason'] } {
    if (after === undefined) return { from: oldest }
    const cursor = parseCursor(after)
    if (cursor?.epoch !== this.epoch || cursor.seq >= this.nextSeq) return { from: oldest, reason: 'other-log' }
    if (cursor.seq + 1 < oldest) return { from: oldest, reason: 'expired' }
    return { from: cursor.seq + 1 }
  }

  private async readSegment(segment: Segment, from: number, limit: number, into: LoggedEvent[]): Promise<void> {
    if (segment.size === 0) return
    const path = segmentPath(this.folder, segment.first)
    const data = (await this.opts.fs.read(path)).subarray(0, segment.size)
    let bad = 0
    for (const line of linesOf(data)) {
      if (into.length >= limit) break
      const seq = seqOf(line)
      if (seq !== undefined && seq < from) continue
      const read = seq === undefined ? undefined : parseLine(line)
      if (read) into.push({ id: formatCursor({ epoch: this.epoch, seq: read.seq }), ...read })
      else bad++
    }
    if (bad > 0) this.opts.log(`beings: ${bad} linha(s) inválida(s) em ${path}, ignoradas`)
  }

  /** `unwritten`: the bytes already meant for the last segment. */
  private mustTurn(incoming: number, unwritten = 0): boolean {
    if (this.turning) return true
    const last = this.segments.at(-1)!
    const size = last.size + unwritten
    if (size === 0) return false
    return size + incoming > this.opts.segmentBytes || (last.size > 0 && this.isOld(last.oldestAt ?? last.newestAt))
  }

  private isOld(at: number): boolean {
    return this.opts.now() - at > this.opts.maxAgeMs
  }

  /** Starts a new last segment. When it fails, no write goes to the previous one: on disk the new name may already rule. */
  private async turn(): Promise<void> {
    this.turning = true
    await this.opts.fs.create(segmentPath(this.folder, this.nextSeq))
    this.segments.push({ first: this.nextSeq, size: 0, newestAt: this.opts.now() })
    this.turning = false
  }

  /** The age check: turns an old last segment, so that it can go too, and trims. A failure is logged and tried again later. */
  private async expire(): Promise<void> {
    if (this.mustTurn(0)) {
      try { await this.turn() } catch (e) { this.opts.log(`beings: segmento novo não criado em ${this.folder}: ${reasonOf(e)}`) }
    }
    await this.trim()
  }

  /**
   * Removes the oldest segments while they are over the ceilings, never the last one. Room for a full last segment is counted,
   * so the total stays under the ceiling while it grows. Oldest first: what stays has no hole, wherever this stops.
   */
  private async trim(): Promise<void> {
    const { maxTotalBytes, segmentBytes, fs, log } = this.opts
    let closed = this.segments.slice(0, -1).reduce((sum, s) => sum + s.size, 0)
    while (this.segments.length > 1) {
      const oldest = this.segments[0]!
      if (closed <= maxTotalBytes - segmentBytes && !this.isOld(oldest.newestAt)) return
      const path = segmentPath(this.folder, oldest.first)
      try { await fs.rm(path) } catch (e) {
        log(`beings: não removi ${path}: ${reasonOf(e)}`)
        return
      }
      this.segments.shift()
      closed -= oldest.size
    }
  }

  /** Chains `op` after the ones before it, whatever their outcome. */
  private run<T>(op: () => Promise<T>): Promise<T> {
    this.batch = undefined // a later append goes after this operation, in a batch of its own
    const mine = this.tail.then(op)
    this.tail = mine.catch(() => {})
    return mine
  }
}

function segmentPath(folder: string, first: number): string {
  return join(folder, `${String(first).padStart(16, '0')}.jsonl`)
}

/** Undefined when the file is absent or damaged; any other failure is thrown, so a busy file never costs the log its epoch. */
async function readEpoch(folder: string): Promise<string | undefined> {
  try {
    const text = (await retryBusy(() => readFile(join(folder, EPOCH_FILE), 'utf8'))).trim()
    return EPOCH.test(text) ? text : undefined
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return undefined
    throw e
  }
}

/** Cuts a torn last line off the last segment, fills in its record and returns the next seq. */
async function recoverLast(folder: string, last: Segment, opts: Required<EventLogOptions>): Promise<number> {
  if (last.size === 0) return last.first
  const path = segmentPath(folder, last.first)
  const data = await opts.fs.read(path)
  last.size = data.lastIndexOf(NEWLINE) + 1
  if (last.size < data.length) {
    opts.log(`beings: última linha incompleta em ${path}, cortada (${data.length - last.size} bytes)`)
    // The next append cuts it too, so a failure here loses nothing.
    try { await opts.fs.write(path, new Uint8Array(0), last.size) } catch (e) { opts.log(`beings: não cortei ${path}: ${reasonOf(e)}`) }
  }
  let next = last.first
  for (const line of linesOf(data.subarray(0, last.size))) {
    // A damaged line held some seq: it is counted, never given again.
    next = Math.max(next, seqOf(line) ?? next) + 1
    if (last.oldestAt === undefined) last.oldestAt = parseLine(line)?.at
  }
  return next
}

/** The finished lines of `data`, without the line break and without copying. */
function* linesOf(data: Buffer): Generator<Buffer> {
  for (let start = 0; start < data.length;) {
    const end = data.indexOf(NEWLINE, start)
    if (end < 0) return
    yield data.subarray(start, end)
    start = end + 1
  }
}

function seqOf(line: Buffer): number | undefined {
  const m = LINE_SEQ.exec(line.toString('latin1', 0, 32))
  const seq = Number(m?.[1])
  return Number.isSafeInteger(seq) ? seq : undefined
}

function parseLine(line: Buffer): { seq: number; at: number; event: unknown } | undefined {
  try {
    const { seq, at, event } = JSON.parse(line.toString('utf8')) as { seq: unknown; at: unknown; event: unknown }
    return typeof seq === 'number' && typeof at === 'number' ? { seq, at, event } : undefined
  } catch {
    return undefined
  }
}

function toJson(event: unknown): string {
  let text: string | undefined
  try { text = JSON.stringify(event) } catch { /* a cycle or a BigInt: refused below */ }
  if (text === undefined) throw new EventLogError('EVENT_NOT_JSON', 'the event cannot be written as JSON')
  return text
}

function tooLarge(ceiling: number): EventLogError {
  return new EventLogError('EVENT_TOO_LARGE', `the event passes the ceiling of ${ceiling} bytes per line`)
}

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
