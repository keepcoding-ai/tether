// Which issues have their tab open (open-tabs.ts): the rule, with a hand-driven `later`. Ids and arrays of ids only, never time.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { OpenTabs } from '../../extensions/issues/renderer/open-tabs.ts'

function make() {
  const tabs = new Set<string>()
  const asked: string[] = []
  const queue: Array<() => void> = []
  const rule = new OpenTabs({
    hasTab: (id) => {
      asked.push(id)
      return tabs.has(id)
    },
    later: (fn) => void queue.push(fn),
  })
  const flush = () => {
    while (queue.length) queue.shift()!()
  }
  const told: string[][] = []
  rule.onDidChange((ids) => told.push([...ids]))
  return { tabs, asked, queue, rule, flush, told }
}

describe('open tabs', () => {
  test('1: the truth is hasTab, so a view with no tab does not light the mark', () => {
    const { tabs, rule, flush, told } = make()
    rule.touched('i_a') // the quick view card built a view, no tab
    flush()
    assert.equal(rule.isOpen('i_a'), false)
    assert.deepEqual(told, [])
    tabs.add('i_a')
    rule.touched('i_a')
    flush()
    assert.equal(rule.isOpen('i_a'), true)
    assert.deepEqual(told, [['i_a']])
  })

  test('2: many touched in one piece of work give one pass', () => {
    const { tabs, asked, queue, rule, flush, told } = make()
    tabs.add('i_a')
    rule.touched('i_a')
    rule.touched('i_b')
    rule.touched('i_a')
    assert.equal(queue.length, 1)
    flush()
    assert.deepEqual(asked.slice().sort(), ['i_a', 'i_b'])
    assert.deepEqual(told, [['i_a']])
  })

  test('3: a move tells nobody anything', () => {
    const { tabs, rule, flush, told } = make()
    tabs.add('i_a')
    rule.touched('i_a')
    flush()
    told.length = 0
    tabs.delete('i_a')
    rule.touched('i_a') // let go of
    tabs.add('i_a')
    rule.touched('i_a') // built again
    flush()
    assert.equal(rule.isOpen('i_a'), true)
    assert.deepEqual(told, [])
  })

  test('4: at rest it asks nothing, and isOpen asks nothing', () => {
    const { tabs, asked, queue, rule, flush } = make()
    assert.equal(queue.length, 0)
    tabs.add('i_a')
    rule.touched('i_a')
    flush()
    const before = asked.length
    rule.isOpen('i_a')
    rule.isOpen('i_z')
    assert.equal(asked.length, before)
    assert.equal(queue.length, 0)
    tabs.delete('i_a')
    rule.touched('i_a')
    flush()
    assert.equal(rule.isOpen('i_a'), false)
  })

  test('5: isOpen answers from what was read last', () => {
    const { tabs, rule, flush } = make()
    tabs.add('i_a')
    assert.equal(rule.isOpen('i_a'), false)
    rule.touched('i_a')
    assert.equal(rule.isOpen('i_a'), false)
    flush()
    assert.equal(rule.isOpen('i_a'), true)
  })

  test('6: a failing listener does not stop the others; removed and disposed are not called; touched in a listener is a new pass', () => {
    const { tabs, queue, rule, flush, told } = make()
    const log: string[] = []
    const original = console.error
    console.error = () => {}
    try {
      rule.onDidChange(() => {
        throw new Error('boom')
      })
      let off = () => {}
      rule.onDidChange(() => {
        log.push('first')
        off()
      })
      off = rule.onDidChange(() => log.push('removed'))
      rule.onDidChange(() => log.push('last'))
      tabs.add('i_a')
      rule.touched('i_a')
      flush()
      assert.deepEqual(told, [['i_a']])
      assert.deepEqual(log, ['first', 'last'])

      let again = false
      rule.onDidChange(() => {
        if (again) return
        again = true
        rule.touched('i_b')
        assert.equal(queue.length, 1)
      })
      tabs.add('i_b')
      tabs.add('i_c')
      rule.touched('i_c')
      flush()
      assert.deepEqual(told, [['i_a'], ['i_c'], ['i_b']])

      tabs.add('i_d')
      rule.touched('i_d')
      rule.dispose()
      flush()
      assert.deepEqual(told, [['i_a'], ['i_c'], ['i_b']])
      rule.touched('i_e')
      assert.equal(queue.length, 0)
    } finally {
      console.error = original
    }
  })
})
