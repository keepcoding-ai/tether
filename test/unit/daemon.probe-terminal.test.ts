// The probe terminal (`probe`): the marker is read from the output and not from the echo, the shell is always killed, and
// nothing of it becomes a slot, neither in process nor in the terminal-pane host.
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { PROBE_NAME, probeShell, runProbe, type ProbeSpawn } from '../../src/daemon/probe.ts'
import type { PtyHandle } from '../../src/daemon/pty.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

function fake(onWrite: (data: (s: string) => void, exit: () => void, typed: string) => void): { spawn: ProbeSpawn; killed: () => number } {
  let killed = 0
  return {
    killed: () => killed,
    spawn: async (_plan, onData, onExit) => ({
      write: (typed: string) => onWrite(onData, () => onExit({ exitCode: 1 }), typed),
      kill: async () => { killed++ },
    }) as unknown as PtyHandle,
  }
}

describe('probe terminal', () => {
  test('the typed line does not hold the marker', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const { input, marker } = probeShell('.', platform)
      assert.equal(input.includes(marker), false)
      assert.equal(input.replace(/\^|''/, '').includes(marker), true)
    }
  })

  test('an echo alone times out, an early exit fails, and both shells are killed', async () => {
    const echo = fake((data, _exit, typed) => data(typed))
    await assert.rejects(runProbe(echo.spawn, '.', 50), /não respondeu/)
    const gone = fake((_data, exit) => exit())
    await assert.rejects(runProbe(gone.spawn, '.', 5_000), /terminou antes/)
    assert.deepEqual([echo.killed(), gone.killed()], [1, 1])
    await assert.rejects(runProbe(async () => { throw new Error('sem pty') }, '.', 5_000), /sem pty/)
  })

  // A tetherd that ended mid-probe leaves its shell in the host: every later probe would be refused, and every later version
  // of the app would fail its health proof and be reverted.
  test('a probe shell left in the terminal-pane host is ended and the probe still passes', { timeout: 60_000 }, async () => {
    const home = tempHome()
    const hostPipe = uniquePipe(home)
    mkdirSync(join(home, 'host'))
    const host = new ProcHost({ home: join(home, 'host'), pipe: hostPipe, persist: false, log: () => {} })
    await host.listen()
    const left = await HostClient.open(hostPipe)
    await left.request({ t: 'spawn', name: PROBE_NAME, run: 1, plan: probeShell(home).plan, cols: 80, rows: 24, home: '' })
    const daemon = await startDaemon({
      home, pipe: uniquePipe(home), memoryIntervalMs: 0, panelHost: true,
      connectPanelHost: async (launch) => (launch ? HostClient.open(hostPipe) : HostClient.tryOpen(hostPipe)),
    })
    const rec = await Recorder.connect(daemon.pipe)
    try {
      assert.equal((await rec.client.request({ t: 'probe' })).t, 'ok')
      assert.deepEqual(((await left.request({ t: 'list' })).runs ?? []).filter(r => !r.exit), [])
    } finally {
      left.close()
      rec.close()
      await daemon.close()
      await host.close()
      await removeHome(home)
    }
  })

  for (const panelHost of [false, true]) {
    test(`tetherd answers ok and keeps no trace (${panelHost ? 'terminal-pane host' : 'in process'})`, { timeout: 60_000 }, async () => {
      const home = tempHome()
      const hostPipe = uniquePipe(home)
      mkdirSync(join(home, 'host'))
      const hostLog: string[] = []
      const host = new ProcHost({ home: join(home, 'host'), pipe: hostPipe, persist: false, log: m => hostLog.push(m) })
      await host.listen()
      const daemon = await startDaemon({
        home, pipe: uniquePipe(home), memoryIntervalMs: 0, panelHost,
        connectPanelHost: async (launch) => (launch ? HostClient.open(hostPipe) : HostClient.tryOpen(hostPipe)),
      })
      const rec = await Recorder.connect(daemon.pipe)
      const events: string[] = []
      for (const e of ['state', 'data', 'removed'] as const) rec.client.on(e, () => events.push(e))
      try {
        for (let i = 0; i < 2; i++) assert.equal((await rec.client.request({ t: 'probe' })).t, 'ok')
        assert.deepEqual((await rec.client.request({ t: 'list' })).slots, [])
        assert.deepEqual(events, [])
        let slotFiles: string[] = []
        try { slotFiles = readdirSync(join(home, 'slots')) } catch { /* no folder, no files */ }
        assert.deepEqual(slotFiles, [])
        const through = hostLog.filter(m => m.startsWith(`spawn ${PROBE_NAME} run `) && m.includes('requested')).length
        assert.equal(through, panelHost ? 2 : 0)
        const c = await HostClient.open(hostPipe)
        const runs = (await c.request({ t: 'list' })).runs ?? []
        c.close()
        assert.deepEqual(runs.filter(r => !r.exit), [])
      } finally {
        rec.close()
        await daemon.close()
        await host.close()
        await removeHome(home)
      }
    })
  }
})
