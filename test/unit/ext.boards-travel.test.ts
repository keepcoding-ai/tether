// The boards between two machines (extensions/boards/daemon/travel.ts): the real store and mirror over the real api.synced of a test
// machine (synced-machine.ts). Until they rest, the setting off, the conflicts, a cut at every write, what stays and why.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { DaemonIo, TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { fsIo, fsSyncedDisk } from '../../src/daemon/ext-io.ts'
import { wire } from '../../extensions/boards/daemon.ts'
import { createOrderNotices } from '../../extensions/boards/daemon/order-notice.ts'
import { setHands } from '../../extensions/boards/daemon/ops.ts'
import { openBoardsStore, type BoardsStore } from '../../extensions/boards/daemon/store.ts'
import { openBoardTravel, type BoardTravel, type TravelKindState, type TravelState } from '../../extensions/boards/daemon/travel.ts'
import type { Hand } from '../../extensions/boards/hand-rules.ts'
import type { BoardRecord } from '../../extensions/boards/schema.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { machine, type Machine } from './synced-machine.ts'

type Hit = (what: string) => void
interface House {
  m: Machine
  store: BoardsStore
  travel: BoardTravel
  events: TravelState[]
  set(k: TravelKindState): void
  desks(names: Record<string, string>): void
  /** A new daemon over the same home. */
  again(hit?: Hit): Promise<void>
  close(): void
  rest(): Promise<TravelState>
}

const AT = '2026-12-26T10:00:00.000Z'
let clock = Date.parse(AT)
let ids = 0
async function house(m: Machine, o: { kind?: TravelKindState; desks?: Record<string, string>; changed?: (a: BoardRecord | undefined, b: BoardRecord | undefined) => void } = {}): Promise<House> {
  let kind: TravelKindState = o.kind ?? 'on'
  const mapOf = (names: Record<string, string>): DeskMap => ({ desks: Object.entries(names).map(([id, name]) => ({ id, name, kind: 'queue', panes: [] })), drawer: [] })
  let map = mapOf(o.desks ?? {})
  const heard = new Set<(x: DeskMap) => void>()
  const events: TravelState[] = []
  /** A daemon over the home: the store open, and the travel over it. */
  const start = async (hit?: Hit): Promise<Pick<House, 'store' | 'travel'>> => {
    const io: DaemonIo = !hit ? fsIo : {
      ...fsIo,
      writeTextAtomic: async (p, t) => { hit(p); await fsIo.writeTextAtomic(p, t) },
      writeBytes: async (p, b, w) => { hit(p); return fsIo.writeBytes(p, b, w) },
      rename: async (a, b) => { hit(b); await fsIo.rename(a, b) },
    }
    const store = openBoardsStore({ io, home: m.home, random: () => (++ids).toString(36).padStart(7, '0'), now: () => new Date(clock += 1000) })
    await store.ready
    const travel = openBoardTravel({
      io, home: m.home, synced: m.synced, store, kind: () => kind, agentName: (s) => (s === 's_a' ? 'knot' : undefined), now: () => clock += 1000, log: () => {},
      desks: { map: () => map, ready: Promise.resolve(), onDidChange: (l) => { heard.add(l); return { dispose: () => { heard.delete(l) } } } },
      emit: (s) => { events.push(s) }, ...(o.changed ? { changed: o.changed } : {}),
    })
    return { store, travel }
  }
  const h: House = {
    m, events, ...await start(),
    set: (k) => { kind = k },
    desks: (names) => { map = mapOf(names); for (const l of [...heard]) l(map) },
    async again(hit) { h.travel.dispose(); Object.assign(h, await start(hit)) },
    close: () => { h.travel.dispose() },
    rest: async () => { h.travel.ask(); await h.travel.idle(); return h.travel.look() },
  }
  await h.travel.idle()
  return h
}
/** What each board is, but for what is of one machine. */
const said = (h: House): Record<string, unknown> => Object.fromEntries(h.store.list().map((b) => { const { rev: _r, updated: _u, fold: _f, ...rest } = b; return [b.id, JSON.parse(JSON.stringify(rest))] as const }).sort(([a], [b]) => (a < b ? -1 : 1)))
const names = (h: House): string[] => h.store.list().map((b) => b.name).sort()
async function meet(a: House, b: House): Promise<number> {
  await a.rest(); await b.rest()
  const n = (await b.m.arrive(a.m)).length
  await b.rest()
  const back = (await a.m.arrive(b.m)).length
  await a.rest()
  return n + back
}
async function untilRest(a: House, b: House): Promise<void> {
  for (let i = 0; i < 6; i++) if (await meet(a, b) === 0) return
  assert.fail('the two machines never rest')
}
const fine = async (h: House): Promise<TravelState> => { const s = await h.travel.look(); assert.deepEqual([s.stopped, s.held, s.missing, s.waiting, s.error], [[], [], [], [], undefined]); return s }
async function pair(o: { a?: Record<string, string>; b?: Record<string, string> } = {}): Promise<[House, House, string]> {
  const a = await house(machine('machine-a'), { desks: o.a ?? {} }), b = await house(machine('machine-b'), { desks: o.b ?? {} })
  const { id } = await a.store.create({ name: 'Meu dia', filter: { me: 'any' } })
  await untilRest(a, b)
  return [a, b, id]
}
const everything = async (home: string): Promise<string[]> => (await fsSyncedDisk.list(home)).map((f) => f.path).sort()
const hand: Hand = { id: 'h_1', agent: 's_a', name: 'knot', ids: ['i_1', 'i_2'], had: ['i_1', 'i_2'], at: AT, moved: [] }

