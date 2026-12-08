// The context lane's readers of codex, soul and hands (src/exec/ops-context.ts, M4), their rulers (src/context/gauge.ts) and the
// service driving them by event (src/daemon/context-service.ts): the same gauge shape as Claude for every engine, read from
// fixtures. soul/hands prefer the last `context-state` line (live) and fall back on the old `context` line (last-turn); codex
// resolves the session from the slot's events file, follows its rollout and counts its `compacted` items.
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { codexGauge, codexLeftPercent, soulGauge, type ContextCursor, type ContextReadReply } from '../../src/context/gauge.ts'
import { contextOps } from '../../src/exec/ops-context.ts'
import { ContextService } from '../../src/daemon/context-service.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const dirs: string[] = []
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d }
const home = (): string => { const d = tmp('ctx-eng-'); mkdirSync(join(d, 'slots')); return d }
const events = (h: string, slot: string): string => join(h, 'slots', `${slot}.jsonl`)
const line = (o: Record<string, unknown>): string => JSON.stringify(o) + '\n'

/** Reads a slot to the end (slice after slice), as the service does. */
function readAll(engine: string, slot: string, h: string, cursor: ContextCursor | null = null, budget = 4 << 20): ContextReadReply {
  let r: ContextReadReply
  let cur = cursor
  let n = 0
  do { r = contextOps.contextRead(engine, slot, h, cur, budget); cur = r.cursor; assert.ok(++n < 1000) } while (!r.done)
  return r
}

// ---------- soul / hands ----------

const start = (agent: string, sessionId: string, ts = '2026-12-08T10:00:00.000Z'): string => line({ v: 1, ts, slotId: 'a65fa500', agent, kind: 'start', sessionId, source: 'new', cwd: 'C:/w' })
const ctxTurn = (agent: string, sessionId: string, ts: string, total: number, extra: Record<string, unknown> = {}): string =>
  line({ v: 1, ts, slotId: 'a65fa500', agent, kind: 'context', sessionId, source: 'turn', context: { model: 'soul-pro', totalTokens: total, maxTokens: 1_000_000, percentage: total / 10_000, autoCompactThreshold: 800_000, categories: [{ name: 'Messages', tokens: total }], ...extra } })
const ctxState = (agent: string, sessionId: string, ts: string, fields: Record<string, unknown>): string =>
  line({ v: 1, ts, slotId: 'a65fa500', agent, kind: 'context-state', sessionId, cwd: 'C:/w', ...fields })
const M3_STATE = { usedTokens: 73_790, windowTokens: 1_000_000, percentLeft: 93, level: 'normal', autoCompact: true, autoCompactBufferTokens: 750_000, compacting: false, compactions: { count: 0, lastAt: null, sinceStart: true } }

