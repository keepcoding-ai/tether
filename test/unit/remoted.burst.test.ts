// What a paired device may ask at once (src/remoted/queue.ts wired into src/remoted/house.ts), on a real House behind the
// fake relay, with the real ceilings of the paths to tetherd: a burst is ordered, never refused nor cut, the person's act
// passes in front of it, an act runs once whatever is resent, and what the wait must not relax (presence, revocation) holds.
import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'
import { assertionChallenge, OP_CODES, RES_STATUS, toHex, UV_CHALLENGE_TTL_MS, type Bytes } from '../../src/remote/index.ts'
import { utf8 } from '../../src/remote/bytes.ts'
import { folderId } from '../../src/remote/folders.ts'
import { ActError, type PipeActs } from '../../src/remoted/acts.ts'
import { ACT_EXPIRY_MS } from '../../src/remoted/queue.ts'
import { pipeReads, type ExtRequestFn } from '../../src/remoted/reads.ts'
import { pipeWrites } from '../../src/remoted/writes.ts'
import { act, actId, ORIGIN, present, registerAndUnlock, type SoftAuthenticator } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench, type HouseBenchOptions } from './remoted.house-bench.ts'
import { until, type DeviceReply, type DeviceSession } from './remoted.helpers.ts'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const SAY = OP_CODES['channels.say'], PAGE = OP_CODES['channels.page'], MARKS = OP_CODES['channels.marks'], INFO = OP_CODES['session.info']
const LISTS = [OP_CODES['issues.list'], OP_CODES['boards.list'], OP_CODES['attention.list'], OP_CODES['regency.tree']]

/** tetherd's end of the pipe: what it was asked, each answered after `ms`, or held until let go. */
function fakeTetherd(readMs: number, writeMs = 5) {
  const reads: string[] = []
  const said: string[] = []
  const held: (() => void)[] = []
  const t = {
    reads, said, held, hold: false,
    read: (async (b) => {
      reads.push(`${b.name} ${JSON.stringify(b.args)}`)
      await sleep(readMs)
      return { result: { channels: [], lines: [], issues: [], boards: [] } }
    }) as ExtRequestFn,
    write: (async (b) => {
      said.push(String(b.args.text))
      if (t.hold) await new Promise<void>((r) => { held.push(r) })
      else await sleep(writeMs)
      return { result: { line: { seq: 7 } } }
    }) as ExtRequestFn,
  }
  return t
}

const benches: HouseBench[] = []
after(async () => { for (const b of benches) await b.stop() })
async function start(t: ReturnType<typeof fakeTetherd>, o: HouseBenchOptions = {}): Promise<HouseBench> {
  const bench = await startHouseBench({ origin: ORIGIN, reads: pipeReads(t.read), writes: pipeWrites(t.write), ...o })
  benches.push(bench)
  auths.set(bench, await registerAndUnlock(bench.fresh, bench.device.kD.pub))
  return bench
}
const auths = new Map<HouseBench, SoftAuthenticator>()
const auth = (bench: HouseBench): SoftAuthenticator => auths.get(bench)!

interface Tally { answered: number; limit: number; last: number }
/** Asks without waiting: the answers are counted as they come. */
function ask(s: DeviceSession, tally: Tally, op: number, body: Record<string, unknown> = {}): void {
  void s.request(op, body).then((r) => { tally.answered++; tally.last = performance.now(); if (r.status === RES_STATUS.limit) tally.limit++ }, () => {})
}
/** A mixed burst: one request in four is a page of its own, the others equal ones among a few. */
const mixed = (s: DeviceSession, tally: Tally, i: number): void => {
  if (i % 4 === 0) ask(s, tally, PAGE, { channel: `c_${i}` })
  else if (i % 4 === 1) ask(s, tally, PAGE, { channel: 'c_same' })
  else if (i % 4 === 2) ask(s, tally, MARKS)
  else ask(s, tally, LISTS[(i >> 2) % LISTS.length]!)
}
const quiet = (bench: HouseBench, s: DeviceSession): void => {
  assert.equal(s.closed, undefined, 'the session was not closed')
  assert.ok(!s.wire.some((w) => w.t === 'res' && w.status === RES_STATUS.limit), 'no `limit`')
  assert.deepEqual(bench.audits().filter((a) => a.act.startsWith('limit') || a.result.startsWith('limit')), [])
}

