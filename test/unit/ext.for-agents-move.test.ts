// Tether for agents: `agents move`. Both desks must be the caller's; the move itself is the app's, asked through the bridge of
// hibernate. No slot is ever started, resumed or woken. Real ownership rules (effective, relationOf) over fake deps, no tetherd.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import type { VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import { failOf, type VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { HIBERNATED_REQUEST, SleepBridge } from '../../extensions/for-agents/daemon/verbs/hibernate.ts'
import { moveVerb } from '../../extensions/for-agents/daemon/verbs/move.ts'
import { sleepBridge } from '../../extensions/for-agents/renderer/sleep.ts'
import { effective, type DeskFacts, type PaneFacts } from '../../extensions/for-agents/rules.ts'
import { ownersOnly } from './ext.for-agents-fake-store.ts'
import { fakeAppSide } from './ext.for-agents-app-side.ts'

const OWNER = 'owner-1'
const SLOT = 'slot-1'
const NOTE = 'note:1'
const GIVEN = 'note:given'
const FOREIGN = 'slot-foreign'
const A = 'desk-a'
const B = 'desk-b'
const ASLEEP = 'desk-asleep'
const OTHER = 'desk-other'

describe('for-agents: move', () => {
  let side: ReturnType<typeof fakeAppSide>
  let answer: string
  let withUser: boolean
  let off: string | undefined
  let userFree: boolean
  let panes: Record<string, PaneFacts>
  let deskHand: boolean
  let emitted: { name: string; pane: string; from: string; desk: string }[]
  let touched: string[]
  let woke: string[]
  let deps: VerbDeps
  const caller = { slotId: OWNER, proven: true } as VerbCaller
  const codeOf = (r: VerbResult): unknown => (r.data as { error?: string } | undefined)?.error
  const move = (guia: string, desk: string): Promise<VerbResult> => moveVerb.run(deps, caller, { guia, desk }).catch(failOf)

  beforeEach(() => {
    answer = 'moved'; withUser = false; off = undefined; userFree = true; deskHand = false; emitted = []; touched = []; woke = []
    panes = { [GIVEN]: { id: GIVEN, owner: { owner: 'someone', since: '', givenBy: 'user' } }, [FOREIGN]: { id: FOREIGN, owner: { owner: OWNER, since: '', givenBy: 'user' } } }
    const deskPanes: Record<string, string[]> = { [A]: [OWNER, SLOT, NOTE, GIVEN], [B]: [], [ASLEEP]: [], [OTHER]: [FOREIGN] }
    const names: Record<string, string> = { [A]: 'obra', [B]: 'oficina', [ASLEEP]: 'dormindo', [OTHER]: 'alheia' }
    const map = {
      desks: Object.entries(deskPanes).map(([id, list]) => ({ id, name: names[id], kind: 'queue', ...(id === ASLEEP ? { asleep: true } : {}), panes: list.map((p) => ({ id: p, type: p.startsWith('note') ? 'note' : 'terminal' })) })),
      drawer: [],
    }
    const deskOf = (pane: string) => map.desks.find((d) => d.panes.some((p) => p.id === pane))
    const factsOf = (pane: string): PaneFacts => panes[pane] ?? { id: pane }
    const deskFacts = (pane: string): DeskFacts | undefined => {
      const d = deskOf(pane)
      return d && { id: d.id, owner: { owner: d.id === OTHER ? 'someone' : OWNER, since: '', givenBy: 'user' }, ...(deskHand ? { hand: { with: 'user', why: 'taken', by: 'gesture', since: '' } } : {}) }
    }
    const waking = (what: string) => async (id: string) => { woke.push(`${what}:${id}`); return undefined }
    side = fakeAppSide()
    const api = {
      events: {
        emit: (name: string, payload: unknown) => {
          const ev = payload as { ask: string; pane: string; from: string; desk: string }
          emitted.push({ name, pane: ev.pane, from: ev.from, desk: ev.desk })
          const state = answer
          queueMicrotask(() => { void side.answer({ ask: ev.ask, state }) })
        },
      },
      requests: side.requests,
      log: () => {},
    }
    const bridge = new SleepBridge(api as never)
    bridge.listen()
    side.ready()
    deps = {
      api: {
        ...api,
        slots: {
          get: (id: string) => ([OWNER, SLOT, FOREIGN].includes(id) ? { slotId: id, kind: 'soul', name: id, cwd: '/x', status: 'exited', want: 'asleep' } : undefined),
          userFree: () => userFree,
          start: waking('start'), awake: waking('awake'), restart: waking('restart'), stop: waking('stop'),
        },
        delivery: { deliver: waking('deliver') },
        desks: { map: () => map, deskOf },
        objects: { get: (_k: string, id: string) => (id === off ? { 'open-close': false } : undefined) },
        log: () => {},
      },
      store: ownersOnly({
        panesOf: () => new Set([OWNER, SLOT, NOTE, GIVEN, FOREIGN]),
        paneFacts: factsOf,
        deskOfPane: deskFacts,
        frozen: () => new Set(),
        effectiveOf: (id: string) => effective(factsOf(id), deskFacts(id), new Set()),
        inventoryOf: () => ({}),
        ownedDesks: () => [A, B, ASLEEP].map((id) => [id, { owner: OWNER, since: '' }]).concat([[OTHER, { owner: 'someone', since: '' }]] as never),
        recordLast: async (id: string, by: string, verb: string) => { touched.push(`${id}:${by}:${verb}`); return {} },
      }),
      gate: { check: () => (withUser ? 'with-user' : undefined) },
      sleep: bridge,
    } as unknown as VerbDeps
  })
  // Whatever the case: no slot was started, resumed, stopped, nor handed a delivery.
  afterEach(() => { assert.deepEqual(woke, []) })

  test('a pane with a slot and one without go to a desk by id and by name; the act is recorded', async () => {
    for (const [pane, ref] of [[SLOT, B], [NOTE, 'oficina']] as const) {
      const r = await move(pane, ref)
      assert.equal(r.isError, undefined, r.text)
      assert.deepEqual(r.data, { desk: B, already: false })
    }
    assert.deepEqual(emitted, [SLOT, NOTE].map((pane) => ({ name: 'move-pane', pane, from: A, desk: B })))
    assert.deepEqual(touched, [`${SLOT}:${OWNER}:move`, `${NOTE}:${OWNER}:move`])
  })

  test("another owner's desk refuses, as the origin (even for a pane given to the caller) and as the destination", async () => {
    assert.equal(codeOf(await move(FOREIGN, B)), 'not-owner')
    assert.equal(codeOf(await move(SLOT, OTHER)), 'not-owner')
    assert.equal(codeOf(await move(SLOT, 'nowhere')), 'unknown-desk')
    assert.deepEqual(emitted, [])
  })

  test('open-close off in either desk refuses', async () => {
    for (off of [A, B]) assert.equal(codeOf(await move(SLOT, B)), 'off', off)
    assert.deepEqual(emitted, [])
  })

  test('a pane given to another agent (only seen here) and an unknown one refuse', async () => {
    for (const id of [GIVEN, 'nobody']) assert.equal(codeOf(await move(id, B)), 'not-commanded', id)
    assert.deepEqual(emitted, [])
  })

  test('a pane with the person refuses with-user', async () => {
    withUser = true
    for (const id of [SLOT, NOTE]) assert.equal(codeOf(await move(id, B)), 'with-user', id)
    assert.deepEqual(emitted, [])
  })

  test('the same desk answers already and does nothing, even when the app is the one that knows', async () => {
    assert.deepEqual((await move(SLOT, 'obra')).data, { desk: A, already: true })
    assert.deepEqual(emitted, [])
    answer = 'already'
    assert.deepEqual((await move(SLOT, B)).data, { desk: B, already: true })
    assert.deepEqual(touched, [])
  })

  test('a hibernated destination refuses, from the map or from the app', async () => {
    const r = await move(SLOT, ASLEEP)
    assert.equal(codeOf(r), 'desk-asleep')
    assert.match(r.text, /hibernada/)
    assert.deepEqual(emitted, [])
    answer = 'desk-asleep'
    assert.equal(codeOf(await move(SLOT, B)), 'desk-asleep')
  })

  test("the app's refusals come back, and `no-app` with it closed, and nothing is recorded", async () => {
    for (const [a, code] of [['no-pane', 'no-pane'], ['no-desk', 'unknown-desk'], ['in-pad', 'in-pad'], ['unsaved', 'unsaved'], ['cannot', 'cannot']] as const) {
      answer = a
      assert.equal(codeOf(await move(NOTE, B)), code)
    }
    side.connClosed()
    assert.equal(codeOf(await move(NOTE, B)), 'no-app')
    assert.deepEqual(touched, [])
  })

  test("the caller's own pane moves; given to another agent or with the person, it does not", async () => {
    assert.deepEqual((await move(OWNER, B)).data, { desk: B, already: false })
    userFree = false
    assert.equal(codeOf(await move(OWNER, B)), 'with-user', 'she is typing in it')
    userFree = true; deskHand = true
    assert.equal(codeOf(await move(OWNER, B)), 'with-user', 'she took the desk')
    deskHand = false
    panes[OWNER] = { id: OWNER, owner: { owner: 'someone', since: '', givenBy: 'user' } }
    assert.equal(codeOf(await move(OWNER, B)), 'not-commanded')
    assert.equal(emitted.length, 1)
  })

  test('the app half moves through ui.panes.moveQuiet and answers with the same ask', async () => {
    const listeners = new Map<string, (p: unknown) => void>()
    const asked: unknown[] = []
    sleepBridge({
      daemon: {
        onEvent: (name: string, l: (p: unknown) => void) => { listeners.set(name, l); return { dispose() {} } },
        request: async (name: string, args: unknown) => { asked.push({ name, args }); return {} },
      },
      panes: { moveQuiet: async (id: string, from: string, to: string) => (id === NOTE && from === A && to === B ? 'moved' : 'no-pane') },
    } as never)
    listeners.get('move-pane')!({ ask: 's1', pane: NOTE, from: A, desk: B })
    listeners.get('move-pane')!({ ask: 's2', pane: NOTE, desk: B })
    await new Promise((r) => setTimeout(r, 5))
    assert.deepEqual(asked.filter((a) => (a as { name: string }).name === HIBERNATED_REQUEST), [{ name: HIBERNATED_REQUEST, args: { ask: 's1', state: 'moved' } }])
  })
})
