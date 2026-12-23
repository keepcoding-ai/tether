// The Direto's controls (extensions/for-agents/daemon/direct.ts `direct.controls` / `direct.control`): a fake conductor with
// `controls` in the registry, fakes for the door. The list carries each value now; a change maps the conductor's answer to
// applied / unsent / refused / unavailable and never throws for an expected refusal; never over the person.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { ConductError, conductorRegistry, type Conductor, type Proven } from '../../extensions/for-agents/conductor-api.ts'
import { DIRECT_REQUEST, DirectService, registerDirect, type DirectApi } from '../../extensions/for-agents/daemon/direct.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const SLOT = 'c0n7r01s'
const KIND = 'controlsfake'
const BARE = 'bar3s107'
const BARE_KIND = 'controlsbare'

describe('the Direto controls', () => {
  let free = true
  let quiet = true
  let answer: () => Promise<Proven<void>> = async () => ({ value: undefined, proven: true })
  const applied: [string, string | boolean][] = []
  const claims: boolean[] = []
  const logs: string[] = []
  const fake: Conductor = {
    id: KIND,
    match: (t) => (t.slot?.kind === KIND ? 10 : undefined),
    capabilities: [],
    controls: {
      list: [
        { id: 'model', label: 'Modelo', kind: 'choice', options: [{ value: 'opus', label: 'Opus' }, { value: 'haiku', label: 'Haiku' }] },
        { id: 'fast', label: 'Rápido', kind: 'toggle' },
      ],
      read: async () => ({ model: { value: 'opus', display: 'Opus 5.5' } }),
      apply: async (_ctx, id, value) => { applied.push([id, value]); return answer() },
    },
  }
  const bare: Conductor = { id: BARE_KIND, match: (t) => (t.slot?.kind === BARE_KIND ? 10 : undefined), capabilities: [] }
  const slots: Record<string, SlotState> = {
    [SLOT]: { slotId: SLOT, kind: KIND, status: 'running' } as unknown as SlotState,
    [BARE]: { slotId: BARE, kind: BARE_KIND, status: 'running' } as unknown as SlotState,
  }
  const handlers = new Map<string, (a: unknown, ctx: { client: string; conn?: number }) => unknown>()
  const api = {
    slots: { get: (id: string) => slots[id], userFree: () => free, awake: async () => undefined, readScreen: () => ({ data: '', end: 0, cols: 80, rows: 24 }), onState: () => ({ dispose() {} }), onOutput: () => ({ dispose() {} }) },
    desks: { map: () => undefined },
    delivery: { claim: () => ({ release: (typed: boolean) => { claims.push(typed) } }), quiet: () => quiet },
    agents: { get: () => undefined },
    profiles: { get: () => undefined },
    io: {},
    home: '',
    log: (m: string) => { logs.push(m) },
    requests: { handle: (name: string, h: never) => { handlers.set(name, h); return { dispose() {} } }, onConnClosed: () => ({ dispose() {} }) },
    events: { emit: () => {} },
    onSlot: () => ({ dispose() {} }),
  }
  const readers = { read: async () => ({ screen: [], history: [], cols: 80, rows: 24, end: 0 }), since: () => undefined, drop: () => {}, dispose: () => {}, size: 0 }
  let service: DirectService
  const disposables: { dispose(): void }[] = []

  before(() => {
    disposables.push(conductorRegistry.register(fake), conductorRegistry.register(bare))
    const r = registerDirect(api as unknown as Parameters<typeof registerDirect>[0], { readers: readers as never })
    service = r.service
    disposables.push(...r.disposables)
  })
  after(() => { for (const d of disposables) d.dispose() })
  beforeEach(() => { free = true; quiet = true; applied.length = 0; claims.length = 0; logs.length = 0; answer = async () => ({ value: undefined, proven: true }) })

  test('the list with each value now; a pane whose conductor has no controls answers an empty list', async () => {
    assert.deepEqual(await service.controls(SLOT), {
      controls: [
        { id: 'model', label: 'Modelo', kind: 'choice', options: [{ value: 'opus', label: 'Opus' }, { value: 'haiku', label: 'Haiku' }], value: 'opus', display: 'Opus 5.5' },
        { id: 'fast', label: 'Rápido', kind: 'toggle' },
      ],
    })
    assert.deepEqual(await service.controls(BARE), { controls: [] })
  })

  test('a change goes through the conductor, inside the delivery window', async () => {
    assert.deepEqual(await service.control(SLOT, 'model', 'haiku'), { state: 'applied' })
    assert.deepEqual(applied, [['model', 'haiku']])
    assert.deepEqual(claims, [true])
  })

  test('the conductor\'s answers: unsent, unavailable with its reason, a coded refusal, a bug', async () => {
    answer = async () => ({ value: undefined, proven: false, unsent: { reason: 'not-taken', dirty: true } })
    assert.deepEqual(await service.control(SLOT, 'fast', true), { state: 'unsent', reason: 'not-taken' })
    answer = async () => { throw new ConductError('unavailable', 'o modo Planejar não está no ciclo deste agente') }
    assert.deepEqual(await service.control(SLOT, 'fast', true), { state: 'unavailable', reason: 'o modo Planejar não está no ciclo deste agente' })
    answer = async () => { throw new ConductError('busy', 'há um pedido na tela') }
    assert.deepEqual(await service.control(SLOT, 'fast', false), { state: 'refused', reason: 'busy' })
    answer = async () => { throw new Error('boom') }
    assert.deepEqual(await service.control(SLOT, 'fast', false), { state: 'refused', reason: 'conductor-failed' })
  })

  test('refused before typing: unknown control, a value not offered, the person typing, a message being typed, no controls', async () => {
    assert.deepEqual(await service.control(SLOT, 'nope', 'x'), { state: 'refused', reason: 'unknown-control' })
    assert.deepEqual(await service.control(SLOT, 'model', 'gpt'), { state: 'refused', reason: 'bad-value' })
    assert.deepEqual(await service.control(SLOT, 'fast', 'yes'), { state: 'refused', reason: 'bad-value' })
    free = false
    assert.deepEqual(await service.control(SLOT, 'model', 'haiku'), { state: 'refused', reason: 'with-user' })
    free = true; quiet = false
    assert.deepEqual(await service.control(SLOT, 'model', 'haiku'), { state: 'refused', reason: 'busy' })
    assert.deepEqual(await service.control(BARE, 'model', 'haiku'), { state: 'refused', reason: 'unsupported' })
    assert.deepEqual(applied, [])
  })

  test('one log line per change: the slot, the control, the value asked and the outcome', async () => {
    await service.control(SLOT, 'model', 'haiku')
    answer = async () => { throw new ConductError('unavailable', 'o modo rápido pede créditos de uso') }
    await service.control(SLOT, 'fast', true)
    free = false
    await service.control(SLOT, 'model', 'opus')
    assert.deepEqual(logs, [
      `direto ${SLOT}: controle model="haiku" -> applied`,
      `direto ${SLOT}: controle fast=true -> unavailable (o modo rápido pede créditos de uso)`,
      `direto ${SLOT}: controle model="opus" -> refused (with-user)`,
    ])
  })

  test('the requests: the person only', async () => {
    const list = handlers.get(DIRECT_REQUEST.controls)!
    const set = handlers.get(DIRECT_REQUEST.control)!
    assert.equal(DIRECT_REQUEST.controls, 'direct.controls')
    assert.equal(DIRECT_REQUEST.control, 'direct.control')
    assert.equal(((await list({ slot: SLOT }, { client: 'app', conn: 1 })) as { controls: unknown[] }).controls.length, 2)
    assert.deepEqual(await set({ slot: SLOT, id: 'model', value: 'haiku' }, { client: 'app', conn: 1 }), { state: 'applied' })
    assert.throws(() => list({ slot: SLOT }, { client: 'agent' }), (e: unknown) => (e as { code?: string }).code === 'app-only')
    assert.throws(() => set({ slot: SLOT, value: 'x' }, { client: 'app' }), (e: unknown) => (e as { code?: string }).code === 'bad-request')
  })
})
