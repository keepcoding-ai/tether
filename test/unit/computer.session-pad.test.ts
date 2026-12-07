// The pad "Computador" on the resources mold (extensions/computer/session-rules.ts, sessions.ts): the adapter keeps the mold's
// contract over the real sessions' lifecycle, "Liberar" is the person's release (closed only, that agent's only), a session is
// a record whose row redraws only when what it shows changes, the failures and the last screen are counted as actions land,
// one session exports alone, and the replay's rules (the screen of each step, the keys, the list kept in view).
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { sameRecord } from '../../app/renderer/resource-pad-rules.ts'
import { DAY_MS } from '../../app/shared/resource-life.ts'
import { ComputerControl } from '../../extensions/computer/control.ts'
import { ComputerJournal, logDirOf, logFileOf, rotatedLogOf } from '../../extensions/computer/journal.ts'
import { ComputerMcp } from '../../extensions/computer/server.ts'
import {
  actionsText, clampStep, type ComputerResourceService, computerAdapter, durationText, failuresText, frameName, framesOf, positionText,
  scrollToShow, SESSION_WORDS, sessionActions, sessionListed, sessionRecord, sessionTitle, shotKey, startText, stepForKey,
} from '../../extensions/computer/session-rules.ts'
import { type ComputerSession, ComputerSessions, legacyId, parseSessions, SESSION_IDLE_MS } from '../../extensions/computer/sessions.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { removeHome, tempHome } from './daemon.helpers.ts'
import { checkResourceAdapter } from './resource-pad.contract.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await removeHome(h) })
const home = (): string => { const h = tempHome(); homes.push(h); return h }
const T0 = 1_800_000_000_000
const MIN = 60_000
const HOUR = 60 * MIN

function rig() {
  const h = home()
  const k = { t: T0 }
  const now = (): number => k.t
  const journal = new ComputerJournal({ home: h, io: fsIo })
  let changes = 0
  const sessions = new ComputerSessions({ home: h, io: fsIo, now, retentionMs: () => 30 * DAY_MS, drop: (slot, ids, ranges) => journal.dropSessions(slot, ids, ranges), onChange: () => { changes++ } })
  return { h, k, journal, sessions, changes: () => changes }
}

/** A closed session of `slot` made now (one action), its id. */
function closedOne(t: ReturnType<typeof rig>, slot = 'a'): string {
  const id = t.sessions.touch(slot)!
  t.sessions.close(slot, id)
  t.k.t += 1000
  return id
}

describe('computer pad adapter: the mold\'s contract', () => {
  test('over the real sessions (one active, two closed, two in the reserve)', async () => {
    await checkResourceAdapter(() => {
      const t = rig()
      // The contract names its records c1, c2, x1, d1, d2: the transport below maps them to the sessions' own ids.
      const real = new Map<string, string>()
      real.set('c1', closedOne(t)); real.set('c2', closedOne(t))
      const d1 = closedOne(t), d2 = closedOne(t)
      real.set('d1', d1); real.set('d2', d2)
      t.sessions.delete('a', d1); t.k.t += 1000
      t.sessions.delete('a', d2); t.k.t += 1000
      real.set('x1', t.sessions.touch('a')!)
      const alias = new Map([...real].map(([k, v]) => [v, k]))
      const toReal = (id: string): string => real.get(id) ?? id
      const toAlias = (id: string): string => alias.get(id) ?? id
      const svc: ComputerResourceService = {
        counts: async () => t.sessions.counts(),
        reserved: async () => t.sessions.reserved().map(s => ({ ...s, id: toAlias(s.id) })),
        restore: async id => t.sessions.restore(toReal(id)),
        empty: async ids => (await t.sessions.emptyReserved(ids?.map(toReal))).map(toAlias),
        release: async (slot, ids) => t.sessions.release(slot, ids.map(toReal)),
        close: async (slot, ids) => t.sessions.closeByPerson(slot, ids.map(toReal)).closed,
        reopen: async (slot, ids) => t.sessions.reopen(slot, ids.map(toReal)),
      }
      return computerAdapter(svc, () => t.k.t)
    })
  })
})

