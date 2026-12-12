// The person's delayed send (extensions/channels/renderer/send-delay.ts, #535 variant B): the queue's order, Esc taking back the
// newest and joining, the counter delivering once, a cancel never delivered, and the delay off sending at once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSendBoard, delayMsOf, joinBack, progressOf, secondsLeft, SendQueue, SEND_DELAY_DEFAULT, type HeldSpeech, type PendingSpeech } from '../../extensions/channels/renderer/send-delay.ts'

const say = (text: string): HeldSpeech => ({ text, to: [], pick: '' })

test('the setting: off, seconds, and the default for anything else', () => {
  assert.equal(SEND_DELAY_DEFAULT, '3')
  assert.equal(delayMsOf('0'), 0)
  assert.equal(delayMsOf(0), 0)
  assert.equal(delayMsOf(false), 0)
  assert.equal(delayMsOf('off'), 0)
  assert.equal(delayMsOf('5'), 5000)
  assert.equal(delayMsOf(10), 10000)
  assert.equal(delayMsOf(undefined), 3000)
  assert.equal(delayMsOf('x'), 3000)
  assert.equal(delayMsOf(-1), 3000)
})

test('the queue keeps send order per channel, and a newer speech is never due before an older one', () => {
  const q = new SendQueue()
  const a = q.hold('c', say('um'), 0, 3000)
  const b = q.hold('c', say('dois'), 100, 3000)
  q.hold('d', say('outro'), 100, 3000)
  // The delay shortened meanwhile: the newer one still waits for the older.
  const c = q.hold('c', say('três'), 200, 500)
  assert.deepEqual(q.of('c').map(p => p.text), ['um', 'dois', 'três'])
  assert.ok(a.due <= b.due && b.due <= c.due)
  assert.equal(c.due, b.due)
  assert.equal(q.count('c'), 3)
  assert.deepEqual(q.takeDue(3000).map(p => p.text), ['um'])
  assert.deepEqual(q.takeDue(3100).map(p => p.text), ['dois', 'outro', 'três'])
  assert.equal(q.size, 0)
})

test('Esc takes the newest back; repeated Esc join the texts one per line in the written order', () => {
  const q = new SendQueue()
  for (const t of ['primeira', 'segunda', 'terceira']) q.hold('c', say(t), 0, 3000)
  q.hold('d', say('de outro canal'), 0, 3000)
  let field = ''
  const order: string[] = []
  for (;;) {
    const p = q.popLast('c')
    if (!p) break
    order.push(p.text)
    field = joinBack(p.text, field)
  }
  assert.deepEqual(order, ['terceira', 'segunda', 'primeira'])
  assert.equal(field, 'primeira\nsegunda\nterceira')
  assert.equal(q.count('c'), 0)
  assert.equal(q.count('d'), 1)
  // Above what the box already has.
  assert.equal(joinBack('volta', 'rascunho'), 'volta\nrascunho')
  assert.equal(joinBack('volta', ''), 'volta')
})

test('"Enviar já" takes the speech and the older ones of its channel; an unknown id takes nothing', () => {
  const q = new SendQueue()
  const ids = ['a', 'b', 'c'].map(t => q.hold('c', say(t), 0, 3000).id)
  assert.deepEqual(q.takeUpTo('c', 999), [])
  assert.deepEqual(q.takeUpTo('c', ids[1]).map(p => p.text), ['a', 'b'])
  assert.deepEqual(q.takeUpTo('c').map(p => p.text), ['c'])
})

test('the counter numbers', () => {
  const p = { at: 0, due: 3000 }
  assert.equal(secondsLeft(p, 0), 3)
  assert.equal(secondsLeft(p, 1), 3)
  assert.equal(secondsLeft(p, 2001), 1)
  assert.equal(secondsLeft(p, 5000), 0)
  assert.equal(progressOf(p, 1500), 0.5)
  assert.equal(progressOf(p, 9000), 1)
})

