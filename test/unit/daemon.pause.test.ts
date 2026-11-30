// The polite pause batch: entry state machine, report folding, request text, derived label, pause.json round-trip.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { after, describe, test } from 'node:test'
import { pausePath } from '../../src/core/paths.ts'
import {
  ALLOWED_DEADLINE_MINUTES, DEFAULT_DEADLINE_MS, MORE_MAX_MS,
  applyReportLine, buildRequestText, canTransition, derivedLabel, dueEntries, grantedMore, isLive, markGone, markInterrupted,
  markUnconfirmed, markWithUser, newEntry, normalizeDeadlineMs, parsePauseFile, remainingMs, transition,
  type PauseBatch, type PauseEntry,
} from '../../src/daemon/pause.ts'
import { readPauseFile } from '../../src/daemon/pause-read.ts'
import { writePauseFile } from '../../src/daemon/pause-sync.ts'
import { tempDirs } from './tmp.helpers.ts'

const dirs = tempDirs('tether-pause-')
after(() => dirs.cleanup())

const T0 = '2026-11-09T10:00:00.000Z'
const at = (s: number) => new Date(Date.parse(T0) + s * 1000).toISOString()
const listening = (): PauseEntry => transition(newEntry('s1', 'claude', T0), 'listening', at(1))
const line = (o: object) => JSON.stringify(o)

describe('transition', () => {
  test('valid path appends history', () => {
    let e = listening()
    e = transition(e, 'delivered', at(2))
    e = transition(e, 'preparing', at(3), { phrase: 'x' })
    e = transition(e, 'stopped', at(4), { note: 'n' })
    assert.deepEqual(e.history.map((h) => h.state), ['queued', 'listening', 'delivered', 'preparing', 'stopped'])
    assert.equal(e.since, at(4))
    assert.equal(e.phrase, 'x')
    assert.equal(e.note, 'n')
  })
  test('invalid moves throw; terminal states are final', () => {
    assert.throws(() => transition(newEntry('s', 'claude', T0), 'stopped', at(1)))
    assert.equal(canTransition('removed', 'queued'), false)
    assert.equal(canTransition('resumed', 'stopped'), false)
    assert.equal(canTransition('stopped', 'delivered'), false)
    assert.equal(canTransition('stopped', 'resumed'), true)
    assert.equal(canTransition('stopped-silent', 'stopped'), true)
  })
  test('does not mutate the input', () => {
    const e = listening()
    transition(e, 'delivered', at(2))
    assert.equal(e.state, 'listening')
    assert.equal(e.history.length, 2)
  })
})

