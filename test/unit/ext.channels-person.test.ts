// The person talking from afar: `say`, `react`, `vote`, `poll` and `seen` take the `remote` client as they take `app` (gate
// `person`), and so does managing the channel (gate `manager`, RR5), whose calls from afar carry the mark of origin. Any other
// client gets neither.
// The handlers run over a stub of the fan-out: what is proved is the gate and that the same call (the person, `USER`) is made.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { HOUSE_WRITES } from '../../src/remote/afar/house.ts'
import { ITEMS_WRITES } from '../../src/remote/afar/items.ts'
import { EXT_WRITES, REMOTE_EXT_PAIRS } from '../../src/remoted/reach.ts'

type Handler = (args: unknown, ctx: unknown) => Promise<unknown>
const PERSON = ['say', 'react', 'vote', 'poll', 'seen'] as const
const MANAGE = ['create', 'join', 'remove', 'mute', 'unmute', 'close', 'reopen', 'rename', 'give', 'poll-close'] as const
const code = (c: string) => (e: unknown): boolean => (e as { code?: string }).code === c

const ARGS: Record<string, unknown> = {
  say: { channel: 'c1', text: 'bom dia', to: ['a1'] },
  react: { channel: 'c1', seq: 3, reaction: 'agree' },
  vote: { channel: 'c1', poll: 2, vote: 1 },
  poll: { channel: 'c1', question: 'vamos?', options: ['sim', 'não'] },
  seen: { channel: 'c1', seq: 4 },
  create: { name: 'x' }, join: { channel: 'c1', agent: 'a1' }, remove: { channel: 'c1', agent: 'a1' }, mute: { channel: 'c1', agent: 'a1' },
  unmute: { channel: 'c1', agent: 'a1' }, close: { channel: 'c1' }, reopen: { channel: 'c1' }, rename: { channel: 'c1', name: 'novo' }, give: { channel: 'c1', to: 'a1' }, 'poll-close': { channel: 'c1', poll: 2 },
}

function bench() {
  const calls: { verb: string; who: unknown; args: unknown[] }[] = []
  const ch = { id: 'c1', name: 'obra', title: 'Obra', owner: { kind: 'user' }, members: {}, seenByUser: 0, createdAt: 't' }
  const poll = { seq: 2, question: 'q', options: [], votes: {}, closesAt: 't' }
  const rec = <T>(verb: string, out: T) => (who: unknown, ...args: unknown[]): Promise<T> => { calls.push({ verb, who, args }); return Promise.resolve(out) }
  const channels = {
    store: { get: () => ch, markSeen: (_id: string, seq: number) => { ch.seenByUser = Math.max(ch.seenByUser, seq) }, flush: async () => {} },
    nameOf: (w: string) => w,
    say: rec('say', { ok: true, line: { seq: 9 }, receipts: {} }),
    react: rec('react', { ok: true, changed: true, reaction: { emoji: 'x' } }),
    vote: rec('vote', { ok: true, changed: true, option: 1, poll }),
    poll: rec('poll', { ok: true, line: { seq: 2 }, poll, deaf: [] }),
    create: rec('create', { ok: true, channel: ch }), join: rec('join', { ok: true, channel: ch, already: false }),
    remove: rec('remove', { ok: true, channel: ch }), mute: rec('mute', { ok: true, channel: ch, changed: true }),
    unmute: rec('unmute', { ok: true, channel: ch, changed: true }), close: rec('close', { ok: true, channel: ch }),
    amend: rec('amend', { ok: true, changed: true, line: { seq: 11 }, target: { seq: 7 } }),
    deafen: rec('deafen', { ok: true, channel: ch, changed: true }), undeafen: rec('undeafen', { ok: true, channel: ch, changed: true, gap: '10:00 a 10:05' }),
    reserve: rec('reserve', { ok: true, channel: ch, line: { seq: 12 }, out: ['a2'] }), unreserve: rec('unreserve', { ok: true, channel: ch, changed: true }),
    reopen: rec('reopen', { ok: true, channel: ch }), rename: rec('rename', { ok: true, channel: ch, changed: true, was: 'antes' }), give: rec('give', { ok: true, channel: ch, changed: true }), pollClose: rec('pollClose', { ok: true, result: {}, line: { at: 't' } }),
  }
  const handlers = new Map<string, Handler>()
  const api = { requests: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); return { dispose: () => {} } } } }
  const disposables = registerChannelRequests(api as never, Promise.resolve(channels as never), 1)
  const ask = (name: string, client: string): Promise<unknown> => handlers.get(name)!(ARGS[name], { client })
  return { calls, ask, handlers, done: () => disposables.forEach((d) => d.dispose()) }
}