/** A board on a hand clock: `run()` fires the beat. */
function harness(delay = 3000) {
  let t = 0
  let fire: (() => void) | undefined
  let timers = 0
  const delivered: string[] = []
  const failed: string[] = []
  const changed: string[] = []
  let refuse: string | undefined
  const board = createSendBoard({
    delayMs: () => delay,
    deliver: async (p: PendingSpeech) => { if (p.text === refuse) throw new Error('recusado'); delivered.push(p.text) },
    failed: p => { failed.push(p.text) },
    changed: c => { changed.push(c) },
    now: () => t,
    setTimer: fn => { timers++; fire = fn; return 1 },
    clearTimer: () => { fire = undefined },
  })
  const settle = () => new Promise<void>(r => setTimeout(r, 0))
  return {
    board, delivered, failed, changed,
    at(ms: number) { t = ms; fire?.() },
    get running() { return fire !== undefined },
    get timers() { return timers },
    set delay(ms: number) { delay = ms },
    refuse(text: string) { refuse = text },
    settle,
  }
}

test('the counter ends: delivered once, in order, and the clock stops', async () => {
  const h = harness()
  assert.ok(h.board.hold('c', say('um')))
  h.at(100)
  assert.ok(h.board.hold('c', say('dois')))
  assert.equal(h.timers, 1, 'one clock for the host')
  h.at(2999)
  await h.settle()
  assert.deepEqual(h.delivered, [], 'nothing before the counter ends')
  h.at(3000)
  await h.settle()
  assert.deepEqual(h.delivered, ['um'])
  h.at(3100)
  h.at(3200)
  await h.settle()
  assert.deepEqual(h.delivered, ['um', 'dois'], 'each once')
  assert.equal(h.running, false, 'no clock at rest')
  assert.equal(h.board.count('c'), 0)
})

test('a cancelled or taken-back speech is never delivered', async () => {
  const h = harness()
  const a = h.board.hold('c', say('cancelada'))!
  h.board.hold('c', say('esc'))
  assert.equal(h.board.popLast('c')?.text, 'esc')
  assert.equal(h.board.cancel(a.id)?.text, 'cancelada')
  assert.equal(h.board.cancel(a.id), undefined)
  assert.equal(h.running, false)
  h.at(10000)
  await h.settle()
  assert.deepEqual(h.delivered, [])
})

test('delay 0 holds nothing: the box sends as today', () => {
  const h = harness(0)
  assert.equal(h.board.hold('c', say('na hora')), undefined)
  assert.equal(h.board.count('c'), 0)
  assert.equal(h.timers, 0)
})

test('an empty Enter delivers all of the channel now, in order, and only that channel', async () => {
  const h = harness()
  h.board.hold('c', say('um'))
  h.board.hold('d', say('outro'))
  h.board.hold('c', say('dois'))
  h.board.sendNow('c')
  await h.settle()
  assert.deepEqual(h.delivered, ['um', 'dois'])
  assert.equal(h.board.count('d'), 1)
  h.at(3000)
  await h.settle()
  assert.deepEqual(h.delivered, ['um', 'dois', 'outro'])
})

test('a refused delivery is given back, and the next one still goes after it', async () => {
  const h = harness()
  h.refuse('um')
  h.board.hold('c', say('um'))
  h.board.hold('c', say('dois'))
  h.at(3000)
  await h.settle()
  await h.settle()
  assert.deepEqual(h.failed, ['um'])
  assert.deepEqual(h.delivered, ['dois'])
})

test('the window closing takes everything back, undelivered', async () => {
  const h = harness()
  h.board.hold('c', say('um'))
  h.board.hold('d', say('dois'))
  assert.deepEqual(h.board.takeAll().map(p => p.text), ['um', 'dois'])
  assert.equal(h.running, false)
  h.at(9000)
  await h.settle()
  assert.deepEqual(h.delivered, [])
})