describe('a paired device that asks everything at once', () => {
  test('2000 requests with an act of the person in the middle: the act passes in front, all is answered, nothing is refused', async () => {
    const t = fakeTetherd(25)
    const bench = await start(t)
    const s = bench.fresh
    const tally: Tally = { answered: 0, limit: 0, last: 0 }
    let said: Promise<DeviceReply> | undefined
    let at = 0
    let arrivedMs = 0
    let onArrival = 0
    const t0 = performance.now()
    for (let i = 0; i < 2000; i++) {
      // The session's own op starts on arrival: its answer times what the frames ahead cost to encrypt and decrypt.
      if (i === 1000) { at = performance.now(); void s.request(INFO).then(() => { arrivedMs = performance.now() - at; onArrival = tally.answered }); said = s.request(SAY, { channel: 'c_1', text: 'no meio' }, { actId: actId() }) }
      mixed(s, tally, i)
    }
    const r = await said!
    const actMs = performance.now() - at
    const before = tally.answered
    assert.deepEqual(r, { status: RES_STATUS.ok, body: { seq: 7 } })
    assert.ok(before < 1000, `it passed reads asked before it: ${before} of those answered`)
    await until(() => tally.answered === 2000 || undefined, 20_000, 'every read answered')
    const allMs = tally.last - t0
    quiet(bench, s)
    assert.deepEqual(t.said, ['no meio'])
    assert.ok(before - onArrival < 50, `it waited for ${before - onArrival} reads once it had arrived`)
    assert.ok(t.reads.length < 1500, `equal ones ran together: ${t.reads.length} at tetherd`)
    assert.equal((await s.request(INFO)).status, RES_STATUS.ok)
    console.log(`burst: act ${Math.round(actMs)} ms (${Math.round(actMs - arrivedMs)} after its arrival), all ${Math.round(allMs)} ms; ${before} reads answered before the act, ${tally.answered} in all, ${t.reads.length} at tetherd`)
  })

  test('an op that loops does not hold the others', async () => {
    const t = fakeTetherd(20)
    const bench = await start(t)
    const s = bench.fresh
    let on = true
    let turns = 0
    const loop = async (n: number): Promise<void> => { for (let i = 0; on; i++) { await s.request(PAGE, { channel: `c_${n}_${i}` }); turns++ } }
    const loops = Array.from({ length: 200 }, (_, n) => loop(n))
    await until(() => turns > 50 || undefined, 10_000, 'the loop running')
    const took: number[] = []
    const passed: number[] = []
    for (let i = 0; i < 12; i++) {
      const at = performance.now()
      const from = turns
      const r = await s.request([OP_CODES['issues.list'], OP_CODES['regency.tree'], OP_CODES['attention.list']][i % 3]!)
      took.push(performance.now() - at)
      passed.push(turns - from)
      assert.notEqual(r.status, RES_STATUS.limit)
    }
    const during = turns
    on = false
    await Promise.all(loops)
    quiet(bench, s)
    // Behind the whole line it would wait for the 200 of the loop.
    assert.ok(Math.max(...passed) < 100, `turns of the loop while each waited: ${passed}`)
    assert.ok(during > 100, 'and the loop went on')
    console.log(`loop: the others within ${Math.round(Math.max(...took))} ms and ${Math.max(...passed)} turns, ${turns} turns of the loop`)
  })

  test('the same with a slow tetherd: the act waits only for itself', async () => {
    const t = fakeTetherd(400, 300)
    const bench = await start(t)
    const s = bench.fresh
    const tally: Tally = { answered: 0, limit: 0, last: 0 }
    for (let i = 0; i < 600; i++) mixed(s, tally, i)
    const at = performance.now()
    const r = await s.request(SAY, { channel: 'c_1', text: 'devagar' }, { actId: actId() })
    const actMs = performance.now() - at
    const started = t.reads.length
    assert.equal(r.status, RES_STATUS.ok)
    assert.ok(tally.answered < 600, `${tally.answered} answered`)
    assert.ok(started < 60, `${started} reads reached tetherd before the act was answered`)
    assert.equal((await s.request(INFO)).status, RES_STATUS.ok)
    await until(() => tally.answered > 300 || undefined, 9_000, 'the reads go on')
    quiet(bench, s)
    console.log(`slow: act ${Math.round(actMs)} ms, ${tally.answered} of 600 reads answered by then`)
  })
})

