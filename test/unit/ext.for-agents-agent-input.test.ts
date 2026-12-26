// `for-agents.give` with an input (an agent's) and without one (the person's picker and dialog).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import { manifest } from '../../extensions/for-agents/manifest.ts'
import { gestures } from '../../extensions/for-agents/renderer/gestures.ts'
import { assertDeclared, failureOf, resultOf, windowOf } from './window-commands.ts'

const GIVE = 'for-agents.give'

function setup(choice = 'cancel', picks?: string) {
  const w = windowOf(manifest)
  const writes: unknown[][] = []
  const gifts: unknown[][] = []
  const boxes: string[] = []
  const dispose = (): void => {}
  const live = new Map([['a1', { slotId: 'a1', name: 'Ana', kind: 'claude', alive: true }], ['old', { slotId: 'old', name: 'Velho', kind: 'claude', alive: false }]])
  const ui = {
    commands: w.commands, test: { expose() {} },
    panes: { all: () => [{ id: 'p1', type: 'terminal', title: 'um' }], activeId: () => 'p1', personEmblem: () => undefined, slotFacts: () => undefined, find: () => undefined, tabMenu: () => ({ dispose }) },
    desks: { list: () => [{ id: 'd1', name: 'obra', panes: ['p1'] }], menu: () => ({ dispose }), drawers: () => [] },
    agents: { list: () => [...live.values()], get: (id: string) => live.get(id), nameOf: (id: string) => id, tabMenu: () => ({ dispose }) },
    objects: { entries: () => [], get: () => undefined, set: async (...a: unknown[]) => { writes.push(a.slice(0, 3).concat((a[3] as { owner?: string } | undefined)?.owner)) } },
    daemon: { request: async (...a: unknown[]) => { gifts.push(a) } },
    pick: { list: async () => { boxes.push('pick'); return picks } },
    dialogs: { ask: async () => { boxes.push('dialog'); return { choice } } },
  } as unknown as TetherUi
  gestures(ui)
  return { ...w, writes, gifts, boxes }
}

test('for-agents.give: with an input the pane or the desk is given and nothing opens; without one, the picker', async () => {
  const s = setup()
  assertDeclared(s.info(GIVE), { pane: 'pane', desk: 'desk', to: 'pane' }, 'house')
  assert.deepEqual(resultOf(await s.agent(GIVE, { pane: 'p1', to: 'a1', confirmed: true })), { given: true, kind: 'pane', id: 'p1', to: 'a1' })
  assert.deepEqual(resultOf(await s.agent(GIVE, { desk: 'd1', to: 'a1', confirmed: true })), { given: true, kind: 'desk', id: 'd1', to: 'a1' })
  // Asked of the daemon with its call, which signs it; the app's own write is the person's.
  assert.deepEqual(s.gifts, [['give', { kind: 'pane', id: 'p1', to: 'a1' }, { call: 'c' }], ['give', { kind: 'desk', id: 'd1', to: 'a1' }, { call: 'c' }]])
  assert.deepEqual(s.writes, [])
  assert.deepEqual(s.boxes, [])
  await s.person(GIVE)
  assert.deepEqual(s.boxes, ['pick'])
})

test('for-agents.give: without `confirmed` the person is asked, and her answer is the result', async () => {
  const no = setup()
  assert.deepEqual(resultOf(await no.agent(GIVE, { pane: 'p1', to: 'a1' })), { given: false, kind: 'pane', id: 'p1', to: 'a1' })
  assert.deepEqual([no.boxes, no.gifts], [['dialog'], []])
  const yes = setup('give')
  assert.deepEqual(resultOf(await yes.agent(GIVE, { pane: 'p1', to: 'a1' })), { given: true, kind: 'pane', id: 'p1', to: 'a1' })
  assert.equal(yes.gifts.length, 1)
})

test('for-agents.give: an unknown pane, desk or agent is refused, and so is a gift of two things or of none', async () => {
  const s = setup()
  const fails = async (input: Record<string, unknown>): Promise<string> => failureOf(await s.agent(GIVE, { confirmed: true, ...input }))
  assert.match(await fails({ pane: 'nope', to: 'a1' }), /no pane "nope"/)
  assert.match(await fails({ desk: 'nope', to: 'a1' }), /no desk "nope"/)
  assert.match(await fails({ pane: 'p1', to: 'nope' }), /no live agent "nope"/)
  assert.match(await fails({ pane: 'p1', to: 'old' }), /no live agent "old"/)
  assert.match(await fails({ pane: 'p1', desk: 'd1', to: 'a1' }), /either/)
  assert.match(await fails({ to: 'a1' }), /either/)
  assert.deepEqual([s.writes, s.gifts, s.boxes], [[], [], []])
})

test('the box an agent opened: the gift the person confirms carries its call; opened by her, it is her own write', async () => {
  const s = setup('give', 'a1')
  await s.registry.get(GIVE)!.run('agent', undefined, { call: 'c' })
  assert.deepEqual([s.boxes, s.gifts, s.writes], [['pick', 'dialog'], [['give', { kind: 'pane', id: 'p1', to: 'a1' }, { call: 'c' }]], []])
  await s.person(GIVE)
  assert.deepEqual([s.gifts.length, s.writes], [1, [['pane', 'p1', 'owner', 'a1']]])
})

test('take, return, revoke, pause and resume: asked of the daemon with the call of the agent that runs them; the person writes', async () => {
  const s = setup()
  for (const what of ['take', 'return', 'revoke', 'pause', 'resume']) {
    s.gifts.length = s.writes.length = 0
    resultOf(await s.agent(`for-agents.${what}`, {}))
    assert.deepEqual([s.gifts, s.writes], [[['gesture', { do: what, kind: 'pane', id: 'p1' }, { call: 'c' }]], []], what)
    await s.person(`for-agents.${what}`)
    assert.deepEqual([s.gifts.length, s.writes.length], [1, 1], what)
    assert.equal(s.info(`for-agents.${what}`).scope, ['pause', 'resume'].includes(what) ? 'desk' : 'person', what)
  }
  s.gifts.length = 0
  await s.agent('for-agents.pause', { arg: { kind: 'pane', id: 'a1', scope: 'all' } })
  assert.deepEqual(s.gifts, [['gesture', { do: 'pause', kind: 'pane', id: 'a1', all: true }, { call: 'c' }]])
})

test('keep and return-all change who commands as the person does: only for her reach', () => {
  const scopes = Object.fromEntries((manifest.contributes?.commands ?? []).map(c => [c.command, c.scope]))
  assert.deepEqual([scopes['for-agents.keep'], scopes['for-agents.return-all']], ['person', 'person'])
})

test('a menu keeps passing the target and the agent as before', async () => {
  const s = setup()
  await s.person(GIVE, { kind: 'pane', id: 'p1', to: 'a1' })
  assert.deepEqual([s.writes.length, s.gifts, s.boxes], [1, [], []])
})
