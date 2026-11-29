// RR5 M-2, the live ceiling on waking (src/daemon/afar-caps.ts): a slot or a process made from afar, stopped, and started
// again by the `remote` client counts against the same live ceiling as its creation, refused `too-many`. Proved here:
// - the Regency's bridge (extensions/regency/daemon.ts): twelve agents made in an hour and stopped, twelve more the next
//   hour, then the first ones woken (`panes.wake`): four pass, the fifth would cross sixteen and is refused; `desks.wake`
//   and `closed.reopen` hold the same ceiling; a slot not made from afar always wakes;
// - a bench tetherd (fake adapter, a tether-procd host in this process; never the person's tether): the pipe `start` of a
//   slot made from afar from `remote` is refused at the ceiling and passes from `app`; a slot of the person's passes;
//   `proc-start` and `proc-restart` of a stopped process made from afar, from `remote`, the same; `cli` is never held;
// - S-4: wakes at once hold their places: four `desks.wake` of 16 panes each, twenty `panes.wake`, three pipe starts and
//   two process starts sent together never pass the ceiling, and every act ended (a failed launch too) gives its place back.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { ActBridge, Creator } from '../../extensions/regency/daemon.ts'
import { EXT_ID } from '../../extensions/regency/manifest.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { AFAR_CAPS, AFAR_HOUR_MS, AFAR_SLOT_EXT, AfarCaps, afarOnTheirWay } from '../../src/daemon/afar-caps.ts'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { setPortalCredential } from '../../src/daemon/handshake.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { folderId } from '../../src/remote/folders.ts'
import { removeHome, uniquePipe, waitUntil } from './daemon.helpers.ts'
import { benchHome } from './remoted.helpers.ts'

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const code = (c: string) => (e: unknown): boolean => (e as { code?: string }).code === c
const remote = { client: 'remote' }

type FakeSlot = { slotId: string; kind: string; cwd: string; status: string; want?: string; createdBy?: { ext: string } }

/** Creator and bridge over the same fake slots: the desk `desk-1` shows a pane for every slot. */
function bench(now: () => number) {
  const slots: FakeSlot[] = []
  const map = () => ({ desks: [{ id: 'desk-1', name: 'Obra', kind: 'queue' as const, panes: slots.filter((s) => s.slotId !== 'closed').map((s) => ({ id: s.slotId, type: 'terminal' })) }], drawer: [] })
  const doorSlots = {
    list: () => slots as never,
    get: (id: string) => slots.find((s) => s.slotId === id) as never,
    userFree: () => true,
    start: async (id: string) => { const s = slots.find((x) => x.slotId === id)!; s.status = 'running'; s.want = 'run'; return s as never },
    create: async () => {
      const s: FakeSlot = { slotId: `s${slots.length + 1}`, kind: 'claude', cwd: 'C:\\p\\obra', status: 'running', want: 'run', createdBy: { ext: 'regency' } }
      slots.push(s)
      return s as never
    },
  }
  const caps = new AfarCaps({ now })
  const creator = new Creator({
    map, slots: doorSlots, caps, engines: async () => ['claude'], profiles: async () => [], defaultFor: () => undefined,
    appFolders: async () => ({ pinned: ['C:\\p\\obra'], recent: [] }), exists: async () => true, caseInsensitive: true,
  })
  const acts = new ActBridge({ map, slots: doorSlots, caps, app: () => ({ live: true, conn: 1 }), emit: () => {}, ackMs: 5 })
  return { slots, creator, acts }
}

