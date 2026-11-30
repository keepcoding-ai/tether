// The Regency's model with efforts (extensions/regency/model.ts, `RegencyInput.efforts`): the decisions and "Conferir" in
// "Esperam você", the agents that only stopped folded into "N guias paradas" (and intact with efforts off), the "Efforts"
// section by status, and the effort's status seal on its channel's row.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  EFFORTS_DONE_OPEN, EFFORTS_FOLD, effortsOf, regencyModelOf, stalledOf, waitingOf,
  type EffortInput, type EffortsInput, type RegencyInput,
} from '../../extensions/regency/model.ts'
import type { DeskTree, TreePane } from '../../app/renderer/ext-api.ts'
import type { ChannelSummary } from '../../extensions/channels/daemon/requests.ts'

const pane = (id: string, extra: Partial<TreePane> = {}): TreePane => ({ id, type: 'note', icon: 'note', title: id, ...extra })
const channel = (id: string, extra: Partial<ChannelSummary> = {}): ChannelSummary => ({
  id, name: id, title: id, owner: { kind: 'user' }, members: 2, seenByUser: 0, createdAt: '2026-11-25T10:00:00Z', ...extra,
})
const tree = (): DeskTree => ({
  desks: [
    { id: 'd1', name: 'obra', color: 'blue', kind: 'queue', asleep: false, panes: [
      pane('a1', { type: 'agent', title: 'claude · conferente', attention: 'waiting' }),
      pane('b1', { type: 'browser', title: 'site', attention: 'waiting' }),
    ] },
  ],
})
const TODAY = Date.parse('2026-11-29T00:00:00')
const effort = (id: string, extra: Partial<EffortInput> = {}): EffortInput => ({
  id, title: `T ${id}`, status: 'doing', owner: 'a1', ownerName: 'conferente', openDecisions: 0, updated: '2026-11-29T10:00:00', ...extra,
})
const efforts = (extra: Partial<EffortsInput> = {}): EffortsInput => ({ efforts: [], decisions: [], todayStart: TODAY, folds: [], ...extra })
const input = (extra: Partial<RegencyInput> = {}): RegencyInput => ({
  desks: tree(), owners: { desk: {}, pane: {} },
  channels: [channel('c1')], channelMarks: { c1: { unread: 1, toMe: 1, asks: 0, owed: 0 } },
  agents: [{ id: 'a1', kind: 'claude', name: 'conferente' }], since: {}, collapsed: [], ...extra,
})

describe('regency with efforts: "Esperam você"', () => {
  test('one card per open decision, first, the oldest asked first; options carried; "Conferir" closes the list', () => {
    const w = waitingOf(input({ efforts: efforts({
      efforts: [effort('e1', { openDecisions: 2 }), effort('e2', { status: 'stalled', openDecisions: 1 }), effort('e3', { status: 'review' })],
      decisions: [
        { effortId: 'e1', id: 'd2', question: 'Telha ou laje?', options: ['Telha', 'Laje'], askedByName: 'bia', askedAt: '2026-11-29T09:00:00Z' },
        { effortId: 'e1', id: 'd1', question: 'Que cor?', askedByName: 'ana', askedAt: '2026-11-29T08:00:00Z' },
        { effortId: 'e2', id: 'd3', question: 'Seguimos?', askedByName: 'ana', askedAt: '2026-11-29T08:30:00Z' },
      ],
    }) }))
    assert.deepEqual(w.map(i => i.key), [
      'effort:e1:decision:d1', 'effort:e2:decision:d3', 'effort:e1:decision:d2',
      'pane:b1:seal', 'channel:c1:to-you',
      'effort:e3:review',
    ])
    const d2 = w.find(i => i.key === 'effort:e1:decision:d2')!
    assert.deepEqual(d2.target, { kind: 'effort', id: 'e1' })
    assert.deepEqual(d2.decision, { id: 'd2', question: 'Telha ou laje?', options: ['Telha', 'Laje'], askedByName: 'bia' })
    assert.equal(d2.label, 'T e1')
    assert.equal(d2.said, 'Telha ou laje?')
    assert.equal(w.find(i => i.key === 'effort:e1:decision:d1')!.decision!.options, undefined, 'no options: a short answer')
    assert.equal(w.at(-1)!.reason, 'review')
  })

  test('a decision of an effort the list does not know is left out', () => {
    const w = waitingOf(input({ efforts: efforts({ decisions: [{ effortId: 'zz', id: 'd', question: 'q', askedByName: 'x' }] }) }))
    assert.ok(!w.some(i => i.reason === 'decision'))
  })
})

