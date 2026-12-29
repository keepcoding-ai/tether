// `window.tether` of a screen afar (remote/web/src/afar/api.ts) against the portal's families (src/remoted/afar/), through the
// real projectors and with no network between: what the renderer asks comes back in tetherd's own shapes, what it asks again
// costs nothing, what changes reaches it as tetherd's events, a session that comes back is read once, and an ask with no
// line never reaches the session.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { Reply, SlotState } from '../../src/daemon/protocol.ts'
import type { AfarOp } from '../../src/remote/afar/index.ts'
import { opByCode, RES_STATUS } from '../../src/remote/index.ts'
import { eventBody, resultBody } from '../../src/remote/projection.ts'
import { pipeActs } from '../../src/remoted/acts.ts'
import { afarFamilies, type AfarEvtName, type AfarFamily } from '../../src/remoted/afar/index.ts'
import type { ConnectionState } from '../../app/shared/api.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { afarApi, type AfarApi, type AfarSession } from '../../remote/web/src/afar/api.ts'
import { extensionChoices } from '../../remote/web/src/afar/device.ts'
import type { Kept } from '../../remote/web/src/afar/kept.ts'

globalThis.matchMedia ??= (() => ({ matches: true, addEventListener: () => {} })) as never
const AT = '2026-12-28T10:00:00.000Z'
/** A body as the house reads it: an act's goes as the bytes its proof is of. */
const bodyOf = (b: unknown): Record<string, unknown> => (b instanceof Uint8Array ? json(b) : (b ?? {}) as Record<string, unknown>)
const json = (b: Uint8Array): Record<string, unknown> => JSON.parse(new TextDecoder().decode(b)) as Record<string, unknown>
const slot = (o: Partial<SlotState> & { slotId: string }): SlotState => ({ kind: 'claude', cwd: 'C:\\x\\obra', status: 'running', ...o } as SlotState)
const desk = (id: string, name = id): Record<string, unknown> => ({ id, name, kind: 'queue', panes: [{ id: `p-${id}`, type: 'terminal' }] })

let slots: Map<string, SlotState>
let house: AfarFamily, api: AfarApi, session: AfarSession
let wire: string[], asked: string[], follows: Set<AfarEvtName>, saved: Kept[], locked: boolean, lockedSaid: number
let map: Record<string, unknown>
const events: Record<string, unknown>[] = [], states: ConnectionState[] = []

beforeEach(() => {
  slots = new Map(Array.from({ length: 300 }, (_, i) => [`s${i}`, slot({ slotId: `s${i}`, name: `Agente ${i}`, title: 'x'.repeat(190) })]))
  map = { desks: [desk('d1'), desk('d2')], drawer: [], onScreen: 'd1' }
  wire = []; asked = []; follows = new Set(); saved = []; locked = false; lockedSaid = 0
  events.length = 0; states.length = 0
  house = afarFamilies({
    acts: pipeActs(async (m) => {
      asked.push(m.t)
      if (m.t === 'desks-get') return { desks: map }
      if (m.t === 'object-get') return { objects: { desk: { d1: { owner: { owner: 's1', since: AT, givenBy: 'user' } } }, pane: {} } }
      return m.t === 'pause-get' ? { pause: null } : {}
    }),
    slots: () => slots.values(), extensions: ['note'], home: 'C:\\Users\\ana', now: Date.now, log: () => {},
  })
  session = {
    async request(code, body) {
      const line = opByCode(code)!
      wire.push(line.name)
      if (locked) return { status: RES_STATUS.locked, body: {} }
      const a = await house.serve(line.name as AfarOp, bodyOf(body), () => false, ['regency:read'], 'd1')
      if (!a.ok) return { status: a.status, body: { error: a.code } }
      for (const f of a.follow ?? []) follows.add(f)
      return { status: RES_STATUS.ok, body: json(resultBody(line.name, a.src as never)) }
    },
  }
  api = afarApi({ kept: {}, save: async (k) => { saved.push(structuredClone(k)) }, manifests, active: ['note'], houseName: 'Casa', onLocked: () => { lockedSaid++; api.down('') }, reconnect: () => {} })
  api.tether.onEvent((e) => { events.push(e as never) })
  api.tether.onConnection((s) => { states.push(s) })
})
const tick = (): void => { for (const e of house.take(Date.now(), (n) => follows.has(n))) if (!e.only || e.only(['regency:read'])) api.event(e.line.code, json(eventBody(e.line.name, e.src as never))) }
const ok = async (body: Record<string, unknown>): Promise<Record<string, any>> => { const r = await api.tether.request(body as never) as Reply; assert.equal(r.t, 'ok', JSON.stringify(r)); return r }

