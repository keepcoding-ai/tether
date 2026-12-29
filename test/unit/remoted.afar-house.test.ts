// The family `house` of the screen afar, through a real House (remoted.house-bench.ts) on seeded slots, desks, objects and
// pause that are full of paths. Proved here:
// - no seeded path is in any answer or event of the family, whatever the field it was put in, and no field out of the lists;
// - a device gets each thing whole by a read and then only what changed, with nothing sent to who did not read;
// - `seen` goes as the person's own act, and an unlisted request is refused by the house even when the page sends it.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { HOUSE_CODES, HOUSE_EVT, HOUSE_RESULTS, houseAsk } from '../../src/remote/afar/house.ts'
import { board, issueDoc, issueSummary } from '../../src/remote/afar/items-shapes.ts'
import { opByCode, OPS, RES_STATUS, toHex } from '../../src/remote/index.ts'
import { READ_BODY_MAX } from '../../src/remote/projection.ts'
import { pipeActs } from '../../src/remoted/acts.ts'
import { Changes, parts } from '../../src/remoted/afar/kinds.ts'
import { houseFamily, withSavedLabels } from '../../src/remoted/afar/house.ts'
import { AttentionView } from '../../src/remoted/attention.ts'
import { remoteMayAct } from '../../src/remoted/reach.ts'
import { ReadError, type PipeReads } from '../../src/remoted/reads.ts'
import { actId, ORIGIN, registerAndUnlock } from './remoted.authenticator.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'

const HOME = 'C:\\Users\\ana'
/** Each word is only ever inside a path, never its last name: one of them on the wire is a path that crossed. */
const MARKERS = ['Users', 'segredo-dir', 'segredo-mnt', 'segredo-rede', 'C:', 'D:', '~\\\\', '~/']
const DIR = `${HOME}\\segredo-dir\\obra`
const POSIX = '/mnt/segredo-mnt/obra'
const UNC = '\\\\srv\\segredo-rede\\obra'
const AT = '2026-12-28T10:00:00.000Z'

const slot = (o: Record<string, unknown> & { slotId: string }): SlotState => ({
  kind: 'claude', cwd: DIR, status: 'running', folder: DIR, title: `npm - ${DIR}`, name: `obra em ${POSIX}`, pid: 4242, memoryMB: 900,
  binding: { sessionId: 'sess-1', file: `${DIR}\\log.jsonl`, confirmed: true }, error: { code: 'spawn', message: `não abriu ${UNC}` },
  profileId: 'p-1', profileName: 'Rápido', desk: { id: 'd-1', name: DIR }, paneRequest: { cwd: DIR }, env: { TOKEN: 'segredo-env' }, ...o,
} as unknown as SlotState)

const map = (o: Partial<DeskMap> = {}): DeskMap => ({
  desks: [
    { id: 'd-1', name: DIR, kind: 'queue', panes: [
      { id: 'a1', type: 'terminal', title: DIR }, { id: 'note:abc', type: 'note', title: POSIX, file: `${DIR}\\nota.md` },
    ], frames: [{ id: 'f1', groups: [{ id: 'g1', panes: ['a1', 'note:abc'] }] }] },
    { id: 'd-2', name: 'Dormindo', kind: 'queue', asleep: true, panes: [{ id: 'b1', type: 'terminal', title: `vim ${UNC}`, asleep: true }] },
  ],
  drawer: [{ id: 'c1', type: 'terminal', title: 'file:///D:/segredo-dir/x.html' }], onScreen: 'd-1', ...o,
} as unknown as DeskMap)

const OBJECTS = { desk: { 'd-1': { owner: { owner: 'a1', since: AT, givenBy: 'user', folder: DIR }, inventory: { b1: true, [DIR]: true }, last: { path: DIR } } }, pane: { b1: { being: { name: DIR }, frozen: { since: AT, author: 'a1', why: DIR } } } }
const PAUSE = { v: 1, id: 'b-1', createdAt: AT, state: 'paused', file: DIR, entries: [{ slotId: 'a1', kind: 'claude', state: 'stopped', seen: 'working', since: AT, sessionId: 'sess-1', phrase: `escrevendo ${DIR}\\x.ts`, note: `parei em ${POSIX}`, history: [{ at: AT, why: DIR }] }] }

const clean = (what: string, v: unknown): void => {
  const s = JSON.stringify(v)
  for (const m of [...MARKERS, 'segredo-env', 'sess-1', '4242', 'log.jsonl', 'nota.md']) assert.equal(s.includes(m), false, `${what} carries ${m}: ${s}`)
}

