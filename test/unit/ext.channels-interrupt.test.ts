// The person's "Interromper" in a conversation (issue #79): the daemon's `interrupt` request of the channels, its line, and the
// rules the view draws by (the stops of the "pensando" strip, Esc with the box empty, the member's menu row).
//   - who is reached: the members at work in the conversation (not a muted or deafened one), or the one member asked
//   - only the person in the app asks it; any other client (an agent's shell, the device for now) is refused with `not-moderator`
//   - the line: "usuário interrompeu alfa e beta", which the screen reads as "Você interrompeu alfa e beta"
//   - the stops stand only while someone is at work on the strip, and only in a view that may interrupt
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { interruptedLine, namesAnd } from '../../extensions/channels/daemon/notices.ts'
import { interruptTargets, registerChannelRequests, type InterruptAgent, type InterruptAnswer } from '../../extensions/channels/daemon/requests.ts'
import { escLayer } from '../../extensions/channels/renderer/composer-rules.ts'
import { pairHost, type PairPlace } from '../../extensions/channels/renderer/pair-host.ts'
import type { PairSource } from '../../extensions/channels/renderer/pair.ts'
import { memberMenu } from '../../extensions/channels/renderer/texts.ts'
import { interruptNote, interruptOffered, INTERRUPT_TEXT, thinkingMembers } from '../../extensions/channels/renderer/thinking-rules.ts'
import { nameYou, noticeGlyph } from '../../extensions/channels/renderer/view-model.ts'

type Handler = (args: unknown, ctx: unknown) => Promise<unknown>

const MEMBERS = {
  a1: { since: 't', by: 'user' },
  b2: { since: 't', by: 'user' },
  m3: { since: 't', by: 'user', muted: 't' },
  d4: { since: 't', by: 'user', muted: 't', deafened: 't' },
  i5: { since: 't', by: 'user' },
}
const NAMES: Record<string, string> = { a1: 'alfa', b2: 'beta', m3: 'gama', d4: 'delta', i5: 'épsilon', user: 'usuário' }
const BUSY = new Set(['a1', 'b2', 'm3', 'd4'])

function bench(interrupt: InterruptAgent, opts: { closed?: boolean } = {}) {
  const lines: { who: unknown; id: string; agents: readonly string[]; afar: unknown }[] = []
  const asked: string[] = []
  const ch = { id: 'c1', name: 'obra', title: 'Obra', owner: { kind: 'user' }, members: MEMBERS, seenByUser: 0, createdAt: 't', ...(opts.closed ? { closed: { at: 't', by: 'user' } } : {}) }
  const channels = {
    store: { get: () => ch },
    nameOf: (w: string) => NAMES[w] ?? w,
    interrupted: async (who: unknown, id: string, agents: readonly string[], afar: unknown) => {
      lines.push({ who, id, agents, afar })
      return { ok: true, line: { seq: 42 } }
    },
  }
  const handlers = new Map<string, Handler>()
  const api = {
    requests: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); return { dispose: () => {} } } },
    slots: { get: (id: string) => ({ slotId: id, turn: BUSY.has(id) ? 'busy' : 'idle' }) },
  }
  const counted: InterruptAgent = async (id) => { asked.push(id); return interrupt(id) }
  registerChannelRequests(api as never, Promise.resolve(channels as never), 1, undefined, undefined, counted)
  const ask = (args: Record<string, unknown>, client = 'app'): Promise<InterruptAnswer> => handlers.get('interrupt')!({ channel: 'c1', ...args }, { client }) as Promise<InterruptAnswer>
  return { ask, lines, asked }
}

const stopsAll: InterruptAgent = async () => ({ state: 'stopped', proven: true })

describe('channels: who the person\'s interrupt reaches', () => {
  const busy = (id: string): boolean => BUSY.has(id)

  test('every member at work in the conversation; a muted or deafened one and an idle one are left alone', () => {
    assert.deepEqual(interruptTargets({ members: MEMBERS } as never, busy), { reach: ['a1', 'b2'], idle: [] })
  })

  test('the one member asked: reached when at work (even muted), else told idle; not a member: `not-member`', () => {
    assert.deepEqual(interruptTargets({ members: MEMBERS } as never, busy, 'b2'), { reach: ['b2'], idle: [] })
    assert.deepEqual(interruptTargets({ members: MEMBERS } as never, busy, 'm3'), { reach: ['m3'], idle: [] })
    assert.deepEqual(interruptTargets({ members: MEMBERS } as never, busy, 'i5'), { reach: [], idle: ['i5'] })
    assert.equal(interruptTargets({ members: MEMBERS } as never, busy, 'zz'), 'not-member')
  })
})

