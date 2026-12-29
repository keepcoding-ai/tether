// A photo of a browser tab from afar (RR6, fio-spec 21). Proved here, without Electron:
// - the contract (src/remote/peek-browser.ts): the strict bodies, the JPEG read on its own bytes, the ceiling, the tab's id
//   prefix equal to the browser's;
// - tetherd's half (extensions/regency/daemon.ts ActBridge.shot): only the portal asks; no app is `no-app` at once; the tab is
//   conferred on tetherd's own map (that desk, a browser tab, nothing asleep: `not-shown`); the event carries only ids; one
//   photo at a time per tab; only a JPEG within the ceiling goes back;
// - the app's half (extensions/regency/renderer/remote-acts.ts remoteShots): claims, checks the tab in its tree, answers;
// - the portal (src/remoted/shots.ts and a real House): the pace (one every 2 s, 30 a minute), the scope, the chunks from
//   memory, the audit with who, which tab and how many bytes, and never a byte of the image in the audit nor in clear on the relay.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { WEB_PANE_PREFIX } from '../../extensions/browser/manifest.ts'
import { ActBridge, type ActBridgeDeps } from '../../extensions/regency/daemon.ts'
import { remoteShots } from '../../extensions/regency/renderer/remote-acts.ts'
import type { DeskMap, ExtRequestContext } from '../../src/daemon/door/types.ts'
import { b64url, OP_CODES, RES_STATUS, toHex } from '../../src/remote/index.ts'
import {
  BROWSER_PANE_PREFIX, fitLong, jpegSize, peekPartArgs, peekShotArgs, SHOT_CHUNK_BYTES, SHOT_LONG_SIDE_PX, SHOT_MAX_BYTES, SHOT_TRIES, shotOf, shotRequestArgs, type ShotEvent,
} from '../../src/remote/peek-browser.ts'
import { ReadError, type PipeReads } from '../../src/remoted/reads.ts'
import { ShotKeeper } from '../../src/remoted/shots.ts'
import { ORIGIN, registerAndUnlock } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import type { DeviceSession } from './remoted.helpers.ts'

const REMOTE: ExtRequestContext = { client: 'remote', conn: 9 }
const APP: ExtRequestContext = { client: 'app', conn: 3 }
const code = (c: string) => (e: unknown): boolean => (e as { code?: string }).code === c
const CANARY = 'PIXELCANARY'