describe('the setting', () => {
  test('turned off during a pass: nothing more goes, nor comes, and on again it ends with nobody asked', async () => {
    const [a, b] = [await house(machine('machine-a'), { kind: 'off' }), await house(machine('machine-b'))]
    for (const name of ['A', 'B', 'C']) await a.store.create({ name })
    const offAt = (h: House, part: string): Hit => { let once = true; return (p) => { if (once && p.replaceAll('\\', '/').includes(part)) { once = false; h.set('off') } } }
    await a.again(offAt(a, '/boards-local/base/'))
    a.set('on')
    const s = await a.rest()
    assert.deepEqual([s.kind, s.stopped, s.error, await a.m.synced.list('registros')], ['off', [], undefined, []])
    a.set('on')
    a.travel.settingChanged()
    await a.travel.idle()
    await fine(a)

    await b.m.arrive(a.m)
    await b.again(offAt(b, '/boards/b_'))
    await b.rest()
    assert.equal(b.store.list().length, 1, 'the one that was being written')
    b.set('on')
    b.travel.settingChanged()
    await b.travel.idle()
    await untilRest(a, b)
    assert.deepEqual([names(b), said(b)], [['A', 'B', 'C'], said(a)])
    await fine(b)
    a.close(); b.close()
  })
  for (const kind of ['off', 'ask'] as const) {
    test(`${kind}: the acts are today's and nothing else is written; on, what was there goes`, async () => {
      const h = await house(machine('machine-a'), { kind })
      const b = await h.store.create({ name: 'A' })
      await h.store.set(b.id, { view: 'list' })
      const s = await h.rest()
      assert.deepEqual([s.kind, s.total, s.sending], [kind, 1, []])
      assert.deepEqual(await everything(h.m.home), [`boards/${b.id}.json`])
      h.set('on')
      await h.travel.look()
      await h.travel.idle()
      assert.ok((await everything(h.m.folder)).includes(`registros/${b.id}/registro.json`))
      h.close()
    })
  }
})

