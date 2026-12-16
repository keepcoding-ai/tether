// The decisions only the person can take (door/decision.ts), in a real tetherd on a test home and test pipe, asked by the app's
// own side of it (app/main/decision-hold.ts): who may open one, when the app hears `ok`, and everything that lets go of it.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { decisionGuard, type HoldClient } from '../../app/main/decision-hold.ts'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const SETTLE_MS = 300
const rejectsWith = (code: string) => (e: unknown): boolean => e instanceof DaemonError && e.code === code

describe('a decision only the person can take', () => {
  let home: string
  let daemon: Daemon
  let app: DaemonClient
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m), decisionSettleMs: SETTLE_MS })
  let own = new DisposableStore()
  const person = (ext = 'probe') => door.apiFor(ext, own).person
  const connect = (kind: 'app' | 'cli' | 'test'): Promise<DaemonClient> => DaemonClient.open(daemon.pipe, kind, { home })

  before(async () => {
    home = tempHome()
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, door, log: m => logs.push(m) })
    app = await connect('app')
  })
  beforeEach(() => { own.dispose(); own = new DisposableStore(); assert.equal(person().deciding(), false, 'nothing left from the test before') })
  after(async () => { own.dispose(); app?.close(); await daemon?.close(); await removeHome(home) })

  test('open from the hold to its release; several stand together; releasing twice, or what is not there, is fine', async () => {
    const guard = decisionGuard(() => app)
    const one = await guard.hold(), two = await guard.hold()
    assert.deepEqual([one.live(), two.live(), person().deciding()], [true, true, true])
    one.release(); one.release()
    await app.request({ t: 'decision-release', hold: 'nobody' })
    assert.deepEqual([one.live(), two.live(), person().deciding()], [false, true, true])
    two.release()
    await waitUntil(() => !person().deciding(), 5_000, 'the last one released')
  })

  test('only the app opens one, and nobody releases another connection\'s', async () => {
    for (const kind of ['cli', 'test'] as const) {
      const c = await connect(kind)
      await assert.rejects(c.request({ t: 'decision-hold', hold: 'x' }), rejectsWith('app-only'))
      await app.request({ t: 'decision-hold', hold: 'x' })
      await assert.rejects(c.request({ t: 'decision-release', hold: 'x' }), rejectsWith('app-only'))
      const other = await connect('app')
      await other.request({ t: 'decision-release', hold: 'x' })
      assert.equal(person().deciding(), true)
      await assert.rejects(app.request({ t: 'decision-hold', hold: 'x' }), rejectsWith('bad-request'))
      assert.equal(person().deciding(), true, 'a repeated name leaves the one that stands')
      await app.request({ t: 'decision-release', hold: 'x' })
      c.close(); other.close()
    }
    await assert.rejects(app.request({ t: 'decision-hold', hold: '' }), rejectsWith('bad-request'))
  })

  test('ok comes only after what was under way ended, and acts are refused from before that', async () => {
    let end!: () => void
    let seen: boolean | undefined
    person().onDeciding(() => { seen = person().deciding(); return new Promise<void>(r => { end = r }) })
    let answered = false
    const opening = decisionGuard(() => app).hold().then(h => { answered = true; return h })
    await waitUntil(() => seen !== undefined, 5_000, 'the participant was told')
    await sleep(50)
    assert.deepEqual([seen, answered], [true, false])
    end()
    const hold = await opening
    assert.equal(hold.live(), true)
    hold.release()
    await waitUntil(() => !person().deciding(), 5_000, 'released')
  })

  test('what does not end in time, or cannot say it ended, refuses it and leaves nothing held', async () => {
    const stuck = person().onDeciding(() => new Promise(() => {}))
    await assert.rejects(decisionGuard(() => app).hold(), rejectsWith('machine-busy'))
    assert.equal(person().deciding(), false)
    stuck.dispose()
    person('broken').onDeciding(() => { throw new Error('quebrou') })
    await assert.rejects(decisionGuard(() => app).hold(), rejectsWith('machine-busy'))
    assert.equal(person().deciding(), false)
    assert.ok(logs.some(l => /broken/.test(l) && /quebrou/.test(l)))
  })

  test('a connection that falls takes its holds with it, the standing and the opening one; the app sees its hold dead', async () => {
    const falls = await connect('app')
    const hold = await decisionGuard(() => falls).hold()
    let told = 0
    person().onDeciding(() => { told++; return new Promise(() => {}) })
    const opening = falls.request({ t: 'decision-hold', hold: 'opening' })
    opening.catch(() => {})
    await waitUntil(() => told === 1, 5_000, 'the second one is opening')
    falls.close()
    await waitUntil(() => !person().deciding(), SETTLE_MS / 2, 'both gone with the connection')
    await waitUntil(() => !hold.live(), 5_000, 'the app knows')
    await assert.rejects(opening)
    hold.release()
  })

  test('one released while it opens never stands', async () => {
    let end!: () => void
    person().onDeciding(() => new Promise<void>(r => { end = r }))
    const opening = app.request({ t: 'decision-hold', hold: 'y' })
    const refused = assert.rejects(opening, rejectsWith('bad-request'))
    await waitUntil(() => end !== undefined, 5_000, 'opening')
    await app.request({ t: 'decision-release', hold: 'y' })
    end()
    await refused
    assert.equal(person().deciding(), false)
  })

  test('no connection, a tetherd that does not know the request, one that hangs: no hold, and nothing stays asked', async () => {
    await assert.rejects(decisionGuard(() => undefined).hold())
    const asked: string[] = []
    const listeners = new Set<() => void>()
    const fake = (answer: (t: string) => Promise<never>): HoldClient => ({
      request: body => { asked.push(body.t); return answer(body.t) },
      once: (_e, l) => listeners.add(l), off: (_e, l) => listeners.delete(l),
    })
    await assert.rejects(decisionGuard(() => fake(() => Promise.reject(new DaemonError('bad-request', 'mensagem desconhecida')))).hold(), rejectsWith('bad-request'))
    await assert.rejects(decisionGuard(() => fake(() => new Promise<never>(() => {})), 20).hold(), /não respondeu a tempo/)
    assert.deepEqual(asked, ['decision-hold', 'decision-release', 'decision-hold', 'decision-release'])
    assert.equal(listeners.size, 0)
  })
})
