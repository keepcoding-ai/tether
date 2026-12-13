// agents_command on a Claude pane: a draft of the person in the box holds the command ('rascunho na caixa'); the tether's own
// leftover (the delivery's dirtyBox) does not; an `unsent` result marks the box dirty and tells the owner it did not run.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { conductorRegistry, type Conductor, type Proven } from '../../extensions/for-agents/conductor-api.ts'
import { PendingCommands } from '../../extensions/for-agents/daemon/verbs/command.ts'
import { type ReturnClock } from '../../extensions/for-agents/daemon/verbs/command-return.ts'

const T0 = 6_000_000
const OWNER = 'dr-owner'
const PANE = 'dr-pane'
const R100 = '─'.repeat(100)
const boxScreen = (text: string): string[] => ['head', '', R100, text === '' ? '❯' : `❯ ${text}`, R100, '  ⏵⏵ auto mode on (shift+tab to cycle)']

describe('PendingCommands: the box of a Claude pane', () => {
  const events: string[] = []
  const delivered: { owner: string; body: string }[] = []
  const dirty = new Set<string>()
  let boxText = ''
  let result: Proven<void> = { value: undefined, proven: true }
  let reg: { dispose(): void }
  let pending: PendingCommands
  let now = T0

  const fake: Conductor = {
    id: 'claude',
    match: (t) => (t.paneId.startsWith('dr-') ? 1000 : undefined),
    capabilities: [{ id: 'command', label: 'c' }],
    command: async (_ctx, name) => { events.push(`type:${name}`); return result },
    detect: async () => ({ state: 'idle' }),
  }
  const clock: ReturnClock = { now: () => now, setTimeout: () => 0, clearTimeout: () => {} }

  beforeEach(() => {
    events.length = 0; delivered.length = 0; dirty.clear(); boxText = ''; result = { value: undefined, proven: true }; now = T0
    reg = conductorRegistry.register(fake)
    pending = new PendingCommands(clock)
    const slot = { slotId: PANE, kind: 'claude', status: 'running', turn: 'idle' }
    pending.bind({
      api: {
        slots: {
          get: (id: string) => (id === PANE ? slot : id === OWNER ? { ...slot, slotId: OWNER } : undefined),
          readScreen: () => ({ data: '', cols: 100, rows: 24, start: 0, end: 0, reset: false }),
          paintedAt: () => T0,
          userTypedAt: () => undefined,
        },
        desks: { map: () => undefined },
        delivery: {
          // The real quiet counts the dirty box unless told to ignore it.
          quiet: (id: string, opts?: { ignoreDirty?: boolean }) => opts?.ignoreDirty === true || !dirty.has(id),
          boxDirty: (id: string) => dirty.has(id),
          markDirty: (id: string, d = true) => { if (d) dirty.add(id); else dirty.delete(id) },
          deliver: async (owner: string, msg: { body: string }) => { delivered.push({ owner, body: msg.body }); return { id: 'r', state: 'delivered' } },
          claim: () => ({ release: () => {} }),
        },
        agents: { get: () => undefined },
        io: {}, home: '', log: () => {},
      },
      store: { recordLast: async () => {} },
      gate: { check: () => undefined, write: async () => ({ ok: true }) },
      readers: { read: async () => ({ screen: boxScreen(boxText), history: [], cols: 100, rows: 24, end: 0 }) },
    } as never)
  })
  afterEach(() => { reg.dispose(); pending.dispose().dispose() })

  for (const ret of [false, true]) {
    test(`a draft in the box holds the command (return ${ret}), then it runs when the box is empty`, async () => {
      boxText = 'meu rascunho'
      pending.add(PANE, OWNER, 'compact', undefined, ret)
      await pending.flush()
      assert.deepEqual(events, [])
      assert.equal(pending.held(PANE)[0]?.heldBy, 'rascunho na caixa')
      boxText = ''
      await pending.flush()
      assert.deepEqual(events, ['type:compact'])
      assert.equal(pending.count(PANE), 0)
      assert.equal(delivered.filter((d) => /não rodou/.test(d.body)).length, 0)
    })
  }

  test('the tether\'s own leftover (dirtyBox) does not hold: the conductor clears it, and a proven run leaves the box clean', async () => {
    boxText = 'texto do tether'
    dirty.add(PANE)
    pending.add(PANE, OWNER, 'compact', undefined, false)
    await pending.flush()
    assert.deepEqual(events, ['type:compact'])
    assert.equal(dirty.has(PANE), false)
  })

  test('an unsent result marks the box dirty and the owner hears "não rodou" with the reason; no "terminou"', async () => {
    result = { value: undefined, proven: false, unsent: { reason: 'not-echoed', dirty: true } }
    pending.add(PANE, OWNER, 'compact', undefined, true)
    await pending.flush()
    assert.equal(dirty.has(PANE), true)
    assert.equal(delivered.length, 1)
    assert.equal(delivered[0]!.owner, OWNER)
    assert.match(delivered[0]!.body, /^comando \/compact não rodou: not-echoed \(a caixa da guia não mostrou o comando/)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(delivered.filter((d) => /terminou/.test(d.body)).length, 0)
  })

  test('an unsent result without return tells the owner too; a not-dirty unsent leaves the box unmarked', async () => {
    result = { value: undefined, proven: false, unsent: { reason: 'unreadable', dirty: false } }
    pending.add(PANE, OWNER, 'compact', undefined, false)
    await pending.flush()
    assert.equal(dirty.has(PANE), false)
    assert.match(delivered[0]!.body, /comando \/compact não rodou: unreadable \(.*nada foi digitado\. Aumente a guia/)
  })

  test('proven: unchanged, nothing to tell without return', async () => {
    pending.add(PANE, OWNER, 'compact', undefined, false)
    await pending.flush()
    assert.deepEqual(events, ['type:compact'])
    assert.deepEqual(delivered, [])
  })
})