describe('channels: the `interrupt` request', () => {
  test('the app interrupts the members at work and one line names them', async () => {
    const b = bench(stopsAll)
    const r = await b.ask({})
    assert.deepEqual(b.asked, ['a1', 'b2'])
    assert.deepEqual(r, { interrupted: [{ id: 'a1', name: 'alfa', state: 'stopped' }, { id: 'b2', name: 'beta', state: 'stopped' }], skipped: [], seq: 42 })
    assert.deepEqual(b.lines, [{ who: 'user', id: 'c1', agents: ['a1', 'b2'], afar: undefined }])
  })

  test('only the person in the app asks it: an agent\'s shell (cli), a test client and the device (v1, no pair of EXT_WRITES) are refused, and nobody is touched', async () => {
    const b = bench(stopsAll)
    for (const client of ['cli', 'test', 'remote', 'direct']) {
      await assert.rejects(b.ask({}, client), (e: { code?: string }) => e.code === 'not-moderator')
    }
    assert.deepEqual(b.asked, [])
    assert.deepEqual(b.lines, [])
  })

  test('the person typing in a pane: that one is skipped with its reason, the others stop and the line names only them', async () => {
    const b = bench(async (id) => (id === 'b2' ? { state: 'refused', reason: 'with-user' } : { state: 'stopped', proven: true }))
    const r = await b.ask({})
    assert.deepEqual(r.interrupted.map((x) => x.name), ['alfa'])
    assert.deepEqual(r.skipped, [{ id: 'b2', name: 'beta', reason: 'with-user' }])
    assert.deepEqual(b.lines.map((l) => l.agents), [['a1']])
  })

  test('nobody stopped: no line', async () => {
    const b = bench(async () => ({ state: 'not-busy' }))
    const r = await b.ask({})
    assert.deepEqual(r.interrupted, [])
    assert.equal(r.seq, undefined)
    assert.deepEqual(b.lines, [])
  })

  test('one member asked: only that one is reached, and the other at work is left working', async () => {
    const b = bench(stopsAll)
    const r = await b.ask({ agent: 'b2' })
    assert.deepEqual(b.asked, ['b2'])
    assert.deepEqual(r.interrupted.map((x) => x.id), ['b2'])
    assert.deepEqual(b.lines.map((l) => l.agents), [['b2']])
  })

  test('a member asked while idle is not sent anything; a non-member and a closed channel are refused', async () => {
    const b = bench(stopsAll)
    assert.deepEqual(await b.ask({ agent: 'i5' }), { interrupted: [], skipped: [{ id: 'i5', name: 'épsilon', reason: 'not-busy' }] })
    assert.deepEqual(b.asked, [])
    await assert.rejects(b.ask({ agent: 'zz' }), (e: { code?: string }) => e.code === 'not-member')
    await assert.rejects(bench(stopsAll, { closed: true }).ask({}), (e: { code?: string }) => e.code === 'closed')
  })
})

describe('channels: the line of the interrupt', () => {
  test('names joined with "e", the record says the moderator\'s name and the screen says "Você"', () => {
    assert.equal(interruptedLine('usuário', ['alfa', 'beta']), 'usuário interrompeu alfa e beta')
    assert.equal(nameYou(interruptedLine('usuário', ['alfa', 'beta']), 'usuário'), 'Você interrompeu alfa e beta')
    assert.equal(namesAnd(['alfa']), 'alfa')
    assert.equal(namesAnd(['alfa', 'beta', 'gama']), 'alfa, beta e gama')
    assert.equal(namesAnd(['a', 'b', 'c', 'd', 'e', 'f', 'g']), 'a, b, c, d, e e mais 2')
    assert.equal(noticeGlyph('interrupt'), 'interrupt')
  })
})