describe('computer sessions: what the person\'s pad needs', () => {
  test('"Liberar": closed sessions of that agent to the reserve; an active one, another agent\'s or a reserved one stay', () => {
    const t = rig()
    const c1 = closedOne(t), c2 = closedOne(t), other = closedOne(t, 'b')
    const live = t.sessions.touch('a')!
    const before = t.changes()
    assert.equal(t.sessions.release('a', [c1, live, other, 'cs-nope-1']), 1)
    assert.ok(t.changes() > before, 'the counts are told')
    assert.equal(t.sessions.get(c1)!.state, 'deleted')
    assert.equal(t.sessions.release('a', [c1]), 0, 'already in the reserve')
    assert.deepEqual(t.sessions.counts(), { active: 1, closed: 2, reserved: 1 })
    // An active session idle for the window reads as closed: it can be released.
    t.k.t += SESSION_IDLE_MS
    assert.equal(t.sessions.release('a', [live, c2]), 2)
    assert.equal(t.sessions.get(live)!.closedBy, 'idle')
    assert.deepEqual(t.sessions.reserved().map(s => s.id).sort(), [c1, c2, live].sort())
  })

  test('the list of every agent: active and closed, never the reserve; idle reads as closed', () => {
    const t = rig()
    const a = closedOne(t), b = closedOne(t, 'b'), gone = closedOne(t)
    t.sessions.delete('a', gone)
    const live = t.sessions.touch('c')!
    assert.deepEqual(t.sessions.visible().map(s => s.id).sort(), [a, b, live].sort())
    t.k.t += SESSION_IDLE_MS
    assert.equal(t.sessions.visible().find(s => s.id === live)!.state, 'closed')
  })

  test('failures and the last screen are counted as actions land, and survive the file', async () => {
    const t = rig()
    const id = t.sessions.touch('a')!
    t.sessions.noteResult(id, { failed: false })
    t.sessions.noteResult(id, { failed: true })
    t.sessions.noteResult(id, { failed: false, shot: '0001800000000000-000000001.jpg' })
    t.sessions.noteResult(id, { failed: true, shot: '0001800000000001-000000002.jpg' })
    assert.deepEqual([t.sessions.get(id)!.failures, t.sessions.get(id)!.lastShot], [2, '0001800000000001-000000002.jpg'])
    await t.sessions.flush()
    const back = parseSessions(JSON.parse(readFileSync(`${t.h}/computer/sessions.json`, 'utf8')))
    assert.deepEqual([back[0]!.failures, back[0]!.lastShot], [2, '0001800000000001-000000002.jpg'])
    assert.equal(parseSessions({ v: 1, items: [{ ...back[0], lastShot: '../x.jpg' }] })[0]!.lastShot, undefined, 'a strange file name is dropped')
  })

  test('a failed tool call counts a failure in its session (the server)', async () => {
    const t = rig()
    const control = new ComputerControl({ now: () => t.k.t, nameOf: () => 'Sonda' })
    const mcp = new ComputerMcp({ executor: () => { throw new Error('no executor in this test') }, now: () => t.k.t, control, journal: t.journal, sessions: t.sessions })
    await mcp.call('a', 'ComputerControl', { action: 'status' })
    const r = await mcp.call('a', 'ComputerClick', { x: 1, y: 1 })
    assert.equal(r.isError, true)
    const s = t.sessions.get(t.sessions.current('a')!)!
    assert.deepEqual([s.actions, s.failures ?? 0], [2, 1])
  })

  test('one session exports alone', async () => {
    const t = rig()
    const s1 = closedOne(t), s2 = t.sessions.touch('a')!
    for (let i = 0; i < 3; i++) t.journal.record('a', { at: T0 + i, tool: 'ComputerClick', args: {}, ok: true, result: 'ok', ms: 1, control: 'agent', session: s1 })
    t.journal.record('a', { at: T0 + 9, tool: 'ComputerType', args: {}, ok: true, result: 'ok', ms: 1, control: 'agent', session: s2 })
    const one = await t.journal.exportSession('a', 'Sonda', T0 + 100, { session: s1 })
    assert.equal(one.entries, 3)
    assert.equal((await t.journal.exportSession('a', 'Sonda', T0 + 200)).entries, 4, 'without a session: the whole record')
    assert.equal((await t.journal.read('a', { session: s2 })).entries.length, 1)
  })
})