describe('channels requests: the person talks from afar', () => {
  test('remote says, reacts, votes, opens a poll and marks seen; the call is the same as the app\'s (the person, USER)', async () => {
    const b = bench()
    for (const name of PERSON) {
      await b.ask(name, 'app')
      await b.ask(name, 'remote')
    }
    const seq = (b.calls.length) / 2
    assert.equal(seq, 4, 'say, react, vote and poll reach the fan-out (seen only marks)')
    for (let i = 0; i < b.calls.length; i += 2) {
      assert.equal(b.calls[i]!.who, USER)
      // From afar the speech, the reaction and the poll carry the mark of origin, written by the tether from the pipe's client; the rest is the app's.
      const remote = b.calls[i + 1]!
      const marked = remote.verb !== 'vote'
      const args = remote.args.map((a) => {
        if (!marked || typeof a !== 'object' || a === null || !('fromAfar' in a)) return a
        assert.equal((a as { fromAfar: unknown }).fromAfar, true, remote.verb)
        const { fromAfar: _drop, ...rest } = a as Record<string, unknown>
        return rest
      })
      assert.deepEqual({ ...remote, args }, b.calls[i], b.calls[i]!.verb)
      if (marked) assert.ok(remote.args.some((a) => typeof a === 'object' && a !== null && 'fromAfar' in a), `${remote.verb}: marked`)
    }
    b.done()
  })

  test('remote manages the channel as the app does (gate `manager`, RR5): the same call, and from afar the mark on the system line', async () => {
    const b = bench()
    for (const name of MANAGE) {
      await b.ask(name, 'app')
      await b.ask(name, 'remote')
    }
    assert.equal(b.calls.length, MANAGE.length * 2)
    for (let i = 0; i < b.calls.length; i += 2) {
      const app = b.calls[i]!
      const remote = b.calls[i + 1]!
      assert.equal(app.who, USER, app.verb)
      assert.equal(remote.who, USER, remote.verb)
      // The app's call carries no mark; the device's carries `fromAfar: true` (in the input of `create`, the last argument of the rest).
      const flat = (args: unknown[]): unknown[] => args.flatMap((a) => (a && typeof a === 'object' ? [a] : []))
      assert.equal(flat(app.args).some((a) => 'fromAfar' in (a as object)), false, `${app.verb}: no mark from the app`)
      assert.equal(flat(remote.args).some((a) => (a as { fromAfar?: unknown }).fromAfar === true), true, `${remote.verb}: marked from afar`)
      const strip = (args: unknown[]): unknown[] => args.map((a) => {
        if (!a || typeof a !== 'object' || !('fromAfar' in a)) return a
        const { fromAfar: _drop, ...rest } = a as Record<string, unknown>
        return Object.keys(rest).length ? rest : undefined
      })
      assert.deepEqual(strip(remote.args), strip(app.args).map((a) => (a && typeof a === 'object' && Object.keys(a).length === 0 ? undefined : a)), remote.verb)
    }
    b.done()
  })

  test('deafen and undeafen are own gestures of the app (v1: from afar only the badge): the person in the app, nobody else, not even the device (no pair of EXT_WRITES)', async () => {
    const b = bench()
    for (const name of ['deafen', 'undeafen']) {
      await b.handlers.get(name)!({ channel: 'c1', agent: 'a1' }, { client: 'app' })
      for (const client of ['remote', 'cli', 'test']) await assert.rejects(b.handlers.get(name)!({ channel: 'c1', agent: 'a1' }, { client }), code('not-moderator'), `${name} ${client}`)
      assert.equal(Object.values(EXT_WRITES).some((p) => p.ext === 'channels' && (p.name as string) === name), false)
    }
    assert.deepEqual(b.calls, [{ verb: 'deafen', who: USER, args: ['c1', 'a1', {}] }, { verb: 'undeafen', who: USER, args: ['c1', 'a1', {}] }])
    b.done()
  })

  test('reserve and unreserve are own gestures of the app: the person in the app, nobody else, not even the device (no pair of EXT_WRITES)', async () => {
    const b = bench()
    for (const [name, args] of [['reserve', { channel: 'c1', heard: ['a1'] }], ['unreserve', { channel: 'c1' }]] as const) {
      await b.handlers.get(name)!(args, { client: 'app' })
      for (const client of ['remote', 'cli', 'test']) await assert.rejects(b.handlers.get(name)!(args, { client }), code('not-moderator'), name + ' ' + client)
      assert.equal(Object.values(EXT_WRITES).some((p) => p.ext === 'channels' && (p.name as string) === name), false)
    }
    assert.deepEqual(b.calls, [{ verb: 'reserve', who: USER, args: ['c1', ['a1']] }, { verb: 'unreserve', who: USER, args: ['c1'] }])
    b.done()
  })

  test('give is the gesture of the person, in the app or from afar; nobody else', async () => {
    const b = bench()
    await b.handlers.get('give')!({ channel: 'c1', to: 'a1' }, { client: 'app' })
    await b.handlers.get('give')!({ channel: 'c1', to: 'user' }, { client: 'remote' })
    assert.deepEqual(b.calls, [{ verb: 'give', who: USER, args: ['c1', 'a1', {}] }, { verb: 'give', who: USER, args: ['c1', 'user', { fromAfar: true }] }])
    for (const client of ['cli', 'test']) await assert.rejects(b.handlers.get('give')!({ channel: 'c1', to: 'a1' }, { client }), code('not-moderator'), client)
  })

  test('rename is the gesture of the person, in the app or from afar (a pair of EXT_WRITES); nobody else', async () => {
    const b = bench()
    await b.handlers.get('rename')!({ channel: 'c1', name: 'novo' }, { client: 'app' })
    assert.deepEqual(b.calls, [{ verb: 'rename', who: USER, args: ['c1', 'novo', {}] }])
    await b.handlers.get('rename')!({ channel: 'c1', name: 'novo' }, { client: 'remote' })
    assert.deepEqual(b.calls[1], { verb: 'rename', who: USER, args: ['c1', 'novo', { fromAfar: true }] })
    for (const client of ['cli', 'test']) await assert.rejects(b.handlers.get('rename')!({ channel: 'c1', name: 'novo' }, { client }), code('not-moderator'), client)
    assert.equal(b.calls.length, 2)
    assert.equal(Object.values(EXT_WRITES).some((p) => p.ext === 'channels' && (p.name as string) === 'rename'), true)
    b.done()
  })

  test('edit and delete: the person (as the moderator) on her own speech, nobody else; to edit goes from afar too, to delete does not (no pair of EXT_WRITES)', async () => {
    const b = bench()
    await b.handlers.get('edit')!({ channel: 'c1', seq: 7, text: 'novo' }, { client: 'app' })
    await b.handlers.get('delete')!({ channel: 'c1', seq: 7 }, { client: 'app' })
    assert.deepEqual(b.calls, [
      { verb: 'amend', who: USER, args: ['c1', { seq: 7, body: 'novo' }] },
      { verb: 'amend', who: USER, args: ['c1', { seq: 7, remove: true }] },
    ])
    for (const name of ['edit', 'delete'])
      for (const client of [...(name === 'delete' ? ['remote'] : []), 'cli', 'test']) await assert.rejects(b.handlers.get(name)!({ channel: 'c1', seq: 7, text: 'x' }, { client }), code('not-moderator'), `${name} ${client}`)
    assert.equal(b.calls.length, 2)
    assert.equal(Object.values(EXT_WRITES).some((p) => p.ext === 'channels' && (p.name as string) === 'delete'), false)
    b.done()
  })

  test('cli and any other client are refused at the talking and the managing requests', async () => {
    const b = bench()
    for (const client of ['cli', 'test', 'portal'])
      for (const name of [...PERSON, ...MANAGE]) await assert.rejects(b.ask(name, client), code('not-moderator'), `${client} ${name}`)
    assert.deepEqual(b.calls, [])
    b.done()
  })

  test("the talking and managing requests are exactly the channels' pairs of EXT_WRITES (what the portal may send and tetherd lets through)", () => {
    const pairs = Object.values(EXT_WRITES).filter((p) => p.ext === 'channels').map((p) => p.name).sort()
    // `star`, her own preference, has the gate `person` and its own test (ext.channels-star.test.ts).
    assert.deepEqual(pairs, [...PERSON, ...MANAGE, 'star', 'edit', 'pin', 'unpin', 'quiet'].sort())
    // Besides the channels' pairs, only the Regency's writes (the bridge of acts, RR5 5.1; the creation, RR5 5.3) and the
    // Direto's (the person's text, her answers, the interruption and a control of the agent's) are write pairs.
    // Issues, boards and efforts from afar (tether de bolso, item 5): the person's acts, by name. A note's text (item 6): the note's `write`.
    // The lines of the screen afar of the other families are fixed in their own tests.
    const writes = Object.entries(EXT_WRITES).filter(([op]) => !Object.hasOwn(ITEMS_WRITES, op) && !Object.hasOwn(HOUSE_WRITES, op)).map(([, p]) => p as { ext: string; name: string })
    const direct = ['direct.send', 'direct.answer', 'direct.reply', 'direct.interrupt', 'direct.control']
    const soul = ['chat.send', 'chat.answer', 'chat.interrupt']
    const issues = ['set', 'resolve', 'approve', 'return', 'close', 'reopen']
    const efforts = ['answer']
    const boards = ['act']
    const notes = ['write']
    assert.equal(writes.every((p) => p.ext === 'channels' || (p.ext === 'regency' && (p.name === 'act' || p.name === 'create')) || (p.ext === 'for-agents' && direct.includes(p.name)) || (p.ext === 'soul' && soul.includes(p.name)) || (p.ext === 'issues' && issues.includes(p.name)) || (p.ext === 'boards' && boards.includes(p.name)) || (p.ext === 'efforts' && efforts.includes(p.name)) || (p.ext === 'note' && notes.includes(p.name))), true)
    assert.deepEqual(writes.filter((p) => p.ext === 'issues').map((p) => p.name), issues)
    assert.deepEqual(writes.filter((p) => p.ext === 'efforts').map((p) => p.name), efforts)
    assert.deepEqual(writes.filter((p) => p.ext === 'boards').map((p) => p.name), boards)
    assert.deepEqual(writes.filter((p) => p.ext === 'note').map((p) => p.name), notes)
    assert.deepEqual(writes.filter((p) => p.ext === 'for-agents').map((p) => p.name), direct)
    for (const name of MANAGE) assert.equal(REMOTE_EXT_PAIRS.some((p) => p.ext === 'channels' && p.name === name), true, `${name}: in the reach`)
  })

  test('every request the file registers is either talking or managing or a read: none escapes the lists', () => {
    const b = bench()
    // `star` is the person's too (gate `person`); its pair of EXT_WRITES is the remote operation `channels.star`.
    const known = new Set<string>([...PERSON, ...MANAGE, 'star', 'rename', 'deafen', 'undeafen', 'reserve', 'unreserve', 'share', 'edit', 'delete', 'pin', 'unpin', 'pins', 'quiet', 'interrupt', 'list', 'beings', 'members', 'history', 'asks', 'marks', 'round', 'props'])
    assert.deepEqual([...b.handlers.keys()].filter((n) => !known.has(n)), [])
    b.done()
  })
})
