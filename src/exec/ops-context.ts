// The context service's reads (lane `context`): one bounded slice per call, synchronous on purpose (exempt area of the sync
// ratchet; the coordinator never imports this file). The worker keeps no state: the cursor comes in the request and goes back
// in the reply. A new engine registers its reader in `readers`.
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { claudeGauge, codexGauge, soulGauge, type ContextCompactions, type ContextCursor, type ContextExtras, type ContextGauge, type ContextReadReply, type SoulStateSnap, type SoulTurnSnap } from '../context/gauge.ts'
import { compositionOf, type ContextComposition } from '../context/composition.ts'
import { parseSoulContext } from '../context/soul.ts'
import { parseHandsContext } from '../context/hands.ts'
import type { LiveSummary } from '../context/live.ts'
import { codexHome, findCodexRollout, lastStartSession, noteCodexLineHead, scanCodexRolloutLines } from '../context/codex.ts'
import { slotEventsPath } from '../core/paths.ts'

/** The least a slice reads from the transcript, whatever the summary took of the budget. */
const MIN_SLICE = 64 * 1024
const NL = 10
const BOUNDARY = Buffer.from('"compact_boundary"')
const USAGE = Buffer.from('"usage"')

const fresh = (engine: string, path?: string): ContextCursor => ({ engine, offset: 0, compactions: { count: 0 }, ...(path ? { path } : {}) })

function readSummary(home: string, slotId: string): { summary: LiveSummary | undefined; bytes: number } {
  if (!slotId || /[\\/]|\.\./.test(slotId)) return { summary: undefined, bytes: 0 }
  let text: string
  try { text = readFileSync(join(home, 'context', `${slotId}.json`), 'utf8') } catch { return { summary: undefined, bytes: 0 } }
  try {
    const parsed: unknown = JSON.parse(text)
    return { summary: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as LiveSummary : undefined, bytes: text.length }
  } catch { return { summary: undefined, bytes: text.length } }
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
const iso = (v: unknown): string | undefined => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : undefined)

/**
 * Applies the complete lines of `data[0, end)` to the cursor: only lines that carry a compaction marker, or (while a
 * compaction waits for its post tokens) a usage, are parsed; the rest is skipped by a byte search.
 */
export function scanClaudeLines(data: Buffer, end: number, cur: ContextCursor): void {
  let at = 0
  while (at < end) {
    const b = data.indexOf(BOUNDARY, at)
    const u = cur.awaitingPost || !cur.model ? data.indexOf(USAGE, at) : -1
    const hits = [b, u].filter((x) => x >= 0 && x < end)
    if (!hits.length) return
    const hit = Math.min(...hits)
    const start = data.lastIndexOf(NL, hit) + 1
    let stop = data.indexOf(NL, hit)
    if (stop < 0 || stop > end) stop = end
    at = stop + 1
    let o: any
    try { o = JSON.parse(data.toString('utf8', start, stop)) } catch { continue }
    if (!o || typeof o !== 'object') continue
    if (o.type === 'system' && o.subtype === 'compact_boundary') {
      const c: ContextCompactions = { count: cur.compactions.count + 1 }
      const lastAt = iso(o.timestamp)
      if (lastAt) c.lastAt = lastAt
      const pre = num(o.compactMetadata?.preTokens)
      if (pre) c.lastPreTokens = pre
      cur.compactions = c
      cur.awaitingPost = true
    } else if (o.type === 'assistant' && o.message && typeof o.message === 'object' && o.message.usage) {
      const m = o.message
      if (typeof m.model === 'string' && m.model && !m.model.startsWith('<')) cur.model = m.model
      if (cur.awaitingPost && o.isSidechain !== true) {
        const usg = m.usage
        const post = num(usg.input_tokens) + num(usg.cache_creation_input_tokens) + num(usg.cache_read_input_tokens)
        if (post) { cur.compactions = { ...cur.compactions, lastPostTokens: post }; cur.awaitingPost = false }
      }
    }
  }
}

/** Where a followed file is: bytes consumed (always at a line boundary) and whether a line longer than a slice is being skipped. */
interface Follow { offset: number; skipping?: boolean }

interface SliceHandler {
  /** The file shrank or was replaced: forget what was read of it (the position is set back to 0 by the reader). */
  reset(): void
  /** The complete lines of `buf[0, end)`; `base` is the file offset of `buf[0]`. */
  lines(buf: Buffer, end: number, base: number): void
  /** The first bytes of a line longer than a whole slice, before it is skipped. */
  head?(head: string): void
}