describe('computer sessions: the lines recorded before sessions existed', () => {
  const line = (at: number, over: Record<string, unknown> = {}): string =>
    JSON.stringify({ at, tool: 'ComputerClick', args: {}, ok: true, result: 'ok', ms: 1, control: 'agent', ...over })

  test('grouped per agent by the idle cut into earlier sessions, with replay, export, Liberar, the reserve and expiry', async () => {
    const t = rig()
    const today = t.sessions.touch('b')! // a session of today: its line is not an earlier session's
    mkdirSync(logDirOf(t.h), { recursive: true })
    // The rotated file holds an older run; the current one two runs 20 min apart, a session tool's line and a line of a session.
    writeFileSync(rotatedLogOf(t.h, 'a'), `${line(T0 - 60 * MIN)}\n${line(T0 - 59 * MIN)}\n`)
    writeFileSync(logFileOf(t.h, 'a'), [
      line(T0), line(T0 + MIN, { ok: false, result: 'janela sumiu' }), line(T0 + 2 * MIN, { tool: 'ComputerScreenshot', shots: ['1-1.jpg'] }),
      line(T0 + 3 * MIN, { tool: 'ComputerLog' }), line(T0 + 4 * MIN, { session: today }), line(T0 + 22 * MIN),
    ].join('\n') + '\n')
    const runs = (await t.journal.legacyRuns(SESSION_IDLE_MS)).get('a')!
    assert.deepEqual(runs.map(r => [r.startedAt - T0, r.lastAt - T0, r.actions, r.failures, r.lastShot]), [
      [-60 * MIN, -59 * MIN, 2, 0, undefined], [0, 2 * MIN, 3, 1, '1-1.jpg'], [22 * MIN, 22 * MIN, 1, 0, undefined],
    ])
    assert.equal(t.sessions.adoptLegacy('a', runs, 'Sonda'), 3)
    assert.equal(t.sessions.adoptLegacy('a', runs, 'Sonda'), 0, 'the same runs are the same ids')
    const id = legacyId('a', T0)
    const s = t.sessions.get(id)!
    assert.deepEqual([s.state, s.legacy, s.actions, s.failures, s.lastShot, s.name, s.closedAt], ['closed', true, 3, 1, '1-1.jpg', 'Sonda', T0 + 2 * MIN])
    assert.deepEqual([sessionRecord(s, T0).sub, sessionRecord(s, T0).badge, sessionRecord(s, T0).keep], ['3 ações · 1 falha · anterior', '2 min', undefined], 'history, not abandoned')
    assert.deepEqual(t.sessions.counts(), { active: 1, closed: 3, reserved: 0 })
    // The replay and the export read its lines by time: the session tool's line is not one of them.
    const page = await t.journal.read('a', t.sessions.sessionFilter(id))
    assert.deepEqual(page.entries.map(e => e.at - T0), [2 * MIN, MIN, 0])
    assert.equal((await t.journal.exportSession('a', 'Sonda', T0 + 100, t.sessions.sessionFilter(id))).entries, 3)
    // "Liberar": to the reserve, out of the agent's sight; restored, back in it.
    assert.equal(t.sessions.release('a', [id]), 1)
    const seen = await t.journal.read('a', t.sessions.agentFilter('a'))
    assert.ok(!seen.entries.some(e => e.at >= T0 && e.at <= T0 + 2 * MIN), 'its lines left the agent\'s log')
    assert.ok(seen.entries.some(e => e.at === T0 + 22 * MIN))
    assert.equal(t.sessions.restore(id), true)
    assert.equal((await t.journal.read('a', t.sessions.agentFilter('a'))).entries.filter(e => e.at >= T0 && e.at <= T0 + 2 * MIN).length, 3)
    // Emptied from the reserve: its lines leave the file, the others stay.
    t.sessions.release('a', [id])
    assert.deepEqual(await t.sessions.emptyReserved(), [id])
    await t.journal.flush()
    const left = readFileSync(logFileOf(t.h, 'a'), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { at: number }).at - T0)
    assert.deepEqual(left, [3 * MIN, 4 * MIN, 22 * MIN])
    // Expiry: closed at its last action, gone with the retention like any closed session; its lines with it.
    t.k.t = T0 - 59 * MIN + 30 * DAY_MS
    assert.deepEqual(await t.sessions.purge(), [legacyId('a', T0 - 60 * MIN)])
    await t.journal.flush()
    assert.equal(existsSync(rotatedLogOf(t.h, 'a')), false, 'the rotated file held only its lines')
  })

  test('read once per home: the file remembers it', async () => {
    const t = rig()
    assert.equal(t.sessions.needsLegacyScan(), true)
    t.sessions.markLegacyDone()
    await t.sessions.flush()
    const again = new ComputerSessions({ home: t.h, io: fsIo, now: () => t.k.t, retentionMs: () => 30 * DAY_MS, drop: async () => {} })
    await again.load()
    assert.equal(again.needsLegacyScan(), false)
  })
})

