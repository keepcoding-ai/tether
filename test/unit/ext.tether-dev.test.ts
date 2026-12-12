// The tether-dev extension (extensions/tether-dev): off by default, offered only when the tether runs from a clone of its
// source, and the `tether-dev` skill reaches agents only while it is on in tetherd.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { chooseExtension, resolveExtensions, type ExtensionChoices } from '../../app/shared/ext-state.ts'
import { runsFromSource } from '../../app/shared/unpacked-path.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { forActiveExtensions, libraryDir } from '../../extensions/skills/daemon.ts'
import { manifest } from '../../extensions/tether-dev/manifest.ts'
import { AgentRegistry } from '../../src/agents/registry.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { loadSkills, skillsVersion } from '../../src/exec/ops-agents.ts'

const none: ExtensionChoices = { enabled: [], disabled: [] }
const chosen: ExtensionChoices = { enabled: ['tether-dev'], disabled: [] }
const stateOf = (choices: ExtensionChoices, fromSource?: boolean): string | undefined =>
  resolveExtensions(manifests, choices, PRODUCT_EXTENSIONS, fromSource === undefined ? {} : { fromSource }).get('tether-dev')?.state

describe('tether-dev: off by default, offered only from the source', () => {
  test('the manifest is dev-only, has a daemon entry, and the product list leaves it out', () => {
    assert.equal(manifest.devOnly, true)
    assert.deepEqual(manifest.hosts, ['daemon'])
    assert.ok(daemonIndex.some(e => e.manifest.id === 'tether-dev'))
    const { builtin, default: byDefault, companions } = PRODUCT_EXTENSIONS
    assert.ok(![...builtin, ...byDefault, ...Object.keys(companions)].includes('tether-dev'))
  })

  test('no choice: off; turned on: on from the source, off in a packaged build', () => {
    assert.equal(stateOf(none), 'off')
    assert.equal(stateOf(none, true), 'off')
    assert.equal(stateOf(chosen), 'on')
    assert.equal(stateOf(chosen, true), 'on')
    assert.equal(stateOf(chosen, false), 'off')
  })

  test('the switch turns it on only from the source; off is always allowed', () => {
    assert.deepEqual(chooseExtension(manifests, none, PRODUCT_EXTENSIONS, 'tether-dev', true), chosen)
    assert.equal(chooseExtension(manifests, none, PRODUCT_EXTENSIONS, 'tether-dev', true, { fromSource: false }), none)
    assert.deepEqual(chooseExtension(manifests, chosen, PRODUCT_EXTENSIONS, 'tether-dev', false, { fromSource: false }), { enabled: [], disabled: ['tether-dev'] })
  })

  test('a packaged build is told by its asar path; a clone has none', () => {
    assert.equal(runsFromSource('C:\\src\\tether\\app\\dist'), true)
    assert.equal(runsFromSource('/home/x/tether/src/daemon'), true)
    assert.equal(runsFromSource('C:\\Program Files\\tether\\resources\\app.asar\\app\\dist'), false)
    assert.equal(runsFromSource('C:\\Program Files\\tether\\resources\\app.asar.unpacked\\src\\daemon'), false)
    assert.equal(runsFromSource('/opt/tether/resources/app.asar'), false)
    assert.equal(runsFromSource('/home/x/my-app.asar-notes/src'), true)
  })

  test('tetherd activates it only when chosen, and never outside the source', () => {
    const entry = daemonIndex.find(e => e.manifest.id === 'tether-dev')!
    const active = (enabled: string[], fromSource?: boolean): boolean => {
      const host = new DaemonExtensionHost({ home: 'C:/unused', log: () => {}, agents: new AgentRegistry(), extensions: [entry], enabled, ...(fromSource === undefined ? {} : { fromSource }) })
      host.activate()
      const on = host.activated.includes('tether-dev')
      host.dispose()
      return on
    }
    assert.equal(active([]), false)
    assert.equal(active(['tether-dev']), true)
    assert.equal(active(['tether-dev'], false), false)
  })
})

describe('the tether-dev skill', () => {
  const skills = loadSkills(libraryDir())
  const version = skillsVersion(skills)

  test('it is in the library, bound to the tether-dev extension', () => {
    assert.equal(skills.find(s => s.name === 'tether-dev')?.extension, 'tether-dev')
  })

  test('it is handed out only while the extension is active', () => {
    const names = (isActive: (id: string) => boolean): string[] => forActiveExtensions(skills, version, isActive).skills.map(s => s.name)
    assert.ok(names(id => id === 'tether-dev').includes('tether-dev'))
    assert.ok(!names(() => false).includes('tether-dev'))
    assert.ok(!names(id => id !== 'tether-dev').includes('tether-dev'))
  })
})
