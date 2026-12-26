// The extensions as functions (app/main/functions/extensions.ts), over the real host and catalog with fakes of tetherd and settings.json.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MainExtensionHost, type MainHostDeps } from '../../app/main/ext-host.ts'
import { extensionsFunctions } from '../../app/main/functions/extensions.ts'
import { readExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'

const OUTSIDE: ExtensionManifest = { id: 'from-outside', version: '1.0.0', displayName: 'De fora', hosts: ['renderer'], requires: ['search'] }

function setup(o: { tetherd?: Awaited<ReturnType<NonNullable<MainHostDeps['daemonTurnOn']>>>; enabled?: string[]; disabled?: string[]; outside?: boolean; writes?: boolean } = {}) {
  let stored = readExtensionsSettings({ enabled: o.enabled ?? [], disabled: o.disabled ?? [] })
  const before = JSON.stringify(stored)
  let catalog: readonly ExtensionManifest[] = manifests
  const host = new MainExtensionHost([], {
    get catalog() { return catalog }, home: 'H', userDir: 'H', dist: 'D', broadcast: () => {}, window: () => undefined, log: () => {},
    ipc: { handle: () => {}, on: () => {} } as unknown as MainHostDeps['ipc'],
    readSettings: () => stored, writeSettings: s => { if (o.writes !== false) stored = s }, readFile: () => ({}), writeFile: () => {},
    daemonTurnOn: async () => o.tetherd,
  })
  if (o.outside) catalog = [...manifests, OUTSIDE]
  host.activate()
  const live: [string, readonly string[]][] = []
  const list = extensionsFunctions({ host: () => host, saved: async () => true, turnedOn: (id, ids) => { live.push([id, ids]) } })
  const run = async (id: string, input: Record<string, unknown> = {}): Promise<any> => {
    try { return await list.find(f => f.id === id)!.run(input) } catch (e) { return { code: (e as { code?: string }).code, message: (e as Error).message } }
  }
  return { run, live, untouched: () => JSON.stringify(stored) === before }
}

test('the list says the level, now and next, and what blocks', async () => {
  const { extensions } = await setup({ enabled: ['from-outside'], disabled: ['search'], outside: true }).run('extensions.list')
  const of = (id: string) => extensions.find((e: { id: string }) => e.id === id)
  assert.deepEqual([of('note').level, of('note').onNow, of('claude').level], ['builtin', true, 'default'])
  assert.deepEqual([of('from-outside').outside, of('from-outside').onNext], [true, false])
  assert.match(of('from-outside').blocked, /search/)
})

test('one that can goes on now, and the window is told; else it waits for the next start', async () => {
  const live = setup({ tetherd: ['hands', 'conductor-hands'] })
  const r = await live.run('extensions.turn-on', { id: 'hands' })
  assert.deepEqual([r.on, r.holds, r.with], [true, 'now', ['conductor-hands']])
  assert.deepEqual(live.live.map(x => x[0]), ['hands'])
  const failed = await setup().run('extensions.turn-on', { id: 'hands' })
  assert.equal(failed.holds, 'next-start')
  const later = await setup().run('extensions.turn-on', { id: 'soul' })
  assert.equal(later.holds, 'next-start')
  assert.ok(later.with.includes('conductor-soul'))
})

test('off waits for the next start and says what goes with it', async () => {
  const r = await setup().run('extensions.turn-off', { id: 'for-agents' })
  assert.deepEqual([r.on, r.holds], [false, 'next-start'])
  assert.ok(r.with.includes('conductor-claude'))
})

test('a builtin, a companion, an unknown one and a file that does not take it are refused', async () => {
  const t = setup()
  assert.equal((await t.run('extensions.turn-off', { id: 'note' })).code, 'no-switch')
  assert.match((await t.run('extensions.turn-on', { id: 'conductor-soul' })).message, /follows "soul"/)
  assert.match((await t.run('extensions.turn-on', { id: 'serch' })).message, /search/)
  assert.ok(t.untouched())
  assert.equal((await setup({ writes: false }).run('extensions.turn-on', { id: 'soul' })).code, 'not-written')
})

test('what the person is asked about stays hers', async () => {
  const own = setup({ outside: true })
  assert.equal((await own.run('extensions.turn-on', { id: 'from-outside' })).code, 'ask-person')
  const wakes = setup({ outside: true, enabled: ['from-outside'], disabled: ['search'] })
  assert.equal((await wakes.run('extensions.turn-on', { id: 'search' })).code, 'ask-person')
  assert.ok(own.untouched() && wakes.untouched())
})
