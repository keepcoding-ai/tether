// The pane that stays with the person ("D ajustada"): the pure rules (with-you-rules.ts) and the daemon's one scheduler
// (daemon/with-you.ts) over a door faked in memory (objects that announce like the real ones, slots with a settable draft, a
// delivery that records) and a hand-moved clock. The ownership store is the real one. Nothing touches a home, pipe or tetherd.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { OwnershipStore } from '../../extensions/for-agents/daemon/ownership.ts'
import { WithYou, type WithYouApi, type WithYouClock } from '../../extensions/for-agents/daemon/with-you.ts'
import { EXT_ID } from '../../extensions/for-agents/manifest.ts'
import { OBJECT_KEYS, type Effective, type Hand } from '../../extensions/for-agents/rules.ts'
import {
  ANSWER_KEY, NUDGE_KEY, afterKeep, afterNudge, askStep, askText, configOf, heldRows, mayAsk, nudgeAt, nudgeDue, openAsk, startQuiet,
  touched, watched, type Ask,
} from '../../extensions/for-agents/with-you-rules.ts'

const CFG = configOf('30', '20')
const T0 = Date.parse('2026-12-12T10:00:00.000Z')
const taken: Hand = { with: 'user', why: 'taken', by: 'typing', since: '2026-12-12T10:00:00.000Z' }
const byPane: Effective = { commander: 'boss', via: 'pane', hand: 'user', handWhy: 'taken' }

