// The lists of the house on a device that comes back (remote/web/src/afar/kinds.ts `listed`), under `window.tether`, against the
// portal's own families and with no network between. Proved here:
// - coming back costs the same with 180 agents and with 1000, in requests and in bytes, for the same changes;
// - what is held after it is what the house has: what changed, what left, what came, what moved, what somebody said meanwhile;
// - what the events told in the session is not told again; what an event missed is;
// - another run of the house, and a house of before, are read whole as they always were.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Reply, SlotState } from '../../src/daemon/protocol.ts'
import type { AfarOp } from '../../src/remote/afar/index.ts'
import { opByCode, RES_STATUS } from '../../src/remote/index.ts'
import { eventBody, resultBody } from '../../src/remote/projection.ts'
import { pipeActs } from '../../src/remoted/acts.ts'
import { afarFamilies, type AfarEvtName, type AfarFamily } from '../../src/remoted/afar/index.ts'
import type { PipeReads } from '../../src/remoted/reads.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { afarApi, type AfarSession } from '../../remote/web/src/afar/api.ts'

globalThis.matchMedia ??= (() => ({ matches: true, addEventListener: () => {} })) as never
const AT = '2026-12-29T10:00:00.000Z', LATER = '2026-12-29T11:00:00.000Z'
const json = (b: Uint8Array): any => JSON.parse(new TextDecoder().decode(b))
const SCOPES = ['regency:read', 'channels', 'attention']
const LISTS = ['house.slots', 'house.desks', 'house.objects', 'talk.list']
const five = (i: number): string => String(i).padStart(5, '0')
type Obj = Record<string, any>

