// What a being reaches (src/daemon/door/reach.ts) through the door services an extension reads: two beings, one with two desks,
// over a fake slot port. Another's desks and panes are not there, with the answer of what does not exist; outside a being's call
// nothing is hidden; a verb not offered to beings does not exist for them.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { beingCaller } from '../../src/daemon/beings/caller.ts'
import { Limits } from '../../src/daemon/door/limits.ts'
import { bornOf } from '../../src/daemon/beings/origin.ts'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { Reach, teachCore } from '../../src/daemon/door/reach.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import type { DoorApi, VerbContribution } from '../../src/daemon/door/types.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const ANA = 'being-ana'
const BIA = 'being-bia'
const pane = (id: string) => ({ id, type: 'terminal' })
const MAP: DeskMap = {
  desks: [
    { id: 'a1', name: 'Ana 1', kind: 'queue', panes: [pane('pa1')] },
    { id: 'a2', name: 'Ana 2', kind: 'queue', panes: [pane('pa2')] },
    { id: 'b1', name: 'Bia', kind: 'queue', panes: [pane('pb1'), pane('born')] },
    { id: 'p1', name: 'Pessoa', kind: 'queue', panes: [pane('pp1')] },
  ],
  drawer: [pane('loose')],
  onScreen: 'p1',
}
const OWNERS: Record<string, string> = { a1: ANA, a2: ANA, b1: BIA }
const PANE_OWNERS: Record<string, string> = {}

