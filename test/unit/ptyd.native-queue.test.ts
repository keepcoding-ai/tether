// NativeQueue (ptyd): every node-pty main-thread call runs alone, in order, on its own loop turn, with a pause after spawns.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { NativeQueue } from '../../src/daemon/native-queue.ts'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('NativeQueue', () => {
  test('runs tasks one at a time, in submission order, even when they are slow to settle', async () => {
    const q = new NativeQueue()
    const log: string[] = []
    let inside = 0, maxInside = 0
    const task = (name: string) => (): string => { inside++; maxInside = Math.max(maxInside, inside); log.push(name); inside--; return name }
    const all = await Promise.all(['a', 'b', 'c', 'd'].map((n) => q.run('spawn', task(n))))
    assert.deepEqual(all, ['a', 'b', 'c', 'd'])
    assert.deepEqual(log, ['a', 'b', 'c', 'd'])
    assert.equal(maxInside, 1)
    assert.equal(q.pending, 0)
  })

  test('each task starts on its own turn of the loop (never inside the call that submitted it)', async () => {
    const q = new NativeQueue()
    let ran = false
    const p = q.run('resize', () => { ran = true })
    assert.equal(ran, false)
    await p
    assert.equal(ran, true)
  })

  test('the gap of a kind separates the next task; other kinds add none', async () => {
    const q = new NativeQueue({ gapMs: (k) => (k === 'spawn' ? 40 : 0) })
    const at: number[] = []
    const t0 = Date.now()
    await Promise.all([q.run('spawn', () => at.push(Date.now() - t0)), q.run('spawn', () => at.push(Date.now() - t0)), q.run('resize', () => at.push(Date.now() - t0))])
    assert.ok(at[1]! - at[0]! >= 35, `spawn gap: ${at}`)
    assert.ok(at[2]! - at[1]! >= 35, `gap also holds back a different kind: ${at}`)
    const q2 = new NativeQueue({ gapMs: () => 0 })
    const b: number[] = []
    const s = Date.now()
    await Promise.all([q2.run('resize', () => b.push(Date.now() - s)), q2.run('resize', () => b.push(Date.now() - s))])
    assert.ok(b[1]! - b[0]! < 30, `no gap: ${b}`)
  })

  test('a task that throws rejects only its caller; the queue carries on', async () => {
    const seen: string[] = []
    const q = new NativeQueue({ onError: (k) => seen.push(k) })
    const bad = q.run('spawn', () => { throw new Error('boom') })
    const good = q.run('spawn', () => 'ok')
    await assert.rejects(bad, /boom/)
    assert.equal(await good, 'ok')
    assert.deepEqual(seen, ['spawn'])
    assert.equal(q.pending, 0)
  })

  test('post never rejects and keeps order with run', async () => {
    const q = new NativeQueue()
    const log: number[] = []
    q.post('release', () => { log.push(1); throw new Error('gone') })
    await q.run('spawn', () => log.push(2))
    assert.deepEqual(log, [1, 2])
    await sleep(0)
  })
})
