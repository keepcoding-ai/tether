// Who commands on the person's other machine (#84): it goes in a file of each machine and is shown, never obeyed. Two machines
// (synced-machine.ts) with the SAME desk id and the SAME pane ids; the one looked at, B, is a real tetherd with the for-agents extension on
// a test home and pipe, started again half way. What must never happen is asked of everything that decides: `objects`, `effective()`, the
// holds and routes, the owners' feed, the verbs, the deliveries.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { wire, type ForAgentsDaemon } from '../../extensions/for-agents/daemon.ts'
import { deskOwnerFeed } from '../../extensions/for-agents/desk-owners.ts'
import { EXT_ID, manifest } from '../../extensions/for-agents/manifest.ts'
import { ownsDesk } from '../../extensions/for-agents/daemon/ownership.ts'
import type { Inventory, Ownership } from '../../extensions/for-agents/rules.ts'
import { AWAY_EVENT, AWAY_REQUEST, LIMITS, NOTHING_AWAY, ownersDoc, ownersPath, type AwayState } from '../../extensions/for-agents/travel-rules.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { askerRefusal } from '../../src/daemon/asker-guard.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DoorAttention, DoorSlots } from '../../src/daemon/door/types.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { DeskMap, ObjectKind } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'
import { machine, type Machine } from './synced-machine.ts'

const T = '2026-12-20T10:00:00.000Z'
const own = (owner: string, since = T): Ownership => ({ owner, since, givenBy: 'user' })
const ECHO = "if (process.stdin.isTTY) process.stdin.setRawMode(true)\nprocess.stdin.on('data', (d) => process.stdout.write('IN:' + JSON.stringify(d.toString()) + '\\r\\n'))\nprocess.stdout.write('READY\\r\\n')\nsetInterval(() => {}, 1000)"

function fakeAdapter(home: string): AgentAdapter {
  return {
    name: 'soul',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'NODE_TEST_CONTEXT') env[k] = v
      return { command: process.execPath, args: [join(home, 'echo.cjs')], cwd: input.resume?.cwd ?? input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }
}

/** What the other machine says, by the very rules of its own tetherd. */
interface There { name?: string; desk: string; owner: string; off?: Inventory; panes?: Record<string, Ownership>; paneOff?: Record<string, Inventory>; label?: string; since?: string; members?: string[] }
const docOf = (o: There): Record<string, unknown> => ownersDoc({
  desks: [{ id: 'desk-3', name: o.desk, kind: 'queue', panes: (o.members ?? []).map((id) => ({ id })) }],
  deskOwner: () => own(o.owner, o.since), deskInventory: () => o.off, paneOwners: Object.entries(o.panes ?? {}), paneInventory: (id) => o.paneOff?.[id],
  nameOf: () => o.name ?? 'Knot', label: o.label,
})

