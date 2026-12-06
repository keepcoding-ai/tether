// The one ruler (src/context/gauge.ts) and the Claude read of the context lane (src/exec/ops-context.ts): the numbers, the
// engine's figure kept apart, the compactions found in the transcript, and the sliced read whose cursor travels in and out.
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { claudeGauge, ruler, type ContextCursor } from '../../src/context/gauge.ts'
import { contextOps } from '../../src/exec/ops-context.ts'

const dirs: string[] = []
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const home = (): string => { const d = mkdtempSync(join(tmpdir(), 'ctx-gauge-')); dirs.push(d); mkdirSync(join(d, 'context')); return d }

const summary = (transcript: string, extra: Record<string, unknown> = {}) => ({
  session_id: 'sess-1', transcript_path: transcript, at: '2026-12-06T10:00:00.000Z', model: { id: 'claude-opus-4-1', display_name: 'Opus' },
  context_window: { context_window_size: 200_000, used_percentage: 24, remaining_percentage: 76, current_usage: { input_tokens: 800, cache_creation_input_tokens: 6_000, cache_read_input_tokens: 40_000 } },
  ...extra,
})
const assistant = (id: string, ctx: number, model = 'claude-opus-4-1'): string =>
  JSON.stringify({ type: 'assistant', timestamp: '2026-12-06T09:00:00.000Z', message: { id, model, usage: { input_tokens: 10, cache_read_input_tokens: ctx - 10, output_tokens: 5 } } }) + '\n'
const boundary = (ts: string, pre: number): string => JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: ts, compactMetadata: { trigger: 'manual', preTokens: pre } }) + '\n'
const filler = (n: number): string => JSON.stringify({ type: 'user', message: { content: 'x'.repeat(n) } }) + '\n'

describe('ruler', () => {
  test('used over the whole window, one decimal, left is the rest', () => {
    assert.deepEqual(ruler(46_800, 200_000), { usedPercent: 23.4, leftPercent: 76.6 })
    assert.equal(ruler(undefined, 200_000), undefined)
    assert.equal(ruler(10, 0), undefined)
  })

  test('Claude: tokens from current_usage, the engine figure apart, discrepancy past 5 points', () => {
    const g = claudeGauge('s1', summary('t'), undefined)
    assert.equal(g.usedTokens, 46_800)
    assert.equal(g.windowTokens, 200_000)
    assert.equal(g.usedPercent, 23.4)
    assert.deepEqual(g.engineReported, { usedPercent: 24, leftPercent: 76 })
    assert.equal(g.discrepancy, undefined)
    assert.equal(g.freshness, 'last-response')
    assert.equal(g.source, 'statusline')
    assert.equal(g.measuredAt, '2026-12-06T10:00:00.000Z')
    assert.equal(g.autoCompact, undefined, 'P4: no threshold for Claude')
    const far = claudeGauge('s1', summary('t', { context_window: { context_window_size: 1_000_000, used_percentage: 59, current_usage: { input_tokens: 240_000 } } }), undefined)
    assert.equal(far.usedPercent, 24)
    assert.equal(far.discrepancy, true)
  })

  test('Claude without current_usage falls back on the engine percentage; without summary is unknown', () => {
    const g = claudeGauge('s1', summary('t', { context_window: { context_window_size: 200_000, used_percentage: 10 } }), undefined)
    assert.equal(g.usedTokens, 20_000)
    assert.equal(g.usedPercent, 10)
    const u = claudeGauge('s1', undefined, undefined)
    assert.equal(u.freshness, 'unknown')
    assert.equal(u.usedTokens, undefined)
  })
})

