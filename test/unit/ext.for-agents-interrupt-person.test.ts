// The person's interrupt (extensions/for-agents/daemon/interrupt-act.ts): the act of `agents interrupt` without an owner, for the
// chat's "Interromper" (a channel, the Direto). Fakes for the door and a fake conductor in the registry; no tetherd.
//   - never over the person's typing in that pane (`with-user`, and nothing is sent)
//   - the stop seen closes the turn (`attention.signal(slot, 'done')`); a key sent without a stop seen does not
//   - a screen that reads idle spares the key only with no turn in the daemon; with one, the key goes and the stop is not proven
//   - an idle agent gets nothing (`not-busy`); a pane no conductor knows answers `no-conductor`
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { claudeConductor } from '../../extensions/conductor-claude/conductor.ts'
import { conductorRegistry, type Conductor, type Detected } from '../../extensions/for-agents/conductor-api.ts'
import { interruptAsPerson, type PersonInterruptApi } from '../../extensions/for-agents/daemon/interrupt-act.ts'
import type { ScreenReaders } from '../../extensions/for-agents/screen/index.ts'

const KIND = 'interruptfake'

describe('the person interrupts an agent', () => {
  const keys: unknown[] = []
  const signals: [string, string][] = []
  let free = true
  let seen: Detected = { state: 'busy' }
  let stops = true
  /** Background agents: the signal does not close the turn. */
  let background = false
  let unregister: { dispose(): void } | undefined

  const fake: Conductor = {
    id: KIND,
    match: (t) => (t.slot?.kind === KIND ? 10 : undefined),
    capabilities: [],
    detect: async () => seen,
    interrupt: async (ctx) => { await ctx.keys(['esc']); return { value: { stopped: stops }, proven: true } },
  }
  const slots: Record<string, { slotId: string; kind: string; status: string; turn?: string }> = { a1: { slotId: 'a1', kind: KIND, status: 'running', turn: 'busy' }, s1: { slotId: 's1', kind: 'nobody-knows', status: 'running', turn: 'busy' } }
  const api = {
    slots: {
      get: (id: string) => slots[id],
      userFree: () => free,
      keys: async (_id: string, k: unknown) => { keys.push(k) },
      write: async () => {},
      readScreen: () => ({ data: '', end: 0, cols: 80, rows: 24 }),
    },
    desks: { map: () => undefined },
    agents: { get: () => undefined },
    attention: { signal: (id: string, kind: string) => { signals.push([id, kind]); if (!background) delete slots[id]!.turn } },
    io: {},
    home: '',
    log: () => {},
  } as unknown as PersonInterruptApi
  let rows: string[] = []
  const readers: ScreenReaders = { read: async () => ({ screen: rows, history: [], cols: 50, rows: 24, end: 0 }), since: () => undefined, drop: () => {}, dispose: () => {}, size: 0 }

  before(() => { unregister = conductorRegistry.register(fake) })
  after(() => { unregister?.dispose() })
  beforeEach(() => { keys.length = 0; signals.length = 0; free = true; seen = { state: 'busy' }; stops = true; background = false; rows = []; slots.a1!.turn = 'busy'; slots.a1!.kind = KIND })

  test('a busy agent gets the engine\'s key, and the stop seen closes its turn', async () => {
    assert.deepEqual(await interruptAsPerson(api, readers, 'a1'), { state: 'stopped', proven: true })
    assert.deepEqual(keys, [['esc']])
    assert.deepEqual(signals, [['a1', 'done']])
  })

  test('a key sent with no stop seen leaves the turn as the engine says (no signal)', async () => {
    stops = false
    assert.deepEqual(await interruptAsPerson(api, readers, 'a1'), { state: 'sent', proven: true })
    assert.deepEqual(signals, [])
  })

  test('the person typing in that pane: refused with `with-user`, and not a key goes', async () => {
    free = false
    assert.deepEqual(await interruptAsPerson(api, readers, 'a1'), { state: 'refused', reason: 'with-user' })
    assert.deepEqual(keys, [])
    assert.deepEqual(signals, [])
  })

  test('an idle agent gets nothing (`not-busy`)', async () => {
    seen = { state: 'idle' }
    delete slots.a1!.turn
    assert.deepEqual(await interruptAsPerson(api, readers, 'a1'), { state: 'not-busy' })
    assert.deepEqual(keys, [])
    assert.deepEqual(signals, [])
  })

  test('a screen that reads idle with the turn busy: the key goes, the turn is closed, and no stop is claimed as seen', async () => {
    seen = { state: 'idle' }
    assert.deepEqual(await interruptAsPerson(api, readers, 'a1'), { state: 'stopped', proven: false })
    assert.deepEqual(keys, [['esc']])
    assert.deepEqual(signals, [['a1', 'done']])
  })

  test('the turn still busy after the signal (background agents): only sent', async () => {
    seen = { state: 'idle' }
    background = true
    assert.deepEqual(await interruptAsPerson(api, readers, 'a1'), { state: 'sent', proven: false })
    assert.deepEqual(keys, [['esc']])
  })

  test('Claude mid-turn with no "esc to interrupt" in the footer: Esc goes', async () => {
    const claude = conductorRegistry.register(claudeConductor)
    try {
      slots.a1!.kind = 'claude'
      const line = '─'.repeat(50)
      rows = ['● Vou contar.', '', '✻ Calculating… (29s · ↓ 118 tokens)', '', line, '❯\u00a0', line, '  ⏵⏵ bypass permissions on (shift+tab to cycle)']
      assert.deepEqual(await interruptAsPerson(api, readers, 'a1'), { state: 'stopped', proven: false })
      assert.deepEqual(keys, [['esc']])
    } finally { claude.dispose() }
  })

  test('a pane no conductor knows answers `no-conductor`', async () => {
    const r = await interruptAsPerson(api, readers, 's1')
    assert.equal(r.state, 'refused')
    assert.ok(r.state === 'refused' && (r.reason === 'no-conductor' || r.reason === 'unsupported'), JSON.stringify(r))
  })
})