describe('what a being reaches', () => {
  let home: string
  let door: DoorHost
  let api: DoorApi
  const typed: string[] = []

  before(async () => {
    home = tempHome()
    door = new DoorHost({ log: () => {} })
    const ids = ['pa1', 'pa2', 'pb1', 'pp1', 'loose', 'born']
    const metas = new Map(ids.map((slotId) => [slotId, { slotId, ...(slotId === 'born' ? { createdBy: { ext: 'probe', slotId: ANA } } : {}) }]))
    const stateOf = (slotId: string): SlotState | undefined => {
      const meta = metas.get(slotId)
      if (!meta) return undefined
      const state: SlotState = { slotId, kind: 'claude', cwd: home, status: 'running' }
      door.decorate(meta as never, state)
      return state
    }
    door.attach({
      home, stateOf, list: () => ids.map((id) => stateOf(id)!), meta: (id: string) => metas.get(id), saveMeta: async () => {},
      broadcast: () => {}, broadcastState: (id: string) => door.stateChanged(stateOf(id)!), write: (id: string) => { typed.push(id) },
    } as unknown as SlotPort)
    api = door.apiFor('probe', new DisposableStore())
    const agents = { commands: (id: string) => Object.keys(OWNERS).filter((d) => OWNERS[d] === id), lastUsed: () => undefined, opened: () => {}, mayOpen: () => true, ownerOf: (d: string) => OWNERS[d], paneOwnerOf: (p: string) => PANE_OWNERS[p] }
    api.desks.useAgentDesks(agents)
    await door.desks.handleMap({ t: 'desk-map', id: 1, map: MAP }, { client: 'app' })
    for (const d of MAP.desks) await api.objects.set('desk', d.id, 'k', d.id)
  })
  after(async () => {
    await door.desks.flush()
    await door.objects.flush()
    await removeHome(home)
  })

  const as = <T>(being: string, fn: () => T): T => door.reach.run(being, fn)

  test('sees: its desks, their panes and the pane it opened; never another, an unknown id or an unknown kind', () => {
    const seen = (being: string, kind: string, ids: string[]): string[] => ids.filter((id) => api.reach.sees(being, { kind, id }))
    const desks = ['a1', 'a2', 'b1', 'p1', 'nope']
    const panes = ['pa1', 'pa2', 'pb1', 'pp1', 'loose', 'born', 'nope']
    assert.deepEqual(seen(ANA, 'desk', desks), ['a1', 'a2'])
    assert.deepEqual(seen(BIA, 'desk', desks), ['b1'])
    assert.deepEqual(seen(ANA, 'pane', panes), ['pa1', 'pa2', 'born'])
    assert.deepEqual(seen(BIA, 'pane', panes), ['pb1', 'born'])
    assert.equal(api.reach.sees(ANA, { kind: 'channel', id: 'x' }), false)
    const off = door.reach.teach('channel', (being, id) => being === ANA && id === 'x')
    assert.deepEqual([api.reach.sees(ANA, { kind: 'channel', id: 'x' }), api.reach.sees(BIA, { kind: 'channel', id: 'x' })], [true, false])
    off.dispose()
  })

  test('a pane given to it is seen while it owns it, not the desk around it nor its other panes; one of its desk given to another stays', () => {
    const look = (being: string) => as(being, () => ({ slots: api.slots.list().map((s) => s.slotId), desks: api.desks.map()?.desks.map((d) => d.id), desk: api.slots.get('pb1')?.desk?.id, deskOf: api.desks.deskOf('pb1')?.id }))
    const before = look(ANA)
    assert.deepEqual(before, { slots: ['pa1', 'pa2', 'born'], desks: ['a1', 'a2'], desk: undefined, deskOf: undefined })
    PANE_OWNERS.pb1 = ANA
    assert.deepEqual(look(ANA), { ...before, slots: ['pa1', 'pa2', 'pb1', 'born'] })
    assert.deepEqual(look(BIA), { slots: ['pb1', 'born'], desks: ['b1'], desk: 'b1', deskOf: 'b1' }, 'the desk is still hers')
    delete PANE_OWNERS.pb1
    assert.deepEqual(look(ANA), before)
    assert.equal(api.reach.sees(ANA, { kind: 'pane', id: 'pb1' }), false)
  })

  test('in its call the services show only that; outside, everything', async () => {
    const look = () => ({
      slots: api.slots.list().map((s) => s.slotId), desks: api.desks.map()?.desks.map((d) => d.id), drawer: api.desks.map()?.drawer.length,
      onScreen: api.desks.onScreen(), data: api.objects.entries('desk', 'k').map(([id]) => id),
    })
    const all = { slots: ['pa1', 'pa2', 'pb1', 'pp1', 'loose', 'born'], desks: ['a1', 'a2', 'b1', 'p1'], drawer: 1, onScreen: 'p1', data: ['a1', 'a2', 'b1', 'p1'] }
    assert.deepEqual(look(), all)
    assert.deepEqual(as(ANA, look), { slots: ['pa1', 'pa2', 'born'], desks: ['a1', 'a2'], drawer: 0, onScreen: undefined, data: ['a1', 'a2'] })
    assert.deepEqual(as(BIA, look), { slots: ['pb1', 'born'], desks: ['b1'], drawer: 0, onScreen: undefined, data: ['b1'] })
    as(ANA, () => {
      assert.equal(api.slots.get('pp1'), undefined)
      assert.equal(api.desks.deskOf('pb1'), undefined)
      assert.equal(api.objects.get('desk', 'b1', 'k'), undefined)
      assert.equal(api.slots.get('born')?.desk, undefined, 'the pane it opened, not the desk of another where it sits')
      assert.equal(api.desks.placeForAgent(ANA)?.deskId, 'a1')
    })
    await as(ANA, async () => { await new Promise((r) => setTimeout(r, 5)); assert.equal(api.reach.current(), ANA) })
    assert.equal(as(ANA, () => api.reach.outside(() => api.slots.list().length)), 6)
    assert.deepEqual(look(), all)
  })

  test('what it does not reach answers as what does not exist', async () => {
    const said = (id: string, fn: () => unknown): Promise<string> => as(ANA, async () => {
      try { await fn(); return 'ok' } catch (e) { return `${(e as { code: string }).code} ${(e as Error).message.replaceAll(id, '<id>')}` }
    })
    for (const act of [(id: string) => api.slots.write(id, 'x'), (id: string) => api.slots.sleep(id, 'asleep'), (id: string) => api.desks.pointed(id), (id: string) => api.slots.create({ kind: 'shell', cwd: home, desk: id })]) {
      const [other, none] = [await said('b1', () => act('b1')), await said('nope', () => act('nope'))]
      assert.equal(other, none)
      assert.notEqual(other, 'ok')
    }
    assert.match(await said('pb1', () => api.slots.write('pb1', 'x')), /^unknown-slot /)
    assert.equal(await said('Bia', () => api.desks.pointed('Bia')), await said('Nada', () => api.desks.pointed('Nada')))
    assert.deepEqual(typed, [])
    await as(ANA, () => api.slots.write('pa1', 'x'))
    assert.deepEqual(typed, ['pa1'])
  })

  test('a verb exists for a being only when offered to it; what the call sets off sees everything', async () => {
    const verb = (name: string, over: Partial<VerbContribution> = {}): VerbContribution => ({ ns: 'probe', name, description: name, help: name, input: { type: 'object' }, run: () => ({ text: name }), ...over })
    let heard: number | undefined
    api.objects.onDidChange(() => { heard = api.slots.list().length })
    api.verbs.register(verb('closed'))
    api.verbs.register(verb('open', { beings: true, run: async (c) => { await api.objects.set('desk', 'a1', 'n', 1); return { text: `${c.state.name} ${api.slots.list().length}` } } }))
    assert.deepEqual(door.verbs.list('mcp', 'being').map((v) => v.verb.name), ['open'])
    assert.equal(door.verbs.list('mcp').length, 2)
    const caller = beingCaller({ id: ANA, name: 'Ana' })
    assert.deepEqual(await door.verbs.run(door.verbs.find('probe', 'open')!, caller, {}), { text: 'Ana 3' })
    assert.equal(heard, 6)
    await assert.rejects(door.verbs.run(door.verbs.find('probe', 'closed')!, caller, {}), { code: 'unknown-verb', message: 'não há o verbo probe closed' })
  })
})

