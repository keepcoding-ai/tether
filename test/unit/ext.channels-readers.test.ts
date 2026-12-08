// Who read each speech (extensions/channels): the read cursor of each member (`readUpTo` in the index), raised by what the core already
// tells the fan-out (a delivery of the line's own text that reached the pane, now or when the queue let it go) and by `channels read`;
// batched in ONE event timer and ONE index timer for the whole tether (a fake clock here); the event `read` is heard by the app only
// (the page's `readers` too, and the remote relay does not wake on it); and where the pane draws it (the pure placement of a cursor
// on a speech, the avatars of a speech: at most five and "+N", never its author).
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { DeliveryMessage, VerbCaller } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { ReadFeeds } from '../../src/remoted/feeds.ts'
import { createChannels, READ_EVENT_MS, READ_FLUSH_MS, type Channels, type ChannelsApi, type PollClock } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { readVerb } from '../../extensions/channels/daemon/verbs/read.ts'
import type { VerbDeps } from '../../extensions/channels/daemon/verbs/common.ts'
import { readersOf, USER, type Line } from '../../extensions/channels/rules.ts'
import { lineAt, readerChips, readersBySpeech, readPlace, READERS_SHOWN } from '../../extensions/channels/renderer/view-model.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const at = '2026-12-06T10:00:00Z'
const say = (seq: number, who = 'A'): Pick<Line, 'seq' | 'kind' | 'deletedAt'> => ({ seq, kind: 'message', ...(who === 'x' ? { deletedAt: at } : {}) })
const note = (seq: number): Pick<Line, 'seq' | 'kind' | 'deletedAt'> => ({ seq, kind: 'notice' })

describe('readers: where a cursor sits on the speeches the pane holds', () => {
  const lines = [say(10), note(11), say(12), note(13), note(14), say(15)]

  test('the newest speech at or before the cursor; a notice, a missing seq or a cursor past the end land on the speech before', () => {
    assert.equal(readPlace(lines, 12), 12)
    assert.equal(readPlace(lines, 14), 12, 'a notice has no avatar: the speech before it')
    assert.equal(readPlace(lines, 11), 10)
    assert.equal(readPlace(lines, 99), 15, 'beyond the end: the last speech')
    assert.equal(readPlace(lines, 9), undefined, 'behind what the pane holds: nowhere')
    assert.equal(readPlace([], 5), undefined)
  })

  test('a deleted speech is no place: the one before takes the cursor', () => {
    assert.equal(readPlace([say(1), say(2, 'x')], 2), 1)
  })

  test('readersBySpeech: every cursor placed at once, in the order of the cursors; the unplaced are left out', () => {
    const at15 = readersBySpeech(new Map([['B', 15], ['C', 14], ['D', 12], ['E', 3], [USER, 99]]), lines)
    assert.deepEqual([...at15], [[15, ['B', USER]], [12, ['C', 'D']]])
  })

  test('lineAt: bisection by seq', () => {
    assert.equal(lineAt(lines, 13)?.seq, 13)
    assert.equal(lineAt(lines, 16), undefined)
    assert.equal(lineAt(lines, 9), undefined)
  })
})

describe('readers: the avatars a speech draws', () => {
  const name = (id: string): string => ({ B: 'Knot', C: 'Clara', user: 'Você' } as Record<string, string>)[id] ?? id

  test('never its author; the tooltip names them in order', () => {
    assert.equal(readerChips(['A'], 'A', name), undefined, 'only its author: nothing to draw')
    assert.deepEqual(readerChips(['B', 'A', 'C'], 'A', name), { shown: ['B', 'C'], more: 0, title: 'Lido por Knot, Clara' })
  })

  test('at most five, the rest is "+N", and the tooltip still names every one', () => {
    const ids = ['B', 'C', 'D', 'E', 'F', 'G', 'H']
    const c = readerChips(ids, 'A', name)!
    assert.equal(c.shown.length, READERS_SHOWN)
    assert.equal(c.more, 2)
    assert.equal(c.title, 'Lido por Knot, Clara, D, E, F, G, H')
  })
})

