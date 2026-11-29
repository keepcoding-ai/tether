// RR6 3.6: keys typed from afar leave a durable trace in tetherd.log, one line per burst (keys into one slot with no pause longer
// than the gap), with the byte count and the first/last instant, never the keys. Proved on a bench tetherd (home under the bench
// dir, a real shell in a PTY, a portal credential of its own; never the person's tether), with the log injected and a short gap:
// - three inputs from `remote` in a row → one line with the sum of their bytes;
// - a pause longer than the gap, then more keys → a second line;
// - keys from an `app` client never make a line;
// - the `remote` connection drops mid-burst → the line is written;
// - an orderly shutdown closes the open burst;
// - the keys themselves (a canary) never appear in any log line.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { DaemonClient } from '../../src/daemon/client.ts'
import { setPortalCredential } from '../../src/daemon/handshake.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, uniquePipe } from './daemon.helpers.ts'
import { benchHome, until } from './remoted.helpers.ts'

const GAP_MS = 400
const CANARY = 'Zq7canary'
const LINE = /^slot (\S+): afar typed: bytes=(\d+) from=(\S+) to=(\S+)$/

describe('tetherd: a durable line per burst typed from afar (RR6 3.6)', () => {
  const home = benchHome('tether-afar-typed-')
  const pipe = uniquePipe(home)
  const cred = randomBytes(32)
  let daemon: Daemon
  let app: Recorder
  let slotId: string
  const remotes: DaemonClient[] = []
  const logs: string[] = []
  const lines = (): RegExpExecArray[] => logs.map((m) => LINE.exec(m)).filter((m): m is RegExpExecArray => m !== null)
  const openRemote = async (): Promise<DaemonClient> => {
    const r = await DaemonClient.open(pipe, 'remote', { home, cred: cred.toString('hex') })
    remotes.push(r)
    await r.request({ t: 'attach', slotId, observe: true })
    return r
  }
  /** Waits for line number `n` (1-based) and returns it. */
  const nth = async (n: number): Promise<RegExpExecArray> => {
    await until(() => lines().length >= n || undefined, 5_000, `afar line ${n}`)
    return lines()[n - 1]!
  }

  before(async () => {
    const cwd = join(home, 'work')
    mkdirSync(cwd)
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, afarBurstGapMs: GAP_MS, log: (m) => logs.push(m) })
    setPortalCredential(home, cred)
    app = await Recorder.connect(pipe)
    slotId = (await app.client.request({ t: 'create', kind: 'shell', cwd, start: true })).slot!.slotId
  })
  after(async () => {
    for (const r of remotes) r.close()
    app?.close(); setPortalCredential(home, undefined)
    await daemon?.close(); await removeHome(home)
  })

  test('three inputs from remote in a row → one line with the sum of the bytes', async () => {
    const r = await openRemote()
    r.input(slotId, CANARY) // 9 bytes
    r.input(slotId, `${CANARY}é`) // 11 bytes (é is two in UTF-8)
    r.input(slotId, 'abc') // 3 bytes
    await r.request({ t: 'detach', slotId }) // no longer watched from afar: the burst closes
    const l = await nth(1)
    assert.equal(l[1], slotId)
    assert.equal(l[2], '23')
    assert.ok(Date.parse(l[3]!) <= Date.parse(l[4]!), 'from is not after to')
    await sleep(GAP_MS * 2)
    assert.equal(lines().length, 1, 'one line for the burst')
  })

  test('a pause longer than the gap, then more keys → a second line', async () => {
    const r = await openRemote()
    r.input(slotId, 'abcd')
    await sleep(GAP_MS * 2.5)
    r.input(slotId, 'xy') // closes the first burst lazily, opens another
    const l = await nth(2)
    assert.equal(l[2], '4')
    await r.request({ t: 'detach', slotId })
    assert.equal((await nth(3))[2], '2')
  })

  test('keys from an app client never make a line', async () => {
    const r = await openRemote() // watched from afar, but the keys come from the app
    const n = lines().length
    app.client.input(slotId, CANARY)
    app.client.input(slotId, CANARY)
    await sleep(GAP_MS * 2)
    await r.request({ t: 'detach', slotId })
    await sleep(300)
    assert.equal(lines().length, n)
  })

  test('the remote connection drops mid-burst → the line is written', async () => {
    const r = await openRemote()
    const n = lines().length
    r.input(slotId, '12345')
    await sleep(100)
    r.close()
    assert.equal((await nth(n + 1))[2], '5')
  })

  test('an orderly shutdown closes the open burst; the keys never appear in the log', async () => {
    const r = await openRemote()
    const n = lines().length
    r.input(slotId, `${CANARY}!`)
    await sleep(100)
    await daemon.close()
    assert.equal((await nth(n + 1))[2], '10')
    for (const m of logs) assert.doesNotMatch(m, new RegExp(CANARY), 'the keys never reach the log')
  })
})