describe('contextRead claude', () => {
  test('counts the compactions of the transcript with pre and post tokens, and follows appends from the cursor', () => {
    const h = home()
    const t = join(h, 't.jsonl')
    writeFileSync(t, assistant('m1', 90_000) + boundary('2026-12-06T09:30:00.000Z', 150_000) + assistant('m2', 20_000))
    writeFileSync(join(h, 'context', 's1.json'), JSON.stringify(summary(t)))
    const r1 = contextOps.contextRead('claude', 's1', h, null, 4 << 20)
    assert.equal(r1.done, true)
    assert.deepEqual(r1.gauge.compactions, { count: 1, lastAt: '2026-12-06T09:30:00.000Z', lastPreTokens: 150_000, lastPostTokens: 20_000 })
    appendFileSync(t, boundary('2026-12-06T09:50:00.000Z', 120_000))
    const r2 = contextOps.contextRead('claude', 's1', h, r1.cursor, 4 << 20)
    assert.equal(r2.gauge.compactions?.count, 2)
    assert.equal(r2.gauge.compactions?.lastPostTokens, undefined, 'no usage after the second compaction yet')
    assert.ok(r2.bytes < 2_000, `only the appended bytes and the summary are read (${r2.bytes})`)
  })

  test('a transcript larger than the budget is read in slices, none over the budget, and ends with the same count', () => {
    const h = home()
    const t = join(h, 't.jsonl')
    let text = ''
    for (let i = 0; i < 40; i++) text += filler(20_000) + (i % 10 === 5 ? boundary(`2026-12-06T09:${String(i).padStart(2, '0')}:00.000Z`, 100_000 + i) : '')
    text += assistant('last', 30_000)
    writeFileSync(t, text)
    writeFileSync(join(h, 'context', 's1.json'), JSON.stringify(summary(t)))
    const budget = 128 * 1024
    let cur: ContextCursor | null = null
    let slices = 0
    for (;;) {
      const r = contextOps.contextRead('claude', 's1', h, cur, budget)
      slices++
      assert.ok(r.bytes <= budget, `slice ${slices} read ${r.bytes}`)
      cur = r.cursor
      if (r.done) { assert.equal(r.gauge.compactions?.count, 4); assert.equal(r.gauge.compactions?.lastPreTokens, 100_035); break }
      assert.ok(slices < 100)
    }
    assert.ok(slices >= 6, `several slices (${slices})`)
  })

  test('a line longer than a slice is skipped, and a last line still being written waits', () => {
    const h = home()
    const t = join(h, 't.jsonl')
    writeFileSync(t, filler(300_000) + boundary('2026-12-06T09:00:00.000Z', 5) + '{"type":"assist')
    writeFileSync(join(h, 'context', 's1.json'), JSON.stringify(summary(t)))
    let cur: ContextCursor | null = null
    let r
    do { r = contextOps.contextRead('claude', 's1', h, cur, 100 * 1024); cur = r.cursor } while (!r.done)
    assert.equal(r.gauge.compactions?.count, 1)
    assert.equal(cur.skipping, false)
    appendFileSync(t, 'ant"}\n' + boundary('2026-12-06T09:10:00.000Z', 6))
    r = contextOps.contextRead('claude', 's1', h, cur, 100 * 1024)
    assert.equal(r.gauge.compactions?.count, 2)
  })

  test('a new transcript path restarts the scan; an unknown engine is refused', () => {
    const h = home()
    const a = join(h, 'a.jsonl')
    const b = join(h, 'b.jsonl')
    writeFileSync(a, boundary('2026-12-06T09:00:00.000Z', 1))
    writeFileSync(b, assistant('x', 10))
    writeFileSync(join(h, 'context', 's1.json'), JSON.stringify(summary(a)))
    const r1 = contextOps.contextRead('claude', 's1', h, null, 1 << 20)
    assert.equal(r1.gauge.compactions?.count, 1)
    writeFileSync(join(h, 'context', 's1.json'), JSON.stringify(summary(b)))
    const r2 = contextOps.contextRead('claude', 's1', h, r1.cursor, 1 << 20)
    assert.equal(r2.gauge.compactions, undefined)
    assert.equal(r2.cursor.path, b)
    assert.throws(() => contextOps.contextRead('nope', 's1', h, null, 1), /without reader/)
  })
})