describe('the family house of the screen afar', () => {
  test('its lines: code, scope, presence, gesture and whether they change state', () => {
    assert.deepEqual(OPS.filter((l) => l.code >>> 8 === 0x09).map((l) => [l.code, l.name, l.scope, l.presence, l.gesture, l.mutates]), [
      ...['slots', 'desks', 'names', 'objects', 'pause', 'habits', 'extensions', 'profiles'].map((n, i) => [0x0900 + i, `house.${n}`, 'regency:read', 'unlocked', false, false]),
      [0x0908, 'house.asks', 'attention', 'unlocked', false, false],
      [0x0909, 'house.procs', 'manage:procs', 'unlocked', false, false],
      [0x090a, 'house.labels', 'regency:read', 'unlocked', false, false],
      [0x0910, 'house.seen', 'attention', 'unlocked', false, true],
      [0x0911, 'house.unseen', 'attention', 'unlocked', true, true],
      [0x0912, 'house.ask-answer', 'attention', 'unlocked', true, true],
      ...['start', 'resume', 'cancel'].map((n, i) => [0x0913 + i, `house.pause-${n}`, 'manage:agents', 'unlocked', true, true]),
      [0x0916, 'house.pause-remove', 'manage:agents', 'per-act', true, true],
      [0x0917, 'house.pause-more', 'manage:agents', 'unlocked', true, true],
    ])
  })

  let bench: HouseBench
  let s: DeviceSession
  const attention = new AttentionView()
  const sent: Record<string, unknown>[] = []
  let breaks: Error | undefined
  const acts = pipeActs(async (msg) => {
    sent.push({ ...msg })
    if (breaks) throw breaks
    switch (msg.t) {
      case 'desks-get': return { desks: map() }
      case 'object-get': return { objects: OBJECTS }
      case 'pause-get': return { pause: PAUSE }
      case 'agent-names': return { agentNames: { a1: 'fora', z9: DIR, old: 'Antiga' } }
      case 'habits': return { habits: { desk: { folders: [DIR], profiles: ['p-1'], note: { id: 'other', folder: DIR } }, global: { folders: [POSIX], profiles: [DIR, 'p-2'] } } }
      default: return {}
    }
  })
  const get = async (op: keyof typeof HOUSE_CODES, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const r = await s.request(HOUSE_CODES[op], body)
    assert.equal(r.status, RES_STATUS.ok, `${op}: ${JSON.stringify(r)}`)
    clean(op, r.body)
    return r.body
  }
  const events = (from: number, code: number): Record<string, unknown>[] => s.events.slice(from).filter((e) => e.evt === code).map((e) => { clean(`event ${code}`, e.body); return e.body })
  const say = (sl: SlotState): void => { attention.state(sl); bench.house.afarNews({ t: 'slot', slotId: sl.slotId }) }
  /** An event without its marks (remote.web-lists.test.ts proves them). */
  const told = ({ from: _f, mark: _m, ...e }: Record<string, unknown>): Record<string, unknown> => e
  const quiet = (): Promise<void> => new Promise((r) => setTimeout(r, 350))

  before(async () => {
    attention.reset([slot({ slotId: 'a1' }), slot({ slotId: 'b1', status: 'exited', cwd: POSIX, folder: undefined })])
    bench = await startHouseBench({ acts, attention, origin: ORIGIN, userHome: HOME, catalog: [{ extension: 'note', kind: 'paneType', id: 'note', use: 'item' }, { extension: 'claude', kind: 'feature', id: 'claude', use: 'direct', title: 'Claude' }] })
    await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
  })
  after(async () => { await bench?.stop() })

  test('nothing is told of the family to who read nothing', async () => {
    const from = s.events.length
    say(slot({ slotId: 'a1', turn: 'busy' }))
    bench.house.afarNews({ t: 'desks', map: map() })
    await quiet()
    assert.deepEqual(s.events.slice(from).filter((e) => e.evt >> 8 === 0x09), [])
  })

  test('the slots: the folder by its name, the titles and names without a path, and nothing out of the list', async () => {
    const { slots } = await get('house.slots') as { slots: Record<string, unknown>[] }
    assert.deepEqual(slots.map((x) => [x.slotId, x.cwd, x.title, x.name]), [['a1', 'obra', 'npm - obra', 'obra em obra'], ['b1', 'obra', 'npm - obra', 'obra em obra']])
    assert.deepEqual(slots[0]!.desk, { id: 'd-1', name: 'obra' })
    assert.deepEqual(slots[0]!.error, { code: 'spawn', message: 'não abriu obra' })
    for (const k of ['folder', 'binding', 'pid', 'memoryMB', 'paneRequest', 'env']) assert.equal(k in slots[0]!, false, k)
  })

  test('the desks: frames and panes by id, no file; the rest of the map with the first page', async () => {
    const d = await get('house.desks') as { desks: { id: string; name: string; asleep?: true; panes: Record<string, unknown>[] }[]; rest: Record<string, unknown> }
    assert.deepEqual(d.desks.map((x) => [x.id, x.name, x.asleep]), [['d-1', 'obra', undefined], ['d-2', 'Dormindo', true]])
    assert.deepEqual(d.desks[0]!.panes, [{ id: 'a1', type: 'terminal', title: 'obra' }, { id: 'note:abc', type: 'note', title: 'obra' }])
    assert.deepEqual([d.rest.order, d.rest.onScreen], [['d-1', 'd-2'], 'd-1'])
  })

  test('the objects: only the keys of the closed list, each field by field', async () => {
    const { objects } = await get('house.objects', { ext: 'for-agents' }) as { objects: { id: string; key: string; value: unknown }[] }
    assert.deepEqual(objects.map((o) => [o.id, o.key, o.value]), [
      ['d-1', 'owner', { owner: 'a1', since: AT, givenBy: 'user' }], ['d-1', 'inventory', { b1: true }],
      ['b1', 'being', { name: 'obra' }], ['b1', 'frozen', { since: AT, author: 'a1' }],
    ])
    assert.equal((await s.request(HOUSE_CODES['house.objects'], { ext: 'channels' })).status, RES_STATUS.badRequest)
  })

  test('the pause, the habits, the names, the profiles and the extensions', async () => {
    const { pause } = await get('house.pause') as { pause: { entries: Record<string, unknown>[] } }
    assert.deepEqual([pause.entries[0]!.phrase, pause.entries[0]!.note], ['escrevendo x.ts', 'parei em obra'])
    assert.equal(pause.entries[0]!.seen, 'working', 'what the screen showed after the order crosses')
    assert.deepEqual(await get('house.habits', { deskId: 'd-1' }), { habits: { desk: { folders: [], profiles: ['p-1'] }, global: { folders: [], profiles: ['p-2'] } } })
    assert.deepEqual(await get('house.names'), { names: { z9: 'obra', old: 'Antiga' } })
    assert.deepEqual(await get('house.profiles'), { profiles: [{ id: 'p-1', name: 'Rápido', agent: 'claude' }] })
    assert.deepEqual(await get('house.extensions'), { active: ['claude', 'note'] })
  })

  test('from then on only what changed: one slot, one desk, one key; what no device sees sends nothing', async () => {
    let from = s.events.length
    say(slot({ slotId: 'a1', turn: 'busy', background: 1, memoryMB: 901 }))
    await until(() => events(from, HOUSE_EVT.houseSlots.code)[0], 3_000, 'the slot')
    assert.deepEqual((events(from, HOUSE_EVT.houseSlots.code)[0]!.slots as { slotId: string }[]).map((x) => x.slotId), ['a1'])
    from = s.events.length
    say(slot({ slotId: 'a1', turn: 'busy', background: 1, memoryMB: 950 }))
    await quiet()
    assert.deepEqual(events(from, HOUSE_EVT.houseSlots.code), [], 'its memory is not told')
    from = s.events.length
    const m = map()
    m.desks[1]!.name = 'Acordada'
    bench.house.afarNews({ t: 'desks', map: m })
    await until(() => events(from, HOUSE_EVT.houseDesks.code).find((e) => (e.desks as { name: string }[]).some((d) => d.name === 'Acordada')), 3_000, 'the desk')
    from = s.events.length
    const n = structuredClone(m)
    n.desks[1]!.name = 'De novo'
    bench.house.afarNews({ t: 'desks', map: n })
    await until(() => events(from, HOUSE_EVT.houseDesks.code)[0], 3_000, 'the desk again')
    assert.deepEqual(told(events(from, HOUSE_EVT.houseDesks.code)[0]!), { desks: [{ id: 'd-2', name: 'De novo', kind: 'queue', panes: [{ id: 'b1', type: 'terminal', asleep: true, title: 'vim obra' }], asleep: true }] })
    from = s.events.length
    bench.house.afarNews({ t: 'object', ext: 'for-agents', kind: 'pane', id: 'b1', key: 'hand', value: { with: 'user', why: DIR, by: 'typing', since: AT } })
    bench.house.afarNews({ t: 'object', ext: 'for-agents', kind: 'pane', id: 'b1', key: 'frozen' })
    bench.house.afarNews({ t: 'object', ext: 'for-agents', kind: 'pane', id: 'b1', key: 'last', value: DIR })
    bench.house.afarNews({ t: 'object', ext: 'other', kind: 'pane', id: 'b1', key: 'hand', value: DIR })
    await until(() => events(from, HOUSE_EVT.houseObjects.code)[0], 3_000, 'the keys')
    assert.deepEqual(events(from, HOUSE_EVT.houseObjects.code).map(told), [{ objects: [
      { ext: 'for-agents', kind: 'pane', id: 'b1', key: 'hand', value: { with: 'user', why: 'taken', by: 'typing', since: AT } },
      { ext: 'for-agents', kind: 'pane', id: 'b1', key: 'frozen' },
    ] }])
    from = s.events.length
    bench.house.afarNews({ t: 'pause', batch: { ...PAUSE, state: 'resuming' } })
    await until(() => events(from, HOUSE_EVT.housePause.code)[0], 3_000, 'the pause')
    attention.removed('b1')
    bench.house.afarNews({ t: 'slot', slotId: 'b1' })
    await until(() => events(from, HOUSE_EVT.houseSlots.code).find((e) => (e.gone as string[]).includes('b1')), 3_000, 'the slot gone')
  })

  test('seen is one message with the slot alone, and an odd one never leaves', async () => {
    sent.length = 0
    assert.equal((await s.request(HOUSE_CODES['house.seen'], { slotId: 'a1' }, { actId: actId() })).status, RES_STATUS.ok)
    assert.equal((await s.request(HOUSE_CODES['house.unseen'], { slotId: 'a1', off: true }, { actId: actId() })).status, RES_STATUS.ok)
    assert.deepEqual(sent, [{ t: 'seen', slotId: 'a1' }, { t: 'unseen', slotId: 'a1', off: true }])
    assert.equal((await s.request(HOUSE_CODES['house.seen'], { slotId: DIR }, { actId: actId() })).status, RES_STATUS.badRequest)
    assert.equal((await s.request(HOUSE_CODES['house.seen'], { slotId: 'a1', by: 'x' }, { actId: actId() })).status, RES_STATUS.badRequest)
    assert.equal(sent.length, 2)
  })

  test('the pause takes a deadline of a second to an hour, and none; anything else never leaves', async () => {
    sent.length = 0
    const start = (body: Record<string, unknown>) => s.request(HOUSE_CODES['house.pause-start'], body, { actId: actId() })
    assert.equal((await start({ deadlineMs: 1000 })).status, RES_STATUS.ok)
    assert.equal((await start({})).status, RES_STATUS.ok)
    for (const deadlineMs of [999, 3_600_001, 1500.5, '1000', null, -1]) assert.equal((await start({ deadlineMs })).status, RES_STATUS.badRequest, String(deadlineMs))
    assert.equal((await start({ slotIds: ['a1'] })).status, RES_STATUS.badRequest)
    assert.deepEqual(sent, [{ t: 'pause-start', deadlineMs: 1000 }, { t: 'pause-start' }])
    for (const deadlineMs of [999, 3_600_001, '1000']) assert.equal(remoteMayAct({ t: 'pause-start', deadlineMs }), false)
  })

  test('a pause of 1500 agents is told whole, within one answer: who counts them counts right', () => {
    const entries = Array.from({ length: 1500 }, (_, i) => ({ slotId: `slot-${i}`, kind: 'claude', state: i < 1200 ? 'stopped' : 'preparing', since: AT, phrase: 'ção '.repeat(70), note: 'ção '.repeat(70), deadlineAt: AT, interruptedAt: AT }))
    const all = HOUSE_RESULTS['house.pause']({ batch: { ...PAUSE, entries }, home: HOME }) as { pause: { entries: Record<string, unknown>[] } }
    const { pause } = all
    assert.equal(pause.entries.length, 1500)
    assert.equal(pause.entries.filter((e) => e.state === 'stopped').length, 1200)
    const some = HOUSE_RESULTS['house.pause']({ batch: { ...PAUSE, entries: entries.slice(0, 800) }, home: HOME }) as typeof all
    assert.ok(some.pause.entries[0]!.phrase && some.pause.entries[799]!.deadlineAt, 'with room, their words and their times go too')
    assert.ok(Buffer.byteLength(JSON.stringify({ pause })) <= READ_BODY_MAX, `${Buffer.byteLength(JSON.stringify({ pause }))} bytes`)
  })

  test('a pipe that breaks once the act left is `unsure`, the same on every repeat and sent once; before it left, or a code of tetherd, is not', async () => {
    const PAUSE_OP = HOUSE_CODES['house.pause-start'], MORE = HOUSE_CODES['house.pause-more']
    const unsure = { status: RES_STATUS.failed, body: { error: 'unsure' } }, failed = { status: RES_STATUS.failed, body: { error: 'failed' } }
    const ask = (op: number, body: Record<string, unknown>, id = actId()) => s.request(op, body, { actId: id })
    try {
      for (const [op, body] of [[PAUSE_OP, {}], [MORE, { slotId: 'a1', accept: true }]] as const) {
        sent.length = 0
        breaks = new Error('a conexão fechou')
        const id = actId()
        assert.deepEqual(await ask(op, body, id), unsure)
        assert.equal(bench.audits().at(-1)!.result, 'unsure')
        breaks = undefined
        assert.deepEqual(await ask(op, body, id), unsure)
        assert.equal(sent.length, 1)
      }
      breaks = Object.assign(new Error('não'), { code: 'some-new-code' })
      assert.deepEqual(await ask(PAUSE_OP, {}), failed, 'tetherd answered: a code nobody maps')
      breaks = new Error('a conexão fechou')
      assert.deepEqual(await s.request(HOUSE_CODES['house.habits'], {}), failed, 'a read')
      // The mark is the same when repeated: said, and not remembered.
      const id = actId()
      assert.deepEqual(await ask(HOUSE_CODES['house.unseen'], { slotId: 'a1' }, id), unsure)
      breaks = undefined
      assert.equal((await ask(HOUSE_CODES['house.unseen'], { slotId: 'a1' }, id)).status, RES_STATUS.ok)
    } finally { breaks = undefined }
  })

  test('what has no line is refused by the house: a code of the range, a type of the pipe, a field more', async () => {
    sent.length = 0
    for (const code of [0x0918, 0x09ff, 0x0aff, 0x0bff, 0x0cff]) {
      assert.equal(opByCode(code), undefined)
      assert.equal((await s.request(code, { t: 'object-set' }, { actId: actId() })).status, RES_STATUS.unknownOp)
    }
    assert.equal((await s.request(HOUSE_CODES['house.desks'], { t: 'desk-map' })).status, RES_STATUS.badRequest)
    assert.deepEqual(sent, [])
    for (const m of [{ t: 'object-set', ext: 'for-agents' }, { t: 'desk-map' }, { t: 'object-get', ext: 'channels' }, { t: 'habit' }, { t: 'seen', slotId: 'a', by: 'x' }]) assert.equal(remoteMayAct(m as never), false, m.t)
  })

  test('without the scope each line is refused, and its events stop', async () => {
    const id = toHex(bench.device.result!.deviceId)
    const d = bench.registry.get(id)!
    const all = [...d.scopes]
    const wear = (scopes: string[]): void => { d.scopes = scopes; bench.house.upsertDevice(structuredClone(d)) }
    wear(all.filter((x) => x !== 'regency:read'))
    for (const op of ['house.slots', 'house.desks', 'house.objects', 'house.pause'] as const) assert.equal((await s.request(HOUSE_CODES[op], {})).status, RES_STATUS.noScope, op)
    const from = s.events.length
    say(slot({ slotId: 'a1', name: 'outra' }))
    await quiet()
    assert.deepEqual(events(from, HOUSE_EVT.houseSlots.code), [])
    wear(all)
  })
})

