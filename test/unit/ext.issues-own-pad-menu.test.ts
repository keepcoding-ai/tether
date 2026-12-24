// The ⋯ of the own pads and their picker (own-pad-rules.ts): which rows show for a view with and without an issue, the stable ids, the pick's rows.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { isOpenForPad, ownMenu, ownPickItems, OWN_ROW } from '../../extensions/issues/renderer/own-pad-rules.ts'
import { manifest } from '../../extensions/issues/manifest.ts'

let n = 0
const mk = (o: { id: string; title?: string; ownerName?: string; owner?: string; stage?: 'planning' | 'closed'; updated?: string; hibernated?: true; suspended?: true }) => ({
  id: o.id, number: ++n, title: o.title ?? `t-${o.id}`, stage: o.stage ?? 'planning', updated: o.updated ?? '2026-12-10T10:00:00.000Z',
  ...(o.ownerName ? { ownerName: o.ownerName } : {}), ...(o.hibernated ? { pause: { kind: 'hibernated' } } : {}), ...(o.suspended ? { pause: { kind: 'suspended' } } : {}), ...(o.owner ? { owner: o.owner } : {}),
}) as never

describe('the ⋯ of the own pads', () => {
  test('with no issue only the pick shows', () => {
    assert.deepEqual(ownMenu(false).map((r) => r.id), [OWN_ROW.pick])
  })
  test('with an issue: pick, open as a tab, take out, in that order', () => {
    assert.deepEqual(ownMenu(true).map((r) => r.act), ['pick', 'openTab', 'remove'])
  })
  test('the ids are the ones a person can pin and never change', () => {
    assert.deepEqual(OWN_ROW, { pick: 'issues.own-pick', openTab: 'issues.own-open-tab', remove: 'issues.own-remove' })
  })
})

describe('the picker', () => {
  test('lists the issues not paused, the moved last first, with title and the owner mark', () => {
    const items = ownPickItems([
      mk({ id: 'a', title: 'Velha', ownerName: 'Ana', owner: 'slot-a', updated: '2026-12-01T00:00:00.000Z' }),
      mk({ id: 'b', title: 'Nova', updated: '2026-12-09T00:00:00.000Z' }),
      mk({ id: 'c', stage: 'closed' }),
      mk({ id: 'd', hibernated: true }),
      mk({ id: 'e', suspended: true }),
    ], () => 42)
    assert.deepEqual(items.map((i) => i.value), ['b', 'a'])
    assert.ok(items[0]!.label.endsWith('Nova'))
    assert.deepEqual([items[0]!.letter, items[0]!.hue], ['?', 0])
    assert.deepEqual([items[1]!.letter, items[1]!.hue], ['A', 42])
  })
  test('the rule still keeps a suspended issue on show', () => {
    assert.equal(isOpenForPad(mk({ id: 'e', suspended: true })), true)
  })
})

describe('the manifest', () => {
  test('declares the two pads with their scopes, sides and icons', () => {
    const pads = manifest.contributes?.pads ?? []
    const by = (id: string) => pads.find((p) => p.id === id)
    assert.deepEqual([by('issues.tab-issue')?.scope, by('issues.tab-issue')?.defaultSide, by('issues.tab-issue')?.icon], ['panel', 'left', 'clipboard-text'])
    assert.deepEqual([by('issues.desk-issue')?.scope, by('issues.desk-issue')?.defaultSide, by('issues.desk-issue')?.icon], ['desk', 'right', 'clipboard-text'])
    assert.equal(by('issues.list')?.icon, 'flag')
  })
})
