// The notes and previews open in a pane, from afar (tether de bolso, item 6). Proved here:
// - the arguments (src/remote/items.ts): a pane by its id, a base of its shape, a text within the ceiling; never a path;
// - the projectors (src/remote/projection.ts): every field by its rule, so a path the source carried never goes;
// - a real House: the gate by `items` / `items:write`, the pairs of the note extension, the refusals by code, and
//   `items.changed` {kind: 'note'} from the extension's `note` event.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { OP_CODES, RES_STATUS, toHex } from '../../src/remote/index.ts'
import { itemsArgs, itemsChangedOf, NOTE_FILE_MAX } from '../../src/remote/items.ts'
import { READ_BODY_MAX, resultBody } from '../../src/remote/projection.ts'
import { EVT, OPS } from '../../src/remote/scopes.ts'
import { EXT_READS, EXT_WRITES } from '../../src/remoted/reach.ts'
import { ITEMS_NOTICE_GAP_MS } from '../../src/remoted/feeds.ts'
import { pipeReads } from '../../src/remoted/reads.ts'
import { pipeWrites } from '../../src/remoted/writes.ts'
import { actId, ORIGIN, registerAndUnlock } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'

const HOME = 'C:\\Users\\guga'
const FILE = `${HOME}\\obra\\plano.md`
const BASE = 'a'.repeat(64)
const json = (b: Uint8Array): Record<string, any> => JSON.parse(new TextDecoder().decode(b)) as Record<string, any>
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))
const noPath = (v: unknown): boolean => !JSON.stringify(v).includes('obra') && !JSON.stringify(v).includes('guga')

describe('notes from afar: the table and the arguments', () => {
  test('three lines at 0x083x: list and read in items, write in items:write, each the note extension\'s request', () => {
    const lines = OPS.filter((l) => l.name.startsWith('notes.')).map((l) => [l.code, l.name, l.scope, l.mutates, l.gesture])
    assert.deepEqual(lines, [[0x0830, 'notes.list', 'items', false, false], [0x0831, 'notes.read', 'items', false, false], [0x0832, 'notes.write', 'items:write', true, true]])
    assert.deepEqual([EXT_READS['notes.list'], EXT_READS['notes.read'], EXT_WRITES['notes.write']], [{ ext: 'note', name: 'list' }, { ext: 'note', name: 'read' }, { ext: 'note', name: 'write' }])
  })

  test('itemsArgs: a pane of a note or a preview by its id, the base of a read, the text within the ceiling', () => {
    assert.deepEqual(itemsArgs('notes.list', {}), {})
    assert.deepEqual(itemsArgs('notes.read', { paneId: 'note:0abc-12' }), { paneId: 'note:0abc-12' })
    assert.deepEqual(itemsArgs('notes.read', { paneId: 'preview:x1' }), { paneId: 'preview:x1' })
    for (const paneId of ['slot-a', 'note:../x', 'note:', FILE, 'C:/a.md', 7]) assert.equal(itemsArgs('notes.read', { paneId }), 'bad-request', String(paneId))
    assert.deepEqual(itemsArgs('notes.write', { paneId: 'note:n1', text: '', base: BASE }), { paneId: 'note:n1', text: '', base: BASE }, 'an empty note may be written')
    for (const bad of [{ text: 'x' }, { text: 'x', base: 'A'.repeat(64) }, { base: BASE }, { text: 'x'.repeat(NOTE_FILE_MAX + 1), base: BASE }, { text: 7, base: BASE }])
      assert.equal(itemsArgs('notes.write', { paneId: 'note:n1', ...bad }), 'bad-request', JSON.stringify(bad).slice(0, 80))
  })

  test('itemsChangedOf: the note extension\'s `note` event by pane, nothing else', () => {
    assert.deepEqual(itemsChangedOf('note', 'note', { id: 'note:n1', path: FILE }), { kind: 'note', id: 'note:n1' })
    assert.deepEqual(itemsChangedOf('note', 'note', { id: 'preview:p1' }), { kind: 'note', id: 'preview:p1' })
    assert.equal(itemsChangedOf('note', 'note', { id: FILE }), undefined)
    assert.equal(itemsChangedOf('note', 'other', { id: 'note:n1' }), undefined)
  })
})