/** A PC with `n` agents, `n` channels and a desk for each five, and a device that shows it. */
function bench(n: number) {
  const slots = new Map<string, SlotState>()
  const slot = (id: string, o: Obj = {}): void => { slots.set(id, { slotId: id, kind: 'claude', cwd: 'C:\\x\\obra', status: 'running', name: `Agente ${id}`, title: 'arrumando a casa', idleSince: AT, ...o } as SlotState) }
  const desk = (id: string): Obj => ({ id, name: `Mesa ${id}`, kind: 'queue', panes: [0, 1, 2].map((k) => ({ id: `p-${id}-${k}`, type: 'terminal' })) })
  const channels = new Map<string, Obj>()
  const channel = (id: string, o: Obj = {}): void => { channels.set(id, { id, name: `canal-${id}`, title: '', members: 2, memberIds: ['s00001', 's00002'], seenByUser: 3, createdAt: AT, lastAt: AT, ...o }) }
  for (let i = 0; i < n; i++) { slot(`s${five(i)}`); channel(`c${five(i)}`) }
  let map: Obj = { desks: Array.from({ length: n / 5 }, (_, i) => desk(`d${five(i)}`)), drawer: [], onScreen: 'd00000' }
  const owner = (o: string): Obj => ({ owner: o, since: AT, givenBy: 'user' })
  const keys = new Map(Array.from({ length: n }, (_, i) => [`s${five(i)}`, owner('s00001')]))
  let family!: AfarFamily
  const follows = new Set<AfarEvtName>()
  /** A new run of the portal: its marks are others. */
  const start = (): void => {
    follows.clear()
    family = afarFamilies({
      acts: pipeActs(async (m) => (m.t === 'desks-get' ? { desks: map } : m.t === 'object-get' ? { objects: { desk: {}, pane: Object.fromEntries([...keys].map(([k, v]) => [k, { owner: v }])) } } : m.t === 'pause-get' ? { pause: null } : {}) as never),
      reads: { async read(op: string) { return op === 'talk.list' ? { channels: [...channels.values()], moderator: { name: 'ana' } } : op === 'digest.read' || op === 'channels.marks' ? { channels: [...channels.values()].map((c) => ({ channel: c.id, name: c.name, unread: 0, toMe: 0, asks: 0, owed: 0, seen: 3, members: c.memberIds })) } : {} } } as PipeReads,
      slots: () => slots.values(), extensions: [], home: undefined, now: Date.now, log: () => {},
    })
  }
  start()
  const wire: { op: string; body: Obj; bytes: number; answer: Obj }[] = []
  const o = { old: false }
  const session = {
    ended: undefined, sessionId: new Uint8Array(16),
    async request(code: number, body: Obj = {}) {
      const op = opByCode(code)!.name
      const said = (status: number, answer: Obj): { status: number; body: Obj } => { wire.push({ op, body, bytes: JSON.stringify(body).length + JSON.stringify(answer).length, answer }); return { status, body: answer } }
      // A house of before: no digest, no field it does not know, no mark.
      if (o.old && (op === 'digest.read' || body.since !== undefined)) return said(RES_STATUS.badRequest, { error: 'bad-request' })
      const a = await family.serve(op as AfarOp, body, () => false, SCOPES, 'd1')
      if (!a.ok) return said(a.status, { error: a.code })
      for (const f of a.follow ?? []) follows.add(f)
      const answer = json(resultBody(op, a.src as never))
      if (o.old) delete answer.mark
      return said(RES_STATUS.ok, answer)
    },
  } as unknown as AfarSession
  const newApi = () => afarApi({ house: 'h', kept: {}, save: async () => {}, manifests, active: [], houseName: 'Casa', prover: {} as never, onLocked: () => {}, reconnect: () => {} } as never)
  const api = newApi()
  const ask = async (body: Obj, of = api): Promise<Obj> => { const r = await of.tether.request(body as never) as Reply; assert.equal(r.t, 'ok', JSON.stringify(r)); return r }
  /** Everything the screen reads as it comes back. */
  const screen = async (of = api): Promise<Obj> => {
    const [list, desks, objects, chans] = await Promise.all([ask({ t: 'list' }, of), ask({ t: 'desks-get' }, of), ask({ t: 'object-get', ext: 'for-agents' }, of), ask({ t: 'ext-request', ext: 'channels', name: 'list', args: { closed: true } }, of)])
    const by = (k: string) => (a: Obj, b: Obj): number => (a[k] < b[k] ? -1 : 1)
    return { slots: [...list.slots].sort(by('slotId')), desks: desks.desks, objects: objects.objects, channels: [...chans.result.channels].sort(by('id')) }
  }
  const tick = (drop?: (name: string) => boolean): void => { for (const e of family.take(Date.now(), (name) => follows.has(name))) if (!drop?.(e.line.name) && (!e.only || e.only(SCOPES))) { const body = json(eventBody(e.line.name, e.src as never)); if (o.old) { delete body.mark; delete body.from; delete body.moved } api.event(e.line.code, body) } }
  const t = {
    wire, o, api, screen, tick, session, start,
    up: () => api.up(session), down: () => api.down('caiu'),
    /** What another device, that never saw the house, gets of it now. */
    async fresh(): Promise<Obj> { const other = newApi(); other.up(session); const s = await screen(other); other.down(''); return s },
    slot(id: string, x?: Obj) { if (x) slot(id, x); else slots.delete(id); family.news({ t: 'slot', slotId: id }) },
    map(to: (m: Obj) => Obj) { map = to(map); family.news({ t: 'desks', map }) },
    desk,
    key(id: string, by?: string) { if (by) keys.set(id, owner(by)); else keys.delete(id); family.news({ t: 'object', ext: 'for-agents', kind: 'pane', id, key: 'owner', ...(by ? { value: owner(by) } : {}) }) },
    channel(id: string, x: Obj) { channel(id, x); family.news({ t: 'ext-event', ext: 'channels', name: 'channel', payload: { channel: channels.get(id) } }) },
    line(id: string, at: string) { channels.get(id)!.lastAt = at; family.news({ t: 'ext-event', ext: 'channels', name: 'line', payload: { channelId: id, line: { seq: 9, kind: 'message', at, from: { id: 's00002', kind: 'agent', name: 'b' }, text: 'oi' } } }) },
    seen(id: string, seenByUser: number) { channels.get(id)!.seenByUser = seenByUser; family.news({ t: 'ext-event', ext: 'channels', name: 'seen', payload: { channelId: id, seenByUser } }) },
    /** The same day at the PC, whatever its size. */
    meanwhile() {
      t.slot('s00003', { attention: 'waiting', name: 'Mudou' }); t.slot('s00004'); t.slot('snew', {})
      t.key('s00005', 's00002'); t.key('s00006')
      t.map((m) => { const [a, b, c, ...more] = m.desks; return { ...m, desks: [t.desk('dnew'), b, { ...a, name: 'Outra' }, ...more], onScreen: c.id } })
      t.channel('c00007', { title: 'novo assunto' }); t.channel('cnew', {}); t.line('c00008', LATER); t.seen('c00009', 9)
    },
  }
  return t
}
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

async function comeBack(n: number): Promise<{ first: { requests: number; bytes: number }; back: { requests: number; bytes: number; ops: string[] } }> {
  const b = bench(n)
  b.up()
  await b.screen(); await settled()
  const sum = (): { requests: number; bytes: number; ops: string[] } => ({ requests: b.wire.length, bytes: b.wire.reduce((s, w) => s + w.bytes, 0), ops: b.wire.map((w) => w.op).sort() })
  const first = sum()
  b.down()
  b.meanwhile()
  b.wire.length = 0
  b.up()
  const got = await b.screen(); await settled()
  const back = sum()
  assert.deepEqual(got, await b.fresh(), 'what is held is what the house has')
  assert.equal(got.desks.desks[0].id, 'dnew')
  assert.equal(got.desks.desks.length, n / 5)
  return { first, back }
}

