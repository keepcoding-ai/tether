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