describe('buildRequestText', () => {
  test('carries the commands and the instructions', () => {
    const t = buildRequestText('node "/r/bin/tether.mjs"')
    assert.match(t, /node "\/r\/bin\/tether\.mjs" pause ack "/)
    assert.match(t, /node "\/r\/bin\/tether\.mjs" pause done "/)
    assert.match(t, /pausa temporária/)
    assert.match(t, /sem começar tarefa nova/)
    assert.match(t, /ignore/)
  })
})

describe('applyReportLine', () => {
  test('delivered is idempotent', () => {
    const e = applyReportLine(listening(), line({ ts: at(2), kind: 'delivered' }))
    assert.equal(e.state, 'delivered')
    assert.deepEqual(applyReportLine(e, line({ ts: at(3), kind: 'delivered' })), e)
  })
  test('ack then done', () => {
    let e = applyReportLine(listening(), line({ ts: at(2), kind: 'ack', text: 'editando' }))
    assert.equal(e.state, 'preparing')
    assert.equal(e.phrase, 'editando')
    e = applyReportLine(e, line({ ts: at(5), kind: 'done', text: 'segue no passo 3' }))
    assert.equal(e.state, 'stopped')
    assert.equal(e.note, 'segue no passo 3')
  })
  test('stop without done is stopped-silent with the fallback note; a later done upgrades it', () => {
    let e = applyReportLine(listening(), line({ ts: at(2), kind: 'stop', text: 'última mensagem' }))
    assert.equal(e.state, 'stopped-silent')
    assert.equal(e.note, 'última mensagem')
    e = applyReportLine(e, line({ ts: at(3), kind: 'done', text: 'nota real' }))
    assert.equal(e.state, 'stopped')
    assert.equal(e.note, 'nota real')
  })
  test('stop after done keeps the note', () => {
    let e = applyReportLine(listening(), line({ ts: at(2), kind: 'done', text: 'nota' }))
    e = applyReportLine(e, line({ ts: at(3), kind: 'stop', text: 'outra' }))
    assert.equal(e.state, 'stopped')
    assert.equal(e.note, 'nota')
  })
  test('ignores corrupt, old, foreign-batch and unknown lines', () => {
    const e = listening()
    assert.equal(applyReportLine(e, '{not json'), e)
    assert.equal(applyReportLine(e, '[]'), e)
    assert.equal(applyReportLine(e, line({ ts: 'x', kind: 'ack' })), e)
    assert.equal(applyReportLine(e, line({ ts: at(2), kind: 'wat' })), e)
    assert.equal(applyReportLine(e, line({ ts: '2026-11-09T09:00:00.000Z', kind: 'done', text: 'velho' })), e)
    assert.equal(applyReportLine(e, line({ ts: at(2), batchId: 'other', kind: 'done' }), 'mine'), e)
    assert.equal(applyReportLine(e, line({ ts: at(2), batchId: 'mine', kind: 'delivered' }), 'mine').state, 'delivered')
  })
  test('lines do not touch removed entries', () => {
    const e = transition(listening(), 'removed', at(2))
    assert.equal(applyReportLine(e, line({ ts: at(3), kind: 'done', text: 'n' })), e)
  })
})

describe('derivedLabel', () => {
  test('still finishing after 5 minutes in delivered/preparing', () => {
    const d = transition(listening(), 'delivered', at(2))
    assert.notEqual(derivedLabel(d, Date.parse(at(60))), 'Ainda finalizando')
    assert.equal(derivedLabel(d, Date.parse(at(2 + 300))), 'Ainda finalizando')
    const p = transition(d, 'preparing', at(10))
    assert.equal(derivedLabel(p, Date.parse(at(10 + 299))), 'Preparando para parar')
    assert.equal(derivedLabel(p, at(10 + 301)), 'Ainda finalizando')
    assert.equal(derivedLabel(transition(p, 'stopped', at(11)), Date.parse(at(9999))), 'Parou')
  })
})

describe('persistence', () => {
  test('round-trips and is missing-safe', () => {
    const home = dirs.make()
    assert.equal(readPauseFile(home), undefined)
    const batch: PauseBatch = {
      v: 1, id: 'b1', createdAt: T0, state: 'pausing',
      entries: [transition(listening(), 'delivered', at(2)), newEntry('s2', 'soul', T0, 'sess')],
    }
    writePauseFile(home, batch)
    assert.deepEqual(readPauseFile(home), batch)
    writePauseFile(home, { ...batch, state: 'paused' })
    assert.equal(readPauseFile(home)?.state, 'paused')
  })
  test('corrupt file reads as undefined', () => {
    const home = dirs.make()
    writeFileSync(pausePath(home), '{oops')
    assert.equal(readPauseFile(home), undefined)
  })
  test('an old v1 file without the deadline fields still loads', () => {
    const old = {
      v: 1, id: 'b0', createdAt: T0, state: 'pausing',
      entries: [{ slotId: 's1', kind: 'claude', state: 'listening', since: T0, history: [{ state: 'queued', at: T0 }, { state: 'listening', at: T0 }] }],
    }
    const b = parsePauseFile(JSON.stringify(old))
    assert.ok(b)
    assert.equal(b.entries[0]?.deadlineAt, undefined)
    assert.deepEqual(dueEntries(b, at(99999)), [])
    assert.equal(derivedLabel(b.entries[0]!, at(1)), 'Pedido enviado')
    const home = dirs.make()
    writeFileSync(pausePath(home), JSON.stringify(old))
    assert.deepEqual(readPauseFile(home), old)
  })
  test('the new fields round-trip', () => {
    const home = dirs.make()
    const batch: PauseBatch = {
      v: 1, id: 'b2', createdAt: T0, state: 'pausing', scope: 'list', deadlineMs: 120_000,
      entries: [{ ...listening(), deadlineAt: at(120), release: true, withUser: true, background: 2 }],
    }
    writePauseFile(home, batch)
    assert.deepEqual(readPauseFile(home), batch)
  })
})

// ---- deadline, extension, interruption ------------------------------------------------------------------------------

const withDeadline = (s = 300): PauseEntry => ({ ...listening(), deadlineAt: at(s) })

describe('deadline constants', () => {
  test('values', () => {
    assert.equal(DEFAULT_DEADLINE_MS, 5 * 60_000)
    assert.equal(MORE_MAX_MS, 10 * 60_000)
    assert.deepEqual(ALLOWED_DEADLINE_MINUTES, [2, 5, 10, 15])
  })
  test('normalizeDeadlineMs keeps valid ms, caps at 60 min, defaults the rest', () => {
    assert.equal(normalizeDeadlineMs(120_000), 120_000)
    assert.equal(normalizeDeadlineMs(60 * 60_000), 60 * 60_000)
    assert.equal(normalizeDeadlineMs(61 * 60_000), 60 * 60_000)
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '120000', null, undefined, {}]) {
      assert.equal(normalizeDeadlineMs(bad), DEFAULT_DEADLINE_MS)
    }
  })
})

