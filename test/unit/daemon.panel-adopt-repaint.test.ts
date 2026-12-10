// A tetherd that adopts a busy Claude from tether-ptyd takes the host's ring as the slot's scrollback. The ring is bounded
// and Claude, once painted, only rewrites the cells that change (the spinner row): after some minutes of work the full
// paint has fallen off the ring, and a screen reader born from it (the conductor's `look()`) sees no input box nor
// rulers. The adoption must leave the slot readable: ask the pty for a full repaint (ConPTY repaints its whole screen on
// any resize, a same-size one included, without the child hearing of it) at the size the pty really has.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, test } from 'node:test'
import { readRun } from '../../src/core/store.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { createScreenReaders } from '../../extensions/for-agents/screen/index.ts'
import { readClaudeScreen } from '../../extensions/conductor-claude/screen.ts'
import { Recorder, removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const COLS = 50
const ROWS = 23
/** A small ring, so the full paint leaves it in seconds (the real one, 256K chars, takes ~6.6 min of Claude busy). */
const RING = 4096
const CHILD = fileURLToPath(new URL('../fixtures/claude-busy-midstream/child.mjs', import.meta.url))
const RULER = '─'.repeat(20)

describe('daemon: adopting a busy Claude whose full paint left the host ring', () => {
  const home = tempHome()
  const cwd = join(home, 'work')
  const hostPipe = uniquePipe(home)
  let host: ProcHost
  let daemon: Daemon
  let rec: Recorder
  const connectPanelHost = (launch: boolean): Promise<HostClient | undefined> => (launch ? HostClient.open(hostPipe) : HostClient.tryOpen(hostPipe))
  const boot = (): Promise<Daemon> => startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, panelHost: true, connectPanelHost })

  before(async () => {
    mkdirSync(cwd)
    mkdirSync(join(home, 'host'))
    host = new ProcHost({ home: join(home, 'host'), pipe: hostPipe, persist: false, scrollbackChars: RING })
    await host.listen()
    daemon = await boot()
    rec = await Recorder.connect(daemon.pipe)
  })
  after(async () => {
    rec?.close()
    await daemon?.close()
    await host?.close()
    await removeHome(home)
  })

  test('after adoption the reader sees the input box and both rulers, at the size the pty has', async () => {
    const { slot } = await rec.client.request({ t: 'create', kind: 'shell', cwd, start: true })
    const slotId = slot!.slotId
    const pid = slot!.pid!
    await rec.client.request({ t: 'attach', slotId, cols: COLS, rows: ROWS })
    rec.client.input(slotId, `node "${CHILD}"\r`)
    await rec.see(slotId, /Calculating/)
    await waitUntil(() => readRun(home, slotId)?.agentPid === pid, 10_000, 'run file of the slot')
    await sleep(3000) // the spinner keeps writing: the full paint leaves the 4K ring

    rec.close()
    await daemon.abandon()
    // Precondition: the host's ring starts after the last full paint (no ruler in it).
    const probe = (await HostClient.tryOpen(hostPipe))!
    const ring = (await probe.request({ t: 'attach', name: slotId })).scrollback ?? ''
    probe.close()
    assert.ok(ring.length > 0 && !ring.includes(RULER), 'the ring holds only spinner updates, no full paint')

    daemon = await boot()
    rec = await Recorder.connect(daemon.pipe)
    assert.equal(daemon.slots().find((x) => x.slotId === slotId)?.status, 'running', 'adopted')

    // Read as the conductor does: a fresh reader fed the whole scrollback. `observe` sets no size (a sized attach would
    // itself resize the pty and repaint it, hiding what an adoption with no window attached leaves behind).
    const readers = createScreenReaders({ joinWrapped: false }) // one line per row, as the for-agents verbs read
    let seen: ReturnType<typeof readClaudeScreen> = { kind: 'unknown' }
    let screen: string[] = []
    let reported = { cols: 0, rows: 0 }
    try {
      const deadline = Date.now() + 5000 // the repaint the adoption asks for arrives a moment later
      for (;;) {
        readers.drop(slotId)
        const a = await rec.client.request({ t: 'attach', slotId, observe: true })
        reported = { cols: a.cols!, rows: a.rows! }
        const data = a.scrollback ?? ''
        const text = await readers.read(slotId, () => ({ data, cols: COLS, rows: ROWS, start: 0, end: data.length, reset: false }))
        screen = text.screen
        seen = readClaudeScreen(text.screen, text.ghost)
        if (seen.boxText !== undefined || Date.now() > deadline) break
        await sleep(200)
      }
    } finally {
      readers.dispose()
    }
    assert.equal(seen.kind, 'busy', `the reader sees Claude busy with its box; screen:\n${screen.join('\n')}`)
    assert.equal(seen.boxText, '', `the empty input box is read; screen:\n${screen.join('\n')}`)
    assert.equal(screen.filter((l) => l.startsWith(RULER)).length, 2, 'both rulers are on the screen')
    assert.deepEqual(reported, { cols: COLS, rows: ROWS }, 'the adopted slot reports the size the pty has, not the default')
  })
})

/** The screen a fresh reader makes of `data` at the pane's size, one line per row (as the for-agents verbs read). */
async function readFresh(data: string): Promise<{ screen: string[]; seen: ReturnType<typeof readClaudeScreen> }> {
  const readers = createScreenReaders({ joinWrapped: false })
  try {
    const text = await readers.read('x', () => ({ data, cols: COLS, rows: ROWS, start: 0, end: data.length, reset: false }))
    return { screen: text.screen, seen: readClaudeScreen(text.screen, text.ghost) }
  } finally {
    readers.dispose()
  }
}