describe('channels: the view\'s rules of "Interromper"', () => {
  const members = [{ id: 'a1', name: 'alfa', muted: false }, { id: 'b2', name: 'beta', muted: false }]

  test('the stops stand only while someone is at work on the strip, in a view that may interrupt', () => {
    const working = thinkingMembers(members, (id) => id === 'a1')
    assert.deepEqual(working.map((m) => m.id), ['a1'])
    assert.equal(interruptOffered(working.length, true), true)
    assert.equal(interruptOffered(working.length, false), false, 'a view that may not (the remote)')
    assert.equal(interruptOffered(thinkingMembers(members, () => false).length, true), false, 'nobody at work: no stop')
  })

  test('the tips: each stop names its agent, the one of a conversation of two does not need to, the general says everybody', () => {
    assert.equal(INTERRUPT_TEXT.one('alfa'), 'Interromper alfa')
    assert.equal(INTERRUPT_TEXT.pair, 'Interromper')
    assert.equal(INTERRUPT_TEXT.all, 'Interromper todos')
  })

  test('Esc with the box empty interrupts after the list, the edit, the held speech and the reply; else it leaves the field', () => {
    assert.equal(escLayer({ listOpen: false, replying: false, interrupt: true }), 'interrupt')
    assert.equal(escLayer({ listOpen: false, replying: true, interrupt: true }), 'reply')
    assert.equal(escLayer({ listOpen: true, replying: false, interrupt: true }), 'list')
    assert.equal(escLayer({ listOpen: false, replying: false, pending: true, interrupt: true }), 'pending')
    assert.equal(escLayer({ listOpen: false, replying: false }), 'blur')
  })

  test('the member\'s menu offers "Interromper" only for a member at work, in a view that may', () => {
    const base = { name: 'alfa', owner: false, muted: false, fromDesk: false }
    const ids = (m: Parameters<typeof memberMenu>[0]): string[] => memberMenu(m).flatMap((e) => (e !== 'sep' && 'id' in e ? [e.id] : []))
    assert.ok(ids({ ...base, interrupt: true }).includes('interrupt'))
    assert.ok(!ids({ ...base }).includes('interrupt'))
    assert.ok(!ids({ ...base, interrupt: false }).includes('interrupt'))
  })

  test('the passing notice says only what the line does not', () => {
    assert.equal(interruptNote({ interrupted: [{ id: 'a1', name: 'alfa' }], skipped: [], seq: 9 }), undefined, 'the line says it')
    assert.equal(interruptNote({ interrupted: [{ id: 'a1', name: 'alfa' }], skipped: [] }), 'Você interrompeu alfa.', 'the Direto has no line')
    assert.equal(interruptNote({ interrupted: [{ id: 'a1', name: 'alfa' }], skipped: [{ id: 'b2', name: 'beta', reason: 'with-user' }], seq: 9 }),
      'beta não foi interrompido: você está digitando no terminal dele.')
    assert.equal(interruptNote({ interrupted: [], skipped: [] }), 'Ninguém estava trabalhando.')
  })
})

describe('the Direto: the conversation of two interrupts its agent', () => {
  const place = { files: {}, follow() {}, linkMenu() {}, menu() {}, writeClipboard() {}, keyTable: () => ({}), ask: async () => ({}), run: async () => undefined, peek() {} } as unknown as PairPlace
  const source = (interrupt?: PairSource['interrupt']): PairSource => ({
    id: 'direct:a1', other: { id: 'a1', name: () => 'ana' },
    open: async () => ({}), newest: async () => ({ lines: [], more: false }), before: async () => ({ lines: [], more: false }),
    say: async () => {}, onLines: () => ({ dispose() {} }), onReset: () => ({ dispose() {} }), close() {},
    ...(interrupt ? { interrupt } : {}),
  })

  test('the source that can (the PC) offers it, and the answer is the channel\'s, with no line', async () => {
    const p = pairHost(place)
    let calls = 0
    p.add(source(async () => { calls++; return { state: 'stopped' } }))
    assert.equal(p.host.interrupts?.('direct:a1'), true)
    const r = await p.host.request<InterruptAnswer>('interrupt', { channel: 'direct:a1' })
    assert.equal(calls, 1)
    assert.deepEqual(r, { interrupted: [{ id: 'a1', name: 'ana', state: 'stopped' }], skipped: [] })
    assert.equal(interruptNote(r), 'Você interrompeu ana.')
  })

  test('a refusal comes back as the skipped one\'s reason; a source that cannot (the phone) offers nothing', async () => {
    const p = pairHost(place)
    p.add(source(async () => ({ state: 'refused', reason: 'with-user' })))
    assert.deepEqual(await p.host.request<InterruptAnswer>('interrupt', { channel: 'direct:a1' }), { interrupted: [], skipped: [{ id: 'a1', name: 'ana', reason: 'with-user' }] })
    const phone = pairHost(place)
    phone.add(source())
    assert.equal(phone.host.interrupts?.('direct:a1'), false)
  })
})
