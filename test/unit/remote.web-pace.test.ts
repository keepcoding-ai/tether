// The pace of a device's requests (remote/web/src/pace.ts), measured by what a house of before refuses: it counts requests, and
// closes the session of who insists. The house of now puts them in line (src/remoted/queue.ts) and says so.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Pace, PACE, type PaceStore, type Rank } from '../../remote/web/src/pace.ts'

/** The ceilings of a house of before, in a sliding minute. */
const LIMITS = { requestsPerMin: 120, gesturesPerMin: 30, hsPerTicketPerMin: 6 }
class DeviceLimiter {
  readonly #at: Record<'requests' | 'gestures', number[]> = { requests: [], gestures: [] }
  #one(of: 'requests' | 'gestures', max: number, now: number): 'ok' | 'limit' {
    const at = this.#at[of] = this.#at[of].filter((t) => now - t < 60_000)
    if (at.length >= max) return 'limit'
    at.push(now)
    return 'ok'
  }
  request(now: number): 'ok' | 'limit' { return this.#one('requests', LIMITS.requestsPerMin, now) }
  gesture(now: number): 'ok' | 'limit' { return this.#one('gestures', LIMITS.gesturesPerMin, now) }
}

class Clock {
  now = 1_000_000
  #timers: { at: number; fn: () => void }[] = []
  readonly deps = {
    now: () => this.now,
    setTimer: (fn: () => void, ms: number): unknown => { const t = { at: this.now + ms, fn }; this.#timers.push(t); return t },
    clearTimer: (t: unknown): void => { this.#timers = this.#timers.filter((x) => x !== t) },
  }
  async pass(ms: number): Promise<void> {
    const end = this.now + ms
    for (;;) {
      await new Promise((r) => setImmediate(r))
      const next = this.#timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      this.#timers = this.#timers.filter((t) => t !== next)
      this.now = Math.max(this.now, next.at)
      next.fn()
    }
    this.now = end
  }
}
const memory = (): PaceStore => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v) } } }

function bench(pace: Pace, clock: Clock, refuse: () => boolean = () => false): { ask(rank: Rank, name?: string, gesture?: boolean): void; sent: { at: number; name: string }[]; limiter: DeviceLimiter; verdicts: string[] } {
  const sent: { at: number; name: string }[] = [], limiter = new DeviceLimiter(), verdicts: string[] = []
  return {
    sent, limiter, verdicts,
    ask(rank, name = rank, gesture = false) {
      void pace.turn({ rank, gesture }).then(async (ok) => {
        if (!ok) return
        sent.push({ at: clock.now, name })
        verdicts.push(limiter.request(clock.now), ...(gesture ? [limiter.gesture(clock.now)] : []))
        await Promise.resolve()
        pace.done(rank, refuse())
      })
    },
  }
}

test('a flood of every rank never passes the house\'s limits, and all of it goes in the end', async () => {
  const clock = new Clock(), b = bench(new Pace('h', clock.deps), clock)
  for (let i = 0; i < 200; i++) { b.ask('screen'); b.ask('rest') }
  for (let i = 0; i < 40; i++) b.ask('act', 'act', true)
  await clock.pass(20 * 60_000)
  assert.equal(b.sent.length, 440)
  assert.ok(b.verdicts.every((v) => v === 'ok'))
})

test('the rest leaves room: with it waiting by the hundred, what the person does and sees goes at once', async () => {
  const clock = new Clock(), b = bench(new Pace('h', clock.deps), clock)
  for (let i = 0; i < 300; i++) b.ask('rest')
  await clock.pass(5_000)
  assert.equal(b.sent.length, PACE.rest)
  for (let i = 0; i < 60; i++) b.ask('screen', 'seen')
  b.ask('act', 'done')
  await clock.pass(0)
  assert.equal(b.sent.filter((s) => s.name === 'seen').length, 60)
  assert.equal(b.sent.filter((s) => s.name !== 'rest')[0]!.name, 'seen')
  assert.ok(b.sent.some((s) => s.name === 'done'))
})

test('a reload goes on from the same count, and so do the handshakes; a session closed for the limit waits over a minute', async () => {
  const clock = new Clock(), store = memory(), one = new Pace('h', { ...clock.deps, store }), a = bench(one, clock)
  for (let i = 0; i < PACE.reads; i++) a.ask('screen')
  await clock.pass(1_000)
  assert.equal(a.sent.length, PACE.reads)
  const two = new Pace('h', { ...clock.deps, store }), b = bench(two, clock)
  b.ask('screen')
  await clock.pass(50_000)
  assert.equal(b.sent.length, 0)
  await clock.pass(12_000)
  assert.equal(b.sent.length, 1)
  for (let i = 0; i < PACE.dials; i++) { assert.equal(two.dialWait(), 0); two.dialled() }
  assert.ok(PACE.dials < LIMITS.hsPerTicketPerMin)
  assert.ok(new Pace('h', { ...clock.deps, store }).dialWait() > 60_000)
  await clock.pass(PACE.windowMs)
  assert.equal(one.dialWait(), 0)
  one.closed()
  assert.ok(two.dialWait() > 60_000 && two.closedFor > 60_000)
})

test('refused: everything holds, then goes one at a time until one passes; one whose session ended does not go', async () => {
  const clock = new Clock(), pace = new Pace('h', clock.deps)
  let refuse = true
  const b = bench(pace, clock, () => refuse)
  b.ask('screen')
  await clock.pass(0)
  for (let i = 0; i < 10; i++) b.ask('screen')
  let alive = true
  const gone = pace.turn({ rank: 'screen', alive: () => alive })
  alive = false
  pace.wake()
  assert.equal(await gone, false)
  await clock.pass(PACE.holdMs - 1)
  assert.equal(b.sent.length, 1)
  await clock.pass(1)
  assert.equal(b.sent.length, 2)
  refuse = false
  await clock.pass(PACE.holdMs * 2)
  assert.equal(b.sent.length, 11)
})

test('a house that queues: nothing is counted, only how many are on their way; a refusal brings the count back', async () => {
  const clock = new Clock(), pace = new Pace('h', clock.deps)
  let refuse = false, flying = 0, most = 0
  const answers: (() => void)[] = []
  const ask = (rank: Rank): void => { void pace.turn({ rank }).then(() => { most = Math.max(most, ++flying); answers.push(() => { flying--; pace.done(rank, refuse) }) }) }
  const drain = async (): Promise<number> => { let n = 0; for (;;) { await clock.pass(0); const a = answers.shift(); if (!a) return n; a(); n++ } }
  pace.queued(true)
  for (let i = 0; i < 200; i++) ask(i % 2 ? 'rest' : 'screen')
  assert.equal(await drain(), 200)
  assert.ok(most <= PACE.queuedInFlight)
  refuse = true
  ask('screen')
  await drain()
  refuse = false
  ask('rest')
  await clock.pass(PACE.holdMs)
  assert.equal(await drain(), 0, 'the minute is spent, and it counts again')
})