describe('two machines', () => {
  test('every act reaches the other and they rest; the fold and the rev are of each one', async () => {
    const [a, b, id] = await pair()
    await b.store.set(id, { fold: ['tag.x'], view: 'list', grp: 'tag', order: ['i_2', 'i_1'] })
    await untilRest(a, b)
    assert.deepEqual(said(a), said(b))
    assert.deepEqual([a.store.get(id)!.fold, a.store.get(id)!.order], [undefined, ['i_2', 'i_1']])
    await a.store.set(id, { name: 'Outro dia' })
    await untilRest(a, b)
    assert.deepEqual([b.store.get(id)!.name, b.store.get(id)!.fold], ['Outro dia', ['tag.x']])
    await a.again(); await b.again()
    assert.equal(await meet(a, b), 0, 'a restart writes nothing')
    await fine(a); await fine(b)
    a.close(); b.close()
  })

  test('changed at the same time in different parts: both stay and no board is made', async () => {
    const [a, b, id] = await pair()
    await a.store.set(id, { name: 'Novo' })
    await b.store.set(id, { view: 'panel' })
    await untilRest(a, b)
    assert.deepEqual([a.store.get(id)!.name, a.store.get(id)!.view, a.store.list().length], ['Novo', 'panel', 1])
    assert.deepEqual(said(a), said(b))
    a.close(); b.close()
  })

  test('a desk of the same name with another number; one that only comes later is found when it does, and no desk stands for it', async () => {
    const [a, b] = await pair({ a: { 'desk-2': 'Site', 'desk-3': 'Obra' }, b: { 'desk-7': 'Site', 'desk-2': 'Casa', 'desk-3': 'Horta' } })
    const { id } = await a.store.create({ name: 'Mesas', filter: { desk: ['desk-2', 'desk-3'] }, pinDesk: 'desk-3' })
    await untilRest(a, b)
    assert.deepEqual([b.store.get(id)!.filter.desk, b.store.get(id)!.pinDesk], [['desk-7', 'fora:Obra'], 'fora:Obra'])
    await b.store.set(id, { view: 'list' })
    await untilRest(a, b)
    assert.deepEqual([a.store.get(id)!.filter.desk, a.store.get(id)!.pinDesk, a.store.get(id)!.view], [['desk-2', 'desk-3'], 'desk-3', 'list'], 'nothing is lost on the way back')
    b.desks({ 'desk-7': 'Site', 'desk-8': 'Obra', 'desk-9': 'Obra' })
    await b.travel.idle()
    assert.equal(b.store.get(id)!.pinDesk, 'fora:Obra', 'two of one name are not guessed')
    b.desks({ 'desk-7': 'Site', 'desk-8': 'Obra' })
    await b.travel.idle()
    assert.deepEqual([b.store.get(id)!.filter.desk, b.store.get(id)!.pinDesk], [['desk-7', 'desk-8'], 'desk-8'])
    assert.equal(await meet(a, b), 0)
    a.close(); b.close()
  })

  test('a desk closed here still goes by the name it had', async () => {
    const [a, b] = await pair({ a: { 'desk-2': 'Site' }, b: { 'desk-7': 'Site' } })
    const { id } = await a.store.create({ name: 'Mesa', filter: { desk: ['desk-2'] } })
    await untilRest(a, b)
    a.desks({})
    await a.again()
    await a.store.set(id, { view: 'list' })
    await untilRest(a, b)
    assert.deepEqual([b.store.get(id)!.filter.desk, b.store.get(id)!.view], [['desk-7'], 'list'])
    a.close(); b.close()
  })

  test('removed on one: gone from both to `.removed/`, and it does not come back', async () => {
    const [a, b, id] = await pair()
    await a.store.remove(id)
    await untilRest(a, b)
    await a.again(); await b.again()
    await untilRest(a, b)
    assert.deepEqual([a.store.list(), b.store.list()], [[], []])
    for (const h of [a, b]) assert.equal((await readdir(join(h.m.home, 'boards', '.removed'))).filter((n) => n.startsWith(id)).length, 1)
    a.close(); b.close()
  })

  test('a record that is not on the disk any more is told, removed nowhere, and comes back when she asks', async () => {
    const [a, b, id] = await pair()
    a.close()
    await fsIo.rename(join(a.m.home, 'boards', `${id}.json`), join(a.m.home, 'elsewhere.json'))
    await a.again()
    assert.deepEqual((await a.rest()).missing, [id])
    await untilRest(a, b)
    assert.equal(b.store.list().length, 1)
    assert.deepEqual((await a.travel.restore([id])).missing, [])
    assert.deepEqual(said(a), said(b))
    a.close(); b.close()
  })
})

