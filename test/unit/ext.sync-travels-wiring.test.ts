// The screen of what travels (#84) in the sync's own activate: where it opens from, and that with the setting off nothing is asked.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import './issues-pane-rig.ts'
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import { activate } from '../../extensions/sync/renderer.ts'
import { CMD } from '../../extensions/sync/manifest.ts'
import { travelFeed, type TravelSource } from '../../extensions/sync/renderer/travel-feed.ts'

const none = { dispose() {} }
Object.assign(globalThis, {
  sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  localStorage: { getItem: () => null, setItem() {} },
  requestAnimationFrame: (run: () => void) => { run() },
})

function app(on: boolean) {
  const log: string[] = []
  const commands = new Map<string, () => unknown>()
  let connected = (): void => {}
  let changed = (_: unknown): void => {}
  const source: TravelSource = { kind: 'notes', count: String, view: () => ({ state: 'ask', waits: [] }), look: async () => { log.push('look') }, onDidChange: () => none }
  const row = travelFeed.provide(source)
  const ui = {
    ipc: () => ({ on: () => none, invoke: async () => ({ connected: true, running: false, last: null }) }),
    settings: { get: () => on, onChange: (_: string, l: never) => { changed = l; return none } },
    configuration: {}, daemon: { onConnected: (l: () => void) => { connected = l; return none } },
    panes: { register: (t: { id: string }) => { log.push(`type ${t.id}`); return none }, peekScreen: (id: string) => { log.push(`peek ${id}`); return 'p' }, focus: (id: string) => { log.push(`focus ${id}`) } },
    commands: { register: (...all: { id: string; run(): unknown }[]) => { for (const c of all) commands.set(c.id, () => c.run()); return none } },
    status: { register: () => ({ update() {}, dispose() {} }) }, test: { expose() {} },
  } as unknown as TetherUi
  const all = activate(ui)
  return { log, commands, connect: () => { connected() }, set: (v: boolean) => { changed(v) }, stop: () => { for (const d of [...all, row]) d.dispose() } }
}

test('the command opens the screen; with the setting off no row is asked, and turning it on asks each', async () => {
  const t = app(false)
  t.connect()
  assert.deepEqual(t.log, ['type sync.travels'])
  t.set(true)
  assert.deepEqual(t.log, ['type sync.travels', 'look'])
  await t.commands.get(CMD.travels)!()
  assert.deepEqual(t.log.slice(2), ['peek sync.travels', 'focus p'])
  t.stop()
  const on = app(true)
  on.connect()
  assert.ok(on.log.includes('look'))
  await new Promise((r) => { setTimeout(r, 5) })
  on.stop()
})