describe('an act that waits', () => {
  const texts = (n: number): string[] => Array.from({ length: n }, (_, i) => `fala ${i}`)
  const say = (s: DeviceSession, text: string, id: Bytes): Promise<DeviceReply> => s.request(SAY, { channel: 'c_1', text }, { actId: id })

  test('the session falls with acts running and waiting: resent on another one, each happens once and is answered', async () => {
    const t = fakeTetherd(5)
    const bench = await start(t)
    const id = toHex(bench.device.result!.deviceId)
    t.hold = true
    const acts = texts(7).map((text) => ({ text, id: actId() }))
    for (const a of acts) void say(bench.fresh, a.text, a.id).catch(() => {})
    await until(() => t.held.length === 4 || undefined, 5_000, 'four at tetherd')
    await bench.fresh.request(INFO) // the seven arrived
    bench.fresh.leg.close()
    const again = await bench.connect()
    await until(() => bench.audits().filter((a) => a.act === 'channels.say' && a.result === 'dropped:ended' && a.deviceId === id).length === 3 || undefined, 5_000, 'the three that waited, said as dropped')
    const got = acts.map((a) => say(again, a.text, a.id))
    await again.request(INFO)
    t.hold = false
    for (const h of t.held.splice(0)) h()
    for (const r of await Promise.all(got)) assert.deepEqual(r, { status: RES_STATUS.ok, body: { seq: 7 } })
    assert.deepEqual([...t.said].sort(), texts(7), 'each once')
    quiet(bench, again)
  })

  test('an act of the screen afar past its deadline: every repeat, while it runs or after, here or on another session, is `timeout` and never sent', async () => {
    const t = fakeTetherd(5)
    const bench = await start(t, { writes: pipeWrites(t.write, { timeoutMs: 400 }) })
    const SEND = OP_CODES['talk.soul-send']
    const send = (s: DeviceSession, text: string, id: Bytes): Promise<DeviceReply> => s.request(SEND, { chat: 'c_1', text }, { actId: id })
    const late = { status: RES_STATUS.failed, body: { error: 'timeout' } }
    t.hold = true
    const id = actId()
    const first = send(bench.fresh, 'uma', id)
    await until(() => t.held.length === 1 || undefined, 5_000, 'it at tetherd')
    const other = await bench.connect()
    assert.deepEqual(await Promise.all([first, send(bench.fresh, 'uma', id), send(other, 'uma', id)]), [late, late, late])
    assert.deepEqual(await send(bench.fresh, 'uma', id), late)
    bench.fresh.leg.close()
    const again = await bench.connect()
    assert.deepEqual(await send(again, 'uma', id), late)
    assert.deepEqual(t.said, ['uma'], 'tetherd was asked once')

    // The session that sent it falls before the deadline.
    const id2 = actId()
    void send(again, 'duas', id2).catch(() => {})
    await until(() => t.held.length === 2 || undefined, 5_000, 'the second at tetherd')
    again.leg.close()
    await sleep(500)
    assert.deepEqual(await send(other, 'duas', id2), late)
    t.hold = false
    for (const h of t.held.splice(0)) h()
    await sleep(50)
    assert.deepEqual(await send(other, 'duas', id2), late, 'the answer that came late sends nothing either')
    assert.deepEqual(t.said, ['uma', 'duas'])
    assert.notDeepEqual(await send(other, 'três', actId()), late)
    assert.deepEqual(t.said, ['uma', 'duas', 'três'], 'another act goes')
  })

  test('an act of the screen afar that timed out on a read of its own, before it left, runs when it is sent again', async () => {
    let slow = true
    const wrote: string[] = []
    const reads = pipeReads(async (b) => {
      if (slow) await sleep(400)
      return { result: b.name === 'folders' ? { folders: ['C:\\p\\web'] } : { board: { filter: {} } } }
    }, { timeoutMs: 150 })
    const bench = await start(fakeTetherd(5), { reads, writes: pipeWrites(async (b) => { wrote.push(b.name); return { result: {} } }) })
    const id = actId()
    const set = (): Promise<DeviceReply> => bench.fresh.request(OP_CODES['items.board.set'], { id: 'b_1234567', filter: { dir: ['web'] } }, { actId: id })
    assert.deepEqual(await set(), { status: RES_STATUS.failed, body: { error: 'timeout' } })
    assert.deepEqual(wrote, [])
    slow = false
    await set()
    assert.equal(wrote.length, 1)
  })

  test('a write of the screen afar whose pipe breaks, or whose answer nobody can read, is `unsure` and sent once; broken on a read before it left, it runs again', async () => {
    let how: 'breaks' | 'odd' | 'fine' = 'breaks', readBreaks = false
    const wrote: string[] = []
    const reads = pipeReads(async (b) => {
      if (readBreaks) throw new Error('a conexão fechou')
      return { result: b.name === 'folders' ? { folders: ['C:\\p\\web'] } : { board: { filter: {} } } }
    })
    const bench = await start(fakeTetherd(5), { reads, writes: pipeWrites(async (b) => {
      wrote.push(b.name)
      if (how === 'breaks') throw new Error('a conexão fechou')
      return { result: how === 'odd' ? new Proxy({}, { get: (_, k) => { if (k === 'then') return undefined; throw new Error('ilegível') } }) : {} }
    }) })
    const unsure = { status: RES_STATUS.failed, body: { error: 'unsure' } }
    const set = (id: Bytes): Promise<DeviceReply> => bench.fresh.request(OP_CODES['items.board.set'], { id: 'b_1234567', filter: { dir: ['web'] } }, { actId: id })
    for (how of ['breaks', 'odd'] as const) {
      const id = actId()
      wrote.length = 0
      assert.deepEqual(await set(id), unsure, how)
      how = 'fine'
      assert.deepEqual(await set(id), unsure)
      assert.equal(wrote.length, 1)
    }
    const id = actId()
    wrote.length = 0
    readBreaks = true
    assert.deepEqual(await set(id), { status: RES_STATUS.failed, body: { error: 'failed' } })
    readBreaks = false
    assert.equal((await set(id)).status, RES_STATUS.ok)
    assert.equal(wrote.length, 1)
  })

  test('an act that waited its time in a full lane is `timeout`, on every repeat too, and never reaches tetherd', async () => {
    let skew = 0
    const t = fakeTetherd(5)
    let room = false
    const seen: string[] = []
    const acts: PipeActs = {
      get room() { return room }, inflight: 0, late: 0, read: async () => ({}),
      act: (m) => { seen.push(m.t); const answer = Promise.resolve({}); return { answer, settled: answer.then((reply) => ({ ok: true as const, reply })) } },
    }
    const bench = await start(t, { now: () => Date.now() + skew, acts, writes: pipeWrites(t.write, { timeoutMs: 60_000 }), writeTimeoutMs: 60_000 })
    const s = bench.fresh
    const late = { status: RES_STATUS.failed, body: { error: 'timeout' } }
    t.hold = true
    const held = texts(4).map((text) => say(s, text, actId()))
    await until(() => t.held.length === 4 || undefined, 5_000, 'four at tetherd')
    const id = actId(), from = bench.audits().length
    const waits = [say(s, 'velha', id), say(s, 'velha', id)]
    const markId = actId()
    const unseen = (): Promise<DeviceReply> => s.request(OP_CODES['house.unseen'], { slotId: 'a1' }, { actId: markId })
    const mark = unseen()
    await s.request(INFO)
    for (let left = ACT_EXPIRY_MS; left > 0; left -= 15_000) { skew += 15_000; await sleep(250) }
    assert.deepEqual(await Promise.all([...waits, mark]), [late, late, late])
    assert.deepEqual(bench.audits().slice(from).filter((a) => a.act === 'channels.say').map((a) => a.result), ['timeout', 'replay'])
    const repeat = say(s, 'velha', id)
    await s.request(INFO)
    t.hold = false
    for (const h of t.held.splice(0)) h()
    for (const r of await Promise.all(held)) assert.equal(r.status, RES_STATUS.ok, 'what ran is not touched')
    assert.deepEqual([await repeat, await say(s, 'velha', id)], [late, late])
    assert.equal((await say(s, 'nova', actId())).status, RES_STATUS.ok)
    assert.deepEqual(t.said, [...texts(4), 'nova'])
    assert.deepEqual(seen, [])
    room = true
    assert.equal((await unseen()).status, RES_STATUS.ok, 'one that is the same when repeated is not remembered')
    assert.deepEqual(seen, ['unseen'])
  })

  test('an act made for a portal that is gone is `unsure` at the next one and never runs there; made for this one, or with no birth, it runs', async () => {
    const a = new Uint8Array(8).fill(0xa1), b = new Uint8Array(8).fill(0xb2)
    const t = fakeTetherd(5)
    const bench = await start(t, { births: [a, b] })
    const unsure = { status: RES_STATUS.failed, body: { error: 'unsure' } }, ok = { status: RES_STATUS.ok, body: { seq: 7 } }
    const tell = (s: DeviceSession, text: string, id: Bytes, born?: Bytes): Promise<DeviceReply> => s.request(SAY, { channel: 'c_1', text }, { actId: id, ...(born ? { born } : {}) })
    const bornOf = async (s: DeviceSession): Promise<unknown> => (await s.request(INFO)).body.born
    assert.equal(await bornOf(bench.fresh), 'a1'.repeat(8))
    const id = actId()
    assert.deepEqual(await tell(bench.fresh, 'uma', id, a), ok)
    assert.deepEqual(await tell(bench.fresh, 'uma', id, b), ok, 'what is known here is answered, whatever the birth')
    await bench.restart()
    const s = await bench.connect()
    assert.equal(await bornOf(s), 'b2'.repeat(8))
    await present(s, auth(bench))
    t.said.length = 0
    const from = bench.audits().length
    assert.deepEqual([await tell(s, 'uma', id, a), await tell(s, 'uma', id, a)], [unsure, unsure])
    assert.deepEqual(bench.audits().slice(from).map((l) => [l.act, l.result]), [['channels.say', 'unsure'], ['channels.say', 'unsure']])
    assert.deepEqual(t.said, [])
    // Before the proof is looked at: a per-act line with a proof of nothing.
    const proof = { uvCtr: 1, authenticatorData: new Uint8Array(37), clientDataJSON: new Uint8Array(2), signature: new Uint8Array(70) }
    assert.deepEqual(await s.request(OP_CODES['procs.new'], {}, { actId: actId(), born: a, uvProof: proof }), unsure)
    assert.deepEqual(await tell(s, 'duas', actId(), b), ok)
    assert.deepEqual(await tell(s, 'três', actId()), ok)
    assert.deepEqual(t.said, ['duas', 'três'])

    // Together in the line, in either order: the foreign one starts nothing, and changes the answer of no other.
    t.hold = true
    const busy = texts(4).map((text) => tell(s, text, actId()))
    await until(() => t.held.length === 4 || undefined, 5_000, 'four at tetherd')
    t.said.length = 0
    const one = actId(), two = actId(), three = actId()
    const got = [
      tell(s, 'depois', one, a), tell(s, 'depois', one, b), tell(s, 'antes', two), tell(s, 'antes', two, a),
      tell(s, 'ninguém', three, a), tell(s, 'ninguém', three, new Uint8Array(8)),
    ]
    await s.request(INFO)
    t.hold = false
    for (const h of t.held.splice(0)) h()
    await Promise.all(busy)
    const r = await Promise.all(got)
    assert.deepEqual([r[0], r[1], r[2], r[4], r[5]], [unsure, ok, ok, unsure, unsure])
    assert.ok([JSON.stringify(ok), JSON.stringify(unsure)].includes(JSON.stringify(r[3])), 'in doubt, or what came of it here')
    assert.deepEqual(t.said.sort(), ['antes', 'depois'], 'each once')
  })

  test('nothing that waits of a revoked device runs', async () => {
    const t = fakeTetherd(5)
    const bench = await start(t)
    t.hold = true
    for (const text of texts(6)) void say(bench.fresh, text, actId()).catch(() => {})
    await until(() => t.held.length === 4 || undefined, 5_000, 'four at tetherd')
    await bench.fresh.request(INFO)
    const revoking = bench.house.revoke(toHex(bench.device.result!.deviceId), [])
    t.hold = false
    for (const h of t.held.splice(0)) h()
    await revoking
    await sleep(100)
    assert.deepEqual(t.said, texts(4))
    assert.equal(bench.audits().filter((a) => a.act === 'channels.say' && a.result === 'dropped:ended').length, 2)
  })

  test('a proof does not age in the line; a lock meanwhile ends it, even when the device is unlocked again', async () => {
    let skew = 0
    let room = true
    const started: string[] = []
    const NEW = OP_CODES['procs.new']
    const folder = folderId('C:\\p', true)
    const acts: PipeActs = {
      get room() { return room }, inflight: 0, late: 0,
      act: (m) => {
        started.push((m as unknown as { name: string }).name)
        const answer = Promise.resolve({ proc: { name: (m as unknown as { name: string }).name, status: 'running', run: 1, card: { command: 'node', cwd: 'C:\\p', env: {}, ports: [] } } })
        return { answer, settled: answer.then((reply) => ({ ok: true as const, reply })) }
      },
      read: async () => { throw new ActError('refused', 'unknown-proc') },
    }
    const bench = await startHouseBench({
      origin: ORIGIN, now: () => Date.now() + skew, acts,
      reads: { read: async () => ({ engines: [], profiles: [], desks: [], folders: [{ id: folder, label: 'web', kind: 'project', path: 'C:\\p' }] }) },
    })
    benches.push(bench)
    const s = bench.fresh
    const auth = await registerAndUnlock(s, bench.device.kD.pub)
    const bodyOf = (name: string) => ({ name, command: 'node server.js', description: 'x', folder })
    const make = (name: string): Promise<DeviceReply> => act(s, auth, NEW, bodyOf(name))
    /** The house's clock runs, its heartbeats answered on the way. */
    const pass = async (ms: number): Promise<void> => { for (let left = ms; left > 0; left -= 15_000) { skew += 15_000; await sleep(250) } }

    room = false
    // The person takes most of the challenge's life to prove herself; the rest of it passes in the line.
    const uvCtr = (await s.request(OP_CODES['uv.challenge'], { purpose: 'act', op: NEW })).body.uvCtr as number
    await pass(UV_CHALLENGE_TTL_MS - 15_000)
    const id = actId(), raw = utf8(JSON.stringify(bodyOf('esperou')))
    const uvProof = await auth.assert(await assertionChallenge(s.session.sessionId, uvCtr, { purpose: 'act', op: NEW, actId: id, body: raw }), uvCtr)
    const waited = s.request(NEW, {}, { actId: id, raw, uvProof })
    await sleep(100)
    await pass(30_000)
    assert.deepEqual(started, [])
    room = true
    assert.equal((await waited).status, RES_STATUS.ok, 'its challenge was alive when it arrived')
    assert.deepEqual(started, ['esperou'])

    room = false
    const locked = make('trancado')
    await sleep(100)
    assert.equal((await s.request(OP_CODES['session.lock'], {}, { actId: actId() })).status, RES_STATUS.ok)
    assert.equal((await present(s, auth)).status, RES_STATUS.ok)
    room = true
    assert.equal((await locked).status, RES_STATUS.presenceRequired)
    assert.deepEqual(started, ['esperou'])
  })
})