/**
 * One bounded slice of a followed file: at most `want` bytes from `pos.offset`; the complete lines go to the handler and the
 * position moves to the last line boundary. A line longer than the slice shows only its head and is skipped to its end; a last
 * line still being written is read whole next time. `done` false: the file has more past this slice.
 */
function readSlice(path: string, pos: Follow, want: number, h: SliceHandler): { bytes: number; done: boolean } {
  let fd: number
  try { fd = openSync(path, 'r') } catch { return { bytes: 0, done: true } } // not written yet: nothing to scan
  try {
    const size = fstatSync(fd).size
    if (size < pos.offset) { h.reset(); pos.offset = 0; pos.skipping = false } // truncated or replaced
    const left = size - pos.offset
    const len = Math.min(want, left)
    if (len <= 0) return { bytes: 0, done: true }
    const capped = len < left
    const buf = Buffer.allocUnsafe(len)
    const n = readSync(fd, buf, 0, len, pos.offset)
    let from = 0
    if (pos.skipping) {
      const nl = buf.indexOf(NL)
      if (nl < 0 || nl >= n) from = n
      else { from = nl + 1; pos.skipping = false }
    }
    const lastNl = n > 0 ? buf.lastIndexOf(NL, n - 1) : -1
    let consumed = from
    if (lastNl >= from) { h.lines(buf.subarray(from), lastNl - from, pos.offset + from); consumed = lastNl + 1 }
    if (consumed === 0 && capped && n > 0) {
      // No line ends in a full slice: a line longer than the slice. Its head is all a reader may need of it.
      h.head?.(buf.toString('utf8', 0, Math.min(n, 512)))
      consumed = n
      pos.skipping = true
    }
    pos.offset += consumed
    return { bytes: n, done: !capped || n === 0 }
  } finally {
    closeSync(fd)
  }
}

/** One slice of Claude: the summary (whole, it is small), then at most the rest of the budget of the transcript, from the cursor. */
function readClaude(slotId: string, home: string, cursor: ContextCursor | null, budgetBytes: number): ContextReadReply {
  const { summary, bytes: summaryBytes } = readSummary(home, slotId)
  const path = summary?.transcript_path || undefined
  const cur: ContextCursor = cursor && cursor.engine === 'claude' && cursor.path === path ? { ...cursor } : fresh('claude', path)
  let bytes = summaryBytes
  let done = true
  if (path) {
    const r = readSlice(path, cur, Math.max(MIN_SLICE, budgetBytes - summaryBytes), {
      reset: () => { Object.assign(cur, fresh('claude', path)); delete cur.awaitingPost; delete cur.model },
      lines: (buf, end) => scanClaudeLines(buf, end, cur),
    })
    bytes += r.bytes
    done = r.done
  }
  const gauge: ContextGauge = claudeGauge(slotId, summary, cur.compactions, cur.model)
  return { gauge, cursor: cur, done, bytes, ...extrasReply(claudeExtras(summary)) }
}

const validSlot = (slotId: string): boolean => !!slotId && !/[\\/]|\.\./.test(slotId)

/**
 * One slice of Codex. The session is the last `start` of the slot's events file (followed from `eventsOffset`); its rollout is
 * looked up once per session (the path travels in the cursor) and followed from `offset`. A new session starts the scan over.
 */
function readCodex(slotId: string, home: string, cursor: ContextCursor | null, budgetBytes: number): ContextReadReply {
  let cur: ContextCursor = cursor && cursor.engine === 'codex' ? { ...cursor } : fresh('codex')
  let bytes = 0
  let done = true
  if (validSlot(slotId)) {
    const events: Follow = { offset: cur.eventsOffset ?? 0 }
    let session: string | undefined
    const ev = readSlice(slotEventsPath(home, slotId), events, budgetBytes, {
      reset: () => { session = undefined; cur = { ...fresh('codex') } },
      lines: (buf, end) => { const s = lastStartSession(buf, end); if (s) session = s },
    })
    bytes += ev.bytes
    if (session !== undefined && session !== cur.sessionId) cur = { ...fresh('codex'), sessionId: session }
    cur.eventsOffset = events.offset
    done = ev.done
    if (done && cur.sessionId && !cur.path) {
      const path = findCodexRollout(cur.sessionId, codexHome())
      if (path) cur.path = path
    }
    if (done && cur.path) {
      const keep = { sessionId: cur.sessionId, eventsOffset: cur.eventsOffset, path: cur.path }
      const r = readSlice(cur.path, cur, Math.max(MIN_SLICE, budgetBytes - bytes), {
        reset: () => { for (const k of Object.keys(cur)) delete (cur as unknown as Record<string, unknown>)[k]; Object.assign(cur, fresh('codex', keep.path), keep) },
        lines: (buf, end) => scanCodexRolloutLines(buf, end, cur),
        head: (head) => { noteCodexLineHead(head, cur) },
      })
      bytes += r.bytes
      done = r.done
    }
  }
  return { gauge: codexGauge(slotId, cur.usage, cur.compactions, cur.model, cur.sessionId), cursor: cur, done, bytes, ...extrasReply(cur.effort ? { effort: cur.effort } : {}) }
}