describe('with-you rules', () => {
  test('settings: 30 s and 20 s by default; off turns the whole feature off; answer off = no deadline', () => {
    assert.deepEqual(configOf(undefined, undefined), { nudgeMs: 30_000, answerMs: 20_000 })
    assert.deepEqual(configOf('off', '20'), {})
    assert.deepEqual(configOf('60', 'off'), { nudgeMs: 60_000 })
    assert.deepEqual(configOf('nonsense', 'x'), { nudgeMs: 30_000, answerMs: 20_000 })
  })

  test('one nudge per quiet period: due after N s, not again until a touch, re-armed by the touch', () => {
    let q = startQuiet(T0)
    assert.equal(nudgeAt(q, CFG), T0 + 30_000)
    assert.equal(nudgeDue(q, CFG, T0 + 29_999, false), false)
    assert.equal(nudgeDue(q, CFG, T0 + 30_000, false), true)
    q = afterNudge(q)
    assert.equal(nudgeAt(q, CFG), undefined)
    assert.equal(nudgeDue(q, CFG, T0 + 600_000, false), false, 'a quiet period gives one nudge, however long')
    q = touched(q, T0 + 700_000)
    assert.equal(nudgeAt(q, CFG), T0 + 730_000, 'she touched it and went quiet again: re-armed')
    assert.equal(nudgeDue(startQuiet(T0), CFG, T0 + 30_000, true), false, 'an open request makes the nudge moot')
  })

  test('off is today: no nudge, no request', () => {
    const off = configOf('off', '20')
    assert.equal(nudgeAt(startQuiet(T0), off), undefined)
    assert.equal(nudgeDue(startQuiet(T0), off, T0 + 10 ** 9, false), false)
    assert.equal(mayAsk({ state: 'user', hand: taken, quiet: startQuiet(T0) }, off, T0 + 10 ** 9), 'off')
  })

  test('the request: only after N s of quiet, never twice after "Ainda preciso" until she touches it', () => {
    const q = startQuiet(T0)
    assert.equal(mayAsk({ state: 'user', hand: taken, quiet: q }, CFG, T0 + 5_000), 'in-use')
    assert.equal(mayAsk({ state: 'user', hand: taken, quiet: q }, CFG, T0 + 30_000), undefined)
    assert.equal(mayAsk({ state: 'owner' }, CFG, T0), 'yours')
    const kept = afterKeep(q)
    assert.equal(mayAsk({ state: 'user', hand: taken, quiet: kept }, CFG, T0 + 10 ** 6), 'in-use')
    assert.equal(nudgeAt(kept, CFG), undefined, 'no nudge after "Ainda preciso" either')
    const again = touched(kept, T0 + 10 ** 6)
    assert.equal(mayAsk({ state: 'user', hand: taken, quiet: again }, CFG, T0 + 10 ** 6 + 30_000), undefined)
  })

  test('typing over an open request answers "Ainda preciso"', () => {
    const ask = openAsk('boss', T0, CFG)
    assert.deepEqual(askStep(ask, { now: T0 + 1_000, hand: taken, unsent: true, typed: true }), { do: 'keep', why: 'typed' })
    assert.deepEqual(askStep({ ...ask, answer: 'keep' }, { now: T0 + 1_000, hand: taken, unsent: false }), { do: 'keep', why: 'answered' })
  })

  test('the request says what happens with no answer, only when there is a deadline', () => {
    assert.equal(askText('Atrium', openAsk('boss', T0, CFG)), 'Pede esta guia de volta. Sem resposta, ela volta para Atrium.')
    assert.equal(askText('Atrium', openAsk('boss', T0, configOf('30', 'off'))), 'Pede esta guia de volta.')
  })

  test('the timeout takes; "Devolver" gives at once', () => {
    const ask = openAsk('boss', T0, CFG)
    assert.equal(ask.until, new Date(T0 + 20_000).toISOString())
    assert.deepEqual(askStep(ask, { now: T0 + 19_999, hand: taken, unsent: false }), { do: 'wait', at: T0 + 20_000 })
    assert.deepEqual(askStep(ask, { now: T0 + 20_000, hand: taken, unsent: false }), { do: 'give', why: 'timeout' })
    assert.deepEqual(askStep(ask, { now: T0 + 1_000, hand: undefined, unsent: true }), { do: 'give', why: 'answered' })
  })

  test('unsent text is never taken: the deadline waits and looks again', () => {
    const ask = openAsk('boss', T0, CFG)
    const step = askStep(ask, { now: T0 + 60_000, hand: taken, unsent: true })
    assert.equal(step.do, 'wait')
    assert.ok(step.do === 'wait' && step.at !== undefined && step.at > T0 + 60_000)
    const noDeadline = openAsk('boss', T0, configOf('30', 'off'))
    assert.deepEqual(askStep(noDeadline, { now: T0 + 10 ** 9, hand: taken, unsent: false }), { do: 'wait' })
  })

  test('the lock ("Pegar para mim") blocks nudge and request, and closes an open request', () => {
    const locked: Hand = { ...taken, by: 'gesture', keep: true }
    assert.equal(watched(byPane, locked), false)
    assert.equal(watched(byPane, taken), true)
    assert.equal(mayAsk({ state: 'user', hand: locked, quiet: startQuiet(T0) }, CFG, T0 + 10 ** 6), 'kept')
    assert.deepEqual(askStep(openAsk('boss', T0, CFG), { now: T0 + 30_000, hand: locked, unsent: false }), { do: 'keep', why: 'locked' })
  })

  test('watched: not the agent\'s own pane, not a paused one, not one held through the desk', () => {
    assert.equal(watched({ commander: 'boss', via: 'self', hand: 'user', handWhy: 'taken' }, taken), false)
    assert.equal(watched({ commander: 'boss', via: 'pane', hand: 'user', handWhy: 'paused' }, { ...taken, why: 'paused' }), false)
    assert.equal(watched({ commander: 'boss', via: 'desk', hand: 'user', handWhy: 'taken' }, undefined), false)
    assert.equal(watched({ hand: 'user' }, taken), false)
  })

  test('the "Comigo" rows: held panes oldest first, with the lock and the request', () => {
    const ask: Ask = openAsk('boss', T0, CFG)
    const r = heldRows([
      { id: 'b', eff: byPane, hand: { ...taken, since: '2026-12-12T10:05:00.000Z' }, ask },
      { id: 'a', eff: byPane, hand: { ...taken, keep: true }, ask: undefined },
      { id: 'c', eff: { commander: 'boss', via: 'pane', hand: 'owner' }, hand: undefined, ask: undefined },
    ])
    assert.deepEqual(r.rows.map((x) => [x.paneId, x.keep, x.asked]), [['a', true, false], ['b', false, true]])
    assert.equal(r.asking, true)
  })
})

// ---- the daemon's scheduler ------------------------------------------------------------------------------------------------------

interface Fake {
  api: WithYouApi
  store: OwnershipStore
  clock: WithYouClock & { t: number; pending: { fn: () => void; at: number }[]; advance(ms: number): void }
  told: { to: string; body: string }[]
  draft: Set<string>
  settings: Map<string, unknown>
  timersSet: () => number
  withYou: WithYou
}

