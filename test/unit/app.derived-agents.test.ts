// Derived agents in the app (app/renderer/derived-agents.ts, issue #85): each one an AgentUi with its own run-time icon, kept in
// step with the list from main; the profile manager lists it right after its base; the validator's lines land on their fields.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentUi, agentUiNames, registerAgentUi } from '../../app/renderer/agent-ui.ts'
import { applyDerivedAgents, derivedAgent, derivedOf } from '../../app/renderer/derived-agents.ts'
import { KIND_ICON } from '../../app/renderer/icons.ts'
import { agentsInOrder, commandName, fieldOfAgentError } from '../../app/renderer/derived-agents.ts'
import type { DerivedAgent } from '../../src/agents/derived-data.ts'

const PORTIA: DerivedAgent = { id: 'portia', base: 'claude', name: 'Pórtia', icon: 'scales', color: '#12a08a', command: 'C:\\kc\\bin\\portia.exe' }

test('apply registers an AgentUi per derived agent, re-registers on a change, drops the gone', () => {
  const claude = registerAgentUi({ name: 'claude', label: 'Claude', icon: 'sparkle', keywords: ['claude'], argsPlaceholder: '--x' })
  const soul = registerAgentUi({ name: 'soul', label: 'soul', icon: 'ghost', keywords: ['soul'], argsPlaceholder: '-g' })
  try {
    applyDerivedAgents([PORTIA])
    const ui = agentUi('portia')!
    assert.equal(ui.label, 'Pórtia')
    assert.match(ui.icon, /^derived-portia-\d+$/)
    assert.equal(KIND_ICON['portia'], ui.icon)
    assert.deepEqual(ui.keywords.slice(0, 2), ['portia', 'portia'])
    assert.equal(ui.argsPlaceholder, '--x')
    assert.deepEqual(derivedOf('claude').map(a => a.id), ['portia'])
    assert.equal(derivedAgent('portia')?.name, 'Pórtia')
    // Listed right after its base, before the agents registered after it.
    assert.deepEqual(agentUiNames(), ['claude', 'soul', 'portia'])
    assert.deepEqual(agentsInOrder(), ['claude', 'portia', 'soul'])

    applyDerivedAgents([PORTIA])
    assert.equal(agentUi('portia'), ui)
    applyDerivedAgents([{ ...PORTIA, name: 'Pórtia 2' }])
    assert.equal(agentUi('portia')!.label, 'Pórtia 2')
    assert.notEqual(agentUi('portia')!.icon, ui.icon)
    // A name an extension's agent already has: skipped.
    applyDerivedAgents([{ ...PORTIA, id: 'soul' }])
    assert.equal(agentUi('portia'), undefined)
    assert.equal(agentUi('soul')!.label, 'soul')
  } finally {
    applyDerivedAgents([])
    claude.dispose()
    soul.dispose()
  }
})

test('the form: validator lines land on their fields; the list shows the command by its last part', () => {
  assert.equal(fieldOfAgentError('o agente precisa de um nome'), 'name')
  assert.equal(fieldOfAgentError('já existe um agente chamado "Pórtia"'), 'name')
  assert.equal(fieldOfAgentError('o comando é obrigatório: o executável que roda no lugar do agente base'), 'command')
  assert.equal(fieldOfAgentError('a pasta de config precisa ser um texto'), 'configDir')
  assert.equal(fieldOfAgentError('ícone inválido: escolha um da grade ou envie um SVG ou PNG'), 'icon')
  assert.equal(fieldOfAgentError('cor inválida (use #rrggbb)'), 'color')
  assert.equal(fieldOfAgentError('só dá para derivar de claude'), 'general')
  assert.equal(commandName('C:\\kc\\bin\\portia.exe'), 'portia.exe')
  assert.equal(commandName('/usr/bin/portia'), 'portia')
  assert.equal(commandName('portia'), 'portia')
})
