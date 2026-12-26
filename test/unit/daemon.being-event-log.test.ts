// The numbered event log of a being (src/daemon/beings/event-log.ts) on real temp folders, with an injected clock and injected
// file failures: order, reopening, torn lines, paging, gaps, retention and failed writes. No daemon.
import assert from 'node:assert/strict'
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { BeingEventLog, EventLogError, formatCursor, parseCursor, realEventLogFs, type EventLogFs, type EventLogOptions, type EventPage } from '../../src/daemon/beings/event-log.ts'
import { tempDirs } from './tmp.helpers.ts'

const tmp = tempDirs('tether-being-log-')
after(() => tmp.cleanup())

const DAY = 24 * 60 * 60 * 1000
const segmentsOf = (dir: string): string[] => readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort()
const seqs = (page: EventPage): number[] => page.events.map((e) => e.seq)
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i)
/** Three events of this shape fit in a segment of SMALL bytes. */
const SMALL = 200
const small = (n: number): unknown => ({ n, pad: 'x'.repeat(10) })

async function fill(log: BeingEventLog, count: number): Promise<void> {
  for (let i = 0; i < count; i++) await log.append(small(i))
}

async function readAll(log: BeingEventLog, limit: number): Promise<number[]> {
  const all: number[] = []
  let cursor: string | undefined
  for (;;) {
    const page = await log.read(cursor, limit)
    assert.equal(page.gap, undefined)
    assert.ok(page.events.length <= limit)
    all.push(...seqs(page))
    cursor = page.cursor
    if (!page.more) return all
  }
}

/** The real file operations with one that can be made to fail. */
function faulty(): EventLogFs & { fail: Partial<EventLogFs> } {
  const fail: Partial<EventLogFs> = {}
  return {
    fail,
    create: (p) => (fail.create ?? realEventLogFs.create)(p),
    write: (p, d, at) => (fail.write ?? realEventLogFs.write)(p, d, at),
    read: (p) => (fail.read ?? realEventLogFs.read)(p),
    rm: (p) => (fail.rm ?? realEventLogFs.rm)(p),
  }
}

