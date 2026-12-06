// The lifecycle of background processes (app/shared/resource-life.ts) through a real tetherd and an in-process host:
// stopped is closed (still on the board), `proc rm` is a delete into the person's reserve (off the board, out of every
// agent's sight, files kept), the person restores or empties it (the app only), and stopped or reserved processes expire after
// the retention, counted with an injected clock; a stopped one still in use is kept.
// Run: node --test test/unit/daemon.procs-life.test.ts
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { procCardPath, procEventsPath } from '../../src/core/paths.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { DAY_MS } from '../../app/shared/resource-life.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

/** Polls an asynchronous condition (the purge runs on its own timer). */
async function waitUntil(cond: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await new Promise(r => setTimeout(r, 50))
  }
}

describe('processes: close, delete into the reserve, restore, empty, expire', () => {
  const home = tempHome()
  const hostPipe = uniquePipe(home)
  let host: ProcHost
  let daemon: Daemon
  let app: DaemonClient
  let agent: Recorder
  let now = Date.now()
  const kai = { as: 'kai', user: 'guga' }
  const recipe = { command: 'node', args: ['-e', 'setInterval(() => {}, 1000)'], cwd: home }
  const names = async (): Promise<string[]> => (await agent.client.request({ t: 'proc-list' })).procs!.map(p => p.name)
  const counts = async () => (await app.request({ t: 'proc-resources' })).resources!
  /** A process registered, run and stopped by kai: closed. */
  const closed = async (name: string): Promise<void> => {
    await agent.client.request({ t: 'proc-start', name, recipe, by: kai })
    await agent.client.request({ t: 'proc-stop', name, by: kai })
  }

  before(async () => {
    host = new ProcHost({ home, pipe: hostPipe, store: hostStore })
    await host.listen()
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, connectProcHost: () => HostClient.open(hostPipe), procHostReconnectMs: 300, procNow: () => now, procPurgeEveryMs: 50 })
    app = await DaemonClient.open(daemon.pipe, 'app')
    agent = await Recorder.connect(daemon.pipe)
  })
  after(async () => {
    agent?.close()
    app?.close()
    await daemon?.close()
    await host?.close()
    await removeHome(home)
  })

  test('stopped stays on the board (closed); rm moves it to the reserve: off every agent\'s list, files kept', async () => {
    await agent.client.request({ t: 'proc-start', name: 'live', recipe, by: kai })
    await closed('web')
    assert.deepEqual(await names(), ['live', 'web'])
    assert.deepEqual(await counts(), { active: 1, closed: 1, reserved: 0 })
    await agent.client.request({ t: 'proc-forget', name: 'web', by: kai })
    assert.deepEqual(await names(), ['live'])
    await assert.rejects(agent.client.request({ t: 'proc-info', name: 'web' }), /não há processo web/, 'the agent can no longer see it')
    await assert.rejects(agent.client.request({ t: 'proc-start', name: 'web', by: kai }), /não há processo web/, 'nor start it by name')
    assert.match(readFileSync(procCardPath(home, 'web'), 'utf8'), /"deletedAt"/)
    assert.ok(existsSync(procEventsPath(home, 'web')))
    assert.match(readFileSync(procEventsPath(home, 'web'), 'utf8'), /"forgotten"/)
    assert.deepEqual(await counts(), { active: 1, closed: 0, reserved: 1 })
    assert.deepEqual((await app.request({ t: 'proc-reserved' })).procs!.map(p => p.name), ['web'])
    await agent.client.request({ t: 'proc-stop', name: 'live', by: kai })
  })

  test('the reserve is the person\'s: an agent\'s client is refused', async () => {
    for (const t of ['proc-resources', 'proc-reserved'] as const) await assert.rejects(agent.client.request({ t }), /só o app/)
    await assert.rejects(agent.client.request({ t: 'proc-restore', name: 'web' }), /só o app/)
    await assert.rejects(agent.client.request({ t: 'proc-empty' }), /só o app/)
  })

  test('restore brings it back stopped, on the board, with its history', async () => {
    const back = (await app.request({ t: 'proc-restore', name: 'web' })).proc!
    assert.equal(back.status, 'stopped')
    assert.equal(back.card.deletedAt, undefined)
    assert.ok((await names()).includes('web'))
    assert.doesNotMatch(readFileSync(procCardPath(home, 'web'), 'utf8'), /"deletedAt"/)
    assert.match(readFileSync(procEventsPath(home, 'web'), 'utf8'), /"restored"/)
    await assert.rejects(app.request({ t: 'proc-restore', name: 'web' }), /reserva/, 'not in the reserve any more')
  })

  test('empty now: the reserve goes for good (files too); a new registration over a reserved name starts fresh', async () => {
    await closed('a'); await closed('b'); await closed('c')
    for (const n of ['a', 'b', 'c']) await agent.client.request({ t: 'proc-forget', name: n, by: kai })
    assert.deepEqual((await app.request({ t: 'proc-empty', names: ['a'] })).names, ['a'])
    assert.equal(existsSync(procCardPath(home, 'a')), false)
    assert.equal(existsSync(procEventsPath(home, 'a')), false)
    const reg = (await agent.client.request({ t: 'proc-start', name: 'b', recipe, by: kai })).proc!
    assert.equal(reg.status, 'running', 'b registered anew')
    assert.doesNotMatch(readFileSync(procEventsPath(home, 'b'), 'utf8'), /"forgotten"/, 'the old history went with the reserved one')
    await agent.client.request({ t: 'proc-stop', name: 'b', by: kai })
    assert.deepEqual((await app.request({ t: 'proc-empty' })).names, ['c'])
    assert.deepEqual(await counts(), { active: 0, closed: 3, reserved: 0 })
  })

  test('expiry at 30 days: stopped and reserved go, each from when it entered its state; one still in use stays', async () => {
    // Everything so far stopped "now"; one more goes to the reserve 10 days later, and web gets a use.
    now += 10 * DAY_MS
    await agent.client.request({ t: 'proc-forget', name: 'b', by: kai })
    await agent.client.request({ t: 'proc-use', name: 'web', duration: '60m', purpose: 'prova', by: kai })
    now += 20 * DAY_MS - 60_000
    await new Promise(r => setTimeout(r, 200))
    assert.deepEqual(await counts(), { active: 0, closed: 2, reserved: 1 }, 'a minute short: nothing went')
    now += 60_000
    await waitUntil(async () => (await counts()).closed === 1, 5_000, 'live expired')
    assert.deepEqual(await names(), ['web'], 'web is in use: kept')
    assert.equal(existsSync(procCardPath(home, 'live')), false, 'its files went')
    assert.deepEqual(await counts(), { active: 0, closed: 1, reserved: 1 }, 'b was deleted 10 days later: 10 days more')
    now += 10 * DAY_MS
    await waitUntil(async () => (await counts()).reserved === 0, 5_000, 'the reserved one expired')
    assert.equal(existsSync(procCardPath(home, 'b')), false)
    assert.deepEqual(await names(), ['web'], 'due again, still in use: kept, its clock starting over')
  })
})
