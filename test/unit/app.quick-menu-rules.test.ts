// The quick menu's model (app/renderer/quick-menu-rules.ts), pure: the 12-line budget, no ended session in the standing lists,
// the loose line, the empty state and the search replacing the lists.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionsSummary } from '../../src/daemon/sessions-index.ts'
import type { SessionRow } from '../../src/daemon/sessions-query.ts'
import { QUICK_MENU_MAX_LINES, menuFor, pauseState, searchModel, standingModel, summaryText } from '../../app/renderer/quick-menu-rules.ts'
import type { PauseBatch, PauseEntry } from '../../src/daemon/pause.ts'

const NOW = Date.parse('2026-11-29T12:00:00Z')
const zero = { calling: 0, working: 0, idle: 0, asleep: 0, suspended: 0, interrupted: 0, ended: 0 }

function summary(o: { calling?: number; recent?: number; endedInRecent?: boolean; loose?: number; working?: number } = {}): SessionsSummary {
  const calling = o.calling ?? 0
  return {
    v: 1, total: 300, live: calling + (o.working ?? 0), memoryMB: 0,
    byState: { ...zero, calling, working: o.working ?? 0, ended: 283 },
    byCreator: { person: 0, agent: 0, unrecorded: 0 }, byKind: { agent: 0, shell: 0 }, byAge: { today: 0, week: 0, month: 0, older: 0 },
    loose: { count: o.loose ?? 0, memoryMB: (o.loose ?? 0) * 130 },
    calling: Array.from({ length: Math.min(5, calling) }, (_, i) => ({ slotId: `c${i}`, name: `chamando ${i}`, reason: 'asked' as const, ask: 'Posso apagar a branch?', since: NOW - 60_000 * (i + 1) })),
    recent: Array.from({ length: o.recent ?? 0 }, (_, i) => ({ slotId: `r${i}`, ...(i % 2 ? { start: 'corrige o teste' } : { name: `recente ${i}` }), state: (o.endedInRecent && i === 0 ? 'ended' : 'idle') as 'ended' | 'idle', at: NOW - 3_600_000 * (i + 1) })),
  }
}

