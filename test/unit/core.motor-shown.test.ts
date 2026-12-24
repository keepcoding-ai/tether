// Which motors the person sees (src/core/motor-shown.ts): with the product's extension list, a profiles.json holding profiles
// of every motor shows only claude, codex and the shells; turning hands on brings hands only; claude-soul is retired and comes only with its own
// choice written, without the profile it came with. The
// "on" comes from a real daemon extension host over a registry of its own, as the CLI and Electron main build theirs.
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { AgentRegistry, registryMotors } from '../../src/agents/registry.ts'
import { isMotorShown, isRetiredMotor, offeredMotors, shownProfiles } from '../../src/core/motor-shown.ts'
import type { Profile } from '../../src/core/profile.ts'
import { ledClaudeUi } from '../../extensions/hands/ui.ts'
import { appMotors, motorShown, registerAgentUi, setAgentBase, shownAgentNames } from '../../app/renderer/agent-ui.ts'

const MOTORS = ['claude', 'codex', 'codewhale', 'hermes', 'omp', 'opencode', 'openclaude', 'openclaw', 'qwen', 'grok', 'crush', 'aider', 'soul', 'hands', 'claude-soul']
const file: Profile[] = [
  ...MOTORS.map((agent): Profile => ({ id: agent, name: agent, agent, args: [] })),
  { id: 'powershell', name: 'PowerShell', agent: 'shell', args: [], default: true },
  { id: 'git-bash', name: 'Git Bash', agent: 'shell', args: [] },
]

const home = mkdtempSync(join(tmpdir(), 'tether-motor-shown-'))
after(() => rmSync(home, { recursive: true, force: true }))

function shownWith(enabled: string[]): string[] {
  const agents = new AgentRegistry()
  const host = new DaemonExtensionHost({
    home, log: () => {}, enabled, disabled: [], agents,
    settings: { get: () => ({}) }, profileStore: { profiles: () => [] },
  })
  host.activate()
  return shownProfiles(file, registryMotors(agents)).map((p) => p.id)
}

describe('motor shown: the product list decides which profiles the person sees', () => {
  it('factory extensions: only claude, codex and the shells', () => {
    assert.deepEqual(shownWith([]), ['claude', 'codex', 'powershell', 'git-bash'])
  })

  it('hands turned on: hands appears, claude-soul does not', () => {
    assert.deepEqual(shownWith(['hands']), ['claude', 'codex', 'hands', 'powershell', 'git-bash'])
  })

  it('hands and claude-soul both turned on: both appear', () => {
    assert.deepEqual(shownWith(['hands', 'claude-soul']), ['claude', 'codex', 'hands', 'claude-soul', 'powershell', 'git-bash'])
  })

  it('claude-soul on: the profile it came with is in no list; one the person made or edited is', () => {
    const factory: Profile = { id: 'claude-pela-soul', name: 'Claude pela Soul', agent: 'claude-soul', args: [], default: true }
    const { default: _default, ...plain } = factory
    const all = { isOn: () => true }
    for (const p of [factory, plain, { ...factory, env: {}, cwd: '' }]) assert.deepEqual(shownProfiles([p], all), [])
    for (const p of [{ ...factory, args: ['-a', 'sara'] }, { ...factory, name: 'Meu' }, { ...factory, cwd: 'C:/x' }, { ...factory, env: { A: '1' } }, { ...factory, id: 'claude-pela-soul-2' }]) {
      assert.deepEqual(shownProfiles([p], all), [p])
    }
    assert.deepEqual([isRetiredMotor('claude-soul'), isRetiredMotor('led-claude'), isRetiredMotor('claude')], [true, false, false])
  })

  it('claude-soul is offered as an agent only with a profile the person made of it', () => {
    const factory: Profile = { id: 'claude-pela-soul', name: 'Claude pela Soul', agent: 'claude-soul', args: [], default: true }
    const names = ['claude', 'claude-soul', 'led-claude', 'hands']
    const on = { isOn: (n: string) => n !== 'hands' }
    assert.deepEqual(offeredMotors(names, on, []), ['claude'])
    assert.deepEqual(offeredMotors(names, on, [factory]), ['claude'])
    assert.deepEqual(offeredMotors(names, on, [factory, { ...factory, id: 'sara', name: 'Sara', args: ['-a', 'sara'] }]), ['claude', 'claude-soul'])
  })

  it('the file is never rewritten by the filter', () => {
    shownWith([])
    assert.equal(file.length, MOTORS.length + 2)
  })
})

describe('motor shown: an agent that needs who conducts it', () => {
  it('led-claude is on with hands and never offered alone', () => {
    assert.equal(isMotorShown('led-claude', { isOn: () => true, baseOf: () => undefined }), false)
    const off = [registerAgentUi(ledClaudeUi), registerAgentUi({ ...ledClaudeUi, name: 'hands', label: 'hands' })]
    try { assert.deepEqual(shownAgentNames().filter(n => ['hands', 'led-claude'].includes(n)), ['hands']) } finally { for (const o of off) o.dispose() }
  })
})

describe('motor shown: derived agents follow their base', () => {
  const on = (names: string[], bases: Record<string, string> = {}) => ({ isOn: (n: string) => names.includes(n), baseOf: (n: string) => bases[n] })

  it('a derived agent shows while its base is on, and hides with it', () => {
    assert.equal(isMotorShown('meu', on(['claude', 'meu'], { meu: 'claude' })), true)
    assert.equal(isMotorShown('meu', on(['meu'], { meu: 'claude' })), false)
    assert.equal(isMotorShown('shell', on([])), true)
  })

  it('the app reads the same rule from its AgentUi registry', () => {
    const ui = (name: string) => registerAgentUi({ name, label: name, icon: 'terminal-window', keywords: [], argsPlaceholder: '' })
    const regs = [ui('claude'), ui('meu'), ui('orfao')]
    setAgentBase('meu', 'claude')
    setAgentBase('orfao', 'hands')
    try {
      assert.deepEqual(shownAgentNames(), ['claude', 'meu'])
      assert.equal(motorShown('hands'), false)
      assert.deepEqual(shownProfiles([...file, { id: 'm', name: 'm', agent: 'meu', args: [] }], appMotors).map((p) => p.id), ['claude', 'powershell', 'git-bash', 'm'])
    } finally {
      setAgentBase('meu', undefined)
      setAgentBase('orfao', undefined)
      for (const r of regs) r.dispose()
    }
  })
})
