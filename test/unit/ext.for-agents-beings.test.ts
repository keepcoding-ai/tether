// Tether for agents, a being as owner: the extension's own `wire` over a real DoorHost (its registry of beings, its reach, its
// delivery) and a fake slot port. The app's half of the bridge is played by the test: it hears `create-agent-desk`, `rename-desk`
// and `close-desk`, changes the desk map and answers `hibernated`, as renderer/sleep.ts does.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { terminalConductor } from '../../extensions/conductor-terminal/conductor.ts'
import { conductorRegistry } from '../../extensions/for-agents/conductor-api.ts'
import { wire, type ForAgentsDaemon } from '../../extensions/for-agents/daemon.ts'
import { markBeing as markInRooms } from '../../extensions/channels/daemon/beings.ts'
import { markBeing, ownerName } from '../../extensions/for-agents/daemon/owner.ts'
import { beingIdentity, beingName, shareBeings } from '../../extensions/for-agents/renderer/owner-name.ts'
import type { Frozen, LastAct, Ownership } from '../../extensions/for-agents/rules.ts'
import { CLOSE_DESK_EVENT, CREATE_AGENT_DESK_EVENT, HIBERNATED_REQUEST, HIBERNATE_EVENT, MOVE_PANE_EVENT, RENAME_DESK_EVENT, SUSPEND_EVENT, type CreateAgentDeskEvent, type RenameDeskEvent } from '../../extensions/for-agents/sleep-names.ts'
import { ASK_ANSWER_REQUEST } from '../../app/shared/ask-rules.ts'
import { ASK_OWNER } from '../../src/daemon/ask.ts'
import { beingCaller } from '../../src/daemon/beings/caller.ts'
import { originOf } from '../../src/daemon/beings/origin.ts'
import { beingEndpointPath, type BeingEvent } from '../../src/daemon/beings/server.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotCreateInput, SlotPort } from '../../src/daemon/door/port.ts'
import type { VerbCaller, VerbResult } from '../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { appSideOn, beingInApp } from './being-call.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

interface DeskAnswer { desk: { id: string; name: string } }
const deskOf = (r: VerbResult): DeskAnswer['desk'] => { assert.equal(r.isError, undefined, r.text); return (r.data as DeskAnswer).desk }
const paneOf = (r: VerbResult): string => { assert.equal(r.isError, undefined, r.text); return (r.data as { pane: string }).pane }
const codeOf = (r: VerbResult): unknown => (r.data as { error?: string } | undefined)?.error

async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) { if (ok()) return; await sleep(10) }
  assert.fail(`não aconteceu: ${what}`)
}

