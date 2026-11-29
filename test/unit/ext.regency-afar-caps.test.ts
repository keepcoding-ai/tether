// RR5 M-2: the ceilings on what a device creates from afar, kept by tetherd (src/daemon/afar-caps.ts). Proved here:
// - AfarCaps: per device and per hour, per house and per hour, and the live ceiling the caller counts; the hour slides;
// - tetherd's Creator ("+ Novo" › agent or terminal): 40 creations in a row from one device create six, the rest are
//   `too-many` before anything is created; another device has its own six up to the house's twelve; the slots made from
//   afar that run (or will, `want: run`) hold the live ceiling across restarts (they are counted from the slots' own meta);
// - desks (`desks.create` through the Regency's bridge) and channels (`channels create` from `remote`): twelve an hour for
//   the house and 32 standing; past either `too-many`; the hour slides; a desk or a channel gone gives its place back; a
//   creation the app refused takes the hour but no place; the person on the machine (`app`) is never counted.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { ActBridge, Creator, type CreateDeps } from '../../extensions/regency/daemon.ts'
import { AFAR_CAPS, AFAR_HOUR_MS, AfarCaps, afarDevice, AfarMade } from '../../src/daemon/afar-caps.ts'
import { APP_ACT_EVENT } from '../../src/remote/app-acts.ts'
import { CREATE_REFUSALS, parseCreateSlot } from '../../src/remote/create.ts'
import { TALK_REFUSALS } from '../../src/remote/talk.ts'
import { folderId } from '../../src/remote/folders.ts'
import { RES_STATUS } from '../../src/remote/index.ts'

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const C = 'c'.repeat(32)
const code = (c: string) => (e: unknown): boolean => (e as { code?: string }).code === c

describe('AfarCaps', () => {
  test('six an hour per device, twelve an hour for the house, the live ceiling first; the hour slides', () => {
    let now = 1_000_000
    const caps = new AfarCaps({ now: () => now })
    for (let i = 0; i < 6; i++) assert.equal(caps.take('slots', A, 0), true, `A #${i + 1}`)
    assert.equal(caps.take('slots', A, 0), false, 'the seventh of one device')
    for (let i = 0; i < 6; i++) assert.equal(caps.take('slots', B, 0), true, `B #${i + 1}`)
    assert.equal(caps.take('slots', C, 0), false, 'the house took twelve this hour')
    assert.equal(caps.take('procs', C, 0), true, 'processes are counted apart')
    now += AFAR_HOUR_MS
    assert.equal(caps.take('slots', A, 0), true, 'an hour later')
    assert.equal(caps.take('slots', C, AFAR_CAPS.slots.houseLive), false, 'the live ceiling, whatever the hour')
    assert.equal(caps.take('procs', C, AFAR_CAPS.procs.houseLive), false)
  })

  test('the numbers', () => {
    assert.deepEqual(AFAR_CAPS, {
      slots: { perDeviceHour: 6, houseHour: 12, houseLive: 16 },
      procs: { perDeviceHour: 6, houseHour: 12, houseLive: 8 },
      desks: { perDeviceHour: 12, houseHour: 12, houseLive: 32 },
      channels: { perDeviceHour: 12, houseHour: 12, houseLive: 32 },
    })
    assert.equal(afarDevice(A), A)
    for (const v of [undefined, '', 'A'.repeat(32), 'a'.repeat(31), '__proto__', 7]) assert.equal(afarDevice(v), '?')
  })

  test('the device the portal adds to a creation is taken by tetherd in its form only; too-many is 0x07', () => {
    const folder = folderId('C:\\p\\obra', true)
    const act = { what: 'agent', engine: 'claude', deskId: 'desk-1', folder }
    assert.deepEqual(parseCreateSlot({ ...act, device: A }), act, 'the device is not part of the act')
    for (const device of ['x', A.toUpperCase(), 7, '']) assert.equal(parseCreateSlot({ ...act, device }), undefined, String(device))
    assert.equal(CREATE_REFUSALS['too-many'], RES_STATUS.limit)
  })
})

