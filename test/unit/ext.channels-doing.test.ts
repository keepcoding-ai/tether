// The passing line of `channels doing` (extensions/channels/daemon/doing.ts), with a clock of the test.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createDoingBoard, DOING_MAX, DOING_TTL_MS, type DoingEvent } from '../../extensions/channels/daemon/doing.ts'

function board() {
  const told: DoingEvent[] = []
  let now = 0
  const timers = new Set<{ fn: () => void; at: number }>()
  const made = createDoingBoard((e) => told.push(e), {
    set: (fn, ms) => { const t = { fn, at: now + ms }; timers.add(t); return t },
    clear: (t) => { timers.delete(t as { fn: () => void; at: number }) },
  })
  const pass = (ms: number): void => {
    now += ms
    for (const t of [...timers]) if (t.at <= now) { timers.delete(t); t.fn() }
  }
  return { made, told, pass, timers, texts: () => told.map((e) => e.text) }
}

describe('channels doing: the passing line', () => {
  test('one line per member and channel, told when it changes; null takes it away', () => {
    const b = board()
    b.made.set('c1', 'being-ana', 'Ana', 'lendo a.md')
    b.made.set('c1', 'being-ana', 'Ana', 'vendo isso')
    b.made.set('c1', 'being-bia', 'Bia', '  procurando\nna internet ')
    assert.deepEqual(b.made.of('c1').map((l) => l.text), ['vendo isso', 'procurando na internet'])
    b.made.set('c1', 'being-ana', 'Ana', null)
    b.made.set('c1', 'being-ana', 'Ana', null)
    assert.deepEqual(b.texts(), ['lendo a.md', 'vendo isso', 'procurando na internet', null])
  })

  test('it goes by itself after the time to live, and saying it again renews it in silence', () => {
    const b = board()
    b.made.set('c1', 'being-ana', 'Ana', 'vendo isso')
    b.pass(DOING_TTL_MS - 1)
    b.made.set('c1', 'being-ana', 'Ana', 'vendo isso')
    b.pass(DOING_TTL_MS - 1)
    assert.equal(b.made.of('c1').length, 1)
    assert.deepEqual(b.texts(), ['vendo isso'])
    b.pass(1)
    assert.deepEqual(b.made.of('c1'), [])
    assert.deepEqual(b.texts(), ['vendo isso', null])
    assert.equal(b.timers.size, 0)
  })

  test('cut at the ceiling; an empty text is no line', () => {
    const b = board()
    b.made.set('c1', 'being-ana', 'Ana', 'x'.repeat(400))
    assert.equal(b.made.of('c1')[0]!.text.length, DOING_MAX)
    b.made.set('c1', 'being-ana', 'Ana', '   ')
    assert.deepEqual(b.made.of('c1'), [])
  })

  test('who leaves a channel or is gone loses the line', () => {
    const b = board()
    for (const channel of ['c1', 'c2']) for (const who of ['being-ana', 'being-bia']) b.made.set(channel, who, who, 'vendo isso')
    b.made.keepOnly('c1', (who) => who === 'being-bia')
    assert.deepEqual(b.made.of('c1').map((l) => l.member), ['being-bia'])
    b.made.gone('being-bia')
    assert.deepEqual([b.made.of('c1'), b.made.of('c2').map((l) => l.member)], [[], ['being-ana']])
    b.made.dispose()
    assert.equal(b.timers.size, 0)
  })
})
