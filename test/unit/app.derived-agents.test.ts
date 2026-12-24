// Derived agents in the app (app/renderer/derived-agents.ts, issue #85): each one an AgentUi with its own run-time icon, kept in
// step with the list from main; the profile manager lists it right after its base; the validator's lines land on their fields.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentUi, agentUiNames, registerAgentUi } from '../../app/renderer/agent-ui.ts'
import { applyDerivedAgents, derivedAgent, derivedOf } from '../../app/renderer/derived-agents.ts'
import { KIND_ICON, iconByName } from '../../app/renderer/icons.ts'
import { agentsInOrder, commandName, fieldOfAgentError } from '../../app/renderer/derived-agents.ts'
import { ledByProblems } from '../../src/agents/led-by.ts'
import type { DerivedAgent } from '../../src/agents/derived-data.ts'

const SAMPLE: DerivedAgent = { id: 'my-agent', base: 'claude', name: 'Meu agente', icon: 'scales', color: '#12a08a', command: 'C:\\Users\\voce\\meu-agente\\bin\\agent.exe' }

test('apply registers an AgentUi per derived agent, re-registers on a change, drops the gone', () => {
  const claude = registerAgentUi({ name: 'claude', label: 'Claude', icon: 'sparkle', keywords: ['claude'], argsPlaceholder: '--x' })
  const soul = registerAgentUi({ name: 'soul', label: 'soul', icon: 'ghost', keywords: ['soul'], argsPlaceholder: '-g' })
  try {
    applyDerivedAgents([SAMPLE])
    const ui = agentUi('my-agent')!
    assert.equal(ui.label, 'Meu agente')
    assert.match(ui.icon, /^derived-my-agent-\d+$/)
    assert.equal(KIND_ICON['my-agent'], ui.icon)
    assert.deepEqual(ui.keywords.slice(0, 2), ['my-agent', 'meu agente'])
    assert.equal(ui.argsPlaceholder, '--x')
    assert.deepEqual(derivedOf('claude').map(a => a.id), ['my-agent'])
    assert.equal(derivedAgent('my-agent')?.name, 'Meu agente')
    // A derived agent is a section of its own, after the native ones.
    assert.deepEqual(agentUiNames(), ['claude', 'soul', 'my-agent'])
    assert.deepEqual(agentsInOrder(), ['claude', 'soul', 'my-agent'])

    applyDerivedAgents([SAMPLE])
    assert.equal(agentUi('my-agent'), ui)
    applyDerivedAgents([{ ...SAMPLE, name: 'Meu agente 2' }])
    assert.equal(agentUi('my-agent')!.label, 'Meu agente 2')
    assert.notEqual(agentUi('my-agent')!.icon, ui.icon)
    // A name an extension's agent already has: skipped.
    applyDerivedAgents([{ ...SAMPLE, id: 'soul' }])
    assert.equal(agentUi('my-agent'), undefined)
    assert.equal(agentUi('soul')!.label, 'soul')
  } finally {
    applyDerivedAgents([])
    claude.dispose()
    soul.dispose()
  }
})

test('the form: validator lines land on their fields; the list shows the command by its last part', () => {
  assert.equal(fieldOfAgentError('o agente precisa de um nome'), 'name')
  assert.equal(fieldOfAgentError('já existe um agente chamado "Meu agente"'), 'name')
  assert.equal(fieldOfAgentError('o comando é obrigatório: o executável que roda no lugar do agente base'), 'command')
  assert.equal(fieldOfAgentError('a pasta de config precisa ser um texto'), 'configDir')
  assert.equal(fieldOfAgentError('ícone inválido: escolha um da grade ou envie um SVG ou PNG'), 'icon')
  assert.equal(fieldOfAgentError('cor inválida (use #rrggbb)'), 'color')
  assert.equal(fieldOfAgentError('a linha de comando precisa ser uma lista de textos'), 'args')
  assert.equal(fieldOfAgentError('nome de variável inválido: "A B"'), 'env')
  assert.equal(fieldOfAgentError('a variável TETHER_SLOT não pode ficar no agente: as variáveis TETHER_* identificam o slot para o tether'), 'env')
  for (const line of ['escolha qual dos seus agentes vai conduzir o Claude Code', 'falta dizer qual agente vai conduzir o Claude Code', 'quem conduz o agente precisa de um endereço, um id e um nome', 'falta o nome de quem conduz o agente', 'o agente "-x" não serve: o id de um agente não começa com "-" nem tem caracteres de controle']) assert.equal(fieldOfAgentError(line), 'conductor', line)
  for (const line of ledByProblems({ address: 'x y', agentId: 'a' })) assert.equal(fieldOfAgentError(line), 'conductor', line)
  assert.equal(fieldOfAgentError('só dá para derivar de claude'), 'general')
  assert.equal(commandName('C:\\Users\\voce\\meu-agente\\bin\\agent.exe'), 'agent.exe')
  assert.equal(commandName('/usr/bin/agent'), 'agent')
  assert.equal(commandName('agent'), 'agent')
})

test('a name from outside resolves to the derived agent icon, an unknown one to the question mark', () => {
  const claude = registerAgentUi({ name: 'claude', label: 'Claude', icon: 'sparkle', keywords: ['claude'], argsPlaceholder: '--x' })
  try {
    applyDerivedAgents([SAMPLE])
    const name = agentUi('my-agent')!.icon
    const prev = (globalThis as { document?: unknown }).document
    const svg = () => { const el: Record<string, unknown> = { dataset: {}, style: {}, classList: { add() {} }, setAttribute() {}, append() {} }; el.cloneNode = () => el; return el }
    ;(globalThis as { document?: unknown }).document = { createElementNS: svg, createElement: () => ({ content: { firstElementChild: svg() } }) }
    try {
      assert.equal(iconByName(name).dataset.icon, name)
      assert.equal(iconByName('nope-icon').dataset.icon, 'question')
    } finally { (globalThis as { document?: unknown }).document = prev }
  } finally { applyDerivedAgents([]); claude.dispose() }
})
