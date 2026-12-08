// The "Contexto" pad's header and composition from tetherd (proposta.md P10, marco 6): the context extension's daemon half
// (extensions/context/daemon.ts) answers from the same ContextService the tool `agents_context` reads, so on the same fixtures the
// pad shows the same `usedPercent` as the tool, for the four engines. The extras (model name, effort, cost, credits) and the
// soul/hands composition are read on the context lane (src/exec/ops-context.ts), the composition only when its line moved; a
// read that found the same numbers keeps the gauge's `rev`, and the pad gets `same` for it.
import assert from 'node:assert/strict'
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { contextOps } from '../../src/exec/ops-context.ts'
import { ContextService } from '../../src/daemon/context-service.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { headOf } from '../../extensions/context/daemon.ts'
import { headView, measuredInventory } from '../../extensions/context/rules.ts'
import type { HeadReply } from '../../extensions/context/wire.ts'
import { contextVerb } from '../../extensions/for-agents/daemon/verbs/context.ts'
import type { VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'

const FIXTURE = join(import.meta.dirname, '..', 'fixtures', 'soul', 'slot.events.jsonl')
const dirs: string[] = []
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d }
const line = (o: Record<string, unknown>): string => JSON.stringify(o) + '\n'
const flush = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)) }
const st = (slotId: string, kind: string): SlotState => ({ slotId, kind, cwd: '.', status: 'running' } as SlotState)

