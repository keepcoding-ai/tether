// The pty's pid is something that arrives: since node-pty 1.2.0-beta.11 the Windows pid is 0 right after spawn and real
// ~500 ms later. Nothing may ever act on a pid that is not real: `taskkill /PID 0 /T` aims at the whole machine and
// os.setPriority(0, …) changes the caller's own priority.
//   P1 isRealPid and both killTree refuse undefined, 0, negatives, the System pids and non-integers;
//   P2 the priority setter never sets a pid that is not real;
//   P3 (Windows) the handle reports undefined, never 0, until the pid arrives; pidReady gives the real pid;
//   P4 (Windows) a kill before the pid arrives ends the pane without a tree kill and leaves no process behind.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { isRealPid, killTree, spawnPty, type PtyExit } from '../../src/daemon/pty.ts'
import { killTree as osKillTree } from '../../src/exec/ops-os.ts'
import { makePrioritySetter } from '../../src/procd/priority.ts'
import { pidAlive, waitUntil } from './daemon.helpers.ts'

const isWin = process.platform === 'win32'
const NOT_REAL = [undefined, 0, -1, 4, 1.5, Number.NaN]

describe('never act on a pid that is not real', () => {
  test('P1 isRealPid and killTree refuse what names no process of ours', async () => {
    for (const pid of NOT_REAL) assert.equal(isRealPid(pid), false, String(pid))
    assert.equal(isRealPid(process.pid), true)
    for (const pid of NOT_REAL) {
      const t0 = Date.now()
      await killTree(pid)
      await osKillTree(pid as number)
      assert.ok(Date.now() - t0 < 100, `killTree(${pid}) returned at once, without running anything`)
    }
  })

  test('P2 the priority setter ignores a pid that is not real', () => {
    const calls: number[] = []
    const set = makePrioritySetter({ enabled: true, set: (pid) => { calls.push(pid) } })
    for (const pid of [0, -1, 1.5, Number.NaN]) set(pid, 10)
    set(process.pid, 10)
    assert.deepEqual(calls, [process.pid])
  })
})

describe('the pty pid arrives later', { skip: !isWin && 'ConPTY only' }, () => {
  const plan = () => ({ command: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'], cwd: process.cwd(), env: { ...process.env } as Record<string, string> })

  test('P3 undefined (never 0) until it arrives; pidReady gives the real pid', async () => {
    let exit: PtyExit | undefined
    const h = spawnPty(plan(), { cols: 80, rows: 24, onData: () => {}, onExit: (e) => { exit = e } })
    try {
      assert.notEqual(h.pid, 0)
      assert.ok(h.pid === undefined || isRealPid(h.pid), `pid right after spawn: ${h.pid}`)
      const pid = await h.pidReady
      assert.ok(isRealPid(pid), `pidReady: ${pid}`)
      assert.equal(h.pid, pid)
      assert.ok(pidAlive(pid))
      await h.kill()
      assert.ok(exit)
      await waitUntil(() => !pidAlive(pid), 10_000, 'process gone')
    } finally {
      if (!h.exit) await h.kill()
    }
  })

  test('P4 a kill before the pid arrives ends the pane and leaves nothing running', async () => {
    const exits: PtyExit[] = []
    const h = spawnPty(plan(), { cols: 80, rows: 24, onData: () => {}, onExit: (e) => { exits.push(e) } })
    assert.equal(h.pid, undefined, 'the kill below happens before ConPTY created the process')
    const t0 = Date.now()
    await h.kill(10_000)
    assert.ok(Date.now() - t0 < 5_000, `kill took ${Date.now() - t0} ms`)
    assert.ok(h.exit)
    assert.equal(exits.length, 1, 'one exit')
    const pid = await h.pidReady
    if (pid !== undefined) await waitUntil(() => !pidAlive(pid), 10_000, 'process gone')
    // A late connection must not create the process after the kill.
    await new Promise((r) => setTimeout(r, 1_500))
    assert.equal(h.pid ?? await h.pidReady, pid)
    if (pid !== undefined) assert.ok(!pidAlive(pid))
  })
})
