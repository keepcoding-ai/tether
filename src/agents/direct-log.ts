// The "Direto" of an agent: its transcript on disk read as a chat. One engine's transcript (Claude Code's projects jsonl,
// Codex's rollout jsonl) becomes normalized events: what the person said (`me`), what the agent answered (`agent`), what
// it did (`activity`, one short line per tool use) and what it asked (`ask`). Pure: no daemon, no watcher, no state.
//
// Pages are read from the END of the file backwards in chunks (transcripts reach hundreds of MBs): the newest page first,
// and the cursor is the byte offset where the page began, so the next call goes on further back. The file is append-only,
// so a byte offset is a stable place. Each page reads at most SCAN_BUDGET bytes and skips lines over MAX_LINE without
// keeping them, so one call never holds more than about that in memory whatever the file is.
import { open } from 'node:fs/promises'
import { claudeLine } from './direct-log-claude.ts'
import type { DirectEvent, DirectLineParser, DirectPage } from './direct-log-parse.ts'
import { codexLine } from './direct-log-codex.ts'

/** Parsers by engine name. An engine missing here answers `degraded`. */
export const DIRECT_LOG_PARSERS: Readonly<Record<string, DirectLineParser>> = {
  claude: claudeLine,
  codex: codexLine,
}

export const DEFAULT_LIMIT = 50
export const CHUNK = 64 * 1024
/** A line longer than this (a huge tool result, a written file) is skipped without being held whole. */
export const MAX_LINE = 4 * 1024 * 1024
/** Bytes one page may read; a page that runs out of budget comes back short, with a cursor to go on. */
export const SCAN_BUDGET = 16 * 1024 * 1024

export interface ReadOptions {
  cursor?: string | null
  limit?: number
  /** Test seams. */
  chunk?: number
  maxLine?: number
  scanBudget?: number
}

export type { DirectEvent, DirectKind, DirectLineParser, DirectPage, LineRef } from './direct-log-parse.ts'

const EMPTY: DirectPage = { events: [], cursor: null, degraded: false }

/** Newest page first; `cursor` walks back to the start. Missing file -> empty; never throws. */
export async function readDirectLog(file: string, engine: string, opts: ReadOptions = {}): Promise<DirectPage> {
  const parse = Object.hasOwn(DIRECT_LOG_PARSERS, engine) ? DIRECT_LOG_PARSERS[engine] : undefined
  if (!parse) return { events: [], cursor: null, degraded: true }
  const limit = Math.max(1, Math.floor(opts.limit ?? DEFAULT_LIMIT))
  const chunkSize = Math.max(16, opts.chunk ?? CHUNK)
  const maxLine = opts.maxLine ?? MAX_LINE
  const budget = opts.scanBudget ?? SCAN_BUDGET
  let fh
  try { fh = await open(file, 'r') } catch { return { ...EMPTY } }
  try {
    const size = (await fh.stat()).size
    const asked = opts.cursor == null ? NaN : Number(opts.cursor)
    const top = Number.isSafeInteger(asked) && asked >= 0 ? Math.min(asked, size) : size
    const newestFirst: DirectEvent[][] = []
    let count = 0
    let pending: Buffer[] = [] // bytes of the line being gathered (after the newest newline not yet passed), oldest first
    let pendingLen = 0
    let oversized = false // the line being gathered passed maxLine: its bytes are dropped, only its start is looked for
    let seenNewline = false // the bytes after the FIRST newline met are a line still being written (or empty): dropped
    let oldest = top // start of the oldest whole line passed so far: the cursor of the next page
    let scanned = 0
    const take = (bytes: Buffer, start: number): void => {
      const line = bytes.toString('utf8').trim()
      if (!line) return
      let evs: DirectEvent[]
      try { evs = parse(line, { offset: start }) } catch { evs = [] }
      if (evs.length) { newestFirst.push(evs); count += evs.length }
    }
    let end = top
    reading: while (end > 0) {
      const start = Math.max(0, end - chunkSize)
      const buf = Buffer.alloc(end - start)
      const { bytesRead } = await fh.read(buf, 0, buf.length, start)
      if (bytesRead !== buf.length) break // the file shrank under us: keep what was read
      scanned += buf.length
      let hi = buf.length
      for (let i = buf.length - 1; i >= 0; i--) {
        if (buf[i] !== 0x0a) continue
        const lineStart = start + i + 1
        if (seenNewline && !oversized) take(Buffer.concat([buf.subarray(i + 1, hi), ...pending]), lineStart)
        if (seenNewline) oldest = lineStart
        seenNewline = true
        pending = []; pendingLen = 0; oversized = false
        hi = i
        if (count >= limit) break reading
      }
      if (!oversized && hi > 0) {
        pending.unshift(buf.subarray(0, hi))
        pendingLen += hi
        if (pendingLen > maxLine) { oversized = true; pending = []; pendingLen = 0 }
      }
      end = start
      // Out of budget: stop on a line boundary already passed (an oversized line is always crossed whole, so pages move on).
      if (scanned >= budget && !oversized && oldest < top) break
    }
    if (end === 0 && count < limit) {
      // The first line of the file has no newline before it.
      if (seenNewline && !oversized && pendingLen > 0) take(Buffer.concat(pending), 0)
      oldest = 0
    }
    const events = newestFirst.reverse().flat()
    return { events, cursor: oldest > 0 ? String(oldest) : null, degraded: false }
  } catch {
    return { ...EMPTY }
  } finally {
    await fh.close().catch(() => {})
  }
}

