// The lease of background processes (app/shared/resource-lease.ts, kind 'process') through a real tetherd and an in-process
// host, with an injected clock and a fast sweep: a run started now carries the 4 h default and, past it with no renewal, runs
// on: the tether records a new default lease in its own name and calls the panel that started it to investigate, once per
// deadline. A run started before leases existed (its `started` without the mark) is
// grandfathered: "sem prazo", never stopped by a lease, however long it runs.
// Run: node --test test/unit/daemon.procs-lease.test.ts
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { procEventsPath, procLogsDir, slotNoticesPath } from '../../src/core/paths.ts'
import { parseNotices } from '../../src/daemon/notices.ts'
import type { ProcEvent } from '../../src/daemon/procs.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const H = 3_600_000

async function waitUntil(cond: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await new Promise(r => setTimeout(r, 50))
  }
}

describe('processes: the lease', () => {
  const home = tempHome()
  const hostPipe = uniquePipe(home)
  let host: ProcHost
  let daemon: Daemon
  let agent: Recorder
  let now = Date.now()
  const kai = { as: 'kai', user: 'guga' }
  const recipe = { command: 'node', args: ['-e', 'setInterval(() => {}, 1000)'], cwd: home }
  const boot = async (): Promise<void> => {
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, connectProcHost: () => HostClient.open(hostPipe), procHostReconnectMs: 300, procNow: () => now, procLeaseSweepMs: 50 })
    agent = await Recorder.connect(daemon.pipe)
  }
  const info = async (name: string) => (await agent.client.request({ t: 'proc-info', name })).proc!

  const events = (name: string): ProcEvent[] => readFileSync(procEventsPath(home, name), 'utf8').trim().split('\n').map(l => JSON.parse(l) as ProcEvent)
  /** The leases the tether itself recorded for a run that outlived its own. */
  const byTether = (name: string): ProcEvent[] => events(name).filter(e => e.kind === 'lease-set' && e.by?.label === 'tether')
  /** The notices left to the panel about `name` (no agent takes them: the panels are plain shells). */
  const notices = (slotId: string, name: string): string[] => {
    const f = slotNoticesPath(home, slotId)
    return existsSync(f) ? parseNotices(readFileSync(f, 'utf8')).map(n => n.text).filter(t => t.includes(`] ${name} `) || t.includes(`processo ${name}`)) : []
  }
  const settle = () => new Promise(r => setTimeout(r, 500))
  const panel = async (name: string): Promise<string> => (await agent.client.request({ t: 'create', kind: 'shell', cwd: home, name })).slot!.slotId
  const alive = async (name: string): Promise<void> => {
    assert.equal((await info(name)).status, 'running', `${name} runs on`)
    assert.ok(!events(name).some(e => e.kind === 'stop-requested' || e.kind === 'ended'), `nobody stopped ${name}`)
  }

  before(async () => {
    host = new ProcHost({ home, pipe: hostPipe, store: hostStore })
    await host.listen()
    await boot()
  })
  after(async () => {
    agent?.close()
    await daemon?.close()
    await host?.close()
    await removeHome(home)
  })

  test('past its deadline a live run runs on, its owner called once; again only at the next deadline; a restart keeps the new lease', async () => {
    now = Date.now()
    const slotId = await panel('dona')
    await agent.client.request({ t: 'proc-start', name: 'segue', recipe, by: { slotId, user: 'guga' } })
    now += 4 * H - 60_000
    await settle()
    assert.deepEqual(notices(slotId, 'segue'), [], 'nothing before the deadline')
    now += 2 * 60_000
    await waitUntil(async () => notices(slotId, 'segue').length > 0, 15_000, 'the call to investigate')
    await settle()
    const [text, ...rest] = notices(slotId, 'segue')
    assert.deepEqual(rest, [], 'one call')
    assert.match(text!, /segue roda há 4 h( 1 min)? e o prazo venceu; o tether não o parou\. O log não tem nenhuma linha; ninguém declarou uso\. Investigue: tether proc logs segue\./)
    await alive('segue')
    const [set, ...others] = byTether('segue')
    assert.deepEqual(others, [])
    assert.equal(Date.parse(set!.until!), now + 4 * H, 'the default of the kind, from the deadline met')
    assert.match(set!.reason!, /o prazo venceu/)
    // The daemon starts again over the live run.
    agent.close()
    await daemon.close()
    await boot()
    await waitUntil(async () => (await info('segue')).status === 'running', 15_000, 'found again')
    assert.equal((await info('segue')).lease?.until, set!.until, 'the recorded lease holds after a restart')
    now += 4 * H - 60_000
    await settle()
    assert.equal(notices(slotId, 'segue').length, 1, 'no second call before the next deadline')
    now += 2 * 60_000
    await waitUntil(async () => notices(slotId, 'segue').length > 1, 15_000, 'the second call')
    await settle()
    assert.equal(notices(slotId, 'segue').length, 2)
    assert.equal(byTether('segue').length, 2)
    await alive('segue')
    await agent.client.request({ t: 'proc-stop', name: 'segue', by: { slotId, user: 'guga' } })
  })

  test('the call says how long the log has been quiet, and carries no line of it nor the command', async () => {
    now = Date.now()
    const slotId = await panel('fala')
    const log = join(procLogsDir(home, 'falante'), 'run-1.log')
    await agent.client.request({ t: 'proc-start', name: 'falante', recipe: { ...recipe, args: ['-e', 'console.log("linha-do-log"); setInterval(() => {}, 1000)'] }, by: { slotId, user: 'guga' } })
    await waitUntil(async () => existsSync(log) && statSync(log).size > 0, 15_000, 'a line in the log')
    now += 4 * H + 60_000
    await waitUntil(async () => notices(slotId, 'falante').length > 0, 15_000, 'the call')
    const text = notices(slotId, 'falante')[0]!
    assert.match(text, /O log não ganha linha há 4 h/)
    assert.ok(!text.includes('linha-do-log') && !text.includes('setInterval'))
    await agent.client.request({ t: 'proc-stop', name: 'falante', by: { slotId, user: 'guga' } })
  })

  test('renewed by its owner before the deadline: no call; used by another panel: held until the use ends', async () => {
    now = Date.now()
    const slotId = await panel('zelosa')
    const other = await panel('outra')
    const by = { slotId, user: 'guga' }
    await agent.client.request({ t: 'proc-start', name: 'renovado', recipe, by })
    await agent.client.request({ t: 'proc-start', name: 'usado', recipe, by })
    await agent.client.request({ t: 'proc-lease', name: 'renovado', duration: '8h', reason: 'carga noturna', by })
    await agent.client.request({ t: 'proc-use', name: 'usado', duration: '10m', purpose: 'e2e', by: { slotId: other, user: 'guga' } })
    now += 4 * H + 60_000
    await settle()
    for (const n of ['renovado', 'usado']) {
      assert.deepEqual(notices(slotId, n), [], `${n}: no call`)
      assert.deepEqual(byTether(n), [], `${n}: no new lease`)
      await alive(n)
    }
    await agent.client.request({ t: 'proc-release', name: 'usado', by: { slotId: other, user: 'guga' } })
    await waitUntil(async () => notices(slotId, 'usado').length === 1, 15_000, 'the use ended: its owner is called')
    await alive('usado')
    for (const n of ['renovado', 'usado']) await agent.client.request({ t: 'proc-stop', name: n, by })
  })

  test('a run with no panel to call: 4 h default; past it nothing stops, the new lease is recorded the same', async () => {
    now = Date.now()
    const s = (await agent.client.request({ t: 'proc-start', name: 'vence', recipe, by: kai })).proc!
    assert.equal(s.status, 'running')
    assert.ok(s.lease?.until, 'a lease from the start')
    assert.ok(Math.abs(Date.parse(s.lease!.until!) - (Date.now() + 4 * H)) < 60_000, 'the 4 h default')
    now += 4 * H + 60_000
    await waitUntil(async () => byTether('vence').length > 0, 15_000, 'the new lease')
    await settle()
    assert.equal(byTether('vence').length, 1)
    await alive('vence')
    await agent.client.request({ t: 'proc-stop', name: 'vence', by: kai })
  })

  test('a run started before leases existed: grandfathered, "sem prazo", not stopped however long it runs', async () => {
    now = Date.now()
    await agent.client.request({ t: 'proc-start', name: 'antigo', recipe, by: kai })
    // The history as an older tetherd wrote it: the `started` without the lease mark; then this version boots over the live run.
    agent.close()
    await daemon.close()
    const file = procEventsPath(home, 'antigo')
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll(',"leased":true', ''))
    await boot()
    await waitUntil(async () => (await info('antigo')).status === 'running', 15_000, 'the live run found again')
    assert.deepEqual((await info('antigo')).lease, { renewals: 0 }, 'sem prazo')
    now += 30 * H
    await new Promise(r => setTimeout(r, 500))
    assert.equal((await info('antigo')).status, 'running', 'no lease: never stopped by one')
    await assert.rejects(agent.client.request({ t: 'proc-lease', name: 'antigo', duration: '2h', reason: 'x', by: kai }), /sem prazo/)
    await agent.client.request({ t: 'proc-stop', name: 'antigo', by: kai })
  })
})