describe('a text that is only shown goes without the home; what the person sends back goes as written', () => {
  const P = `${HOME}\\segredo-dir\\a.md`, OUT = '~\\segredo-dir\\a.md'

  test('an ask: its words cleaned, line by line; its ids and the text she edits as they are', () => {
    const a = houseAsk({
      id: 'k1', kind: 'question', slotId: 'a1', title: `Leio ${P}?`, body: `em /home/bia\nlinha 2\n${P}`, options: [{ id: 'o1', label: P }], actions: [{ id: 'x', label: P, hint: P }],
      advanced: { details: P, options: [{ id: 'f', label: P, type: 'text', value: P, placeholder: P }, { id: 's', label: 'S', type: 'select', value: 'c', choices: [{ id: 'c', label: P }] }] },
    }, HOME)!
    assert.equal(a.title, `Leio ${OUT}?`)
    assert.equal(a.body, `em ~\nlinha 2\n${OUT}`, 'a path takes nothing of the next line')
    assert.deepEqual(a.options, [{ id: 'o1', label: OUT }])
    assert.deepEqual(a.actions, [{ id: 'x', label: OUT, hint: OUT }])
    assert.deepEqual(a.advanced, { details: OUT, options: [{ id: 'f', label: OUT, type: 'text', value: P, placeholder: OUT }, { id: 's', label: 'S', type: 'select', choices: [{ id: 'c', label: OUT }], value: 'c' }] })
  })

  test('an issue: what is shown, the files by their names, and what is edited', () => {
    const summary = { id: 'i_abc1234', number: 7, title: P, stage: 'doing', updated: AT, now: P, question: P, outcome: P, delivery: { id: 'd1', text: P, file: P } }
    const s = issueSummary(summary, HOME) as Record<string, unknown>
    assert.deepEqual([s.title, s.now, s.question, s.outcome, s.delivery], [P, OUT, OUT, OUT, { id: 'd1', text: OUT, file: 'a.md' }])
    const { head, rows } = issueDoc({
      summary, description: P, block: P, visionChange: { at: AT, why: P, before: P }, attachments: [{ name: P }],
      questions: [{ id: 'q1', state: 'open', text: P, detail: P, suggestion: P, options: [P] }], yours: [{ id: 'y1', text: P }],
      deliverables: [{ id: 'd1', state: 'delivered', text: P, description: P, note: P, file: P, passlist: [{ id: 'c1', text: P }] }],
    }, HOME)!
    assert.deepEqual([head.description, head.block, head.visionChange, head.attachments], [P, P, { at: AT, why: OUT, before: P }, [{ name: 'a.md' }]])
    assert.deepEqual(rows.map((r) => r.item), [
      { id: 'q1', state: 'open', text: OUT, detail: OUT, suggestion: P, options: [P] }, { id: 'y1', text: P },
      { id: 'd1', state: 'delivered', text: OUT, description: OUT, note: OUT, file: 'a.md', passlist: [{ id: 'c1', text: OUT }] },
    ])
    assert.equal((board({ id: 'b_aaaaaaa', name: P, view: 'list', filter: {}, rev: 1 }, HOME) as { name: string }).name, P)
  })
})

