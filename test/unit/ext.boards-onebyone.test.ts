// The rules of "one by one" (extensions/boards/one-rules.ts): who is next, skip, stop and resume, the count of ISSUES (an issue with
// several requests is one), the way back, the end line, and the 5 s hold of the acts the issue cannot undo (one timer at most, alive
// only while an act waits; undone it never goes; the pane closed it goes).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  HOLD_MS, Hold, IDLE, askCount, asksOf, begin, endPass, answerOf, leftOf, nextOf, offerLine, offers, passLine, resolvedOne, skipOne, skippedLeft, stopPass, undoneOne,
  waitingIds, type HoldTimers, type OneState,
} from '../../extensions/boards/one-rules.ts'

const row = (id: string, withYou: number, o: { stage?: 'doing' | 'closed'; rest?: 'suspended' } = {}) => ({ id, withYou, stage: o.stage ?? 'doing', ...(o.rest ? { rest: o.rest } : {}) }) as never

describe('who waits, in the list\'s order', () => {
  test('closed and resting issues do not wait; each issue once, in the order given', () => {
    const rows = [row('a', 2), row('b', 0), row('c', 1, { stage: 'closed' }), row('d', 1, { rest: 'suspended' }), row('e', 1), row('a', 2)]
    assert.deepEqual(waitingIds(rows), ['a', 'e'])
    assert.deepEqual(offerLine(6), { text: '6 esperam você', act: 'Uma por uma' })
    assert.deepEqual(offerLine(1), { text: '1 espera você', act: 'Resolver' })
  })
})

describe('the requests of one issue', () => {
  const doc = {
    summary: { to: 'user' },
    questions: [{ id: 'q1', text: 'qual cor?', suggestion: 'verde', options: ['verde', 'azul'], state: 'open' }, { id: 'q2', text: 'feita', state: 'resolved' }],
    deliverables: [{ id: 'd3', text: 'a tela', description: 'abra', passlist: [{ id: 'c1', text: 'abre', passed: { at: 'x' } }, { id: 'c2', text: 'fecha' }], state: 'delivered' }, { id: 'd4', text: 'outra', state: 'approved' }],
  }
  test('open questions then deliveries; handled ones are gone; a delivery waits only when the issue is for her', () => {
    assert.deepEqual(asksOf(doc).map((a) => [a.kind, a.id]), [['q', 'q1'], ['d', 'd3']])
    assert.deepEqual(asksOf(doc, new Set(['q1'])).map((a) => a.id), ['d3'])
    assert.deepEqual(asksOf(doc, new Set(['q1', 'd3'])), [])
    assert.deepEqual(asksOf({ ...doc, summary: { to: 'a1' } }).map((a) => a.id), ['q1'])
    assert.deepEqual(asksOf(doc)[0], { kind: 'q', id: 'q1', text: 'qual cor?', options: ['verde', 'azul'], suggestion: 'verde' })
  })
  test('a delivery carries its description and its passlist, each check passed or not', () => {
    assert.deepEqual(asksOf(doc)[1], { kind: 'd', id: 'd3', text: 'a tela', options: [], description: 'abra', passlist: [{ id: 'c1', text: 'abre', passed: true }, { id: 'c2', text: 'fecha', passed: false }] })
  })
  test('the answer is the words, else the suggestion, else nothing yet', () => {
    assert.equal(answerOf('  azul ', 'verde'), 'azul')
    assert.equal(answerOf('', 'verde'), 'verde')
    assert.equal(answerOf('  ', undefined), undefined)
  })
  test('"2 de 3" counts the requests of the issue, from the count it had when it opened', () => {
    assert.deepEqual([askCount(3, 3), askCount(3, 2), askCount(3, 1), askCount(1, 1)], [{ at: 1, of: 3 }, { at: 2, of: 3 }, { at: 3, of: 3 }, { at: 1, of: 1 }])
  })
})