describe('newEntry options', () => {
  test('the four positional arguments still work', () => {
    const e = newEntry('s', 'soul', T0, 'sess')
    assert.equal(e.sessionId, 'sess')
    assert.equal(e.state, 'queued')
    assert.equal('deadlineAt' in e, false)
    assert.equal('release' in e, false)
  })
  test('deadlineAt and release are stored', () => {
    const e = newEntry('s', 'claude', T0, undefined, { deadlineAt: at(300), release: true })
    assert.equal(e.deadlineAt, at(300))
    assert.equal(e.release, true)
    assert.equal(e.sessionId, undefined)
  })
  test('idle is born stopped, queued -> stopped at the same instant, without a note', () => {
    const e = newEntry('s', 'claude', T0, 'x', { idle: true })
    assert.equal(e.state, 'stopped')
    assert.equal(e.since, T0)
    assert.deepEqual(e.history, [{ state: 'queued', at: T0 }, { state: 'stopped', at: T0 }])
    assert.equal(e.note, undefined)
    assert.equal(isLive(e), false)
    assert.equal(transition(e, 'resumed', at(5)).state, 'resumed')
  })
})

describe('report: more', () => {
  test('grants the minutes asked, from the current deadline, and moves listening to preparing', () => {
    const e = applyReportLine(withDeadline(300), line({ ts: at(100), kind: 'more', minutes: 3, text: 'falta o teste' }))
    assert.equal(e.state, 'preparing')
    assert.deepEqual(e.history.map((h) => h.state), ['queued', 'listening', 'delivered', 'preparing'])
    assert.equal(e.deadlineAt, at(300 + 180))
    assert.deepEqual(e.more, { minutes: 3, reason: 'falta o teste', at: at(100) })
    assert.equal(grantedMore(e), 180_000)
  })
  test('caps at 10 minutes', () => {
    const e = applyReportLine(withDeadline(300), line({ ts: at(100), kind: 'more', minutes: 45 }))
    assert.equal(e.deadlineAt, at(300 + 600))
    assert.equal(e.more?.minutes, 10)
    assert.equal(grantedMore(e), MORE_MAX_MS)
  })
  test('missing, zero or negative minutes become 5 minutes', () => {
    for (const minutes of [undefined, 0, -3]) {
      const e = applyReportLine(withDeadline(300), line({ ts: at(100), kind: 'more', minutes }))
      assert.equal(e.deadlineAt, at(300 + 300))
      assert.equal(e.more?.minutes, 5)
    }
  })
  test('a non-number minutes field is a corrupt line', () => {
    const e = withDeadline()
    assert.equal(applyReportLine(e, line({ ts: at(100), kind: 'more', minutes: '3' })), e)
  })
  test('without a deadline it counts from the line time', () => {
    const e = applyReportLine(listening(), line({ ts: at(100), kind: 'more', minutes: 2 }))
    assert.equal(e.deadlineAt, at(100 + 120))
  })
  test('the second more changes nothing', () => {
    const once = applyReportLine(withDeadline(300), line({ ts: at(100), kind: 'more', minutes: 3 }))
    assert.equal(applyReportLine(once, line({ ts: at(200), kind: 'more', minutes: 10 })), once)
  })
  test('keeps an existing phrase; from delivered and preparing', () => {
    const p = applyReportLine(withDeadline(300), line({ ts: at(2), kind: 'ack', text: 'editando' }))
    const e = applyReportLine(p, line({ ts: at(50), kind: 'more', minutes: 4, text: 'motivo' }))
    assert.equal(e.state, 'preparing')
    assert.equal(e.phrase, 'editando')
    assert.equal(e.history.length, p.history.length)
    const d = transition(withDeadline(300), 'delivered', at(2))
    const e2 = applyReportLine(d, line({ ts: at(50), kind: 'more', minutes: 4 }))
    assert.equal(e2.state, 'preparing')
  })
  test('only on live entries', () => {
    const s = applyReportLine(withDeadline(), line({ ts: at(2), kind: 'done', text: 'n' }))
    assert.equal(applyReportLine(s, line({ ts: at(3), kind: 'more', minutes: 3 })), s)
    const q = newEntry('s', 'claude', T0, undefined, { deadlineAt: at(300) })
    assert.equal(applyReportLine(q, line({ ts: at(3), kind: 'more', minutes: 3 })), q)
  })
})

