// The broadcast's waves over the real store and fake slots (no app, no desk map: the daemon alone): a live target gets the line
// at once, a suspended and a hibernated one are woken through the core's start, get the ORIGINAL line when they run, and go back
// to the state they had (`slots.sleep`) on their busy -> idle edge; WAKE_CAP bounds the woken of the whole tether; a round that
// closes puts back an idle woken target and drops one still waiting; the person's pane is not woken (`with-user`); a restart
// puts back the woken ones the round file holds.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import type { DeliveryMessage, DeliveryReceipt } from '../../src/daemon/ext-api.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { createChannels, WAKE_CAP, type Channels, type ChannelsApi, type PollClock } from '../../extensions/channels/daemon/fanout.ts'
import { openStore, type ChannelStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'
import { idleIo } from './channels.idle-io.ts'

const T0 = Date.parse('2026-12-12T10:00:00Z')

describe('broadcast: the waves wake the sleeping targets and put each one back', () => {
  let home: string
  let store: ChannelStore
  let ch: Channels
  let api: ChannelsApi
  let bc: string
  const delivered: Array<{ slot: string; msg: DeliveryMessage }> = []
  const starts: string[] = []
  const sleeps: Array<{ id: string; want: string }> = []
  let maxWoken = 0
  const held = new Set<string>()
  const stateListeners = new Set<(s: SlotState) => void>()
  const SLOTS: Record<string, SlotState> = {}
  const add = (id: string, status: string, want?: string): void => {
    SLOTS[id] = { slotId: id, kind: 'claude', status, name: id, cwd: '/x', ...(want ? { want } : {}) } as unknown as SlotState
  }
  /** Woken (started) and not put back yet. */
  const awake = (): number => starts.length - sleeps.filter((s) => starts.includes(s.id)).length
  const emit = (id: string, patch: Partial<SlotState>): void => {
    SLOTS[id] = { ...SLOTS[id]!, ...patch } as SlotState
    for (const l of stateListeners) l(SLOTS[id]!)
  }
  /** The core started it and it runs: `spawned`, as wireChannels gives it. */
  const runs = async (id: string): Promise<void> => { emit(id, { status: 'running' }); await ch.spawned(id); await settle() }
  /** A whole turn: busy, then idle. */
  const turn = async (id: string): Promise<void> => {
    emit(id, { turn: 'busy', busySince: new Date(nowMs).toISOString() } as Partial<SlotState>)
    nowMs += 1000
    emit(id, { turn: 'idle', idleSince: new Date(nowMs).toISOString() } as unknown as Partial<SlotState>)
    await settle()
  }
  const to = (id: string) => delivered.filter((d) => d.slot === id)

  let nowMs = T0
  const timers = new Set<{ fn: () => void; at: number }>()
  const clock: PollClock = {
    now: () => nowMs,
    set: (fn, ms) => { const t = { fn, at: nowMs + ms }; timers.add(t); return t },
    clear: (t) => { timers.delete(t as { fn: () => void; at: number }) },
  }
  // Nothing waits on a fixed delay: the work left is file operations and the promise chains that follow them, so idle is exact.
  const files = idleIo()
  const settle = (): Promise<void> => files.idle()
  let n = 0

  before(async () => {
    home = tempHome()
    const none = { dispose: () => {} }
    add('O', 'running')
    api = {
      slots: {
        get: (s: string) => SLOTS[s], list: () => Object.values(SLOTS), userTypedAt: () => undefined,
        userFree: (s: string) => !held.has(s),
        onState: (l: (s: SlotState) => void) => { stateListeners.add(l); return { dispose: () => { stateListeners.delete(l) } } },
        start: async (s: string) => {
          starts.push(s)
          maxWoken = Math.max(maxWoken, awake())
          SLOTS[s] = { ...SLOTS[s]!, status: 'starting', want: 'run' } as SlotState
          return SLOTS[s]!
        },
        sleep: async (s: string, want: string) => {
          sleeps.push({ id: s, want })
          SLOTS[s] = { ...SLOTS[s]!, status: 'exited', want, turn: undefined } as unknown as SlotState
          return SLOTS[s]!
        },
      },
      delivery: {
        onDidDeliver: (_l: (r: DeliveryReceipt) => void) => none,
        deliver: async (slotId: string, msg: DeliveryMessage) => {
          delivered.push({ slot: slotId, msg })
          return { id: `r${++n}`, slotId, state: 'inside' } as DeliveryReceipt
        },
        pending: () => [], cancel: () => true, routeOf: () => 'inside', hasTools: () => true,
      },
      attention: { seen: () => {} },
      events: { emit: () => {} },
      settings: { get: () => undefined }, log: () => {},
    } as unknown as ChannelsApi
    store = await openStore(files.io, home)
    ch = createChannels(api, store, clock, clock)
    const r = await ch.create('O', { name: 'avisos', kind: 'broadcast' })
    assert.ok(r.ok)
    bc = r.channel.id
  })
  after(async () => { await settle(); ch?.dispose(); await removeHome(home) })
  beforeEach(() => { delivered.length = 0; starts.length = 0; sleeps.length = 0; maxWoken = 0 })

  const member = async (seq: number, id: string) => {
    const v = await ch.round(USER, bc, { seq, limit: 200 })
    assert.ok(v.ok)
    return v.page.items.find((i) => i.id === id)!
  }

  test('a target that names nobody starts no hibernated agent: `{}` starts none at all, an earlier message only the suspended', async () => {
    add('L', 'running'); add('U', 'exited', 'suspended'); add('A', 'exited', 'asleep')
    const all = await ch.say('O', bc, { body: 'aviso', target: {} })
    assert.ok(all.ok)
    await settle()
    assert.deepEqual(all.line.target?.ids, ['L'])
    assert.deepEqual(starts, [])
    const whole = await ch.say('O', bc, { body: 'todos', target: { names: ['L', 'U', 'A'] } })
    assert.ok(whole.ok)
    await settle()
    for (const id of ['U', 'A']) { await runs(id); await turn(id) }
    assert.ok((await ch.round('O', bc, { seq: whole.line.seq, close: true })).ok)
    await settle()
    starts.length = 0
    const again = await ch.say('O', bc, { body: 'de novo', target: { from: { seq: whole.line.seq } } })
    assert.ok(again.ok)
    await settle()
    assert.deepEqual(again.line.target?.ids, ['L', 'U'])
    assert.deepEqual(starts, ['U'])
    await runs('U'); await turn('U')
    for (const seq of [all.line.seq, again.line.seq]) assert.ok((await ch.round('O', bc, { seq, close: true })).ok)
    await settle()
  })

  test('a live, a suspended and a hibernated target: each gets the line and ends in the state it had', async () => {
    add('L', 'running'); add('U', 'exited', 'suspended'); add('A', 'exited', 'asleep')
    const r = await ch.say('O', bc, { body: 'quem usa fable?', target: { names: ['L', 'U', 'A'] } })
    assert.ok(r.ok)
    await settle()
    assert.deepEqual(r.receipts, { L: 'inside', U: 'away', A: 'away' })
    assert.equal(to('L').length, 1, 'the live one at once')
    assert.deepEqual(starts, ['U', 'A'], 'wave 2 (suspended) before wave 3 (hibernated), through the core start')
    assert.deepEqual(to('U'), [], 'nothing before it runs')
    assert.equal((await member(r.line.seq, 'U')).wake, 'waking')
    // On disk before the start: a restart puts it back.
    assert.equal((await store.readRound(bc, r.line.seq))?.members.U?.wake, 'waking')
    for (const id of ['U', 'A']) {
      await runs(id)
      const got = to(id)
      assert.equal(got.length, 1)
      assert.equal(got[0]!.msg.kind, 'message', 'the original line, never a notice')
      assert.match(got[0]!.msg.body, /^quem usa fable\?/)
      assert.equal(got[0]!.msg.ref, `avisos#${r.line.seq}`)
      await turn(id)
    }
    assert.deepEqual(sleeps, [{ id: 'U', want: 'suspended' }, { id: 'A', want: 'asleep' }])
    for (const [id, prev] of [['U', 'suspended'], ['A', 'asleep']] as const) {
      const m = await member(r.line.seq, id)
      assert.deepEqual({ prev: m.prev, woke: m.woke, wake: m.wake }, { prev, woke: true, wake: 'back' })
      assert.equal(SLOTS[id]!.want, prev)
    }
    assert.equal(SLOTS.L!.status, 'running', 'the live one is never touched')
    assert.equal((await member(r.line.seq, 'L')).wake, undefined)
    const f = await ch.round(USER, bc, { seq: r.line.seq, state: 'back' })
    assert.ok(f.ok)
    assert.deepEqual(f.page.items.map((i) => i.id).sort(), ['A', 'U'], 'the filter by wake')
  })

  test(`WAKE_CAP: 20 sleepers, never more than ${WAKE_CAP} woken and not back; the next one starts when one goes back`, async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `Z${i}`)
    for (const [i, id] of ids.entries()) add(id, 'exited', i % 2 ? 'asleep' : 'suspended')
    const r = await ch.say('O', bc, { body: 'contagem', target: { names: ids } })
    assert.ok(r.ok)
    await settle()
    assert.equal(starts.length, WAKE_CAP)
    assert.deepEqual(starts, ids.filter((_, i) => i % 2 === 0).slice(0, WAKE_CAP), 'the suspended first')
    while (starts.length < ids.length || awake() > 0) {
      const next = starts.find((s) => !sleeps.some((x) => x.id === s))
      assert.ok(next, 'some woken one is still out')
      await runs(next)
      await turn(next)
      assert.ok(awake() <= WAKE_CAP)
    }
    assert.equal(maxWoken, WAKE_CAP)
    assert.equal(sleeps.length, 20)
    for (const [i, id] of ids.entries()) assert.equal(SLOTS[id]!.want, i % 2 ? 'asleep' : 'suspended')
    assert.equal(starts.slice(WAKE_CAP, 10).every((s) => Number(s.slice(1)) % 2 === 0), true, 'wave 2 finishes before wave 3')
  })

  test('the round closes: an idle woken target goes back now; one still waiting leaves the wave and is never woken', async () => {
    const ids = Array.from({ length: WAKE_CAP + 1 }, (_, i) => `K${i}`)
    for (const id of ids) add(id, 'exited', 'suspended')
    const r = await ch.say('O', bc, { body: 'fecha logo', target: { names: ids } })
    assert.ok(r.ok)
    await settle()
    assert.equal(starts.length, WAKE_CAP)
    const last = ids[WAKE_CAP]!
    assert.equal(starts.includes(last), false)
    // K0 runs and got the line but opens no turn (idle); the others are still starting.
    await runs('K0')
    assert.equal(to('K0').length, 1)
    const closed = await ch.round('O', bc, { seq: r.line.seq, close: true })
    assert.ok(closed.ok)
    await settle()
    assert.deepEqual(sleeps.map((s) => s.id), ['K0'], 'the idle woken one went back at the close')
    assert.equal(starts.includes(last), false, 'the one still waiting was dropped from the wave')
    const file = await store.readRound(bc, r.line.seq)
    assert.equal(file?.members.K0?.wake, 'back')
    // One still starting runs after the close: nothing is owed, it goes back at once.
    await runs('K1')
    assert.deepEqual(to('K1'), [])
    assert.deepEqual(sleeps.map((s) => s.id), ['K0', 'K1'])
    for (const id of ids.slice(2, WAKE_CAP)) await runs(id)
    assert.equal(sleeps.length, WAKE_CAP)
    assert.equal(starts.includes(last), false)
  })

  test('the person holds the pane: not woken, it waits with `with-user`; once free, the next pump wakes it', async () => {
    add('H', 'exited', 'suspended')
    held.add('H')
    const r = await ch.say('O', bc, { body: 'e você?', target: { names: ['H'] } })
    assert.ok(r.ok)
    await settle()
    assert.deepEqual(starts, [])
    const m = await member(r.line.seq, 'H')
    assert.equal(m.why, 'with-user')
    assert.equal(m.state, 'queued')
    held.delete('H')
    add('Q', 'exited', 'asleep')
    assert.ok((await ch.say('O', bc, { body: 'outra', target: { names: ['Q'] } })).ok)
    await settle()
    assert.deepEqual(starts, ['H', 'Q'], 'the held one first: its turn came already')
    await runs('H')
    assert.match(to('H')[0]!.msg.body, /^e você\?/)
    await turn('H')
    assert.deepEqual(sleeps, [{ id: 'H', want: 'suspended' }])
    assert.equal((await member(r.line.seq, 'H')).why, undefined)
    await runs('Q'); await turn('Q')
  })

  test('a restart: a woken target not back yet (on disk) is put back as it was', async () => {
    add('R', 'exited', 'asleep')
    const r = await ch.say('O', bc, { body: 'antes de cair', target: { names: ['R'] } })
    assert.ok(r.ok)
    await settle()
    assert.deepEqual(starts, ['R'])
    await runs('R') // it runs and got the line; tetherd falls before its turn ends
    await settle()
    ch.dispose()
    const again = createChannels(api, await openStore(files.io, home), clock, clock)
    ch = again
    await settle()
    assert.deepEqual(sleeps, [{ id: 'R', want: 'asleep' }])
    const v = await again.round(USER, bc, { seq: r.line.seq })
    assert.ok(v.ok)
    assert.equal(v.page.items[0]!.wake, 'back')
    assert.equal(starts.length, 1, 'not woken again')
  })
})
