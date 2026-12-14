// Who does not prove its identity neither manages a channel nor speaks, opens a poll or leaves in another's name: the CLI runs a
// verb in the name of any slot it is told, so such a verb is refused before it runs (`not-proven`), while reading, voting, reacting,
// creating and joining by itself go on, marked. By the door's real registry over the real store. Which verbs need the proof is read
// from what each one does to the fan-out, not from a list of names.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import type { VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { VerbRegistry } from '../../src/daemon/door/verbs.ts'
import { createChannels, type Channels } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import type { VerbApi } from '../../extensions/channels/daemon/verbs/common.ts'
import { CHANNEL_VERBS, registerVerbs } from '../../extensions/channels/daemon/verbs.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

type Args = Record<string, unknown>

/** What a call without proof may ask of the fan-out; anything else, a gesture still to be written included, needs the proof. */
const FREE = new Set(['react', 'vote', 'create', 'noteRead', 'nameOf', 'pollClock'])

describe('a verb that manages the channel, speaks or leaves needs the proof of identity', () => {
  let home: string
  let ch: Channels
  let obra: string
  let logs: string[]
  let delivered: number
  let registry: VerbRegistry
  let api: VerbApi

  const registryOver = (channels: Channels): VerbRegistry => {
    const reg = new VerbRegistry({ keys: { verify: (s: string, k?: string) => k === 'good' || k === `key-${s}` }, stateOf: (s: string) => api.slots.get(s) } as never)
    registerVerbs({ ...api, verbs: { register: (v: { ns: string }) => reg.register(v.ns, v as never), instructions: () => ({ dispose: () => {} }) } } as unknown as VerbApi, Promise.resolve(channels))
    return reg
  }

  beforeEach(async () => {
    home = tempHome()
    logs = []
    delivered = 0
    const slots: Record<string, unknown> = {}
    for (const [id, name] of [['A', 'alfa'], ['B', 'bravo'], ['C', 'charlie'], ['X', 'xis']]) slots[id!] = { slotId: id, kind: 'claude', status: 'running', name, cwd: '/x' }
    const none = { dispose: () => {} }
    api = {
      slots: { get: (s: string) => slots[s], list: () => Object.values(slots), onState: () => none, userTypedAt: () => undefined },
      delivery: {
        onDidDeliver: () => none, pending: () => [], cancel: () => false, routeOf: () => 'inside', hasTools: () => true,
        deliver: async (slotId: string) => ({ id: `r${++delivered}`, slotId, state: 'inside', at: '' }),
      },
      attention: { seen: () => {} }, events: { emit: () => {} }, settings: { get: () => undefined }, log: (m: string) => { logs.push(m) },
    } as unknown as VerbApi
    ch = createChannels(api, await openStore(fsIo, home))
    registry = registryOver(ch)
    const made = await ch.create('A', { name: 'obra' })
    assert.ok(made.ok)
    obra = made.channel.id
    for (const a of ['B', 'C']) assert.ok((await ch.join('A', obra, a)).ok)
  })
  afterEach(async () => { ch.dispose(); await removeHome(home) })

  const run = async (who: string, name: string, args: Args, key?: string, reg = registry): Promise<VerbResult> =>
    ((await reg.handleRun({ ns: 'channels', name, slotId: who, args, ...(key ? { key } : {}) } as never, undefined as never)) as unknown as { verb: VerbResult }).verb
  const data = (r: VerbResult): any => r.data
  const codeOf = (r: VerbResult): unknown => (r.isError ? data(r).error : 'ok')
  const snapshot = async (): Promise<string> => JSON.stringify([ch.store.channels(), await ch.store.lastSeq(obra), delivered])
  const say = async (body: string): Promise<number> => { const r = await ch.say(USER, obra, { body }); assert.ok(r.ok); return r.line.seq }

  /** Refused, and nothing done: neither the index, nor a line, nor a delivery. */
  const refused = async (who: string, name: string, args: Args, key?: string): Promise<void> => {
    const was = await snapshot()
    const r = await run(who, name, args, key)
    const what = `${name} ${JSON.stringify(args)}`
    assert.equal(codeOf(r), 'not-proven', what)
    assert.equal(data(r).proven, false, what)
    assert.match(r.text, /channels_\*.*reinicie a guia/, what)
    assert.equal(await snapshot(), was, what)
    assert.ok(logs.some((l) => l.includes(`channels ${name} recusado a ${who}`)), what)
  }

  test('every verb says whether it needs the proof', () => {
    for (const v of CHANNEL_VERBS) assert.ok(typeof v.needsProof === 'boolean' || typeof v.needsProof === 'function', `${v.name}: declare \`needsProof\``)
  })

  test('no verb reaches a guarded gesture without proof, whatever arguments its schema takes', async () => {
    const reached: string[] = []
    const guarded = (name: string, a: any[]): boolean => {
      if (FREE.has(name)) return false
      if (name === 'join') return a[2] !== undefined && a[2] !== a[0] && a[1] === obra // not the first members of a channel just created
      if (name === 'round') return a[2].close === true
      return true
    }
    const spy = new Proxy(ch, {
      get: (t, name: string) => {
        const v = (t as any)[name]
        if (typeof v !== 'function') return v
        return (...a: any[]) => {
          if (!guarded(name, a)) return v.apply(t, a)
          reached.push(name)
          return Promise.resolve({ ok: false, error: 'bad-request' })
        }
      },
    })
    const reg = registryOver(spy)
    const seq = await say('fala')
    let fresh = 0
    const valueOf = (prop: string, schema: any): unknown => {
      if (prop === 'canal') return obra
      if (prop === 'name') return `sala-${++fresh}`
      if (['agent', 'agents', 'members', 'to'].includes(prop)) return schema.type === 'array' ? ['B'] : 'B'
      if (schema.enum) return schema.enum[0]
      return ({ boolean: true, integer: seq, number: seq, array: ['um', 'dois'], object: {} } as Args)[schema.type] ?? 'seen'
    }
    const unguarded: string[] = []
    const gestures = new Set<string>()
    for (const v of CHANNEL_VERBS) {
      const { properties = {}, required = [] } = v.input as { properties?: Args; required?: string[] }
      const optional = Object.keys(properties).filter((p) => !required.includes(p))
      for (const extra of [[], ...optional.map((p) => [p]), optional]) {
        const args = Object.fromEntries([...required, ...extra].map((p) => [p, valueOf(p, properties[p])]))
        reached.length = 0
        await run('A', v.name, args, undefined, reg)
        if (reached.length) unguarded.push(`${v.name} ${JSON.stringify(args)} -> ${reached.join(', ')}`)
        await run('A', v.name, args, 'good', reg)
        for (const g of reached) gestures.add(g)
      }
    }
    assert.deepEqual(unguarded, [])
    // The arguments above do get to the gestures: otherwise the check would pass by reaching nothing.
    for (const g of ['remove', 'mute', 'unmute', 'deafen', 'undeafen', 'quiet', 'close', 'reopen', 'rename', 'give', 'pin', 'pollClose', 'join', 'leave', 'round', 'say', 'poll']) assert.ok(gestures.has(g), `no verb reached ${g}`)
  })

  test('in the owner\'s name with no key or a wrong one: refused, nothing changes; with the key it works', async () => {
    const seq = await say('fala')
    const poll = await ch.poll(USER, obra, { question: 'q?', options: ['a', 'b'], to: ['C'] })
    assert.ok(poll.ok)
    const agents = ['B']
    const steps: Array<[string, Args]> = [
      ['mute', { agents }], ['unmute', { agents }], ['deafen', { agents }], ['undeafen', { agents }], ['quiet', {}], ['quiet', { on: false }],
      ['pin', { seq }], ['pins', {}], ['unpin', { seq }], ['poll-close', { poll: poll.line.seq }], ['rename', { name: 'obra-2' }],
      ['remove', { agents }], ['join', { agent: 'B' }], ['close', {}], ['reopen', {}], ['give', { to: 'B' }],
    ]
    for (const [name, rest] of steps) {
      const args = { canal: obra, ...rest }
      await refused('A', name, args)
      await refused('A', name, args, 'wrong')
      const r = await run('A', name, args, 'good')
      assert.equal(r.isError, undefined, `${name}: ${r.text}`)
      assert.equal(data(r).proven, undefined)
    }
    assert.deepEqual(ch.store.get(obra)!.owner, { kind: 'agent', id: 'B', name: 'bravo' })
  })

  test('join: itself runs marked; another, or an `agent` of any odd shape, is refused', async () => {
    for (const agent of ['X', 'xis', 'B', 7, true, false, ['X'], {}]) await refused('A', 'join', { canal: obra, agent })
    for (const args of [{ canal: obra }, { canal: obra, agent: 'X' }, { canal: obra, agent: '' }]) {
      const r = await run('X', 'join', args)
      assert.equal(codeOf(r), 'ok', r.text)
      assert.equal(data(r).proven, false)
    }
  })

  test('round: reading runs marked; closing is refused, also when the value is not a boolean', async () => {
    const made = await ch.create('A', { name: 'avisos', kind: 'broadcast' })
    assert.ok(made.ok)
    const canal = made.channel.id
    const said = await ch.say('A', canal, { body: 'quem usa?', target: {} })
    assert.ok(said.ok)
    const seq = said.line.seq
    for (const close of [true, 'true', 'false', '', 1, 0, [], {}]) await refused('A', 'round', { canal, seq, close })
    for (const args of [{ canal, seq }, { canal, seq, close: false }]) {
      const r = await run('A', 'round', args)
      assert.equal(codeOf(r), 'ok', r.text)
      assert.equal(data(r).proven, false)
      assert.equal(data(r).open, true)
    }
    const r = await run('A', 'round', { canal, seq, close: true }, 'good')
    assert.equal(data(r).open, false, r.text)
  })

  test('say, poll and leave: the owner and a plain member are refused with no key or a wrong one, by id and by name; with the key they go', async () => {
    for (const who of ['B', 'A']) {
      for (const [name, rest] of [['say', { text: 'oi' }], ['poll', { question: 'q?', timeout: '1m' }], ['leave', {}]] as Array<[string, Args]>) {
        for (const canal of [obra, 'obra']) for (const key of [undefined, 'wrong']) await refused(who, name, { canal, ...rest }, key)
        const was = delivered
        const r = await run(who, name, { canal: 'obra', ...rest }, 'good')
        assert.equal(codeOf(r), 'ok', `${who} ${name}: ${r.text}`)
        assert.equal(data(r).proven, undefined)
        if (name !== 'leave') assert.ok(delivered > was, `${who} ${name} is delivered`)
        if (name === 'poll') assert.ok((await ch.pollClose(USER, obra, data(r).seq)).ok)
      }
      assert.equal(ch.store.get(obra)!.members[who], undefined)
    }
    assert.equal(codeOf(await run('A', 'leave', { canal: 'nenhum' })), 'not-proven', 'refused before the channel is looked for')
  })

  test('the muted does not speak with the owner\'s id: no key, a wrong one and its own are all refused', async () => {
    assert.ok((await ch.mute('A', obra, 'B')).ok)
    assert.equal(codeOf(await run('B', 'say', { canal: obra, text: 'x' }, 'key-B')), 'muted')
    for (const key of [undefined, 'wrong', 'key-B']) await refused('A', 'say', { canal: obra, text: 'x' }, key)
    assert.equal(codeOf(await run('A', 'say', { canal: obra, text: 'x' }, 'key-A')), 'ok')
  })

  test('reading, voting, reacting and creating without proof run and leave marked', async () => {
    const seq = await say('fala')
    const poll = await ch.poll(USER, obra, { question: 'q?', options: ['a', 'b'], to: ['B'] })
    assert.ok(poll.ok)
    const steps: Array<[string, Args]> = [
      ['read', { canal: obra }], ['vote', { canal: obra, poll: poll.line.seq, vote: '1' }],
      ['react', { canal: obra, seq, reaction: 'seen' }], ['list', {}], ['members', { canal: obra }], ['create', { name: 'nova', members: ['C'] }],
    ]
    for (const [name, args] of steps) {
      const r = await run('B', name, args)
      assert.equal(codeOf(r), 'ok', `${name}: ${r.text}`)
      assert.equal(data(r).proven, false, name)
      assert.match(r.text, /sem prova de identidade/, name)
    }
  })
})
