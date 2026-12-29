// Locked for lack of use, under `window.tether` (remote/web/src/afar/api.ts): what the renderer shows stays and it never hears that
// the connection went; a read of its own asks nobody; what the person does asks for her, and is not done; unlocked, it reads again.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { Reply } from '../../src/daemon/protocol.ts'
import { opByCode, RES_STATUS } from '../../src/remote/index.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { afarApi, type AfarApi, type AfarSession } from '../../remote/web/src/afar/api.ts'

globalThis.matchMedia ??= (() => ({ matches: true, addEventListener: () => {} })) as never
const taps: (() => void)[] = []
globalThis.addEventListener = ((type: string, l: () => void) => { if (type === 'click') taps.push(l) }) as never

let api: AfarApi, wire: string[], lock: 'idle' | 'whole' | undefined, wanted: boolean[], covered: number
const states: boolean[] = []
const session = {
  ended: undefined, sessionId: new Uint8Array(16),
  async request(code: number) {
    const op = opByCode(code)!.name
    wire.push(op)
    if (lock && op !== 'session.info') return { status: RES_STATUS.locked, body: lock === 'idle' ? { error: 'idle-lock' } : {} }
    return { status: RES_STATUS.ok, body: op === 'house.slots' ? { slots: [{ slotId: 'a1', kind: 'claude', cwd: 'x', status: 'running' }] } : {} }
  },
} as unknown as AfarSession
const ask = (body: object): Promise<Reply> => api.tether.request(body as never) as Promise<Reply>
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 5))

beforeEach(async () => {
  wire = []; lock = undefined; wanted = []; covered = 0; states.length = 0; taps.length = 0
  api = afarApi({ house: 'h', kept: {}, save: async () => {}, manifests, active: [], houseName: 'Casa', prover: {} as never, onLocked: () => { covered++ }, onIdle: (w: boolean) => { wanted.push(w) }, reconnect: () => {} } as never)
  api.tether.onConnection((s) => { states.push(s.connected) })
  api.up(session)
  assert.equal((await ask({ t: 'list' })).t, 'ok')
  await settled()
})

describe('locked for lack of use', () => {
  test('a read of the screen\'s own: said once, nothing covered, nothing more asked, and no word of a lost connection', async () => {
    lock = 'idle'
    await ask({ t: 'habits' })
    assert.deepEqual([wanted, covered, states], [[false], 0, [true]])
    const sent = wire.length
    await ask({ t: 'habits' })
    assert.equal(wire.length, sent)
    assert.deepEqual(wanted, [false])
    assert.equal((await ask({ t: 'list' })).t, 'ok', 'what is held is still answered')
  })

  test('what she opens, and what she does, ask for her; the act is not done', async () => {
    lock = 'idle'
    await ask({ t: 'habits' })
    taps[0]!()
    await ask({ t: 'habits' })
    assert.deepEqual(wanted, [false, true])
    const sent = wire.length
    const r = await ask({ t: 'rename-slot', slotId: 'a1', name: 'b' }) as Reply & { code?: string }
    assert.deepEqual([r.t, r.code], ['error', 'locked'])
    assert.deepEqual(wanted, [false, true, true])
    assert.equal(wire.length, sent)
  })

  test('an act that finds it locked asks for her too', async () => {
    lock = 'idle'
    const r = await ask({ t: 'rename-slot', slotId: 'a1', name: 'b' }) as Reply & { code?: string }
    assert.deepEqual([r.code, wanted, covered], ['locked', [true], 0])
  })

  test('unlocked: the renderer reads again', async () => {
    lock = 'idle'
    await ask({ t: 'habits' })
    lock = undefined
    api.up(session)
    assert.deepEqual(states, [true, false, true])
    wire = []
    await ask({ t: 'list' })
    assert.ok(wire.includes('house.slots'))
  })

  test('locked for any other reason: the screen is covered', async () => {
    lock = 'whole'
    await ask({ t: 'habits' })
    assert.deepEqual([wanted, covered], [[], 1])
  })
})