describe('the lists on a device that comes back', () => {
  test('the same cost with 180 and with 1000, in requests and in bytes', async (t) => {
    const small = await comeBack(180), big = await comeBack(1000)
    t.diagnostic(`180: first ${small.first.requests} requests, ${small.first.bytes} bytes; back ${small.back.requests}, ${small.back.bytes}`)
    t.diagnostic(`1000: first ${big.first.requests} requests, ${big.first.bytes} bytes; back ${big.back.requests}, ${big.back.bytes}`)
    assert.deepEqual(big.back.ops, small.back.ops)
    // The totals and the marks have a digit or two more.
    assert.ok(Math.abs(big.back.bytes - small.back.bytes) <= 64, `${small.back.bytes} and ${big.back.bytes}`)
    assert.ok(big.back.bytes < 8 * 1024, String(big.back.bytes))
  })

  test('what the events told is not told again, however long the session: a return after it brings only what came later', async () => {
    const b = bench(180)
    b.up(); await b.screen(); await settled()
    b.tick()
    b.meanwhile()
    b.tick(); await settled()
    assert.deepEqual(await b.screen(), await b.fresh())
    b.down(); b.wire.length = 0
    b.up()
    await b.screen()
    for (const w of b.wire.filter((x) => LISTS.includes(x.op))) for (const k of ['slots', 'desks', 'objects', 'channels', 'gone', 'links']) assert.deepEqual(w.answer[k] ?? [], [], `${w.op} ${k}`)
    assert.deepEqual(await b.screen(), await b.fresh())
  })

  test('an event that did not arrive is made good at the return', async () => {
    const b = bench(180)
    b.up(); await b.screen(); await settled()
    b.meanwhile()
    b.tick(() => true)
    b.slot('s00010', { name: 'Depois' }); b.line('c00011', LATER)
    b.tick()
    b.down(); b.up()
    assert.deepEqual(await b.screen(), await b.fresh())
  })

  test('read between two events: the next one, which began before, still brings this device to its mark', async () => {
    const b = bench(180)
    b.up(); await b.screen(); await settled()
    b.meanwhile()
    b.down(); b.up(); await b.screen(); await settled()
    b.slot('s00013', { name: 'Depois' }); b.line('c00014', LATER)
    b.tick(); await settled()
    assert.deepEqual(await b.screen(), await b.fresh())
    b.down(); b.wire.length = 0
    b.up(); await b.screen()
    assert.deepEqual(b.wire.filter((w) => LISTS.includes(w.op)).flatMap((w) => [...(w.answer.slots ?? []), ...(w.answer.channels ?? [])]), [])
  })

  test('a return cut half way leaves what was held good for the next', async () => {
    const b = bench(180)
    b.up(); await b.screen(); await settled()
    b.down(); b.meanwhile()
    b.up()
    const cut = b.api.tether.request({ t: 'list' } as never)
    b.down()
    await cut
    b.slot('s00012', { name: 'Ainda' })
    b.up()
    assert.deepEqual(await b.screen(), await b.fresh())
  })

  test('much changed: by parts of the changes, none of them lost', async () => {
    const b = bench(1000)
    b.up(); await b.screen(); await settled()
    b.down()
    for (let i = 0; i < 600; i++) b.slot(`s${five(i)}`, { title: `${i} `.repeat(40) })
    b.map((m) => ({ ...m, desks: [...m.desks].reverse() }))
    b.wire.length = 0
    b.up()
    assert.deepEqual(await b.screen(), await b.fresh())
    const parts = b.wire.filter((w) => w.op === 'house.slots' && w.body.since !== undefined)
    assert.ok(parts.length > 1)
    assert.equal(parts.reduce((s, w) => s + w.answer.slots.length, 0), 600)
  })

  test('another run of the house: whole, once', async () => {
    const b = bench(180)
    b.up(); await b.screen(); await settled()
    b.down(); b.start(); b.meanwhile(); b.wire.length = 0
    b.up()
    const got = await b.screen()
    const asked = b.wire.filter((w) => LISTS.includes(w.op)).length
    assert.deepEqual(got, await b.fresh())
    assert.equal(asked, 4, 'a page each: the answer to the old mark is already the first page')
  })

  test('a house of before: whole each time, and no field it does not know but once after it went back', async () => {
    const b = bench(180)
    b.o.old = true
    b.up(); await b.screen(); await settled()
    b.line('c00020', LATER); b.seen('c00021', 9); b.tick()
    assert.deepEqual(await b.screen(), await b.fresh(), 'the lines and what was seen move the list')
    b.down(); b.meanwhile()
    b.up()
    assert.deepEqual(await b.screen(), await b.fresh())
    assert.equal(b.wire.some((w) => w.body.since !== undefined), false)
    b.o.old = false
    b.down(); b.up(); await b.screen()
    b.o.old = true
    b.down(); b.meanwhile(); b.up()
    assert.deepEqual(await b.screen(), await b.fresh())
  })
})