/** A JPEG as far as the portal reads one: SOI, comment segments of filler (the canary), the frame header, EOI. */
function fakeJpeg(width: number, height: number, filler = 0): Uint8Array {
  const parts: number[][] = [[0xff, 0xd8]]
  const text = Array.from(Buffer.from(CANARY.repeat(Math.ceil(Math.max(filler, 1) / CANARY.length)), 'latin1'))
  for (let left = filler, at = 0; left > 0;) {
    const n = Math.min(left, 65_000)
    parts.push([0xff, 0xfe, ((n + 2) >> 8) & 0xff, (n + 2) & 0xff, ...text.slice(at, at + n)])
    left -= n; at += n
  }
  parts.push([0xff, 0xc0, 0, 17, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
  parts.push([0xff, 0xd9])
  return Uint8Array.from(parts.flat())
}
const jpeg64 = (w: number, h: number, filler = 0): string => b64url(fakeJpeg(w, h, filler))

describe('the contract of a photo', () => {
  test("a browser tab's pane id is the browser's own prefix", () => {
    assert.equal(BROWSER_PANE_PREFIX, WEB_PANE_PREFIX)
  })

  test('the strict bodies: two ids and a browser tab; a chunk by its photo and a whole offset past the first', () => {
    assert.deepEqual(peekShotArgs({ deskId: 'desk-1', paneId: 'web:t1' }), { deskId: 'desk-1', paneId: 'web:t1' })
    for (const b of [{ deskId: 'desk-1', paneId: 's_1' }, { deskId: 'desk-1', paneId: 'web:' }, { deskId: '../x', paneId: 'web:t1' }, { paneId: 'web:t1' }, { deskId: 'desk-1', paneId: 7 }])
      assert.equal(peekShotArgs(b), 'bad-request', JSON.stringify(b))
    // The portal's request to tetherd: the tab and a boolean `person`, nothing else; `person` absent is no request at all.
    assert.deepEqual(shotRequestArgs({ deskId: 'desk-1', paneId: 'web:t1', person: true }), { deskId: 'desk-1', paneId: 'web:t1', person: true })
    assert.deepEqual(shotRequestArgs({ deskId: 'desk-1', paneId: 'web:t1', person: false }), { deskId: 'desk-1', paneId: 'web:t1', person: false })
    for (const b of [{ deskId: 'desk-1', paneId: 'web:t1' }, { deskId: 'desk-1', paneId: 'web:t1', person: 'true' }, { deskId: 'desk-1', paneId: 'web:t1', person: 1 }, { deskId: 'desk-1', paneId: 'web:t1', person: true, url: 'x' }, { deskId: 'desk-1', paneId: 's_1', person: true }, null])
      assert.equal(shotRequestArgs(b), 'bad-request', JSON.stringify(b))
    assert.deepEqual(peekPartArgs({ shot: '0123456789abcdef', offset: SHOT_CHUNK_BYTES }), { shot: '0123456789abcdef', offset: SHOT_CHUNK_BYTES })
    for (const b of [{ shot: '0123456789abcdef', offset: 0 }, { shot: '0123456789abcdef', offset: SHOT_CHUNK_BYTES + 1 }, { shot: 'xyz', offset: SHOT_CHUNK_BYTES }, { shot: '0123456789abcdef', offset: SHOT_MAX_BYTES + SHOT_CHUNK_BYTES }])
      assert.equal(peekPartArgs(b), 'bad-request', JSON.stringify(b))
  })

  test('the size comes from the JPEG itself; the first try is ~1280 px at quality ~60, and the photo never grows', () => {
    assert.deepEqual(jpegSize(fakeJpeg(1280, 720, 1000)), { width: 1280, height: 720 })
    assert.equal(jpegSize(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), undefined)
    assert.equal(jpegSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])), undefined)
    assert.deepEqual(SHOT_TRIES[0], { long: SHOT_LONG_SIDE_PX, quality: 60 })
    assert.equal(SHOT_LONG_SIDE_PX, 1280)
    assert.deepEqual(fitLong(2560, 1440, 1280), { width: 1280, height: 720 })
    assert.deepEqual(fitLong(800, 1600, 1280), { width: 640, height: 1280 })
    assert.deepEqual(fitLong(640, 480, 1280), { width: 640, height: 480 })
  })

  test('the ceiling is hard: over 400 KB is too-large; not a JPEG, a size past 1280 or a bad base64url is refused', () => {
    const ok = shotOf({ jpeg: jpeg64(1280, 800, 100_000), url: 'https://x', cookies: 'k=v' })
    assert.ok(typeof ok !== 'string')
    assert.deepEqual([ok.width, ok.height], [1280, 800])
    assert.deepEqual(Object.keys(ok).sort(), ['height', 'jpeg', 'width'], 'only the image and its size, nothing else of the answer')
    assert.equal(shotOf({ jpeg: jpeg64(1280, 800, SHOT_MAX_BYTES) }), 'too-large')
    assert.equal(shotOf({ jpeg: b64url(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])) }), 'refused')
    assert.equal(shotOf({ jpeg: jpeg64(2560, 1440) }), 'refused')
    assert.equal(shotOf({ jpeg: 'a+b/' }), 'refused')
    assert.equal(shotOf({}), 'refused')
  })
})

// ---- tetherd's half ---------------------------------------------------------------------------------------------------

const MAP: DeskMap = {
  desks: [
    { id: 'desk-1', name: 'Obra', kind: 'queue', panes: [{ id: 'web:t1', type: 'web' }, { id: 'web:t2', type: 'web', asleep: true }, { id: 's_1', type: 'terminal' }] },
    { id: 'desk-2', name: 'Casa', kind: 'queue', asleep: true, panes: [{ id: 'web:t3', type: 'web' }] },
  ],
  drawer: [],
}

