// The context service's reads (lane `context`): one bounded slice per call, synchronous on purpose (exempt area of the sync
// ratchet; the coordinator never imports this file). The worker keeps no state: the cursor comes in the request and goes back
// in the reply. A new engine registers its reader in `readers`.
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { claudeGauge, type ContextCompactions, type ContextCursor, type ContextGauge, type ContextReadReply } from '../context/gauge.ts'
import type { LiveSummary } from '../context/live.ts'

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

/** One slice of Claude: the summary (whole, it is small), then at most the rest of the budget of the transcript, from the cursor. */
function readClaude(slotId: string, home: string, cursor: ContextCursor | null, budgetBytes: number): ContextReadReply {
  const { summary, bytes: summaryBytes } = readSummary(home, slotId)
  const path = summary?.transcript_path || undefined
  let cur: ContextCursor = cursor && cursor.engine === 'claude' && cursor.path === path ? { ...cursor } : fresh('claude', path)
  let bytes = summaryBytes
  let done = true
  if (path) {
    let fd: number | undefined
    try { fd = openSync(path, 'r') } catch { /* not written yet: nothing to scan */ }
    if (fd !== undefined) {
      try {
        const size = fstatSync(fd).size
        if (size < cur.offset) cur = fresh('claude', path) // truncated or replaced
        const left = size - cur.offset
        const want = Math.min(Math.max(MIN_SLICE, budgetBytes - summaryBytes), left)
        const capped = want < left
        if (want > 0) {
          const buf = Buffer.allocUnsafe(want)
          const n = readSync(fd, buf, 0, want, cur.offset)
          bytes += n
          let from = 0
          if (cur.skipping) {
            const nl = buf.indexOf(NL)
            if (nl < 0 || nl >= n) from = n
            else { from = nl + 1; cur.skipping = false }
          }
          const lastNl = buf.lastIndexOf(NL, n - 1)
          if (lastNl >= from) {
            scanClaudeLines(buf.subarray(from), lastNl - from, cur)
            cur.offset += lastNl + 1
          } else if (capped) {
            // No line ends in a full slice: a line longer than the slice (or more of one being skipped). Never a marker.
            cur.offset += n
            cur.skipping = true
          } // else: the file ends inside a line still being written; it is read whole next time
          done = !capped || n === 0
        }
      } finally {
        closeSync(fd)
      }
    }
  }
  const gauge: ContextGauge = claudeGauge(slotId, summary, cur.compactions, cur.model)
  return { gauge, cursor: cur, done, bytes }
}

type Reader = (slotId: string, home: string, cursor: ContextCursor | null, budgetBytes: number) => ContextReadReply
const readers: Record<string, Reader> = { claude: readClaude }

export const contextOps = {
  contextRead: (engine: string, slotId: string, home: string, cursor: ContextCursor | null, budgetBytes: number): ContextReadReply => {
    const read = readers[engine]
    if (!read) throw Object.assign(new Error(`context: engine without reader: ${engine}`), { code: 'unsupported' })
    return read(slotId, home, cursor, budgetBytes)
  },
}
