// The pad "Computador"'s rules (extensions/computer/pad-rules.ts): the state it shows, the header's actions, the shortcut's
// line, and an agent's log entries. Pure.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { ComputerState } from '../../extensions/computer/control.ts'
import type { JournalEntry } from '../../extensions/computer/journal.ts'
import { agentOrder, argsText, countText, entryView, padBadge, padMenuRows, padStatus, shortcutHint, toolLabel, whenText } from '../../extensions/computer/pad-rules.ts'

const state = (over: Partial<ComputerState> = {}): ComputerState => ({
  control: 'agent', pausedAt: null, person: { active: false, at: null, hook: 'ok' }, turn: null, now: 1_000, ...over,
})
const at = (h: number, m: number, s: number, day = 28): number => new Date(2026, 10, day, h, m, s).getTime()

describe('padStatus', () => {
  test('offline, with the agents (idle and using now), paused, the person', () => {
    const off = padStatus(null, 0, 0)
    assert.equal(off.mode, 'offline')
    assert.equal(off.canPause || off.canResume, false)

    const idle = padStatus(state(), 1_000, 1_000)
    assert.deepEqual([idle.mode, idle.label, idle.canPause, idle.canResume, idle.refreshAt], ['agent', 'Com os agentes', true, false, null])

    const using = padStatus(state({ turn: { slotId: 's1', name: 'Sonda', since: 900, until: 4_000 } }), 1_000, 1_500)
    assert.equal(using.detail, 'Sonda está usando o computador agora.')
    assert.equal(using.refreshAt, 4_000)
    const lapsed = padStatus(state({ turn: { slotId: 's1', name: 'Sonda', since: 900, until: 4_000 } }), 1_000, 4_000)
    assert.equal(lapsed.detail, 'Os agentes usam o mouse e o teclado quando precisam.')

    const now = at(10, 5, 0)
    const paused = padStatus(state({ control: 'paused', pausedAt: now - 60_000, now }), now, now)
    assert.deepEqual([paused.mode, paused.label, paused.canPause, paused.canResume], ['paused', 'Pausado', false, true])
    assert.equal(paused.detail, 'Nenhum agente usa o mouse nem o teclado até você retomar. Pausado às 10:04:00.')

    const person = padStatus(state({ person: { active: true, at: 990, hook: 'ok' } }), 1_000, 1_000)
    assert.deepEqual([person.mode, person.label, person.canPause], ['person', 'Você está usando', true])
  })

  test('the badge flags only the pause', () => {
    assert.deepEqual(padBadge(padStatus(state({ control: 'paused', pausedAt: 1 }), 1_000, 1_000)), { attention: true, tooltip: 'Uso do computador pausado' })
    assert.equal(padBadge(padStatus(state(), 1_000, 1_000)), undefined)
  })

  test('the shortcut line', () => {
    assert.equal(shortcutHint(undefined), '')
    assert.equal(shortcutHint('Ctrl+Alt+Esc'), 'Ctrl+Alt+Esc pausa todos os agentes, de qualquer lugar.')
    assert.match(shortcutHint(null), /não foi registrado/)
  })
})

describe('log entries', () => {
  const entry = (over: Partial<JournalEntry> = {}): JournalEntry => ({
    at: at(9, 3, 7), tool: 'ComputerClick', args: { x: 120, y: 40 }, ok: true, result: 'clicou', ms: 85, control: 'agent', ...over,
  })

  test('ok, failed, refused; time, duration, thumbnails', () => {
    const now = at(9, 30, 0)
    assert.deepEqual(entryView(entry({ shots: ['1-2.jpg'] }), now), { when: '09:03:07', tool: 'Clique', args: 'x 120 · y 40', outcome: 'ok', text: 'clicou', ms: '85 ms', shots: ['1-2.jpg'] })
    const failed = entryView(entry({ ok: false, result: 'janela sumiu', ms: 1_250 }), now)
    assert.deepEqual([failed.outcome, failed.text, failed.ms], ['failed', 'Falhou: janela sumiu', '1,3 s'])
    const refused = entryView(entry({ ok: false, refused: 'person', result: 'x' }), now)
    assert.deepEqual([refused.outcome, refused.text], ['refused', 'Recusada: você estava usando'])
    assert.equal(entryView(entry({ refused: 'paused', ok: false }), now).text, 'Recusada: estava pausado')
    assert.equal(entryView(entry({ refused: 'turn', ok: false }), now).text, 'Recusada: outro agente estava usando')
  })

  test('another day shows the date', () => {
    assert.equal(whenText(at(23, 59, 1, 27), at(0, 1, 0, 28)), '27/11 23:59')
  })

  test('tool names and arguments', () => {
    assert.equal(toolLabel('ComputerType'), 'Digitar')
    assert.equal(toolLabel('ComputerNovo'), 'Novo')
    assert.equal(argsText({ text: 'olá', keys: ['a', 'b'], opts: { a: 1 }, none: null }), 'text "olá" · keys [2] · opts {…}')
    assert.ok(argsText({ text: 'x'.repeat(300) }).endsWith('…'))
    assert.equal(countText(1), '1 ação')
    assert.equal(countText(3), '3 ações')
  })

  test('agents with a log, most recent first', () => {
    const l = (slotId: string, total: number, lastAt: number) => ({ slotId, name: slotId, entries: [], total, lastAt })
    assert.deepEqual(agentOrder([l('a', 2, 10), l('b', 0, 99), l('c', 1, 20)]).map(x => x.slotId), ['c', 'a'])
  })
})

describe('pad: who paused', () => {
  test('an agent that paused is named; the person keeps the old text', () => {
    const now = at(10, 5, 0)
    const by = padStatus(state({ control: 'paused', pausedAt: now - 60_000, now, pausedBy: { kind: 'agent', slotId: 's1', name: 'Sonda' } }), now, now)
    assert.equal(by.detail, 'Nenhum agente usa o mouse nem o teclado até alguém retomar. Pausado por Sonda às 10:04:00.')
    const person = padStatus(state({ control: 'paused', pausedAt: now - 60_000, now, pausedBy: { kind: 'person' } }), now, now)
    assert.match(person.detail, /até você retomar\. Pausado às 10:04:00\.$/)
  })
})

describe('padMenuRows', () => {
  test('"Pausar" ↔ "Retomar" are one slot; with nothing to pause "Pausar" stays, disabled', () => {
    const face = (s: { canPause: boolean; canResume: boolean }) => padMenuRows(s).map(r => [r.id, r.slot, r.label, r.pin, r.disabled === true])
    assert.deepEqual(face({ canPause: true, canResume: false }), [['computer.pause', 'computer.pause-resume', 'Pausar', 'primary', false]])
    assert.deepEqual(face({ canPause: false, canResume: true }), [['computer.resume', 'computer.pause-resume', 'Retomar', 'highlight', false]])
    assert.deepEqual(face({ canPause: false, canResume: false }), [['computer.pause', 'computer.pause-resume', 'Pausar', 'primary', true]], 'offline: in place, disabled')
    assert.deepEqual(face(padStatus(null, 0, 0)), [['computer.pause', 'computer.pause-resume', 'Pausar', 'primary', true]])
  })
})
