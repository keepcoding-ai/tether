// "Hibernar guia" while its stop is on its way (app/renderer/hibernate-rules.ts): which panes wait for an answer, how any answer
// ends the wait, and when the menu offers the row. Pure: no DOM, no daemon.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { deskWakeStarts, HibernationStops, offersHibernate, ownerDeskSleep } from '../../app/renderer/hibernate-rules.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const slot = (over: Partial<SlotState> = {}): SlotState => ({ slotId: 'a', kind: 'claude', cwd: '/w', status: 'running', ...over })

describe('hibernation: the stop with no answer yet', () => {
  test('the pane waits from the request on; an answer, a refusal or a lost connection ends it and repaints', async () => {
    const ends: Record<string, (d: PromiseWithResolvers<unknown>) => void> = {
      done: d => d.resolve({ t: 'ok', slot: slot({ status: 'exited' }) }),
      refused: d => d.resolve({ t: 'error', code: 'bad-request', message: 'conexão com o tetherd fechada' }),
      thrown: d => d.reject(new Error('the bridge is gone')),
    }
    for (const [how, end] of Object.entries(ends)) {
      const stops = new HibernationStops()
      const answer = Promise.withResolvers<unknown>()
      const seen: boolean[] = []
      const run = stops.run('a', () => answer.promise, () => { seen.push(stops.has('a')) }).then(() => 'answered', () => 'thrown')
      assert.equal(stops.has('a'), true, `${how}: waits at once`)
      assert.equal(offersHibernate(slot(), false, stops.has('a')), false, `${how}: not offered meanwhile`)
      end(answer)
      assert.equal(await run, how === 'thrown' ? 'thrown' : 'answered')
      assert.equal(stops.has('a'), false, `${how}: the wait ended`)
      assert.deepEqual(seen, [false], `${how}: repainted once, with the wait already over`)
      assert.equal(offersHibernate(slot(), false, stops.has('a')), true, `${how}: a pane still alive can be hibernated`)
    }
  })

  test('several panes, or a desk\'s: each ends with its own answer', async () => {
    const stops = new HibernationStops()
    const answers = { a: Promise.withResolvers<void>(), b: Promise.withResolvers<void>(), c: Promise.withResolvers<void>() }
    const repainted: string[] = []
    const runs = Object.entries(answers).map(([id, d]) => stops.run(id, () => d.promise, () => { repainted.push(id) }))
    const all = Promise.allSettled(runs)
    const waiting = (): string[] => ['a', 'b', 'c', 'other'].filter(id => stops.has(id))
    assert.deepEqual(waiting(), ['a', 'b', 'c'], 'and no other pane')
    answers.b.reject(new Error('refused'))
    await runs[1]!.catch(() => {})
    assert.deepEqual(waiting(), ['a', 'c'])
    answers.a.resolve()
    await runs[0]
    assert.deepEqual(waiting(), ['c'])
    answers.c.resolve()
    await all
    assert.deepEqual(waiting(), [])
    assert.deepEqual(repainted, ['b', 'a', 'c'])
  })

  test('asked twice for the same pane, it waits for both answers', async () => {
    const stops = new HibernationStops()
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    let repaints = 0
    const runs = [first, second].map(d => stops.run('a', () => d.promise, () => { repaints++ }))
    first.resolve()
    await runs[0]
    assert.equal(stops.has('a'), true)
    second.resolve()
    await runs[1]
    assert.equal(stops.has('a'), false)
    assert.equal(repaints, 1)
  })

  test('a stop that throws before it is sent leaves nothing waiting', async () => {
    const stops = new HibernationStops()
    await assert.rejects(stops.run('a', () => { throw new Error('no bridge') }, () => {}))
    assert.equal(stops.has('a'), false)
  })
})

test('the menu offers "Hibernar guia" to a live or suspended pane only, not restarting, stopping or on its way to sleep', () => {
  for (const status of ['running', 'starting', 'queued'] as const) assert.equal(offersHibernate(slot({ status }), false, false), true, status)
  assert.equal(offersHibernate(slot({ status: 'exited' }), false, false), false)
  assert.equal(offersHibernate(slot({ status: 'exited' }), true, false), true, 'suspended')
  assert.equal(offersHibernate(slot({ restarting: true }), false, false), false)
  assert.equal(offersHibernate(slot({ stopping: true }), false, false), false)
  assert.equal(offersHibernate(slot(), false, true), false)
  assert.equal(offersHibernate(undefined, false, false), false)
})

describe("an owner's desk sleep with a spared pane, then the desk's wake", () => {
  const OWN = 'own'
  const panes = [OWN, 'a', 'b']

  test('the panes an owner put down around its own pane stay asleep when the desk wakes (the switch, or the wake on purpose)', () => {
    const asleep = new Set<string>()
    const deskSlept = new Set<string>()
    // The owner hibernates its desk; its own pane is spared, so the desk stays awake and the others sleep.
    const r = ownerDeskSleep(panes, [OWN], p => !asleep.has(p))
    assert.equal(r.partial, true)
    assert.deepEqual(r.targets, ['a', 'b'])
    for (const t of r.targets) asleep.add(t)
    // Later the whole desk is hibernated: only the pane awake then is the desk's to wake.
    for (const p of panes) if (!asleep.has(p)) { deskSlept.add(p); asleep.add(p) }
    assert.deepEqual(deskWakeStarts(panes, new Set(), deskSlept, asleep), [OWN], 'only what the desk itself put down starts')
    assert.deepEqual([...deskSlept], [], 'no mark left to resume them on a later wake')
  })

  test('a desk put down whole still wakes whole, and a pane hibernated one by one before stays asleep', () => {
    const asleep = new Set(['b'])
    const r = ownerDeskSleep(panes, [], p => !asleep.has(p))
    assert.deepEqual(r, { partial: false, targets: [OWN, 'a'] })
    const deskSlept = new Set(r.targets)
    for (const t of r.targets) asleep.add(t)
    assert.deepEqual(deskWakeStarts(panes, new Set(), deskSlept, asleep), [OWN, 'a'])
  })

  test('a wake spares what it is told to, and keeps its mark for the next wake', () => {
    const deskSlept = new Set(['a', 'b'])
    assert.deepEqual(deskWakeStarts(panes, new Set(['a']), deskSlept, new Set(['a', 'b'])), ['b'])
    assert.deepEqual([...deskSlept], ['a'])
  })
})