describe('report: stop with background agents', () => {
  test('stop with background > 0 does not stop; it records the count and keeps the state', () => {
    const e = applyReportLine(withDeadline(), line({ ts: at(10), kind: 'stop', text: 'x', background: 2 }))
    assert.equal(e.state, 'listening')
    assert.equal(e.background, 2)
    assert.equal(e.note, undefined)
    assert.equal(isLive(e), true)
    assert.equal(derivedLabel(e, at(11)), 'Fechando agentes de fundo')
  })
  test('a later stop with background 0 stops and zeroes the count', () => {
    let e = applyReportLine(withDeadline(), line({ ts: at(10), kind: 'stop', background: 1 }))
    e = applyReportLine(e, line({ ts: at(20), kind: 'stop', text: 'fim', background: 0 }))
    assert.equal(e.state, 'stopped-silent')
    assert.equal(e.background, 0)
    assert.equal(e.note, 'fim')
  })
  test('stop without background behaves as before', () => {
    const e = applyReportLine(withDeadline(), line({ ts: at(10), kind: 'stop', text: 'fim' }))
    assert.equal(e.state, 'stopped-silent')
    assert.equal('background' in e, false)
  })
  test('a non-number background is a corrupt line', () => {
    const e = withDeadline()
    assert.equal(applyReportLine(e, line({ ts: at(10), kind: 'stop', background: 'two' })), e)
  })
  test('done clears withUser', () => {
    const e = applyReportLine(markWithUser(withDeadline(), true), line({ ts: at(10), kind: 'done', text: 'n' }))
    assert.equal(e.state, 'stopped')
    assert.equal('withUser' in e, false)
  })
})

