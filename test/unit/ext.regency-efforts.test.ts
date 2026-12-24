// The Regency's model with efforts (extensions/regency/model.ts, `RegencyInput.efforts`): the decisions and "Conferir" in
// "Esperam você", the agents that only stopped folded into "N guias paradas" (and intact with efforts off), the "Efforts"
// section by status, and the effort's status seal on its channel's row.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  ARCHIVE_BLOCK, conversationsOf, doneList, doneViewOf, EFFORTS_DONE_OPEN, EFFORTS_FOLD, effortsOf, modelSignature, regencyModelOf, stalledOf, waitingOf,
  type EffortInput, type EffortsInput, type RegencyInput,
} from '../../extensions/regency/model.ts'
import type { Decision, Summary } from '../../extensions/efforts/rules.ts'
import type { EffortsClient } from '../../extensions/efforts/renderer/client.ts'
import { createEffortSource } from '../../extensions/efforts/renderer/embed-source.ts'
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

test('a line says its channel is on its way until it is listed; a listed one, open or closed, is its channel', () => {
  const rowOf = (e: EffortInput) => effortsOf(input({
    channels: [channel('c1'), channel('c2', { closed: { at: '2026-11-29T10:00:00Z', by: 'user' } } as Partial<ChannelSummary>)],
    efforts: efforts({ efforts: [e] }),
  }))!.groups.find(g => g.status === 'doing')!.rows[0]!
  const soon = rowOf(effort('e1', { channelSoon: true }))
  assert.deepEqual([soon.channel, soon.channelSoon], [undefined, true], 'being made')
  const unlisted = rowOf(effort('e1', { channel: 'c9', channelSoon: true }))
  assert.deepEqual([unlisted.channel, unlisted.channelSoon], [undefined, true], 'not listed yet')
  for (const id of ['c1', 'c2']) {
    const known = rowOf(effort('e1', { channel: id }))
    assert.deepEqual([known.channel, 'channelSoon' in known], [id, false])
  }
  assert.equal('channelSoon' in rowOf(effort('e1')), false, 'no channel')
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

  test('five groups in the board order; "Concluído" holds every done one and starts folded; the open count leaves done out', () => {
    const s = effortsOf(input({ efforts: efforts({ efforts: all }) }))!
    assert.deepEqual(s.groups.map(g => [g.status, g.label, g.count, g.collapsed]), [
      ['queued', 'Na fila', 1, false], ['doing', 'Andando', 1, false], ['stalled', 'Parado', 1, false],
      ['review', 'Para conferir', 1, false], ['done', 'Concluído', 2, true],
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
    assert.deepEqual(s.groups[4]!.rows.map(r => r.target.id), ['t', 'old'])
    s = effortsOf(input({ efforts: efforts({ efforts: all, folds: [EFFORTS_FOLD] }) }))!
    assert.equal(s.collapsed, true)
    assert.ok(s.groups.every(g => g.rows.length === 0))
    assert.equal(s.groups[0]!.count, 1)
  })

  test('an effort\'s channel carries the effort\'s status; its line is the effort\'s, out of "Canais"', () => {
    const m = regencyModelOf(input({ efforts: efforts({ efforts: [effort('e1', { status: 'review', channel: 'c1' })] }) }))
    assert.deepEqual(m.conversations.open[0]!.effort, { id: 'e1', status: 'review', label: 'Para conferir' })
    assert.equal(m.conversations.open[0]!.linked, true, 'and is grouped as one, even before the summary is marked')
    assert.equal(m.conversations.open[0]!.elsewhere, 'effort')
  })
})

// The feed from the efforts' client to the model: an edit that leaves the count of open decisions alone still reaches the card.
describe('regency with efforts: an edited decision reaches the card', () => {
  const summary = (updated: string): Summary => ({
    id: 'e1', title: 'T e1', status: 'doing', owner: 'a1', ownerName: 'conferente', labels: [], openDecisions: 1,
    question: { id: 'd1', text: 'Qual?', askedByName: 'ana' }, attachments: 0, updated, updatedBy: 'user',
  } as Summary)
  const setup = () => {
    let sum = summary('2026-11-29T10:00:00.000Z')
    let disk: Decision = { id: 'd1', question: 'Qual?', options: ['a', 'b'], askedBy: 'a1', askedByName: 'ana', askedAt: '2026-11-29T09:00:00Z' }
    const reads: number[] = []
    const answers: Array<Record<string, unknown>> = []
    let fail = false
    const listeners = new Set<(c: unknown) => void>()
    const client = {
      loaded: true,
      list: () => [sum],
      get: () => sum,
      onDidChange: (l: (c: unknown) => void) => { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
      request: async (name: string, args: Record<string, unknown>) => {
        if (name === 'read') { reads.push(1); return { decisions: [structuredClone(disk)] } }
        answers.push(args)
        if (fail) throw new Error('A pergunta mudou. Confira e responda de novo.')
        return {}
      },
    } as unknown as EffortsClient
    const source = createEffortSource({ client, open: () => {}, create: async () => {}, workbench: () => ({ id: 'w', component: 'c', tabComponent: 't', title: 'T', params: {} }) })
    const fire = (): void => { for (const l of [...listeners]) l({ kind: 'effort', id: 'e1' }) }
    const settle = (): Promise<void> => new Promise(r => setTimeout(r, 20))
    return {
      source, reads, answers, fire, settle,
      edit: (d: Decision, updated: string) => { disk = d; sum = summary(updated) },
      fail: (v: boolean) => { fail = v },
      input: () => input({ efforts: efforts({
        efforts: [effort('e1', { openDecisions: 1 })],
        decisions: source.decisions().map(d => ({ effortId: d.effortId, id: d.id, question: d.question, askedByName: d.askedByName, askedAt: d.askedAt, rev: d.rev, ...(d.options ? { options: [...d.options] } : {}) })),
      }) }),
    }
  }

  test('only `updated` moves (same count of open ones): the decision is read again, and the model carries the rev and the options', async () => {
    const t = setup()
    t.fire(); await t.settle()
    assert.equal(t.reads.length, 1)
    const before = t.input()
    assert.equal(waitingOf(before).find(i => i.reason === 'decision')!.decision!.rev, 0)
    t.edit({ id: 'd1', question: 'Qual?', options: ['a', 'b', 'c'], askedBy: 'a1', askedByName: 'ana', askedAt: '2026-11-29T09:00:00Z', rev: 1 }, '2026-11-29T10:05:00.000Z')
    t.fire(); await t.settle()
    assert.equal(t.reads.length, 2, 'read again')
    const after = t.input()
    const card = waitingOf(after).find(i => i.reason === 'decision')!.decision!
    assert.deepEqual([card.rev, card.options], [1, ['a', 'b', 'c']])
    assert.notEqual(modelSignature(regencyModelOf(before)), modelSignature(regencyModelOf(after)), 'the repaint signature changes with only the rev and the options')
    // Only the rev (same text and options) also changes the signature.
    const sameText = { ...after.efforts!, decisions: after.efforts!.decisions.map(d => ({ ...d, rev: 2 })) }
    assert.notEqual(modelSignature(regencyModelOf(after)), modelSignature(regencyModelOf({ ...after, efforts: sameText })))
  })

  test('the answer carries the rev shown; a refused one reads the decisions again so the card is the new one', async () => {
    const t = setup()
    t.fire(); await t.settle()
    assert.deepEqual(await t.source.answer('e1', 'd1', { choice: 1, rev: 0 }), { ok: true })
    assert.equal(t.answers[0]!.rev, 0)
    // Edited under the card, and the read after the edit failed once (the card stayed old): the refusal fixes it.
    t.edit({ id: 'd1', question: 'Nova?', askedBy: 'a1', askedByName: 'ana', askedAt: '2026-11-29T09:00:00Z', rev: 1 }, '2026-11-29T10:05:00.000Z')
    t.fail(true)
    const n = t.reads.length
    const r = await t.source.answer('e1', 'd1', { answer: 'x', rev: 0 })
    assert.ok('refusal' in r && /A pergunta mudou/.test(r.refusal))
    await t.settle()
    assert.ok(t.reads.length > n, 'read again after the refusal')
    assert.deepEqual([t.source.decisions()[0]!.question, t.source.decisions()[0]!.rev], ['Nova?', 1])
  })
})

describe('regency done lists: 5 latest, "Ver todos", the archive', () => {
  const NOW = Date.parse('2026-11-29T12:00:00Z')
  const ago = (days: number): string => new Date(NOW - days * 86_400_000).toISOString()
  const done = (id: string, days: number): EffortInput => effort(id, { status: 'done', closedAt: ago(days), updated: ago(0) })
  const groupOfDone = (list: EffortInput[]) => effortsOf(input({ now: NOW, efforts: efforts({ efforts: list, folds: [EFFORTS_DONE_OPEN] }) }))!.groups[4]!

  test('newest first by the closing date; the short view draws 5 and "Ver todos" counts them all', () => {
    const g = groupOfDone([done('old', 30), ...[6, 1, 2, 3, 4, 5].map(d => done(`e${d}`, d))])
    assert.deepEqual(g.rows.map(r => r.target.id), ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'old'])
    assert.equal(g.recent, 6)
    assert.equal(g.count, 7)
    assert.deepEqual(doneViewOf(g.count, g.recent!, 0), { recent: 5, archive: 0, older: 0, all: true })
    assert.deepEqual(doneViewOf(g.count, g.recent!, 1), { recent: 6, archive: 1, older: 0, all: false })
  })

  test('the archive comes in blocks of 20', () => {
    assert.equal(ARCHIVE_BLOCK, 20)
    assert.deepEqual(doneViewOf(28, 6, 1), { recent: 6, archive: 20, older: 2, all: false })
    assert.deepEqual(doneViewOf(28, 6, 2), { recent: 6, archive: 22, older: 0, all: false })
  })

  test('nothing recent but an archive: no row, the link stays; 5 or fewer recent and no archive: no link', () => {
    const g = groupOfDone([done('a', 8), done('b', 9)])
    assert.equal(g.recent, 0)
    assert.deepEqual(doneViewOf(g.count, 0, 0), { recent: 0, archive: 0, older: 0, all: true })
    assert.equal(doneViewOf(5, 5, 0).all, false)
    assert.equal(doneViewOf(0, 0, 0).all, false)
  })

  test('channels: a closed one is dated by its closing, a done effort\'s by the effort; the old ones are the archive', () => {
    const channels = [
      channel('x', { closed: { at: ago(10), by: 'user' } } as Partial<ChannelSummary>),
      channel('y', { closed: { at: ago(1), by: 'user' } } as Partial<ChannelSummary>),
      channel('z', { linked: true } as Partial<ChannelSummary>),
    ]
    const c = conversationsOf(input({ now: NOW, channels, efforts: efforts({ todayStart: NOW, efforts: [done('e', 3)].map(e => ({ ...e, channel: 'z', updated: ago(3) })) }) }))
    assert.deepEqual([c.open[0]!.effortDone, c.open[0]!.doneAt], [true, ago(3)])
    const l = doneList(c.closed, r => r.doneAt, NOW)
    assert.deepEqual([l.rows.map(r => r.target.id), l.recent], [['y', 'x'], 1])
  })
})