for (const agent of ['soul', 'hands'] as const) {
  describe(`contextRead ${agent}`, () => {
    test('the last context-state is live, with the ruler, the threshold, level and compactions; the model comes from the last context', () => {
      const h = home()
      writeFileSync(events(h, 'a65fa500'), start(agent, 'S1') + ctxTurn(agent, 'S1', '2026-12-08T10:01:00.000Z', 60_000) + ctxState(agent, 'S1', '2026-12-08T10:02:00.000Z', M3_STATE))
      const r = readAll(agent, 'a65fa500', h)
      assert.deepEqual(r.gauge, {
        slotId: 'a65fa500', engine: agent, model: 'soul-pro', freshness: 'live', source: 'events:context-state', rev: 0,
        usedTokens: 73_790, windowTokens: 1_000_000, usedPercent: 7.4, leftPercent: 92.6,
        engineReported: { leftPercent: 93 },
        autoCompact: { enabled: true, thresholdTokens: 250_000, thresholdPercent: 25, untilPercent: 17.6 },
        level: 'normal', compactions: { count: 0, sinceStart: true }, sessionId: 'S1', measuredAt: '2026-12-08T10:02:00.000Z',
      })
    })

    test('without context-state it falls back on the old context line: last-turn, source events:context', () => {
      const h = home()
      writeFileSync(events(h, 'a65fa500'), start(agent, 'S1') + ctxTurn(agent, 'S1', '2026-12-08T10:01:00.000Z', 60_000))
      const g = readAll(agent, 'a65fa500', h).gauge
      assert.equal(g.freshness, 'last-turn')
      assert.equal(g.source, 'events:context')
      assert.equal(g.usedTokens, 60_000)
      assert.equal(g.usedPercent, 6)
      assert.deepEqual(g.engineReported, { usedPercent: 6 })
      assert.deepEqual(g.autoCompact, { enabled: true, thresholdTokens: 800_000, thresholdPercent: 80, untilPercent: 74 })
      assert.equal(g.measuredAt, '2026-12-08T10:01:00.000Z')
    })

    test('a context-state without tokens (old server): window from the last context, used from the percent left', () => {
      const h = home()
      const { usedTokens: _u, windowTokens: _w, autoCompactBufferTokens: _b, ...noTokens } = M3_STATE
      writeFileSync(events(h, 'a65fa500'), start(agent, 'S1') + ctxTurn(agent, 'S1', '2026-12-08T10:01:00.000Z', 60_000) + ctxState(agent, 'S1', '2026-12-08T10:02:00.000Z', { ...noTokens, percentLeft: 90 }))
      const g = readAll(agent, 'a65fa500', h).gauge
      assert.equal(g.freshness, 'live')
      assert.equal(g.windowTokens, 1_000_000)
      assert.equal(g.usedTokens, 100_000)
      assert.equal(g.usedPercent, 10)
      assert.deepEqual(g.autoCompact, { enabled: true }, 'no buffer: no threshold')
    })

    test('appends are followed from the cursor; compactions and compacting come from the state; a new session forgets the old', () => {
      const h = home()
      const f = events(h, 'a65fa500')
      writeFileSync(f, start(agent, 'S1') + ctxState(agent, 'S1', '2026-12-08T10:02:00.000Z', M3_STATE))
      const r1 = readAll(agent, 'a65fa500', h)
      appendFileSync(f, ctxState(agent, 'S1', '2026-12-08T10:05:00.000Z', { ...M3_STATE, usedTokens: 20_000, percentLeft: 98, compacting: true, compactions: { count: 1, lastAt: '2026-12-08T10:04:00.000Z', sinceStart: true } }))
      const r2 = readAll(agent, 'a65fa500', h, r1.cursor)
      assert.ok(r2.bytes < 1_000, `only the appended line is read (${r2.bytes})`)
      assert.equal(r2.gauge.usedTokens, 20_000)
      assert.equal(r2.gauge.compacting, true)
      assert.deepEqual(r2.gauge.compactions, { count: 1, lastAt: '2026-12-08T10:04:00.000Z', sinceStart: true })
      appendFileSync(f, start(agent, 'S2', '2026-12-08T11:00:00.000Z') + ctxState(agent, 'S1', '2026-12-08T11:01:00.000Z', M3_STATE))
      const r3 = readAll(agent, 'a65fa500', h, r2.cursor)
      assert.equal(r3.gauge.freshness, 'unknown', 'a line of the old session after the switch does not count')
      assert.equal(r3.gauge.usedTokens, undefined)
    })

    test('no events file: unknown; a file smaller than the cursor is read again from the start', () => {
      const h = home()
      const r0 = readAll(agent, 'a65fa500', h)
      assert.equal(r0.gauge.freshness, 'unknown')
      const f = events(h, 'a65fa500')
      writeFileSync(f, start(agent, 'S1') + ctxTurn(agent, 'S1', '2026-12-08T10:01:00.000Z', 60_000) + ctxTurn(agent, 'S1', '2026-12-08T10:03:00.000Z', 70_000))
      const r1 = readAll(agent, 'a65fa500', h, r0.cursor)
      assert.equal(r1.gauge.usedTokens, 70_000)
      writeFileSync(f, start(agent, 'S9') + ctxState(agent, 'S9', '2026-12-08T12:00:00.000Z', M3_STATE))
      const r2 = readAll(agent, 'a65fa500', h, r1.cursor)
      assert.equal(r2.gauge.sessionId, 'S9')
      assert.equal(r2.gauge.freshness, 'live')
    })
  })
}

test('soulGauge with nothing is unknown, sourced from the state line', () => {
  assert.deepEqual(soulGauge('x', 'soul', undefined, undefined), { slotId: 'x', engine: 'soul', freshness: 'unknown', source: 'events:context-state', rev: 0 })
})

// ---------- codex ----------