export interface TailOptions {
  /** The previous tail ended inside a line over MAX_LINE: its bytes up to the next newline are dropped. */
  skipping?: boolean
  /** Test seams. */
  chunk?: number
  maxLine?: number
  scanBudget?: number
}

export interface DirectTail {
  /** The events of the whole lines between `offset` and the new offset, chronological. */
  events: DirectEvent[]
  /** Where the next tail starts: after the last whole line read (a line still being written is left for the next call). */
  offset: number
  /** Pass back as `TailOptions.skipping`. */
  skipping: boolean
  /** The file is shorter than `offset` (replaced or cut): nothing was read and `offset` is the new size. */
  reset?: boolean
  /** The read stopped at its budget before the end of the file: call again from `offset`. */
  more?: boolean
  degraded: boolean
}

/**
 * What was appended to a transcript since `offset`: the Direto's feed reads only the new bytes. At most `scanBudget` bytes per
 * call (the rest is the next call's), and a line over `maxLine` is skipped without being held whole. Never throws: a missing
 * file answers the same offset and no events.
 */
export async function readDirectTail(file: string, engine: string, offset: number, opts: TailOptions = {}): Promise<DirectTail> {
  const parse = Object.hasOwn(DIRECT_LOG_PARSERS, engine) ? DIRECT_LOG_PARSERS[engine] : undefined
  const from = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
  if (!parse) return { events: [], offset: from, skipping: false, degraded: true }
  const chunkSize = Math.max(16, opts.chunk ?? CHUNK)
  const maxLine = opts.maxLine ?? MAX_LINE
  const budget = opts.scanBudget ?? SCAN_BUDGET
  let fh
  try { fh = await open(file, 'r') } catch { return { events: [], offset: from, skipping: opts.skipping === true, degraded: false } }
  try {
    const size = (await fh.stat()).size
    if (size < from) return { events: [], offset: size, skipping: false, reset: true, degraded: false }
    const events: DirectEvent[] = []
    let skipping = opts.skipping === true
    let pending: Buffer[] = []
    let pendingLen = 0
    let lineStart = from // where the line being gathered began
    let done = from // after the last whole line passed
    let pos = from
    const take = (bytes: Buffer, start: number): void => {
      const line = bytes.toString('utf8').trim()
      if (!line) return
      try { events.push(...parse(line, { offset: start })) } catch { /* a parser that throws gives nothing */ }
    }
    while (pos < size && pos - from < budget) {
      const buf = Buffer.alloc(Math.min(chunkSize, size - pos))
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos)
      if (bytesRead === 0) break
      let lo = 0
      for (let i = 0; i < bytesRead; i++) {
        if (buf[i] !== 0x0a) continue
        if (!skipping) take(pendingLen ? Buffer.concat([...pending, buf.subarray(lo, i)]) : buf.subarray(lo, i), lineStart)
        skipping = false
        pending = []; pendingLen = 0
        lo = i + 1
        lineStart = done = pos + i + 1
      }
      if (lo < bytesRead && !skipping) {
        pending.push(Buffer.from(buf.subarray(lo, bytesRead)))
        pendingLen += bytesRead - lo
        // A line too long to hold: dropped up to its newline, and the place moves past what was read of it.
        if (pendingLen > maxLine) { skipping = true; pending = []; pendingLen = 0 }
      }
      pos += bytesRead
      if (skipping) done = pos
    }
    return pos < size ? { events, offset: done, skipping, more: true, degraded: false } : { events, offset: done, skipping, degraded: false }
  } catch {
    return { events: [], offset: from, skipping: opts.skipping === true, degraded: false }
  } finally {
    await fh.close().catch(() => {})
  }
}
