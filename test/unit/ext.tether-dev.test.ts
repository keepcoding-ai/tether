// The tether-dev extension (extensions/tether-dev): off by default, offered in every tether (the packaged one included), and the `tether-dev` skill reaches agents only while it is on in tetherd.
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
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadSkills, materializeSkills, skillsVersion } from '../../src/exec/ops-agents.ts'

const none: ExtensionChoices = { enabled: [], disabled: [] }
const chosen: ExtensionChoices = { enabled: ['tether-dev'], disabled: [] }
const stateOf = (choices: ExtensionChoices, fromSource?: boolean): string | undefined =>
  resolveExtensions(manifests, choices, PRODUCT_EXTENSIONS, fromSource === undefined ? {} : { fromSource }).get('tether-dev')?.state

describe('tether-dev: off by default, offered in every tether', () => {
  test('the manifest is not dev-only, has a daemon entry, and the product list leaves it out', () => {
    assert.equal(manifest.devOnly, undefined)
    assert.deepEqual(manifest.hosts, ['daemon'])
    assert.ok(daemonIndex.some(e => e.manifest.id === 'tether-dev'))
    const { builtin, default: byDefault, companions } = PRODUCT_EXTENSIONS
    assert.ok(![...builtin, ...byDefault, ...Object.keys(companions)].includes('tether-dev'))
  })

  test('no choice: off; turned on: on, from the source and in a packaged build', () => {
    assert.equal(stateOf(none), 'off')
    assert.equal(stateOf(none, true), 'off')
    assert.equal(stateOf(none, false), 'off')
    assert.equal(stateOf(chosen), 'on')
    assert.equal(stateOf(chosen, true), 'on')
    assert.equal(stateOf(chosen, false), 'on')
  })

  test('the switch turns it on in a packaged build too; off is always allowed', () => {
    assert.deepEqual(chooseExtension(manifests, none, PRODUCT_EXTENSIONS, 'tether-dev', true), chosen)
    assert.deepEqual(chooseExtension(manifests, none, PRODUCT_EXTENSIONS, 'tether-dev', true, { fromSource: false }), chosen)
    assert.deepEqual(chooseExtension(manifests, chosen, PRODUCT_EXTENSIONS, 'tether-dev', false, { fromSource: false }), { enabled: [], disabled: ['tether-dev'] })
  })

  test('the devOnly mechanism (a synthetic node): off with no choice, turned on only from the source', () => {
    const probe = [{ id: 'probe-dev', devOnly: true as const }]
    const probed = (choices: ExtensionChoices, fromSource?: boolean): string | undefined =>
      resolveExtensions(probe, choices, PRODUCT_EXTENSIONS, fromSource === undefined ? {} : { fromSource }).get('probe-dev')?.state
    const on: ExtensionChoices = { enabled: ['probe-dev'], disabled: [] }
    assert.equal(probed(none), 'off')
    assert.equal(probed(none, true), 'off')
    assert.equal(probed(on), 'on')
    assert.equal(probed(on, true), 'on')
    assert.equal(probed(on, false), 'off')
    assert.deepEqual(chooseExtension(probe, none, PRODUCT_EXTENSIONS, 'probe-dev', true), on)
    assert.equal(chooseExtension(probe, none, PRODUCT_EXTENSIONS, 'probe-dev', true, { fromSource: false }), none)
    assert.deepEqual(chooseExtension(probe, on, PRODUCT_EXTENSIONS, 'probe-dev', false, { fromSource: false }), { enabled: [], disabled: ['probe-dev'] })
  })

  test('a packaged build is told by its asar path; a clone has none', () => {
    assert.equal(runsFromSource('C:\\src\\tether\\app\\dist'), true)
    assert.equal(runsFromSource('/home/x/tether/src/daemon'), true)
    assert.equal(runsFromSource('C:\\Program Files\\tether\\resources\\app.asar\\app\\dist'), false)
    assert.equal(runsFromSource('C:\\Program Files\\tether\\resources\\app.asar.unpacked\\src\\daemon'), false)
    assert.equal(runsFromSource('/opt/tether/resources/app.asar'), false)
    assert.equal(runsFromSource('/home/x/my-app.asar-notes/src'), true)
  })

  test('tetherd activates it only when chosen, also in a packaged build', () => {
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
    assert.equal(active(['tether-dev'], false), true)
    assert.equal(active([], false), false)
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

describe('the knot agent travels with the tether-dev skill', () => {
  const skills = loadSkills(libraryDir())
  const version = skillsVersion(skills)
  const plugin = (layout: 'claude-plugin' | 'shared', on: boolean): string => {
    const { skills: kept, version: v } = forActiveExtensions(skills, version, id => on || id !== 'tether-dev')
    return materializeSkills({ target: join(mkdtempSync(join(tmpdir(), 'knot-plugin-')), 'p'), version: v, layout, skills: kept.map(s => ({ name: s.name, dir: s.dir })), pluginJson: '{}' })
  }

  test('with the extension on, the plugin has agents/knot.md and the skill', () => {
    const dir = plugin('claude-plugin', true)
    const text = readFileSync(join(dir, 'agents', 'knot.md'), 'utf8')
    assert.match(text, /^---\r?\nname: knot\r?\ndescription: .+/)
    assert.ok(existsSync(join(dir, 'skills', 'tether-dev', 'SKILL.md')))
    assert.ok(!existsSync(join(dir, 'skills', 'tether-dev', 'agents')))
  })

  test('with the extension off, the plugin has neither the agent nor the skill', () => {
    const dir = plugin('claude-plugin', false)
    assert.ok(!existsSync(join(dir, 'agents', 'knot.md')))
    assert.ok(!existsSync(join(dir, 'skills', 'tether-dev')))
  })

  test('other CLIs (shared folder) get the skill but no agents folder', () => {
    const dir = plugin('shared', true)
    assert.ok(existsSync(join(dir, 'skills', 'tether-dev', 'SKILL.md')))
    assert.ok(!existsSync(join(dir, 'agents')) && !existsSync(join(dir, 'skills', 'tether-dev', 'agents')))
  })
})
