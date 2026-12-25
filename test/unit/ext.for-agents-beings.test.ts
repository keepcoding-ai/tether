// Tether for agents, a being as owner: the extension's own `wire` over a real DoorHost (its registry of beings, its reach, its
// delivery) and a fake slot port. The app's half of the bridge is played by the test: it hears `create-agent-desk`, `rename-desk`
// and `close-desk`, changes the desk map and answers `hibernated`, as renderer/sleep.ts does.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { wire, type ForAgentsDaemon } from '../../extensions/for-agents/daemon.ts'
import type { Ownership } from '../../extensions/for-agents/rules.ts'
import { CLOSE_DESK_EVENT, CREATE_AGENT_DESK_EVENT, HIBERNATED_REQUEST, RENAME_DESK_EVENT, type CreateAgentDeskEvent, type RenameDeskEvent } from '../../extensions/for-agents/sleep-names.ts'
import { ASK_ANSWER_REQUEST } from '../../app/shared/ask-rules.ts'
import { ASK_OWNER } from '../../src/daemon/ask.ts'
import { beingCaller } from '../../src/daemon/beings/caller.ts'
import type { BeingEvent } from '../../src/daemon/beings/server.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotCreateInput, SlotPort } from '../../src/daemon/door/port.ts'
import type { VerbCaller, VerbResult } from '../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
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
    }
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
    created = []; pushed = []; mapSeq = 0
    map = { desks: [], drawer: [] }
    own = new DisposableStore()
    door = new DoorHost({ log: () => {}, ask: true, beings: true })
    let n = 0
    door.attach({
      home, stateOf,
      list: () => [...metas.keys()].map((id) => stateOf(id)!),
      meta: (id: string) => metas.get(id),
      saveMeta: async () => {},
      isAlive: (id: string) => metas.has(id),
      paintedAt: () => 0,
      readScreen: () => ({ data: '', cols: 80, rows: 24, start: 0, end: 0, reset: false }),
      write: () => {}, seen: () => {}, signal: () => {},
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