function creatorBench(over: Partial<CreateDeps> = {}) {
  const created: { slotId: string }[] = []
  const slots: Record<string, unknown>[] = []
  const deps: CreateDeps = {
    map: () => ({ desks: [{ id: 'desk-1', name: 'Obra', kind: 'queue' as const, panes: [] }], drawer: [] }),
    slots: {
      list: () => slots as never,
      create: async () => {
        const slotId = `s_${created.length + 1}`
        created.push({ slotId })
        slots.push({ slotId, kind: 'claude', cwd: 'C:\\p\\obra', status: 'running', createdBy: { ext: 'regency' } })
        return { slotId } as never
      },
    },
    engines: async () => ['claude'],
    profiles: async () => [],
    defaultFor: () => undefined,
    appFolders: async () => ({ pinned: ['C:\\p\\obra'], recent: [] }),
    exists: async () => true,
    caseInsensitive: true,
    ...over,
  }
  return { creator: new Creator(deps), created, slots }
}

describe("tetherd's Creator: the ceilings of what is created from afar", () => {
  const folder = folderId('C:\\p\\obra', true)
  const agent = (device: string) => ({ what: 'agent', engine: 'claude', deskId: 'desk-1', folder, device })
  const remote = { client: 'remote' }

  test('40 create.agent in a row from one device: six are created, the rest too-many, nothing more created', async () => {
    const b = creatorBench()
    const out: string[] = []
    for (let i = 0; i < 40; i++) out.push(await b.creator.create(agent(A), remote).then(() => 'ok', (e: { code?: string }) => e.code ?? 'error'))
    assert.deepEqual(out.slice(0, 6), Array(6).fill('ok'))
    assert.deepEqual(out.slice(6), Array(34).fill('too-many'))
    assert.equal(b.created.length, 6)
    // Another device has its own six; a third finds the house's twelve taken.
    for (let i = 0; i < 6; i++) await b.creator.create(agent(B), remote)
    await assert.rejects(b.creator.create(agent(C), remote), code('too-many'))
    // A creation without a device counts as the one unnamed device, under the same house ceiling.
    await assert.rejects(b.creator.create({ what: 'terminal', engine: 'shell', deskId: 'desk-1', folder }, remote), code('too-many'))
    assert.equal(b.created.length, 12)
  })

  test('the live ceiling counts the slots made from afar that run or will run, from their own meta', async () => {
    const b = creatorBench({ caps: new AfarCaps({ caps: { slots: { perDeviceHour: 100, houseHour: 100, houseLive: 3 }, procs: AFAR_CAPS.procs } }) })
    // Two of the person's own (no createdBy from this extension) and one that ended do not count.
    b.slots.push({ slotId: 'mine', status: 'running' }, { slotId: 'other', status: 'running', createdBy: { ext: 'for-agents' } }, { slotId: 'ended', status: 'exited', want: 'ended', createdBy: { ext: 'regency' } })
    b.slots.push({ slotId: 'back', status: 'exited', want: 'run', createdBy: { ext: 'regency' } })
    for (let i = 0; i < 2; i++) await b.creator.create(agent(A), remote)
    await assert.rejects(b.creator.create(agent(B), remote), code('too-many'), 'three live from afar (one comes back at the next start)')
    const back = b.slots.find((s) => s.slotId === 'back')!
    back.want = 'ended'
    await b.creator.create(agent(B), remote)
  })
})

describe('AfarMade: the desks or channels made from afar that still exist', () => {
  test('an id counts until it is gone; a creation counts while on its way, and ends once', () => {
    const made = new AfarMade()
    const there = new Set<string>()
    const end = made.begin()
    assert.equal(made.live((id) => there.has(id)), 1, 'on its way')
    there.add('x')
    end('x')
    end('y')
    assert.equal(made.live((id) => there.has(id)), 1, 'the second end is nothing')
    made.begin()()
    assert.equal(made.live((id) => there.has(id)), 1, 'a creation that made nothing gives its place back')
    there.delete('x')
    assert.equal(made.live((id) => there.has(id)), 0)
  })
})