describe('deliveries', () => {
  test('of the other machine: shown, not changed from here, and only its own machine warns of the order', async () => {
    const told: string[] = []
    const items = ['i_1', 'i_2'].map((id, n) => ({ id, number: n + 1, title: id, stage: 'doing', to: 'user', openedBy: 'user', tags: [], created: AT, updated: AT, withYou: 0, questions: 0, delivered: 0 }) as unknown as Summary)
    const noticing = async (m: Machine): Promise<{ h: House; orders: ReturnType<typeof createOrderNotices>; fire: () => void }> => {
      const due: (() => void)[] = []
      let h: House | undefined
      const orders = createOrderNotices({
        delivery: { deliver: async (slot: string) => { told.push(`${m.id} ${slot}`); return { state: 'sent', id: 'r' } }, pending: () => [], cancel: () => true } as never,
        reader: { door: { list: async (q) => ({ issues: q?.stage?.includes('doing') ? items : [], total: 2, counts: {}, broken: 0 }) as never }, now: () => clock },
        board: (id) => h!.store.get(id), log: () => {}, timers: { set: (f) => { due.push(f); return f }, clear: () => {} },
      })
      h = await house(m, { changed: (x, y) => { orders.touch(x, y) } })
      return { h, orders, fire: () => { for (const f of due.splice(0)) f() } }
    }
    const [A, B] = [await noticing(machine('machine-a')), await noticing(machine('machine-b'))]
    const [a, b] = [A.h, B.h]
    const { id } = await a.store.create({ name: 'Lista', filter: { mom: ['doing'] } })
    await a.store.set(id, { order: ['i_1', 'i_2'] })
    await a.store.setHands(id, [hand])
    await untilRest(a, b)
    assert.equal(b.store.get(id)!.hands![0]!.agent, 's_a@machine-a/knot')
    await setHands({ store: b.store }, { id, hands: [] })
    assert.equal(b.store.get(id)!.hands?.length, 1)
    await setHands({ store: b.store }, { id, hands: [{ ...hand, id: 'h_2', name: 'rivet' }] })
    await untilRest(a, b)
    assert.deepEqual(a.store.get(id)!.hands!.map((x) => x.agent), ['s_a', 's_a@machine-b/rivet'])
    A.fire(); B.fire()
    await Promise.all([A.orders.idle(), B.orders.idle()])
    told.length = 0
    await setHands({ store: b.store }, { id, hands: [] })
    await untilRest(a, b)
    A.fire(); B.fire()
    await b.store.set(id, { order: ['i_2', 'i_1'] })
    await untilRest(a, b)
    A.fire(); B.fire()
    await Promise.all([A.orders.idle(), B.orders.idle()])
    assert.deepEqual(told, ['machine-a s_a'])
    a.close(); b.close()
  })
})

describe('conflicts', () => {
  /** Both changed before they met. */
  async function clash(mine: Parameters<BoardsStore['set']>[1], theirs: Parameters<BoardsStore['set']>[1]): Promise<[House, House, string]> {
    const [a, b, id] = await pair()
    await a.store.set(id, mine); await b.store.set(id, theirs)
    await untilRest(a, b)
    return [a, b, id]
  }
  test('the view and the order: by rule, and no board is made', async () => {
    const [a, b, id] = await clash({ view: 'list', order: ['i_1'] }, { view: 'panel', order: ['i_2'] })
    assert.deepEqual(said(a), said(b))
    assert.deepEqual([b.store.get(id)!.view, b.store.get(id)!.order, b.store.list().length], ['list', ['i_1'], 1])
    a.close(); b.close()
  })
  test('the name: the one that lost is another board, the same on both, told where it lost and made once', async () => {
    const [a, b, id] = await clash({ name: 'Um' }, { name: 'Dois' })
    assert.deepEqual(names(a), ['Dois (outra versão)', 'Um'])
    assert.deepEqual(said(a), said(b))
    const s = await fine(b)
    assert.deepEqual(s.conflicts.map((c) => [c.id, b.store.get(c.beside)!.name]), [[id, 'Dois (outra versão)']])
    assert.deepEqual((await fine(a)).conflicts, [])
    await a.again(); await b.again()
    await untilRest(a, b)
    assert.equal(b.store.list().length, 2)
    assert.deepEqual((await b.travel.seen(id, s.conflicts[0]!.beside)).conflicts, [])
    a.close(); b.close()
  })
  test('the filter: likewise, under the name the board has', async () => {
    const [a, b, id] = await clash({ filter: { me: 'q' } }, { filter: { text: 'x' } })
    assert.deepEqual(said(a), said(b))
    const other = a.store.list().find((x) => x.id !== id)!
    assert.deepEqual([a.store.get(id)!.filter, other.filter, other.name], [{ me: 'q' }, { text: 'x' }, 'Meu dia (outra versão)'])
    a.close(); b.close()
  })
  test('removed there and renamed here: it goes, and the name she gave is in the other version', async () => {
    const [a, b, id] = await pair()
    await a.store.remove(id); await b.store.set(id, { name: 'Renomeado' })
    await untilRest(a, b)
    assert.deepEqual([names(a), names(b)], [['Renomeado (outra versão)'], ['Renomeado (outra versão)']])
    a.close(); b.close()
  })
  test('changed on both while the kind was off here: each part from who changed it, one board for what lost', async () => {
    const [a, b, id] = await pair()
    b.set('off')
    await b.store.set(id, { view: 'list', name: 'Daqui' })
    await b.store.setHands(id, [hand])
    await a.store.set(id, { filter: { me: 'q' }, name: 'De lá' })
    await a.rest(); await b.m.arrive(a.m)
    b.set('on')
    await untilRest(a, b)
    assert.deepEqual(names(a), ['Daqui (outra versão)', 'De lá'])
    const x = b.store.get(id)!
    assert.deepEqual([x.view, x.filter, x.hands?.map((h) => h.agent)], ['list', { me: 'q' }, ['s_a']])
    assert.equal(a.store.get(id)!.view, 'list')
    a.close(); b.close()
  })
})

