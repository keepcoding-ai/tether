// A member follows its pane's tab: a renamed tab (onSlot 'changed') renames the member in every channel it is in, one index
// write and the `channel` event, no line; a new line says the new name; the old lines read (store, `read` verb, the pane's held
// timeline) with the name of now, never rewritten on disk; one who left keeps the name written. No daemon: the API is a stub.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { DeliveryMessage, VerbCaller } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { createChannels, wireChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { readVerb } from '../../extensions/channels/daemon/verbs/read.ts'
import { failOf, type VerbDeps } from '../../extensions/channels/daemon/verbs/common.ts'
import { renamedTimeline } from '../../extensions/channels/renderer/view-model.ts'
import { USER, type Line } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'
import { idleIo } from './channels.idle-io.ts'

interface FakeSlot { slotId: string; kind: string; status: string; name?: string; title?: string; cwd: string }

describe('channels: a member follows its tab', () => {
  let home: string
  let ch: Channels
  let deps: VerbDeps
  let slotListener: ((ev: { kind: string; slot: SlotState }) => void) | undefined
  const events: Array<{ name: string; payload: any }> = []
  const slot = (id: string, name: string): FakeSlot => ({ slotId: id, kind: 'claude', status: 'running', name, cwd: '/x' })
  const SLOTS: Record<string, FakeSlot> = { A: slot('A', 'alfa'), B: slot('B', 'guga-dev'), C: slot('C', 'charlie') }
  const caller = (id: string): VerbCaller => ({ slotId: id, state: SLOTS[id], via: 'mcp', proven: true }) as unknown as VerbCaller
  const read = async (who: string, canal: string): Promise<string> => {
    try { return (await readVerb.run(deps, caller(who), { canal })).text } catch (e) { return failOf(e).text }
  }
  /** What the tetherd does on a rename: the slot's state changes, then onSlot('changed') with it. */
  const changed = (id: string, patch: Partial<FakeSlot>): void => {
    SLOTS[id] = { ...SLOTS[id]!, ...patch }
    slotListener!({ kind: 'changed', slot: SLOTS[id] as unknown as SlotState })
  }
  // Waits on the io (nothing in flight, the chains run out), never on a delay: a loaded machine does not make it flaky.
  const idle = idleIo()
  const settle = (): Promise<void> => idle.idle()
  const index = (): any => JSON.parse(readFileSync(join(home, 'channels', 'index.json'), 'utf8'))
  const onDisk = (id: string): Line[] => readdirSync(join(home, 'channels', id)).filter((f) => f.endsWith('.jsonl'))
    .flatMap((f) => readFileSync(join(home, 'channels', id, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line))
  let obra: string
  let sala: string

  before(async () => {
    home = tempHome()
    const none = { dispose: () => {} }
    const api = {
      slots: { get: (s: string) => SLOTS[s], list: () => Object.values(SLOTS), onState: () => none, userTypedAt: () => undefined },
      delivery: {
        onDidDeliver: () => none,
        deliver: async (s: string, _msg: DeliveryMessage) => ({ id: `r${Math.random()}`, slotId: s, state: 'inside' }),
        pending: () => [], cancel: () => false, routeOf: () => 'inside', hasTools: () => true,
      },
      attention: { seen: () => {} },
      events: { emit: (name: string, payload: unknown) => { if (name !== 'read') events.push({ name, payload: JSON.parse(JSON.stringify(payload)) }) } },
      settings: { get: () => undefined }, log: () => {},
      verbs: { register: () => none, instructions: () => none },
      io: idle.io, home,
      onStarted: (l: () => void) => { setImmediate(l); return none },
      onSlot: (l: (ev: { kind: string; slot: SlotState }) => void) => { slotListener = l; return none },
    } as unknown as ChannelsApi & VerbDeps['api'] & Parameters<typeof wireChannels>[0]
    const wired = wireChannels(api, (a) => openStore(a.io, a.home))
    ch = await wired.ready
    deps = { api, channels: ch }
    const a = await ch.create('B', { name: 'obra' })
    assert.ok(a.ok)
    obra = a.channel.id
    assert.ok((await ch.join(USER, obra, 'A')).ok)
    const b = await ch.create('A', { name: 'sala' })
    assert.ok(b.ok)
    sala = b.channel.id
    assert.ok((await ch.join(USER, sala, 'B')).ok)
    assert.ok((await ch.join(USER, sala, 'C')).ok)
    assert.ok((await ch.say('B', obra, { body: 'fala antiga' })).ok)
    assert.ok((await ch.say('C', sala, { body: 'fala de quem vai sair' })).ok)
    assert.ok((await ch.leave('C', sala)).ok)
  })
  after(async () => { ch?.dispose(); await removeHome(home) })

  test('a renamed tab renames the member in every channel it is in (and the owner), with the `channel` event and no line', async () => {
    const lastObra = await ch.store.lastSeq(obra)
    const lastSala = await ch.store.lastSeq(sala)
    events.length = 0
    changed('B', { name: 'crossroads-dev' })
    await settle()
    assert.equal(ch.store.get(obra)!.members.B!.name, 'crossroads-dev')
    assert.equal(ch.store.get(sala)!.members.B!.name, 'crossroads-dev')
    assert.deepEqual(ch.store.get(obra)!.owner, { kind: 'agent', id: 'B', name: 'crossroads-dev' })
    assert.deepEqual(events.filter((e) => e.name === 'channel').map((e) => e.payload.channel.id).sort(), [obra, sala].sort())
    assert.equal(events.filter((e) => e.name !== 'channel').length, 0, 'no line, no notice')
    assert.equal(await ch.store.lastSeq(obra), lastObra)
    assert.equal(await ch.store.lastSeq(sala), lastSala)
  })

  test('the same name again writes nothing and sends no event', async () => {
    events.length = 0
    changed('B', {})
    await settle()
    assert.equal(events.length, 0)
  })

  test('a new line says the new name', async () => {
    const said = await ch.say('B', obra, { body: 'fala nova' })
    assert.ok(said.ok)
    assert.equal(said.line.from.name, 'crossroads-dev')
  })

  test('old lines read with the name of now (store and `read`), the disk keeps the name they were said with', async () => {
    const old = (await ch.store.history(obra)).find((l) => l.body === 'fala antiga')!
    assert.equal(old.from.name, 'crossroads-dev')
    assert.equal((await ch.store.since(obra, 0)).find((l) => l.body === 'fala antiga')!.from.name, 'crossroads-dev')
    assert.equal((await ch.store.peekTail(obra, 50)).lines.find((l) => l.body === 'fala antiga')!.from.name, 'crossroads-dev')
    assert.equal((await ch.store.peek(obra, old.seq, old.seq))[0]!.from.name, 'crossroads-dev')
    const text = await read('A', 'obra')
    assert.match(text, /crossroads-dev[^\n]*:\s*fala antiga/)
    // A system notice's text is history as it was written ("guga-dev abriu #obra"); only who spoke a line is a name of now.
    assert.doesNotMatch(text, /guga-dev:/)
    assert.equal(onDisk(obra).find((l) => l.body === 'fala antiga')!.from.name, 'guga-dev', 'the record is never rewritten')
  })

  test('one who left keeps the name written', async () => {
    changed('C', { name: 'charlie-novo' })
    await settle()
    assert.equal((await ch.store.history(sala)).find((l) => l.body === 'fala de quem vai sair')!.from.name, 'charlie')
  })

  test('a session title the agent sets does not rename a member whose tab has a name', async () => {
    events.length = 0
    changed('A', { title: 'Refatorando o parser' })
    await settle()
    assert.equal(ch.store.get(obra)!.members.A!.name, 'alfa')
    assert.equal(events.length, 0)
  })

  test('the names last after the record opens again', async () => {
    await ch.store.flush()
    assert.equal(index().channels[obra].members.B.name, 'crossroads-dev')
    const again = await openStore(fsIo, home)
    assert.equal(again.get(sala)!.members.B!.name, 'crossroads-dev')
    assert.equal((await again.history(obra)).find((l) => l.body === 'fala antiga')!.from.name, 'crossroads-dev')
  })

  test('a tab renamed while the record was closed is taken when the fan-out starts', async () => {
    SLOTS.B = { ...SLOTS.B!, name: 'outro-nome' }
    const store = await openStore(fsIo, home)
    const api = { ...deps.api, events: { emit: () => {} } } as unknown as ChannelsApi
    const again = createChannels(api, store)
    await settle()
    assert.equal(store.get(obra)!.members.B!.name, 'outro-nome')
    again.dispose()
    SLOTS.B = { ...SLOTS.B!, name: 'crossroads-dev' }
  })
})

describe('channels: the pane renames the lines it holds', () => {
  const l = (seq: number, id: string, name: string): Line => ({ seq, at: 't', kind: 'message', from: { seat: id, id, name, role: 'member' }, body: `b${seq}` })
  test('a member takes the name of now; a stranger and an unchanged timeline stay as they are', () => {
    const t = { lines: [l(1, 'B', 'guga-dev'), l(2, 'Z', 'zulu'), l(3, 'A', 'alfa')], more: false, last: 3 }
    const out = renamedTimeline(t, [{ id: 'A', name: 'alfa' }, { id: 'B', name: 'crossroads-dev' }])
    assert.deepEqual(out.lines.map((x) => x.from.name), ['crossroads-dev', 'zulu', 'alfa'])
    assert.equal(out.lines[2], t.lines[2])
    assert.equal(t.lines[0]!.from.name, 'guga-dev', 'the held one is not mutated')
    assert.equal(renamedTimeline(out, [{ id: 'B', name: 'crossroads-dev' }]), out)
  })
})
