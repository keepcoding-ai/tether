// regency.reopen-session and regency.forget-session with an input (an agent's) and without one (the person's menu).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withInput } from '../../extensions/command-input.ts'
import { forgetAct, reopenAct, type ClosedSessionsUi } from '../../extensions/regency/agent-closed.ts'
import { CMD, manifest } from '../../extensions/regency/manifest.ts'
import { assertDeclared, failureOf, resultOf, windowOf } from './window-commands.ts'

/** `exited`: what the tree says of the reopened pane, true only for a session the app starts by itself. */
function setup(exited = true) {
  const w = windowOf(manifest)
  const calls: unknown[] = []
  const panes: { id: string; exited?: true }[] = []
  const ui = {
    desks: { list: () => [{ id: 'd1', name: 'Um' }], tree: () => ({ desks: [{ id: 'd1', panes }] }) },
    sessions: {
      closed: () => [{ slotId: 's9', name: 'antiga' }],
      reopen: (s: string, d: string) => { if (s !== 's9') return false; calls.push(['reopen', s, d]); panes.push({ id: s, ...(exited ? { exited } : {}) }); return true },
      forget: async (s: string) => { if (s !== 's9') return 'A sessão não está encerrada ou ainda tem guia.'; calls.push(['forget', s]); return undefined },
    },
  } as unknown as ClosedSessionsUi
  const box = (): void => { calls.push('menu') }
  w.commands.registerCommand(CMD.reopenSession, withInput(reopenAct(ui), box))
  w.commands.registerCommand(CMD.forgetSession, withInput(forgetAct(ui), box))
  return { ...w, calls }
}

test('both are the person\'s, name their targets and leave a trace; without an input, the menu', () => {
  const s = setup()
  assertDeclared(s.info(CMD.reopenSession), { session: 'pane', desk: 'desk' }, 'person')
  assertDeclared(s.info(CMD.forgetSession), { session: 'pane' }, 'person')
  for (const id of [CMD.reopenSession, CMD.forgetSession]) { assert.ok(s.info(id).houseEffect); s.person(id) }
  assert.deepEqual(s.calls, ['menu', 'menu'])
})

test('reopen: on the desk named; an unknown desk or a session that is not closed is refused', async () => {
  const s = setup()
  assert.deepEqual(resultOf(await s.agent(CMD.reopenSession, { session: 's9', desk: 'd1' })), { session: 's9', desk: 'd1', started: true })
  assert.match(failureOf(await s.agent(CMD.reopenSession, { session: 's9', desk: 'dx' })), /no desk "dx"/)
  assert.match(failureOf(await s.agent(CMD.reopenSession, { session: 's1', desk: 'd1' })), /no closed session/)
  assert.deepEqual(s.calls, [['reopen', 's9', 'd1']])
})

test('reopen: a session the app does not start by itself gets its pane, and the answer says it is stopped and what to do', async () => {
  const s = setup(false)
  const { note, ...rest } = resultOf(await s.agent(CMD.reopenSession, { session: 's9', desk: 'd1' })) as { note: string }
  assert.deepEqual(rest, { session: 's9', desk: 'd1', started: false })
  assert.match(note, /stopped.*agents\.restart \(guia: this session, fresh: true\).*agents\.wake/)
  assert.deepEqual(s.calls, [['reopen', 's9', 'd1']])
})

test('forget: only with confirm, and the answer says which went', async () => {
  const s = setup()
  for (const input of [{ session: 's9' }, { session: 's9', confirm: false }]) assert.match(failureOf(await s.agent(CMD.forgetSession, input)), /confirm: true/)
  assert.match(failureOf(await s.agent(CMD.forgetSession, { session: 's1', confirm: true })), /Nothing was done: A sessão/)
  assert.deepEqual(s.calls, [])
  assert.deepEqual(resultOf(await s.agent(CMD.forgetSession, { session: 's9', confirm: true })), { forgotten: 's9', name: 'antiga' })
  assert.deepEqual(s.calls, [['forget', 's9']])
})