const KIND = Buffer.from('"kind":"')
const SOUL_KINDS = new Set(['start', 'context', 'context-state'])
const LEVELS = new Set(['normal', 'warning', 'error'])
const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)
const fin = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

/**
 * Applies the complete lines of a soul/hands events file to the cursor: a `start` of another session forgets the state; the
 * last `context-state` and the last `context` of the session are kept, reduced to the numbers the gauge uses. Only lines of
 * those three kinds are parsed (the kind is found by a byte search, it sits at the head of every line).
 */
export function scanSoulLines(data: Buffer, end: number, cur: ContextCursor, base?: number): void {
  let start = 0
  while (start < end) {
    let stop = data.indexOf(NL, start)
    if (stop < 0 || stop > end) stop = end
    const k = data.indexOf(KIND, start)
    const line = [start, stop] as const
    start = stop + 1
    if (k < 0 || k >= line[1]) continue
    const q = data.indexOf(34, k + KIND.length)
    if (q < 0 || q >= line[1]) continue
    const kind = data.toString('utf8', k + KIND.length, q)
    if (!SOUL_KINDS.has(kind)) continue
    let o: any
    try { o = JSON.parse(data.toString('utf8', line[0], line[1])) } catch { continue }
    if (!isObj(o) || o.kind !== kind || typeof o.sessionId !== 'string') continue
    if (kind === 'start') {
      if (o.sessionId !== cur.sessionId) { cur.sessionId = o.sessionId; delete cur.state; delete cur.turn; delete cur.turnLine }
      continue
    }
    if (cur.sessionId !== undefined && o.sessionId !== cur.sessionId) continue
    const ts = iso(o.ts)
    if (kind === 'context-state') {
      const st: SoulStateSnap = { sessionId: o.sessionId }
      if (ts) st.ts = ts
      const used = fin(o.usedTokens); if (used !== undefined) st.usedTokens = used
      const win = fin(o.windowTokens); if (win !== undefined) st.windowTokens = win
      const left = fin(o.percentLeft); if (left !== undefined) st.percentLeft = left
      if (typeof o.level === 'string' && LEVELS.has(o.level)) st.level = o.level as SoulStateSnap['level']
      if (typeof o.autoCompact === 'boolean') st.autoCompact = o.autoCompact
      const buffer = fin(o.autoCompactBufferTokens); if (buffer !== undefined) st.bufferTokens = buffer
      if (o.compacting === true) st.compacting = true
      if (isObj(o.compactions)) {
        const c: ContextCompactions = { count: Math.floor(fin(o.compactions.count) ?? 0) }
        const lastAt = iso(o.compactions.lastAt); if (lastAt) c.lastAt = lastAt
        if (o.compactions.sinceStart === true) c.sinceStart = true
        st.compactions = c
      }
      cur.state = st
    } else if (isObj(o.context)) {
      const c = o.context
      const t: SoulTurnSnap = { sessionId: o.sessionId }
      if (ts) t.ts = ts
      if (typeof c.model === 'string' && c.model) t.model = c.model
      const total = fin(c.totalTokens); if (total !== undefined) t.totalTokens = total
      const max = fin(c.maxTokens); if (max) t.maxTokens = max
      const pct = fin(c.percentage); if (pct !== undefined) t.percentage = pct
      const thr = fin(c.autoCompactThreshold); if (thr) t.autoCompactThreshold = thr
      if (typeof c.credits === 'number' && Number.isFinite(c.credits)) t.credits = c.credits
      cur.turn = t
      if (base !== undefined) cur.turnLine = { offset: base + line[0], length: line[1] - line[0] }
    }
  }
}