describe('the kind person', () => {
  test('only total reach, both halves, read from the record at each question', async () => {
    const home = tempHome()
    try {
      const registry = new BeingRegistry(home, () => {})
      const reach = new Reach()
      teachCore(reach, {
        recordOf: (id) => registry.reachOf(id), deskExists: () => true, ownerOf: () => undefined,
        paneExists: () => true, deskOf: () => undefined, openerOf: () => undefined, paneOwnerOf: () => undefined,
      })
      const is = (id: string, what = 'person'): boolean => reach.sees(id, { kind: 'person', id: what })
      await registry.add('Total', { desks: 'all', house: 'yes' })
      await registry.add('Desks', { desks: 'all' })
      await registry.add('House', { house: 'yes' })
      await registry.add('Alone')
      assert.deepEqual(['being-total', 'being-desks', 'being-house', 'being-alone', 'being-none'].map((id) => is(id)), [true, false, false, false, false])
      assert.equal(is('being-total', 'other'), false)
      await registry.setReach('being-total', { house: 'no' })
      assert.equal(is('being-total'), false)
      await registry.setReach('being-total', { house: 'yes' })
      assert.equal(is('being-total'), true)
      await registry.remove('being-total')
      assert.equal(is('being-total'), false)
    } finally {
      await removeHome(home)
    }
  })
})

