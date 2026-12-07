import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { railBadge, railCounts } from '../../app/shared/rail-badge.ts'
import { padBadge as browserBadge, buildPad, type PadTab } from '../../extensions/browser/pad-rules.ts'
import { padBadge as computerBadge, type PadStatus } from '../../extensions/computer/pad-rules.ts'
import { procBadge } from '../../extensions/processes/proc-rules.ts'

const words = { asking: (n: number) => `${n} pedem`, active: (n: number) => `${n} ativos` }

describe('rail badge: attention, else active, else none; ended never counts', () => {
  test('attention wins, in the attention tone', () => {
    assert.deepEqual(railBadge(2, 9, words), { count: 2, attention: true, tooltip: '2 pedem' })
  })
  test('nothing asks: the active ones, neutral', () => {
    assert.deepEqual(railBadge(0, 4, words), { count: 4, attention: false, tooltip: '4 ativos' })
  })
  test('both zero: no badge', () => {
    assert.equal(railBadge(0, 0, words), undefined)
  })
  test('ended items count in neither number', () => {
    const c = railCounts([{ asks: true, ended: true }, { active: true, ended: true }, { active: true }, { asks: true }])
    assert.deepEqual(c, { attention: 1, active: 1 })
    assert.deepEqual(railCounts([{ asks: true, ended: true }, { active: true, ended: true }]), { attention: 0, active: 0 })
  })
  test('processes: 45 ended and 4 running show 4, neutral', () => {
    assert.deepEqual(procBadge(0, 4), { count: 4, attention: false, tooltip: '4 processos rodando' })
    assert.equal(procBadge(0, 0), undefined)
    assert.equal(procBadge(1, 4)?.attention, true)
  })
  test('computer: paused asks; running sessions are neutral', () => {
    const st = (mode: PadStatus['mode']): PadStatus => ({ mode, label: '', detail: '', canPause: true, canResume: false, refreshAt: null })
    assert.deepEqual(computerBadge(st('paused'), 0, 3), { count: 1, attention: true, tooltip: 'Uso do computador pausado' })
    assert.deepEqual(computerBadge(st('agent'), 0, 2), { count: 2, attention: false, tooltip: '2 sessões em uso agora' })
    assert.equal(computerBadge(st('agent'), 0, 0), undefined)
  })
  test('browser: an ended agent\'s tabs never count', () => {
    const tab = (tabId: string, ownerSlotId: string): PadTab => ({ tabId, ownerSlotId, control: 'agent', asking: false } as unknown as PadTab)
    const agentOf = (s: string) => (s === 'live' ? { name: 'Vivo', alive: true } : { name: 'Morto', alive: false }) as never
    const m = buildPad([tab('a', 'live'), tab('b', 'live'), tab('c', 'dead'), tab('d', 'dead')], agentOf)
    assert.deepEqual(browserBadge(m), { count: 2, attention: false, tooltip: '2 guias abertas dos agentes' })
  })
})
