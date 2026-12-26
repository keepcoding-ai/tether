// `agents hand`, `agents inventory` and `agents controls`: who may what, as one table of caller, act and target, over the extension's
// own `wire`, a real DoorHost (its beings, its reach) and a fake slot port. No window is there, and no request goes to one.
//
// The house: desk `p1` is the person's (panes pp, plain, tp), `m1` is Ana's (a1, a2, ip, a3), `m2` is Bia's (b1), `m3` is of the agent
// `plain` (c1). Ana and Bia are isolated beings, Tina is of total reach. `tp` comes from Tina, `ip` from Ana. Ana gave a2 to
// `w` and a3 to `ip`.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { ConductError, conductorRegistry, type Conductor, type ControlOutcome } from '../../extensions/for-agents/conductor-api.ts'
import { wire, type ForAgentsDaemon } from '../../extensions/for-agents/daemon.ts'
import type { Frozen, Hand, Inventory, LastAct } from '../../extensions/for-agents/rules.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { beingCaller } from '../../src/daemon/beings/caller.ts'
import { originOf } from '../../src/daemon/beings/origin.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import type { VerbCaller, VerbResult } from '../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { appSideOn, beingInApp } from './being-call.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

type Args = Record<string, unknown>
const codeOf = (r: VerbResult): unknown => (r.isError ? (r.data as { error?: string } | undefined)?.error : 'ok')
const HANDS = ['take', 'return', 'keep', 'pause', 'resume'] as const

