// The daemon extensions that are on in tetherd (src/daemon/ext-host.ts, with the tree user-settings.ts parses) and in the
// CLI and Electron main (src/agents/load.ts): the same rule over the same choices, in both forms of settings.json. The
// index's entries are replaced by inert ones first: nothing real activates and nothing reads the person's folders.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSettings } from '../../app/shared/settings-file.ts'
import { AgentRegistry } from '../../src/agents/registry.ts'
import { DaemonExtensionHost, type DaemonHostOptions } from '../../src/daemon/ext-host.ts'
import { extensions } from '../../extensions/index.daemon.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'

process.env.TETHER_HOME = 'C:/unused' // only joined into paths

const index = extensions as ExtensionEntry<TetherDaemon>[]
index.splice(0, index.length, ...index.map(e => ({ manifest: e.manifest, activate: () => {} })))
const ids = index.map(e => e.manifest.id)
// Off by default and chosen in no case below.
const NEVER_CHOSEN = ['boards', 'tether-dev']
const without = (...off: string[]): string[] => ids.filter(id => !off.includes(id) && !NEVER_CHOSEN.includes(id))
const conductors = ids.filter(id => id.startsWith('conductor-'))

type Load = typeof import('../../src/agents/load.ts')
const { choicesIn }: Load = await import('../../src/agents/load.ts')

// `regency` is off by default, but its daemon half follows `remote` (its manifest's `daemonWhen`) while `channels`, which it
// requires, is on.
const CASES: [string, string, string[]][] = [
  ['no choice', '{}', without('issues', 'efforts')],
  ['flat', '{ "extensions.enabled": ["efforts", 7, "Bad"], "extensions.disabled": ["soul", "pause", "for-agents"] }', without('issues', 'soul', 'for-agents', ...conductors)],
  ['nested', '{ "extensions": { "enabled": ["efforts", 7, "Bad"], "disabled": ["soul", "pause", "for-agents"] } }', without('issues', 'soul', 'for-agents', ...conductors)],
  ['blocked by channels', '{ "extensions": { "enabled": ["efforts", "regency"], "disabled": ["channels"] } }', without('issues', 'efforts', 'regency', 'channels')],
  ['remote off', '{ "extensions": { "disabled": ["remote"] } }', without('issues', 'efforts', 'regency', 'remote')],
  ['malformed', '{ "extensions": { "enabled": "efforts", "disabled": { "soul": true } } }', without('issues', 'efforts')],
]

describe('daemon extensions by choice', () => {
  for (const [name, text, expected] of CASES) {
    const tree = parseSettings(text).value
    test(`tetherd: ${name}`, () => {
      const host = new DaemonExtensionHost({ home: 'C:/unused', log: () => {}, agents: new AgentRegistry(), ...choicesIn(tree) })
      host.activate()
      assert.deepEqual([[...host.activated].sort(), host.failed], [[...expected].sort(), []])
      host.dispose()
    })
    test(`the CLI and Electron main: ${name}`, async () => {
      const load = await import(`../../src/agents/load.ts?${encodeURIComponent(name)}`) as Load // a fresh module: one host per process
      load.setHostSources({ settings: () => tree, profiles: () => [] })
      const host = load.agentExtensionHost()
      assert.deepEqual([[...host.activated].sort(), host.failed], [[...expected].sort(), []])
      host.dispose()
    })
  }

  test('a requirement with no entry here is not an error; one that failed here takes its dependents down; the log says why', () => {
    const entry = (id: string, requires: string[] = [], activate: () => void = () => {}): ExtensionEntry<TetherDaemon> =>
      ({ manifest: { id, version: '0.0.1', displayName: id, hosts: ['daemon'], requires }, activate })
    const list = [entry('dep', ['bad']), entry('bad', [], () => { throw new Error('quebrou') }), entry('alone', ['elsewhere']), entry('lost', ['missing']), entry('stray')]
    const logs: string[] = []
    const opts: DaemonHostOptions = {
      home: 'C:/unused', log: m => logs.push(m), agents: new AgentRegistry(), extensions: list,
      catalog: [...list.slice(0, 4).map(e => e.manifest), { id: 'elsewhere' }],
      product: { builtin: ['elsewhere'], default: ['dep', 'bad', 'alone'], companions: {} }, enabled: ['lost'],
    }
    const host = new DaemonExtensionHost(opts)
    host.activate()
    assert.deepEqual(host.activated, ['alone'])
    assert.deepEqual(host.failed, [
      { id: 'lost', error: 'requer missing, que não existe' },
      { id: 'stray', error: 'fora do catálogo de extensões' },
      { id: 'bad', error: 'falhou ao ativar: quebrou' },
      { id: 'dep', error: 'requer bad, que não está ativa' },
    ])
    assert.deepEqual(logs, host.failed.map(f => `extension ${f.id}: ${f.error}`))
    host.dispose()
  })
})