describe("desks made from afar: the Regency's bridge", () => {
  const appCtx = { client: 'app', conn: 7 }
  function deskBench(now: () => number) {
    const desks: { id: string; name: string; kind: 'queue'; panes: never[] }[] = [{ id: 'desk-1', name: 'Obra', kind: 'queue', panes: [] }]
    let n = 1
    const app = { refuse: false }
    const acts: ActBridge = new ActBridge({
      map: () => ({ desks, drawer: [] }),
      slots: { get: () => undefined, userFree: () => true, start: async () => ({}) as never },
      caps: new AfarCaps({ now }),
      app: () => ({ live: true, conn: 7 }),
      // The app: claims the act and makes the desk (or refuses it), as extensions/regency/renderer/remote-acts.ts does.
      emit: (name, payload) => {
        if (name !== APP_ACT_EVENT) return
        const { ask } = payload as { ask: string }
        queueMicrotask(() => {
          acts.take({ ask }, appCtx)
          if (app.refuse) { acts.done({ ask, ok: false, code: 'refused' }, appCtx); return }
          const deskId = `desk-${++n}`
          desks.push({ id: deskId, name: deskId, kind: 'queue', panes: [] })
          acts.done({ ask, ok: true, deskId }, appCtx)
        })
      },
      mapWaitMs: 50,
    })
    const create = () => acts.act({ act: 'desks.create', name: 'Nova' }, remote)
    return { desks, acts, app, create }
  }
  const remote = { client: 'remote' }

  test('twelve an hour, 32 standing; a desk closed gives its place back; a refused one takes the hour only', async () => {
    let now = 1_000_000
    const b = deskBench(() => now)
    for (let i = 0; i < 12; i++) assert.ok((await b.create()).deskId, `#${i + 1}`)
    await assert.rejects(b.create(), code('too-many'), 'the thirteenth of the hour')
    now += AFAR_HOUR_MS
    for (let i = 0; i < 12; i++) await b.create()
    now += AFAR_HOUR_MS
    for (let i = 0; i < 8; i++) await b.create()
    assert.equal(b.desks.length, 33, 'the first and 32 made from afar')
    await assert.rejects(b.create(), code('too-many'), '32 standing, whatever the hour')
    b.desks.splice(1, 1)
    await b.create()
    // A desk the app did not make: the hour is taken, no place.
    now += AFAR_HOUR_MS
    b.desks.splice(1, 2)
    b.app.refuse = true
    await assert.rejects(b.create(), code('refused'))
    b.app.refuse = false
    await b.create()
    await b.create()
    await assert.rejects(b.create(), code('too-many'), 'thirty standing, one refused, two made: 32 again')
  })

  test("the portal's code: too-many is 0x07, as the creation's", () => {
    assert.equal(CREATE_REFUSALS['too-many'], RES_STATUS.limit)
  })
})

describe('channels made from afar: the requests of the channels extension', () => {
  function channelBench(now: () => number) {
    const handlers = new Map<string, (args: unknown, ctx: { client?: string }) => Promise<unknown>>()
    const store = new Map<string, { id: string; closed?: unknown }>()
    let n = 0
    const channels = {
      store: { get: (id: string) => store.get(id) },
      create: async (_who: string, input: { name: string }) => {
        const ch = { id: `ch${++n}`, name: input.name, title: input.name, owner: { kind: 'user' }, members: {}, seenByUser: 0, createdAt: '2026-01-01T00:00:00Z' }
        store.set(ch.id, ch)
        return { ok: true, channel: ch, line: {} }
      },
    }
    const api = { requests: { handle: (name: string, fn: (args: unknown, ctx: { client?: string }) => Promise<unknown>) => { handlers.set(name, fn); return { dispose() {} } } }, slots: {}, delivery: {} }
    registerChannelRequests(api as never, Promise.resolve(channels as never), 1_000, new AfarCaps({ now }))
    const create = (client: string, name: string) => handlers.get('create')!({ name }, { client })
    return { store, create }
  }

  test('twelve an hour, 32 standing from remote; a channel gone gives its place back, a closed one does not; app never counted', async () => {
    let now = 1_000_000
    const b = channelBench(() => now)
    for (let i = 0; i < 12; i++) await b.create('remote', `c${i}`)
    await assert.rejects(b.create('remote', 'x'), code('too-many'))
    for (let i = 0; i < 40; i++) await b.create('app', `m${i}`)
    now += AFAR_HOUR_MS
    for (let i = 0; i < 12; i++) await b.create('remote', `d${i}`)
    now += AFAR_HOUR_MS
    for (let i = 0; i < 8; i++) await b.create('remote', `e${i}`)
    await assert.rejects(b.create('remote', 'x'), code('too-many'), '32 standing')
    b.store.get('ch1')!.closed = { at: 'now' }
    await assert.rejects(b.create('remote', 'x'), code('too-many'), 'a closed channel still stands')
    b.store.delete('ch1')
    await b.create('remote', 'f')
    await b.create('app', 'still mine')
  })

  test("the portal's code: too-many reaches the screen by its name", () => {
    assert.ok(Object.hasOwn(TALK_REFUSALS, 'too-many'))
  })
})