describe('readers: the rule of the index (readersOf)', () => {
  test('the members with a cursor, in the order they joined', () => {
    const m = (readUpTo?: number) => ({ since: at, by: 'self' as const, name: 'x', ...(readUpTo !== undefined ? { readUpTo } : {}) })
    assert.deepEqual(readersOf({ members: { A: m(), B: m(7), C: m(0), D: m(3) } }), [{ id: 'B', seq: 7 }, { id: 'D', seq: 3 }])
  })
})

describe('readers: the daemon', () => {
  let home: string
  let ch: Channels
  let obra: string
  const events: Array<{ name: string; payload: any }> = []
  const delivered: Array<{ slot: string; msg: DeliveryMessage; id: string }> = []
  const waiting = new Map<string, string>()
  let onDeliver: ((r: { id: string; slotId: string; state: string; unsent?: true }) => void) | undefined
  const mode: Record<string, 'inside' | 'queued' | 'typed' | 'unsent'> = {}
  const slot = (id: string, name: string, status = 'running') => ({ slotId: id, kind: 'claude', status, name, cwd: '/x' })
  const SLOTS: Record<string, ReturnType<typeof slot>> = { A: slot('A', 'alfa'), B: slot('B', 'bravo'), C: slot('C', 'charlie'), Z: slot('Z', 'zulu') }
  const caller = (id: string): VerbCaller => ({ slotId: id, state: SLOTS[id], via: 'mcp', proven: true }) as unknown as VerbCaller
  const none = { dispose: () => {} }
  const logs: string[] = []

  // The fake clock of the cursors: every timer it holds, so the test sees there are never more than two (one event, one index write).
  let nowMs = 0
  const timers = new Set<{ fn: () => void; at: number }>()
  const readClock: PollClock = {
    now: () => nowMs,
    set: (fn, ms) => { const t = { fn, at: nowMs + ms }; timers.add(t); return t },
    clear: (t) => { timers.delete(t as { fn: () => void; at: number }) },
  }
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20))
  async function advance(ms: number): Promise<void> {
    nowMs += ms
    for (const t of [...timers]) if (t.at <= nowMs) { timers.delete(t); t.fn() }
    await settle()
  }
  const reads = (): Array<{ channelId: string; reads: Array<{ member: string; seq: number }> }> => events.filter((e) => e.name === 'read').map((e) => e.payload)
  const cursor = (who: string): number | undefined => ch.store.get(obra)!.members[who]?.readUpTo
  const onDisk = async (who: string): Promise<number | undefined> => (await openStore(fsIo, home)).get(obra)!.members[who]?.readUpTo
  /**
   * The write is asynchronous: waits for it to land before reading the index (a read that meets the atomic rename on Windows would
   * fail the write itself), then up to 3 s more under load, and returns what the index says.
   */
  const diskBecomes = async (who: string, want: number): Promise<number | undefined> => {
    await new Promise((r) => setTimeout(r, 250))
    for (let i = 0; i < 30; i++) { if ((await onDisk(who)) === want) break; await new Promise((r) => setTimeout(r, 100)) }
    return onDisk(who)
  }

  const api = {
    slots: { get: (s: string) => SLOTS[s], list: () => Object.values(SLOTS), onState: () => none, userTypedAt: () => undefined },
    delivery: {
      onDidDeliver: (fn: typeof onDeliver) => { onDeliver = fn; return none },
      deliver: async (s: string, msg: DeliveryMessage) => {
        const id = `r${delivered.length + 1}`
        delivered.push({ slot: s, msg, id })
        const m = mode[s] ?? 'inside'
        if (m === 'queued') { waiting.set(id, s); return { id, slotId: s, state: 'queued' } }
        if (m === 'unsent') return { id, slotId: s, state: 'typed', unsent: true }
        return { id, slotId: s, state: m }
      },
      pending: (s: string) => [...waiting].filter(([, slotId]) => slotId === s).map(([id]) => ({ id, slotId: s })),
      cancel: (rid: string) => waiting.delete(rid), routeOf: () => 'inside', hasTools: () => true,
    },
    attention: { seen: () => {} },
    events: { emit: (name: string, payload: unknown) => { events.push({ name, payload }) } },
    settings: { get: () => undefined }, log: (m: string) => { logs.push(m) },
    verbs: { register: () => none, instructions: () => none },
  } as unknown as ChannelsApi & VerbDeps['api']

  before(async () => {
    home = tempHome()
    ch = createChannels(api, await openStore(fsIo, home), undefined, readClock)
    const made = await ch.create('A', { name: 'obra' })
    assert.ok(made.ok)
    obra = made.channel.id
    for (const a of ['B', 'C']) assert.ok((await ch.join(a, obra)).ok)
    await advance(READ_FLUSH_MS)
    events.length = 0
  })
  after(async () => { ch?.dispose(); await removeHome(home) })

  test('inside: the speech reached the pane, so everyone but the speaker read it; a burst is ONE event and ONE index write, never one per line', async () => {
    const lines: Line[] = []
    for (const body of ['um', 'dois', 'três']) { const r = await ch.say('A', obra, { body }); assert.ok(r.ok); lines.push(r.line) }
    const last = lines.at(-1)!.seq
    assert.equal(cursor('B'), last)
    assert.equal(cursor('C'), last)
    assert.ok((cursor('A') ?? 0) < lines[0]!.seq, 'the speaker was delivered nothing: nothing of its own to read')
    assert.equal(timers.size, 2, 'one timer for the event and one for the index, whatever the number of lines and members')
    assert.equal(reads().length, 0, 'nothing is pushed per line')
    assert.ok(((await onDisk('B')) ?? 0) < last, 'nor written per line')

    await advance(READ_EVENT_MS)
    assert.equal(reads().length, 1, 'one event for the whole burst')
    assert.equal(reads()[0]!.channelId, obra)
    const got = Object.fromEntries(reads()[0]!.reads.map((r) => [r.member, r.seq]))
    assert.equal(got.B, last)
    assert.equal(got.C, last)
    assert.equal(got.A, undefined)
    assert.equal(timers.size, 1, 'the index timer still waits')
    assert.ok(((await onDisk('B')) ?? 0) < last)

    await advance(READ_FLUSH_MS - READ_EVENT_MS)
    assert.equal(await diskBecomes('B', last), last, 'written once, after the delay')
    assert.equal(timers.size, 0)
  })

  test('a cursor only grows: a smaller or equal one moves nothing, arms nothing and says nothing', async () => {
    const was = cursor('B')!
    ch.noteRead(obra, 'B', 1)
    ch.noteRead(obra, 'B', was)
    assert.equal(cursor('B'), was)
    assert.equal(timers.size, 0)
    ch.noteRead(obra, 'Z', 5)
    assert.equal(timers.size, 0, 'a non-member has no cursor')
    assert.equal(ch.store.get(obra)!.members.Z, undefined)
  })

  test('queued: nothing read while it waits; read when the core lets it go; a merged notice (no text) moves nothing even when delivered', async () => {
    mode.B = 'queued'
    const first = await ch.say('A', obra, { body: 'espera' })
    assert.ok(first.ok)
    const before = cursor('B')!
    assert.ok(before < first.line.seq, 'it waits in the core\'s queue: B has not read it')
    const rid = delivered.filter((d) => d.slot === 'B').at(-1)!.id
    onDeliver!({ id: rid, slotId: 'B', state: 'inside' })
    waiting.delete(rid)
    assert.equal(cursor('B'), first.line.seq, 'let go with its own text: read')

    const one = await ch.say('A', obra, { body: 'uma' })
    const two = await ch.say('A', obra, { body: 'duas' })
    assert.ok(one.ok && two.ok)
    const merged = delivered.filter((d) => d.slot === 'B').at(-1)!
    assert.equal(merged.msg.kind, 'notice', 'the second line merged into one notice with no text')
    onDeliver!({ id: merged.id, slotId: 'B', state: 'inside' })
    assert.equal(cursor('B'), first.line.seq, 'the merged notice carried no text: nothing read')
    mode.B = 'inside'
    await advance(READ_FLUSH_MS)
    events.length = 0
  })

  test('typed and left unsent in the box: not read; typed and submitted: read', async () => {
    mode.C = 'unsent'
    const a = await ch.say('A', obra, { body: 'digitada' })
    assert.ok(a.ok)
    assert.ok(cursor('C')! < a.line.seq)
    mode.C = 'typed'
    const b = await ch.say('A', obra, { body: 'enviada' })
    assert.ok(b.ok)
    assert.equal(cursor('C'), b.line.seq)
    mode.C = 'inside'
    await advance(READ_FLUSH_MS)
    events.length = 0
  })

  test('a member whose process does not run is delivered nothing: nothing read', async () => {
    SLOTS.C!.status = 'stopped'
    const a = await ch.say('A', obra, { body: 'ausente' })
    assert.ok(a.ok)
    assert.ok(cursor('C')! < a.line.seq)
    SLOTS.C!.status = 'running'
  })

  test('channels read: a member read up to the last line it got; a reader that is not a member has no cursor and costs nothing', async () => {
    await advance(READ_FLUSH_MS)
    events.length = 0
    const deps = { api, channels: ch } as unknown as VerbDeps
    const last = await ch.store.lastSeq(obra)
    assert.ok(cursor('C')! < last)
    const r = await readVerb.run(deps, caller('C'), { canal: 'obra', since: 0, limit: 200 })
    assert.equal(r.isError, undefined)
    assert.equal(cursor('C'), last, 'it read to the end')
    await readVerb.run(deps, caller('Z'), { canal: 'obra' })
    assert.equal(ch.store.get(obra)!.members.Z, undefined)
    await advance(READ_EVENT_MS)
    assert.deepEqual(reads().map((e) => e.reads), [[{ member: 'C', seq: last }]], 'only the member that moved is told')
    await advance(READ_FLUSH_MS)
    assert.equal(await diskBecomes('C', last), last, logs.join(' | '))
  })

  test('the page carries the cursors for the app only; the relay of the devices does not wake on the event', async () => {
    const handlers = new Map<string, (args: unknown, ctx: { client: string }) => Promise<any>>()
    const reg = registerChannelRequests({
      ...api, requests: { handle: (name: string, fn: never) => { handlers.set(name, fn); return none } },
    } as never, Promise.resolve(ch))
    const history = handlers.get('history')!
    const forApp = await history({ channel: obra }, { client: 'app' })
    assert.deepEqual(forApp.readers, readersOf(ch.store.get(obra)!))
    assert.ok(forApp.readers.some((r: { id: string }) => r.id === 'B'))
    assert.equal((await history({ channel: obra }, { client: 'remote' })).readers, undefined)
    // A `cli` client may be an agent's shell: the whole record is not its to read.
    await assert.rejects(history({ channel: obra }, { client: 'cli' }), /lê o canal inteiro/)
    for (const d of reg) d.dispose()

    const feeds = new ReadFeeds()
    feeds.extEvent('channels', 'read', { channelId: obra, reads: [{ member: 'B', seq: 9 }] })
    assert.equal(feeds.takeChannels(60_000), undefined, 'a cursor is no news for a device')
  })

  test('a cursor survives a reopen of the store; dispose leaves no timer of the cursors', async () => {
    ch.noteRead(obra, 'A', 9999)
    assert.equal(timers.size, 2)
    await advance(READ_FLUSH_MS)
    assert.equal(await diskBecomes('A', 9999), 9999)
    ch.noteRead(obra, 'A', 10_000)
    assert.equal(timers.size, 2)
    ch.dispose()
    assert.equal(timers.size, 0)
  })
})
