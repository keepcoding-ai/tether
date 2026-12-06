// Memory pressure on the processes board (P6): the suggestion rule "Pode liberar memória" (pure), the ordering by memory,
// the labels, the machine's memory (`proc-memory`) and, through a real tetherd and an in-process host, the last memory
// sample of a run that survives its end (and a tetherd restart): a stopped process still tells what it used.
// Run: node --test test/unit/daemon.procs-memory.test.ts
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { freemem, totalmem } from 'node:os'
import { systemMemory } from '../../src/daemon/memory.ts'
import { deriveState, type ProcCard, type ProcEvent, type ProcState } from '../../src/daemon/procs.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { canFreeMemory, isReversible, memoryLabel, memoryOf, systemMemoryText } from '../../extensions/processes/proc-rules.ts'
import { procRecord } from '../../extensions/processes/pad-records.ts'
import { compareRecords } from '../../app/renderer/resource-pad-rules.ts'
import { readProcEvents } from './daemon.proc-disk.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const NOW = Date.parse('2026-12-05T10:30:00.000Z')
const card = (name: string, extra: Partial<ProcCard> = {}): ProcCard => ({
  v: 1, name, command: 'node', args: ['server.mjs'], cwd: 'C:\\w', env: {}, ports: [3000], stopGraceMs: 5000, info: {},
  registeredBy: { kind: 'app' }, createdAt: '2026-12-05T09:00:00.000Z', ...extra,
})
const proc = (name: string, extra: Partial<ProcState> & { card?: ProcCard } = {}): ProcState => ({ name, card: card(name), status: 'running', ...extra })
const wait = { who: 'kai', reason: 'e2e do checkout', at: '2026-12-05T10:00:00.000Z' }

describe('"Pode liberar memória": the rule', () => {
  test('running + reversible (a service: declares a port) + no wait = yes', () => {
    assert.equal(canFreeMemory(proc('web'), NOW), true)
  })
  test('a one-shot task (no port: cannot be told from one, a stop is not undone by a start) never gets it', () => {
    assert.equal(isReversible(proc('web')), true)
    assert.equal(isReversible({ card: card('job', { ports: [] }) }), false)
    assert.equal(canFreeMemory(proc('job', { card: card('job', { ports: [] }) }), NOW), false)
  })
  test('an active wait request (P5) takes it away; an expired one does not', () => {
    assert.equal(canFreeMemory(proc('web', { card: card('web', { wait }) }), NOW), false)
    assert.equal(canFreeMemory(proc('web', { card: card('web', { wait: { ...wait, until: '2026-12-05T10:50:00.000Z' } }) }), NOW), false)
    assert.equal(canFreeMemory(proc('web', { card: card('web', { wait: { ...wait, until: '2026-12-05T10:10:00.000Z' } }) }), NOW), true, 'expired = nobody asks')
  })
  test('only a running process: stopping, stopped, exited, failed never', () => {
    for (const status of ['stopping', 'stopped', 'exited', 'host-lost', 'failed'] as const) assert.equal(canFreeMemory(proc('web', { status }), NOW), false, status)
  })
})