describe('the live ceiling on waking, at the Regency (agents and terminals made from afar)', () => {
  const folder = folderId('C:\\p\\obra', true)
  const agent = (device: string) => ({ what: 'agent', engine: 'claude', deskId: 'desk-1', folder, device })
  const stop = (s: FakeSlot): void => { s.status = 'exited'; s.want = 'ended' }

  test('the extension whose slots count is the Regency', () => {
    assert.equal(AFAR_SLOT_EXT, EXT_ID)
  })

  test('twelve made and stopped, twelve more the next hour, the first woken: four pass, the fifth is too-many', async () => {
    let now = 1_000_000
    const b = bench(() => now)
    for (let i = 0; i < 6; i++) { await b.creator.create(agent(A), remote); await b.creator.create(agent(B), remote) }
    assert.equal(b.slots.length, 12)
    for (const s of b.slots) stop(s)
    now += AFAR_HOUR_MS
    for (let i = 0; i < 6; i++) { await b.creator.create(agent(A), remote); await b.creator.create(agent(B), remote) }
    assert.equal(b.slots.filter((s) => s.status === 'running').length, 12)
    const first = b.slots.slice(0, 12)
    for (let i = 0; i < AFAR_CAPS.slots.houseLive - 12; i++)
      assert.deepEqual(await b.acts.act({ act: 'panes.wake', deskId: 'desk-1', paneId: first[i]!.slotId }, remote), { state: 'done' }, `wake #${i + 1}`)
    await assert.rejects(b.acts.act({ act: 'panes.wake', deskId: 'desk-1', paneId: first[4]!.slotId }, remote), code('too-many'), 'past sixteen live')
    assert.equal(first[4]!.status, 'exited', 'nothing started')
    // A slot of the person's (no createdBy from the Regency) wakes whatever the count.
    b.slots.push({ slotId: 'mine', kind: 'claude', cwd: 'C:\\p', status: 'exited', want: 'ended' }, { slotId: 'agent', kind: 'claude', cwd: 'C:\\p', status: 'exited', createdBy: { ext: 'for-agents' } })
    assert.deepEqual(await b.acts.act({ act: 'panes.wake', deskId: 'desk-1', paneId: 'mine' }, remote), { state: 'done' })
    assert.deepEqual(await b.acts.act({ act: 'panes.wake', deskId: 'desk-1', paneId: 'agent' }, remote), { state: 'done' })
    // One stops: there is room for one again.
    stop(b.slots[20]!)
    assert.deepEqual(await b.acts.act({ act: 'panes.wake', deskId: 'desk-1', paneId: first[4]!.slotId }, remote), { state: 'done' })
  })

  test('desks.wake counts every sleeping pane made from afar it wakes; closed.reopen the session it reopens', async () => {
    const b = bench(() => 1)
    const caps = { slots: { perDeviceHour: 100, houseHour: 100, houseLive: 3 } }
    const acts = new ActBridge({ map: () => ({ desks: [{ id: 'desk-1', name: 'Obra', kind: 'queue' as const, panes: b.slots.filter((s) => s.slotId !== 'closed').map((s) => ({ id: s.slotId, type: 'terminal' })) }], drawer: [] }), slots: { list: () => b.slots as never, get: (id: string) => b.slots.find((s) => s.slotId === id) as never, userFree: () => true, start: async () => ({}) as never }, caps: new AfarCaps({ caps }), app: () => ({ live: true, conn: 1 }), emit: () => {}, ackMs: 5 })
    const afar = (slotId: string, status: string, want?: string): FakeSlot => ({ slotId, kind: 'claude', cwd: 'C:\\p', status, ...(want ? { want } : {}), createdBy: { ext: 'regency' } })
    b.slots.push(afar('run1', 'running', 'run'), afar('z1', 'exited', 'asleep'), afar('z2', 'exited', 'asleep'), afar('ended', 'exited', 'ended'))
    // One live, two asleep: waking the desk would make three, the ceiling: it passes tetherd (and waits for the app, here none).
    await assert.rejects(acts.act({ act: 'desks.wake', deskId: 'desk-1' }, remote), code('no-app'))
    b.slots.push(afar('run2', 'running', 'run'))
    await assert.rejects(acts.act({ act: 'desks.wake', deskId: 'desk-1' }, remote), code('too-many'), 'two live, two to wake: four')
    // A sleeping pane of the person's does not count.
    b.slots.find((s) => s.slotId === 'z2')!.createdBy = undefined
    await assert.rejects(acts.act({ act: 'desks.wake', deskId: 'desk-1' }, remote), code('no-app'))
    // closed.reopen of a session made from afar, with the house at its ceiling: too-many; of the person's: passes to the app.
    b.slots.push(afar('run3', 'running', 'run'), afar('closed', 'exited', 'ended'))
    await assert.rejects(acts.act({ act: 'closed.reopen', deskId: 'desk-1', slotId: 'closed' }, remote), code('too-many'))
    b.slots.find((s) => s.slotId === 'closed')!.createdBy = undefined
    await assert.rejects(acts.act({ act: 'closed.reopen', deskId: 'desk-1', slotId: 'closed' }, remote), code('no-app'))
    assert.equal(afarOnTheirWay('slots'), 0, 'every act ended gave its places back')
  })
})

