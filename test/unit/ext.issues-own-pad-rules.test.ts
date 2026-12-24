// The rule of the own pads (extensions/issues/renderer/own-pad-rules.ts): which issue a panel's or a desk's view shows, and the saved pick.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { isOpenForPad, parseOwnPick, ruleForDesk, ruleForPanel, shownIssue, type PadIssue } from '../../extensions/issues/renderer/own-pad-rules.ts'

let n = 0
const mk = (o: Partial<PadIssue> & { id: string }): PadIssue => ({ number: ++n, stage: 'planning', updated: '2026-12-10T10:00:00.000Z', ...o }) as PadIssue
const id = (s: PadIssue | undefined): string | undefined => s?.id

describe('Issue da guia', () => {
  test('no agent: none', () => {
    assert.equal(ruleForPanel([mk({ id: 'a', owner: 's1' })], undefined), undefined)
  })
  test('the one doing wins over a more recent one that is not', () => {
    const list = [mk({ id: 'a', owner: 's1', stage: 'doing', updated: '2026-12-01T00:00:00.000Z' }), mk({ id: 'b', owner: 's1', stage: 'planning', updated: '2026-12-09T00:00:00.000Z' })]
    assert.equal(id(ruleForPanel(list, 's1')), 'a')
  })
  test('several doing: the moved last; none doing: the moved last', () => {
    const doing = [mk({ id: 'a', owner: 's1', stage: 'doing', updated: '2026-12-01T00:00:00.000Z' }), mk({ id: 'b', owner: 's1', stage: 'doing', updated: '2026-12-02T00:00:00.000Z' })]
    assert.equal(id(ruleForPanel(doing, 's1')), 'b')
    const idle = [mk({ id: 'c', owner: 's1', stage: 'presenting', updated: '2026-12-03T00:00:00.000Z' }), mk({ id: 'd', owner: 's1', updated: '2026-12-05T00:00:00.000Z' })]
    assert.equal(id(ruleForPanel(idle, 's1')), 'd')
  })
  test('none doing: the impeded one wins over a more recent one, unless it is at rest', () => {
    const stuck = mk({ id: 'a', owner: 's1', stage: 'impeded', updated: '2026-12-01T00:00:00.000Z' }), next = mk({ id: 'b', owner: 's1', updated: '2026-12-09T00:00:00.000Z' })
    assert.equal(id(ruleForPanel([stuck, next], 's1')), 'a')
    assert.equal(id(ruleForPanel([{ ...stuck, pause: { kind: 'suspended', by: 's1', byName: 'S', at: '2026-12-01T00:00:00.000Z' } }, next], 's1')), 'b')
    assert.equal(id(ruleForPanel([stuck, mk({ id: 'c', owner: 's1', stage: 'doing', updated: '2026-11-01T00:00:00.000Z' })], 's1')), 'c')
  })
  test('a tie in time goes to the higher number', () => {
    const t = '2026-12-05T00:00:00.000Z'
    const a = mk({ id: 'a', owner: 's1', updated: t }), b = mk({ id: 'b', owner: 's1', updated: t })
    assert.equal(id(ruleForPanel([b, a], 's1')), 'b')
  })
  test('closed, hibernated and other owners are left out; suspended stays', () => {
    const list = [
      mk({ id: 'x', owner: 's1', stage: 'closed' }),
      mk({ id: 'h', owner: 's1', stage: 'doing', pause: { kind: 'hibernated' } as PadIssue['pause'] }),
      mk({ id: 'o', owner: 's2', stage: 'doing' }),
    ]
    assert.equal(ruleForPanel(list, 's1'), undefined)
    const sus = mk({ id: 's', owner: 's1', pause: { kind: 'suspended' } as PadIssue['pause'] })
    assert.equal(id(ruleForPanel([...list, sus], 's1')), 's')
  })
})

describe('Issue da mesa', () => {
  test('the desk owner\'s issue wins over the other ones in the desk', () => {
    const list = [mk({ id: 'a', desk: 'd1', owner: 's9' }), mk({ id: 'b', desk: 'd1', owner: 's1' }), mk({ id: 'c', desk: 'd2', owner: 's1' })]
    assert.equal(id(ruleForDesk(list, 'd1', 's1')), 'b')
  })
  test('no issue of the owner and exactly one open in the desk: that one; two: none', () => {
    const one = [mk({ id: 'a', desk: 'd1', owner: 's9' }), mk({ id: 'z', desk: 'd1', owner: 's9', stage: 'closed' })]
    assert.equal(id(ruleForDesk(one, 'd1', 's1')), 'a')
    assert.equal(ruleForDesk([...one, mk({ id: 'b', desk: 'd1', owner: 's8' })], 'd1', 's1'), undefined)
  })
  test('the desk owner unknown (undefined): only the one-issue fallback applies', () => {
    const two = [mk({ id: 'a', desk: 'd1', owner: 's1' }), mk({ id: 'b', desk: 'd1', owner: 's2' })]
    assert.equal(ruleForDesk(two, 'd1', undefined), undefined)
    assert.equal(id(ruleForDesk([two[0]!], 'd1', undefined)), 'a')
  })
  test('no desk: none', () => {
    assert.equal(ruleForDesk([mk({ id: 'a', owner: 's1' })], undefined, 's1'), undefined)
  })
})

describe('the saved pick', () => {
  const a = mk({ id: 'a', owner: 's1' }), b = mk({ id: 'b', owner: 's2' })
  const rule = (): PadIssue | undefined => a
  test('nothing saved follows the rule; a chosen open issue wins', () => {
    assert.equal(id(shownIssue(undefined, [a, b], rule)), 'a')
    assert.equal(id(shownIssue({ kind: 'chosen', id: 'b' }, [a, b], rule)), 'b')
  })
  test('emptied stays empty', () => {
    assert.equal(shownIssue({ kind: 'emptied' }, [a, b], rule), undefined)
  })
  test('a chosen issue that closed or is gone falls back to the rule', () => {
    const closed = mk({ id: 'b', stage: 'closed' })
    assert.equal(id(shownIssue({ kind: 'chosen', id: 'b' }, [a, closed], rule)), 'a')
    assert.equal(id(shownIssue({ kind: 'chosen', id: 'nope' }, [a], rule)), 'a')
  })
  test('parse reads good values and turns bad ones into nothing saved', () => {
    assert.deepEqual(parseOwnPick({ kind: 'chosen', id: 'x' }), { kind: 'chosen', id: 'x' })
    assert.deepEqual(parseOwnPick({ kind: 'emptied', extra: 1 }), { kind: 'emptied' })
    for (const bad of [undefined, null, 3, 'x', [], {}, { kind: 'chosen' }, { kind: 'chosen', id: '' }, { kind: 'chosen', id: 4 }, { kind: 'other' }]) assert.equal(parseOwnPick(bad), undefined)
  })
})

test('open for the pads', () => {
  assert.equal(isOpenForPad(mk({ id: 'a', stage: 'presenting' })), true)
})
