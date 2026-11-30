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
    assert.deepEqual([...GROUP_IDS], ['star', 'talk', 'desk', 'effort', 'effort-done', 'closed'])
    assert.deepEqual(GROUP_IDS.map(g => GROUP_LABELS[g]), ['Favoritos', 'Conversas', 'Mesas', 'Efforts', 'Efforts concluídos', 'Encerrados'])
  })

  test('closed beats everything; then the star; then desk, then linked; the rest is talk', () => {
    const f = (o: Partial<Parameters<typeof groupOf>[0]>) => groupOf({ closed: false, starred: false, desk: false, linked: false, ...o })
    assert.equal(f({ closed: true, starred: true, desk: true, linked: true }), 'closed')
    assert.equal(f({ starred: true, desk: true, linked: true }), 'star')
    assert.equal(f({ starred: true }), 'star')
    assert.equal(f({ desk: true, linked: true }), 'desk')
    assert.equal(f({ linked: true }), 'effort')
    assert.equal(f({}), 'talk')
  })

  test('effort-done counts only for a linked, open channel without a desk and without a star', () => {
    const f = (o: Partial<Parameters<typeof groupOf>[0]>) => groupOf({ closed: false, starred: false, desk: false, linked: false, effortDone: true, ...o })
    assert.equal(f({ linked: true }), 'effort-done')
    assert.equal(f({ linked: true, effortDone: false }), 'effort')
    assert.equal(f({}), 'talk', 'not linked')
    assert.equal(f({ linked: true, closed: true }), 'closed')
    assert.equal(f({ linked: true, desk: true }), 'desk')
    assert.equal(f({ linked: true, starred: true }), 'star')
  })

  test('Favoritos hold the three kinds in the order of the name; a closed starred channel is in Encerrados; summaries never make effort-done', () => {
    const at = { at: 'x', by: 'user' }
    const groups = groupChannels([
      ch('1', 'zeta', { starred: true }), ch('2', 'beta', { starred: true, desk: 'd1' }), ch('3', 'alfa', { starred: true, linked: true }),
      ch('4', 'fechado', { starred: true, closed: at }), ch('5', 'eff', { linked: true }), ch('6', 'solta'),
    ])
    assert.deepEqual(groups.map(g => g.id), ['star', 'talk', 'effort', 'closed'])
    assert.deepEqual(names(groups[0]!.rows), ['alfa', 'beta', 'zeta'])
    assert.deepEqual(names(groups[3]!.rows), ['fechado'])
    assert.equal(groups[0]!.label, 'Favoritos')
    assert.equal(groupChannels([ch('9', 'x', { linked: true })]).some(g => g.id === 'effort-done'), false)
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
    const row = (id: string, name: string, o: { closed?: boolean; desk?: object; linked?: true; starred?: true } = {}) =>
      ({ target: { id }, name, closed: o.closed ?? false, ...(o.desk ? { desk: o.desk } : {}), ...(o.linked ? { linked: o.linked } : {}), ...(o.starred ? { starred: o.starred } : {}) })
    const groups = groupRows([
      row('1', 'b'), row('2', 'a', { linked: true }), row('3', 'c', { desk: {}, linked: true }), row('4', 'd', { closed: true, desk: {} }),
      row('5', 'e', { starred: true, linked: true }), row('6', 'f', { closed: true, starred: true }),
    ], convFacts)
    assert.deepEqual(groups.map(g => [g.id, g.rows.map(r => r.target.id)]), [['star', ['5']], ['talk', ['1']], ['desk', ['3']], ['effort', ['2']], ['closed', ['4', '6']]])
  })

  test('the Regency may fill effortDone on top of convFacts', () => {
    const r = { target: { id: '1' }, name: 'a', closed: false, linked: true as const }
    const groups = groupRows([r], x => ({ ...convFacts(x), effortDone: true }))
    assert.deepEqual(groups.map(g => g.id), ['effort-done'])
  })
})