describe('the limit of a pane given to a being', () => {
  test('the desk it is in: its owner limits it too, also when the pane was given to another; what changed is told once', () => {
    const [paneOwners, deskOwners]: Record<string, string>[] = [{}, {}]
    const limits = new Limits({
      originOf: (p) => (p === 'born' ? ANA : undefined), paneOwnerOf: (p) => paneOwners![p], deskOwnerOf: (p) => deskOwners![p],
      registered: () => true, isolated: (b) => b !== 'being-total', any: () => true,
    })
    for (const p of ['x', 'chief', 'born']) limits.meet(p)
    deskOwners!.x = BIA
    assert.deepEqual(limits.changes(), [{ paneId: 'x', was: undefined, now: { being: BIA, by: 'desk', owner: BIA } }])
    assert.deepEqual(limits.changes(), [])
    paneOwners!.x = 'free'
    assert.deepEqual(limits.of('x'), { being: BIA, by: 'desk', owner: BIA }, 'the owner of the desk may take it back')
    paneOwners!.x = ANA
    assert.deepEqual(limits.of('x'), { being: ANA, by: 'pane', owner: ANA })
    delete paneOwners!.x
    Object.assign(deskOwners!, { x: 'chief', chief: 'chief' })
    assert.equal(limits.of('x'), undefined, 'the desk of a pane with no limit, which sits in it')
    paneOwners!.chief = BIA
    assert.deepEqual(limits.of('x'), { being: BIA, by: 'desk', owner: 'chief' })
    deskOwners!.born = BIA
    assert.deepEqual(limits.of('born'), { being: ANA })
    deskOwners!.x = 'being-total'
    assert.equal(limits.of('x'), undefined)
    assert.deepEqual(limits.changes().map((c) => [c.paneId, c.now]), [['x', undefined], ['chief', { being: BIA, by: 'pane', owner: BIA }]])
  })

  test('what a limited pane opens comes from the being that limits it, whoever the opener was born of', () => {
    const by = (slotId?: string) => ({ kind: 'agent', ext: 'cli', ...(slotId ? { slotId } : {}) }) as const
    const metaOf = (id: string) => (id === 'of-total' ? { creator: by('being-total') } : {}) as never
    assert.deepEqual(bornOf(by('of-total'), metaOf), { ofBeing: 'being-total' })
    assert.deepEqual(bornOf(by('of-total'), metaOf, () => ANA), { ofBeing: ANA })
    assert.deepEqual(bornOf(by('plain'), metaOf, () => ANA), { ofBeing: ANA })
    assert.deepEqual([bornOf(by('plain'), metaOf), bornOf(by(BIA), metaOf, () => ANA), bornOf(by(), metaOf, () => ANA)], [{}, {}, {}])
  })

  test('its origin first, then its owners up; it ends with the ownership', async () => {
    const home = tempHome()
    const door = new DoorHost({ log: () => {}, beings: true })
    const owners: Record<string, string> = {}
    const metas = new Map<string, object>([
      ['plain', {}], ['below', {}], ['deep', {}],
      ['of-ana', { creator: { kind: 'agent', ext: 'for-agents', slotId: ANA } }],
      ['of-total', { creator: { kind: 'agent', ext: 'for-agents', slotId: 'being-total' } }],
      ['shell', { agent: 'shell', creator: { kind: 'agent', ext: 'cli', slotId: 'plain' } }],
      ['hers', { agent: 'shell', creator: { kind: 'person' } }],
      ...Array.from({ length: 20 }, (_, i): [string, object] => [`far${i}`, {}]),
    ].map(([slotId, m]) => [slotId as string, { slotId, agent: 'claude', ...(m as object) }]))
    try {
      door.attach({ home, stateOf: () => undefined, list: () => [], meta: (id: string) => metas.get(id), broadcast: () => {}, broadcastState: () => {} } as unknown as SlotPort)
      let asked = 0
      const agents = { commands: () => [], lastUsed: () => undefined, opened: () => {}, mayOpen: () => true, ownerOf: () => undefined, paneOwnerOf: (p: string) => { asked++; return owners[p] } }
      door.apiFor('probe', new DisposableStore()).desks.useAgentDesks(agents)
      const { registry } = door.beings!
      await registry.ready
      owners.plain = ANA
      assert.equal(door.isolatedIn('plain'), undefined)
      assert.equal(asked, 0, 'with no being registered, no owner is asked about')
      delete owners.plain
      for (const name of ['Ana', 'Bia']) await registry.add(name)
      await registry.add('Total', { desks: 'all', house: 'yes' })
      const limits = (...ids: string[]) => ids.map((id) => door.isolatedIn(id))

      assert.deepEqual(limits('plain', 'of-total', 'of-ana', 'shell', 'hers'), [undefined, undefined, ANA, undefined, undefined])
      Object.assign(owners, { plain: ANA, below: 'plain', deep: 'below', 'of-total': ANA, 'of-ana': BIA })
      assert.deepEqual(limits('plain', 'below', 'deep', 'of-total', 'shell', 'hers'), [ANA, ANA, ANA, ANA, ANA, undefined])
      assert.equal(door.isolatedIn('of-ana'), ANA, 'the origin stands')
      assert.deepEqual([door.sees(ANA, 'pane', 'deep'), door.sees(BIA, 'pane', 'deep')], [true, false], 'a pane is in the sight it runs in')
      owners.plain = 'being-total'
      assert.deepEqual(limits('plain', 'below', 'shell'), [undefined, undefined, undefined])
      owners.plain = 'deep'
      assert.deepEqual(limits('plain', 'below', 'deep'), [undefined, undefined, undefined], 'a loop has no being')
      owners.plain = ANA
      await registry.setReach(ANA, { desks: 'all', house: 'yes' })
      assert.deepEqual(limits('plain', 'below'), [undefined, undefined])
      await registry.setReach(ANA, { desks: 'own', house: 'no' })
      assert.deepEqual(limits('plain', 'below'), [ANA, ANA])
      await registry.remove(ANA)
      assert.deepEqual(limits('plain', 'of-ana'), [undefined, ANA], 'what was given to it is the person\'s; what came from it is not')

      for (let i = 0; i < 19; i++) owners[`far${i}`] = `far${i + 1}`
      const nobody = door.isolatedIn('far0')
      assert.ok(nobody !== undefined && door.isolated(nobody) && !door.sees(nobody, 'pane', 'far19'), 'too far up to tell: it reaches nothing')
    } finally {
      await door.closing()
      await removeHome(home)
    }
  })
})
