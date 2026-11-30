// ProcHost output/input queues (E1.3): a client that stops reading is dropped with `lag` and recovers by offset, never
// slowing another client on the same pane; bursts are batched; input above the ceiling is counted and dropped.
import assert from 'node:assert/strict'
import { connect, type Socket } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { encode, LineParser } from '../../src/daemon/ndjson.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { loadXterm } from '../../extensions/for-agents/screen/loader.ts'
import { identifyHost } from './host-auth.ts'
import { PROCD_PROTOCOL_VERSION, type HostEvent, type HostReply } from '../../src/procd/protocol.ts'
import { removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

// "FLOOD" prints 8000 numbered 100-char lines then END; "BURST" prints 20 short lines ~1 ms apart; else echo.
const CHILD = [
  "const pad = 'x'.repeat(92), NL = String.fromCharCode(10);",
  "process.stdin.on('data', (d) => {",
  "const s = String(d);",
  "if (s.includes('FLOOD')) { let o = ''; for (let i = 0; i < 8000; i++) o += 'L' + String(i).padStart(5, '0') + pad + NL; process.stdout.write(o + 'END' + NL) }",
  "else if (s.includes('BURST')) { for (let i = 0; i < 20; i++) { process.stdout.write('b' + i + NL); const t = Date.now(); while (Date.now() - t < 1); } process.stdout.write('BURSTEND' + NL) }",
  "else process.stdout.write(d);",
  "});",
  "setInterval(() => {}, 1000)",
].join(' ')

// FLOOD-CHECK-BEGIN
/**
 * The flood as a person would see it: the text of a fresh attach is drawn on a terminal (the vendored xterm, 100x30 like
 * the spawn, scrollback for everything). The ConPTY may repaint a line (cursor moved, text written again, in pieces), so
 * the raw stream is not compared line by line; the finished screen is. After the spaces at the end of each row are cut,
 * the screen must hold L00000..L07999 in a row each, in order, each exactly 'L' + 5 digits + 92 'x', then END on the next
 * row, with a single L00000 and a single L07999 on the whole screen. The raw text is still compared byte by byte with
 * what the clients received (above): that is what catches a loss in transport.
 */
async function checkFlood(original: string): Promise<void> {
  const { Terminal } = await loadXterm()
  const term = new Terminal({ cols: 100, rows: 30, scrollback: 20_000, allowProposedApi: true })
  const rows: string[] = []
  try {
    await new Promise<void>((resolve) => term.write(original, resolve))
    const buf = term.buffer.active
    for (let i = 0; i < buf.length; i++) rows.push((buf.getLine(i)?.translateToString(true) ?? '').replace(/ +$/, ''))
  } finally {
    term.dispose()
  }
  const around = (id: string): string => {
    const o = Math.max(0, original.indexOf(id))
    return JSON.stringify(original.slice(Math.max(0, o - 100), o + 100))
  }
  const count = (id: string): number => rows.filter((r) => r.includes(id)).length
  assert.equal(count('L00000'), 1, 'one L00000 on the screen')
  assert.equal(count('L07999'), 1, 'one L07999 on the screen')
  const first = rows.findIndex((r) => r.includes('L00000'))
  const pad = 'x'.repeat(92)
  for (let i = 0; i < 8000; i++) {
    const id = 'L' + String(i).padStart(5, '0')
    const want = id + pad
    if (rows[first + i] !== want) assert.fail('screen row ' + (first + i) + ' should be ' + id + ' + 92 x, it is ' + JSON.stringify(rows[first + i]) + '; original text around ' + id + ': ' + around(id))
  }
  if (rows[first + 8000] !== 'END') assert.fail('the row after L07999 should be END, it is ' + JSON.stringify(rows[first + 8000]) + '; original text around L07999: ' + around('L07999'))
}
// FLOOD-CHECK-END

type Msg = HostReply | HostEvent
class Wire {
  readonly msgs: Msg[] = []
  /** Arrival time of each message (the wait helper polls every 50 ms, too coarse for latency). */
  readonly arrived = new WeakMap<object, number>()
  private nextId = 1
  private readonly socket: Socket
  private constructor(socket: Socket) { this.socket = socket }
  static async open(pipe: string, home: string): Promise<Wire> {
    const socket = connect(pipe)
    await new Promise<void>((resolve, reject) => { socket.once('connect', () => resolve()); socket.once('error', reject) })
    socket.setEncoding('utf8')
    const w = new Wire(socket)
    const parser = new LineParser()
    socket.on('data', (chunk: string) => { for (const l of parser.push(chunk)) if (l.value) { w.msgs.push(l.value as unknown as Msg); w.arrived.set(l.value, Date.now()) } })
    await identifyHost((b) => w.request(b), pipe, home)
    return w
  }
  async request(body: Record<string, unknown>): Promise<Extract<HostReply, { t: 'ok' }>> {
    const id = this.nextId++
    this.socket.write(encode({ ...body, id }))
    await waitUntil(() => this.msgs.some((m) => 'id' in m && m.id === id), 10_000, `reply to ${String(body.t)}`)
    const r = this.msgs.find((m) => 'id' in m && m.id === id) as HostReply
    assert.equal(r.t, 'ok', r.t === 'error' ? r.message : '')
    return r as Extract<HostReply, { t: 'ok' }>
  }
  notice(body: Record<string, unknown>): void { this.socket.write(encode(body)) }
  pause(): void { this.socket.pause() }
  resume(): void { this.socket.resume() }
  data(name: string): Extract<HostEvent, { t: 'data' }>[] {
    return this.msgs.filter((m): m is Extract<HostEvent, { t: 'data' }> => m.t === 'data' && m.name === name)
  }
  text(name: string): string { return this.data(name).map((d) => d.data).join('') }
  close(): void { this.socket.destroy() }
}

type Attached = Extract<HostReply, { t: 'ok' }>

/**
 * Follows one name on a wire the way a real client does: data must continue exactly at the last offset (a hole or a
 * repeat throws), and after `lag` the client re-attaches from its last offset and epoch and joins the recovered text.
 */
class Follower {
  text: string
  off: number
  lags = 0
  lagged = false
  private cursor: number
  private readonly wire: Wire
  private readonly name: string
  private readonly epoch: string
  constructor(wire: Wire, name: string, first: Attached) {
    this.wire = wire
    this.name = name
    this.epoch = first.epoch!
    this.text = first.scrollback!
    this.off = first.off!
    this.cursor = wire.msgs.indexOf(first) + 1
  }
  pump(): void {
    while (!this.lagged && this.cursor < this.wire.msgs.length) {
      const m = this.wire.msgs[this.cursor++]!
      if (m.t === 'lag' && m.name === this.name) { this.lagged = true; this.lags++ }
      else if (m.t === 'data' && m.name === this.name) this.apply(m)
    }
  }
  private apply(m: Extract<HostEvent, { t: 'data' }>): void {
    assert.notEqual(m.off, undefined, 'data carries its offset')
    const end = m.off!
    const start = end - m.data.length
    assert.ok(start <= this.off, `hole in the stream: data starts at ${start}, the last offset is ${this.off}`)
    assert.ok(start >= this.off, `repetition in the stream: data starts at ${start}, the last offset is ${this.off}`)
    this.text += m.data
    this.off = end
  }
  async recover(): Promise<void> {
    const r = await this.wire.request({ t: 'attach', name: this.name, from: this.off, epoch: this.epoch })
    const at = this.wire.msgs.indexOf(r)
    const stray = this.wire.msgs.slice(this.cursor, at).filter((m) => m.t === 'data' && m.name === this.name)
    assert.equal(stray.length, 0, 'no data between lag and the attach reply')
    assert.equal(r.epoch, this.epoch, 'same epoch after the lag')
    assert.equal(r.off! - r.scrollback!.length, this.off, 'the recovered chunk starts exactly at the last offset')
    this.text += r.scrollback!
    this.off = r.off!
    this.cursor = at + 1
    this.lagged = false
  }
  /** Pumps until `done`; a `lag` on the way is recovered (or, with recoverLag false, fails the wait). */
  async follow(done: () => boolean, ms: number, what: string, recoverLag = true): Promise<void> {
    const deadline = Date.now() + ms
    for (;;) {
      await waitUntil(() => { this.pump(); return this.lagged || done() }, Math.max(1, deadline - Date.now()), what)
      if (!this.lagged) return
      assert.ok(recoverLag, `the client was dropped with lag while waiting for ${what}`)
      await this.recover()
    }
  }
}

const spawnReq = (name: string, home: string) => ({ t: 'spawn', name, run: 1, plan: { command: process.execPath, args: ['-e', CHILD], cwd: home, env: process.env }, cols: 100, rows: 30, home })

describe('ptyd host queues: slow client, batching, input ceiling', () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  let host: ProcHost
  const wires: Wire[] = []
  const open = async (): Promise<Wire> => { const w = await Wire.open(pipe, home); wires.push(w); return w }

  before(async () => {
    host = new ProcHost({ home, pipe, persist: false, outHighWater: 4 * 1024, outQueueMax: 32 * 1024, batchMs: 5, scrollbackChars: 4 * 1024 * 1024 })
    await host.listen()
  })
  after(async () => {
    for (const w of wires) w.close()
    await host?.close()
    await removeHome(home)
  })

  test('a client that stops reading is dropped with lag and recovers by offset; another client is not delayed', async () => {
    const slow = await open()
    const fast = await open()
    const probe = await open()
    await slow.request({ t: 'hello', v: PROCD_PROTOCOL_VERSION })
    await slow.request(spawnReq('p1', home))
    // The ConPTY prints its first 16 characters on its own time: attach only once they are in the ring.
    const probeDeadline = Date.now() + 10_000
    for (;;) {
      if ((await probe.request({ t: 'attach', name: 'p1' })).off! >= 16) break
      assert.ok(Date.now() < probeDeadline, 'the initial ConPTY output (16 characters) reached the ring')
      await sleep(25)
    }
    await probe.request({ t: 'detach', name: 'p1' })
    const a0 = await slow.request({ t: 'attach', name: 'p1' })
    const f0 = await fast.request({ t: 'attach', name: 'p1' })
    assert.equal(a0.off, f0.off)
    const epoch = a0.epoch!
    assert.equal(f0.epoch, epoch)
    // The fast client has a 32 KiB queue too: it may be dropped with lag, and then recovers by offset like any client.
    const fol = new Follower(fast, 'p1', f0)
    slow.pause()
    fast.notice({ t: 'write', name: 'p1', data: 'FLOOD\r' })
    await fol.follow(() => fol.text.includes('END'), 20_000, 'fast client saw END')
    assert.ok(host.stats().queuesDropped >= 1, 'the paused client queue was dropped')

    // the slow client is still parked; the other one gets its echo promptly
    const before = fol.text.length
    const t0 = Date.now()
    fast.notice({ t: 'write', name: 'p1', data: 'ping\r' })
    await fol.follow(() => fol.text.slice(before).includes('ping'), 5_000, 'echo of ping', false)
    const echo = fast.data('p1').find((d) => d.data.includes('ping'))!
    const ms = fast.arrived.get(echo)! - t0
    assert.ok(ms < 50, `echo took ${ms} ms`)

    slow.resume()
    await waitUntil(() => slow.msgs.some((m) => m.t === 'lag' && m.name === 'p1'), 10_000, 'lag')
    const lagAt = slow.msgs.findIndex((m) => m.t === 'lag')
    assert.equal(slow.msgs.slice(lagAt).some((m) => m.t === 'data'), false, 'no data for the name after lag')
    const got = a0.scrollback! + slow.text('p1')
    const last = slow.data('p1').at(-1)?.off ?? a0.off!
    assert.equal(a0.off! + slow.text('p1').length, last, 'received offsets stay continuous up to the drop')
    const re = await slow.request({ t: 'attach', name: 'p1', from: last, epoch })
    assert.equal(re.epoch, epoch)
    assert.equal(re.off! - last, re.scrollback!.length)
    const total = got + re.scrollback!
    const totalOff = re.off!
    fol.pump()
    assert.equal(fol.lagged, false, 'the fast client was not dropped after the flood')
    assert.equal(fol.text.slice(0, total.length), total, 'same text as the client that never lagged (or recovered)')
    assert.ok(total.includes('L07999'), 'the whole flood is present')
    assert.equal(total.split('L00000').length, 2, 'no repetition')

    // A fresh, complete attach is the truth: both clients must hold exactly its text up to their own offset.
    const check = await open()
    const full = await check.request({ t: 'attach', name: 'p1' })
    assert.equal(full.epoch, epoch)
    const base = full.off! - full.scrollback!.length
    const fullText = full.scrollback!
    const upTo = (text: string, end: number, who: string): void => {
      assert.ok(end <= full.off!, `${who} offset is within the ring`)
      assert.equal(text, fullText.slice(0, end - base), `${who} holds the same text as a fresh attach up to off ${end}`)
    }
    assert.equal(f0.off! - f0.scrollback!.length, base, 'the ring starts where the first attach saw it')
    upTo(fol.text, fol.off, 'fast client')
    upTo(total, totalOff, 'slow client')
    await checkFlood(fullText)
  })

  test('writes in a burst leave as a few data events with a continuous off', async () => {
    const w = await open()
    await w.request(spawnReq('p2', home))
    const a = await w.request({ t: 'attach', name: 'p2' })
    w.notice({ t: 'write', name: 'p2', data: 'BURST\r' })
    await waitUntil(() => w.text('p2').includes('BURSTEND'), 10_000, 'burst end')
    const ds = w.data('p2')
    let off = a.off!
    for (const d of ds) { off += d.data.length; assert.equal(d.off, off) }
    for (let i = 0; i < 20; i++) assert.ok(w.text('p2').includes(`b${i}\r\n`), `b${i} present`)
    assert.ok(ds.length <= 14, `${ds.length} data events for ~24 ms of output`)
  })
})

describe('ptyd host queues: input ceiling', () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  let host: ProcHost
  let w: Wire
  before(async () => {
    host = new ProcHost({ home, pipe, persist: false, inputMax: -1 }) // pending input is never below -1: every write is over
    await host.listen()
    w = await Wire.open(pipe, home)
  })
  after(async () => {
    w?.close()
    await host?.close()
    await removeHome(home)
  })

  test('input above the ceiling is counted and dropped', async () => {
    await w.request(spawnReq('p3', home))
    await w.request({ t: 'attach', name: 'p3' })
    w.notice({ t: 'write', name: 'p3', data: 'dropped-input' })
    await waitUntil(() => host.stats().inputDropped === 1, 5_000, 'input counted')
    await sleep(200)
    assert.equal(w.text('p3').includes('dropped-input'), false, 'the process never saw it')
  })
})