describe('computer pad: a session as the mold\'s record', () => {
  const base: ComputerSession = { id: 'cs-a-1', slotId: 'a', startedAt: new Date(2026, 11, 6, 14, 3).getTime(), lastAt: new Date(2026, 11, 6, 14, 15).getTime(), actions: 30, state: 'closed' }
  const now = new Date(2026, 11, 6, 18, 0).getTime()

  test('its group, time, texts; the row redraws only when what it shows changes', () => {
    const r = sessionRecord(base, now)
    assert.deepEqual([r.owner, r.state, r.title, r.sub, r.badge, r.at], ['a', 'closed', 'Sessão das 14:03', '30 ações', '12 min', base.startedAt])
    // A new action that changes nothing shown (the same minute) keeps the record.
    assert.ok(sameRecord(r, sessionRecord({ ...base, lastAt: base.lastAt + 10_000 }, now)))
    assert.ok(!sameRecord(r, sessionRecord({ ...base, failures: 1 }, now)), 'a failure shows')
    assert.ok(!sameRecord(r, sessionRecord({ ...base, lastShot: '1-1.jpg' }, now)), 'a new screen shows')
    assert.ok(!sameRecord(r, sessionRecord({ ...base, actions: 31 }, now)))
    assert.equal(sessionRecord({ ...base, closedBy: 'idle' }, now).closedNote, 'prazo vencido', 'who closed it and why')
    assert.equal(sessionRecord({ ...base, closedBy: 'agent' }, now).closedNote, 'fechou ao terminar')
    const reserved = sessionRecord({ ...base, state: 'deleted', deletedAt: now - 5 }, now)
    assert.deepEqual([reserved.state, reserved.at], ['deleted', now - 5])
  })

  test('texts: start, duration, counts, the header\'s words', () => {
    assert.equal(startText(base.startedAt, now), '14:03')
    assert.equal(startText(base.startedAt, now + DAY_MS), '06/12 14:03')
    assert.equal(sessionTitle(base.startedAt, now + DAY_MS), 'Sessão de 06/12 14:03')
    assert.deepEqual([durationText(0), durationText(59_000), durationText(12 * MIN), durationText(65 * MIN), durationText(-5)], ['< 1 min', '< 1 min', '12 min', '1 h 05 min', '< 1 min'])
    assert.deepEqual([actionsText(1), actionsText(2), failuresText(1), failuresText(3)], ['1 ação', '2 ações', '1 falha', '3 falhas'])
    assert.deepEqual(SESSION_WORDS.closed, ['encerrada', 'encerradas'])
    assert.equal(shotKey('a', '1-1.jpg'), 'a/1-1.jpg')
  })
})