const SID = '01a20ff5-7935-7f43-99bd-7f97e732688e'
let codexHomeDir = ''
let savedCodexHome: string | undefined
before(() => { savedCodexHome = process.env.CODEX_HOME; codexHomeDir = tmp('ctx-codex-'); process.env.CODEX_HOME = codexHomeDir })
after(() => { if (savedCodexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = savedCodexHome })

let ordinal = 0
const rl = (ts: string, type: string, payload: Record<string, unknown>): string => JSON.stringify({ timestamp: ts, ordinal: ordinal++, type, payload }) + '\n'
const meta = (sid: string): string => rl('2026-11-24T23:47:56.065Z', 'session_meta', { session_id: sid, id: sid, cwd: 'C:/w', cli_version: '0.169.0', base_instructions: { text: 'x'.repeat(5_000) } })
const turnCtx = (model: string): string => rl('2026-11-24T23:48:00.000Z', 'turn_context', { cwd: 'C:/w', model, effort: 'high', developer_instructions: 'y'.repeat(2_000) })
const tokens = (ts: string, total: number, win = 258_400): string =>
  rl(ts, 'event_msg', { type: 'token_count', info: { total_token_usage: { total_tokens: total * 3 }, last_token_usage: { input_tokens: total - 20, cached_input_tokens: total - 400, output_tokens: 20, total_tokens: total }, model_context_window: win }, rate_limits: null })
const item = (n: number): string => rl('2026-11-24T23:49:00.000Z', 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'z'.repeat(n) }] })
const compacted = (ts: string, historyBytes: number): string => rl(ts, 'compacted', { message: 'resumo', replacement_history: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'h'.repeat(historyBytes) }] }] })
const rolloutPath = (sid: string): string => {
  const d = join(codexHomeDir, 'sessions', '2026', '11', '24')
  mkdirSync(d, { recursive: true })
  return join(d, `rollout-2026-11-24T20-47-55-${sid}.jsonl`)
}
const codexStart = (sid: string): string => line({ v: 1, ts: '2026-11-24T23:47:55.000Z', slotId: 'c0dec0de', agent: 'codex', kind: 'start', sessionId: sid, source: 'new', cwd: 'C:/w' })

describe('contextRead codex', () => {
  test('session from the events file, rollout found under CODEX_HOME: model, last usage, the footer figure apart', () => {
    const h = home()
    writeFileSync(events(h, 'c0dec0de'), codexStart(SID))
    writeFileSync(rolloutPath(SID), meta(SID) + turnCtx('gpt-5.5-codex') + item(3_000) + tokens('2026-11-24T23:50:00.000Z', 26_604) + item(1_000) + tokens('2026-11-24T23:51:00.000Z', 58_171))
    const r = readAll('codex', 'c0dec0de', h)
    assert.deepEqual(r.gauge, {
      slotId: 'c0dec0de', engine: 'codex', model: 'gpt-5.5-codex', sessionId: SID, freshness: 'last-response', source: 'rollout', rev: 0,
      usedTokens: 58_171, windowTokens: 258_400, usedPercent: 22.5, leftPercent: 77.5,
      engineReported: { leftPercent: 81 }, measuredAt: '2026-11-24T23:51:00.000Z',
    })
  })

  test('compacted items count, with the usage before as pre tokens and the first after as post; a compacted line larger than a slice still counts', () => {
    const h = home()
    const sid = '01a21059-dc4b-72d0-875c-869d237d4b43'
    writeFileSync(events(h, 'c0dec0de'), codexStart(sid))
    const p = rolloutPath(sid)
    writeFileSync(p, meta(sid) + turnCtx('gpt-5.5') + tokens('2026-11-24T23:50:00.000Z', 200_000) + compacted('2026-11-24T23:52:00.000Z', 1_000) + tokens('2026-11-24T23:53:00.000Z', 30_000))
    const r1 = readAll('codex', 'c0dec0de', h)
    assert.deepEqual(r1.gauge.compactions, { count: 1, lastAt: '2026-11-24T23:52:00.000Z', lastPreTokens: 200_000, lastPostTokens: 30_000 })
    appendFileSync(p, tokens('2026-11-24T23:54:00.000Z', 210_000) + compacted('2026-11-24T23:55:00.000Z', 300_000) + tokens('2026-11-24T23:56:00.000Z', 25_000))
    const budget = 100 * 1024
    let cur: ContextCursor | null = r1.cursor
    let r: ContextReadReply
    let slices = 0
    do { r = contextOps.contextRead('codex', 'c0dec0de', h, cur, budget); cur = r.cursor; slices++; assert.ok(r.bytes <= budget + 64 * 1024) } while (!r.done)
    assert.ok(slices >= 3, `the long line spans slices (${slices})`)
    assert.deepEqual(r.gauge.compactions, { count: 2, lastAt: '2026-11-24T23:55:00.000Z', lastPreTokens: 210_000, lastPostTokens: 25_000 })
    assert.equal(r.gauge.usedTokens, 25_000)
  })

  test('a new start in the events file switches to the other rollout and starts over; no rollout yet is unknown with the session', () => {
    const h = home()
    const a = '01a21252-cf86-7143-89ba-38d3010d339e'
    const b = '01a2143b-a77d-7cd1-9d72-505b73af4a84'
    const f = events(h, 'c0dec0de')
    writeFileSync(f, codexStart(a))
    writeFileSync(rolloutPath(a), meta(a) + tokens('2026-11-24T23:50:00.000Z', 100_000) + compacted('2026-11-24T23:51:00.000Z', 10) + tokens('2026-11-24T23:52:00.000Z', 20_000))
    const r1 = readAll('codex', 'c0dec0de', h)
    assert.equal(r1.gauge.compactions?.count, 1)
    appendFileSync(f, codexStart(b))
    const r2 = readAll('codex', 'c0dec0de', h, r1.cursor)
    assert.equal(r2.gauge.freshness, 'unknown')
    assert.equal(r2.gauge.sessionId, b)
    assert.equal(r2.gauge.compactions, undefined)
    writeFileSync(rolloutPath(b), meta(b) + tokens('2026-11-24T23:59:00.000Z', 12_000))
    const r3 = readAll('codex', 'c0dec0de', h, r2.cursor)
    assert.equal(r3.gauge.usedTokens, 12_000)
    assert.equal(r3.gauge.freshness, 'last-response')
  })

  test('the footer figure follows Codex (baseline off both sides); a gap over 5 points is a discrepancy', () => {
    assert.equal(codexLeftPercent(12_000, 258_400), 100)
    assert.equal(codexLeftPercent(258_400, 258_400), 0)
    const low = codexGauge('c', { usedTokens: 20_000, windowTokens: 100_000, at: '2026-11-24T23:50:00.000Z' }, undefined, 'm', 's')
    assert.equal(low.usedPercent, 20)
    assert.deepEqual(low.engineReported, { leftPercent: 91 })
    assert.equal(low.discrepancy, true)
    assert.equal(codexGauge('c', undefined, undefined, undefined, undefined).freshness, 'unknown')
  })
})