function memory(initial?: string): FoldStorage & { data: Map<string, string> } {
  const data = new Map<string, string>(initial === undefined ? [] : [[FOLDS_KEY, initial]])
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) } }
}

describe('groups: the guard of the choice', () => {
  test('defaults: Encerrados and Efforts concluídos start folded, the others open', () => {
    const f = createGroupFolds({ storage: () => memory() })
    assert.deepEqual(GROUP_IDS.map(g => f.isClosed(g)), [false, false, false, false, true, true])
  })

  test('a choice kept by the first version still holds, and a group that did not exist takes its default', () => {
    const open = createGroupFolds({ storage: () => memory('[]') })
    assert.deepEqual(GROUP_IDS.map(g => [g, open.isClosed(g)]), [['star', false], ['talk', false], ['desk', false], ['effort', false], ['effort-done', true], ['closed', false]])
    const some = createGroupFolds({ storage: () => memory('["closed","talk"]') })
    assert.deepEqual(GROUP_IDS.map(g => some.isClosed(g)), [false, true, false, false, true, true])
    const folded = createGroupFolds({ storage: () => memory('["effort"]') })
    assert.deepEqual(GROUP_IDS.map(g => folded.isClosed(g)), [false, false, false, true, true, false])
  })

  test('opening a group that starts folded, and then folding it again, are kept apart from "never chosen"', () => {
    const s = memory()
    const f = createGroupFolds({ storage: () => s })
    f.set('effort-done', false)
    assert.deepEqual(JSON.parse(s.data.get(FOLDS_KEY)!), ['closed', 'open:effort-done'])
    assert.equal(createGroupFolds({ storage: () => s }).isClosed('effort-done'), false)
    assert.equal(createGroupFolds({ storage: () => s }).isClosed('closed'), true)
    f.set('effort-done', true)
    assert.deepEqual(JSON.parse(s.data.get(FOLDS_KEY)!), ['effort-done', 'closed'])
    assert.equal(createGroupFolds({ storage: () => s }).isClosed('effort-done'), true)
    f.set('star', true)
    assert.equal(createGroupFolds({ storage: () => s }).isClosed('star'), true)
    f.set('star', false)
    assert.equal(createGroupFolds({ storage: () => s }).isClosed('star'), false)
  })

  test('going back to the first version reads the same choice: what it does not know is dropped, and what it writes is read here', () => {
    const s = memory()
    const f = createGroupFolds({ storage: () => s })
    f.set('effort-done', false)
    f.set('talk', true)
    // The first version's reader: an array of known first-version ids; everything else is dropped.
    const first = new Set(['talk', 'desk', 'effort', 'closed'])
    const readBack = (JSON.parse(s.data.get(FOLDS_KEY)!) as string[]).filter(x => first.has(x))
    assert.deepEqual(readBack.sort(), ['closed', 'talk'])
    // And what that version writes back (no marks) is read again by this one: the group it never knew goes back to its default.
    s.data.set(FOLDS_KEY, JSON.stringify(['talk']))
    const again = createGroupFolds({ storage: () => s })
    assert.equal(again.isClosed('effort-done'), true)
    assert.equal(again.isClosed('closed'), false)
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
    assert.deepEqual(GROUP_IDS.map(g => again.isClosed(g)), [false, true, false, false, true, false])
    again.set('talk', false)
    assert.equal(createGroupFolds({ storage: () => s }).isClosed('closed'), false, 'Encerrados stays open: the empty set is kept')
  })

  test('junk in the storage falls back to the default; unknown ids are dropped', () => {
    for (const junk of ['{', 'null', '"closed"', '{"closed":true}', '42']) {
      assert.equal(createGroupFolds({ storage: () => memory(junk) }).isClosed('closed'), true, junk)
      assert.equal(createGroupFolds({ storage: () => memory(junk) }).isClosed('talk'), false, junk)
    }
    const f = createGroupFolds({ storage: () => memory('["talk","nope",3,"desk"]') })
    assert.deepEqual(GROUP_IDS.map(g => f.isClosed(g)), [false, true, true, false, true, false])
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