describe('a cut', () => {
  /** What the machine `b` has to do in its next pass. */
  const cases: Record<string, () => Promise<[House, House]>> = {
    'sending': async () => { const [a, b, id] = await pair(); b.set('off'); await b.store.set(id, { name: 'X', view: 'list' }); return [a, b] },
    'a name that lost': async () => { const [a, b, id] = await pair(); await a.store.set(id, { name: 'Um' }); await b.store.set(id, { name: 'Dois' }); await a.rest(); await b.rest(); b.set('off'); await b.m.arrive(a.m); return [a, b] },
    'joining the two': async () => { const [a, b, id] = await pair(); b.set('off'); await b.store.set(id, { name: 'Dois', view: 'list' }); await a.store.set(id, { name: 'Um', filter: { me: 'q' } }); await a.rest(); await b.m.arrive(a.m); return [a, b] },
    'a removal': async () => { const [a, b, id] = await pair(); await a.store.remove(id); await a.rest(); b.set('off'); await b.m.arrive(a.m); return [a, b] },
  }
  for (const [what, make] of Object.entries(cases)) {
    test(`${what}: cut at each write, the next daemon ends as if it was not`, async () => {
      let whole: unknown
      for (let at = 0; at < 60; at++) {
        const [a, b] = await make()
        let n = 0
        await b.m.restart()
        const cut = (): void => { if (at > 0 && ++n >= at) throw new Error('cut') }
        // Both the disk of the machine and the synced folder stop at the same moment.
        const arm = (left: number): void => { for (let i = 1; i <= left; i++) b.m.beforeWrite(() => { cut() }, i) }
        arm(80)
        b.close()
        b.set('on')
        await b.again(cut)
        await b.travel.idle()
        const reached = n >= at
        b.close()
        b.m.restart()
        await b.again()
        await untilRest(a, b)
        const end = JSON.stringify([names(a), names(b), a.store.list().map((x) => [x.view, x.filter])])
        assert.deepEqual(said(a), said(b), `cut ${at}`)
        whole ??= end
        assert.equal(end, whole, `cut ${at}`)
        await fine(b)
        a.close(); b.close()
        if (at > 0 && !reached) { assert.ok(at > 3); return }
      }
      assert.fail('never reached the end')
    })
  }
})

describe('what stays', () => {
  test('a name or a filter with a finding: that board stays and says so, without the text; the rest goes; a doubtful one goes when she allows', async () => {
    const [a, b] = await pair()
    const secret = `ghp_${'a1B2c3D4e5'.repeat(4).slice(0, 36)}`
    const sure = await a.store.create({ name: `chave ${secret}` })
    const doubt = await a.store.create({ name: 'Acesso', filter: { text: 'senha=Tr0ub4dor&3x' } })
    await a.store.create({ name: 'Limpo' })
    const s = await a.rest()
    assert.deepEqual(s.held.map((h) => h.id).sort(), [sure.id, doubt.id].sort())
    assert.ok(!JSON.stringify(s.held.map((h) => [h.why, h.findings])).includes(secret))
    assert.match(s.held.find((h) => h.id === sure.id)!.why, /^o nome do quadro parece/)
    await untilRest(a, b)
    assert.deepEqual(names(b), ['Limpo', 'Meu dia'])
    for (const f of await everything(a.m.folder)) assert.ok(!(await readFile(join(a.m.folder, f), 'utf8')).includes(secret), f)
    const f = (id: string): string => s.held.find((h) => h.id === id)!.findings[0]!.id
    await assert.rejects(a.travel.allow(sure.id, f(sure.id)), /tire o segredo/)
    assert.deepEqual((await a.travel.allow(doubt.id, f(doubt.id))).held.map((h) => h.id), [sure.id])
    await a.store.set(sure.id, { name: 'chave' })
    await untilRest(a, b)
    assert.deepEqual(names(b), ['Acesso', 'Limpo', 'Meu dia', 'chave'])
    a.close(); b.close()
  })
  test('what is on its way is told until the send, and by the event', async () => {
    const h = await house(machine('machine-a'))
    const { id } = await h.store.create({ name: 'A' })
    assert.deepEqual((await h.rest()).sending, [id])
    await h.m.sent()
    await h.travel.idle()
    assert.deepEqual((await h.travel.look()).sending, [])
    await new Promise((r) => { setImmediate(r) })
    assert.deepEqual([h.events.some((e) => e.sending.includes(id)), h.events.at(-1)!.sending], [true, []])
    h.close()
  })
})

