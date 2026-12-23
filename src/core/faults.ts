// The fault registry's model, pure: what one stored line holds, the signature that makes repeats of a defect one fault,
// the caps, the fold of lines into faults and the guard against error storms. The disk half is faults-store.ts.
import { createHash } from 'node:crypto'
import { redactText, type RedactOptions } from './faults-redact.ts'

export type FaultKind = 'error' | 'uncaught' | 'rejection' | 'gone' | 'load'

export interface FaultInput {
  kind: FaultKind
  /** Who failed: `main`, `daemon`, `ext:<id>`... */
  source: string
  message: string
  stack?: string
}

/** One line of the registry file; already redacted and capped. */
export interface FaultLine {
  sig: string
  /** ISO time of the last occurrence the line stands for. */
  ts: string
  /** ISO time of the first one, when the line stands for several. */
  first?: string
  n: number
  kind: FaultKind
  source: string
  message: string
  stack: string
}

export interface Fault {
  sig: string
  kind: FaultKind
  source: string
  /** Message and stack of the latest occurrence. */
  message: string
  stack: string
  count: number
  first: string
  last: string
}

export const MAX_SOURCE = 100
export const MAX_MESSAGE = 2_000
export const MAX_STACK = 8_000
const SIG_FRAMES = 5

/** Redacted and cut to `max`. A huge input is cut first, dropping the last word so half a secret never slips past the rules. */
function clean(value: unknown, max: number, opts: RedactOptions): string {
  let s = typeof value === 'string' ? value : String(value ?? '')
  if (s.length > max * 2) s = s.slice(0, max * 2).replace(/\S+$/, '')
  return redactText(s, opts).slice(0, max)
}

/** The message without what varies between runs: paths, ids and numbers. */
function normalizeMessage(message: string): string {
  return message
    .slice(0, 500)
    .replace(/(?<=^|[\s'"([=])(?:~|[A-Za-z]:[\\/]|\\\\|\/)[^\s'"`)\]]*/g, '<path>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, '<id>')
    .replace(/\d+/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
}

/** `file:function` of the first frames: no folder, line or column, so another build of the same code agrees. */
function frames(stack: string): string[] {
  const out: string[] = []
  for (const text of stack.split('\n')) {
    const m = /^\s*at (?:(.*?) \()?(.*?):\d+:\d+\)?\s*$/.exec(text)
    if (!m) continue
    const fn = (m[1] ?? '').replace(/^(?:async |new )+/, '').replace(/ \[as [^\]]*\]$/, '') || '<anon>'
    const file = m[2]!.replace(/[?#].*$/, '').split(/[\\/]/).pop()!
    out.push(`${file}:${fn}`)
    if (out.length === SIG_FRAMES) break
  }
  return out
}

export function faultSig(kind: FaultKind, source: string, message: string, stack: string): string {
  const text = [kind, source, normalizeMessage(message), ...frames(stack)].join('\n')
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

/** The line one occurrence writes: every text redacted and capped, the signature taken from the redacted text. */
export function faultLine(input: FaultInput, at: number, opts: RedactOptions = {}): FaultLine {
  const source = clean(input.source, MAX_SOURCE, opts)
  const message = clean(input.message, MAX_MESSAGE, opts)
  const stack = clean(input.stack ?? '', MAX_STACK, opts)
  return { sig: faultSig(input.kind, source, message, stack), ts: new Date(at).toISOString(), n: 1, kind: input.kind, source, message, stack }
}

/** The lines of a registry file; a broken or foreign line is skipped. */
export function parseFaultLines(text: string): FaultLine[] {
  const out: FaultLine[] = []
  for (const row of text.split('\n')) {
    if (!row.trim()) continue
    try {
      const l = JSON.parse(row) as Partial<FaultLine> | null
      if (l && typeof l.sig === 'string' && typeof l.ts === 'string' && typeof l.message === 'string' && typeof l.n === 'number') out.push(l as FaultLine)
    } catch { /* half-written or corrupt */ }
  }
  return out
}

/** One fault per signature, the most recently seen first. */
export function foldFaults(lines: readonly FaultLine[]): Fault[] {
  const by = new Map<string, Fault>()
  for (const { ts, first = ts, n, sig, kind, source, message, stack } of lines) {
    const f = by.get(sig)
    if (!f) { by.set(sig, { sig, kind, source, message, stack, count: n, first, last: ts }); continue }
    f.count += n
    if (first < f.first) f.first = first
    if (ts >= f.last) Object.assign(f, { last: ts, message, stack })
  }
  return [...by.values()].sort((a, b) => b.last.localeCompare(a.last))
}

export const STORM_WINDOW_MS = 60_000
/** Lines one signature may write per window. */
export const STORM_LIMIT = 20
/** Lines all signatures together may write per window (errors whose text never repeats). */
export const TOTAL_LIMIT = 200
/** Signatures whose held-back occurrences are remembered; the rest are counted as one overflow fault. */
export const MAX_TRACKED = 200
export const OVERFLOW_SIG = 'overflow'

interface Track { start: number; written: number; held?: FaultLine }

/**
 * Decides which occurrences become lines. What it holds back is not lost: it is counted in memory and goes out on the next
 * line of that signature, or when `drain` is called.
 */
export class StormGuard {
  private readonly tracks = new Map<string, Track>()
  private total = { start: 0, written: 0 }

  /** The line to write now, or undefined when this occurrence is held back. */
  admit(line: FaultLine, at: number): FaultLine | undefined {
    if (at - this.total.start >= STORM_WINDOW_MS) this.total = { start: at, written: 0 }
    let t = this.tracks.get(line.sig)
    if (!t) {
      if (this.tracks.size >= MAX_TRACKED) this.prune(at)
      if (this.tracks.size >= MAX_TRACKED) {
        line = { ...line, sig: OVERFLOW_SIG, source: OVERFLOW_SIG, message: 'too many distinct errors', stack: '' }
        t = this.tracks.get(OVERFLOW_SIG)
      }
      if (!t) this.tracks.set(line.sig, t = { start: at, written: 0 })
    }
    if (at - t.start >= STORM_WINDOW_MS) { t.start = at; t.written = 0 }
    const held = t.held
    const merged = held ? { ...line, n: held.n + line.n, first: held.first ?? held.ts } : line
    if (t.written >= STORM_LIMIT || this.total.written >= TOTAL_LIMIT) {
      t.held = { ...merged, first: merged.first ?? merged.ts }
      return undefined
    }
    t.written++
    this.total.written++
    delete t.held
    return merged
  }

  /** Every held-back line, forgotten by the guard: for the caller to write. */
  drain(): FaultLine[] {
    const out: FaultLine[] = []
    for (const t of this.tracks.values()) if (t.held) { out.push(t.held); delete t.held }
    return out
  }

  private prune(at: number): void {
    for (const [sig, t] of this.tracks) if (!t.held && at - t.start >= STORM_WINDOW_MS) this.tracks.delete(sig)
  }
}