describe('for-agents: the hand, the inventory and the controls by a verb', () => {
  let home: string
  let door: DoorHost
  let forAgents: ForAgentsDaemon
  let own: DisposableStore
  let map: DeskMap
  let mapSeq: number
  let ana: VerbCaller, bia: VerbCaller, tina: VerbCaller
  let pushed: { to: string; body: string }[]
  let typed: string[]
  let applied: [string, string | boolean][]
  let answer: () => Promise<ControlOutcome>
  const metas = new Map<string, SlotMeta>()

  const stateOf = (slotId: string): SlotState | undefined => {
    const meta = metas.get(slotId)
    if (!meta) return undefined
    const state = { slotId, kind: meta.agent, name: meta.name, cwd: meta.cwd, status: 'running', ...(meta.held ? { held: meta.held } : {}) } as SlotState
    door.decorate(meta, state)
    return state
  }
  const addSlot = (slotId: string, extra: Partial<SlotMeta> = {}): void => { metas.set(slotId, { slotId, agent: 'claude', cwd: home, name: slotId, ...extra } as SlotMeta) }
  const run = (caller: VerbCaller, verb: string, args: Args = {}): Promise<VerbResult> => door.verbs.run(door.verbs.find('agents', verb)!, caller, args) as Promise<VerbResult>
  const as = (slotId: string, proven = true): VerbCaller => ({ slotId, state: stateOf(slotId)!, via: 'mcp', proven })
  const done = async (caller: VerbCaller, verb: string, args: Args): Promise<any> => { const r = await run(caller, verb, args); assert.equal(r.isError, undefined, r.text); return r.data }
  const objects = () => door.apiFor('for-agents', own).objects
  const handOf = (id: string, kind: 'pane' | 'desk' = 'pane'): Hand | undefined => objects().get<Hand>(kind, id, 'hand')
  const inventoryOf = (id: string, kind: 'pane' | 'desk' = 'pane'): Inventory | undefined => objects().get<Inventory>(kind, id, 'inventory')
  const frozenOf = (id: string): Frozen | undefined => objects().get<Frozen>('pane', id, 'frozen')
  /** The answer with the id taken out: the same words as for one that does not exist. */
  const said = async (caller: VerbCaller, verb: string, args: Args): Promise<string> => {
    const r = await run(caller, verb, args)
    const id = String(args.guia ?? args.desk)
    return `${String(codeOf(r))} ${r.text.replaceAll(id, '<id>')} ${JSON.stringify(r.data).replaceAll(id, '<id>')}`
  }
  const ghost = async (caller: VerbCaller, verb: string, kind: 'guia' | 'desk', id: string, rest: Args = {}): Promise<void> => {
    const none = await said(caller, verb, { [kind]: 'nope', ...rest })
    assert.match(none, kind === 'guia' ? /^not-commanded / : /^unknown-desk /)
    assert.equal(await said(caller, verb, { [kind]: id, ...rest }), none, `${verb} ${id} ${JSON.stringify(rest)}`)
  }

  const conductor: Conductor = {
    id: 'hand-test', match: (t) => (t.slot?.kind === 'claude' ? 90 : undefined),
    capabilities: [{ id: 'send', label: 'Enviar' }, { id: 'command', label: 'Comandos' }, { id: 'keys', label: 'Teclar' }],
    controls: {
      list: [
        { id: 'model', label: 'Modelo', kind: 'choice', options: [{ value: 'opus', label: 'Opus' }, { value: 'haiku', label: 'Haiku' }] },
        { id: 'effort', label: 'Esforço', kind: 'choice', options: [{ value: 'high', label: 'Alto' }] },
        { id: 'fast', label: 'Rápido', kind: 'toggle' },
        { id: 'mode', label: 'Modo', kind: 'choice', options: [{ value: 'plan', label: 'Plano' }, { value: 'free', label: 'Livre' }] },
      ],
      read: async () => ({ model: { value: 'opus', display: 'Opus 5.6' } }),
      apply: async (ctx, id, value) => { await ctx.write([{ data: `/${id}` }]); applied.push([id, value]); return answer() },
    },
  }

  beforeEach(async () => {
    home = tempHome()
    metas.clear()
    pushed = []; typed = []; applied = []; mapSeq = 0
    answer = async () => ({ value: undefined, proven: true })
    map = { desks: [], drawer: [] }
    own = new DisposableStore()
    door = new DoorHost({ log: () => {}, ask: true, beings: true })
    door.attach({
      home, stateOf,
      list: () => [...metas.keys()].map((id) => stateOf(id)!),
      meta: (id: string) => metas.get(id),
      actingBeing: (id: string) => { const being = originOf(metas.get(id)); return being !== undefined && door.isolated(being) === false ? being : undefined },
      saveMeta: async () => {}, isAlive: (id: string) => metas.has(id), paintedAt: () => 0,
      readScreen: () => ({ data: '', cols: 80, rows: 24, start: 0, end: 0, reset: false }),
      write: (id: string, data: string) => { typed.push(`${id} ${door.commanderOf(id) ?? '-'} ${data}`) },
      forget: async () => {}, seen: () => {}, signal: () => {}, broadcast: () => {},
      broadcastState: (id: string) => { const s = stateOf(id); if (s) door.stateChanged(s) },
    } as unknown as SlotPort)
    const { server, registry } = door.beings!
    await registry.ready
    const push = server.push.bind(server)
    server.push = (to, event) => { pushed.push({ to, body: event.body ?? '' }); return push(to, event) }
    const api = {
      ...door.apiFor('for-agents', own),
      id: 'for-agents', home, log: () => {},
      agents: { get: (kind: string) => (kind === 'claude' ? {} : undefined), nameOf: (id: string) => id },
      profiles: { get: () => undefined, list: () => [], defaultFor: () => undefined },
      settings: { get: () => undefined }, extensions: { isActive: () => false }, io: { tryReadText: async () => undefined },
      context: { get: () => undefined, onDidChange: () => own.add({ dispose() {} }) },
      onSlot: () => ({ dispose() {} }),
      onStarted: (l: () => void) => { l(); return { dispose() {} } },
    } as unknown as TetherDaemon
    const wired = wire(api)
    forAgents = wired.forAgents
    for (const d of wired.disposables) own.add(d)
    own.add(conductorRegistry.register(conductor))
    const add = async (name: string, total = false): Promise<VerbCaller> => {
      const { being } = await registry.add(name)
      if (total) await registry.setReach(being.id, { desks: 'all', house: 'yes' })
      return beingCaller({ id: being.id, name: being.name })
    }
    ana = await add('Ana'); bia = await add('Bia'); tina = await add('Tina', true)
    for (const id of ['pp', 'plain', 'a1', 'a2', 'a3', 'b1', 'c1', 'w']) addSlot(id)
    addSlot('ip', { creator: { kind: 'agent', ext: 'for-agents', slotId: ana.slotId } } as Partial<SlotMeta>)
    addSlot('tp', { creator: { kind: 'agent', ext: 'for-agents', slotId: tina.slotId } } as Partial<SlotMeta>)
    const desk = (id: string, panes: string[]) => ({ id, name: `Mesa ${id}`, kind: 'queue' as const, panes: panes.map((p) => ({ id: p, type: 'terminal' })) })
    map = { desks: [desk('p1', ['pp', 'plain', 'tp', 'w']), desk('m1', ['a1', 'a2', 'ip', 'a3']), desk('m2', ['b1']), desk('m3', ['c1'])], drawer: [], onScreen: 'p1' }
    await door.desks.handleMap({ t: 'desk-map', id: ++mapSeq, map }, { client: 'app' })
    await door.objects.handleDeskMap(map)
    const { store } = forAgents
    await store.giveDesk('m1', ana.slotId)
    await store.giveDesk('m2', bia.slotId)
    await store.giveDesk('m3', 'plain')
    await store.givePane('a2', 'w', ana.slotId)
    await store.givePane('a3', 'ip', ana.slotId)
    await forAgents.idle()
  })
  afterEach(async () => {
    own.dispose()
    await door.closing()
    await door.desks.flush()
    await door.objects.flush()
    await removeHome(home)
  })

  // ---- the hand -----------------------------------------------------------------------------------

  test('hand: the power of the person, by a being and by its pane: any pane and desk, also what she took; signed by it', async () => {
    for (const who of [tina, as('tp')]) {
      const signature = who.being ? [who.slotId, undefined] : [who.slotId, tina.slotId]
      const signed = (v: { author?: string; being?: string } | undefined) => [v?.author, v?.being]
      for (const id of ['pp', 'a1', 'a2', 'b1']) {
        await forAgents.store.take({ pane: id }, 'taken')
        assert.equal((await done(who, 'hand', { guia: id, do: 'return' })).changed, true)
        assert.equal(handOf(id), undefined)
        assert.equal((await done(who, 'hand', { guia: id, do: 'return' })).changed, false, 'a second return is harmless')
        await done(who, 'hand', { guia: id, do: 'take' })
        assert.deepEqual([handOf(id)?.why, ...signed(handOf(id))], ['taken', ...signature])
        await done(who, 'hand', { guia: id, do: 'keep' })
        assert.deepEqual([handOf(id)?.keep, ...signed(handOf(id))], [true, ...signature])
        await done(who, 'hand', { guia: id, do: 'pause' })
        assert.deepEqual([handOf(id)?.why, ...signed(handOf(id))], ['paused', ...signature])
        await done(who, 'hand', { guia: id, do: 'resume' })
        assert.equal(handOf(id), undefined)
      }
      for (const id of ['p1', 'm1', 'Mesa m2']) {
        await done(who, 'hand', { desk: id, do: 'pause' })
        await done(who, 'hand', { desk: id, do: 'resume' })
      }
      for (const id of ['w', ana.slotId]) {
        await run(ana, 'list') // her mark: a being is known from its first call
        await forAgents.store.freeze(id)
        await done(who, 'hand', { guia: id, do: 'resume', all: true })
        assert.equal(frozenOf(id), undefined)
        await done(who, 'hand', { guia: id, do: 'pause', all: true })
        assert.deepEqual(signed(frozenOf(id)), signature)
        await done(who, 'hand', { guia: id, do: 'resume', all: true })
      }
      assert.equal(codeOf(await run(who, 'hand', { guia: 'nope', do: 'take' })), 'not-commanded')
      assert.equal(codeOf(await run(who, 'hand', { desk: 'nope', do: 'take' })), 'unknown-desk')
      assert.equal(handOf('nope'), undefined)
    }
  })

  test('hand: an isolated being and its pane, on what is their own; what is not answers as what does not exist', async () => {
    for (const [who, mine, others] of [[ana, ['a1', 'a2', 'ip'], ['pp', 'b1', 'c1', 'w']], [as('ip'), ['a3'], ['a1', 'a2', 'pp', 'b1']]] as const) {
      for (const id of mine) {
        for (const [act, undo, why] of [['take', 'return', 'taken'], ['pause', 'resume', 'paused']] as const) {
          await done(who, 'hand', { guia: id, do: act })
          assert.deepEqual([handOf(id)?.why, handOf(id)?.author, handOf(id)?.being], [why, who.slotId, undefined])
          assert.equal((await done(who, 'hand', { guia: id, do: undo })).changed, true)
          assert.equal((await done(who, 'hand', { guia: id, do: undo })).changed, false)
        }
      }
      for (const id of others) for (const act of HANDS) await ghost(who, 'hand', 'guia', id, { do: act })
      for (const id of others) await ghost(who, 'hand', 'guia', id, { do: 'pause', all: true })
      for (const id of ['p1', 'm2', 'm3', ...(who === ana ? [] : ['m1'])]) for (const act of ['take', 'return', 'pause', 'resume']) await ghost(who, 'hand', 'desk', id, { do: act })
      for (const id of others) assert.equal(handOf(id), undefined)
    }
    await done(ana, 'hand', { desk: 'm1', do: 'pause' })
    assert.equal(handOf('m1', 'desk')?.author, ana.slotId)
    await done(ana, 'hand', { desk: 'm1', do: 'resume' })
  })

  test('hand: what the person, or another, took, paused or froze stays so for an isolated one: not undone, nor signed over', async () => {
    const { store } = forAgents
    const refused = async (args: Args, acts: readonly string[] = HANDS): Promise<void> => {
      for (const act of acts) assert.equal(codeOf(await run(ana, 'hand', { ...args, do: act })), 'with-user', `${act} ${JSON.stringify(args)}`)
    }
    for (const why of ['taken', 'paused'] as const) {
      await store.take({ pane: 'a1' }, why)
      const was = handOf('a1')
      await refused({ guia: 'a1' })
      assert.deepEqual(handOf('a1'), was)
    }
    await store.giveBack({ pane: 'a1' })
    await store.take({ desk: 'm1' }, 'taken')
    await refused({ desk: 'm1' }, ['take', 'return', 'pause', 'resume'])
    await refused({ guia: 'a1' })
    await store.giveBack({ desk: 'm1' })
    await store.freeze(ana.slotId)
    await refused({ guia: 'a1' })
    await refused({ desk: 'm1' }, ['take', 'return', 'pause', 'resume'])
    await store.unfreeze(ana.slotId)
    await store.freeze('ip')
    await refused({ guia: 'ip', all: true }, ['pause', 'resume'])
    assert.equal(frozenOf('ip')?.author, undefined)
    await done(tina, 'hand', { guia: 'a1', do: 'take' })
    await refused({ guia: 'a1' })
    assert.equal(handOf('a1')?.author, tina.slotId)
    // The pane she types in is hers from then on, also when it was Ana that stopped it, and also once she is quiet again.
    await done(tina, 'hand', { guia: 'a1', do: 'return' })
    for (const args of [{ guia: 'a1' }, { desk: 'm1' }]) {
      await done(ana, 'hand', { ...args, do: 'pause' })
      door.input('a1', 'x\r', 'user')
      await refused(args, ['take', 'return', 'pause', 'resume'])
      await store.giveBack('guia' in args ? { pane: 'a1' } : { desk: 'm1' })
      await sleep(5)
    }
  })

  test('hand, all: an isolated being stops everywhere only an agent whose every pane is its own', async () => {
    await done(ana, 'hand', { guia: 'ip', do: 'pause', all: true })
    assert.equal(frozenOf('ip')?.author, ana.slotId)
    assert.equal(forAgents.store.effectiveOf('a3').handWhy, 'paused')
    await done(ana, 'hand', { guia: 'ip', do: 'resume', all: true })
    // One pane outside what is hers is enough, though she does not see it.
    await forAgents.store.givePane('pp', 'ip')
    assert.equal(codeOf(await run(ana, 'hand', { guia: 'ip', do: 'pause', all: true })), 'not-owner')
    await forAgents.store.revokePane('pp')
    await forAgents.store.giveDesk('p1', 'ip')
    assert.equal(codeOf(await run(ana, 'hand', { guia: 'ip', do: 'pause', all: true })), 'not-owner')
    assert.equal(frozenOf('ip'), undefined)
  })

  test('hand: any other agent is refused, on its own and on an invented id alike; without proof, before that', async () => {
    const none = await said(as('plain'), 'hand', { guia: 'nope', do: 'take' })
    assert.match(none, /^not-owner .*só a pessoa/)
    for (const act of HANDS) for (const id of ['c1', 'pp', 'plain']) assert.equal(await said(as('plain'), 'hand', { guia: id, do: act }), none)
    for (const id of ['m3', 'p1', 'nope']) assert.equal(await said(as('plain'), 'hand', { desk: id, do: 'pause' }), none)
    assert.equal(codeOf(await run(as('tp', false), 'hand', { guia: 'pp', do: 'take' })), 'not-proven')
    assert.deepEqual([handOf('c1'), handOf('pp')], [undefined, undefined])
  })

  test('hand: while the person types there, nobody gives the pane back from under her; stopping it is no such thing', async () => {
    for (const id of ['pp', 'a1']) {
      await forAgents.store.take({ pane: id }, 'taken')
      door.input(id, 'rasc', 'user')
      for (const act of ['return', 'resume']) assert.equal(codeOf(await run(tina, 'hand', { guia: id, do: act })), 'with-user')
      assert.equal(handOf(id)?.why, 'taken')
      await done(tina, 'hand', { guia: id, do: 'pause' })
    }
    await forAgents.store.take({ desk: 'm2' }, 'taken')
    await forAgents.idle()
    door.input('b1', 'rasc', 'user')
    assert.equal(codeOf(await run(tina, 'hand', { desk: 'm2', do: 'return' })), 'with-user')
    await forAgents.store.freeze(bia.slotId)
    await forAgents.store.giveBack({ desk: 'm2' })
    await run(bia, 'list')
    assert.equal(codeOf(await run(tina, 'hand', { guia: bia.slotId, do: 'resume', all: true })), 'with-user')
  })

  test('hand: a call that says it badly does nothing', async () => {
    for (const args of [{ do: 'take' }, { guia: 'a1', desk: 'm1', do: 'take' }, { guia: 'a1' }, { guia: 'a1', do: 'revoke' }, { desk: 'm1', do: 'keep' }, { guia: 'a1', do: 'take', all: true }, { desk: 'm1', do: 'pause', all: true }]) {
      assert.equal(codeOf(await run(tina, 'hand', args)), 'bad-request', JSON.stringify(args))
    }
    assert.equal(handOf('a1'), undefined)
  })

  test('hand: the owner is told who did it, never that the person did; one that did it to itself is not told', async () => {
    const told = (to: VerbCaller): string[] => pushed.filter((p) => p.to === to.slotId).map((p) => p.body)
    const before = told(ana).length
    for (const act of ['take', 'return', 'pause', 'resume']) await done(tina, 'hand', { guia: 'a1', do: act })
    for (let i = 0; i < 100 && told(ana).length < before + 4; i++) await sleep(5)
    assert.deepEqual(told(ana).slice(before), ['Tina tomou a guia a1', 'Tina devolveu a guia a1', 'a1 foi pausada para você, por Tina', 'a1 foi retomada, por Tina'])
    for (const act of ['take', 'return']) await done(ana, 'hand', { guia: 'a1', do: act })
    await sleep(40)
    assert.equal(told(ana).length, before + 4)
  })

  test('the app\'s gesture goes by the same rule: an isolated being undoes only what it did', async () => {
    const app = appSideOn(door, 7)
    const caio = await beingInApp(door, app, 'Caio')
    const act = (what: string, over: object = {}) => caio.run((call) => app.request({ t: 'ext-request', ext: 'for-agents', name: 'gesture', args: { do: what, kind: 'pane', id: 'pp', ...over }, call }))
    await act('take')
    assert.equal(handOf('pp')?.author, caio.id)
    await act('return')
    await forAgents.store.giveDesk('p1', caio.id)
    await door.beings!.registry.setReach(caio.id, { desks: 'own', house: 'yes' })
    await act('take')
    await act('return')
    assert.equal(handOf('pp'), undefined)
    await forAgents.store.take({ pane: 'pp' }, 'paused')
    await assert.rejects(act('resume'), { code: 'with-user' })
    await assert.rejects(act('take', { id: 'a1' }), /só a pessoa/)
  })

  // ---- the inventory ------------------------------------------------------------------------------

  const stateIn = (d: { lines: { id: string; on: boolean; state?: string }[] }, id: string) => { const l = d.lines.find((x) => x.id === id); return [l?.on, l?.state] }

  test('inventory: read with no `set`: each line and its state; with `set`, the stored shape of the pad, signed', async () => {
    await objects().set('desk', 'm1', 'inventory', { command: false })
    const read = await done(ana, 'inventory', { guia: 'a1' })
    assert.deepEqual([stateIn(read, 'send'), stateIn(read, 'command')], [[true, 'desk'], [false, 'desk']])
    assert.deepEqual(stateIn(await done(ana, 'inventory', { guia: 'a2' }), 'command'), [true, 'desk'], 'a pane with an owner of its own does not follow the desk')
    const desk = await done(ana, 'inventory', { desk: 'm1' })
    assert.deepEqual([stateIn(desk, 'command'), stateIn(desk, 'open-close')], [[false, undefined], [true, undefined]])

    for (const who of [tina, as('tp')]) {
      const by = who.being ? { author: who.slotId } : { author: who.slotId, being: tina.slotId }
      const after = await done(who, 'inventory', { guia: 'a1', set: { command: true, send: false } })
      assert.deepEqual([stateIn(after, 'command'), stateIn(after, 'send')], [[true, 'on'], [false, 'off']])
      assert.deepEqual(inventoryOf('a1'), { command: true, send: false, by: { command: by, send: by } })
      await done(who, 'inventory', { guia: 'a1', set: { command: null, send: null } })
      assert.equal(inventoryOf('a1'), undefined)
      await done(who, 'inventory', { desk: 'm1', set: { 'open-close': false } })
      assert.deepEqual(inventoryOf('m1', 'desk'), { command: false, 'open-close': false, by: { 'open-close': by } })
      await done(who, 'inventory', { desk: 'm1', set: { 'open-close': true } })
      assert.deepEqual(inventoryOf('m1', 'desk'), { command: false })
    }
    assert.equal(codeOf(await run(ana, 'controls', { guia: 'a1' })), 'off', 'what the verbs obey')
  })

  test('inventory: an isolated being limits others on what is its own, and lifts only what it set', async () => {
    await done(ana, 'inventory', { guia: 'a2', set: { send: false } })
    assert.deepEqual(inventoryOf('a2'), { send: false, by: { send: { author: ana.slotId } } })
    await done(ana, 'inventory', { guia: 'a2', set: { send: true } })
    assert.equal(inventoryOf('a2'), undefined)
    // A line of the person's, on or off, and one of another being's.
    for (const send of [true, false]) {
      await objects().set('pane', 'a2', 'inventory', { send })
      for (const v of [true, false, null]) assert.equal(codeOf(await run(ana, 'inventory', { guia: 'a2', set: { keys: false, send: v } })), 'not-owner')
      assert.deepEqual(inventoryOf('a2'), { send }, 'all of it, or nothing')
    }
    await objects().set('pane', 'a2', 'inventory', undefined)
    await done(tina, 'inventory', { guia: 'a2', set: { send: false } })
    assert.equal(codeOf(await run(ana, 'inventory', { guia: 'a2', set: { send: null } })), 'not-owner')
    for (const id of ['pp', 'b1', 'c1']) { await ghost(ana, 'inventory', 'guia', id); await ghost(ana, 'inventory', 'guia', id, { set: { send: false } }) }
    for (const id of ['p1', 'm2']) { await ghost(ana, 'inventory', 'desk', id); await ghost(ana, 'inventory', 'desk', id, { set: { send: false } }) }
  })

  test('inventory: nobody but the person\'s power lifts a limit of its own, by no way round', async () => {
    const mine = async (who: VerbCaller, args: Args): Promise<void> => {
      for (const v of [true, false, null]) assert.equal(codeOf(await run(who, 'inventory', { ...args, set: { command: v } })), 'own-limit', JSON.stringify(args))
    }
    await objects().set('desk', 'm1', 'inventory', { command: false })
    await mine(ana, { desk: 'm1' })
    await mine(ana, { guia: 'a1' })
    await mine(as('ip'), { guia: 'a3' })
    await ghost(as('ip'), 'inventory', 'guia', 'a1', { set: { command: true } })
    // Turned on while another commands the pane, then taken back: the desk's line still holds her.
    await done(ana, 'inventory', { guia: 'a2', set: { command: true } })
    await done(ana, 'revoke', { guia: 'a2' })
    assert.equal(codeOf(await run(ana, 'controls', { guia: 'a2' })), 'off')
  })

  test('inventory: a line the person touches is hers; the pad keeps who set the others', async () => {
    const { withPaneItem } = await import('../../extensions/for-agents/inventory-lines.ts')
    await done(ana, 'inventory', { guia: 'a2', set: { send: false, keys: false } })
    let inv = withPaneItem(inventoryOf('a2'), 'send', 'on')
    inv = withPaneItem(inv, 'send', 'off')
    await objects().set('pane', 'a2', 'inventory', inv)
    assert.equal(codeOf(await run(ana, 'inventory', { guia: 'a2', set: { send: null } })), 'not-owner')
    await done(ana, 'inventory', { guia: 'a2', set: { keys: null } })
    assert.deepEqual(inventoryOf('a2'), { send: false })
  })

  test('inventory: any other agent reads its own and writes none', async () => {
    await done(as('plain'), 'inventory', { guia: 'c1' })
    await done(as('plain'), 'inventory', { guia: 'plain' })
    await done(as('plain'), 'inventory', { desk: 'm3' })
    await ghost(as('plain'), 'inventory', 'guia', 'pp')
    await ghost(as('plain'), 'inventory', 'desk', 'p1')
    const none = await said(as('plain'), 'inventory', { guia: 'nope', set: { keys: false } })
    assert.match(none, /^not-owner .*só a pessoa/)
    for (const args of [{ guia: 'c1' }, { guia: 'plain' }, { guia: 'pp' }, { desk: 'm3' }]) assert.equal(await said(as('plain'), 'inventory', { ...args, set: { keys: false } }), none)
    assert.equal(inventoryOf('c1'), undefined)
  })

  test('inventory: a capability that is not one, or a value that is not one, writes nothing', async () => {
    for (const set of [{}, [], 'x', { voar: false }, { by: false }, { send: 'no' }, { 'open-close': false }, { send: false, voar: true }]) {
      const r = await run(tina, 'inventory', { guia: 'a1', set })
      assert.equal(codeOf(r), 'bad-request', JSON.stringify(set))
    }
    assert.equal(inventoryOf('a1'), undefined)
  })

  // ---- the controls -------------------------------------------------------------------------------

  test('controls: read and changed where the caller commands the pane; the answers are the agent\'s own', async () => {
    for (const [who, id] of [[tina, 'pp'], [as('tp'), 'b1'], [ana, 'a1'], [as('ip'), 'a3'], [as('plain'), 'c1']] as const) {
      const { controls } = await done(who, 'controls', { guia: id })
      assert.deepEqual(controls.map((c: { id: string; value?: unknown }) => [c.id, c.value]), [['model', 'opus'], ['effort', undefined], ['fast', undefined], ['mode', undefined]])
      typed.length = applied.length = 0
      const set = { model: 'haiku', ...(id === 'a1' ? { fast: true } : {}) }
      assert.deepEqual((await done(who, 'controls', { guia: id, set })).results, Object.fromEntries(Object.keys(set).map((c) => [c, { state: 'applied' }])))
      assert.deepEqual(applied, Object.entries(set))
      // The owner of the pane, whoever types there; on a pane nobody owns, the one that types.
      assert.ok(typed.filter((t) => t.includes(' /')).every((t) => t.startsWith(`${id} ${id === 'b1' ? bia.slotId : who.slotId} `)), typed.join('|'))
      const last = objects().get<LastAct>('pane', id, 'last')
      assert.deepEqual([last?.by, last?.verb, last?.being], [who.slotId, 'controls', who.slotId === 'tp' ? tina.slotId : undefined])
    }
    answer = async () => ({ value: undefined, proven: false, state: 'asks', reason: 'confirma?' })
    assert.deepEqual((await done(tina, 'controls', { guia: 'a2', set: { effort: 'high' } })).results, { effort: { state: 'asks', reason: 'confirma?' } })
    answer = async () => { throw new ConductError('unavailable', 'não há esse modelo aqui') }
    assert.deepEqual((await done(tina, 'controls', { guia: 'tp', set: { model: 'opus', nope: 'x', effort: 'zzz' } })).results, {
      model: { state: 'unavailable', reason: 'não há esse modelo aqui' }, nope: { state: 'refused', reason: 'unknown-control' }, effort: { state: 'refused', reason: 'bad-value' },
    })
  })

  test('controls: nobody but the person\'s power changes its own mode; the rest of itself, and the mode of another, it does', async () => {
    const { store } = forAgents
    // What the tether typed there before (a notice, the change before this one) settles first.
    const quiet = async (id: string): Promise<void> => { for (let i = 0; i < 60 && !door.apiFor('for-agents', own).delivery.quiet(id, { ignoreDirty: true }); i++) await sleep(50) }
    for (const id of ['plain', 'ip', 'tp']) await store.givePane(id, id)
    await forAgents.idle()
    await sleep(20)
    for (const id of ['plain', 'ip']) {
      const r = await run(as(id), 'controls', { guia: id, set: { model: 'haiku', mode: 'free' } })
      assert.equal(codeOf(r), 'own-limit', r.text)
      assert.match(r.text, /o que você pode, e não outro agente: só a pessoa/)
      assert.deepEqual([applied, typed.filter((t) => t.includes(' /'))], [[], []], 'nothing of the set')
      await quiet(id)
      assert.deepEqual((await done(as(id), 'controls', { guia: id, set: { model: 'haiku' } })).results, { model: { state: 'applied' } })
      applied.length = typed.length = 0
    }
    for (const [who, id] of [[as('plain'), 'c1'], [as('ip'), 'a3'], [ana, 'a1'], [as('tp'), 'tp'], [tina, 'plain']] as const) {
      await quiet(id)
      assert.deepEqual((await done(who, 'controls', { guia: id, set: { mode: 'free' } })).results, { mode: { state: 'applied' } }, `${who.slotId} ${id}`)
    }
  })

  // ---- giving to itself ---------------------------------------------------------------------------

  test('give: a pane does not leave the limits of its desk by being given to the one who gives it', async () => {
    const { store } = forAgents
    const ownerOf = (id: string): string | undefined => objects().get<{ owner: string }>('pane', id, 'owner')?.owner
    await store.giveDesk('p1', 'pp')
    const routes = [[as('plain'), 'c1', 'plain', 'm3'], [ana, 'a1', ana.slotId, 'm1'], [as('pp'), 'pp', 'self', 'p1'], [as('pp'), 'pp', 'pp', 'p1']] as const
    for (const [who, guia, to, desk] of routes) {
      await objects().set('desk', desk, 'inventory', { command: false })
      const r = await run(who, 'give', { guia, to })
      // A being that is not of total reach does not name itself in the verb.
      assert.ok(codeOf(r) === 'own-limit' || (who === ana && codeOf(r) === 'unknown-agent'), `${guia} ${to}: ${r.text}`)
      assert.equal(ownerOf(guia), undefined)
      await assert.rejects(store.givePane(guia, to === 'self' ? guia : to, who.slotId, 'user'), { code: 'own-limit' }, 'the way of the app')
      // To another, or with nothing it would escape, it goes as ever.
      await objects().set('pane', guia, 'inventory', { command: true })
      await store.givePane(guia, to === 'self' ? guia : to, who.slotId)
      await store.revokePane(guia)
      await objects().set('pane', guia, 'inventory', undefined)
      await objects().set('desk', desk, 'inventory', { 'open-close': false })
      await store.givePane(guia, to === 'self' ? guia : to, who.slotId)
      await store.revokePane(guia)
      await objects().set('desk', desk, 'inventory', undefined)
    }
    await objects().set('desk', 'm3', 'inventory', { command: false })
    await done(as('plain'), 'give', { guia: 'c1', to: 'w' })
    await done(as('plain'), 'give', { guia: 'c1', to: 'self' })
    assert.equal(ownerOf('c1'), 'c1', 'its own agent\'s, not the giver\'s')
    await store.givePane('c1', 'plain')
    await done(tina, 'give', { guia: 'c1', to: tina.slotId })
    await done(as('tp'), 'give', { guia: 'c1', to: 'tp' })
    assert.equal(ownerOf('c1'), 'tp')
  })

  test('give, by the app\'s request: an isolated being does not free a pane of the limits of its desk either', async () => {
    const app = appSideOn(door, 7)
    const caio = await beingInApp(door, app, 'Caio')
    await forAgents.store.giveDesk('p1', caio.id)
    await objects().set('desk', 'p1', 'inventory', { command: false })
    const give = () => caio.run((call) => app.request({ t: 'ext-request', ext: 'for-agents', name: 'give', args: { kind: 'pane', id: 'pp', to: caio.id }, call }))
    await door.beings!.registry.setReach(caio.id, { desks: 'own', house: 'yes' })
    await assert.rejects(give, /só a pessoa/)
    assert.equal(objects().get('pane', 'pp', 'owner'), undefined)
    await door.beings!.registry.setReach(caio.id, { desks: 'all', house: 'yes' })
    await give()
    assert.equal(objects().get<{ owner: string }>('pane', 'pp', 'owner')?.owner, caio.id)
  })

  test('controls: out of reach, turned off, in the hand of the person, under her typing', async () => {
    const set = { model: 'haiku' }
    for (const id of ['pp', 'b1']) { await ghost(ana, 'controls', 'guia', id); await ghost(ana, 'controls', 'guia', id, { set }) }
    for (const id of ['pp', 'a1']) assert.equal(codeOf(await run(as('plain'), 'controls', { guia: id, set })), 'not-commanded')
    await objects().set('desk', 'm3', 'inventory', { command: false })
    assert.equal(codeOf(await run(as('plain'), 'controls', { guia: 'c1', set })), 'off')
    await objects().set('desk', 'm3', 'inventory', undefined)
    for (const [who, id] of [[as('plain'), 'c1'], [ana, 'a1']] as const) {
      await forAgents.store.take({ pane: id }, 'taken')
      assert.equal(codeOf(await run(who, 'controls', { guia: id, set })), 'with-user')
    }
    assert.deepEqual((await done(tina, 'controls', { guia: 'c1', set })).results, { model: { state: 'applied' } })
    typed.length = 0
    door.input('c1', 'rasc', 'user')
    assert.deepEqual((await done(tina, 'controls', { guia: 'c1', set })).results, { model: { state: 'refused', reason: 'with-user' } })
    assert.deepEqual(typed, [])
    for (const bad of [{}, [], 'x']) assert.equal(codeOf(await run(tina, 'controls', { guia: 'pp', set: bad })), 'bad-request')
  })

  test('the three are on both exits, for beings too, and their descriptions are short and say what one looks for', () => {
    for (const exit of ['mcp', 'cli'] as const) for (const to of ['slot', 'being'] as const) {
      const names = door.verbs.list(exit, to).map((v) => v.verb.name)
      for (const n of ['hand', 'inventory', 'controls']) assert.ok(names.includes(n), `${n} ${exit} ${to}`)
    }
    const text = (n: string): string => door.verbs.find('agents', n)!.verb.description
    for (const n of ['hand', 'inventory', 'controls']) assert.ok(text(n).length < 420, `${n}: ${text(n).length}`)
    assert.match(text('hand'), /Take.*give.*back.*pause.*resume/is)
    assert.match(text('inventory'), /what .* may do/i)
    assert.match(text('controls'), /model.*effort.*mode/i)
  })
})
