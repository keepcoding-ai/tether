// Tether for agents: `agents close`. A pane with no process (note, preview, channel) is closed by the app through the bridge
// of hibernate; a pane with a slot goes through `slots.forget` and never reaches the app. Fake deps, no tetherd.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { ExtRequestHandler } from '../../src/daemon/door/types.ts'
import type { VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import { closeVerb } from '../../extensions/for-agents/daemon/verbs/close.ts'
import { failOf, type VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { HIBERNATED_REQUEST, SleepBridge } from '../../extensions/for-agents/daemon/verbs/hibernate.ts'
import { sleepBridge } from '../../extensions/for-agents/renderer/sleep.ts'
import { ownersOnly } from './ext.for-agents-fake-store.ts'

const OWNER = 'owner-1'
const SLOT = 'slot-1'
const NOTE = 'note:1'
const PREVIEW = 'html-preview:1'
const CHANNEL = 'channel:1'
const GIVEN = 'note:given'
const SEEN = 'note:seen'

describe('for-agents: close', () => {
  let answer: string
  let withUser: boolean
  let slotIds: Set<string>
  let emitted: { name: string; pane: string }[]
  let calls: string[]
  let handler: ExtRequestHandler<unknown>
  let deps: VerbDeps
  const caller = { slotId: OWNER, proven: true } as VerbCaller
  const codeOf = (r: VerbResult): unknown => (r.data as { error?: string } | undefined)?.error
  const close = (guia: string, mode?: string): Promise<VerbResult> => closeVerb.run(deps, caller, { guia, ...(mode ? { mode } : {}) }).catch(failOf)

  beforeEach(() => {
    answer = 'closed'; withUser = false; slotIds = new Set([OWNER, SLOT]); emitted = []; calls = []
    const api = {
      events: {
        emit: (name: string, payload: unknown) => {
          const ev = payload as { ask: string; pane: string }
          emitted.push({ name, pane: ev.pane })
          if (answer !== 'silent') { const state = answer; queueMicrotask(() => { void handler({ ask: ev.ask, state }, { client: 'app' }) }) }
        },
      },
      requests: { handle: (_n: string, h: ExtRequestHandler<unknown>) => { handler = h; return { dispose() {} } } },
    }
    const bridge = new SleepBridge(api as never, 50)
    bridge.listen()
    deps = {
      api: {
        ...api,
        slots: {
          get: (id: string) => (slotIds.has(id) ? { slotId: id, kind: 'soul', name: id, cwd: '/x', status: 'running' } : undefined),
          forget: async (id: string) => { calls.push(`forget:${id}`) },
          stop: async (id: string) => { calls.push(`stop:${id}`); return { status: 'stopped' } },
        },
        desks: { map: () => undefined },
        log: () => {},
      },
      store: ownersOnly({
        panesOf: () => new Set([OWNER, SLOT, NOTE, PREVIEW, CHANNEL, GIVEN, SEEN]),
        effectiveOf: (id: string) => id === GIVEN ? { commander: 'other', via: 'pane', hand: 'owner' }
          : id === SEEN ? { commander: 'other', via: 'pane', viewer: OWNER, hand: 'owner' }
          : { commander: OWNER, via: id === OWNER ? 'self' : 'desk', hand: 'owner' },
        inventoryOf: () => ({}),
        recordLast: async () => ({}),
      }),
      gate: { check: () => (withUser ? 'with-user' : undefined) },
      sleep: bridge,
    } as unknown as VerbDeps
  })

  test('a note, a preview and a channel are closed by the app', async () => {
    for (const id of [NOTE, PREVIEW, CHANNEL]) {
      const r = await close(id)
      assert.equal(r.isError, undefined, r.text)
      assert.deepEqual(r.data, { state: 'forgotten' })
    }
    assert.deepEqual(emitted, [NOTE, PREVIEW, CHANNEL].map((pane) => ({ name: 'close-pane', pane })))
    assert.deepEqual(calls, [])
  })

  test('the app silent: no-app, and the text speaks of closing', async () => {
    answer = 'silent'
    const r = await close(NOTE)
    assert.equal(codeOf(r), 'no-app')
    assert.match(r.text, /fechar/)
  })

  test('the app refusals come back: no-pane and unsaved', async () => {
    answer = 'no-pane'
    assert.equal(codeOf(await close(NOTE)), 'no-pane')
    answer = 'unsaved'
    const r = await close(NOTE)
    assert.equal(codeOf(r), 'unsaved')
    assert.match(r.text, /continua aberta/)
  })

  test("another agent's pane and one only seen refuse not-commanded; nothing reaches the app", async () => {
    for (const id of [GIVEN, SEEN, 'nobody']) assert.equal(codeOf(await close(id)), 'not-commanded', id)
    assert.deepEqual([emitted, calls], [[], []])
  })

  test('a pane with the person refuses with-user', async () => {
    withUser = true
    assert.equal(codeOf(await close(NOTE)), 'with-user')
    assert.deepEqual(emitted, [])
  })

  test('the own pane refuses, with or without a slot', async () => {
    assert.equal(codeOf(await close(OWNER)), 'bad-request')
    slotIds.delete(OWNER)
    assert.equal(codeOf(await close(OWNER)), 'bad-request')
    assert.deepEqual([emitted, calls], [[], []])
  })

  test('stop on a pane with no process refuses and points at forget', async () => {
    const r = await close(NOTE, 'stop')
    assert.equal(codeOf(r), 'no-conductor')
    assert.match(r.text, /não tem processo.*forget/)
    assert.deepEqual(emitted, [])
  })

  test('a pane with a slot keeps its way (forget, stop) and never reaches the app', async () => {
    assert.deepEqual((await close(SLOT)).data, { state: 'forgotten' })
    assert.deepEqual((await close(SLOT, 'stop')).data, { state: 'stopped' })
    assert.deepEqual(calls, [`forget:${SLOT}`, `stop:${SLOT}`])
    assert.deepEqual(emitted, [])
  })

  test('only the app answers', async () => {
    await assert.rejects(async () => handler({ ask: 's1', state: 'closed' }, { client: 'cli' }), (e: { code?: string }) => e.code === 'not-app')
  })

  test('the app half closes through ui.panes.closeSlotless and answers with the same ask', async () => {
    const listeners = new Map<string, (p: unknown) => void>()
    const asked: unknown[] = []
    sleepBridge({
      daemon: {
        onEvent: (name: string, l: (p: unknown) => void) => { listeners.set(name, l); return { dispose() {} } },
        request: async (name: string, args: unknown) => { asked.push({ name, args }); return {} },
      },
      panes: { closeSlotless: async (id: string) => (id === NOTE ? 'closed' : 'no-pane') },
    } as never)
    listeners.get('close-pane')!({ ask: 's1', pane: NOTE })
    listeners.get('close-pane')!({ nonsense: true })
    await new Promise((r) => setTimeout(r, 5))
    assert.deepEqual(asked, [{ name: HIBERNATED_REQUEST, args: { ask: 's1', state: 'closed' } }])
  })
})