// ---------- the service, by event ----------

describe('context service drives the new engines by event', () => {
  const st = (slotId: string, kind: string, extra: Partial<SlotState> = {}): SlotState => ({ slotId, kind, cwd: '.', status: 'running', ...extra } as SlotState)
  const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)) }

  test('soul goes from last-turn to live at the end of the turn that wrote the state line; codex and hands are read too', async () => {
    const h = home()
    writeFileSync(events(h, 'a65fa500'), start('soul', 'S1') + ctxTurn('soul', 'S1', '2026-12-08T10:01:00.000Z', 60_000))
    writeFileSync(events(h, 'b0b0b0b0'), start('hands', 'H1') + ctxState('hands', 'H1', '2026-12-08T10:02:00.000Z', M3_STATE))
    writeFileSync(events(h, 'c0dec0de'), codexStart(SID))
    writeFileSync(rolloutPath(SID), meta(SID) + tokens('2026-11-24T23:50:00.000Z', 26_604))
    const svc = new ContextService({ exec: { run: async (_op, args) => contextOps.contextRead(...args) }, home: h, minIntervalMs: 0, staleMs: 60_000 })
    for (const [id, kind] of [['a65fa500', 'soul'], ['b0b0b0b0', 'hands'], ['c0dec0de', 'codex']] as const) svc.noteSlot('spawned', st(id, kind))
    await flush()
    assert.equal(svc.get('a65fa500')!.freshness, 'last-turn')
    assert.equal(svc.get('b0b0b0b0')!.freshness, 'live')
    assert.equal(svc.get('c0dec0de')!.usedTokens, 26_604)
    const reads = svc.stats().reads
    appendFileSync(events(h, 'a65fa500'), ctxState('soul', 'S1', '2026-12-08T10:03:00.000Z', M3_STATE))
    svc.noteState(st('a65fa500', 'soul', { turn: 'busy' }))
    await flush()
    assert.equal(svc.stats().reads, reads, 'a turn starting reads nothing')
    svc.noteState(st('a65fa500', 'soul'))
    await flush()
    const g = svc.get('a65fa500')!
    assert.equal(g.freshness, 'live')
    assert.equal(g.source, 'events:context-state')
    assert.equal(g.usedTokens, 73_790)
    assert.equal(svc.stats().reads, reads + 1, 'one read for one end of turn')
    svc.dispose()
  })
})