describe('notes from afar: projectors', () => {
  test('list, read and write carry no path, even when the source does; the title loses the home', () => {
    const list = json(resultBody('notes.list', { home: HOME, answer: { notes: [{ paneId: 'note:n1', type: 'note', title: `${HOME}\\x.md`, desk: { id: 'd1', name: 'Obra', path: FILE }, file: FILE }, { paneId: FILE, type: 'note' }, { paneId: 'note:n2', type: 'terminal' }], total: 3, file: FILE } }))
    assert.deepEqual(list, { notes: [{ paneId: 'note:n1', type: 'note', title: '~\\x.md', desk: { id: 'd1', name: 'Obra' } }], total: 3 })
    const read = json(resultBody('notes.read', { home: HOME, answer: { paneId: 'note:n1', type: 'note', title: 'plano.md', kind: 'text', text: 'oi\n', base: BASE, size: 3, file: FILE, path: FILE } }))
    assert.deepEqual(read, { paneId: 'note:n1', type: 'note', title: 'plano.md', base: BASE, size: 3, kind: 'text', text: 'oi\n' })
    const img = json(resultBody('notes.read', { home: HOME, answer: { paneId: 'preview:i1', type: 'image-preview', title: 'f.png', kind: 'image', mime: 'image/png', data: 'iVBO_-', base: BASE, size: 4, file: FILE } }))
    assert.deepEqual(img, { paneId: 'preview:i1', type: 'image-preview', title: 'f.png', base: BASE, size: 4, kind: 'image', mime: 'image/png', data: 'iVBO_-' })
    assert.equal(json(resultBody('notes.read', { answer: { paneId: 'preview:i1', type: 'image-preview', kind: 'image', mime: 'text/html', data: 'a+b/', base: BASE } })).data, '', 'only base64url goes')
    assert.deepEqual(json(resultBody('notes.write', { answer: { paneId: 'note:n1', base: BASE, size: 9, file: FILE } })), { paneId: 'note:n1', base: BASE, size: 9 })
    for (const b of [list, read, img]) assert.ok(noPath(b))
  })

  test('the ceiling fits: a whole file of NOTE_FILE_MAX bytes in base64url stays under READ_BODY_MAX', () => {
    const data = 'A'.repeat(Math.ceil((NOTE_FILE_MAX * 4) / 3))
    const body = resultBody('notes.read', { answer: { paneId: 'preview:i1', type: 'image-preview', title: 'x'.repeat(400), kind: 'image', mime: 'image/png', data, base: BASE, size: NOTE_FILE_MAX } })
    assert.equal(json(body).data.length, data.length)
    assert.ok(body.length <= READ_BODY_MAX, `${body.length} <= ${READ_BODY_MAX}`)
  })
})

