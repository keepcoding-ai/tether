// The groups of the channel lists (renderer/channel-groups.ts): the one rule, the one order and the one guard of the choice.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  channelGroupFolds, convFacts, createGroupFolds, FOLDS_KEY, groupChannels, groupHeadLabel, groupOf, groupRows, GROUP_IDS, GROUP_LABELS, type FoldStorage,
} from '../../extensions/channels/renderer/channel-groups.ts'
import type { ChannelSummary } from '../../extensions/channels/daemon/requests.ts'

const ch = (id: string, name: string, extra: Partial<ChannelSummary> = {}): ChannelSummary => ({
  id, name, title: name, owner: { kind: 'user' }, members: 0, seenByUser: 0, createdAt: '', ...extra,
})
const names = (rows: readonly ChannelSummary[]): string[] => rows.map(r => r.name)

describe('groups: the rule', () => {
  test('ids, labels and order are fixed', () => {
    assert.deepEqual([...GROUP_IDS], ['talk', 'desk', 'effort', 'closed'])
    assert.deepEqual(GROUP_IDS.map(g => GROUP_LABELS[g]), ['Conversas', 'Mesas', 'Efforts', 'Encerrados'])
  })

  test('closed beats everything; then desk, then linked; the rest is talk', () => {
    assert.equal(groupOf({ closed: true, desk: true, linked: true }), 'closed')
    assert.equal(groupOf({ closed: false, desk: true, linked: true }), 'desk')
    assert.equal(groupOf({ closed: false, desk: false, linked: true }), 'effort')
    assert.equal(groupOf({ closed: false, desk: false, linked: false }), 'talk')
  })

  test('summaries: closed desk channel and closed effort channel land in Encerrados; empty groups are left out', () => {
    const at = { at: 'x', by: 'user' }
    const groups = groupChannels([
      ch('1', 'mesa-velha', { desk: 'd1', closed: at }), ch('2', 'effort-velho', { linked: true, closed: at }),
      ch('3', 'conversa'), ch('4', 'da-mesa', { desk: 'd1' }),
    ])
    assert.deepEqual(groups.map(g => g.id), ['talk', 'desk', 'closed'])
    assert.deepEqual(groups.map(g => g.label), ['Conversas', 'Mesas', 'Encerrados'])
    assert.deepEqual(names(groups[2]!.rows), ['effort-velho', 'mesa-velha'])
    assert.deepEqual(groupChannels([]), [])
  })

  test('order: case and accents do not tell names apart, 2 comes before 10, ties go by id', () => {
    const [g] = groupChannels([ch('a', 'canal 10'), ch('b', 'zeta'), ch('c', 'canal 2'), ch('d', 'Água'), ch('e', 'abacate'), ch('g', 'Bola'), ch('f', 'agua')])
    assert.deepEqual(g!.rows.map(r => r.id), ['e', 'd', 'f', 'g', 'c', 'a', 'b'].map(x => x))
    assert.deepEqual(names(g!.rows), ['abacate', 'Água', 'agua', 'Bola', 'canal 2', 'canal 10', 'zeta'])
  })

  test('a header says its label, its count and its notes', () => {
    assert.equal(groupHeadLabel({ label: 'Mesas', rows: [1] }), 'Mesas, 1 canal')
    assert.equal(groupHeadLabel({ label: 'Efforts', rows: [1, 2] }, ['#obra escolhido']), 'Efforts, 2 canais, #obra escolhido')
  })

  test('Regency rows: closed is a boolean, desk an object, linked a mark', () => {
    const row = (id: string, name: string, o: { closed?: boolean; desk?: object; linked?: true } = {}) =>
      ({ target: { id }, name, closed: o.closed ?? false, ...(o.desk ? { desk: o.desk } : {}), ...(o.linked ? { linked: o.linked } : {}) })
    const groups = groupRows([row('1', 'b'), row('2', 'a', { linked: true }), row('3', 'c', { desk: {}, linked: true }), row('4', 'd', { closed: true, desk: {} })], convFacts)
    assert.deepEqual(groups.map(g => [g.id, g.rows.map(r => r.target.id)]), [['talk', ['1']], ['desk', ['3']], ['effort', ['2']], ['closed', ['4']]])
  })
})

function memory(initial?: string): FoldStorage & { data: Map<string, string> } {
  const data = new Map<string, string>(initial === undefined ? [] : [[FOLDS_KEY, initial]])
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) } }
}

describe('groups: the guard of the choice', () => {
  test('defaults: only Encerrados starts folded', () => {
    const f = createGroupFolds({ storage: () => memory() })
    assert.deepEqual(GROUP_IDS.map(g => f.isClosed(g)), [false, false, false, true])
  })

  test('opening Encerrados and folding another group are both kept and read again', () => {
    const s = memory()
    const f = createGroupFolds({ storage: () => s })
    let heard = 0
    f.onDidChange(() => { heard++ })
    f.set('closed', false)
    f.set('talk', true)
    f.set('talk', true)
    assert.equal(heard, 2, 'a repeated choice is not a change')
    const again = createGroupFolds({ storage: () => s })
    assert.deepEqual(GROUP_IDS.map(g => again.isClosed(g)), [true, false, false, false])
    again.set('talk', false)
    assert.equal(createGroupFolds({ storage: () => s }).isClosed('closed'), false, 'Encerrados stays open: the empty set is kept')
  })

  test('junk in the storage falls back to the default; unknown ids are dropped', () => {
    for (const junk of ['{', 'null', '"closed"', '{"closed":true}', '42']) {
      assert.equal(createGroupFolds({ storage: () => memory(junk) }).isClosed('closed'), true, junk)
      assert.equal(createGroupFolds({ storage: () => memory(junk) }).isClosed('talk'), false, junk)
    }
    const f = createGroupFolds({ storage: () => memory('["talk","nope",3,"desk"]') })
    assert.deepEqual(GROUP_IDS.map(g => f.isClosed(g)), [true, true, false, false])
    f.set('nope' as 'talk', true)
    assert.equal(f.isClosed('nope' as 'talk'), false)
  })

  test('a storage that throws, or none, keeps the choice in memory', () => {
    const boom: FoldStorage = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('full') } }
    const f = createGroupFolds({ storage: () => boom })
    assert.equal(f.isClosed('closed'), true)
    f.set('closed', false)
    assert.equal(f.isClosed('closed'), false)
    const thrower = createGroupFolds({ storage: () => { throw new Error('no storage') } })
    thrower.set('desk', true)
    assert.equal(thrower.isClosed('desk'), true)
    const none = createGroupFolds({ storage: () => undefined })
    none.set('talk', true)
    assert.equal(none.isClosed('talk'), true)
  })

  test('the shared instance exists (and the module touched no storage at load)', () => {
    assert.equal(typeof channelGroupFolds.isClosed, 'function')
  })

  test('a listener is undone by dispose', () => {
    const f = createGroupFolds({ storage: () => memory() })
    let n = 0
    const sub = f.onDidChange(() => { n++ })
    f.set('talk', true)
    sub.dispose()
    f.set('talk', false)
    assert.equal(n, 1)
  })
})