describe('memory on the board: labels, ordering, header', () => {
  test('live: the sample; stopped: the last one of its run ("usou"); never measured: nothing', () => {
    assert.equal(memoryOf(proc('a', { memoryMB: 310 })), 310)
    assert.equal(memoryLabel(proc('a', { memoryMB: 310 })), '310 MB')
    assert.equal(memoryLabel(proc('a', { memoryMB: 1536 })), '1,5 GB')
    assert.equal(memoryLabel(proc('a', { status: 'stopped', lastMemoryMB: 120 })), 'usou 120 MB')
    assert.equal(memoryLabel(proc('a', { status: 'stopped', memoryMB: 999 })), undefined, 'a stopped process never shows a stale live reading')
    assert.equal(memoryLabel(proc('a')), undefined)
  })
  test('sort by memory: heaviest first inside each group, unmeasured last, name breaks ties; by name is the default', () => {
    const list = [
      proc('b', { memoryMB: 100 }), proc('a', { memoryMB: 100 }), proc('heavy', { memoryMB: 900 }), proc('unknown'),
      proc('z', { status: 'stopped', lastMemoryMB: 50 }), proc('y', { status: 'stopped', lastMemoryMB: 400 }),
    ]
    // The pad's records in the mold's order: running first, then stopped (the record's bytes are the memory).
    const sorted = (sort: 'name' | 'size'): string[] => list.map(p => procRecord(p, undefined, () => undefined, NOW)).sort(compareRecords(sort)).map(r => r.id)
    assert.deepEqual(sorted('name'), ['a', 'b', 'heavy', 'unknown', 'y', 'z'])
    assert.deepEqual(sorted('size'), ['heavy', 'a', 'b', 'unknown', 'y', 'z'])
  })
  test('the header text and the machine reading', () => {
    assert.equal(systemMemoryText({ freeMB: 3277, totalMB: 16384 }), 'memória livre 3,2 GB de 16,0 GB')
    assert.deepEqual(systemMemory(3 * 1048576, 8 * 1048576), { freeMB: 3, totalMB: 8 })
    const now = systemMemory()
    assert.ok(Math.abs(now.freeMB - freemem() / 1048576) < 2048 && now.totalMB === Math.round(totalmem() / 1048576))
  })
  test('deriveState: an ended run carries its last sample; a live or never-sampled one has none', () => {
    const started: ProcEvent = { v: 1, ts: '2026-12-05T10:00:00.000Z', kind: 'started', run: 1, pid: 10 }
    const ended: ProcEvent = { v: 1, ts: '2026-12-05T10:20:00.000Z', kind: 'ended', run: 1, cause: 'requested', memoryMB: 245 }
    assert.equal(deriveState(card('web'), [started, ended], {}).lastMemoryMB, 245)
    assert.equal(deriveState(card('web'), [started, { ...ended, memoryMB: undefined }], {}).lastMemoryMB, undefined)
    assert.equal(deriveState(card('web'), [started], {}).lastMemoryMB, undefined)
  })
})

describe('memory: through tetherd', () => {
  const home = tempHome()
  const hostPipe = uniquePipe(home)
  let host: ProcHost
  let daemon: Daemon
  let rec: Recorder
  const boot = async (): Promise<void> => {
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 400, connectProcHost: () => HostClient.open(hostPipe), procHostReconnectMs: 300 })
    rec = await Recorder.connect(daemon.pipe)
  }
  before(async () => {
    host = new ProcHost({ home, pipe: hostPipe, store: hostStore })
    await host.listen()
    await boot()
  })
  after(async () => {
    rec?.close()
    await daemon?.close()
    await host?.close()
    await removeHome(home)
  })

  test('proc-memory answers with the machine\'s free and total memory', async () => {
    const m = (await rec.client.request({ t: 'proc-memory' })).memory!
    assert.ok(m.totalMB > 0 && m.freeMB > 0 && m.freeMB <= m.totalMB)
  })

  test('a running process shows its memory; when it stops the last sample stays (state and disk), even after a tetherd restart', async () => {
    const recipe = { command: 'node', args: ['-e', 'setInterval(() => {}, 1000)'], cwd: home, ports: [47999] }
    await rec.client.request({ t: 'proc-start', name: 'web', recipe })
    let live: ProcState | undefined
    await waitUntil(() => { void rec.client.request({ t: 'proc-info', name: 'web' }).then(r => { live = r.proc }); return (live?.memoryMB ?? 0) > 0 }, 30_000, 'the first memory sample')
    const used = live!.memoryMB!
    assert.equal(live!.lastMemoryMB, undefined, 'a live process has no "last"')

    const stopped = (await rec.client.request({ t: 'proc-stop', name: 'web' })).proc!
    assert.equal(stopped.status, 'stopped')
    assert.equal(stopped.memoryMB, undefined)
    assert.ok(stopped.lastMemoryMB! >= used - 100 && stopped.lastMemoryMB! > 0, `last sample kept (${stopped.lastMemoryMB} vs ${used})`)
    const end = readProcEvents(home, 'web').find(e => e.kind === 'ended')!
    assert.equal(end.memoryMB, stopped.lastMemoryMB, 'persisted in the history')

    rec.close()
    await daemon.close()
    await boot()
    const again = (await rec.client.request({ t: 'proc-info', name: 'web' })).proc!
    assert.equal(again.status, 'stopped')
    assert.equal(again.lastMemoryMB, stopped.lastMemoryMB, 'survives a tetherd restart')
  })
})