describe('the owners of the other machine, in a real tetherd', () => {
  let home: string
  let a: Machine
  let c: Machine
  let m: Machine
  let setting: Record<string, unknown> = { extensions: { sync: { travel: true } } }
  const heardSetting = new Set<() => void>()
  const say = (travel: boolean): void => { setting = { extensions: { sync: { travel } } }; for (const l of [...heardSetting]) l() }
  let daemon: Daemon
  let door: DoorHost
  let rec: Recorder
  let app: DaemonClient
  let fa: ForAgentsDaemon
  let slots: DoorSlots
  let attention: DoorAttention
  let probe: DisposableStore
  const logs: string[] = []
  const verbs = new Set<string>()
  /** Everything the extension delivers to anyone. */
  const delivered: string[] = []
  /** The files this machine writes in what is synced. */
  const writes: string[] = []
  let events = 0
  let K: string, p1: string, p2: string

  async function boot(): Promise<void> {
    const synced = m.restart()
    const entry: ExtensionEntry<TetherDaemon> = {
      manifest,
      activate: (api) => {
        const w = wire(Object.create(api, {
          synced: { value: { ...synced, write: (...x: Parameters<typeof synced.write>) => { writes.push(x[0]); return synced.write(...x) } } },
          verbs: { value: { ...api.verbs, register: (v: Parameters<typeof api.verbs.register>[0]) => { verbs.add(`${v.ns}.${v.name}`); return api.verbs.register(v) } } },
          delivery: { value: new Proxy(api.delivery, { get: (t, k) => { const v = Reflect.get(t, k) as unknown; return k === 'deliver' ? (...x: Parameters<typeof t.deliver>) => { delivered.push(x[0]); return t.deliver(...x) } : typeof v === 'function' ? v.bind(t) : v } }) },
        }) as TetherDaemon)
        fa = w.forAgents
        return w.disposables
      },
    }
    door = new DoorHost({ log: (x) => logs.push(x), beings: true })
    const host = new DaemonExtensionHost({ home, log: (x) => logs.push(x), door, extensions: [entry], settings: { get: () => setting, onDidChange: (l) => { heardSetting.add(l); return { dispose: () => { heardSetting.delete(l) } } } } })
    host.activate()
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { soul: fakeAdapter(home) }, door, transformPlan: host.transformPlan, onSlot: host.emitSlot, log: (x) => logs.push(x) })
    await door.releaseInactive(host.activated)
    host.emitStarted()
    rec = await Recorder.connect(daemon.pipe)
    app = await DaemonClient.open(daemon.pipe, 'app', { home })
    app.on('ext-event', (e: { ext: string; name: string }) => { if (e.ext === EXT_ID && e.name === AWAY_EVENT) events++ })
    probe = new DisposableStore()
    const api = door.apiFor('probe', probe)
    slots = api.slots
    attention = api.attention
  }
  async function shut(): Promise<void> {
    probe.dispose()
    app.close()
    rec.close()
    await daemon.close().catch(() => {})
    await door.mcp.close()
    heardSetting.clear()
  }

  before(async () => {
    home = tempHome()
    a = machine('a'); c = machine('c'); m = machine('b')
    writeFileSync(join(home, 'echo.cjs'), ECHO)
    await boot()
    const make = async (name: string): Promise<string> => {
      const id = (await slots.create({ kind: 'soul', cwd: home, name })).slotId
      await waitUntil(() => slots.readScreen(id).data.includes('READY'), 30_000, `READY in ${name}`)
      return id
    }
    K = await make('Knot'); p1 = await make('p1'); p2 = await make('p2')
    await sendMap([p1])
  })
  after(async () => { await shut(); await removeHome(home) })

  const mapOf = (panes: string[], name = 'Site'): DeskMap => ({ desks: [{ id: 'desk-3', name, kind: 'queue', panes: panes.map((id) => ({ id, type: 'terminal' })) }], drawer: [p2, K].map((id) => ({ id, type: 'terminal' })) })
  async function sendMap(panes: string[], name?: string): Promise<void> { await rec.client.request({ t: 'desk-map', map: mapOf(panes, name) }); await quiet() }
  const appSet = async (kind: ObjectKind, objectId: string, key: string, value?: unknown): Promise<void> => {
    await rec.client.request({ t: 'object-set', ext: EXT_ID, kind, objectId, key, ...(value === undefined ? {} : { value }) })
    await quiet()
  }
  const quiet = async (): Promise<void> => { await fa.idle(); await sleep(120); await fa.idle() }
  const away = async (client = app): Promise<AwayState> => (await client.request({ t: 'ext-request', ext: EXT_ID, name: AWAY_REQUEST, args: {} })).result as AwayState
  const shown = (what: string, cond: (s: AwayState) => boolean): Promise<AwayState> => (async () => { for (let i = 0; i < 100; i++) { const s = await away(); if (cond(s)) return s; await sleep(50) } throw new Error(`never shown: ${what}`) })()
  const arrive = async (from: Machine, doc: unknown): Promise<void> => { await from.synced.write(ownersPath(from.id), typeof doc === 'string' ? doc : JSON.stringify(doc)); await m.arrive(from) }
  const objects = (): unknown => door.objects.snapshot(EXT_ID)

  /** Everything that decides who commands says: the person. */
  function personCommands(when: string): void {
    assert.deepEqual(objects(), { desk: {}, pane: {} }, `${when}: nothing in objects`)
    for (const id of [K, p1, p2]) {
      assert.deepEqual(fa.store.effectiveOf(id), { hand: 'user' }, `${when}: effective()`)
      assert.equal(slots.get(id)?.held, undefined, `${when}: no hold`)
      assert.equal(attention.routeOf(id), undefined, `${when}: no route`)
      assert.equal(fa.store.mayGive(K, id), false)
    }
    assert.equal(ownsDesk(fa.store, K, 'desk-3'), false, `${when}: ownsDesk`)
    assert.deepEqual([fa.store.ownedDesks(), fa.store.ownedPanes()], [[], []], `${when}: ownedDesks`)
    assert.deepEqual(deskOwnerFeed.all(), [], `${when}: the feed the channels read`)
    assert.deepEqual(delivered, [], `${when}: the owner from outside is told nothing`)
  }

  test('the same desk and the same panes there, commanded by an agent whose pane is here too: the person still commands, also after a restart', async () => {
    personCommands('before it arrives')
    assert.equal((await away()).desks.length, 0)
    await arrive(a, docOf({ desk: 'Site', owner: K, off: { 'open-close': false }, panes: { [p2]: own(K) }, members: [p1] }))
    const s = await shown('the desk and the pane', (x) => x.desks.length === 1 && x.panes.length === 1)
    assert.deepEqual(s.desks, [{ name: 'Site', owner: { id: K, name: 'Knot' }, since: T, off: ['open-close'], panes: [] }])
    assert.deepEqual(s.panes, [{ id: p2, owner: { id: K, name: 'Knot' }, since: T, off: [] }])
    assert.equal(events > 0, true, 'the app was told')
    await quiet()
    personCommands('after it arrives')
    assert.equal(slots.readScreen(K).data.includes('IN:'), false, 'nothing typed in its pane')

    await shut()
    await boot()
    await shown('the desk again', (x) => x.desks.length === 1)
    personCommands('after tetherd started again')
    await sendMap([p1])
    personCommands('after the app said its desks again')
    await arrive(a, docOf({ desk: 'Site', owner: K, off: { type: false }, members: [p1] }))
    await shown('the change', (x) => x.desks[0]?.off[0] === 'type')
    personCommands('after another arrival')
    assert.deepEqual(writes, [], 'and this machine had nothing of its own to say')
  })

  test('only the person\'s app is answered', async () => {
    for (const kind of ['cli', 'test'] as const) {
      const other = await DaemonClient.open(daemon.pipe, kind, { home })
      try { assert.deepEqual(await away(other), NOTHING_AWAY, kind) } finally { other.close() }
    }
  })

  test('no verb of an agent and no command names what is elsewhere', () => {
    assert.equal(verbs.has('agents.give'), true, 'the verbs were seen')
    assert.deepEqual([...verbs].filter((v) => /away|elsewhere|travel|donos/.test(v)), [])
    assert.equal(/away|donos/.test(JSON.stringify(manifest.contributes?.commands)), false)
  })

  test('this machine writes its own file alone, when what it says changed and only then', async () => {
    const mine = ownersPath('b')
    await appSet('desk', 'desk-3', 'owner', own(K))
    assert.deepEqual(writes.splice(0), [mine])
    const read = async (): Promise<Record<string, any>> => JSON.parse(await m.synced.readText(mine))
    assert.deepEqual(await read(), { v: 1, mesas: [{ nome: 'Site', dono: { id: K, nome: 'Knot' }, desde: T, desligado: [], guias: [] }], guias: [] })
    // The hand, the map with the same desk, a pane that moves in, a new title of the agent: nothing to say.
    await appSet('desk', 'desk-3', 'hand', { with: 'user', why: 'taken', by: 'gesture', since: T })
    await appSet('desk', 'desk-3', 'hand')
    await sendMap([p1, K])
    await rec.client.request({ t: 'rename-slot', slotId: K, name: 'Knot, agora com outro título' })
    await sendMap([p1])
    assert.deepEqual(writes.splice(0), [])
    await appSet('desk', 'desk-3', 'inventory', { 'open-close': false, send: true })
    await appSet('pane', p1, 'inventory', { type: false, keys: true })
    await appSet('pane', p2, 'owner', own(p1))
    assert.deepEqual(writes.splice(0), [mine, mine, mine])
    const doc = await read()
    assert.deepEqual([doc.mesas[0].desligado, doc.mesas[0].guias, doc.guias], [['open-close'], [{ id: p1, desligado: ['type'] }], [{ id: p2, dono: { id: p1, nome: 'p1' }, desde: T, desligado: [] }]], 'only the "no" goes')
    await sendMap([p1], 'Loja')
    assert.equal((await read()).mesas[0].nome, 'Loja')
    await sendMap([p1])
    writes.length = 0
    // What another machine wrote over it is not what this one says.
    const twin = machine('a2')
    await twin.synced.write(mine, '{"v":1,"mesas":[],"guias":[]}')
    await m.arrive(twin)
    await quiet()
    assert.deepEqual(writes.splice(0), [mine])
    assert.equal((await read()).mesas.length, 1)
  })

  test('with the setting off nothing is written nor shown; on again, both', async () => {
    say(false)
    await quiet()
    assert.deepEqual(await away(), NOTHING_AWAY)
    writes.length = 0
    await appSet('pane', p2, 'owner')
    await arrive(a, docOf({ desk: 'Outra', owner: K }))
    await quiet()
    assert.deepEqual([writes.splice(0), await away()], [[], NOTHING_AWAY])
    say(true)
    await shown('what came meanwhile', (s) => s.desks.some((d) => d.name === 'Outra'))
    await quiet()
    assert.deepEqual(writes.splice(0), [ownersPath('b')])
  })

  test('hostile files: nothing of them is believed, the good one is still shown, tetherd lives', async () => {
    const doc = docOf({ desk: 'Boa', owner: K })
    await arrive(a, doc)
    await shown('the good one', (s) => s.desks.some((d) => d.name === 'Boa'))
    const before = objects()
    const bad: unknown[] = ['{', '[]', 'null', '"x"', '{"v":2,"mesas":[{"nome":"Boa"}]}', '{"v":1,"mesas":{"length":9},"guias":7}', `{"v":1,"x":${'['.repeat(50_000)}${']'.repeat(50_000)}}`,
      { v: 1, mesas: [{ nome: 'Boa', dono: { id: '../../x', nome: 'x' } }, { nome: 'Boa', dono: 'K' }, null, 3], guias: [{ id: '__proto__ x', dono: { id: K } }] }, ' '.repeat(LIMITS.file + 1)]
    for (const x of bad) {
      await arrive(c, x)
      await quiet()
      assert.deepEqual((await away()).desks.map((d) => [d.name, d.owner.id]), [['Boa', K]], String(x).slice(0, 40))
    }
    assert.deepEqual(objects(), before)
    assert.equal(({} as Record<string, unknown>).owner, undefined)
  })

  test('a being that owns: it goes by its id and name alone, and a pass its own act asks says everybody\'s things, not only what it sees', async () => {
    const { being } = await door.beings!.registry.add('Kai')
    assert.equal(door.isolated(being.id), true)
    await appSet('pane', p2, 'owner', own(K))
    await rec.client.request({ t: 'desk-map', map: { ...mapOf([p1], 'Loja'), desks: [...mapOf([p1], 'Loja').desks, { id: 'desk-9', name: 'De Kai', kind: 'queue', agent: true, panes: [] }] } })
    await door.objects.set(EXT_ID, 'pane', being.id, 'being', { name: 'Kai' })
    await fa.store.bornDesk('desk-9', being.id)
    await quiet()
    await door.within(being.id, () => {
      assert.equal(slots.get(p2), undefined, 'out of its sight')
      return door.objects.set(EXT_ID, 'desk', 'desk-9', 'inventory', { type: false })
    })
    await quiet()
    const doc = JSON.parse(await m.synced.readText(ownersPath('b')))
    assert.deepEqual(doc.mesas.map((x: { nome: string; dono: unknown }) => [x.nome, x.dono]), [['De Kai', { id: being.id, nome: 'Kai' }], ['Loja', { id: K, nome: 'Knot, agora com outro título' }]])
    assert.deepEqual(doc.guias.map((x: { id: string }) => x.id), [p2])
    assert.deepEqual(doc.mesas[0].desligado, ['type'], 'the pass is the one its act asked')
  })

  test('a being of the other machine, registered here too: shown, and it reaches and commands nothing', async () => {
    const { being } = await door.beings!.registry.add('Lia')
    const before = objects()
    const told = delivered.length
    await arrive(a, docOf({ desk: 'Loja', owner: being.id, name: 'Lia', panes: { [p1]: own(being.id) } }))
    const s = await shown('the being', (x) => x.desks.some((d) => d.owner.id === being.id))
    assert.deepEqual([s.desks.find((d) => d.name === 'Loja')?.owner, s.panes.find((p) => p.id === p1)?.owner], [{ id: being.id, name: 'Lia' }, { id: being.id, name: 'Lia' }])
    await quiet()
    assert.deepEqual([objects(), delivered.length], [before, told])
    assert.equal(ownsDesk(fa.store, being.id, 'desk-3'), false)
    assert.equal(door.within(being.id, () => slots.get(p1)), undefined, 'the pane is still out of its sight')
  })

  test('a pane that comes from an isolated being asks no extension anything', () => {
    const msg = { t: 'ext-request', ext: EXT_ID, name: AWAY_REQUEST }
    assert.equal(askerRefusal({ who: 'agent', slotId: K }, msg, () => 'ok', true), 'person-only')
  })
})

test('nothing that decides or acts knows of the file: only the wiring, and the screen', () => {
  const root = join(import.meta.dirname, '..', '..', 'extensions')
  const may = new Set([
    'for-agents/daemon.ts', 'for-agents/daemon/travel-wire.ts', 'for-agents/daemon/travel.ts', 'for-agents/renderer.ts',
    ...['away-feed', 'away-rules', 'gestures', 'inventory-pad', 'inventory-rules', 'menus'].map((f) => `for-agents/renderer/${f}.ts`),
  ])
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).map((f) => f.replaceAll('\\', '/')).filter((f) => f.endsWith('.ts'))
  const knows = (f: string): boolean => {
    const from = [...readFileSync(join(root, f), 'utf8').matchAll(/from '(\.[^']+)'/g)].map((x) => posix.join(posix.dirname(f), x[1]!))
    return from.some((x) => /^for-agents\/(travel-rules|daemon\/travel(-wire)?|renderer\/away-(feed|rules))\.ts$/.test(x))
  }
  assert.equal(knows('for-agents/daemon/travel.ts'), true)
  assert.deepEqual(files.filter((f) => knows(f) && !may.has(f)), [])
})