describe('daemon: adopting from a host that does not report the pty size (an older tether-ptyd)', () => {
  const home = tempHome()
  const cwd = join(home, 'work')
  const hostPipe = uniquePipe(home)
  let host: ProcHost
  let daemon: Daemon
  let rec: Recorder
  let legacy = false
  /** An older host: its `attach` replies carry no cols/rows. */
  const asLegacy = (c: HostClient | undefined): HostClient | undefined => {
    if (!c || !legacy) return c
    const request = c.request.bind(c)
    c.request = (async (msg: Parameters<HostClient['request']>[0]) => {
      const r = await request(msg)
      if (msg.t === 'attach') { delete r.cols; delete r.rows }
      return r
    }) as HostClient['request']
    return c
  }
  const connectPanelHost = async (launch: boolean): Promise<HostClient | undefined> => asLegacy(launch ? await HostClient.open(hostPipe) : await HostClient.tryOpen(hostPipe))
  const boot = (): Promise<Daemon> => startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, panelHost: true, connectPanelHost, scrollbackChars: RING })
  const hostSize = async (name: string): Promise<{ cols?: number; rows?: number }> => {
    const probe = (await HostClient.tryOpen(hostPipe))!
    try {
      const a = await probe.request({ t: 'attach', name })
      return { cols: a.cols, rows: a.rows }
    } finally {
      probe.close()
    }
  }

  before(async () => {
    mkdirSync(cwd)
    mkdirSync(join(home, 'host'))
    host = new ProcHost({ home: join(home, 'host'), pipe: hostPipe, persist: false, scrollbackChars: RING })
    await host.listen()
    daemon = await boot()
    rec = await Recorder.connect(daemon.pipe)
  })
  after(async () => {
    rec?.close()
    await daemon?.close()
    await host?.close()
    await removeHome(home)
  })

  test('the slot keeps its guess and nothing resizes the pty, not the adoption nor a reader born from an overflowed ring', async () => {
    const { slot } = await rec.client.request({ t: 'create', kind: 'shell', cwd, start: true })
    const slotId = slot!.slotId
    const pid = slot!.pid!
    await rec.client.request({ t: 'attach', slotId, cols: COLS, rows: ROWS })
    rec.client.input(slotId, `node "${CHILD}"\r`)
    await rec.see(slotId, /Calculating/)
    await waitUntil(() => readRun(home, slotId)?.agentPid === pid, 10_000, 'run file of the slot')
    assert.deepEqual(await hostSize(slotId), { cols: COLS, rows: ROWS }, 'a current host reports the size')

    rec.close()
    await daemon.abandon()
    legacy = true
    daemon = await boot()
    rec = await Recorder.connect(daemon.pipe)
    assert.equal(daemon.slots().find((x) => x.slotId === slotId)?.status, 'running', 'adopted')
    await sleep(3000) // the spinner overflows the slot's 4K scrollback too
    const r = await rec.client.request({ t: 'read-screen', slotId })
    assert.ok(r.screen!.start > 0, 'the slot ring overflowed: a reader born now would ask for a repaint if the size were known')
    await sleep(500)
    const a = await rec.client.request({ t: 'attach', slotId, observe: true })
    assert.deepEqual({ cols: a.cols, rows: a.rows }, { cols: 120, rows: 30 }, 'the slot keeps the default guess, as before')
    assert.deepEqual(await hostSize(slotId), { cols: COLS, rows: ROWS }, 'the pty was not resized to the guess')
  })
})

describe('daemon: a reader born from a slot ring that overflowed', () => {
  test('the first read asks the pty for a repaint at its size; a read right after sees the box and both rulers', async () => {
    const home = tempHome()
    const cwd = join(home, 'work')
    mkdirSync(cwd)
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, panelHost: false, connectPanelHost: async () => undefined, scrollbackChars: RING })
    const rec = await Recorder.connect(daemon.pipe)
    try {
      const { slot } = await rec.client.request({ t: 'create', kind: 'shell', cwd, start: true })
      const slotId = slot!.slotId
      await rec.client.request({ t: 'attach', slotId, cols: COLS, rows: ROWS })
      rec.client.input(slotId, `node "${CHILD}"\r`)
      await rec.see(slotId, /Calculating/)
      await sleep(3000) // the spinner pushes the full paint (and the attach's own repaint) off the 4K ring
      const first = (await rec.client.request({ t: 'read-screen', slotId })).screen!
      assert.ok(first.start > 0 && !first.data.includes(RULER), 'the ring overflowed and holds no full paint')
      assert.equal((await readFresh(first.data)).seen.kind, 'unknown', 'a reader born from it cannot read Claude')

      let got = await readFresh('')
      const deadline = Date.now() + 3000
      for (;;) {
        const s = (await rec.client.request({ t: 'read-screen', slotId, since: first.end })).screen!
        got = await readFresh(first.data + s.data)
        if (got.seen.boxText !== undefined || Date.now() > deadline) break
        await sleep(100)
      }
      assert.equal(got.seen.kind, 'busy', `the repaint the first read asked for brings the box; screen:\n${got.screen.join('\n')}`)
      assert.equal(got.seen.boxText, '')
      assert.equal(got.screen.filter((l) => l.startsWith(RULER)).length, 2, 'both rulers are on the screen')
    } finally {
      rec.close()
      await daemon.close()
      await removeHome(home)
    }
  })
})