describe('the pass', () => {
  const W = ['a', 'b', 'c', 'd']
  test('opens the first that waits; resolved, the next; the count is of issues and drops by one', () => {
    let s = begin(undefined, W)
    assert.deepEqual([s.on, nextOf(s, W), leftOf(s, W), passLine(s, W)?.text], [true, 'a', 4, 'Faltam 4'])
    s = resolvedOne(s, 'a', 'respondida')
    assert.deepEqual([nextOf(s, W), leftOf(s, W), passLine(s, W)], ['b', 3, { text: 'Faltam 3', dim: '1 resolvida' }])
    // the issue is still waiting in the summaries (the act is held, or the event is late): it is not counted nor opened again
    assert.equal(nextOf(s, W), 'b')
  })
  test('skip leaves it for later and says so; Esc stops and starting again resumes there', () => {
    let s = begin(undefined, W)
    s = skipOne(resolvedOne(s, 'a', 'respondida'), 'b')
    assert.deepEqual([nextOf(s, W), leftOf(s, W), passLine(s, W)?.dim], ['c', 2, '1 resolvida, 1 pulada'])
    s = stopPass(s)
    assert.deepEqual([s.on, s.end, offers(s, W)], [false, false, true])
    const again = begin(s, W)
    assert.deepEqual([again.on, nextOf(again, W), again.done, again.skip], [true, 'c', ['a'], ['b']], 'goes on from where it was')
  })
  test('at the end: how many resolved and skipped, with a way back to the skipped', () => {
    let s = begin(undefined, ['a', 'b', 'c'])
    s = resolvedOne(skipOne(resolvedOne(s, 'a', 'x'), 'b'), 'c', 'y')
    assert.equal(nextOf(s, ['a', 'b', 'c']), undefined)
    s = endPass(s)
    const waiting = ['b'] // the resolved ones stopped waiting
    assert.deepEqual(passLine(s, waiting), { text: '2 resolvidas, 1 pulada', back: 'Voltar à pulada' })
    assert.deepEqual(skippedLeft(s, waiting), ['b'])
    assert.equal(offers(s, waiting), false, 'only skipped ones left: no new offer, the way back is the line')
    const back = begin(s, waiting)
    assert.deepEqual([back.on, back.skip, nextOf(back, waiting)], [true, [], 'b'], 'going back offers the skipped again')
    assert.equal(passLine(endPass(IDLE), []) ?.text, '0 resolvidas')
  })
  test('the end with nothing skipped starts clean the next time', () => {
    const s = endPass(resolvedOne(begin(undefined, ['a']), 'a', 'x'))
    const next = begin(s, ['z'])
    assert.deepEqual([next.done, next.skip, next.end], [[], [], false])
  })
  test('undo brings the last one back, open, and the count with it', () => {
    let s = begin(undefined, W)
    s = resolvedOne(resolvedOne(s, 'a', 'x'), 'b', 'y')
    assert.equal(leftOf(s, W), 2)
    s = undoneOne(s, 'b')
    assert.deepEqual([s.done, s.how, leftOf(s, W), nextOf(s, W), s.on], [['a'], { a: 'x' }, 3, 'b', true])
    const after = undoneOne(endPass(s), 'a')
    assert.deepEqual([after.on, after.end], [true, false], 'also from the end line')
  })
  test('answering one that was skipped takes it out of the skipped', () => {
    const s = resolvedOne(skipOne(begin(undefined, W), 'b'), 'b', 'x')
    assert.deepEqual([s.skip, s.done], [[], ['b']])
  })
})

describe('the hold of an approval or a return', () => {
  function bench() {
    const sent: string[] = []
    const timers: { fn: () => void; ms: number; id: number; live: boolean }[] = []
    const t: HoldTimers = {
      set: (fn, ms) => { const x = { fn, ms, id: timers.length, live: true }; timers.push(x); return x },
      clear: (h) => { (h as { live: boolean }).live = false },
    }
    const live = (): number => timers.filter((x) => x.live).length
    const fire = (): void => { for (const x of timers) if (x.live) { x.live = false; x.fn() } }
    return { hold: new Hold<string>((a) => sent.push(a), t), sent, timers, live, fire }
  }

  test('held for 5 s, then sent; no timer alive before nor after', () => {
    const b = bench()
    assert.deepEqual([b.live(), b.hold.armed], [0, false])
    b.hold.start('aprova d1')
    assert.deepEqual([b.live(), b.timers[0]!.ms, b.hold.pending, b.sent], [1, HOLD_MS, 'aprova d1', []])
    b.fire()
    assert.deepEqual([b.sent, b.live(), b.hold.armed, b.hold.pending], [['aprova d1'], 0, false, undefined])
  })
  test('undone within the time: given back, never sent, timer cleared', () => {
    const b = bench()
    b.hold.start('aprova d1')
    assert.equal(b.hold.undo(), 'aprova d1')
    b.fire()
    assert.deepEqual([b.sent, b.live(), b.hold.undo()], [[], 0, undefined])
  })
  test('a second act sends the first at once: one timer at most', () => {
    const b = bench()
    b.hold.start('um')
    b.hold.start('dois')
    assert.deepEqual([b.sent, b.live(), b.hold.pending], [['um'], 1, 'dois'])
    b.fire()
    assert.deepEqual(b.sent, ['um', 'dois'])
  })
  test('the pane closed while one waits: it is sent, not lost, and nothing stays alive', () => {
    const b = bench()
    b.hold.start('devolve d2')
    b.hold.dispose()
    assert.deepEqual([b.sent, b.live()], [['devolve d2'], 0])
    b.hold.dispose()
    assert.deepEqual(b.sent, ['devolve d2'], 'once')
  })
})

test('the state is a value: the functions do not change what they were given', () => {
  const s: OneState = begin(undefined, ['a', 'b'])
  const frozen = JSON.stringify(s)
  resolvedOne(s, 'a', 'x'); skipOne(s, 'b'); stopPass(s); endPass(s); undoneOne(s, 'a')
  assert.equal(JSON.stringify(s), frozen)
})
