// RR5 (fio-spec 18): the person manages a channel from afar. Over the real fan-out and store: each managing act asked by a
// `remote` client (requests.ts gate `manager`) writes the same system line the app's would, marked `afar` and saying
// "(de longe)" right after who did it, once; the same act from the app carries no mark; a client that is neither is refused.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { DeliveryMessage } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { AFAR_MARK, createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import type { Line } from '../../extensions/channels/rules.ts'
import { readVerb } from '../../extensions/channels/daemon/verbs/read.ts'
import type { VerbDeps } from '../../extensions/channels/daemon/verbs/common.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

type Handler = (args: unknown, ctx: unknown) => Promise<unknown>

describe('channels: the person manages from afar, and the system line says so', () => {
  let home: string
  let ch: Channels
  const handlers = new Map<string, Handler>()
  const delivered: DeliveryMessage[] = []
  const deliveredTo: [string, DeliveryMessage][] = []
  const slot = (id: string, name: string) => ({ slotId: id, kind: 'claude', status: 'running', name, cwd: '/x' })
  const SLOTS: Record<string, ReturnType<typeof slot>> = { A: slot('A', 'alfa'), B: slot('B', 'bravo') }
  const ask = (name: string, args: Record<string, unknown>, client: string): Promise<any> => handlers.get(name)!(args, { client })
  const lines = async (id: string): Promise<Line[]> => ch.store.since(id, 0, 500)
  const last = async (id: string): Promise<Line> => (await lines(id)).at(-1)!

  before(async () => {
    home = tempHome()
    const none = { dispose: () => {} }
    const api = {
      slots: { get: (s: string) => SLOTS[s], list: () => Object.values(SLOTS), onState: () => none, userTypedAt: () => undefined },
      delivery: {
        onDidDeliver: () => none,
        deliver: async (s: string, msg: DeliveryMessage) => { delivered.push(msg); deliveredTo.push([s, msg]); return { id: `r${delivered.length}`, slotId: s, state: 'inside' } },
        pending: () => [], cancel: () => false, routeOf: () => 'inside', hasTools: () => true,
      },
      events: { emit: () => {} }, settings: { get: () => undefined }, log: () => {},
      requests: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); return none } },
    } as unknown as ChannelsApi
    ch = createChannels(api, await openStore(fsIo, home))
    registerChannelRequests(api as never, Promise.resolve(ch), 1)
  })
  after(async () => { await removeHome(home) })

  test('create, join, mute, unmute, remove, close, reopen, rename and a poll closed: each line marked, the text says it once', async () => {
    const made = await ask('create', { name: 'longe' }, 'remote')
    const id = made.channel.id as string
    const marked = async (what: string): Promise<Line> => {
      const l = await last(id)
      assert.equal(l.kind, 'notice', what)
      assert.equal(l.afar, true, `${what}: marked`)
      assert.equal(l.body.split(AFAR_MARK).length - 1, 1, `${what}: "(de longe)" once: ${l.body}`)
      return l
    }
    await marked('create')
    await ask('join', { channel: id, agent: 'A' }, 'remote'); await marked('join')
    await ask('join', { channel: id, agent: 'B' }, 'remote'); await marked('join')
    await ask('mute', { channel: id, agent: 'B' }, 'remote'); await marked('mute')
    await ask('unmute', { channel: id, agent: 'B' }, 'remote'); await marked('unmute')
    await ask('remove', { channel: id, agent: 'B' }, 'remote'); await marked('remove')
    const opened = await ask('poll', { channel: id, question: 'Seguimos?', to: ['A'] }, 'remote')
    const closed = await ask('poll-close', { channel: id, poll: opened.seq }, 'remote')
    assert.equal(closed.result.poll, opened.seq)
    const pc = await marked('poll-close')
    assert.match(pc.body.split('\n')[0]!, /encerrada por .+ \(de longe\)\.$/, 'the first sentence names who and says from afar')
    await ask('close', { channel: id }, 'remote'); await marked('close')
    await ask('reopen', { channel: id }, 'remote'); await marked('reopen')
    await ask('rename', { channel: id, name: 'longe-novo' }, 'remote'); await marked('rename')
    await ask('give', { channel: id, to: 'A' }, 'remote'); await marked('give')
    // What the agents got of a marked line is its text, the mark with it.
    assert.ok(delivered.some((m) => m.kind === 'notice' && m.body.includes(AFAR_MARK)))
  })

  test('the same acts from the app carry no mark; a client that is neither the app nor a device is refused', async () => {
    const made = await ask('create', { name: 'perto' }, 'app')
    const id = made.channel.id as string
    await ask('join', { channel: id, agent: 'A' }, 'app')
    await ask('mute', { channel: id, agent: 'A' }, 'app')
    await ask('close', { channel: id }, 'app')
    for (const l of (await lines(id)).filter((x) => x.kind === 'notice')) {
      assert.equal(l.afar, undefined, l.body)
      assert.equal(l.body.includes(AFAR_MARK), false, l.body)
    }
    for (const client of ['cli', 'test', 'portal'])
      await assert.rejects(ask('reopen', { channel: id }, client), (e: unknown) => (e as { code?: string }).code === 'not-moderator', client)
  })

  test('RR5 B-1: the agent\'s own notices of joining, muting, unmuting and removal from afar say "de longe"; from the app they do not', async () => {
    const personal = (slotId: string, from: number): string[] => deliveredTo.slice(from).filter(([s, m]) => s === slotId && m.kind === 'notice').map(([, m]) => m.body)
    for (const [client, afar] of [['remote', true], ['app', false]] as const) {
      const id = (await ask('create', { name: `pessoal-${client}` }, client)).channel.id as string
      await ask('join', { channel: id, agent: 'A' }, client)
      let from = deliveredTo.length
      await ask('join', { channel: id, agent: 'B' }, client)
      const joined = personal('B', from).find((b) => b.startsWith('você entrou'))!
      assert.equal(/\(por [^)]+, de longe\)/.test(joined), afar, `${client}: ${joined}`)
      from = deliveredTo.length
      await ask('mute', { channel: id, agent: 'B' }, client)
      await ask('unmute', { channel: id, agent: 'B' }, client)
      await ask('remove', { channel: id, agent: 'B' }, client)
      const notes = personal('B', from).filter((b) => /^você (foi calado|pode falar|foi tirado)/.test(b))
      assert.equal(notes.length, 3, `${client}: ${JSON.stringify(personal('B', from))}`)
      for (const n of notes) assert.equal(n.includes(AFAR_MARK), afar, `${client}: ${n}`)
    }
  })

  test('RR5 B-1: `channels read` (where a busy agent reads the speeches that piled up) says the person\'s role and "de longe"', async () => {
    const id = (await ask('create', { name: 'leitura' }, 'app')).channel.id as string
    await ask('join', { channel: id, agent: 'A' }, 'app')
    const since = (await last(id)).seq
    for (const t of ['apague X', 'agora Y', 'e Z']) await ask('say', { channel: id, text: t }, 'remote')
    await ask('say', { channel: id, text: 'daqui da máquina' }, 'app')
    const read = await readVerb.run({ channels: ch, api: {} } as unknown as VerbDeps, { slotId: 'A' } as never, { canal: 'leitura', since })
    const rows = read.text.split('\n')
    for (const t of ['apague X', 'agora Y', 'e Z']) assert.ok(rows.some((r) => r.endsWith(`(moderator, de longe): ${t}`)), `${t}: ${read.text}`)
    assert.ok(rows.some((r) => r.endsWith('(moderator): daqui da máquina')), read.text)
  })

  test('RR6: `channels read` marks a poll opened from afar with "de longe", and one opened on the machine without it', async () => {
    for (const [client, name, afar] of [['remote', 'enquete-longe', true], ['app', 'enquete-aqui', false]] as const) {
      const id = (await ask('create', { name }, 'app')).channel.id as string
      await ask('join', { channel: id, agent: 'A' }, 'app')
      const since = (await last(id)).seq
      const opened = await ask('poll', { channel: id, question: 'Segue?', to: ['A'] }, client)
      const read = await readVerb.run({ channels: ch, api: {} } as unknown as VerbDeps, { slotId: 'A' } as never, { canal: name, since })
      const row = read.text.split('\n').find((r) => r.startsWith(`${opened.seq} `))!
      assert.ok(row.includes('[enquete · aberta'), read.text)
      assert.equal(row.includes('(de longe)'), afar, `${client}: ${row}`)
      if (afar) assert.match(row, / \(de longe\) → /)
    }
  })
})