function fake(): Fake {
  const data = new Map<string, unknown>()
  const listeners = new Set<(e: { kind: 'desk' | 'pane'; id: string; key: string; value: unknown }) => void>()
  const k = (kind: string, id: string, key: string): string => `${kind}|${id}|${key}`
  const objects = {
    ready: Promise.resolve(),
    get: (kind: string, id: string, key: string) => data.get(k(kind, id, key)),
    entries: (kind: string, key: string) => [...data].filter(([x]) => x.startsWith(`${kind}|`) && x.endsWith(`|${key}`)).map(([x, v]) => [x.split('|')[1], v]),
    set: async (kind: 'desk' | 'pane', id: string, key: string, value: unknown) => {
      if (value === undefined) { if (!data.has(k(kind, id, key))) return; data.delete(k(kind, id, key)) } else data.set(k(kind, id, key), value)
      for (const l of [...listeners]) l({ kind, id, key, value })
    },
    onDidChange: (l: (e: { kind: 'desk' | 'pane'; id: string; key: string; value: unknown }) => void) => { listeners.add(l); return { dispose: () => listeners.delete(l) } },
  }
  const desks = { ready: Promise.resolve(), map: () => ({ desks: [{ id: 'd1', name: 'Mesa 1', kind: 'queue', panes: [{ id: 'p1' }, { id: 'boss' }] }], drawer: [] }), deskOf: () => ({ id: 'd1', name: 'Mesa 1' }) }
  const draft = new Set<string>()
  const slots = {
    get: (id: string) => ({ slotId: id, name: id, kind: 'claude', status: 'running' }),
    userFree: (id: string) => !draft.has(id),
  }
  const told: { to: string; body: string }[] = []
  const settings = new Map<string, unknown>([[`extensions.${EXT_ID}.${NUDGE_KEY}`, '30'], [`extensions.${EXT_ID}.${ANSWER_KEY}`, '20']])
  let timers = 0
  const clock = {
    t: T0,
    pending: [] as { fn: () => void; at: number }[],
    now: () => clock.t,
    set: (fn: () => void, ms: number) => { timers++; const h = { fn, at: clock.t + ms }; clock.pending.push(h); return h },
    clear: (h: unknown) => { clock.pending = clock.pending.filter((p) => p !== h) },
    advance(ms: number) {
      clock.t += ms
      for (;;) {
        const due = clock.pending.filter((p) => p.at <= clock.t).sort((a, b) => a.at - b.at)[0]
        if (!due) return
        clock.pending = clock.pending.filter((p) => p !== due)
        due.fn()
      }
    },
  }
  const api = {
    objects, desks, slots, settings: { get: (key: string) => settings.get(key) },
    delivery: { deliver: async (to: string, msg: { body: string }) => { told.push({ to, body: msg.body }); return { id: 'r', state: 'delivered' } } },
    log: () => {}, requests: { handle: () => ({ dispose() {} }) },
  } as unknown as WithYouApi
  const store = new OwnershipStore(api.objects, api.desks)
  const withYou = new WithYou(api, store, clock)
  objects.onDidChange((e) => withYou.objectChanged(e))
  return { api, store, clock, told, draft, settings, timersSet: () => timers, withYou }
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r))

/** Pane p1 given to `boss`, then taken by typing at T0. */
async function heldByTyping(f: Fake): Promise<void> {
  await f.store.givePane('p1', 'boss')
  await f.store.take({ pane: 'p1' }, 'taken', 'typing')
}

