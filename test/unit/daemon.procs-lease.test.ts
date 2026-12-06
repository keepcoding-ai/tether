// The lease of background processes (app/shared/resource-lease.ts, kind 'process') through a real tetherd and an in-process
// host, with an injected clock and a fast sweep: a run started now carries the 4 h default and, past it with no renewal, the
// tether stops it with the reason "prazo vencido"; a run started before leases existed (its `started` without the mark) is
// grandfathered: "sem prazo", never stopped by a lease, however long it runs.
// Run: node --test test/unit/daemon.procs-lease.test.ts
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import { procEventsPath } from '../../src/core/paths.ts'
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

  test('a run started now: 4 h default; past it with no renewal the tether stops it, "prazo vencido"', async () => {
    now = Date.now()
    const s = (await agent.client.request({ t: 'proc-start', name: 'vence', recipe, by: kai })).proc!
    assert.equal(s.status, 'running')
    assert.ok(s.lease?.until, 'a lease from the start')
    assert.ok(Math.abs(Date.parse(s.lease!.until!) - (Date.now() + 4 * H)) < 60_000, 'the 4 h default')
    now += 4 * H + 60_000
    await waitUntil(async () => (await info('vence')).status === 'stopped', 15_000, 'stopped by its lease')
    const p = await info('vence')
    assert.equal(p.reason, 'prazo vencido')
    assert.equal(p.stoppedBy?.label, 'tether')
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