describe('computer pad: the replay\'s rules', () => {
  // Steps: 0 click (no screen yet), 1 capture, 2 click, 3 two captures, 4 key.
  const entries = [{}, { shots: ['1-1.jpg'] }, {}, { shots: ['2-1.jpg', '2-2.jpg'] }, { shots: [] }]

  test('each step shows the newest screen at or before it', () => {
    const f = framesOf(entries)
    assert.deepEqual([...f], [-1, 1, 1, 3, 3])
    assert.deepEqual([0, 1, 2, 3, 4].map(i => frameName(entries, f, i)), [undefined, '1-1.jpg', '1-1.jpg', '2-2.jpg', '2-2.jpg'])
    assert.deepEqual([...framesOf([])], [])
  })

  test('keys: ← → one step, Home End the ends, PageUp PageDown ten; clamped; other keys are not the replay\'s', () => {
    assert.deepEqual(['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].map(k => stepForKey(k, 5, 30)), [4, 6, 0, 29, 0, 15])
    assert.equal(stepForKey('ArrowLeft', 0, 30), 0)
    assert.equal(stepForKey('ArrowRight', 29, 30), 29)
    assert.equal(stepForKey('a', 3, 30), undefined)
    assert.deepEqual([clampStep(-3, 5), clampStep(9, 5), clampStep(2.7, 5), clampStep(4, 0)], [0, 4, 2, 0])
    assert.deepEqual([positionText(0, 30), positionText(29, 30), positionText(0, 0)], ['1 de 30', '30 de 30', '0 de 0'])
  })

  test('the action list scrolls only to keep the current row in view', () => {
    // Rows of 24 px, a viewport of 120 px (5 rows), scrolled to 48 (rows 2 to 6 in view).
    assert.equal(scrollToShow(3, 48, 120, 24), 48, 'in view: the same scroll')
    assert.equal(scrollToShow(1, 48, 120, 24), 24, 'above: its top')
    assert.equal(scrollToShow(8, 48, 120, 24), 8 * 24 + 24 - 120, 'below: its bottom at the edge')
    assert.equal(scrollToShow(8, 0, 0, 24), 0, 'no viewport yet: nothing moves')
  })
})

describe('computer pad: the management (close, reopen, abandoned, in use)', () => {
  test('the person closes: an active session stops and the turn goes back; one that ended by itself leaves the list', () => {
    const t = rig()
    const idle = closedOne(t, 'b')
    t.sessions.get(idle)!.closedBy = 'idle'
    const mine = closedOne(t, 'b')
    const live = t.sessions.touch('a')!
    const before = t.changes()
    assert.deepEqual(t.sessions.closeByPerson('a', [live, idle, 'cs-nope-1']), { closed: 1, live: true }, 'the other agent\'s one is left alone')
    assert.ok(t.changes() > before, 'the counts are told')
    assert.deepEqual([t.sessions.get(live)!.state, t.sessions.get(live)!.closedBy], ['closed', 'user'])
    assert.equal(t.sessions.current('a'), undefined, 'its next action starts another session')
    assert.deepEqual(t.sessions.closeByPerson('b', [idle, mine]), { closed: 2, live: false }, 'one that ended by itself and one its agent closed: both hers now')
    assert.deepEqual(t.sessions.closeByPerson('b', [idle]), { closed: 0, live: false }, 'already closed by her')
    assert.equal(t.sessions.get(idle)!.closedBy, 'user')
  })

  test('reopen puts it back as it was: stopped while active or closed by its agent: ended; ended by itself: as it ended', () => {
    const t = rig()
    const idle = closedOne(t, 'a')
    t.sessions.get(idle)!.closedBy = 'expired'
    const agent = closedOne(t, 'a')
    const live = t.sessions.touch('a')!
    t.sessions.closeByPerson('a', [live, idle, agent])
    assert.equal(t.sessions.reopen('a', [live, idle, agent, 'cs-nope-1']), 3)
    assert.deepEqual([live, idle, agent].map(id => t.sessions.get(id)!.closedBy), ['ended', 'expired', 'ended'])
    assert.equal(t.sessions.reopen('a', [live]), 0, 'already on the list')
    const reserved = closedOne(t, 'a')
    t.sessions.delete('a', reserved)
    assert.equal(t.sessions.reopen('a', [reserved]), 0, 'the reserve is the restore\'s')
  })

  test('a session that ended by itself is kept on the list and says why; the others are in the Fechados', () => {
    const base: ComputerSession = { id: 'cs-a-1', slotId: 'a', startedAt: T0, lastAt: T0 + 4 * MIN, actions: 8, failures: 2, state: 'closed' }
    const rec = (o: Partial<ComputerSession>, now: { using?: boolean; doing?: string } = {}) => sessionRecord({ ...base, ...o }, T0 + HOUR, now)
    assert.deepEqual([rec({ closedBy: 'idle' }).keep, rec({ closedBy: 'expired' }).keep, rec({ closedBy: 'ended' }).keep], [true, true, true])
    assert.deepEqual([rec({ closedBy: 'agent' }).keep, rec({ closedBy: 'user' }).keep, rec({ closedBy: 'ended', legacy: true }).keep], [undefined, undefined, undefined])
    assert.equal(rec({ closedBy: 'idle' }).sub, '8 ações · 2 falhas · prazo vencido')
    assert.equal(rec({ closedBy: 'agent' }).sub, '8 ações · 2 falhas', 'in the Fechados the reason is the closed note')
    assert.equal(rec({ state: 'active' }, { doing: 'clicando' }).sub, '8 ações · 2 falhas · clicando')
    assert.deepEqual([sessionListed(rec({ state: 'active' })), sessionListed(rec({ closedBy: 'idle' })), sessionListed(rec({ closedBy: 'agent' }))], [true, true, false])
    assert.ok(!sameRecord(rec({ state: 'active' }), rec({ state: 'active' }, { using: true })), 'holding the mouse redraws the row')
  })

  test('the bar: ⏹ Parar on a live session, ✕ Fechar on one that ended, ▶ the replay; both red ones are the mold\'s close', () => {
    const live = sessionActions({ state: 'active' }), ended = sessionActions({ state: 'closed' })
    assert.deepEqual(live.map(a => [a.id, a.slot, a.icon, a.tip]), [['resource.close', 'red', 'stop', 'Parar'], ['computer.replay', 'own', 'play', 'Reproduzir']])
    assert.deepEqual(ended.map(a => [a.id, a.slot, a.icon, a.tip]), [['resource.close', 'red', 'x', 'Fechar'], ['computer.replay', 'own', 'play', 'Reproduzir']])
  })
})