describe('the catalog of labels, with the Regency off at the PC', () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-labels-'))
  after(() => { rmSync(home, { recursive: true, force: true }) })
  const label = (id: string, name: string) => ({ id, name, color: 'blue', icon: 'bug', path: DIR })
  const save = (labels: unknown, file = 'layout.json'): void => { writeFileSync(join(home, file), JSON.stringify({ v: 4, desks: [{ name: DIR }], labels })) }
  const off = async (): Promise<unknown> => { throw new ReadError('refused', 'unknown-request') }

  /** The family alone, on a clock the test moves; `reads` counts how many times the tree was asked. */
  const bench = (tree: () => Promise<unknown>, at = home) => {
    let now = 1_000_000
    const slots: SlotState[] = []
    const b = { reads: 0 }
    const pipe: PipeReads = { read: async () => { b.reads++; return tree() } }
    const f = houseFamily({ reads: withSavedLabels(pipe, at), slots: () => slots, extensions: [], home: HOME, now: () => now, log: () => {} } as never)
    const cut = (src: unknown): unknown => { const v = HOUSE_RESULTS['house.labels'](src as never) as { labels?: unknown }; clean('labels', v); return v.labels }
    return Object.assign(b, {
      family: f, later: (ms = 10_000) => { now += ms },
      get: async () => { const a = await f.serve('house.labels', {}, () => false, [], 'd1'); assert.ok(a.ok); return cut(a.src) },
      wear: (...labels: string[]) => { slots[0] = slot({ slotId: 'a1', labels }); f.news({ t: 'slot', slotId: 'a1' }) },
      /** A tick, what it began to read, and the next tick: the labels told, if any. */
      tick: async (): Promise<unknown[]> => {
        const take = () => f.take(now, (n) => n === HOUSE_EVT.houseLabels.name).map((d) => cut(d.src))
        const first = take()
        await new Promise((r) => setTimeout(r, 40))
        return [...first, ...take()]
      },
    })
  }

  test('they come from the saved arrangement: id, name and colour, nothing else of the file', async () => {
    save([label('l-1', 'Obra'), { id: 'l-2', name: 'Sem cor' }])
    assert.deepEqual(await bench(off).get(), [{ id: 'l-1', name: 'Obra', color: 'blue' }])
    assert.deepEqual(await bench(async () => ({ input: { desks: { desks: [] } } })).get(), [{ id: 'l-1', name: 'Obra', color: 'blue' }], 'a tree with no catalog')
  })

  test('an id the catalog lacks, or another map, reads it again after the gap; one nobody saved is looked for twice and left', async () => {
    save([label('l-1', 'Obra')])
    const b = bench(off)
    await b.get()
    b.wear('l-1')
    b.later()
    assert.deepEqual([await b.tick(), b.reads], [[], 1], 'a known one reads nothing')
    b.wear('l-1', 'l-9')
    assert.deepEqual([await b.tick(), b.reads], [[], 2], 'worn before the app saved it')
    save([label('l-1', 'Obra'), label('l-9', 'Nova')])
    assert.deepEqual([await b.tick(), b.reads], [[], 2], 'not before the gap')
    b.later()
    assert.deepEqual([await b.tick(), b.reads], [[[{ id: 'l-1', name: 'Obra', color: 'blue' }, { id: 'l-9', name: 'Nova', color: 'blue' }]], 3])
    b.wear('l-gone')
    for (let i = 0; i < 4; i++) { b.later(); b.wear('l-gone'); await b.tick() }
    assert.equal(b.reads, 5, 'a deleted label is not looked for for ever')
    save([label('l-1', 'Outra')])
    b.family.news({ t: 'desks', map: map() })
    b.later()
    assert.deepEqual(await b.tick(), [[{ id: 'l-1', name: 'Outra', color: 'blue' }]])
  })

  test('with the Regency on the tree is the only source, and only its own word reads it again', async () => {
    save([label('l-1', 'Do arquivo')])
    const b = bench(async () => ({ input: { desks: { labels: [label('l-5', 'Da árvore')] } } }))
    const own = [{ id: 'l-5', name: 'Da árvore', color: 'blue' }]
    assert.deepEqual(await b.get(), own)
    b.wear('l-1')
    b.family.news({ t: 'desks', map: map() })
    b.later()
    await b.tick()
    assert.deepEqual([await b.get(), b.reads], [own, 1])
    b.family.news({ t: 'ext-event', ext: 'regency', name: 'tree.changed', payload: {} })
    await b.tick()
    assert.equal(b.reads, 2)
  })

  test('a broken file gives its copy; with neither there are no labels; any other refusal is still one', async () => {
    writeFileSync(join(home, 'layout.json'), '{ "labels": [')
    save([label('l-3', 'Da cópia')], 'layout.json.bak')
    assert.deepEqual(await bench(off).get(), [{ id: 'l-3', name: 'Da cópia', color: 'blue' }])
    writeFileSync(join(home, 'layout.json.bak'), 'nada')
    assert.equal(await bench(off).get(), undefined)
    assert.equal(await bench(off, join(home, 'nao-ha')).get(), undefined)
    await assert.rejects(bench(async () => { throw new ReadError('timeout') }).get(), ReadError)
  })
})

describe('what is told by what changed', () => {
  test('a reader that saw it between two ticks is told when it goes back to what was last told', () => {
    let now = 'A'
    const c = new Changes<string>()
    c.mark('x')
    assert.deepEqual(c.take(() => now).changed, ['A'])
    now = 'B'; c.mark('x')
    c.read() // somebody reads B, not told yet
    now = 'A'; c.mark('x')
    assert.deepEqual(c.take(() => now).changed, ['A'])
    c.mark('x')
    assert.deepEqual(c.take(() => now).changed, [])
  })

  test('the parts of an event each fit; a row longer than one goes alone', () => {
    assert.deepEqual(parts(['aa', 'bb', 'c'.repeat(30), 'd'], 12), [['aa', 'bb'], ['c'.repeat(30)], ['d']])
  })
})
