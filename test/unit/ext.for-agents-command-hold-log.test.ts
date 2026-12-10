// A command waiting on a pane says WHY it waits in the daemon log, once per reason, for every engine (a Soul pane included):
// the e2e C2 timed out waiting for the screen of /compact and the log did not say whether the command was ever typed.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { conductorRegistry, type Conductor } from '../../extensions/for-agents/conductor-api.ts'
import { PendingCommands } from '../../extensions/for-agents/daemon/verbs/command.ts'
import { type ReturnClock } from '../../extensions/for-agents/daemon/verbs/command-return.ts'

const T0 = 7_000_000
const OWNER = 'hl-owner'
const PANE = 'hl-pane'

describe('PendingCommands: the log says why a command waits', () => {
  const logs: string[] = []
  const events: string[] = []
  let turn: 'busy' | undefined
  let quiet = true
  let reg: { dispose(): void }
  let pending: PendingCommands
  const fake: Conductor = {
    id: 'soul',
    match: (t) => (t.paneId.startsWith('hl-') ? 1000 : undefined),
    capabilities: [{ id: 'command', label: 'c' }],
    command: async (_ctx, name) => { events.push(`type:${name}`); return { value: undefined, proven: true } },
    detect: async () => ({ state: 'idle' }),
  }
  const clock: ReturnClock = { now: () => T0, setTimeout: () => 0, clearTimeout: () => {} }

  beforeEach(() => {
    logs.length = 0; events.length = 0; turn = 'busy'; quiet = false
    reg = conductorRegistry.register(fake)
    pending = new PendingCommands(clock)
    const slot = (id: string) => ({ slotId: id, kind: 'soul', status: 'running', ...(turn ? { turn } : {}) })
    pending.bind({
      api: {
        slots: {
          get: (id: string) => (id === PANE || id === OWNER ? slot(id) : undefined),
          readScreen: () => ({ data: '', cols: 100, rows: 24, start: 0, end: 0, reset: false }),
          paintedAt: () => T0,
          userTypedAt: () => undefined,
        },
        desks: { map: () => undefined },
        delivery: {
          quiet: () => quiet, boxDirty: () => false, markDirty: () => {},
          deliver: async () => ({ id: 'r', state: 'delivered' }), claim: () => ({ release: () => {} }),
        },
        agents: { get: () => undefined },
        io: {}, home: '', log: (m: string) => { logs.push(m) },
      },
      store: { recordLast: async () => {} },
      gate: { check: () => undefined, write: async () => ({ ok: true }) },
      readers: { read: async () => ({ screen: [], history: [], cols: 100, rows: 24, end: 0 }) },
    } as never)
  })
  afterEach(() => { reg.dispose(); pending.dispose().dispose() })

  test('a hold on a non-Claude pane is logged once per reason, and the log says when it runs', async () => {
    pending.add(PANE, OWNER, 'compact', undefined, false)
    await pending.flush(); await pending.flush(); await pending.flush()
    assert.deepEqual(logs.filter((l) => /retido/.test(l)).length, 1, logs.join('\n'))
    assert.match(logs.join('\n'), /compact.*hl-pane.*retido: turno busy/)
    turn = undefined
    await pending.flush()
    assert.equal(logs.filter((l) => /retido/.test(l)).length, 2, 'a new reason is a new line')
    assert.match(logs.join('\n'), /retido: avisos do tether na caixa/)
    quiet = true
    await pending.flush()
    assert.deepEqual(events, ['type:compact'])
    assert.ok(logs.some((l) => /comando compact de hl-pane liberado/.test(l)), logs.join('\n'))
  })
})
