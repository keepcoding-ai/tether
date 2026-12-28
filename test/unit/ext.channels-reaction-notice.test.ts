// The reactions of a quiet channel: a reaction on an agent's speech arms the member's `reactionDue` (2 min for ❌ and ❓, 10 for 👍
// and ✅, never for 👀 or a free emoji), the one clock sends ONE notice to an author that hears and runs, and a delivery that
// carries the ride first drops the wait. The real store, a stub API that records every delivery, a fake clock. No daemon.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import type { DeliveryMessage } from '../../src/daemon/ext-api.ts'
import { createChannels, type Channels, type ChannelsApi, type PollClock } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER, type ChannelId } from '../../extensions/channels/rules.ts'
import { idleIo, type IdleIo } from './channels.idle-io.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const MIN = 60_000

describe('reactions of a quiet channel', () => {
  let home: string
  let files: IdleIo
  let ch: Channels
  let id: ChannelId
  let now: number
  let speech: number
  const timers = new Map<number, { at: number; fn: () => void }>()
  let handles = 0
  const clock: PollClock = {
    now: () => now,
    set: (fn, ms) => { timers.set(++handles, { at: now + ms, fn }); return handles },
    clear: (h) => { timers.delete(h as number) },
  }
  const delivered: Array<{ slot: string; msg: DeliveryMessage }> = []
  const slot = (s: string, name: string) => ({ slotId: s, kind: 'claude', status: 'running', name, cwd: '/x' })
  let slots: Record<string, ReturnType<typeof slot>>
  const none = { dispose: () => {} }
  const api = {
    slots: { get: (s: string) => slots[s], list: () => Object.values(slots), onState: () => none, userTypedAt: () => undefined },
    delivery: {
      onDidDeliver: () => none,
      deliver: async (s: string, msg: DeliveryMessage) => { delivered.push({ slot: s, msg }); return { id: `r${delivered.length}`, slotId: s, state: 'inside' } },
      pending: () => [], cancel: () => false, routeOf: () => 'inside', hasTools: () => true,
    },
    attention: { seen: () => {} },
    events: { emit: () => {} },
    settings: { get: () => undefined }, log: () => {},
  } as unknown as ChannelsApi

  const open = async (): Promise<Channels> => createChannels(api, await openStore(files.io, home), clock)
  /** Moves the clock, ringing what comes due on the way, and waits for what it started. */
  const advance = async (ms: number): Promise<void> => {
    const to = now + ms
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next || next[1].at > to) break
      timers.delete(next[0])
      now = next[1].at
      next[1].fn()
      await files.idle()
    }
    now = to
  }
  const react = async (reaction: string, who: string = 'B', remove = false): Promise<void> => {
    assert.ok((await ch.react(who, id, { seq: speech, reaction, remove })).ok)
  }
  let mark: number
  const sent = (): DeliveryMessage[] => delivered.slice(mark).filter((d) => d.slot === 'A').map((d) => d.msg)
  const due = (): string | undefined => ch.store.get(id)!.members.A!.reactionDue

  beforeEach(async () => {
    now = Date.parse('2026-12-22T10:00:00Z')
    timers.clear()
    slots = { A: slot('A', 'alfa'), B: slot('B', 'bravo') }
    home = tempHome()
    files = idleIo()
    ch = await open()
    const made = await ch.create('A', { name: 'obra' })
    assert.ok(made.ok)
    id = made.channel.id
    assert.ok((await ch.join('B', id)).ok)
    // The person commands here: the room is hers.
    await ch.store.setOwner(id, { kind: 'user' })
    const said = await ch.say('A', id, { body: 'Posso subir?' })
    assert.ok(said.ok)
    speech = said.line.seq
    await files.idle()
    mark = delivered.length
  })
  afterEach(async () => { await files.idle(); ch.dispose(); await removeHome(home) })

  test('❌ goes after 2 minutes, as one notice; nothing is appended and nothing repeats', async () => {
    await react('disagree')
    const last = await ch.store.lastSeq(id)
    await advance(2 * MIN - 1)
    assert.equal(sent().length, 0)
    await advance(1)
    assert.deepEqual(sent().map((m) => [m.kind, m.room, m.body]), [['notice', 'obra', `Reações às suas falas em #obra (o número é o da fala): ${speech} ❌ bravo`]])
    assert.equal(due(), undefined)
    assert.equal(await ch.store.lastSeq(id), last)
    assert.ok((await ch.say(USER, id, { body: 'Segue.' })).ok)
    assert.equal(sent().at(-1)!.reactions, undefined, 'the cursor passed it')
    await advance(60 * MIN)
    assert.equal(sent().length, 2)
  })

  test('👍 waits 10 minutes; a ❓ meanwhile brings it forward and a later 👍 never postpones', async () => {
    await react('agree')
    await advance(10 * MIN - 1)
    assert.equal(sent().length, 0)
    await advance(1)
    assert.equal(sent().length, 1)

    await react('done', USER)
    await advance(MIN)
    await react('question')
    await advance(MIN)
    await react('agree', USER)
    assert.equal(due(), new Date(now + MIN).toISOString())
    await advance(MIN)
    assert.equal(sent().length, 2)
    for (const e of ['❓', '✅', '👍']) assert.ok(sent().at(-1)!.body.includes(e), e)
  })

  test('👀 and a free emoji never go on their own, and ride inside the notice of another', async () => {
    await react('seen')
    await react('🎉')
    assert.equal(due(), undefined)
    await advance(60 * MIN)
    assert.equal(sent().length, 0)
    await react('agree', USER)
    await advance(10 * MIN)
    assert.match(sent()[0]!.body, /👀 bravo, 🎉 bravo, 👍 usuário/)
  })

  test('a speech before the deadline carries it, and nothing else fires', async () => {
    await react('disagree')
    assert.ok((await ch.say(USER, id, { body: 'E então?' })).ok)
    assert.equal(sent()[0]!.reactions, `${speech} ❌ bravo`)
    assert.equal(due(), undefined)
    await advance(60 * MIN)
    assert.equal(sent().length, 1)
  })

  test('taken back before the deadline: nothing is sent', async () => {
    await react('disagree')
    await react('disagree', 'B', true)
    await advance(2 * MIN)
    assert.equal(sent().length, 0)
    assert.equal(due(), undefined)
  })

  test('an author that does not run keeps the wait out of the clock; one notice when it spawns', async () => {
    await react('disagree')
    slots.A!.status = 'exited'
    await advance(60 * MIN)
    assert.equal(sent().length, 0)
    assert.notEqual(due(), undefined)
    assert.equal(ch.pollClock().armed, false, 'nothing spins')
    slots.A!.status = 'running'
    await ch.spawned('A')
    assert.equal(sent().length, 1)
    assert.match(sent()[0]!.body, /❌ bravo/)
    assert.equal(due(), undefined)
    await ch.spawned('A')
    assert.equal(sent().length, 1)
  })

  test('back before the deadline: it still goes at its time', async () => {
    await react('agree')
    slots.A!.status = 'exited'
    ch.dispose()
    ch = await open()
    assert.equal(ch.pollClock().armed, false)
    await advance(3 * MIN)
    slots.A!.status = 'running'
    await ch.spawned('A')
    assert.equal(sent().length, 0)
    await advance(7 * MIN)
    assert.equal(sent().length, 1)
  })

  test('overdue after a restart, the author not up yet: it goes when it spawns', async () => {
    await react('question')
    ch.dispose()
    slots.A!.status = 'exited'
    await advance(30 * MIN)
    ch = await open()
    await files.idle()
    assert.equal(sent().length, 0)
    assert.equal(ch.pollClock().armed, false)
    slots.A!.status = 'running'
    await ch.spawned('A')
    assert.equal(sent().length, 1)
  })

  test('a deafened author gets nothing and the wait is dropped', async () => {
    await react('question')
    assert.ok((await ch.deafen(USER, id, 'A')).ok)
    const n = sent().length
    await advance(2 * MIN)
    assert.equal(sent().length, n)
    assert.equal(due(), undefined)
  })

  test('a closed channel and a member removed get nothing', async () => {
    await react('disagree')
    assert.ok((await ch.close(USER, id)).ok)
    mark = delivered.length
    await advance(2 * MIN)
    assert.equal(sent().length, 0)
    assert.equal(due(), undefined)
    assert.ok((await ch.reopen(USER, id)).ok)
    await react('question')
    assert.ok((await ch.remove(USER, id, 'A')).ok)
    await files.idle()
    mark = delivered.length
    await advance(2 * MIN)
    assert.equal(sent().length, 0)
  })

  test('the person\'s speech and one\'s own reaction arm nothing', async () => {
    const hers = await ch.say(USER, id, { body: 'Minha.' })
    assert.ok(hers.ok)
    assert.ok((await ch.react('B', id, { seq: hers.line.seq, reaction: 'question' })).ok)
    await react('disagree', 'A')
    assert.equal(ch.pollClock().armed, false)
  })

  test('the wait survives a restart of tetherd', async () => {
    await react('agree')
    ch.dispose()
    await advance(3 * MIN)
    ch = await open()
    assert.deepEqual(ch.pollClock(), { armed: true, at: now + 7 * MIN })
    await advance(7 * MIN)
    assert.equal(sent().length, 1)
  })
})
