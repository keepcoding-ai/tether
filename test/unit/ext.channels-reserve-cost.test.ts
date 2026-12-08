// The cost of a reserved conversation (canais-surdo, step 5), counted and not timed: with 30 members, starting one is ONE write
// of the index, ONE write of audience.json, ONE line and ZERO deliveries; ending it is one index write, one line and zero
// deliveries (the gap waits for each one's next delivery). Over the real store and fan-out with a counting io: the writes the
// daemon would do are these very calls.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import type { DaemonIo, DeliveryMessage } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const MEMBERS = 30
let home: string
let ch: Channels | undefined
after(async () => { ch?.dispose(); await removeHome(home) })

test(`reserve with ${MEMBERS} members: 1 index write, 1 audience.json write, 1 line, 0 deliveries; the end: 1 index write, 1 line, 0 deliveries`, async () => {
  home = tempHome()
  const writes: string[] = []
  const appends: string[] = []
  const io: DaemonIo = {
    ...fsIo,
    writeTextAtomic: (p: string, t: string) => { writes.push(p.replace(/\\/g, '/').split('/').pop()!); return fsIo.writeTextAtomic(p, t) },
    appendText: (p: string, t: string) => { appends.push(t); return fsIo.appendText(p, t) },
  }
  const sent: Array<{ to: string; msg: DeliveryMessage }> = []
  const SLOTS = Object.fromEntries(Array.from({ length: MEMBERS }, (_, i) => [`S${i}`, { slotId: `S${i}`, kind: 'claude', status: 'running', name: `agente ${i}`, cwd: '/x' }]))
  const none = { dispose: () => {} }
  const api = {
    slots: { get: (s: string) => SLOTS[s], list: () => Object.values(SLOTS), onState: () => none, userTypedAt: () => undefined },
    delivery: {
      onDidDeliver: () => none,
      deliver: async (slotId: string, msg: DeliveryMessage) => { sent.push({ to: slotId, msg }); return { id: `r${sent.length}`, slotId, state: 'inside', at: '' } },
      pending: () => [], cancel: () => false, routeOf: () => 'inside', hasTools: () => true,
    },
    attention: { seen: () => {} },
    events: { emit: () => {} },
    settings: { get: () => undefined }, log: () => {},
  } as unknown as ChannelsApi
  ch = createChannels(api, await openStore(io, home))
  const made = await ch.create(USER, { name: 'grande' })
  assert.ok(made.ok)
  const id = made.channel.id
  for (const s of Object.keys(SLOTS)) assert.ok((await ch.join(USER, id, s)).ok)
  assert.ok((await ch.say(USER, id, { body: 'antes' })).ok)
  await ch.store.flush()

  const count = () => ({ index: writes.filter((w) => w === 'index.json').length, audience: writes.filter((w) => w === 'audience.json').length, lines: appends.length, deliveries: sent.length })
  const before = count()
  const r = await ch.reserve(USER, id, ['S0', 'S1'])
  assert.ok(r.ok)
  assert.equal(r.out.length, MEMBERS - 2)
  await ch.store.flush()
  const start = count()
  const delta = { index: start.index - before.index, audience: start.audience - before.audience, lines: start.lines - before.lines, deliveries: start.deliveries - before.deliveries }
  console.log(`reserve start with ${MEMBERS} members: ${JSON.stringify(delta)}`)
  assert.deepEqual(delta, { index: 1, audience: 1, lines: 1, deliveries: 0 })

  const u = await ch.unreserve(USER, id)
  assert.ok(u.ok && u.changed)
  await ch.store.flush()
  const end = count()
  const delta2 = { index: end.index - start.index, audience: end.audience - start.audience, lines: end.lines - start.lines, deliveries: end.deliveries - start.deliveries }
  console.log(`reserve end with ${MEMBERS} members: ${JSON.stringify(delta2)}`)
  assert.deepEqual(delta2, { index: 1, audience: 0, lines: 1, deliveries: 0 })
})