let codexHomeDir = ''
let savedCodexHome: string | undefined
before(() => { savedCodexHome = process.env.CODEX_HOME; codexHomeDir = tmp('ctx-pad-codex-'); process.env.CODEX_HOME = codexHomeDir })
after(() => { if (savedCodexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = savedCodexHome })

/** One tether home with a Claude, a Codex, a soul and a hands slot written as their engines write them. */
function fixtures(): string {
  const h = tmp('ctx-pad-')
  mkdirSync(join(h, 'slots'))
  mkdirSync(join(h, 'context'))
  // Claude: the statusline summary (the engine says 59%, the ruler 25%: a discrepancy) and a transcript.
  const transcript = join(h, 'cl.jsonl')
  writeFileSync(transcript, line({ type: 'assistant', message: { id: 'm1', model: 'claude-opus-4-1', usage: { input_tokens: 10, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 9_990, output_tokens: 9 } } }))
  writeFileSync(join(h, 'context', 'c1a0de00.json'), JSON.stringify({
    session_id: 'cs', transcript_path: transcript, at: '2026-12-08T10:00:00.000Z', model: { id: 'claude-opus-4-1', display_name: 'Opus 4.1' },
    effort: { level: 'high' }, cost: { total_cost_usd: 0.42 }, exceeds_200k_tokens: false,
    context_window: { context_window_size: 200_000, used_percentage: 59, remaining_percentage: 41, current_usage: { input_tokens: 10, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 9_990 } },
  }))
  // Codex: the slot's start and the session's rollout.
  const sid = '01a20ff5-7935-7f43-99bd-7f97e732688e'
  writeFileSync(join(h, 'slots', 'c0dec0de.jsonl'), line({ v: 1, ts: '2026-11-24T23:47:55.000Z', slotId: 'c0dec0de', agent: 'codex', kind: 'start', sessionId: sid, source: 'new', cwd: 'C:/w' }))
  const d = join(codexHomeDir, 'sessions', '2026', '11', '24')
  mkdirSync(d, { recursive: true })
  let n = 0
  const rl = (ts: string, type: string, payload: Record<string, unknown>): string => JSON.stringify({ timestamp: ts, ordinal: n++, type, payload }) + '\n'
  writeFileSync(join(d, `rollout-2026-11-24T20-47-55-${sid}.jsonl`),
    rl('2026-11-24T23:47:56.065Z', 'session_meta', { session_id: sid, id: sid, cwd: 'C:/w' }) +
    rl('2026-11-24T23:48:00.000Z', 'turn_context', { cwd: 'C:/w', model: 'gpt-5.5-codex', effort: 'high' }) +
    rl('2026-11-24T23:51:00.000Z', 'event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 58_000, output_tokens: 171, total_tokens: 58_171 }, model_context_window: 258_400 } }))
  // soul: the fixture of real shape (old session, then sess-a with two turns); hands: a context-state after a turn.
  copyFileSync(FIXTURE, join(h, 'slots', 's1.jsonl'))
  writeFileSync(join(h, 'slots', 'b0b0b0b0.jsonl'),
    line({ v: 1, ts: '2026-12-08T10:00:00.000Z', slotId: 'b0b0b0b0', agent: 'hands', kind: 'start', sessionId: 'H1', source: 'new', cwd: 'C:/w' }) +
    line({ v: 1, ts: '2026-12-08T10:01:00.000Z', slotId: 'b0b0b0b0', agent: 'hands', kind: 'context', sessionId: 'H1', source: 'turn', context: { model: 'hands-pro', totalTokens: 60_000, maxTokens: 1_000_000, percentage: 6, credits: 7, categories: [{ name: 'Messages', tokens: 60_000 }], memoryFiles: [], skills: [], agents: [], mcpTools: [] } }) +
    line({ v: 1, ts: '2026-12-08T10:02:00.000Z', slotId: 'b0b0b0b0', agent: 'hands', kind: 'context-state', sessionId: 'H1', usedTokens: 73_790, windowTokens: 1_000_000, percentLeft: 93, level: 'normal', autoCompact: true, autoCompactBufferTokens: 750_000 }))
  return h
}

const SLOTS = [['c1a0de00', 'claude'], ['c0dec0de', 'codex'], ['s1', 'soul'], ['b0b0b0b0', 'hands']] as const

function service(h: string, staleMs = 60_000): ContextService {
  const svc = new ContextService({
    exec: { run: async (_op, args) => contextOps.contextRead(...args) },
    compose: async (...a) => contextOps.contextComposition(...a),
    home: h, minIntervalMs: 0, staleMs,
  })
  for (const [id, kind] of SLOTS) svc.noteSlot('spawned', st(id, kind))
  return svc
}

const toolDeps = (svc: ContextService): VerbDeps => ({ api: { context: svc, slots: { get: () => undefined } } }) as unknown as VerbDeps
const caller = (slotId: string, kind: string) => ({ slotId, state: { slotId, kind }, via: 'mcp', proven: true }) as never
const full = (r: HeadReply): Extract<HeadReply, { context: unknown }> => { assert.ok(r.supported && r.same !== true, 'a full answer'); return r as Extract<HeadReply, { context: unknown }> }

describe('the pad and the tool on the same fixtures', () => {
  test('the same usedPercent for claude, codex, soul and hands', async () => {
    const svc = service(fixtures())
    await flush()
    const expected: Record<string, number> = { claude: 25, codex: 22.5, soul: 12, hands: 7.4 }
    for (const [id, kind] of SLOTS) {
      const pad = headView(full(await headOf({ context: svc }, { slotId: id })).context, undefined)
      const tool = await contextVerb.run(toolDeps(svc), caller(id, kind), {})
      const used = (tool.data as { usedPercent?: number }).usedPercent
      assert.equal(pad?.usedPct, used, `${kind}: pad ${pad?.usedPct} vs tool ${used}`)
      assert.equal(used, expected[kind], kind)
    }
    svc.dispose()
  })

  test('Claude: the pad shows the ruler like the tool, the engine\'s 59% apart as a discrepancy, and the statusline extras', async () => {
    const svc = service(fixtures())
    await flush()
    const r = full(await headOf({ context: svc }, { slotId: 'c1a0de00' }))
    const v = headView(r.context, r.extras)!
    assert.deepEqual(r.extras, { modelName: 'Opus 4.1', effort: 'high', costUsd: 0.42 })
    assert.equal(v.model, 'Opus 4.1')
    assert.equal(v.usedPct, 25)
    assert.equal(v.enginePct, 59)
    assert.equal(v.discrepancy, true)
    assert.equal(v.usedTokens, 50_000)
    assert.equal(v.windowSize, 200_000)
    assert.equal(r.composition, undefined, 'Claude has no measured composition')
    svc.dispose()
  })

  test('codex effort and soul/hands credits come as extras; the tool\'s answer carries none of them', async () => {
    const svc = service(fixtures())
    await flush()
    assert.deepEqual(full(await headOf({ context: svc }, { slotId: 'c0dec0de' })).extras, { effort: 'high' })
    assert.deepEqual(full(await headOf({ context: svc }, { slotId: 's1' })).extras, { credits: 42 })
    assert.deepEqual(full(await headOf({ context: svc }, { slotId: 'b0b0b0b0' })).extras, { credits: 7 })
    const tool = await contextVerb.run(toolDeps(svc), caller('s1', 'soul'), {})
    const data = tool.data as Record<string, unknown>
    for (const k of ['extras', 'composition', 'credits', 'categories']) assert.equal(k in data, false, `the tool has no ${k}`)
    svc.dispose()
  })
})

describe('the composition of soul and hands', () => {
  test('read from the last context line of the session, once; read again only when a new context line came', async () => {
    const h = fixtures()
    const svc = service(h)
    await flush()
    const r = full(await headOf({ context: svc }, { slotId: 's1' }))
    assert.deepEqual(r.composition?.categories.map(c => [c.name, c.tokens]), [['System prompt', 3000], ['Messages', 6900], ['Free space', 176000]])
    assert.equal(r.composition?.maxTokens, 200_000)
    assert.equal(svc.stats().compositions, 1)
    await headOf({ context: svc }, { slotId: 's1' })
    await headOf({ context: svc }, { slotId: 's1' })
    assert.equal(svc.stats().compositions, 1, 'the same line is not read again')
    appendFileSync(join(h, 'slots', 's1.jsonl'), line({ v: 1, ts: '2026-11-16T16:00:00.000Z', slotId: 's1', agent: 'soul', kind: 'context', source: 'turn', sessionId: 'sess-a', context: { model: 'claude-test', totalTokens: 30_000, maxTokens: 200_000, percentage: 15, categories: [{ name: 'Messages', tokens: 30_000 }], memoryFiles: [], skills: [], agents: [], mcpTools: [] } }))
    svc.noteState({ ...st('s1', 'soul'), turn: 'busy' } as SlotState)
    svc.noteState(st('s1', 'soul'))
    await flush()
    const again = full(await headOf({ context: svc }, { slotId: 's1' }))
    assert.deepEqual(again.composition?.categories.map(c => [c.name, c.tokens]), [['Messages', 30_000]])
    assert.equal(again.context.usedPercent, 15)
    assert.equal(svc.stats().compositions, 2)
    const h2 = full(await headOf({ context: svc }, { slotId: 'b0b0b0b0' }))
    assert.deepEqual(h2.composition?.categories, [{ name: 'Messages', tokens: 60_000, percent: undefined, approx: false }])
    svc.dispose()
  })

  test('deferred categories weigh nothing; the measured lists become the fixed weight view', async () => {
    const h = tmp('ctx-pad-first-')
    mkdirSync(join(h, 'slots'))
    writeFileSync(join(h, 'slots', 's1.jsonl'), readFileSync(FIXTURE, 'utf8').split('\n').slice(0, 4).join('\n') + '\n')
    const svc = new ContextService({ exec: { run: async (_op, args) => contextOps.contextRead(...args) }, compose: async (...a) => contextOps.contextComposition(...a), home: h, minIntervalMs: 0, staleMs: 60_000 })
    svc.noteSlot('spawned', st('s1', 'soul'))
    await flush()
    const mv = full(await headOf({ context: svc }, { slotId: 's1' })).composition!
    assert.deepEqual(mv.categories.find(c => c.name.startsWith('MCP tools')), { name: 'MCP tools (adiado)', tokens: 0, percent: undefined, approx: false })
    const inv = measuredInventory(mv)
    assert.deepEqual(inv.memory, [{ path: '/proj/CLAUDE.md', kind: 'Project', tokens: 1500 }])
    assert.deepEqual(inv.skills, [{ name: 'git-commit', scope: 'user', promptTokens: 600, bodyTokens: 0 }])
    assert.deepEqual(inv.agents.map(a => a.name), ['Cast'])
    assert.deepEqual(inv.mcpServers, [{ name: 'tether-browser', transport: '' }])
    svc.dispose()
  })

  test('a line that moved (file replaced) gives no composition instead of a wrong one', () => {
    const h = tmp('ctx-pad-moved-')
    mkdirSync(join(h, 'slots'))
    writeFileSync(join(h, 'slots', 's1.jsonl'), line({ v: 1, kind: 'start', sessionId: 'x' }))
    assert.equal(contextOps.contextComposition('soul', 's1', h, { offset: 0, length: 20 }), null)
    assert.equal(contextOps.contextComposition('claude', 's1', h, { offset: 0, length: 20 }), null)
    assert.equal(contextOps.contextComposition('soul', '../x', h, { offset: 0, length: 20 }), null)
  })
})

describe('the pad asks again without cost', () => {
  test('a read that finds the same numbers keeps the rev; the pad holding it gets `same`', async () => {
    let t = 1_000_000
    const h = fixtures()
    const svc = new ContextService({ exec: { run: async (_op, args) => contextOps.contextRead(...args) }, compose: async (...a) => contextOps.contextComposition(...a), home: h, minIntervalMs: 0, staleMs: 1_000, now: () => t })
    for (const [id, kind] of SLOTS) svc.noteSlot('spawned', st(id, kind))
    await flush()
    const first = full(await headOf({ context: svc }, { slotId: 'c1a0de00' }))
    const reads = svc.stats().reads
    t += 5_000 // stale: the next ask refreshes, and finds the same files
    const second = await headOf({ context: svc }, { slotId: 'c1a0de00', rev: first.context.rev })
    assert.equal(svc.stats().reads, reads + 1, 'the stale gauge was read again')
    assert.deepEqual(second, { supported: true, same: true })
    assert.equal(svc.get('c1a0de00')!.rev, first.context.rev, 'same data, same rev')
    assert.deepEqual(await headOf({ context: svc }, { slotId: 'unknown' }), { supported: false })
    await assert.rejects(headOf({ context: svc }, {}), (e: { code?: string }) => e.code === 'bad-request')
    svc.dispose()
  })
})
