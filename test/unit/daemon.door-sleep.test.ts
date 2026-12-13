// The core's `slots.sleep` (the door's API next to `slots.start`): a slot put back to sleep without the app. Over a fake port, the
// refusals (with-user, not-agent, no-suspend, unknown-slot) and the call through; in a real tetherd with no app at all, the stop
// that records the intent on disk (`asleep`, `suspended`) and a start that wakes it again. No real agent; the user's home, pipe
// and tetherd are never touched.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { slotMetaPath } from '../../src/core/paths.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import { SlotsService } from '../../src/daemon/door/slots.ts'
import type { DoorSlots } from '../../src/daemon/door/types.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const codeOf = (e: unknown): string | undefined => (e as { code?: string }).code

describe('slots.sleep: the refusals, over a fake port', () => {
  const STATES: Record<string, SlotState> = {
    a: { slotId: 'a', kind: 'claude', status: 'running' } as unknown as SlotState,
    n: { slotId: 'n', kind: 'claude', status: 'running' } as unknown as SlotState,
    sh: { slotId: 'sh', kind: 'shell', status: 'running' } as unknown as SlotState,
  }
  const slept: Array<{ id: string; want: string }> = []
  const port = {
    stateOf: (id: string) => STATES[id],
    sleep: async (id: string, want: 'asleep' | 'suspended') => { slept.push({ id, want }); return { ...STATES[id]!, status: 'exited', want } as SlotState },
  } as unknown as SlotPort
  const busy = new Set<string>()
  let map: DeskMap | undefined
  const svc = new SlotsService(() => port, () => {}, () => ({ paneRequestFor: (d) => ({ deskId: d }), map: () => map }), () => ({ isFree: (id) => !busy.has(id) }))
  const slots = svc.apiFor('channels', new DisposableStore())

  test('with no desk map (the app never told one): both intents go through to the core stop', async () => {
    map = undefined
    assert.equal((await slots.sleep('a', 'suspended')).want, 'suspended')
    assert.equal((await slots.sleep('a', 'asleep')).want, 'asleep')
    assert.deepEqual(slept.splice(0), [{ id: 'a', want: 'suspended' }, { id: 'a', want: 'asleep' }])
  })

  test('refused: the person typing (with-user), a shell (not-agent), suspended on a "Não suspender" pane (no-suspend), an unknown slot', async () => {
    busy.add('a')
    await assert.rejects(slots.sleep('a', 'asleep'), (e) => codeOf(e) === 'with-user')
    busy.delete('a')
    await assert.rejects(slots.sleep('sh', 'asleep'), (e) => codeOf(e) === 'not-agent')
    map = { desks: [{ id: 'd1', name: 'obra', kind: 'queue', panes: [{ id: 'n', type: 'terminal', noSuspend: true }] }], drawer: [] }
    await assert.rejects(slots.sleep('n', 'suspended'), (e) => codeOf(e) === 'no-suspend')
    assert.equal((await slots.sleep('n', 'asleep')).want, 'asleep', 'hibernating a "Não suspender" pane stays allowed')
    await assert.rejects(slots.sleep('zz', 'asleep'), (e) => codeOf(e) === 'unknown-slot')
    await assert.rejects(slots.sleep('a', 'ended' as 'asleep'), (e) => codeOf(e) === 'bad-request')
    assert.deepEqual(slept, [{ id: 'n', want: 'asleep' }], 'nothing refused reached the core')
  })
})

describe('slots.sleep in a real tetherd with the app closed', () => {
  let home: string
  let daemon: Daemon
  const logs: string[] = []
  const door = new DoorHost({ log: (m) => logs.push(m) })
  const own = new DisposableStore()
  let slots: DoorSlots
  const fake: AgentAdapter = {
    name: 'soul',
    resumes: true,
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TETHER_')) env[k] = v
      delete env.NODE_TEST_CONTEXT
      return { command: process.execPath, args: [join(home, 'idle.cjs')], cwd: input.resume?.cwd ?? input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }
  const meta = (id: string): SlotMeta => JSON.parse(readFileSync(slotMetaPath(home, id), 'utf8')) as SlotMeta
  const live = (s: SlotState | undefined): boolean => s?.status === 'running' || s?.status === 'starting' || s?.status === 'queued'

  before(async () => {
    home = tempHome()
    writeFileSync(join(home, 'idle.cjs'), "process.stdout.write('READY\\r\\n'); setInterval(() => {}, 1000)")
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, adapters: { soul: fake }, door, log: (m) => logs.push(m) })
    slots = door.apiFor('channels', own).slots
  })
  after(async () => {
    own.dispose()
    await daemon?.close()
    await removeHome(home)
  })

  test('asleep, then started, then suspended: the process stops and the intent is on disk each time, no client connected', async () => {
    const s = await slots.create({ kind: 'soul', cwd: home, start: true })
    const id = s.slotId
    await waitUntil(() => slots.get(id)?.pid !== undefined, 30_000, `a process (${JSON.stringify(slots.get(id)?.status)})`)
    const a = await slots.sleep(id, 'asleep')
    assert.equal(a.want, 'asleep')
    await waitUntil(() => !live(slots.get(id)) && slots.get(id)?.pid === undefined, 30_000, 'stopped')
    assert.equal(meta(id).want, 'asleep')
    await slots.start(id, 'new') // no session was ever reported here: a fresh one
    await waitUntil(() => slots.get(id)?.pid !== undefined, 30_000, 'a process again')
    assert.equal(meta(id).want, 'run', 'a start is the intent to run')
    const b = await slots.sleep(id, 'suspended')
    assert.equal(b.want, 'suspended')
    await waitUntil(() => !live(slots.get(id)) && slots.get(id)?.pid === undefined, 30_000, 'stopped again')
    assert.equal(meta(id).want, 'suspended')
    // A stopped slot only gets the intent.
    assert.equal((await slots.sleep(id, 'asleep')).want, 'asleep')
    assert.equal(meta(id).want, 'asleep')
  })
})
