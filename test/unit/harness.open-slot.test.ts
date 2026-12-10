// openSlot (the e2e driver of a tetherd slot) on a slot whose last run was killed: the attach answers with that run's
// screen, input box included. The start clears the daemon's scrollback, so that old prompt is not the new run's: the
// harness must wait for what the new run draws and answer its development channels dialog (claude.scenarios C11,
// 2026-12-09: the stale prompt passed for "ready", the dialog came after it and nobody pressed Enter).
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { DaemonClient } from '../../src/daemon/client.ts'
import { openSlot } from '../e2e/daemon-driver.ts'

const SLOT = 'slot-c11'
const PID = 2_000_000_000 // no such process: the harness' tree lookups find nothing
const OLD_RUN = '\u001b[2J\u001b[H● banana\r\n\r\n────────────────\r\n❯ \r\n────────────────\r\n'
const DIALOG = '\u001b[2J\u001b[H  WARNING: Loading development channels\r\n\r\n  ❯ 1. I am using this for local development\r\n    2. Exit\r\n\r\n  enter to confirm · esc to cancel\r\n'
const PROMPT = '\u001b[2J\u001b[H────────────────\r\n❯ \r\n────────────────\r\n'

class FakeClient extends EventEmitter {
  inputs: string[] = []
  private dialog = false
  async request(req: { t: string }): Promise<Record<string, unknown>> {
    const slot = { slotId: SLOT, agent: 'claude', status: 'exited' }
    if (req.t === 'attach') return { t: 'ok', slot, scrollback: OLD_RUN, cols: 120, rows: 40 }
    if (req.t === 'start') {
      setTimeout(() => { this.dialog = true; this.emit('data', SLOT, DIALOG) }, 300)
      return { t: 'ok', slot: { ...slot, status: 'starting', pid: PID } }
    }
    if (req.t === 'stop') return { t: 'ok' }
    throw new Error(`unexpected request ${req.t}`)
  }
  input(slotId: string, data: string): void {
    if (slotId !== SLOT) return
    this.inputs.push(data)
    if (this.dialog && data === '\r') { this.dialog = false; setTimeout(() => this.emit('data', SLOT, PROMPT), 50) }
  }
}

test('openSlot after a killed run: the old screen is not taken for the new run; the dialog the new run shows is answered', async () => {
  const client = new FakeClient()
  const term = await openSlot(client as unknown as DaemonClient, SLOT, { startupTimeout: 4_000, minUptimeBeforeKill: 0 })
  try {
    assert.deepEqual(client.inputs, ['\r'], 'Enter pressed once, on the development channels dialog')
    assert.doesNotMatch(term.screen(), /banana/, 'nothing of the killed run on the new run\'s screen')
  } finally {
    term.dispose()
  }
})