describe('window.tether of a screen afar', () => {
  test('300 agents come in pages, once: asked again, nothing leaves the device; what changes comes alone', async () => {
    api.up(session)
    assert.equal((await ok({ t: 'list' })).slots.length, 300)
    const pages = wire.length
    assert.ok(pages > 1 && pages < 6, `${pages} pages`)
    await Promise.all([ok({ t: 'list' }), ok({ t: 'list' })])
    assert.equal(wire.length, pages)
    slots.set('s7', slot({ slotId: 's7', name: 'Agente 7', turn: 'busy' })); house.news({ t: 'slot', slotId: 's7' })
    slots.delete('s8'); house.news({ t: 'slot', slotId: 's8' })
    tick()
    assert.deepEqual(events.map((e) => [e.t, (e.slot as SlotState | undefined)?.slotId ?? e.slotId]), [['state', 's7'], ['removed', 's8']])
    const now = (await ok({ t: 'list' })).slots as SlotState[]
    assert.deepEqual([now.length, now.find((s) => s.slotId === 's7')!.turn, wire.length], [299, 'busy', pages])
  })

  test('the desks: the map whole, then as it changes, in the house\'s order, a desk that left gone', async () => {
    api.up(session)
    assert.deepEqual((await ok({ t: 'desks-get' })).desks, map)
    map = { ...map, desks: [desk('d3', 'Nova'), desk('d2')], onScreen: 'd3' }
    house.news({ t: 'desks', map })
    tick()
    assert.deepEqual(events, [{ t: 'desks', map }])
    assert.deepEqual((await ok({ t: 'desks-get' })).desks, map)
    assert.deepEqual(asked, ['desks-get'], 'tetherd was asked once')
  })

  test('the data of the closed list, by key; any other extension keeps nothing here, and nothing is asked', async () => {
    api.up(session)
    assert.deepEqual((await ok({ t: 'object-get', ext: 'for-agents' })).objects, { desk: { d1: { owner: { owner: 's1', since: AT, givenBy: 'user' } } }, pane: {} })
    const sent = wire.length
    assert.deepEqual((await ok({ t: 'object-get', ext: 'channels' })).objects, { desk: {}, pane: {} })
    assert.equal(wire.length, sent)
    house.news({ t: 'object', ext: 'for-agents', kind: 'desk', id: 'd1', key: 'owner' })
    tick()
    assert.deepEqual(events, [{ t: 'object', ext: 'for-agents', kind: 'desk', objectId: 'd1', key: 'owner' }])
  })

  test('a session that comes back: the renderer hears it went and came, and everything is read once more', async () => {
    api.up(session)
    await ok({ t: 'list' })
    api.down('caiu')
    assert.deepEqual(await api.tether.request({ t: 'list' } as never), { t: 'error', id: 0, code: 'bad-request', message: 'sem conexão com o tetherd' })
    slots.delete('s1')
    api.up(session)
    assert.deepEqual(states.map((s) => s.connected), [true, false, true])
    const from = wire.length
    assert.equal((await ok({ t: 'list' })).slots.length, 299)
    assert.ok(wire.length > from)
  })

  test('the pause at once: the deadline goes; a house of before that knows none is said, and nothing was paused', async () => {
    api.up(session)
    await ok({ t: 'pause-start', deadlineMs: 1000 })
    assert.deepEqual(asked, ['pause-start'])
    const real = session.request
    const old: AfarSession = { ...session, request: async (code, body, o) => (opByCode(code)!.name === 'house.pause-start' && bodyOf(body).deadlineMs !== undefined ? { status: RES_STATUS.badRequest, body: { error: 'bad-request' } } : real(code, body, o)) }
    api.up(old)
    assert.equal((await api.tether.request({ t: 'pause-start', deadlineMs: 1000 } as never) as { code: string }).code, 'not-implemented')
    assert.deepEqual(asked, ['pause-start'])
    await ok({ t: 'pause-start' })
    assert.deepEqual(asked, ['pause-start', 'pause-start'])
  })

  test('locked: whoever owns the screen is told, and the ask waits for the next session', async () => {
    api.up(session)
    locked = true
    assert.equal((await api.tether.request({ t: 'list' } as never)).t, 'error')
    assert.equal(lockedSaid, 1)
    locked = false
    api.up(session)
    assert.equal((await ok({ t: 'list' })).slots.length, 300)
  })

  test('what never leaves, what is pending and what has no line stop before the session', async () => {
    api.up(session)
    for (const b of [{ t: 'object-set', ext: 'for-agents' }, { t: 'desk-map', map }, { t: 'create', kind: 'claude', cwd: 'C:\\x' }, { t: 'ext-request', ext: 'channels', name: 'list' }, { t: 'ext-request', ext: 'x', name: 'y' }, { t: 'toString' }]) {
      const r = await api.tether.request(b as never) as unknown as { t: string; code: string }
      assert.deepEqual([r.t, r.code], ['error', 'afar'], JSON.stringify(b))
    }
    await assert.rejects(api.tether.ext.invoke('explorer', 'read', 'C:\\x'))
    assert.deepEqual([wire, asked], [[], []])
  })

  test('the bell: who began to wait rings here, and looking at its menu is this screen\'s alone', async () => {
    api.up(session)
    await ok({ t: 'list' })
    const rang: number[] = []
    api.tether.onAttention((s) => { rang.push(s.unseen) })
    slots.set('s3', slot({ slotId: 's3', name: 'Agente 3', attention: 'waiting' })); house.news({ t: 'slot', slotId: 's3' })
    tick()
    assert.deepEqual((await api.tether.attentionGet()).items.map((i) => [i.slotId, i.label, i.kind]), [['s3', 'Agente 3', 'waiting']])
    const sent = wire.length
    api.tether.attentionSeen()
    assert.deepEqual([rang, wire.length], [[1, 0], sent])
    await ok({ t: 'seen', slotId: 's3' })
    assert.deepEqual(asked, ['seen'])
  })

  test('the settings are the device\'s: kept here, told here, never on the wire', async () => {
    api.up(session)
    const heard: unknown[] = []
    api.tether.onTheme((t) => { heard.push(t.setting) }); api.tether.onConfirmations((c) => { heard.push(c) })
    api.tether.setTheme('light')
    api.tether.rememberConfirmation('close', 'yes')
    const { entries } = await api.tether.settingsList()
    const bool = entries.find((e) => typeof e.value === 'boolean')!
    assert.deepEqual(await api.tether.settingsSet(bool.key, !bool.value), { ok: true })
    assert.equal((await api.tether.settingsSet('nada.disso', true)).ok, false)
    assert.equal((await api.tether.settingsList()).entries.find((e) => e.key === bool.key)!.value, !bool.value)
    await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual([heard, (await api.tether.getTheme()).setting, wire], [['light', { close: 'yes' }], 'light', []])
    assert.equal(saved.at(-1)!.settings!.theme, 'light')
  })

  test('the extensions on in the house are on here; one it could name and does not is off; one it cannot name is as the product has it', () => {
    const c = extensionChoices(manifests, ['note'])
    assert.ok(c.enabled.includes('note') && !c.disabled.includes('note'))
    const silent = manifests.filter((m) => !(m.contributes?.paneTypes?.length || m.contributes?.remote?.length)).map((m) => m.id)
    assert.ok(silent.length > 0 && silent.every((id) => !c.disabled.includes(id)))
    assert.ok(c.disabled.includes('boards'))
  })
})