describe('S-4: wakes at once hold their places (the live ceiling is never passed in parallel)', () => {
  const afar = (slotId: string, want = 'asleep'): FakeSlot => ({ slotId, kind: 'claude', cwd: 'C:\\p', status: 'exited', want, createdBy: { ext: 'regency' } })
  /** Four desks of 16 sleeping panes made from afar each; a start that takes a turn before the slot counts as live. */
  function wideBench(fail: Set<string> = new Set()) {
    const slots: FakeSlot[] = []
    const desks = [1, 2, 3, 4].map((d) => {
      const panes = Array.from({ length: 16 }, (_, i) => { const s = afar(`d${d}p${i}`); slots.push(s); return { id: s.slotId, type: 'terminal' } })
      return { id: `desk-${d}`, name: `Mesa ${d}`, kind: 'queue' as const, panes }
    })
    const started: string[] = []
    const acts = new ActBridge({
      map: () => ({ desks, drawer: [] }),
      slots: {
        list: () => slots as never,
        get: (id: string) => slots.find((s) => s.slotId === id) as never,
        userFree: () => true,
        start: async (id: string) => {
          await new Promise((r) => setImmediate(r))
          if (fail.has(id)) throw new Error('the launch failed')
          const s = slots.find((x) => x.slotId === id)!
          s.status = 'running'; s.want = 'run'; started.push(id)
          return s as never
        },
      },
      app: () => ({ live: true, conn: 1 }), emit: () => {}, ackMs: 20,
    })
    return { slots, acts, started }
  }

  test('four desks.wake at once, 16 sleeping panes made from afar each, none live: one passes, three are too-many', async () => {
    const b = wideBench()
    const out = await Promise.allSettled([1, 2, 3, 4].map((d) => b.acts.act({ act: 'desks.wake', deskId: `desk-${d}` }, remote)))
    const codes = out.map((r) => (r.status === 'rejected' ? (r.reason as { code?: string }).code : 'ok'))
    assert.deepEqual(codes.sort(), ['no-app', 'too-many', 'too-many', 'too-many'], 'one reached the app (none here), the rest refused')
    assert.equal(afarOnTheirWay('slots'), 0, 'the places held go back when the act ends')
  })

  test('twenty panes.wake at once: sixteen start, four are too-many; a failed start gives its place back', async () => {
    const b = wideBench(new Set(['d1p0']))
    const ids = b.slots.slice(0, 20).map((s) => s.slotId)
    const out = await Promise.allSettled(ids.map((paneId) => b.acts.act({ act: 'panes.wake', deskId: `desk-${paneId[1]}`, paneId }, remote)))
    const refused = out.filter((r) => r.status === 'rejected' && (r.reason as { code?: string }).code === 'too-many').length
    assert.equal(refused, 4)
    assert.equal(b.started.length, 15, 'sixteen let through, one of them failed to launch')
    assert.equal(afarOnTheirWay('slots'), 0)
    // The place of the failed one is free again: one more wakes, and the next is refused.
    assert.deepEqual(await b.acts.act({ act: 'panes.wake', deskId: 'desk-2', paneId: 'd2p4' }, remote), { state: 'done' })
    await assert.rejects(b.acts.act({ act: 'panes.wake', deskId: 'desk-2', paneId: 'd2p5' }, remote), code('too-many'))
  })
})