describe('notes through a real House', () => {
  let bench: HouseBench
  let s: DeviceSession
  const calls: { ext: string; name: string; args: Record<string, unknown> }[] = []
  const deviceId = (): string => toHex(bench.device.result!.deviceId)
  const allScopes: string[] = []
  const scopes = (list: readonly string[]): void => {
    const d = bench.registry.get(deviceId())!
    d.scopes = [...list]
    bench.house.upsertDevice(structuredClone(d))
  }
  const OP = (n: keyof typeof OP_CODES): number => OP_CODES[n]
  const request = async (body: { ext: string; name: string; args: Record<string, unknown> }): Promise<{ result: unknown }> => {
    calls.push({ ext: body.ext, name: body.name, args: body.args })
    const fail = (code: string): never => { throw Object.assign(new Error(`recusado em ${FILE}`), { code }) }
    if (body.args.paneId === 'note:gone') fail('no-pane')
    if (body.args.paneId === 'note:big') fail('too-large')
    if (body.args.paneId === 'preview:p1' && body.name === 'write') fail('read-only')
    if (body.name === 'write' && body.args.base !== BASE) fail('conflict')
    if (body.name === 'list') return { result: { notes: [{ paneId: 'note:n1', type: 'note', title: 'plano.md', desk: { id: 'd1', name: 'Obra' }, file: FILE }], total: 1 } }
    if (body.name === 'read') return { result: { paneId: body.args.paneId, type: 'note', title: 'plano.md', kind: 'text', text: 'oi', base: BASE, size: 2, file: FILE } }
    if (body.name === 'write') return { result: { paneId: body.args.paneId, base: 'b'.repeat(64), size: 3 } }
    return { result: {} }
  }

  before(async () => {
    bench = await startHouseBench({
      origin: ORIGIN, reads: pipeReads(request as never), writes: pipeWrites(request as never), userHome: HOME,
      limits: { reqPerDevicePerMin: 10_000, gesturesPerDevicePerMin: 10_000, hsPerTicketPerMin: 1_000 },
    })
    allScopes.push(...bench.registry.get(deviceId())!.scopes)
    await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
  })
  after(async () => { await bench?.stop() })

  test('list, read and write reach the note extension with the rebuilt arguments; no answer carries the path', async () => {
    calls.length = 0
    const list = await s.request(OP('notes.list'), {})
    const read = await s.request(OP('notes.read'), { paneId: 'note:n1' })
    const wrote = await s.request(OP('notes.write'), { paneId: 'note:n1', text: 'oi!', base: BASE }, { actId: actId() })
    assert.deepEqual([list.status, read.status, wrote.status], [RES_STATUS.ok, RES_STATUS.ok, RES_STATUS.ok])
    assert.deepEqual(wrote.body, { paneId: 'note:n1', base: 'b'.repeat(64), size: 3 })
    assert.deepEqual(calls, [
      { ext: 'note', name: 'list', args: {} },
      { ext: 'note', name: 'read', args: { paneId: 'note:n1' } },
      { ext: 'note', name: 'write', args: { paneId: 'note:n1', text: 'oi!', base: BASE } },
    ])
    for (const r of [list, read, wrote]) assert.ok(noPath(r.body), JSON.stringify(r.body))
    assert.ok(bench.audits().some((n) => (n as { act?: string }).act === 'notes.write'))
    assert.equal(JSON.stringify(bench.notes).includes('oi!'), false, 'the text never reaches the audit')
  })

  test('the refusals by code: no-pane, too-large, read-only, conflict; the message (with its path) never goes', async () => {
    assert.deepEqual(await s.request(OP('notes.read'), { paneId: 'note:gone' }), { status: RES_STATUS.notFound, body: { error: 'no-pane' } })
    assert.deepEqual(await s.request(OP('notes.read'), { paneId: 'note:big' }), { status: RES_STATUS.failed, body: { error: 'too-large' } })
    assert.deepEqual(await s.request(OP('notes.write'), { paneId: 'preview:p1', text: 'x', base: BASE }, { actId: actId() }), { status: RES_STATUS.failed, body: { error: 'read-only' } })
    assert.deepEqual(await s.request(OP('notes.write'), { paneId: 'note:n1', text: 'x', base: 'c'.repeat(64) }, { actId: actId() }), { status: RES_STATUS.failed, body: { error: 'conflict' } })
    assert.equal((await s.request(OP('notes.read'), { paneId: FILE })).status, RES_STATUS.badRequest, 'a path is no pane')
    assert.equal((await s.request(OP('notes.read'), { paneId: 'note:n1', path: FILE })).status, RES_STATUS.badRequest, 'no field beyond the line\'s')
  })

  test('items.changed {kind: note} from the extension\'s event; a burst on one pane is one notice now and one after', async () => {
    const from = s.events.length
    const changed = (): Record<string, unknown>[] => s.events.slice(from).filter((e) => e.evt === EVT.itemsChanged.code).map((e) => e.body)
    for (let i = 0; i < 5; i++) bench.house.extEvent('note', 'note', { id: 'note:n1', path: FILE })
    await until(() => (changed().length >= 2 ? true : undefined), 3_000, `the notices\n${JSON.stringify(changed())}`)
    await tick(ITEMS_NOTICE_GAP_MS + 200)
    assert.deepEqual(changed(), [{ kind: 'note', id: 'note:n1' }, { kind: 'note', id: 'note:n1' }])
  })

  test('without items:write a device reads but does not write; without items, neither', async () => {
    scopes(allScopes.filter((x) => x !== 'items:write'))
    assert.equal((await s.request(OP('notes.write'), { paneId: 'note:n1', text: 'x', base: BASE }, { actId: actId() })).status, RES_STATUS.noScope)
    assert.equal((await s.request(OP('notes.read'), { paneId: 'note:n1' })).status, RES_STATUS.ok)
    scopes(allScopes.filter((x) => x !== 'items:write' && x !== 'items'))
    assert.equal((await s.request(OP('notes.list'), {})).status, RES_STATUS.noScope)
    scopes(allScopes)
  })
})