describe('with-you scheduler', () => {
  test('one nudge per quiet period through the for-agents channel; a touch re-arms it; the nudge gives nothing back', async () => {
    const f = fake()
    await heldByTyping(f)
    f.clock.advance(29_000)
    assert.equal(f.told.length, 0)
    f.clock.advance(1_000)
    assert.equal(f.told.length, 1)
    assert.equal(f.told[0]!.to, 'boss')
    assert.match(f.told[0]!.body, /agents request p1/)
    assert.equal(f.store.effectiveOf('p1').hand, 'user', 'the nudge never gives the pane back')
    f.clock.advance(300_000)
    assert.equal(f.told.length, 1, 'one nudge per quiet period')
    f.withYou.touch('p1', 'pointer')
    f.clock.advance(30_000)
    assert.equal(f.told.length, 2, 'touched, then quiet again: one more')
  })

  test('touches cost no timer: 200 held panes and many touches keep a single armed timer', async () => {
    const f = fake()
    for (let i = 0; i < 200; i++) { await f.store.givePane(`x${i}`, 'boss'); await f.store.take({ pane: `x${i}` }, 'taken', 'typing') }
    for (let i = 0; i < 2000; i++) f.withYou.touch(`x${i % 200}`, 'key')
    assert.equal(f.clock.pending.length, 1, 'one timer for every pane')
  })

  test('no pane held, no timer: giving the pane back (or revoking it) stops the one timer at once, and nothing is told', async () => {
    const f = fake()
    await heldByTyping(f)
    assert.equal(f.clock.pending.length, 1)
    await f.store.giveBack({ pane: 'p1' })
    assert.equal(f.clock.pending.length, 0, 'the timer is gone with the hold')
    await f.store.take({ pane: 'p1' }, 'taken', 'typing')
    await f.store.revokePane('p1')
    assert.equal(f.clock.pending.length, 0, 'revoked: nothing waits')
    f.clock.advance(10 ** 6)
    assert.equal(f.told.length, 0)
    f.withYou.touch('p1', 'key')
    assert.equal(f.clock.pending.length, 0, 'a touch of a pane nobody commands arms nothing')
  })

  test('request, then no answer: the timeout gives the pane back to the owner, who is told once', async () => {
    const f = fake()
    await heldByTyping(f)
    f.clock.advance(30_000)
    const r = await f.withYou.request('p1', 'boss')
    assert.equal('state' in r && r.state, 'asked')
    f.clock.advance(19_000)
    assert.equal(f.store.effectiveOf('p1').hand, 'user')
    f.clock.advance(1_000)
    await flush()
    assert.equal(f.store.effectiveOf('p1').hand, 'owner')
    assert.equal(f.api.objects.get('pane', 'p1', OBJECT_KEYS.ask), undefined)
  })

  test('request with unsent text in the box: never taken; taken once the box is empty', async () => {
    const f = fake()
    await heldByTyping(f)
    f.clock.advance(30_000)
    await f.withYou.request('p1', 'boss')
    f.draft.add('p1')
    f.clock.advance(120_000)
    await flush()
    assert.equal(f.store.effectiveOf('p1').hand, 'user', 'unsent text is never taken')
    f.draft.delete('p1')
    f.clock.advance(5_000)
    await flush()
    assert.equal(f.store.effectiveOf('p1').hand, 'owner')
  })

  test('typing answers "Ainda preciso": she keeps it, the owner is told, and no new request until she is quiet again', async () => {
    const f = fake()
    await heldByTyping(f)
    f.clock.advance(30_000)
    await f.withYou.request('p1', 'boss')
    const before = f.told.length
    f.withYou.touch('p1', 'key')
    await flush()
    assert.equal(f.store.effectiveOf('p1').hand, 'user')
    assert.equal(f.api.objects.get('pane', 'p1', OBJECT_KEYS.ask), undefined)
    assert.match(f.told[before]!.body, /ainda precisa/)
    assert.deepEqual(await f.withYou.request('p1', 'boss'), { refused: 'in-use' })
    f.clock.advance(40_000)
    assert.equal('state' in (await f.withYou.request('p1', 'boss')), true)
  })

  test('"Ainda preciso" from the banner: kept, no nudge and no request until a touch', async () => {
    const f = fake()
    await heldByTyping(f)
    f.clock.advance(30_000)
    await f.withYou.request('p1', 'boss')
    const ask = f.api.objects.get('pane', 'p1', OBJECT_KEYS.ask) as Ask
    await f.api.objects.set('pane', 'p1', OBJECT_KEYS.ask, { ...ask, answer: 'keep' })
    await flush()
    const n = f.told.length
    f.clock.advance(600_000)
    assert.equal(f.told.length, n, 'no nudge')
    assert.deepEqual(await f.withYou.request('p1', 'boss'), { refused: 'in-use' })
  })

  test('"Pegar para mim": no nudge, the request is refused as kept', async () => {
    const f = fake()
    await heldByTyping(f)
    await f.api.objects.set('pane', 'p1', OBJECT_KEYS.hand, { ...taken, keep: true })
    f.clock.advance(600_000)
    assert.equal(f.told.length, 0)
    assert.deepEqual(await f.withYou.request('p1', 'boss'), { refused: 'kept' })
  })

  test('off is today: no nudge, the request refused, nothing taken', async () => {
    const f = fake()
    f.settings.set(`extensions.${EXT_ID}.${NUDGE_KEY}`, 'off')
    await heldByTyping(f)
    f.clock.advance(10 ** 7)
    assert.equal(f.told.length, 0)
    assert.equal(f.clock.pending.length, 0, 'nothing scheduled at rest')
    assert.deepEqual(await f.withYou.request('p1', 'boss'), { refused: 'off' })
    assert.equal(f.store.effectiveOf('p1').hand, 'user')
  })
})