/** One slice of a soul or hands slot: its events file (<home>/slots/<id>.jsonl), followed from the cursor. */
const readSoulEvents = (engine: 'soul' | 'hands') => (slotId: string, home: string, cursor: ContextCursor | null, budgetBytes: number): ContextReadReply => {
  if (!validSlot(slotId)) return { gauge: soulGauge(slotId, engine, undefined, undefined), cursor: fresh(engine), done: true, bytes: 0 }
  const path = slotEventsPath(home, slotId)
  const cur: ContextCursor = cursor && cursor.engine === engine && cursor.path === path ? { ...cursor } : fresh(engine, path)
  const r = readSlice(path, cur, budgetBytes, {
    reset: () => { delete cur.sessionId; delete cur.state; delete cur.turn; delete cur.turnLine },
    lines: (buf, end, base) => scanSoulLines(buf, end, cur, base),
  })
  return { gauge: soulGauge(slotId, engine, cur.state, cur.turn), cursor: cur, done: r.done, bytes: r.bytes, ...extrasReply(cur.turn?.credits !== undefined ? { credits: cur.turn.credits } : {}) }
}

type Reader = (slotId: string, home: string, cursor: ContextCursor | null, budgetBytes: number) => ContextReadReply
const readers: Record<string, Reader> = { claude: readClaude, codex: readCodex, soul: readSoulEvents('soul'), hands: readSoulEvents('hands') }

const extrasReply = (x: ContextExtras): { extras?: ContextExtras } => (Object.keys(x).length ? { extras: x } : {})

/** Claude's pad extras: the statusline's display name, effort, session cost and the long-context flag. */
function claudeExtras(s: LiveSummary | undefined): ContextExtras {
  const x: ContextExtras = {}
  if (!s) return x
  const name = typeof s.model?.display_name === 'string' ? s.model.display_name : ''
  if (name) x.modelName = name
  const effort = typeof s.effort?.level === 'string' ? s.effort.level : ''
  if (effort) x.effort = effort
  const cost = s.cost?.total_cost_usd
  if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) x.costUsd = cost
  if (s.exceeds_200k_tokens === true) x.exceeds200k = true
  return x
}

/** The longest `context` line a composition read accepts (a pathological line is refused, not read). */
export const MAX_COMPOSITION_LINE = 4 * 1024 * 1024

/**
 * The composition of a soul or hands slot: exactly the bytes of its last `context` line (the position the read left in the
 * cursor), parsed and reduced. undefined when the line moved (file replaced), is not a `context` line or is too long.
 */
function readComposition(engine: string, slotId: string, home: string, line: { offset: number; length: number }): ContextComposition | undefined {
  if ((engine !== 'soul' && engine !== 'hands') || !validSlot(slotId)) return undefined
  if (!(line.length > 0 && line.length <= MAX_COMPOSITION_LINE && line.offset >= 0)) return undefined
  let fd: number
  try { fd = openSync(slotEventsPath(home, slotId), 'r') } catch { return undefined }
  let text: string
  try {
    const buf = Buffer.allocUnsafe(line.length)
    const n = readSync(fd, buf, 0, line.length, line.offset)
    text = buf.toString('utf8', 0, n)
  } finally {
    closeSync(fd)
  }
  let o: any
  try { o = JSON.parse(text) } catch { return undefined }
  if (!isObj(o) || o.kind !== 'context' || typeof o.sessionId !== 'string') return undefined
  const at = typeof o.ts === 'string' && Number.isFinite(Date.parse(o.ts)) ? Date.parse(o.ts) : 0
  const c = engine === 'soul' ? parseSoulContext(o.context, o.sessionId, at) : parseHandsContext(o.context, o.sessionId, at)
  return c ? compositionOf(c) : undefined
}

export const contextOps = {
  contextRead: (engine: string, slotId: string, home: string, cursor: ContextCursor | null, budgetBytes: number): ContextReadReply => {
    const read = readers[engine]
    if (!read) throw Object.assign(new Error(`context: engine without reader: ${engine}`), { code: 'unsupported' })
    return read(slotId, home, cursor, budgetBytes)
  },
  contextComposition: (engine: string, slotId: string, home: string, line: { offset: number; length: number }): ContextComposition | null =>
    readComposition(engine, slotId, home, line) ?? null,
}