describe('the live ceiling on waking, at tetherd (the pipe start of a slot, the start and restart of a process)', () => {
  const home = benchHome('tether-afar-wake-')
  const hostPipe = uniquePipe(home)
  const cred = randomBytes(32)
  const door = new DoorHost({ log: () => {} })
  const own = new DisposableStore()
  let procHost: ProcHost
  let daemon: Daemon
  let remoteC: DaemonClient
  let app: DaemonClient
  let cli: DaemonClient
  const fake: AgentAdapter = {
    name: 'soul',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      return { command: process.execPath, args: [join(home, 'idle.cjs')], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }
  const caps = new AfarCaps({ caps: { slots: { perDeviceHour: 100, houseHour: 100, houseLive: 1 }, procs: { perDeviceHour: 100, houseHour: 100, houseLive: 2 } } })

  before(async () => {
    writeFileSync(join(home, 'idle.cjs'), 'setInterval(() => {}, 1000)')
    procHost = new ProcHost({ home, pipe: hostPipe, store: hostStore })
    await procHost.listen()
    const pipe = uniquePipe(home)
    daemon = await startDaemon({
      home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, adapters: { soul: fake }, door, afarCaps: caps,
      connectProcHost: () => HostClient.open(hostPipe), procHostReconnectMs: 300, log: () => {},
    })
    setPortalCredential(home, cred)
    remoteC = await DaemonClient.open(pipe, 'remote', { home, cred: cred.toString('hex') })
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
  })
  after(async () => {
    own.dispose()
    remoteC?.close(); app?.close(); cli?.close()
    setPortalCredential(home, undefined)
    await daemon?.close()
    await procHost?.close()
    await removeHome(home)
  })

  test('slots: from remote, the second made from afar is too-many; from app it starts; the person\'s own starts from remote', async () => {
    const slots = door.apiFor('regency', own).slots
    const made = [await slots.create({ kind: 'soul', cwd: home, start: false }), await slots.create({ kind: 'soul', cwd: home, start: false }), await slots.create({ kind: 'soul', cwd: home, start: false })]
    const mine = (await cli.request({ t: 'create', kind: 'soul', cwd: home, start: false })).slot!
    assert.deepEqual(made[0]!.createdBy, { ext: 'regency' })
    // Three starts from remote at once (S-4): the ceiling is one, so one starts and two are too-many.
    const out = await Promise.allSettled(made.map((s) => remoteC.request({ t: 'start', slotId: s.slotId })))
    assert.equal(out.filter((r) => r.status === 'fulfilled').length, 1)
    assert.ok(out.every((r) => r.status === 'fulfilled' || (r.reason instanceof DaemonError && r.reason.code === 'too-many')))
    assert.equal(afarOnTheirWay('slots'), 0, 'every start ended gave its place back')
    const left = made.filter((_, i) => out[i]!.status === 'rejected')
    assert.equal(left.some((s) => ['running', 'starting', 'queued'].includes(slots.get(s.slotId)!.status)), false, 'not started')
    await remoteC.request({ t: 'start', slotId: mine.slotId })
    await app.request({ t: 'start', slotId: left[0]!.slotId })
    await waitUntil(() => ['running', 'starting'].includes(slots.get(left[0]!.slotId)!.status), 30_000, 'the app started it')
    for (const s of [...made, mine]) await cli.request({ t: 'stop', slotId: s.slotId })
  })

  test('processes: a stopped one made from afar, started or restarted from remote past the ceiling, is too-many; cli starts it', async () => {
    const idle = { command: process.execPath, args: [join(home, 'idle.cjs')], cwd: home, env: {}, ports: [] }
    const stopped = async (name: string): Promise<void> => {
      await cli.request({ t: 'proc-stop', name })
      for (let i = 0; i < 200; i++) {
        if ((await cli.request({ t: 'proc-info', name })).proc!.status !== 'running') return
        await new Promise((res) => setTimeout(res, 50))
      }
      throw new Error(`${name} did not stop`)
    }
    for (const name of ['p1', 'p2']) { await remoteC.request({ t: 'proc-start', name, recipe: idle, device: A } as never); await stopped(name) }
    await cli.request({ t: 'proc-start', name: 'meu', recipe: { command: process.execPath, args: [join(home, 'idle.cjs')], cwd: home } })
    await stopped('meu')
    await remoteC.request({ t: 'proc-start', name: 'p3', recipe: idle, device: A } as never)
    const refused = (e: unknown): boolean => e instanceof DaemonError && e.code === 'too-many'
    // One live (p3), the ceiling two: p1 and p2 started at once from remote (S-4), one passes, the other is too-many.
    const out = await Promise.allSettled(['p1', 'p2'].map((name) => remoteC.request({ t: 'proc-start', name } as never)))
    assert.equal(out.filter((r) => r.status === 'fulfilled').length, 1)
    assert.ok(out.every((r) => r.status === 'fulfilled' || refused(r.reason)))
    assert.equal(afarOnTheirWay('procs'), 0)
    // From here p1 runs and p2 is stopped, whichever won.
    if (out[1]!.status === 'fulfilled') { await stopped('p2'); await remoteC.request({ t: 'proc-start', name: 'p1' } as never) }
    await assert.rejects(remoteC.request({ t: 'proc-start', name: 'p2' } as never), refused, 'start: two live from afar')
    await assert.rejects(remoteC.request({ t: 'proc-restart', name: 'p2' } as never), refused, 'restart of a stopped one is its start')
    assert.notEqual((await cli.request({ t: 'proc-info', name: 'p2' })).proc!.status, 'running')
    // A running one restarts (it adds nothing); the person's own starts from afar; cli is never held.
    await remoteC.request({ t: 'proc-restart', name: 'p1' } as never)
    await remoteC.request({ t: 'proc-start', name: 'meu' } as never)
    await cli.request({ t: 'proc-start', name: 'p2' })
    for (const name of ['p1', 'p2', 'p3', 'meu']) await cli.request({ t: 'proc-stop', name })
  })
})