describe('being event log', () => {
  test('cursor text: round trip, and what is no cursor', () => {
    const c = { epoch: '0123456789ab', seq: 42 }
    assert.equal(formatCursor(c), '0123456789ab-42')
    assert.deepEqual(parseCursor(formatCursor(c)), c)
    assert.deepEqual(parseCursor('0123456789ab-0'), { epoch: '0123456789ab', seq: 0 })
    for (const bad of ['', '42', '0123456789ab', '0123456789ab-', '0123456789ab--1', '0123456789ab-01', '0123456789ab-1.5', 'xyz-1', '0123456789ab-9999999999999999', '0123456789ab-1\n']) {
      assert.equal(parseCursor(bad), undefined, JSON.stringify(bad))
    }
  })

  test('events come back in order, with their id, time and body', async () => {
    const log = await BeingEventLog.open(join(tmp.make(), 'beings', 'b1'), { now: () => Date.now() })
    assert.deepEqual(await log.read(undefined, 10), { events: [], cursor: `${log.epoch}-0`, more: false })
    const a = await log.append({ text: 'olá\nmundo' })
    const b = await log.append(null)
    assert.deepEqual([a.seq, b.seq, a.id], [1, 2, `${log.epoch}-1`])
    const page = await log.read(undefined, 10)
    assert.deepEqual(page.events, [{ ...a, event: { text: 'olá\nmundo' } }, { ...b, event: null }])
    assert.deepEqual(await log.read(a.id, 10), { events: [{ ...b, event: null }], cursor: b.id, more: false })
    assert.deepEqual(await log.read(b.id, 10), { events: [], cursor: b.id, more: false })
    await assert.rejects(log.read(undefined, 0), RangeError)
  })

  test('concurrent appends are numbered in call order, with the event as it was at the call', async () => {
    const log = await BeingEventLog.open(tmp.make(), { segmentBytes: SMALL })
    const shared = { n: 0 }
    const stamps = await Promise.all(range(1, 50).map((n) => { shared.n = n; return log.append(shared) }))
    assert.deepEqual(stamps.map((s) => s.seq), range(1, 50))
    assert.deepEqual((await log.read(undefined, 100)).events.map((e) => e.event), range(1, 50).map((n) => ({ n })))
  })

  test('appends that wait together share one write', async () => {
    const fs = faulty()
    let writes = 0
    fs.fail.write = (p, d, at) => { writes++; return realEventLogFs.write(p, d, at) }
    const log = await BeingEventLog.open(tmp.make(), { fs })
    await Promise.all(range(1, 50).map((n) => log.append(n)))
    assert.equal(writes, 1)
    assert.deepEqual(seqs(await log.read(undefined, 100)), range(1, 50))
  })

  test('an append resolves only after its write finished', async () => {
    const fs = faulty()
    const log = await BeingEventLog.open(tmp.make(), { fs })
    const gate = Promise.withResolvers<void>()
    fs.fail.write = async (p, d, at) => { await gate.promise; await realEventLogFs.write(p, d, at) }
    let done = false
    const append = log.append(1).then(() => { done = true })
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(done, false)
    gate.resolve()
    await append
  })

  test('reopened: same epoch, numbering goes on, only the last segment is read', async () => {
    const dir = tmp.make()
    const first = await BeingEventLog.open(dir, { segmentBytes: SMALL })
    await fill(first, 8)
    assert.ok(segmentsOf(dir).length > 2)
    const read: string[] = []
    const fs: EventLogFs = { ...realEventLogFs, read: (p) => { read.push(p); return realEventLogFs.read(p) } }
    const again = await BeingEventLog.open(dir, { segmentBytes: SMALL, fs })
    assert.deepEqual(read, [join(dir, segmentsOf(dir).at(-1)!)])
    assert.equal(again.epoch, first.epoch)
    assert.equal((await again.append(small(9))).seq, 9)
    assert.deepEqual(await readAll(again, 100), range(1, 9))
  })

  test('a torn last line is cut off and its seq, never seen, is given again', async () => {
    const dir = tmp.make()
    const lines: string[] = []
    await fill(await BeingEventLog.open(dir), 2)
    const file = join(dir, segmentsOf(dir)[0]!)
    const whole = readFileSync(file, 'utf8')
    appendFileSync(file, '{"seq":3,"at":1,"event":{"secret":"corpo')
    const log = await BeingEventLog.open(dir, { log: (l) => lines.push(l) })
    assert.equal(readFileSync(file, 'utf8'), whole)
    assert.equal(lines.length, 1)
    assert.doesNotMatch(lines[0]!, /corpo|secret/)
    assert.equal((await log.append('three')).seq, 3)
    assert.deepEqual((await log.read(undefined, 10)).events.map((e) => e.event), [small(0), small(1), 'three'])
  })

  test('a damaged whole line is skipped, and its seq is not given again', async () => {
    const dir = tmp.make()
    const lines: string[] = []
    await fill(await BeingEventLog.open(dir), 2)
    appendFileSync(join(dir, segmentsOf(dir)[0]!), 'corpo\n')
    const log = await BeingEventLog.open(dir, { log: (l) => lines.push(l) })
    assert.equal((await log.append(1)).seq, 4)
    assert.deepEqual(await readAll(log, 10), [1, 2, 4])
    assert.ok(lines.length > 0 && lines.every((l) => !l.includes('corpo')))
  })

  test('pages cross the segments and read only the ones needed', async () => {
    const dir = tmp.make()
    const read: string[] = []
    const fs: EventLogFs = { ...realEventLogFs, read: (p) => { read.push(p); return realEventLogFs.read(p) } }
    const log = await BeingEventLog.open(dir, { segmentBytes: SMALL, fs })
    await fill(log, 20)
    for (const limit of [1, 2, 3, 4, 7, 20, 100]) assert.deepEqual(await readAll(log, limit), range(1, 20), `limit ${limit}`)
    read.length = 0
    assert.deepEqual(seqs(await log.read(`${log.epoch}-19`, 10)), [20])
    assert.deepEqual(read, [join(dir, segmentsOf(dir).at(-1)!)])
    read.length = 0
    assert.deepEqual(seqs(await log.read(undefined, 1)), [1])
    assert.deepEqual(read, [join(dir, segmentsOf(dir)[0]!)])
  })

  test('gap "other-log": another epoch, a seq beyond the last, or no cursor at all', async () => {
    const log = await BeingEventLog.open(tmp.make())
    await fill(log, 3)
    for (const after of ['ffffffffffff-2', `${log.epoch}-4`, 'whatever']) {
      const page = await log.read(after, 2)
      assert.deepEqual(page.gap, { reason: 'other-log', oldest: 1 }, after)
      assert.deepEqual(seqs(page), [1, 2])
      assert.deepEqual(seqs(await log.read(page.cursor, 2)), [3])
    }
    assert.equal((await log.read(`${log.epoch}-3`, 2)).gap, undefined)
  })

  test('a log whose epoch or segments were lost takes a new epoch', async () => {
    const dir = tmp.make()
    const log = await BeingEventLog.open(dir)
    await fill(log, 2)
    writeFileSync(join(dir, 'epoch'), 'damaged')
    const again = await BeingEventLog.open(dir)
    assert.notEqual(again.epoch, log.epoch)
    assert.equal((await again.append(1)).seq, 3)
    const bare = tmp.make()
    writeFileSync(join(bare, 'epoch'), log.epoch)
    assert.notEqual((await BeingEventLog.open(bare)).epoch, log.epoch)
  })

  test('retention by size: whole old segments go, the total stays under the ceiling, and the gap is "expired"', async () => {
    const dir = tmp.make()
    const opts: EventLogOptions = { segmentBytes: SMALL, maxTotalBytes: SMALL * 3 }
    const log = await BeingEventLog.open(dir, opts)
    for (let i = 0; i < 30; i++) {
      await log.append(small(i))
      const total = segmentsOf(dir).reduce((sum, n) => sum + readFileSync(join(dir, n)).length, 0)
      assert.ok(total <= SMALL * 3, `total ${total}`)
    }
    const oldest = Number.parseInt(segmentsOf(dir)[0]!, 10)
    assert.ok(oldest > 1)
    for (const l of [log, await BeingEventLog.open(dir, opts)]) {
      const page = await l.read(`${l.epoch}-1`, 100)
      assert.deepEqual(page.gap, { reason: 'expired', oldest })
      assert.deepEqual(seqs(page), range(oldest, 30))
      assert.equal((await l.read(`${l.epoch}-${oldest - 1}`, 100)).gap, undefined)
      assert.equal((await l.read(undefined, 100)).gap, undefined)
    }
  })

  test('retention by age on read: a segment goes only when its last event is old', async () => {
    let now = Date.now()
    const dir = tmp.make()
    const log = await BeingEventLog.open(dir, { now: () => now })
    await log.append('a')
    now += 20 * DAY
    await log.append('b')
    now += 11 * DAY
    // 'a' is old and 'b' is not: the segment is turned and kept.
    assert.deepEqual(seqs(await log.read(undefined, 10)), [1, 2])
    assert.equal(segmentsOf(dir).length, 2)
    await log.append('c')
    now += 20 * DAY
    const page = await log.read(`${log.epoch}-0`, 10)
    assert.deepEqual(page.gap, { reason: 'expired', oldest: 3 })
    assert.deepEqual(seqs(page), [3])
  })

  test('numbering is kept after everything expired, on read and on open', async () => {
    let now = Date.now()
    const dir = tmp.make()
    const log = await BeingEventLog.open(dir, { now: () => now, segmentBytes: SMALL })
    await fill(log, 7)
    now += 31 * DAY
    const again = await BeingEventLog.open(dir, { now: () => now, segmentBytes: SMALL })
    assert.deepEqual(segmentsOf(dir), ['0000000000000008.jsonl'])
    const page = await again.read(`${log.epoch}-3`, 10)
    assert.deepEqual(page, { events: [], cursor: `${log.epoch}-7`, more: false, gap: { reason: 'expired', oldest: 8 } })
    assert.equal((await again.read(page.cursor, 10)).gap, undefined)
    const third = await BeingEventLog.open(dir, { now: () => now })
    assert.equal(third.epoch, log.epoch)
    assert.equal((await third.append('x')).seq, 8)
    now += 31 * DAY
    assert.deepEqual((await third.read(undefined, 10)).cursor, `${log.epoch}-8`)
    assert.deepEqual(segmentsOf(dir), ['0000000000000009.jsonl'])
  })

  test('a failed write rejects its own call, spends its seq, leaves nothing readable and does not block the next', async () => {
    const dir = tmp.make()
    const fs = faulty()
    const log = await BeingEventLog.open(dir, { fs })
    await log.append('one')
    // Half of the line reaches the disk, then the whole of it: both writes end in an error.
    for (const part of [0.5, 1]) {
      fs.fail.write = async (p, d, at) => {
        if (!Buffer.from(d).includes('lost')) return realEventLogFs.write(p, d, at)
        await realEventLogFs.write(p, d.subarray(0, Math.floor(d.length * part)), at)
        throw new Error('disk full')
      }
      const failed = log.append('lost, and longer than the next')
      const next = log.append('n')
      await assert.rejects(failed, /disk full/)
      await next
    }
    const page = await log.read(undefined, 10)
    assert.deepEqual(page.events.map((e) => [e.seq, e.event]), [[1, 'one'], [3, 'n'], [5, 'n']])
    assert.equal(page.more, false)
    const again = await BeingEventLog.open(dir)
    assert.deepEqual(await readAll(again, 1), [1, 3, 5])
    assert.equal((await again.append('x')).seq, 6)
  })

  test('a new segment that failed: nothing more goes to the old one, no seq is reused after reopening', async () => {
    const dir = tmp.make()
    const fs = faulty()
    const log = await BeingEventLog.open(dir, { fs, segmentBytes: SMALL })
    await fill(log, 3)
    const before = segmentsOf(dir).length
    // The file is made and the call still fails.
    fs.fail.create = async (p) => { await realEventLogFs.create(p); throw new Error('busy') }
    await assert.rejects(log.append('y'.repeat(120)), /busy/)
    await assert.rejects(log.append(1), /busy/)
    assert.equal(segmentsOf(dir).length, before + 1)
    assert.deepEqual(seqs(await log.read(undefined, 10)), [1, 2, 3])
    delete fs.fail.create
    assert.equal((await log.append(1)).seq, 4)
    assert.equal((await (await BeingEventLog.open(dir)).append(1)).seq, 5)
  })

  test('a segment that cannot be removed stays readable and goes later', async () => {
    const dir = tmp.make()
    const fs = faulty()
    const lines: string[] = []
    const log = await BeingEventLog.open(dir, { fs, segmentBytes: SMALL, maxTotalBytes: SMALL * 2, log: (l) => lines.push(l) })
    fs.fail.rm = () => Promise.reject(new Error('busy'))
    await fill(log, 12)
    assert.deepEqual(await readAll(log, 5), range(1, 12))
    assert.ok(lines.length > 0)
    delete fs.fail.rm
    assert.equal((await log.read(`${log.epoch}-0`, 5)).gap?.reason, 'expired')
  })

  test('an event over the ceiling, or no JSON, is refused without spending a seq or showing its body', async () => {
    const log = await BeingEventLog.open(tmp.make(), { maxLineBytes: 100 })
    const refused = (code: string) => (e: unknown): boolean => e instanceof EventLogError && e.code === code && !e.message.includes('zz')
    await assert.rejects(log.append('z'.repeat(200)), refused('EVENT_TOO_LARGE'))
    // Under the ceiling alone, over it with the stamp.
    await assert.rejects(log.append('z'.repeat(90)), refused('EVENT_TOO_LARGE'))
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    for (const bad of [undefined, cycle, 1n]) await assert.rejects(log.append(bad), refused('EVENT_NOT_JSON'))
    assert.equal((await log.append('ok')).seq, 1)
  })
})
