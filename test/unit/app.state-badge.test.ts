// The state badge (agent-row-rules.ts badge/tail): the agent's state is ONE seal on the avatar's corner and takes no width on
// the line; what stays at the end is the same whatever the state. The CSS part checks the badge is out of the flow.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerAgentUi } from '../../app/renderer/agent-ui.ts'
import { agentRowOf, badgeOf, ATTENTION_BADGE, type AgentSlotFacts } from '../../app/renderer/agent-row-rules.ts'

registerAgentUi({ name: 'claude-badge', label: 'Claude', icon: 'claude-mark', keywords: [], argsPlaceholder: '' })
const NOW = Date.parse('2026-12-11T12:00:00Z')
const slot = (o: Partial<AgentSlotFacts> = {}): never =>
  ({ slotId: 's1', kind: 'claude-badge', name: 'conferente', cwd: 'C:/w/x', status: 'running', unsafe: true, ...o }) as never
const tail = (o: Partial<AgentSlotFacts>): string[] => agentRowOf({ slot: slot(o) }, NOW).tail.map(s => s.kind)

test('the state is the badge of the avatar, and its tip says the state', () => {
  const says = (o: Partial<AgentSlotFacts>): [string | undefined, string | undefined] => {
    const b = agentRowOf({ slot: slot(o) }, NOW).badge
    return [b?.state, b?.tip]
  }
  assert.deepEqual(says({ attention: 'waiting' }), ['waiting', 'espera você'])
  assert.deepEqual(says({ turn: 'busy' }), ['busy', 'trabalhando'])
  assert.deepEqual(says({}), ['idle', 'livre'])
  // A suspended agent (want 'suspended', its process stopped) says so, in amber, and not "encerrado".
  assert.deepEqual(says({ want: 'suspended', status: 'exited' } as Partial<AgentSlotFacts>), ['suspended', 'suspenso'])
  assert.equal(agentRowOf({ slot: slot({ want: 'suspended', status: 'exited' } as Partial<AgentSlotFacts>) }, NOW).badge?.tone, 'warn')
})

test('the queue at the end has the same elements with or without a state', () => {
  const calm = tail({})
  assert.deepEqual(tail({ turn: 'busy' }), calm)
  assert.deepEqual(tail({ attention: 'waiting' }), calm)
  assert.ok(!calm.includes('state'), 'no state seal at the end of the line')
  assert.deepEqual(calm, ['unsafe'])
  assert.ok(agentRowOf({ slot: slot({ attention: 'waiting' }) }, NOW).seals.some(s => s.kind === 'state'), 'the full list still has it')
})

test('a list that leaves the state out has no badge; action beats work beats free', () => {
  assert.equal(agentRowOf({ slot: slot(), state: false }, NOW).badge, undefined)
  const busy = agentRowOf({ slot: slot({ turn: 'busy' }) }, NOW)
  assert.equal(badgeOf(busy, false)?.state, 'busy')
  assert.equal(badgeOf(busy, true), ATTENTION_BADGE, 'an attention the state does not say takes the badge')
  const waiting = agentRowOf({ slot: slot({ attention: 'waiting' }) }, NOW)
  assert.equal(badgeOf(waiting, true)?.tip, 'espera você', 'the state already says it')
  assert.equal(badgeOf(agentRowOf({ slot: slot(), state: false }, NOW), true), ATTENTION_BADGE)
})

test('css: the badge takes no width (absolute) in the lists and on the tab, and the tab keeps it out of its row', () => {
  const css = readFileSync(new URL('../../app/renderer/styles.css', import.meta.url), 'utf8')
  assert.match(css, /\.aid-badge, \.tether-tab \.attn \{ position: absolute;/)
  assert.match(css, /\.aid-mark \{ position: relative;/)
  assert.match(css, /\.tether-tab \.lead \{ position: relative;/)
  const tab = readFileSync(new URL('../../app/renderer/pane-tab.ts', import.meta.url), 'utf8')
  assert.match(tab, /lead\.append\(this\.kind, this\.seal\)/)
})