describe('quick menu model', () => {
  test('5 calling plus many recent stays within 12 lines', () => {
    const m = standingModel(summary({ calling: 9, recent: 6, loose: 3 }), NOW)
    assert.ok(m.lines.length <= QUICK_MENU_MAX_LINES, String(m.lines.length))
    assert.equal(m.lines.filter(l => l.kind === 'calling').length, 5)
    assert.equal(m.lines.filter(l => l.kind === 'more').length, 1)
    assert.equal(m.lines[0]!.kind, 'calling')
    assert.equal(m.lines[0]!.ask, 'Posso apagar a branch?')
    assert.equal(m.lines[0]!.reason, 'perguntou')
  })

  test('the calling ones come before the recent ones, the loose line last', () => {
    const kinds = standingModel(summary({ calling: 2, recent: 3, loose: 1 }), NOW).lines.map(l => l.kind)
    assert.deepEqual(kinds, ['calling', 'calling', 'recent', 'recent', 'recent', 'loose'])
  })

  test('no ended session in the standing lists', () => {
    const m = standingModel(summary({ recent: 6, endedInRecent: true }), NOW)
    assert.equal(m.lines.length, 5)
    assert.ok(m.lines.every(l => l.state !== 'ended'))
  })

  test('the loose line appears only when the count is above zero', () => {
    assert.ok(!standingModel(summary({ recent: 1 }), NOW).lines.some(l => l.kind === 'loose'))
    const l = standingModel(summary({ recent: 1, loose: 3 }), NOW).lines.find(x => x.kind === 'loose')
    assert.equal(l?.text, '3 vivas sem mesa · 390 MB')
  })

  test('an empty summary shows the empty state; no summary yet says loading', () => {
    const m = standingModel(summary(), NOW)
    assert.equal(m.lines.length, 0)
    assert.match(m.empty ?? '', /Nada chama você/)
    assert.equal(standingModel(undefined, NOW).empty, 'Carregando…')
  })

  test('the summary line uses the single vocabulary', () => {
    assert.equal(summaryText({ ...summary({ calling: 3, working: 11 }), byState: { ...zero, calling: 3, working: 11, idle: 3 } }), '3 chamam você · 11 trabalhando · 3 ociosas')
    assert.equal(summaryText(summary({ calling: 1 })), '1 chama você')
  })

  test('the pause is the state on top, not a footer item: "Pausar…" only when someone works', () => {
    assert.equal(standingModel(summary({ working: 2 }), NOW).footer.some(f => f.action === 'pause'), false)
    assert.deepEqual(pauseState(null, 0, NOW), { kind: 'running', canPause: false, pauseTitle: 'Ninguém trabalhando agora' })
    assert.equal((pauseState(null, 2, NOW) as { canPause: boolean }).canPause, true)
  })

  test('paused: since when, how long, what it holds, and who stopped (with the note) or is held', () => {
    const at = new Date(NOW - 14 * 60_000).toISOString()
    const e = (slotId: string, state: PauseEntry['state'], note?: string): PauseEntry => ({ slotId, kind: 'claude', state, since: at, history: [{ state: 'listening', at }, { state, at }], ...(note ? { note } : {}) })
    const b: PauseBatch = { v: 1, id: 'b', createdAt: at, state: 'paused', entries: [e('a', 'stopped', 'conferir os ramos'), e('b', 'queued'), e('c', 'preparing'), e('d', 'removed'), { ...e('f', 'stopped'), history: [{ state: 'queued', at }, { state: 'stopped', at }] }] }
    const s = pauseState(b, 0, NOW)
    assert.equal(s.kind, 'paused')
    if (s.kind !== 'paused') return
    assert.match(s.title, /^Tether pausado desde \d\d:\d\d$/)
    assert.equal(s.ago, 'há 14 min')
    assert.equal(s.text, 'Nenhum sinal chega às guias. 1 parou e deixou nota; 3 estão seguradas.')
    assert.deepEqual(s.stopped, [{ slotId: 'a', note: 'conferir os ramos' }])
    assert.deepEqual(s.held.map(r => r.slotId), ['b', 'c', 'f'], 'f was idle: held, not stopped')
    assert.equal(s.act, 'resume')
  })

  test('search results replace the lists, an ended one may appear, and an empty search says so', () => {
    const row = (slotId: string, state: SessionRow['state'], extra: Partial<SessionRow> = {}): SessionRow => ({ slotId, state, deskKey: 'none', creator: 'person', kind: 'claude', activity: NOW - 86_400_000, ...extra })
    const m = searchModel([row('a', 'ended', { name: 'velha' }), row('b', 'idle', { start: 'abre o relay' })], summary({ calling: 2, recent: 4 }), NOW)
    assert.equal(m.mode, 'search')
    assert.deepEqual(m.lines.map(l => l.kind), ['result', 'result'])
    assert.equal(m.lines[0]!.button, 'Reabrir')
    assert.equal(m.lines[0]!.desk, 'Sem mesa')
    assert.equal(m.lines[1]!.anonymous, true)
    assert.equal(m.lines[0]!.engine, 'claude', 'a result carries the engine, so the menu draws the identity of a session the app holds no slot for')
    assert.equal(searchModel([], undefined, NOW).empty, 'Nenhuma sessão encontrada.')
    assert.ok(searchModel(Array.from({ length: 20 }, (_, i) => row(`x${i}`, 'ended')), undefined, NOW).lines.length <= 8)
  })
})

describe('menuFor: the Sessions button on an older daemon', () => {
  test('only an answered summary opens the quick menu; error, rejection and timeout fall back to the old one', () => {
    assert.equal(menuFor('ok'), 'quick')
    assert.equal(menuFor('error'), 'old')
    assert.equal(menuFor('rejected'), 'old')
    assert.equal(menuFor('timeout'), 'old')
    assert.equal(menuFor('ok'), 'quick') // after a reconnect to a newer daemon
  })
})
