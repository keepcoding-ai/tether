// The pipe's `place-for-agent` and `agent-opened` (src/daemon/door/desks.ts): the app asks where what an agent opens is born and
// tells the service once it was. Pure service, no daemon: a port stub and a hand-made map, in a throwaway home.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { DeskService } from '../../src/daemon/door/desks.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'

const home = mkdtempSync(join(tmpdir(), 'tether-place-'))
after(() => rmSync(home, { recursive: true, force: true }))

const AGENT = 'a1b2c3d4'
const map = (onScreen: string, agentIn?: string): DeskMap => ({
  desks: [
    { id: 'd1', name: 'Um', kind: 'queue', panes: agentIn === 'd1' ? [{ id: AGENT, type: 'terminal' }] : [] },
    { id: 'd2', name: 'Dois', kind: 'queue', panes: agentIn === 'd2' ? [{ id: AGENT, type: 'terminal' }] : [] },
    { id: 'sys', name: 'Browser', kind: 'system', panes: [] },
  ],
  drawer: [],
  onScreen,
} as DeskMap)

async function setup(m: DeskMap | undefined, commands: string[] = []) {
  const svc = new DeskService({ log: () => {} })
  const port = { home, broadcast: () => {}, list: () => [], meta: () => undefined, stateOf: (id: string) => (id === AGENT ? {} : undefined) }
  ;(svc as unknown as { port: unknown }).port = port
  ;(svc as unknown as { resolveReady(): void }).resolveReady()
  const opened: [string, string][] = []
  svc.useAgentDesks({ commands: () => commands, lastUsed: () => undefined, opened: (s, d) => { opened.push([s, d]) }, mayOpen: () => true })
  if (m) await svc.handleMap({ t: 'desk-map', id: 1, map: m } as never, undefined as never)
  const place = async (slotId: unknown) => svc.handlePlace({ t: 'place-for-agent', id: 2, slotId } as never, undefined as never)
  const born = async (slotId: unknown, deskId: unknown) => svc.handleOpened({ t: 'agent-opened', id: 3, slotId, deskId } as never, undefined as never)
  return { svc, place, born, opened }
}

describe('place-for-agent', () => {
  test('answers the desk and why: the one it commands, else its own pane, else the screen', async () => {
    assert.deepEqual(await (await setup(map('d1', 'd2'), ['d1'])).place(AGENT), { placement: { deskId: 'd1', why: 'commands' } })
    assert.deepEqual(await (await setup(map('d1', 'd2'))).place(AGENT), { placement: { deskId: 'd2', why: 'own-pane' } })
    assert.deepEqual(await (await setup(map('d1'))).place(AGENT), { placement: { deskId: 'd1', why: 'on-screen' } })
  })

  test('a screen that is a system desk lands on an ordinary one', async () => {
    assert.deepEqual(await (await setup(map('sys'))).place(AGENT), { placement: { deskId: 'd1', why: 'system-fallback' } })
  })

  test('null for an unknown slot and before any map; a slot that is not text is refused', async () => {
    assert.deepEqual(await (await setup(map('d1'))).place('ffffffff'), { placement: null })
    assert.deepEqual(await (await setup(undefined)).place(AGENT), { placement: null })
    await assert.rejects((await setup(map('d1'))).place(undefined), /slotId/)
  })

  test('asking changes nothing: only agent-opened records the desk', async () => {
    const t = await setup(map('d1'), ['d1', 'd2'])
    await t.place(AGENT)
    assert.deepEqual(t.opened, [])
    await t.born(AGENT, 'd2')
    assert.deepEqual(t.opened, [[AGENT, 'd2']])
  })

  test('agent-opened ignores an unknown slot and a desk the map lacks, and refuses a malformed ask', async () => {
    const t = await setup(map('d1'))
    await t.born('ffffffff', 'd1')
    await t.born(AGENT, 'nope')
    assert.deepEqual(t.opened, [])
    await assert.rejects(t.born(AGENT, undefined), /deskId/)
  })
})
