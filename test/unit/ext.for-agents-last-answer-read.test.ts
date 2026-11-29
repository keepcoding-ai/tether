// The agent's last answer as a read of the portal (RR6 6.4; extensions/for-agents/daemon/last-answer-read.ts): what the verb
// `agents last-answer` reads, as a request with no caller. Fakes for the slots and the objects, a fake conductor in the
// registry: no tetherd, no pipe. What cannot be read is `{ none: true }` and never a reason; bad arguments are refused.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { conductorRegistry, type Conductor } from '../../extensions/for-agents/conductor-api.ts'
import { readLastAnswer } from '../../extensions/for-agents/daemon/last-answer-read.ts'
import type { VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { OBJECT_KEYS } from '../../extensions/for-agents/rules.ts'
import { DoorError } from '../../src/daemon/door/port.ts'

const PANE = 'a1b2c3d4'

describe('the last answer as a read', () => {
  const logs: string[] = []
  const written: unknown[] = []
  let answer: (() => Promise<{ value: { text: string; at: string; source: string }; proven: boolean } | undefined>) | undefined
  let last: { verb: string; at: string } | undefined
  let dispose: { dispose(): void } | undefined

  const fake: Conductor = {
    id: 'lastanswerread',
    match: (t) => (t.type === 'terminal' ? 10 : undefined),
    capabilities: [],
    lastAnswer: async (ctx) => {
      // A read: whatever the conductor reaches for, the context's writes go through the gate and nothing is typed here.
      assert.equal(typeof ctx.write, 'function')
      return answer ? answer() : undefined
    },
  } as Conductor

  const deps = {
    api: {
      slots: { get: (id: string) => (id === PANE ? { slotId: PANE, kind: 'claude' } : undefined) },
      desks: { map: () => undefined },
      agents: { get: () => undefined },
      objects: { get: (_k: string, _id: string, key: string) => (key === OBJECT_KEYS.last ? last : undefined) },
      io: {}, home: 'home', log: (m: string) => { logs.push(m) },
    },
    gate: { write: async (...a: unknown[]) => { written.push(a); return { ok: false, why: 'not-commanded' } } },
    readers: {},
  } as unknown as VerbDeps

  before(() => { dispose = conductorRegistry.register(fake) })
  after(() => { dispose?.dispose() })

  test('the text, when it was written and where from; `stale` only when an interrupt came after it', async () => {
    answer = async () => ({ value: { text: 'pronto: <b>feito</b>', at: '2026-11-28T10:00:00.000Z', source: 'hook' }, proven: true })
    last = undefined
    assert.deepEqual(await readLastAnswer(deps, { slotId: PANE }), { text: 'pronto: <b>feito</b>', at: '2026-11-28T10:00:00.000Z', source: 'hook', stale: false })
    last = { verb: 'interrupt', at: '2026-11-28T10:05:00.000Z' }
    assert.equal(((await readLastAnswer(deps, { slotId: PANE })) as { stale: boolean }).stale, true)
    last = { verb: 'send', at: '2026-11-28T10:05:00.000Z' }
    assert.equal(((await readLastAnswer(deps, { slotId: PANE })) as { stale: boolean }).stale, false)
    assert.deepEqual(written, [], 'nothing was written to the pane')
  })

  test('no answer yet, a blank one, no such pane or a conductor that fails: none, and no reason leaves', async () => {
    last = undefined
    answer = async () => undefined
    assert.deepEqual(await readLastAnswer(deps, { slotId: PANE }), { none: true })
    answer = async () => ({ value: { text: '  \n', at: '2026-11-28T10:00:00.000Z', source: 'hook' }, proven: true })
    assert.deepEqual(await readLastAnswer(deps, { slotId: PANE }), { none: true })
    assert.deepEqual(await readLastAnswer(deps, { slotId: 'ffffffff' }), { none: true })
    answer = async () => { throw new Error('segredo-do-motor') }
    assert.deepEqual(await readLastAnswer(deps, { slotId: PANE }), { none: true })
    assert.ok(logs.some((l) => l.includes('falhou')), 'the failure is logged on the machine')
  })

  test('the arguments are strict: a slot id and nothing else', async () => {
    for (const a of [undefined, null, {}, { slotId: 7 }, { slotId: '../x' }, { slotId: '' }, { slotId: 'a b' }]) {
      await assert.rejects(readLastAnswer(deps, a), (e: unknown) => e instanceof DoorError && e.code === 'bad-request', JSON.stringify(a))
    }
  })
})
