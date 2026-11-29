// The relay's log at the process boundary (T8-8): refusals and limits folded, one line a second per kind; the
// operator's events as they come.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { foldedLog } from '../src/logs.ts'

function sink(): { lines: Record<string, unknown>[]; log: (e: string, f?: Record<string, string | number>) => void } {
  const lines: Record<string, unknown>[] = []
  return { lines, log: (event, fields = {}) => { lines.push({ event, ...fields }) } }
}

describe('foldedLog', () => {
  test('20 000 refusals in a second are one line per kind, with their count', () => {
    const s = sink()
    const f = foldedLog(s.log, 0)
    for (let i = 0; i < 10_000; i++) f.log('device.refused', { reasons: 'no-listen' })
    for (let i = 0; i < 9_000; i++) f.log('limit.verify', { leg: 'device', scope: 'ip' })
    for (let i = 0; i < 1_000; i++) f.log('limit.verify', { leg: 'house', scope: 'process' })
    assert.equal(s.lines.length, 0, 'nothing is written before the flush')
    f.flush()
    assert.deepEqual(s.lines, [
      { event: 'device.refused', reasons: 'no-listen', n: 10_000 },
      { event: 'limit.verify', leg: 'device', scope: 'ip', n: 9_000 },
      { event: 'limit.verify', leg: 'house', scope: 'process', n: 1_000 },
    ])
    f.flush()
    assert.equal(s.lines.length, 3, 'an empty second writes nothing')
  })

  test('numeric fields are per occurrence and are dropped; the kind is the event with its string fields', () => {
    const s = sink()
    const f = foldedLog(s.log, 0)
    f.log('route.discard', { count: 1 })
    f.log('route.discard', { count: 2 })
    f.log('limit.buffered-shed', { houses: 3, sockets: 9 })
    f.flush()
    assert.deepEqual(s.lines, [{ event: 'route.discard', n: 2 }, { event: 'limit.buffered-shed', n: 1 }])
  })

  test('start, stop, stats, the operator files, what the operator did to bans and a defect of the core go out as they come', () => {
    const s = sink()
    const f = foldedLog(s.log, 0)
    f.log('relay.listening', { port: 1 })
    f.log('bans.loaded', { size: 2, skipped: 0 })
    f.log('prefixes.loaded', { size: 3, skipped: 0 })
    f.log('ban.operator', { ms: 'forever', size: 1 })
    f.log('core.error', { error: 'TypeError' })
    assert.deepEqual(s.lines, [
      { event: 'relay.listening', port: 1 }, { event: 'bans.loaded', size: 2, skipped: 0 },
      { event: 'prefixes.loaded', size: 3, skipped: 0 }, { event: 'ban.operator', ms: 'forever', size: 1 },
      { event: 'core.error', error: 'TypeError' },
    ])
  })

  test('automatic bans and their evictions are folded: disposable houses can get banned on purpose (T8R-8)', () => {
    const s = sink()
    const f = foldedLog(s.log, 0)
    for (let i = 0; i < 120; i++) f.log('ban.auto', { strikes: 1, ms: 60_000 })
    for (let i = 0; i < 30; i++) f.log('ban.evict', {})
    assert.equal(s.lines.length, 0)
    f.flush()
    assert.deepEqual(s.lines, [{ event: 'ban.auto', n: 120 }, { event: 'ban.evict', n: 30 }])
  })

  test('the kinds kept are bounded: past the ceiling a kind folds into its bare event', () => {
    const s = sink()
    const f = foldedLog(s.log, 0)
    for (let i = 0; i < 1_000; i++) f.log('device.error', { error: `E${i}` })
    f.flush()
    assert.ok(s.lines.length <= 257, `${s.lines.length} lines`)
    assert.equal(s.lines.reduce((a, l) => a + (l.n as number), 0), 1_000, 'nothing is lost from the count')
  })

  test('the timer flushes once a second, and stop flushes what is left', async () => {
    const s = sink()
    const f = foldedLog(s.log, 50)
    f.log('idle', { leg: 'device' })
    await new Promise(r => setTimeout(r, 120))
    assert.deepEqual(s.lines, [{ event: 'idle', leg: 'device', n: 1 }])
    f.log('idle', { leg: 'house' })
    f.stop()
    assert.deepEqual(s.lines.at(-1), { event: 'idle', leg: 'house', n: 1 })
  })
})