describe('deadline helpers', () => {
  test('isLive', () => {
    const d = transition(listening(), 'delivered', at(2))
    assert.equal(isLive(listening()), true)
    assert.equal(isLive(d), true)
    assert.equal(isLive(transition(d, 'preparing', at(3))), true)
    assert.equal(isLive(newEntry('s', 'claude', T0)), false)
    assert.equal(isLive(transition(d, 'stopped', at(3))), false)
    assert.equal(isLive(transition(d, 'stopped-silent', at(3))), false)
  })
  test('dueEntries: at the deadline is due, a ms before is not; withUser stays due; no deadline never', () => {
    const a = { ...withDeadline(300), slotId: 'a' }
    const b = { ...markWithUser(withDeadline(300), true), slotId: 'b' }
    const c = { ...listening(), slotId: 'c' }
    const d = { ...transition(withDeadline(300), 'stopped', at(5)), slotId: 'd' }
    const batch: PauseBatch = { v: 1, id: 'b', createdAt: T0, state: 'pausing', entries: [a, b, c, d] }
    assert.deepEqual(dueEntries(batch, Date.parse(at(300)) - 1), [])
    assert.deepEqual(dueEntries(batch, at(300)).map((e) => e.slotId), ['a', 'b'])
    assert.deepEqual(dueEntries(batch, new Date(Date.parse(at(9999)))).map((e) => e.slotId), ['a', 'b'])
  })
  test('remainingMs', () => {
    assert.equal(remainingMs(withDeadline(300), at(100)), 200_000)
    assert.equal(remainingMs(withDeadline(300), at(301)), -1000)
    assert.equal(remainingMs(listening(), at(100)), undefined)
  })
  test('grantedMore is 0 without an extension', () => {
    assert.equal(grantedMore(listening()), 0)
  })
  test('markInterrupted: live -> stopped-silent with interruptedAt, no note and not confirmed; clears withUser', () => {
    const e = markInterrupted(markWithUser(withDeadline(), true), at(300))
    assert.equal(e.state, 'stopped-silent')
    assert.equal(e.interruptedAt, at(300))
    assert.deepEqual([e.note, e.unconfirmed], [undefined, 'interrupted'])
    assert.equal('withUser' in e, false)
    assert.match(derivedLabel(e, at(301)), /^Não deu para confirmar: a interrupção foi enviada/)
    assert.equal(derivedLabel(markUnconfirmed(e), at(301)), 'Interrompido no prazo')
    const s = transition(withDeadline(), 'stopped', at(5))
    assert.equal(markInterrupted(s, at(300)), s)
  })
  test('markGone: no process at the deadline is never an interrupt; not confirmed unless the exit was seen', () => {
    const lost = markGone(markWithUser(withDeadline(), true), at(300), false)
    assert.deepEqual([lost.state, lost.unconfirmed, 'interruptedAt' in lost, 'withUser' in lost], ['stopped-silent', 'exit', false, false])
    const seen = markGone(withDeadline(), at(300), true)
    assert.deepEqual([seen.state, 'unconfirmed' in seen, 'interruptedAt' in seen], ['stopped-silent', false, false])
    assert.equal(derivedLabel(seen, at(301)), 'Parou')
    const s = transition(withDeadline(), 'stopped', at(5))
    assert.equal(markGone(s, at(300), false), s)
  })
  test('markWithUser toggles the mark without changing the state', () => {
    const on = markWithUser(withDeadline(), true)
    assert.equal(on.withUser, true)
    assert.equal(on.state, 'listening')
    assert.equal(derivedLabel(on, at(2)), 'Com você')
    const off = markWithUser(on, false)
    assert.equal('withUser' in off, false)
    assert.equal(off.state, 'listening')
  })
})

describe('derivedLabel: deadline labels', () => {
  test('precedence: withUser > background > more; old labels otherwise', () => {
    const more = applyReportLine(withDeadline(), line({ ts: at(2), kind: 'more', minutes: 3 }))
    assert.equal(derivedLabel(more, at(3)), 'Pediu mais tempo')
    assert.equal(derivedLabel(more, at(2 + 400)), 'Pediu mais tempo')
    const bg = { ...more, background: 1 }
    assert.equal(derivedLabel(bg, at(3)), 'Fechando agentes de fundo')
    assert.equal(derivedLabel(markWithUser(bg, true), at(3)), 'Com você')
    assert.equal(derivedLabel({ ...listening(), background: 0 }, at(3)), 'Pedido enviado')
    const silent = transition(listening(), 'stopped-silent', at(3))
    assert.equal(derivedLabel(silent, at(4)), 'Parou')
    assert.equal(derivedLabel({ ...transition(listening(), 'stopped', at(3)), withUser: true, more: { minutes: 1, at: at(2) } }, at(4)), 'Parou')
    const p = transition(transition(withDeadline(), 'delivered', at(2)), 'preparing', at(3))
    assert.equal(derivedLabel(p, at(3 + 300)), 'Ainda finalizando')
  })
})
