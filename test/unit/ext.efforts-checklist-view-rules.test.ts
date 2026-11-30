// The checklist section's pure rules (extensions/efforts/renderer/effort-checklist-rules.ts): the rows with closed groups, the
// next state, the rows that act, the two states of the person's list, the asked states over the read ones, the keys of the rows,
// the focus after a repaint and the kept closed groups.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { CheckItem, CheckState } from '../../extensions/efforts/checklist-rules.ts'
import { activeRows, checkKey, checkRows, closedOf, closedParams, keepFocus, nextState, tallyText, twoStates, withStates } from '../../extensions/efforts/renderer/effort-checklist-rules.ts'

const step = (id: string, state: CheckState = 'queued', items?: CheckItem[]): CheckItem =>
  ({ id, text: `passo ${id}`, state, by: 'a1', byName: 'ana', at: '2026-11-29T10:00:00.000Z', ...(items ? { items } : {}) })
const agent = [step('s1', 'doing', [step('s2', 'done'), step('s3', 'queued', [step('s4')])]), step('s5')]
const none = new Set<string>()

describe('checklist view rules', () => {
  test('a click goes between to do and done, and an old doing goes to done; the tally in words', () => {
    assert.deepEqual((['queued', 'doing', 'done'] as const).map(nextState), ['done', 'done', 'queued'])
    assert.equal(tallyText({ done: 3, total: 7 }), '3 de 7')
  })

  test('only the groups act in the milestones; every row acts in the person\'s list', () => {
    const rows = checkRows(agent, none)
    assert.deepEqual(activeRows('agent', rows).map(r => r.item.id), ['s1', 's3'])
    assert.deepEqual(activeRows('user', rows), rows)
    assert.deepEqual(activeRows('agent', checkRows([step('s5')], none)), [])
  })

  test('an old doing in the person\'s list reads as to do, its group too; the milestones keep their three states', () => {
    const out = twoStates({ agent, user: [step('s6', 'doing', [step('s7', 'doing')]), step('s8', 'done')] })
    assert.deepEqual(out.user.map(i => i.state), ['queued', 'done'])
    assert.equal(out.user[0]!.items![0]!.state, 'queued')
    assert.equal(out.agent, agent)
    assert.equal(twoStates({ agent: [step('s9', 'doing')], user: [] }).agent[0]!.state, 'doing')
  })

  test('rows: level, place and leaf count; a closed group hides what is inside it, at any depth', () => {
    assert.deepEqual(checkRows(agent, none).map(r => [r.item.id, r.level, r.pos, r.size, r.group, r.open, tallyText(r.tally)]), [
      ['s1', 1, 1, 2, true, true, '1 de 2'], ['s2', 2, 1, 2, false, false, '0 de 0'], ['s3', 2, 2, 2, true, true, '0 de 1'],
      ['s4', 3, 1, 1, false, false, '0 de 0'], ['s5', 1, 2, 2, false, false, '0 de 0'],
    ])
    const ids = (closed: string[]): string[] => checkRows(agent, new Set(closed)).map(r => r.item.id)
    assert.deepEqual(ids(['s3']), ['s1', 's2', 's3', 's5'])
    assert.deepEqual(ids(['s1']), ['s1', 's5'])
    assert.deepEqual(ids(['s2', 's5']), ['s1', 's2', 's3', 's4', 's5'], 'a step is never closed')
  })

  test('the asked states go over the steps, the groups follow, and what was read stays as it was', () => {
    const list = { agent: [], user: agent }
    assert.equal(withStates(list, new Map()), list)
    const asked = new Map<string, CheckState>([['s4', 'done'], ['s1', 'queued'], ['s99', 'done']])
    const out = withStates(list, asked)
    assert.deepEqual([out.user[0]!.state, out.user[0]!.items![1]!.state], ['done', 'done'], 's1 is a group: what was asked of it is dropped')
    assert.equal(agent[0]!.items![1]!.items![0]!.state, 'queued')
    assert.equal(withStates({ agent, user: [] }, asked).agent, agent, 'nothing is laid over the milestones')
  })

  test('the keys of the tree', () => {
    const rows = checkRows(agent, none)
    const closed = checkRows(agent, new Set(['s3']))
    assert.equal(checkKey(rows, 's2', 'Enter'), 'act')
    assert.equal(checkKey(rows, 's1', ' '), 'act')
    assert.deepEqual(checkKey(rows, 's1', 'ArrowDown'), { go: 's2' })
    assert.deepEqual(checkKey(rows, 's2', 'ArrowUp'), { go: 's1' })
    assert.equal(checkKey(rows, 's1', 'ArrowUp'), undefined)
    assert.deepEqual(checkKey(rows, 's4', 'End'), { go: 's5' })
    assert.deepEqual(checkKey(rows, 's4', 'Home'), { go: 's1' })
    assert.deepEqual(checkKey(rows, 's3', 'ArrowRight'), { go: 's4' })
    assert.deepEqual(checkKey(closed, 's3', 'ArrowRight'), { fold: true })
    assert.deepEqual(checkKey(rows, 's3', 'ArrowLeft'), { fold: false })
    assert.deepEqual(checkKey(closed, 's3', 'ArrowLeft'), { go: 's1' })
    assert.equal(checkKey(rows, 's2', 'ArrowRight'), undefined)
    const groups = activeRows('agent', checkRows([...agent, step('s6', 'queued', [step('s7')])], none))
    assert.deepEqual(checkKey(groups, 's1', 'ArrowDown'), { go: 's3' })
    assert.deepEqual(checkKey(groups, 's3', 'ArrowDown'), { go: 's6' }, 'the arrows skip the steps that only show')
    assert.deepEqual(checkKey(groups, 's1', 'ArrowRight'), { go: 's3' })
    assert.equal(checkKey(groups, 's3', 'ArrowRight'), undefined, 'the next active row is not inside this group')
    assert.equal(checkKey(groups, 's5', 'Enter'), undefined, 'a step of the milestones takes no key')
    assert.equal(checkKey(rows, 's99', 'Enter'), undefined)
    assert.equal(checkKey(rows, 's2', 'a'), undefined)
  })

  test('the focus stays on the step, else goes to the next one left, else to the one before', () => {
    assert.equal(keepFocus(['a', 'b', 'c'], 'b', ['c', 'b']), 'b')
    assert.equal(keepFocus(['a', 'b', 'c'], 'b', ['a', 'c']), 'c')
    assert.equal(keepFocus(['a', 'b', 'c'], 'c', ['a', 'b']), 'b')
    assert.equal(keepFocus(['a'], 'a', []), undefined)
  })

  test('the closed groups go to the params and back; only groups that exist are kept', () => {
    const params = closedParams(new Set(['s3', 's2', 's99']), { agent, user: [] })
    assert.deepEqual(params, { checklist: { closed: ['s3'] } })
    assert.deepEqual([...closedOf({ effortId: 'e_1', ...params })], ['s3'])
    for (const bad of [undefined, null, {}, { checklist: 1 }, { checklist: { closed: 'x' } }, { checklist: { closed: [1, null] } }]) assert.equal(closedOf(bad).size, 0)
  })
})