describe('for-agents: a being owns desks and opens panes in them', () => {
  let home: string
  let door: DoorHost
  let forAgents: ForAgentsDaemon
  let own: DisposableStore
  let map: DeskMap
  let mapSeq: number
  let ana: VerbCaller
  let bia: VerbCaller
  let created: CreateAgentDeskEvent[]
  const metas = new Map<string, SlotMeta>()
  const live = new Map<string, Partial<SlotState>>()
  let pushed: { to: string; event: BeingEvent }[]
  let typed: string[]
  let screen: string
  let forgot: string[]

  const stateOf = (slotId: string): SlotState | undefined => {
    const meta = metas.get(slotId)
    if (!meta) return undefined
    const state = { slotId, kind: meta.agent, name: meta.name, cwd: meta.cwd, status: 'running', ...(meta.held ? { held: meta.held } : {}), ...live.get(slotId) } as SlotState
    door.decorate(meta, state)
    return state
  }
  const setMap = async (next: DeskMap): Promise<void> => {
    map = next
    await door.desks.handleMap({ t: 'desk-map', id: ++mapSeq, map }, { client: 'app' })
    await door.objects.handleDeskMap(map)
  }
  const addSlot = async (slotId: string, kind: string, desk: string, extra: Partial<SlotMeta> = {}): Promise<void> => {
    metas.set(slotId, { slotId, agent: kind, cwd: home, name: slotId, ...extra } as SlotMeta)
    await setMap({ ...map, desks: map.desks.map((d) => (d.id === desk ? { ...d, panes: [...d.panes, { id: slotId, type: 'terminal' }] } : d)) })
  }

  /** The app's half of the bridge: the answer first, the map a moment later, as the layout's save does. */
  const app = (name: string, payload: unknown): void => {
    const { ask } = payload as { ask: string }
    const answer = (a: object): void => { void door.requestHandler('ext-request')!({ t: 'ext-request', id: 1, ext: 'for-agents', name: HIBERNATED_REQUEST, args: { ask, ...a } }, { client: 'app' }) }
    if (name === CREATE_AGENT_DESK_EVENT) {
      const ev = payload as CreateAgentDeskEvent
      created.push(ev)
      const id = `m${created.length}`
      queueMicrotask(() => answer({ state: 'created', desk: id }))
      setTimeout(() => { void setMap({ ...map, desks: [...map.desks, { id, name: ev.name ?? `Mesa de ${ev.agentName}`, kind: 'queue', agent: true, panes: [] }] }) }, 5)
    } else if (name === RENAME_DESK_EVENT) {
      const ev = payload as RenameDeskEvent
      void setMap({ ...map, desks: map.desks.map((d) => (d.id === ev.desk ? { ...d, name: ev.name } : d)) }).then(() => answer({ state: 'renamed' }))
    } else if (name === CLOSE_DESK_EVENT) {
      const { desk } = payload as { desk: string }
      void setMap({ ...map, desks: map.desks.filter((d) => d.id !== desk) }).then(() => answer({ state: 'closed' }))
    } else if (name === HIBERNATE_EVENT) answer({ state: 'asleep' })
    else if (name === SUSPEND_EVENT) answer({ state: 'suspended' })
    else if (name === MOVE_PANE_EVENT) answer({ state: 'moved' })
  }

  const run = (caller: VerbCaller, ns: string, verb: string, args: Record<string, unknown> = {}): Promise<VerbResult> =>
    door.verbs.run(door.verbs.find(ns, verb)!, caller, args) as Promise<VerbResult>
  const register = async (name: string): Promise<VerbCaller> => {
    const { being } = await door.beings!.registry.add(name)
    return beingCaller({ id: being.id, name: being.name })
  }
  const ownerOf = (deskId: string): Ownership | undefined => forAgents.store.deskOwnership(deskId)
  const toldTo = (caller: VerbCaller): BeingEvent[] => pushed.filter((p) => p.to === caller.slotId).map((p) => p.event)
  const turn = (slotId: string, change: Partial<SlotState>): void => { live.set(slotId, change); door.stateChanged(stateOf(slotId)!) }

  beforeEach(async () => {
    home = tempHome()
    metas.clear(); live.clear()
    created = []; pushed = []; typed = []; screen = ''; forgot = []; mapSeq = 0
    map = { desks: [], drawer: [] }
    own = new DisposableStore()
    door = new DoorHost({ log: () => {}, ask: true, beings: true })
    let n = 0
    door.attach({
      home, stateOf,
      list: () => [...metas.keys()].map((id) => stateOf(id)!),
      meta: (id: string) => metas.get(id),
      actingBeing: (id: string) => { const being = originOf(metas.get(id)); return being !== undefined && door.isolated(being) === false ? being : undefined },
      saveMeta: async () => {},
      isAlive: (id: string) => metas.has(id),
      paintedAt: () => 0,
      readScreen: () => ({ data: screen, cols: 80, rows: 24, start: 0, end: 0, reset: false }),
      write: (id: string, data: string) => { typed.push(`${id} ${door.commanderOf(id) ?? '-'} ${data}`) },
      forget: async (id: string) => { forgot.push(id) }, seen: () => {}, signal: () => {},
      broadcastState: (id: string) => { const s = stateOf(id); if (s) door.stateChanged(s) },
      broadcast: (ev: { t?: string; ext?: string; name?: string; payload?: unknown }) => { if (ev.ext === 'for-agents' && ev.name) app(ev.name, ev.payload) },
      create: async (input: SlotCreateInput) => {
        const id = `g${++n}`
        const { paneRequest, ...meta } = input.meta ?? {}
        await addSlot(id, input.kind, paneRequest!.deskId, { ...meta, cwd: input.cwd, name: input.name ?? id } as Partial<SlotMeta>)
        return stateOf(id)!
      },
    } as unknown as SlotPort)
    const { server, registry } = door.beings!
    await registry.ready
    const push = server.push.bind(server)
    server.push = (to, event) => { pushed.push({ to, event }); return push(to, event) }
    const api = {
      ...door.apiFor('for-agents', own),
      id: 'for-agents', home, log: () => {},
      agents: { get: (kind: string) => (kind === 'claude' ? {} : undefined), nameOf: (id: string) => id },
      profiles: { get: () => undefined, list: () => [], defaultFor: () => undefined },
      settings: { get: () => undefined },
      extensions: { isActive: () => false },
      io: { tryReadText: async () => undefined },
      context: { get: () => undefined, onDidChange: () => own.add({ dispose() {} }) },
      onSlot: () => ({ dispose() {} }),
      onStarted: (l: () => void) => { l(); return { dispose() {} } },
    } as unknown as TetherDaemon
    const wired = wire(api)
    forAgents = wired.forAgents
    for (const d of wired.disposables) own.add(d)
    await setMap({ desks: [{ id: 'p1', name: 'Pessoa', kind: 'queue', panes: [] }], drawer: [], onScreen: 'p1' })
    own.add(conductorRegistry.register(terminalConductor))
    ana = await register('Ana')
    bia = await register('Bia')
  })
  afterEach(async () => {
    own.dispose()
    await door.closing()
    await door.desks.flush()
    await door.objects.flush()
    await removeHome(home)
  })

  test('two desks made together: each its own, owned at once, with the name given; neither is told as a desk received', async () => {
    const [one, two] = (await Promise.all([run(ana, 'desks', 'create', { name: 'Obra' }), run(ana, 'desks', 'create')])).map(deskOf)
    assert.notEqual(one!.id, two!.id)
    assert.deepEqual([one!.name, two!.name].sort(), ['Mesa de Ana', 'Obra'])
    for (const d of [one!, two!]) {
      const o = ownerOf(d.id)
      assert.deepEqual([o?.owner, o?.givenBy], [ana.slotId, ana.slotId])
    }
    await sleep(60)
    assert.deepEqual(toldTo(ana), [])
  })

  test('the name shown of a being that owns is the one it has now: given by the person before any verb, over a mark that says the id, and after it changes', async () => {
    const id = ana.slotId
    const { objects } = door.apiFor('for-agents', own)
    const shown = (): string | undefined => beingName({ objects } as unknown as Parameters<typeof beingName>[0], id)
    const call = (name: string): Promise<boolean> => door.beings!.registry.setIdentity(id, { type: 'soul', id: 'aninha', name }, () => false)
    const give = (since: string): Promise<void> => objects.set('desk', 'p1', 'owner', { owner: id, since, givenBy: 'user' })
    await call('Aninha')
    await give('T1')
    await until('the mark has its name', () => shown() === 'Aninha')
    await objects.set('pane', id, 'being', { name: id })
    assert.equal(shown(), undefined, 'the id is not a name')
    await give('T2')
    await until('the old mark is put right', () => shown() === 'Aninha')
    await call('Ana Maria')
    await until('the mark follows the new name', () => shown() === 'Ana Maria')
    assert.equal(ownerName(door.apiFor('for-agents', own), id), 'Ana Maria')
  })

  test('every registered being has its mark, whoever it owns: one that declares nothing is a soul, one that declares agent is an agent, and its end takes the mark', async () => {
    const { objects, users } = door.apiFor('for-agents', own)
    const { slotId: id } = await register('Eva')
    const mark = (): unknown => objects.get('pane', id, 'being')
    await until('the new being is marked', () => mark() !== undefined)
    assert.deepEqual(mark(), { name: 'Eva', type: 'soul' })
    assert.deepEqual(users.get(id), { identity: { type: 'soul', id, name: 'Eva' }, seat: id })
    await door.beings!.registry.setIdentity(id, { type: 'agent', id: 'eva', name: 'Eva' }, () => false)
    await until('the declared type is kept', () => (mark() as { type?: string }).type === 'agent')
    assert.equal(users.get(id)?.identity.type, 'agent')
    await door.beings!.registry.remove(id)
    await until('its end takes the mark', () => mark() === undefined)
  })

  test('the mark has the type the being declares: an old one gains it, a new identity renews it, an equal one writes nothing, and the mark of the rooms is another', async () => {
    const id = ana.slotId
    const api = door.apiFor('for-agents', own)
    const rooms = door.apiFor('channels', own)
    const declare = (type: 'soul' | 'agent', name: string): Promise<boolean> => door.beings!.registry.setIdentity(id, { type, id: 'aninha', name }, () => false)
    const mark = (): unknown => api.objects.get('pane', id, 'being')
    await declare('soul', 'Aninha')
    await api.objects.set('pane', id, 'being', { name: 'Aninha' })
    let writes = 0
    own.add(api.objects.onDidChange((e) => { if (e.key === 'being') writes++ }))
    await markBeing(api, id)
    await markBeing(api, id)
    assert.deepEqual(mark(), { name: 'Aninha', type: 'soul' })
    assert.equal(writes, 1)
    await markInRooms(rooms, id, 'Aninha')
    assert.deepEqual(mark(), { name: 'Aninha', type: 'soul' })
    await declare('agent', 'Aninha')
    await until('the mark follows the new type', () => (mark() as { type?: string }).type === 'agent')
    assert.deepEqual(rooms.objects.get('pane', id, 'being'), { name: 'Aninha' })

    const shared = shareBeings({ objects: api.objects } as unknown as Parameters<typeof shareBeings>[0])
    assert.deepEqual(beingIdentity(id), { name: 'Aninha', type: 'agent' })
    for (const d of shared) d.dispose()
    assert.equal(beingIdentity(id), undefined)
  })

  test('for-agents.give by a being, as a command of the app: given as the person gives, signed and told in its name; her own gesture says her; a call that is over gives nothing', async () => {
    const app = appSideOn(door, 7)
    const caio = await beingInApp(door, app, 'Caio')
    const give = (kind: string, id: string, to: string, call?: string) => app.request({ t: 'ext-request', ext: 'for-agents', name: 'give', args: { kind, id, to }, ...(call !== undefined ? { call } : {}) })
    await addSlot('pp1', 'shell', 'p1')
    const { call } = await caio.run((c) => give('desk', 'p1', ana.slotId, c))
    assert.deepEqual([ownerOf('p1')?.owner, ownerOf('p1')?.givenBy], [ana.slotId, caio.id])
    await until('the desk is told', () => toldTo(ana).length > 0)
    assert.match(toldTo(ana)[0]!.body ?? '', /, por Caio/)
    await caio.run((c) => give('pane', 'pp1', bia.slotId, c))
    assert.equal(forAgents.store.paneFacts('pp1').owner?.givenBy, caio.id)
    await until('the pane is told', () => toldTo(bia).length > 0)
    assert.match(toldTo(bia)[0]!.body ?? '', /^você recebeu a guia .*, por Caio/)

    for (const lost of [call, 'inventado']) await assert.rejects(give('pane', 'pp1', ana.slotId, lost), { code: 'door-denied' })
    await assert.rejects(give('pane', 'pp1', ana.slotId), /um agente/, 'the person gives by her own gesture')
    await assert.rejects(caio.run((c) => give('pane', 'pp1', 'nope', c)), /não há agente vivo/)
    assert.equal(forAgents.store.paneFacts('pp1').owner?.owner, bia.slotId)
    // The person's gesture: the app's own write.
    await app.request({ t: 'object-set', ext: 'for-agents', kind: 'pane', objectId: 'pp1', key: 'owner', value: { owner: ana.slotId, since: 'T', givenBy: 'user' } })
    assert.deepEqual([forAgents.store.paneFacts('pp1').owner?.owner, forAgents.store.paneFacts('pp1').owner?.givenBy], [ana.slotId, 'user'])
    await until('her gift is told', () => toldTo(ana).length > 1)
    assert.equal(/, por /.test(toldTo(ana).at(-1)!.body ?? ''), false)
  })

  test('a box a being opened: what the person confirms after the `waiting` is signed by the being, and the same call is refused once it settled', async () => {
    const app = appSideOn(door, 8)
    const caio = await beingInApp(door, app, 'Caio')
    await addSlot('pp1', 'shell', 'p1')
    const box = await caio.opensBox()
    const give = () => app.request({ t: 'ext-request', ext: 'for-agents', name: 'give', args: { kind: 'pane', id: 'pp1', to: bia.slotId }, call: box.call })
    await give()
    assert.equal(forAgents.store.paneFacts('pp1').owner?.givenBy, caio.id)
    await box.settle()
    await assert.rejects(give(), { code: 'door-denied' })
    const other = appSideOn(door, 9)
    const again = await caio.opensBox()
    await assert.rejects(other.request({ t: 'ext-request', ext: 'for-agents', name: 'give', args: { kind: 'pane', id: 'pp1', to: bia.slotId }, call: again.call }), { code: 'door-denied' })
  })

  test('take, keep, return, pause, resume and revoke by a being, as commands of the app: signed by it; refused to one that lost the person\'s reach', async () => {
    const app = appSideOn(door, 7)
    const caio = await beingInApp(door, app, 'Caio')
    const act = (what: string, over: object = {}) => caio.run((call) => app.request({ t: 'ext-request', ext: 'for-agents', name: 'gesture', args: { do: what, kind: 'pane', id: 'pp1', ...over }, call }))
    const facts = () => forAgents.store.paneFacts('pp1')
    const frozen = () => new Map(door.objects.apiFor('for-agents', new DisposableStore()).entries<Frozen>('pane', 'frozen')).get(bia.slotId)
    await addSlot('pp1', 'shell', 'p1')
    await forAgents.store.givePane('pp1', bia.slotId)
    await act('take')
    assert.deepEqual([facts().hand?.why, facts().hand?.author], ['taken', caio.id])
    await act('keep')
    assert.deepEqual([facts().hand?.keep, facts().hand?.author], [true, caio.id])
    await act('return')
    assert.equal(facts().hand, undefined)
    await act('pause')
    assert.deepEqual([facts().hand?.why, facts().hand?.author], ['paused', caio.id])
    await act('resume')
    assert.equal(facts().hand, undefined)
    await act('pause', { id: bia.slotId, all: true })
    assert.equal(frozen()?.author, caio.id)
    await act('resume', { id: bia.slotId, all: true })
    assert.equal(frozen(), undefined)
    await act('revoke')
    assert.equal(facts().owner, undefined)
    await until('the owner is told who took it', () => toldTo(bia).some((n) => /, por Caio/.test(n.body ?? '')))
    await assert.rejects(act('explode'), /pede do, kind e id/)

    await forAgents.store.take({ pane: 'pp1' }, 'taken')
    assert.equal(facts().hand?.author, undefined, 'the person\'s own hand names nobody')
    await door.beings!.registry.setReach(caio.id, { desks: 'own', house: 'yes' })
    for (const what of ['take', 'keep', 'return', 'revoke', 'resume']) await assert.rejects(act(what), /só a pessoa/, what)
    assert.equal(facts().hand?.why, 'taken')
  })

  test('rename and close act on its own desk only', async () => {
    const d = deskOf(await run(ana, 'desks', 'create', { name: 'Obra' }))
    assert.equal(codeOf(await run(bia, 'desks', 'rename', { desk: d.id, name: 'x' })), 'unknown-desk')
    assert.equal(codeOf(await run(bia, 'desks', 'close', { desk: d.id })), 'unknown-desk')
    assert.equal(deskOf(await run(ana, 'desks', 'rename', { desk: 'Obra', name: 'Casa' })).name, 'Casa')
    assert.equal(map.desks.find((x) => x.id === d.id)?.name, 'Casa')
    const r = await run(ana, 'desks', 'close', { desk: d.id })
    assert.equal(r.isError, undefined, r.text)
    assert.equal(map.desks.some((x) => x.id === d.id), false)
  })

  test('open with no desk: the first is made (one for calls together), the only one is used, several are listed, `from` decides', async () => {
    const open = (args: Record<string, unknown> = {}): Promise<VerbResult> => run(ana, 'agents', 'open', { kind: 'shell', ...args })
    const at = (pane: string): string | undefined => map.desks.find((d) => d.panes.some((p) => p.id === pane))?.id

    assert.equal(codeOf(await open()), 'bad-request', 'no folder known')
    assert.equal(created.length, 0, 'nothing made with no folder')
    const [a, b] = (await Promise.all([open({ cwd: home }), open({ cwd: home })])).map(paneOf)
    assert.equal(created.length, 1)
    assert.deepEqual([at(a!), at(b!)], ['m1', 'm1'])
    assert.equal(ownerOf('m1')?.owner, ana.slotId)

    // The folder is the desk's habit now (kept in the background).
    let habit: string | undefined
    for (let i = 0; i < 300 && !habit; i++) { habit = (await door.desks.habitsOf('m1')).desk.folders[0]; if (!habit) await sleep(10) }
    const only = paneOf(await open())
    assert.deepEqual([at(only), metas.get(only)?.cwd], ['m1', habit])

    const second = deskOf(await run(ana, 'desks', 'create', { name: 'Obra' }))
    const several = await open({ cwd: home })
    assert.equal(codeOf(several), 'which-desk')
    assert.deepEqual((several.data as { desks: unknown }).desks, [{ id: 'm1', name: 'Mesa de Ana' }, second])
    assert.match(several.text, /m1 \(Mesa de Ana\), m2 \(Obra\)/)

    const named = paneOf(await open({ cwd: home, desk: 'Obra' }))
    assert.equal(at(named), 'm2')
    assert.equal(at(paneOf(await open({ cwd: home, from: named }))), 'm2')
    assert.equal(at(paneOf(await open({ cwd: home, from: a }))), 'm1')
  })

  test('its pane ends the turn: one "terminou" to the being, nothing to the person', async () => {
    const pane = paneOf(await run(ana, 'agents', 'open', { kind: 'claude', cwd: home, name: 'obreira' }))
    await forAgents.idle()
    assert.equal(metas.get(pane)?.attentionTo, ana.slotId)
    turn(pane, { turn: 'busy', busySince: '2026-12-25T10:00:00.000Z' })
    const done = { attention: 'done', idleSince: '2026-12-25T10:00:09.000Z' } as Partial<SlotState>
    turn(pane, done)
    turn(pane, done)
    await until('the notice', () => toldTo(ana).length > 0)
    await sleep(80)
    const told = toldTo(ana)
    assert.equal(told.length, 1)
    assert.match(told[0]!.body ?? '', new RegExp(`^terminou · guia ${pane} · mesa Mesa de Ana`))
    assert.deepEqual(toldTo(bia), [])
    const s = stateOf(pane)!
    assert.deepEqual([s.attention, s.attentionFor], [undefined, { slotId: ana.slotId, value: 'done' }])
  })

  test('the "terminou" says the pane and the tool that opens it: called as it is, on the route of the being, it answers the last answer', async () => {
    const pane = paneOf(await run(ana, 'agents', 'open', { kind: 'claude', cwd: home }))
    await forAgents.idle()
    screen = 'Os testes passaram.\r\n'
    turn(pane, { turn: 'busy', busySince: '2026-12-25T10:00:00.000Z' })
    turn(pane, { attention: 'done', idleSince: '2026-12-25T10:00:09.000Z' })
    await until('the notice', () => toldTo(ana).length > 0)
    const event = toldTo(ana)[0]!
    assert.deepEqual(event.target, { kind: 'pane', id: pane })
    assert.ok(event.open, 'how to open it')

    await door.beings!.server.start()
    const { url } = JSON.parse(readFileSync(beingEndpointPath(home), 'utf8')) as { url: string }
    const key = readFileSync(join(home, 'beings', 'keys', `${ana.slotId}.key`), 'utf8').trim()
    let session: string | undefined
    const post = async (id: number, method: string, params: object): Promise<any> => {
      const r = await fetch(`${url}/mcp/${ana.slotId}`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${key}`, ...(session ? { 'mcp-session-id': session } : {}) } })
      session ??= r.headers.get('mcp-session-id') ?? undefined
      return r.json()
    }
    await post(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} })
    const { result } = await post(2, 'tools/call', { name: event.open.tool, arguments: event.open.args })
    assert.equal(result?.isError, undefined, JSON.stringify(result))
    assert.match(result.content[0].text, /Os testes passaram\./)
  })

  test('every other thing a being is told of names it; a verb not offered to beings, or a thing it lost, has no `open`', async () => {
    const pane = paneOf(await run(ana, 'agents', 'open', { kind: 'shell', cwd: home }))
    const last = async (n: number): Promise<BeingEvent> => { await until(`event ${n}`, () => toldTo(ana).length >= n); return toldTo(ana)[n - 1]! }
    await forAgents.store.take({ pane }, 'taken')
    const hand = await last(1)
    assert.deepEqual([hand.target, hand.open], [{ kind: 'pane', id: pane }, { tool: 'run', args: { id: 'agents.read-screen', input: { guia: pane } } }])
    await forAgents.store.giveDesk('p1', ana.slotId)
    const desk = await last(2)
    assert.deepEqual([desk.target, desk.open], [{ kind: 'desk', id: 'p1' }, { tool: 'run', args: { id: 'agents.list', input: { desk: 'p1' } } }])
    assert.equal((await run(ana, 'agents', 'list', desk.open!.args.input as Record<string, unknown>)).isError, undefined)
    await forAgents.store.revokeDesk('p1')
    const lost = await last(3)
    assert.deepEqual([lost.target, lost.open], [{ kind: 'desk', id: 'p1' }, undefined])
    const { deliver } = door.apiFor('probe', own).delivery
    const from = { name: 'tether', id: 'tether', role: 'system' } as const
    await deliver(ana.slotId, { kind: 'notice', from, body: 'x', about: { kind: 'issue', id: 'i_1', open: { ns: 'nada', verb: 'read', args: {} } } })
    assert.deepEqual([(await last(4)).target, (await last(4)).open], [{ kind: 'issue', id: 'i_1' }, undefined])
  })

  test("another being: the first's pane and desk answer as what does not exist, also by the exact id", async () => {
    const pane = paneOf(await run(ana, 'agents', 'open', { kind: 'shell', cwd: home }))
    await addSlot('pp1', 'shell', 'p1')
    const said = async (ns: string, verb: string, id: string, args: Record<string, unknown>): Promise<string> => {
      const r = await run(bia, ns, verb, args)
      assert.equal(r.isError, true, `${verb} ${id}: ${r.text}`)
      return `${String(codeOf(r))} ${r.text.replaceAll(id, '<id>')}`
    }
    for (const [verb, extra] of [['read-screen', {}], ['type', { text: 'x' }], ['close', {}], ['suspend', {}], ['move', { desk: 'm1' }], ['context', {}]] as const) {
      const none = await said('agents', verb, 'nope', { guia: 'nope', ...extra })
      for (const id of [pane, 'pp1']) assert.equal(await said('agents', verb, id, { guia: id, ...extra }), none, `${verb} ${id}`)
    }
    const other = (id: string): Promise<string> => said('agents', 'open', id, { kind: 'shell', cwd: home, desk: id })
    assert.equal(await other('m1'), await other('nope'))
    assert.equal(await said('agents', 'hibernate', 'm1', { desk: 'm1' }), await said('agents', 'hibernate', 'nope', { desk: 'nope' }))
    const list = JSON.stringify(await run(bia, 'agents', 'list'))
    assert.equal(list.includes(`"${pane}"`) || list.includes('"m1"') || list.includes('pp1'), false, list)
    // `from` naming another's pane is no way in: Bia, who has none, gets a desk of her own.
    const mine = paneOf(await run(bia, 'agents', 'open', { kind: 'shell', cwd: home, from: pane }))
    assert.deepEqual([map.desks.find((d) => d.panes.some((p) => p.id === mine))?.id, ownerOf('m2')?.owner], ['m2', bia.slotId])
  })

  test('every verb of the extension and of the person is offered to beings; the ones about the own pane ask for a pane', async () => {
    const ours = (list: readonly { verb: { ns: string; name: string } }[]): string[] => list.map((v) => `${v.verb.ns} ${v.verb.name}`).sort()
    assert.deepEqual(ours(door.verbs.list('mcp', 'being')), ours(door.verbs.list('mcp')))
    for (const [verb, args] of [['context', {}], ['compact', {}], ['command', { text: '/status' }]] as const) {
      const r = await run(ana, 'agents', verb, args)
      assert.equal(codeOf(r), 'bad-request', `${verb}: ${r.text}`)
    }
  })

  test('person ask by a being: the answer the person gives reaches it', async () => {
    const asked = await run(ana, 'person', 'ask', { title: 'Sigo?', actions: [{ id: 'yes', label: 'Sim' }] })
    assert.equal(asked.isError, undefined, asked.text)
    const { id } = asked.data as { id: string }
    await door.requestHandler('ext-request')!({ t: 'ext-request', id: 1, ext: ASK_OWNER, name: ASK_ANSWER_REQUEST, args: { id, outcome: 'answered', actionId: 'yes' } }, { client: 'app' })
    await until('the answer', () => toldTo(ana).length > 0)
    assert.equal(toldTo(ana).length, 1)
    assert.match(toldTo(ana)[0]!.body ?? '', new RegExp(`${id}.*answered: action yes`))
  })

  /** What the being is told of a pane or a desk, with its id taken out: the same words as for one that does not exist. */
  const told = async (caller: VerbCaller, ns: string, verb: string, id: string, args: Record<string, unknown>): Promise<string> => {
    const r = await run(caller, ns, verb, args)
    return `${r.isError ? String(codeOf(r)) : 'ok'} ${r.text.replaceAll(id, '<id>')}`
  }
  interface Listed { desks: { id: string; owner: { id: string; name: string } | null; panes: { id: string; relation: string; owner: unknown }[] }[]; panes: { id: string }[]; total: { desks: number; panes: number }; next?: number }
  const listed = async (caller: VerbCaller, args: Record<string, unknown> = {}): Promise<Listed> => {
    const r = await run(caller, 'agents', 'list', args)
    assert.equal(r.isError, undefined, r.text)
    return r.data as Listed
  }

  test('the reach the person gives: every desk listed, read and commanded; the isolated one finds nothing outside its own, before and after; taken back, felt at the next call', async () => {
    const { registry } = door.beings!
    const hers = paneOf(await run(bia, 'agents', 'open', { kind: 'shell', cwd: home, name: 'da-bia' }))
    await addSlot('pp1', 'shell', 'p1')
    await addSlot('pp2', 'claude', 'p1')
    await forAgents.idle()
    const biaDesk = ownerOf('m1')!
    const isolated = async (who: VerbCaller, ids: readonly string[], desks: readonly string[]): Promise<void> => {
      for (const id of ids) {
        for (const [verb, extra] of [['read-screen', {}], ['type', { text: 'x' }], ['send', { text: 'x' }], ['close', {}], ['context', {}], ['give', { to: 'pp2' }]] as const) {
          const none = await told(who, 'agents', verb, 'nope', { guia: 'nope', ...extra })
          assert.match(none, /^(?!ok)/)
          assert.equal(await told(who, 'agents', verb, id, { guia: id, ...extra }), none, `${verb} ${id}`)
        }
      }
      for (const id of desks) {
        assert.equal(await told(who, 'desks', 'rename', id, { desk: id, name: 'x' }), await told(who, 'desks', 'rename', 'nope', { desk: 'nope', name: 'x' }))
        assert.equal(await told(who, 'agents', 'open', id, { kind: 'shell', cwd: home, desk: id }), await told(who, 'agents', 'open', 'nope', { kind: 'shell', cwd: home, desk: 'nope' }))
      }
      const list = JSON.stringify(await run(who, 'agents', 'list'))
      for (const id of [...ids, ...desks]) assert.equal(list.includes(`"${id}"`), false, list)
    }
    const sees = (who: VerbCaller, kind: string, id: string): boolean => door.reach.sees(who.slotId, { kind, id })
    await isolated(ana, [hers, 'pp1', 'pp2'], ['m1', 'p1'])
    await isolated(bia, ['pp1', 'pp2'], ['p1'])
    assert.deepEqual([sees(ana, 'house', 'house'), sees(ana, 'desks', 'all')], [false, false])

    await registry.setReach(ana.slotId, { desks: 'all' })
    assert.deepEqual([sees(ana, 'desk', 'p1'), sees(ana, 'desk', 'nope'), sees(ana, 'pane', 'pp1'), sees(ana, 'pane', 'nope'), sees(ana, 'house', 'house')], [true, false, true, false, false])
    const all = await listed(ana)
    assert.deepEqual(all.desks.map((d) => [d.id, d.owner?.name ?? null, d.panes.map((p) => [p.id, p.relation])]), [['p1', null, [['pp1', 'command'], ['pp2', 'command']]], ['m1', 'Bia', [[hers, 'command']]]])
    assert.deepEqual([all.total, all.next], [{ desks: 2, panes: 3 }, undefined])
    const first = await listed(ana, { limit: 2 })
    const second = await listed(ana, { limit: 2, from: first.next })
    const third = await listed(ana, { limit: 2, from: second.next })
    assert.deepEqual([first, second, third].map((p) => p.desks.map((d) => [d.id, d.panes.map((x) => x.id)])), [[['p1', ['pp1']]], [['p1', ['pp2']], ['m1', []]], [['m1', [hers]]]])
    assert.equal(third.next, undefined)

    for (const id of [hers, 'pp1']) {
      assert.match(await told(ana, 'agents', 'read-screen', id, { guia: id }), /^ok /)
      assert.match(await told(ana, 'agents', 'type', id, { guia: id, text: 'oi' }), /^ok /)
    }
    // The desk's owner is who the core hears of on its pane; on the person's, the one that types.
    assert.deepEqual([...new Set(typed.map((t) => t.split(' ').slice(0, 2).join(' ')))], [`${hers} ${bia.slotId}`, `pp1 ${ana.slotId}`])
    assert.equal(door.commanderOf('pp1'), undefined, 'only while it types')
    assert.equal(deskOf(await run(ana, 'desks', 'rename', { desk: 'm1', name: 'Obra' })).name, 'Obra')
    assert.match(await told(ana, 'agents', 'close', hers, { guia: hers }), /^ok /)
    assert.deepEqual(forgot, [hers])
    assert.deepEqual(ownerOf('m1'), biaDesk, 'acting made it the owner of nothing')
    assert.equal(ownerOf('p1'), undefined)
    await isolated(bia, ['pp1', 'pp2'], ['p1'])

    // The notice of a pane still goes to its owner; what it opened in a desk of the person tells it.
    const work = paneOf(await run(bia, 'agents', 'open', { kind: 'claude', cwd: home }))
    const mine = paneOf(await run(ana, 'agents', 'open', { kind: 'claude', cwd: home, desk: 'p1' }))
    await forAgents.idle()
    assert.deepEqual([metas.get(work)?.attentionTo, metas.get(mine)?.attentionTo], [bia.slotId, ana.slotId])
    for (const p of [work, mine]) {
      turn(p, { turn: 'busy', busySince: '2026-12-25T10:00:00.000Z' })
      turn(p, { attention: 'done', idleSince: '2026-12-25T10:00:09.000Z' })
    }
    await until('both notices', () => toldTo(ana).length > 0 && toldTo(bia).length > 0)
    await sleep(60)
    assert.deepEqual([toldTo(ana), toldTo(bia)].map((l) => l.map((e) => /guia (\S+)/.exec(e.body ?? '')?.[1])), [[mine], [work]])

    await registry.setReach(ana.slotId, { desks: 'own' })
    await isolated(ana, [work, 'pp1', 'pp2'], ['m1', 'p1'])
    await registry.setReach(ana.slotId, { house: 'yes' })
    assert.deepEqual([sees(ana, 'house', 'house'), sees(ana, 'house', 'x'), sees(bia, 'house', 'house'), sees(ana, 'desk', 'p1')], [true, false, false, false])
  })

  test('a pane in the hand of the person, or where she is typing, is with her for a being that reaches every desk too', async () => {
    await door.beings!.registry.setReach(ana.slotId, { desks: 'all' })
    const hers = paneOf(await run(bia, 'agents', 'open', { kind: 'shell', cwd: home }))
    await addSlot('pp1', 'shell', 'p1')
    await forAgents.store.take({ pane: hers }, 'taken')
    door.input('pp1', 'rasc', 'user')
    for (const id of [hers, 'pp1']) assert.equal(codeOf(await run(ana, 'agents', 'type', { guia: id, text: 'x' })), 'with-user', id)
    assert.deepEqual(typed, [])
  })

  test('send to an agent of the person with no way inside: typed at once when it is free, refused and not left in a queue when it is not', async () => {
    await door.beings!.registry.setReach(ana.slotId, { desks: 'all' })
    await addSlot('pp1', 'claude', 'p1')
    live.set('pp1', { turn: 'busy' })
    assert.equal(codeOf(await run(ana, 'agents', 'send', { guia: 'pp1', text: 'oi' })), 'busy')
    assert.deepEqual([typed, door.apiFor('for-agents', own).delivery.pending('pp1')], [[], []])
    live.delete('pp1')
    const r = await run(ana, 'agents', 'send', { guia: 'pp1', text: 'oi' })
    assert.deepEqual([r.isError, (r.data as { state: string }).state], [undefined, 'typed'], r.text)
    assert.match(typed.join(''), /oi/)
  })

  const TOTAL = { desks: 'all', house: 'yes' } as const
  const lastOf = (pane: string): LastAct | undefined => door.apiFor('for-agents', own).objects.get<LastAct>('pane', pane, 'last')

  test('total reach: commands a pane of the person and one of another being, also in her hand or turned off, in its own name and without owning it', async () => {
    const { registry } = door.beings!
    const hers = paneOf(await run(bia, 'agents', 'open', { kind: 'claude', cwd: home, name: 'da-bia' }))
    await addSlot('pp1', 'shell', 'p1')
    await addSlot('pp2', 'claude', 'p1')
    await forAgents.idle()
    await forAgents.store.take({ pane: hers }, 'taken')
    await forAgents.store.take({ pane: 'pp1' }, 'taken')
    await door.apiFor('for-agents', own).objects.set('desk', 'p1', 'inventory', { type: false, 'open-close': false })

    await registry.setReach(ana.slotId, { desks: 'all' })
    assert.equal(codeOf(await run(ana, 'agents', 'type', { guia: hers, text: 'x' })), 'with-user', 'every desk is not yet the power of the person')
    assert.equal(codeOf(await run(ana, 'agents', 'type', { guia: 'pp2', text: 'x' })), 'off')
    assert.equal(codeOf(await run(ana, 'agents', 'revoke', { desk: 'm1' })), 'not-owner')
    assert.equal(codeOf(await run(ana, 'agents', 'give-desk', { to: 'pp2', desk: 'p1' })), 'not-owner')

    await registry.setReach(ana.slotId, TOTAL)
    const before = ownerOf('m1')
    for (const id of [hers, 'pp1']) {
      for (const [verb, extra] of [['type', { text: 'oi' }], ['keys', { keys: ['enter'] }], ['send', { text: 'vai' }], ['hibernate', {}]] as const) {
        const r = await run(ana, 'agents', verb, { guia: id, ...extra })
        assert.equal(r.isError, undefined, `${verb} ${id}: ${r.text}`)
        assert.deepEqual([lastOf(id)?.by, lastOf(id)?.verb], [ana.slotId, verb])
      }
    }
    assert.deepEqual([...new Set(typed.map((t) => t.split(' ').slice(0, 2).join(' ')))], [`${hers} ${ana.slotId}`, `pp1 ${ana.slotId}`])
    assert.match(typed.filter((t) => t.startsWith(hers)).join(''), /Ana[\s\S]*vai/, 'the message says who sent it')
    for (const [verb, args] of [['move', { guia: 'pp1', desk: 'm1' }], ['restart', { guia: hers }], ['open', { kind: 'shell', cwd: home, desk: 'p1' }]] as const) {
      const r = await run(ana, 'agents', verb, args)
      assert.notEqual(codeOf(r), 'with-user', r.text)
      assert.notEqual(codeOf(r), 'off', r.text)
      assert.notEqual(codeOf(r), 'not-commanded', r.text)
    }
    assert.deepEqual([ownerOf('m1'), ownerOf('p1')], [before, undefined])
    assert.deepEqual([hers, 'pp1'].map((id) => forAgents.store.paneFacts(id).owner), [undefined, undefined])
    assert.deepEqual([hers, 'pp1'].map((id) => forAgents.store.paneFacts(id).hand?.why), ['taken', 'taken'], 'her hand stays marked')
    const seen = (await listed(ana)).desks.flatMap((d) => d.panes).find((p) => p.id === hers) as { hand?: string; owner?: { id: string } } | undefined
    assert.deepEqual([seen?.hand, seen?.owner?.id], ['taken', bia.slotId])
    assert.equal(codeOf(await run(bia, 'agents', 'type', { guia: hers, text: 'x' })), 'with-user', 'the owner still waits for her')
  })

  test('total reach: gives, takes back and passes on any pane and desk, to an agent or a being; those it touches are told its name', async () => {
    await door.beings!.registry.setReach(ana.slotId, TOTAL)
    await addSlot('pp1', 'shell', 'p1')
    await addSlot('ag', 'claude', 'p1')
    const done = async (verb: string, args: Record<string, unknown>): Promise<VerbResult> => { const r = await run(ana, 'agents', verb, args); assert.equal(r.isError, undefined, `${verb}: ${r.text}`); return r }
    const paneOwner = (): Ownership | undefined => forAgents.store.paneFacts('pp1').owner

    await done('give', { guia: 'pp1', to: bia.slotId })
    assert.deepEqual([paneOwner()?.owner, paneOwner()?.givenBy], [bia.slotId, ana.slotId])
    await done('give', { guia: 'pp1', to: 'ag' })
    assert.deepEqual([paneOwner()?.owner, paneOwner()?.givenBy], ['ag', ana.slotId])
    assert.match((await done('revoke', { guia: 'pp1' })).text, /de volta à pessoa/)
    assert.equal(paneOwner(), undefined)
    await until('the two notices', () => toldTo(bia).length >= 2)
    assert.deepEqual(toldTo(bia).map((e) => e.body), ['você recebeu a guia pp1, por Ana', 'a guia pp1 foi revogada, por Ana'])

    await done('give-desk', { to: 'ag', desk: 'p1' })
    assert.deepEqual([ownerOf('p1')?.owner, ownerOf('p1')?.givenBy], ['ag', ana.slotId])
    await run(bia, 'agents', 'list') // its mark: from here on it also goes by its name
    await done('give-desk', { to: 'Bia', desk: 'Pessoa' })
    assert.equal(ownerOf('p1')?.owner, bia.slotId)
    await done('revoke', { desk: 'p1' })
    assert.equal(ownerOf('p1'), undefined)
    await until('the desk notices', () => toldTo(bia).length >= 4)
    assert.match(toldTo(bia)[2]!.body ?? '', /^você recebeu a mesa Pessoa \(p1\), por Ana\./)
    assert.equal(toldTo(bia)[3]!.body, 'a mesa Pessoa foi revogada, por Ana')
    await done('give', { guia: 'pp1', to: ana.slotId })
    assert.equal(paneOwner()?.owner, ana.slotId)
  })

  test('total reach: while the person types in a pane nothing is written there, owned or not; what writes nothing goes on', async () => {
    await door.beings!.registry.setReach(ana.slotId, TOTAL)
    const hers = paneOf(await run(bia, 'agents', 'open', { kind: 'shell', cwd: home }))
    await addSlot('pp1', 'shell', 'p1')
    for (const id of [hers, 'pp1']) {
      door.input(id, 'rasc', 'user')
      for (const [verb, extra] of [['type', { text: 'x' }], ['keys', { keys: ['enter'] }], ['send', { text: 'x' }], ['interrupt', {}]] as const) {
        assert.equal(codeOf(await run(ana, 'agents', verb, { guia: id, ...extra })), 'with-user', `${verb} ${id}`)
      }
      assert.equal((await run(ana, 'agents', 'hibernate', { guia: id })).isError, undefined)
    }
    assert.deepEqual(typed, [])
  })

  test('a pane that comes from a being of total reach: the same power, both names on what it does, and the person typing still holds its writes', async () => {
    const { registry } = door.beings!
    const objects = door.apiFor('for-agents', own).objects
    const hers = paneOf(await run(bia, 'agents', 'open', { kind: 'claude', cwd: home, name: 'da-bia' }))
    await addSlot('pp1', 'shell', 'p1')
    await addSlot('ag', 'claude', 'p1', { creator: { kind: 'agent', ext: 'for-agents', slotId: ana.slotId } } as Partial<SlotMeta>)
    await addSlot('deep', 'shell', 'p1', { creator: { kind: 'agent', ext: 'cli', slotId: 'ag' }, ofBeing: ana.slotId } as Partial<SlotMeta>)
    await addSlot('plain', 'claude', 'p1')
    await forAgents.idle()
    await forAgents.store.take({ pane: 'pp1' }, 'taken')
    await objects.set('desk', 'p1', 'inventory', { type: false })
    const as = (slotId: string, proven = true): VerbCaller => ({ slotId, state: stateOf(slotId)!, via: 'mcp', proven })
    const refused = async (slotId: string): Promise<void> => {
      for (const [verb, args] of [['type', { guia: 'pp1', text: 'x' }], ['give', { guia: 'pp1', to: 'plain' }], ['revoke', { desk: 'm1' }], ['give-desk', { to: 'plain', desk: 'p1' }], ['hibernate', { guia: hers }]] as const) {
        assert.equal((await run(as(slotId), 'agents', verb, args)).isError, true, `${slotId} ${verb}`)
      }
    }
    await registry.setReach(ana.slotId, { desks: 'own', house: 'no' })
    for (const id of ['ag', 'deep', 'plain']) await refused(id)
    await registry.setReach(ana.slotId, TOTAL)
    await refused('plain')
    assert.deepEqual([(await run(as('ag', false), 'agents', 'list')).data as { desks: unknown[] }].map((d) => d.desks), [[]], 'unproven: only its own')

    for (const id of ['ag', 'deep']) {
      const done = async (verb: string, args: Record<string, unknown>): Promise<VerbResult> => { const r = await run(as(id), 'agents', verb, args); assert.equal(r.isError, undefined, `${id} ${verb}: ${r.text}`); return r }
      const told = toldTo(bia).length
      await done('type', { guia: 'pp1', text: 'oi' })
      assert.deepEqual([lastOf('pp1')?.by, lastOf('pp1')?.being], [id, ana.slotId])
      await done('give', { guia: 'pp1', to: bia.slotId })
      const given = forAgents.store.paneFacts('pp1').owner
      assert.deepEqual([given?.owner, given?.givenBy, given?.being], [bia.slotId, id, ana.slotId])
      assert.match((await done('revoke', { guia: 'pp1' })).text, /de volta à pessoa/)
      await done('give-desk', { to: bia.slotId, desk: 'p1' })
      assert.deepEqual([ownerOf('p1')?.givenBy, ownerOf('p1')?.being], [id, ana.slotId])
      await done('revoke', { desk: 'p1' })
      await until('the four notices', () => toldTo(bia).length >= told + 4)
      for (const e of toldTo(bia).slice(told, told + 4)) assert.ok(e.body?.includes(`, por Ana, na guia ${id}`), e.body)
      typed.length = 0
      await done('send', { guia: hers, text: 'vai' })
      assert.ok(typed.join('').includes(`Ana, na guia ${id}`), typed.join(''))
    }
    door.input('pp1', 'rasc', 'user')
    typed.length = 0
    assert.equal(codeOf(await run(as('ag'), 'agents', 'type', { guia: 'pp1', text: 'x' })), 'with-user')
    assert.equal((await run(as('ag'), 'agents', 'hibernate', { guia: 'pp1' })).isError, undefined)
    assert.deepEqual(typed, [])
    await registry.setReach(ana.slotId, { desks: 'own', house: 'no' })
    for (const id of ['ag', 'deep']) await refused(id)
  })

  test('the same acts by an isolated being answer as for an invented id, before the total reach and at the first call after it is taken back', async () => {
    const { registry } = door.beings!
    const hers = paneOf(await run(bia, 'agents', 'open', { kind: 'claude', cwd: home }))
    await addSlot('pp1', 'claude', 'p1')
    const same = async (): Promise<void> => {
      for (const [verb, extra] of [['type', { text: 'x' }], ['keys', { keys: ['enter'] }], ['send', { text: 'x' }], ['command', { name: 'clear' }], ['compact', {}], ['interrupt', {}], ['answer', { choice: 'yes' }], ['restart', {}], ['close', {}], ['move', { desk: 'p1' }], ['hibernate', {}], ['wake', {}], ['suspend', {}], ['give', { to: bia.slotId }], ['revoke', {}]] as const) {
        const none = await told(ana, 'agents', verb, 'nope', { guia: 'nope', ...extra })
        assert.match(none, /^(?!ok)/)
        for (const id of [hers, 'pp1']) assert.equal(await told(ana, 'agents', verb, id, { guia: id, ...extra }), none, `${verb} ${id}`)
      }
      for (const [verb, extra] of [['revoke', {}], ['give-desk', { to: bia.slotId }], ['hibernate', {}], ['wake', {}]] as const) {
        const none = await told(ana, 'agents', verb, 'nope', { desk: 'nope', ...extra })
        assert.match(none, /^unknown-desk/)
        for (const id of ['m1', 'p1']) assert.equal(await told(ana, 'agents', verb, id, { desk: id, ...extra }), none, `${verb} ${id}`)
      }
    }
    await same()
    await registry.setReach(ana.slotId, TOTAL)
    assert.equal((await run(ana, 'agents', 'type', { guia: hers, text: 'oi' })).isError, undefined)
    await registry.setReach(ana.slotId, { desks: 'own', house: 'no' })
    const wrote = typed.length
    await same()
    assert.equal(typed.length, wrote)
    assert.equal(ownerOf('m1')?.owner, bia.slotId)
  })

  test('a being that was removed: its open question leaves the person\'s screen', async () => {
    await run(ana, 'person', 'ask', { title: 'Sigo?', actions: [{ id: 'yes', label: 'Sim' }] })
    await run(bia, 'person', 'ask', { title: 'E eu?', actions: [{ id: 'yes', label: 'Sim' }] })
    assert.equal(door.ask!.snapshot().items.length, 2)
    await door.beings!.registry.remove(ana.slotId)
    assert.deepEqual(door.ask!.snapshot().items.map((i) => i.title), ['E eu?'])
  })

  test('a being that was removed: its desk keeps its name as ended and its pane\'s attention is the person\'s again', async () => {
    const pane = paneOf(await run(ana, 'agents', 'open', { kind: 'claude', cwd: home }))
    await forAgents.idle()
    await door.beings!.registry.remove(ana.slotId)
    await until('the end of the owner', () => ownerOf('m1')?.ended !== undefined)
    await until('the route gone', () => metas.get(pane)?.attentionTo === undefined)
    assert.equal(ownerOf('m1')?.ended?.name, 'Ana')
    turn(pane, { attention: 'done', idleSince: '2026-12-25T10:00:09.000Z' })
    await sleep(60)
    assert.deepEqual([stateOf(pane)?.attention, toldTo(ana)], ['done', []])
  })
})