describe('regency with efforts: the agents that only stopped', () => {
  test('with efforts on, an agent waiting leaves "Esperam você" for `stalled`; a seal and the channels stay', () => {
    const m = regencyModelOf(input({ efforts: efforts() }))
    assert.deepEqual(m.waiting.map(i => i.key), ['pane:b1:seal', 'channel:c1:to-you'])
    assert.deepEqual(m.stalled?.map(i => i.key), ['agent:a1:agent-waiting'])
  })

  test('with efforts off nothing changes: the agent waits as before and there is no `stalled` nor section', () => {
    const m = regencyModelOf(input())
    assert.deepEqual(m.waiting.map(i => i.key), ['agent:a1:agent-waiting', 'pane:b1:seal', 'channel:c1:to-you'])
    assert.equal(m.stalled, undefined)
    assert.equal(m.efforts, undefined)
    assert.equal(stalledOf(input()), undefined)
    assert.equal(m.conversations.open[0]!.effort, undefined)
    assert.equal('stalled' in m || 'efforts' in m, false, 'the model of before, key for key')
  })
})

describe('regency with efforts: the "Efforts" section', () => {
  const all = [
    effort('q', { status: 'queued' }), effort('d', { status: 'doing', openDecisions: 1 }), effort('s', { status: 'stalled' }),
    effort('r', { status: 'review' }), effort('t', { status: 'done' }), effort('old', { status: 'done', updated: '2026-11-20T10:00:00' }),
  ]

  test('five groups in the board order; "Concluído" holds only today\'s and starts folded; the open count leaves done out', () => {
    const s = effortsOf(input({ efforts: efforts({ efforts: all }) }))!
    assert.deepEqual(s.groups.map(g => [g.status, g.label, g.count, g.collapsed]), [
      ['queued', 'Na fila', 1, false], ['doing', 'Andando', 1, false], ['stalled', 'Parado', 1, false],
      ['review', 'Para conferir', 1, false], ['done', 'Concluído', 1, true],
    ])
    assert.equal(s.open, 4)
    assert.deepEqual(s.groups[4]!.rows, [])
    const d = s.groups[1]!.rows[0]!
    assert.deepEqual(d, { target: { kind: 'effort', id: 'd' }, title: 'T d', status: 'doing', owner: 'a1', ownerName: 'conferente', decisions: 1 })
  })

  test('the folds: a status folds its group, "done:open" opens Concluído, the section folds whole and keeps its counts', () => {
    let s = effortsOf(input({ efforts: efforts({ efforts: all, folds: ['doing', EFFORTS_DONE_OPEN] }) }))!
    assert.equal(s.groups[1]!.collapsed, true)
    assert.deepEqual(s.groups[1]!.rows, [])
    assert.deepEqual(s.groups[4]!.rows.map(r => r.target.id), ['t'])
    s = effortsOf(input({ efforts: efforts({ efforts: all, folds: [EFFORTS_FOLD] }) }))!
    assert.equal(s.collapsed, true)
    assert.ok(s.groups.every(g => g.rows.length === 0))
    assert.equal(s.groups[0]!.count, 1)
  })

  test('an effort\'s channel wears the effort\'s status beside its name (it stays in "Canais")', () => {
    const m = regencyModelOf(input({ efforts: efforts({ efforts: [effort('e1', { status: 'review', channel: 'c1' })] }) }))
    assert.deepEqual(m.conversations.open[0]!.effort, { id: 'e1', status: 'review', label: 'Para conferir' })
    assert.equal(m.conversations.open[0]!.linked, true, 'and is grouped as one, even before the summary is marked')
  })
})