function bridge(o: Partial<ActBridgeDeps> = {}) {
  const events: { name: string; payload: ShotEvent }[] = []
  let live = true
  const b = new ActBridge({
    map: () => MAP,
    slots: { get: () => undefined, userFree: () => true, start: async () => { throw new Error('never') } },
    app: () => ({ live, conn: 3 }),
    emit: (name, payload) => { events.push({ name, payload: payload as ShotEvent }) },
    ackMs: 60, bridgeMs: 120, shotBridgeMs: 120,
    ...o,
  })
  return { b, events, setLive: (v: boolean) => { live = v } }
}

async function appAnswers(x: ReturnType<typeof bridge>, answer: Record<string, unknown>, n = 1): Promise<void> {
  for (let i = 0; i < 50 && x.events.length < n; i++) await new Promise((r) => setTimeout(r, 5))
  const ev = x.events[n - 1]!.payload
  assert.deepEqual(x.b.take({ ask: ev.ask }, APP), { go: true })
  x.b.done({ ask: ev.ask, ...answer }, APP)
}

describe("tetherd's half: the bridge hands the photo to the app", () => {
  test('only the portal asks, in the strict form; nothing emitted otherwise', async () => {
    const x = bridge()
    for (const client of ['app', 'cli', 'test', undefined])
      await assert.rejects(x.b.shot({ deskId: 'desk-1', paneId: 'web:t1', person: false }, { client }), code('door-denied'), String(client))
    for (const args of [{ deskId: 'desk-1', paneId: 's_1', person: false }, { deskId: 'desk-1', paneId: 'web:t1', person: false, url: 'x' }, { deskId: 'desk-1', paneId: 'web:t1' }, { deskId: 'desk-1', paneId: 'web:t1', person: 'true' }, {}, null])
      await assert.rejects(x.b.shot(args, REMOTE), code('bad-request'), JSON.stringify(args))
    assert.deepEqual(x.events, [])
  })

  test('no app: no-app at once; the tab is conferred on the map; anything asleep is not-shown, never woken', async () => {
    const x = bridge()
    x.setLive(false)
    await assert.rejects(x.b.shot({ deskId: 'desk-1', paneId: 'web:t1', person: false }, REMOTE), code('no-app'))
    x.setLive(true)
    await assert.rejects(x.b.shot({ deskId: 'desk-9', paneId: 'web:t1', person: false }, REMOTE), code('unknown-desk'))
    await assert.rejects(x.b.shot({ deskId: 'desk-1', paneId: 'web:t9', person: false }, REMOTE), code('unknown-pane'))
    await assert.rejects(x.b.shot({ deskId: 'desk-2', paneId: 'web:t1', person: false }, REMOTE), code('unknown-pane'), 'the tab with the desk it is in')
    await assert.rejects(x.b.shot({ deskId: 'desk-1', paneId: 'web:t2', person: false }, REMOTE), code('not-shown'), 'a hibernated tab')
    await assert.rejects(x.b.shot({ deskId: 'desk-2', paneId: 'web:t3', person: false }, REMOTE), code('not-shown'), 'a tab of a desk asleep')
    assert.deepEqual(x.events, [])
  })

  test('the event carries only ids; the answer is the JPEG checked on its bytes, nothing else of the app', async () => {
    const x = bridge()
    const p = x.b.shot({ deskId: 'desk-1', paneId: 'web:t1', person: false }, REMOTE)
    const j = jpeg64(1280, 720, 2000)
    await appAnswers(x, { ok: true, jpeg: j, url: 'https://banco.example', title: 'conta' })
    assert.deepEqual(await p, { jpeg: j })
    assert.equal(x.events[0]!.name, 'shot')
    assert.deepEqual(Object.keys(x.events[0]!.payload).sort(), ['ask', 'shot', 'until'])
    assert.deepEqual(x.events[0]!.payload.shot, { deskId: 'desk-1', paneId: 'web:t1', person: false })
  })

  test('person is handed on to the app exactly as the portal set it', async () => {
    const x = bridge()
    const p = x.b.shot({ deskId: 'desk-1', paneId: 'web:t1', person: true }, REMOTE)
    await appAnswers(x, { ok: false, code: 'no-scope' })
    await assert.rejects(p, code('no-scope'))
    assert.deepEqual(x.events[0]!.payload.shot, { deskId: 'desk-1', paneId: 'web:t1', person: true })
  })

  test("the app's code when it is one of its own, else refused; a photo over the ceiling is too-large; no claim is no-app", async () => {
    const x = bridge()
    const p1 = x.b.shot({ deskId: 'desk-1', paneId: 'web:t1', person: false }, REMOTE)
    await appAnswers(x, { ok: false, code: 'not-shown' })
    await assert.rejects(p1, code('not-shown'))
    const p2 = x.b.shot({ deskId: 'desk-1', paneId: 'web:t1', person: false }, REMOTE)
    await appAnswers(x, { ok: false, code: 'in-view' }, 2)
    await assert.rejects(p2, code('refused'))
    const p3 = x.b.shot({ deskId: 'desk-1', paneId: 'web:t1', person: false }, REMOTE)
    await appAnswers(x, { ok: true, jpeg: jpeg64(1280, 720, SHOT_MAX_BYTES) }, 3)
    await assert.rejects(p3, code('too-large'))
    await assert.rejects(x.b.shot({ deskId: 'desk-1', paneId: 'web:t1', person: false }, REMOTE), code('no-app'), 'nobody claimed it within the ack')
  })

  test('one photo at a time per tab, apart from the acts on it; claimed and not answered is no-answer', async () => {
    const x = bridge()
    const p = x.b.shot({ deskId: 'desk-1', paneId: 'web:t1', person: false }, REMOTE)
    await assert.rejects(x.b.shot({ deskId: 'desk-1', paneId: 'web:t1', person: false }, REMOTE), code('busy'))
    for (let i = 0; i < 50 && x.events.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    x.b.take({ ask: x.events[0]!.payload.ask }, APP)
    await assert.rejects(p, code('no-answer'))
    assert.equal(x.b.pending, 0)
  })
})

// ---- the app's half ---------------------------------------------------------------------------------------------------

describe("the app's half: claims, checks its tree, answers", () => {
  test('a tab of that desk: the browser photo goes; another desk is unknown-pane; the browser off is cannot', async () => {
    let handler: ((ev: ShotEvent) => void) | undefined
    const sent: { name: string; args: Record<string, unknown> }[] = []
    const shots: string[] = []
    const ui = {
      desks: { tree: () => ({ desks: [{ id: 'desk-1', kind: 'queue', panes: [{ id: 'web:t1' }] }] }) },
      daemon: {
        request: async (name: string, args: Record<string, unknown>) => { sent.push({ name, args }); return {} },
        onEvent: (name: string, fn: (ev: ShotEvent) => void) => { assert.equal(name, 'shot'); handler = fn; return { dispose: () => {} } },
      },
    }
    let next: { ok: true; jpeg: string } | { ok: false; why: string } = { ok: true, jpeg: 'AAAA' }
    const people: boolean[] = []
    remoteShots(ui as never, { shot: async (paneId, person) => { shots.push(paneId); people.push(person); return next }, log: () => {} })
    const fire = async (ask: string, deskId: string, paneId: string, until = Date.now() + 1000, person: unknown = false): Promise<void> => {
      handler!({ ask, shot: { deskId, paneId, person: person as boolean }, until })
      for (let i = 0; i < 50 && !sent.some((s) => s.name === 'act.done' && s.args.ask === ask); i++) await new Promise((r) => setTimeout(r, 5))
    }
    await fire('a1', 'desk-1', 'web:t1')
    await fire('a2', 'desk-2', 'web:t1')
    next = { ok: false, why: 'no-browser' }
    await fire('a3', 'desk-1', 'web:t1')
    next = { ok: false, why: 'not-shown' }
    await fire('a4', 'desk-1', 'web:t1')
    next = { ok: false, why: 'no-scope' }
    await fire('a6', 'desk-1', 'web:t1', Date.now() + 1000, true)
    next = { ok: true, jpeg: 'AAAA' }
    handler!({ ask: 'a7', shot: { deskId: 'desk-1', paneId: 'web:t1' } as never, until: Date.now() + 1000 })
    for (let i = 0; i < 50 && !sent.some((s) => s.name === 'act.done' && s.args.ask === 'a7'); i++) await new Promise((r) => setTimeout(r, 5))
    assert.deepEqual(people, [false, false, false, true, false], 'person is only true when it is exactly true; absent is false')
    handler!({ ask: 'a5', shot: { deskId: 'desk-1', paneId: 'web:t1', person: false }, until: Date.now() - 1 })
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(sent.filter((s) => s.name === 'act.take').map((s) => s.args.ask), ['a1', 'a2', 'a3', 'a4', 'a6', 'a7'], 'an ask past its time is not claimed')
    assert.deepEqual(sent.filter((s) => s.name === 'act.done').map((s) => s.args), [
      { ask: 'a1', ok: true, jpeg: 'AAAA' }, { ask: 'a2', ok: false, code: 'unknown-pane' }, { ask: 'a3', ok: false, code: 'cannot' }, { ask: 'a4', ok: false, code: 'not-shown' },
      { ask: 'a6', ok: false, code: 'no-scope' }, { ask: 'a7', ok: true, jpeg: 'AAAA' },
    ])
    assert.deepEqual(shots, ['web:t1', 'web:t1', 'web:t1', 'web:t1', 'web:t1'])
  })
})

// ---- the portal ---------------------------------------------------------------------------------------------------------

describe("the portal's keeper: pace, one per tab, memory only", () => {
  test('one photo every 2 s and 30 in a sliding minute per device; a refusal does not count', () => {
    let t = 1_000_000
    const k = new ShotKeeper({ now: () => t })
    assert.equal(k.pace('d1'), true)
    assert.equal(k.pace('d1'), false, 'within the 2 s')
    assert.equal(k.pace('d2'), true, 'another device has its own')
    t += 2_000
    assert.equal(k.pace('d1'), true)
    for (let i = 0; i < 28; i++) { t += 2_000; assert.equal(k.pace('d1'), true, `photo ${i + 3}`) }
    t += 1_000
    assert.equal(k.pace('d1'), false, 'the 31st within the minute')
    t += 2_000
    assert.equal(k.pace('d1'), true, 'the oldest left the minute')
  })

  test('one on its way per tab; the kept photo by its id, chunk by chunk; another photo or its age lets the last go', () => {
    let t = 0
    const k = new ShotKeeper({ now: () => t })
    assert.equal(k.fly('web:t1'), true)
    assert.equal(k.fly('web:t1'), false)
    k.land('web:t1')
    assert.equal(k.fly('web:t1'), true)
    const img = fakeJpeg(1280, 720, SHOT_CHUNK_BYTES + 100)
    const kept = k.keep('d1', img as never)
    assert.equal(kept.more, true)
    assert.equal(k.part('d1', kept.id, SHOT_CHUNK_BYTES), b64url(img.subarray(SHOT_CHUNK_BYTES)))
    assert.equal(k.part('d2', kept.id, SHOT_CHUNK_BYTES), undefined, "another device's photo")
    const newer = k.keep('d1', fakeJpeg(10, 10) as never)
    assert.equal(k.part('d1', kept.id, SHOT_CHUNK_BYTES), undefined, 'the newer photo replaced it')
    t += 30_000
    assert.equal(k.part('d1', newer.id, SHOT_CHUNK_BYTES), undefined)
    assert.equal(k.keptCount, 0, 'aged out')
  })
})

describe('a photo through a real House', () => {
  let bench: HouseBench
  let s: DeviceSession
  let clock = Date.now()
  const calls: { op: string; args: Record<string, unknown> }[] = []
  let answer: (args: Record<string, unknown>) => Promise<unknown> = async () => ({ jpeg: jpeg64(1280, 720, 300_000) })
  const reads: PipeReads = { read: (op, args) => { calls.push({ op, args }); return answer(args) } }
  const deviceId = (): string => toHex(bench.device.result!.deviceId)
  const scopes = (list: readonly string[]): void => {
    const d = bench.registry.get(deviceId())!
    d.scopes = [...list]
    bench.house.upsertDevice(structuredClone(d))
  }
  const later = (): void => { clock += 2_100 }
  const SHOT = OP_CODES['peek.browser.shot']
  const PART = OP_CODES['peek.browser.part']

  before(async () => {
    bench = await startHouseBench({ reads, now: () => clock, origin: ORIGIN })
    // E-8: no `peek:*` line passes for a device without a presence credential.
    await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
  })
  after(async () => { await bench?.stop() })

  test('the photo in chunks: the first with the answer, the rest from memory, nothing more reaches the pipe; the audit says bytes', async () => {
    calls.length = 0
    const audits = bench.audits().length
    const r = await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1' })
    assert.equal(r.status, RES_STATUS.ok)
    const body = r.body as { shot: string; width: number; height: number; size: number; data: string; more?: true }
    assert.deepEqual([body.width, body.height, body.more], [1280, 720, true])
    const full = fakeJpeg(1280, 720, 300_000)
    assert.equal(body.size, full.length)
    let got = Buffer.from(body.data, 'base64url')
    for (let at = SHOT_CHUNK_BYTES; at < body.size; at += SHOT_CHUNK_BYTES) {
      const p = await s.request(PART, { shot: body.shot, offset: at })
      assert.equal(p.status, RES_STATUS.ok)
      got = Buffer.concat([got, Buffer.from((p.body as { data: string }).data, 'base64url')])
    }
    assert.deepEqual(new Uint8Array(got), full, 'the same bytes, whole')
    assert.deepEqual(calls, [{ op: 'peek.browser.shot', args: { deskId: 'desk-1', paneId: 'web:t1', person: true } }], 'one read; the chunks came from memory; a new device holds peek:browser:person')
    const lines = bench.audits().slice(audits)
    assert.deepEqual(lines.map((l) => [l.act, l.result, l.target, l.deviceId]), [['peek.browser.shot', `ok:${full.length}`, 'web:t1', deviceId()]])
    assert.equal(JSON.stringify(bench.audits()).includes(CANARY), false, 'never a byte of the image in the audit')
    assert.equal((await s.request(PART, { shot: '0123456789abcdef', offset: SHOT_CHUNK_BYTES })).status, RES_STATUS.notFound)
  })

  test('a photo scope taken from the device forgets its kept photo: its chunks are gone even if the scope returns', async () => {
    later()
    const all = bench.registry.get(deviceId())!.scopes
    for (const gone of ['peek:browser:person', 'peek:browser']) {
      later()
      const r = await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1' })
      assert.equal(r.status, RES_STATUS.ok)
      const id = (r.body as { shot: string }).shot
      assert.equal((await s.request(PART, { shot: id, offset: SHOT_CHUNK_BYTES })).status, RES_STATUS.ok)
      scopes(all.filter((x) => x !== gone))
      scopes(all)
      assert.equal((await s.request(PART, { shot: id, offset: SHOT_CHUNK_BYTES })).status, RES_STATUS.notFound, gone)
    }
  })

  test('the pace: a second photo within 2 s is 0x07 slow-down, audited; after it, again', async () => {
    later()
    assert.equal((await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1' })).status, RES_STATUS.ok)
    const r = await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1' })
    assert.deepEqual(r, { status: RES_STATUS.limit, body: { error: 'slow-down' } })
    assert.equal(bench.audits().at(-1)!.result, 'refused:slow-down')
    later()
    assert.equal((await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1' })).status, RES_STATUS.ok)
  })

  test("tetherd's refusals by status: no app 0x08, not live 0x09, gone 0x06; an answer that is not a JPEG is refused", async () => {
    const cases: [unknown, number, string][] = [
      [new ReadError('refused', 'no-app'), RES_STATUS.noApp, 'no-app'],
      [new ReadError('refused', 'extension-off'), RES_STATUS.failed, 'extension-off'],
      [new ReadError('refused', 'not-shown'), RES_STATUS.failed, 'not-shown'],
      [new ReadError('refused', 'unknown-pane'), RES_STATUS.notFound, 'unknown-pane'],
      [new ReadError('timeout'), RES_STATUS.failed, 'no-answer'],
      [{ jpeg: b64url(new TextEncoder().encode(`<html>${CANARY}</html>`)) }, RES_STATUS.failed, 'refused'],
    ]
    for (const [a, status, error] of cases) {
      later()
      answer = async () => { if (a instanceof Error) throw a; return a }
      assert.deepEqual(await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1' }), { status, body: { error } }, error)
    }
    answer = async () => ({ jpeg: jpeg64(1280, 720, 300_000) })
  })

  test('the strict body and the scope: an extra field or a terminal pane is 0x01 before the pipe; without peek:browser 0x03', async () => {
    calls.length = 0
    later()
    assert.equal((await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1', url: 'x' })).status, RES_STATUS.badRequest)
    assert.equal((await s.request(SHOT, { deskId: 'desk-1', paneId: 's_1' })).status, RES_STATUS.badRequest)
    const all = bench.registry.get(deviceId())!.scopes
    scopes(all.filter((x) => x !== 'peek:browser'))
    assert.equal((await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1' })).status, RES_STATUS.noScope)
    assert.equal((await s.request(PART, { shot: '0123456789abcdef', offset: SHOT_CHUNK_BYTES })).status, RES_STATUS.noScope)
    scopes(all)
    assert.deepEqual(calls, [], 'nothing reached the pipe')
  })

  test("the person's own tab: `person` from the device's scopes, never its body; the app's no-scope is 0x03, audited", async () => {
    calls.length = 0
    later()
    assert.equal((await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1', person: true })).status, RES_STATUS.badRequest, 'the device never says it')
    const all = bench.registry.get(deviceId())!.scopes
    assert.ok(all.includes('peek:browser:person'))
    scopes(all.filter((x) => x !== 'peek:browser:person'))
    later()
    assert.equal((await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1' })).status, RES_STATUS.ok, "the agents' tabs still go")
    assert.deepEqual(calls, [{ op: 'peek.browser.shot', args: { deskId: 'desk-1', paneId: 'web:t1', person: false } }])
    later()
    answer = async () => { throw new ReadError('refused', 'no-scope') }
    assert.deepEqual(await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:you' }), { status: RES_STATUS.noScope, body: { error: 'no-scope' } })
    const last = bench.audits().at(-1)!
    assert.deepEqual([last.act, last.result, last.target, last.deviceId], ['peek.browser.shot', 'refused:no-scope', 'web:you', deviceId()])
    answer = async () => ({ jpeg: jpeg64(1280, 720, 300_000) })
    scopes(all)
    later()
    calls.length = 0
    assert.equal((await s.request(SHOT, { deskId: 'desk-1', paneId: 'web:t1' })).status, RES_STATUS.ok)
    assert.equal(calls[0]!.args.person, true, 'given back, the scope rides again')
  })

  test('canary: the image crossed the relay only sealed; the photo stays in memory only, one per device', () => {
    assert.equal(bench.relay.allBytes().includes(Buffer.from(CANARY, 'latin1')), false)
    assert.equal(bench.house.shotsKept, 1)
  })
})

// The app's capture (extensions/browser/main.ts remoteShot) needs Electron, so its wiring is read from the source (Temper RR6,
// B-7): a hidden tab answers `not-shown` before any capture, and the photo from afar never pumps `whileDrawing` (a capture in
// flight makes the hidden page see itself visible). The rule itself is in app.surface-rules.test.ts (remoteShotAllowed).
test('the app: a photo from afar of a hidden tab is not-shown before any capture, never drawn for it', () => {
  const src = readFileSync(new URL('../../extensions/browser/main.ts', import.meta.url), 'utf8')
  const start = src.indexOf('const remoteShot = async')
  assert.ok(start >= 0, 'remoteShot in the browser main')
  const body = src.slice(start, src.indexOf('\n  }\n', start))
  const gate = body.indexOf("if (!remoteShotAllowed(surface.state().visibility, minimized)) return { ok: false, why: 'not-shown' }")
  assert.ok(gate >= 0, 'the hidden tab, or a minimized window, is refused as not-shown')
  assert.ok(body.includes('win.isMinimized()'), 'the window state feeds the rule')
  assert.ok(gate < body.indexOf('capturePage('), 'refused before the capture')
  assert.ok(body.includes('capturePage(undefined, { stayHidden: true })'), 'the capture never makes a hidden page visible')
  assert.equal(body.includes('whileDrawing'), false, 'never drawn for the photo')
})