test('the extension: the setting is read at each act, the request `travel` starts what she just allowed, and the state goes to the person', async () => {
  const m = machine('machine-a')
  let settings: unknown = { sync: { travel: true } }
  const heard = new Set<() => void>()
  const none = { dispose: () => {} }
  const handlers = new Map<string, (a: unknown, c: unknown) => Promise<any>>()
  const events: { name: string; payload: any; to?: string }[] = []
  let started = (): void => {}
  const api = {
    io: fsIo, home: m.home, synced: m.synced, log: () => {}, settings: { get: () => settings, onDidChange: (l: () => void) => { heard.add(l); return { dispose: () => { heard.delete(l) } } } }, slots: { get: () => undefined }, verbs: { register: () => none, instructions: () => none },
    desks: { map: () => ({ desks: [], drawer: [] }), ready: Promise.resolve(), onDidChange: () => none }, onStarted: (l: () => void) => { started = l; return none },
    events: { emit: (name: string, payload: unknown, o?: { to?: string }) => { events.push({ name, payload, ...o }) } },
    requests: { handle: (n: string, f: never) => { handlers.set(n, f); return none }, onConnClosed: () => none },
  } as unknown as TetherDaemon
  const offs = wire(api, () => Promise.resolve({ onChange: () => () => {}, list: async () => ({ issues: [], total: 0 }) } as never))
  started()
  const ask = (name: string, args: unknown = {}): Promise<any> => handlers.get(name)!(args, { client: 'app', conn: 1 })
  const { board } = await ask('create', { name: 'A' })
  assert.equal((await ask('travel')).kind, 'ask')
  await assert.rejects(ask('travel-restore', { ids: [board.id] }), /não viajam/)
  assert.deepEqual(await everything(m.home), [`boards/${board.id}.json`])
  const { TRAVEL_KIND_KEYS } = await import('../../extensions/sync/manifest.ts')
  settings = { sync: { travel: true, [TRAVEL_KIND_KEYS.boards]: true } }
  assert.equal((await ask('travel')).kind, 'on')
  /** No pass runs, and the last state told is the state there is: nothing is left to be said. */
  const rest = async (): Promise<void> => {
    for (const end = Date.now() + 30_000; ;) {
      const now = await ask('travel')
      const last = events.findLast((e) => e.name === 'travel')?.payload
      if (!now.running && JSON.stringify(last) === JSON.stringify(now)) return
      assert.ok(Date.now() < end, `it never rests: told ${JSON.stringify(last)}, is ${JSON.stringify(now)}`)
      await new Promise((r) => { setTimeout(r, 5) })
    }
  }
  await rest()
  const told = events.find((e) => e.name === 'travel')!
  assert.deepEqual([told.payload.sending, told.to], [[board.id], 'person'])

  // Changed by anybody, with no request: each transition, and another setting that costs nothing.
  const sent = async (): Promise<number> => (await m.synced.list('registros')).filter((f) => f.path.endsWith('/registro.json')).length
  const say = async (sync: unknown): Promise<void> => { settings = { sync }; for (const l of [...heard]) l(); await rest() }
  const kinds = (): string[] => events.filter((e) => e.name === 'travel').map((e) => e.payload.kind)
  await say({ travel: false, [TRAVEL_KIND_KEYS.boards]: true })
  assert.equal(kinds().at(-1), 'off')
  await ask('create', { name: 'B' })
  await say({ travel: true })
  assert.deepEqual([kinds().at(-1), await sent()], ['ask', 1])
  await say({ travel: true, [TRAVEL_KIND_KEYS.boards]: true })
  assert.equal(await sent(), 2)
  const before = events.length
  await say({ travel: true, [TRAVEL_KIND_KEYS.boards]: true, other: 1 })
  assert.equal(events.length, before)
  for (const o of offs) o.dispose()
  assert.equal(heard.size, 0)
})
