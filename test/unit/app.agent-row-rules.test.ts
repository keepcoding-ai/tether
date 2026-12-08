import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerAgentUi } from '../../app/renderer/agent-ui.ts'
import { bindChosenHue } from '../../app/renderer/agent-hue.ts'
import { agentRowOf, sealsBesidesEmblems, tabListAttention, STATE_SEAL_ORDER, stateSeals, tabListRowOf, tabSeals, TAB_SEAL_ORDER, type AgentSlotFacts } from '../../app/renderer/agent-row-rules.ts'
import { rondaMarkTooltip } from '../../app/renderer/ronda-rules.ts'
import { UNSAFE_TOOLTIP } from '../../app/renderer/slot-text.ts'
import { EMBLEM_TOOLTIP } from '../../extensions/computer/rules.ts'
import { agentHue } from '../../app/shared/agent-color.ts'

registerAgentUi({ name: 'claude-row', label: 'Claude', icon: 'claude-mark', keywords: [], argsPlaceholder: '' })

const NOW = Date.parse('2026-12-06T12:00:00Z')
const ronda = { v: 1 as const, createdAt: new Date(NOW).toISOString(), intervalMs: 20 * 60_000, nextAt: new Date(NOW + 5 * 60_000).toISOString(), channel: 'listening' as const }

/** An agent with no tab: only its slot, as the daemon publishes it. */
const slot = (o: Partial<AgentSlotFacts> = {}): AgentSlotFacts & { kind: 'claude-row'; name: string; cwd: string } =>
  ({ slotId: 's1', kind: 'claude-row', name: 'conferente', cwd: 'C:/w/x', status: 'running', ...o }) as never

test('an agent with no tab: every state seal from its slot and profile, in the fixed order', () => {
  const seals = stateSeals({
    slot: slot({ attention: 'waiting', unsafe: true, ronda, afar: { typedAt: NOW - 1000 } }),
    profileExtensions: { computer: { serve: true } },
  }, NOW)
  assert.deepEqual(seals.map(s => s.kind), [...STATE_SEAL_ORDER])
  const [state, unsafe, r, computer, afar] = seals
  assert.deepEqual([state!.state, state!.text, state!.tone], ['waiting', 'espera você', 'alert'])
  assert.deepEqual([unsafe!.icon, unsafe!.tip, unsafe!.tone], ['shield-warning', UNSAFE_TOOLTIP, 'warn'])
  assert.deepEqual([r!.icon, r!.tip], ['timer', rondaMarkTooltip(ronda, NOW)], 'the tab\'s own ronda words')
  assert.ok(!r!.tip.includes('Clique para desligar'))
  assert.deepEqual([computer!.icon, computer!.tip], ['monitor', EMBLEM_TOOLTIP])
  assert.deepEqual([afar!.icon, afar!.tone, afar!.text], ['device-mobile', 'alert', 'digitando de longe'])
})

test('a calm agent says only its state; the state seal can be left to the list', () => {
  assert.deepEqual(stateSeals({ slot: slot() }, NOW).map(s => [s.kind, s.text]), [['state', 'livre']])
  assert.deepEqual(stateSeals({ slot: slot({ turn: 'busy' }) }, NOW).map(s => s.text), ['trabalhando'])
  assert.deepEqual(stateSeals({ slot: slot({ status: 'exited', want: 'asleep' }) }, NOW).map(s => s.state), ['asleep'], 'hibernated with no tab: the slot\'s want says it')
  assert.deepEqual(stateSeals({ slot: slot({ unsafe: true }), state: false }, NOW).map(s => s.kind), ['unsafe'])
})

test('computer use: the slot\'s own say wins over the profile, a false too', () => {
  const on = (ext: AgentSlotFacts['ext'], prof?: Record<string, unknown>): boolean =>
    stateSeals({ slot: slot({ ext }), profileExtensions: prof, state: false }, NOW).some(s => s.kind === 'computer')
  assert.equal(on(undefined, { computer: { serve: true } }), true)
  assert.equal(on({ computer: { serve: false } }, { computer: { serve: true } }), false)
  assert.equal(on({ computer: { serve: true } }), true)
  assert.equal(on(undefined), false)
})

test('the tab\'s seals come only when given, after the state\'s, in their order', () => {
  assert.deepEqual(tabSeals(undefined), [])
  const t = tabSeals({ owner: { agent: 's9', name: 'regente', tip: 'Com regente' }, lentTip: 'No Espiar', fixed: true })
  assert.deepEqual(t.map(s => s.kind), [...TAB_SEAL_ORDER])
  assert.equal(t[2]!.text, 'R')
  const row = agentRowOf({ slot: slot({ unsafe: true }), tab: { fixed: true }, state: false }, NOW)
  assert.deepEqual(row.seals.map(s => s.kind), ['unsafe', 'fixed'])
})

test('identity: emblem over the letter; the letter wears the chosen hue, else the automatic one', () => {
  const emblem = { name: 'Revisor', color: 'teal' as const, icon: 'eye' }
  const withEmblem = agentRowOf({ slot: slot(), emblem }, NOW).identity
  assert.deepEqual(withEmblem.mark, { type: 'emblem', emblem })
  assert.deepEqual(withEmblem.engine, { icon: 'claude-mark', label: 'Claude' })
  assert.equal(withEmblem.name, 'conferente')

  bindChosenHue(() => undefined)
  assert.deepEqual(agentRowOf({ slot: slot() }, NOW).identity.mark, { type: 'letter', letter: 'C', hue: agentHue('s1') })
  bindChosenHue(id => (id === 's1' ? 200 : undefined))
  assert.deepEqual(agentRowOf({ slot: slot() }, NOW).identity.mark, { type: 'letter', letter: 'C', hue: 200 })
  assert.deepEqual(agentRowOf({ slot: slot(), hue: 40 }, NOW).identity.mark, { type: 'letter', letter: 'C', hue: 40 }, 'a given hue wins')
  bindChosenHue(() => undefined)
})

test('the name: the list\'s, else the slot\'s title (name, session title, folder)', () => {
  assert.equal(agentRowOf({ slot: slot(), name: 'outro' }, NOW).identity.name, 'outro')
  assert.equal(agentRowOf({ slot: { ...slot(), name: undefined, title: 'sessão' } as never }, NOW).identity.name, 'sessão')
  assert.equal(agentRowOf({ slot: { ...slot(), name: undefined } as never }, NOW).identity.name, 'x')
})

test('the "+N" line of a hidden agent: identity first, the whole state as seals', () => {
  const row = tabListRowOf({ slot: slot({ turn: 'busy', unsafe: true, ronda }), name: 'conferente' }, 'hidden', NOW)
  assert.equal(row.identity.kind, 'claude-row')
  assert.equal(row.identity.name, 'conferente')
  assert.deepEqual(row.seals.map(x => x.kind), ['state', 'unsafe', 'ronda'])
  assert.equal(row.seals[0]!.text, 'trabalhando')
})

test('the moon line leaves the four-state seal out (the list is the state) and keeps the rest', () => {
  const row = tabListRowOf({ slot: slot({ unsafe: true }), asleep: true }, 'asleep', NOW)
  assert.deepEqual(row.seals.map(x => x.kind), ['unsafe'])
  assert.equal(row.identity.name, 'conferente')
})

test('a card that draws the computer emblem does not draw the monitor seal twice', () => {
  const seals = stateSeals({ slot: slot(), profileExtensions: { computer: { serve: true } }, state: false }, NOW)
  assert.deepEqual(seals.map(x => x.kind), ['computer'])
  assert.deepEqual(sealsBesidesEmblems(seals, [{ tooltip: EMBLEM_TOOLTIP }]), [])
  assert.deepEqual(sealsBesidesEmblems(seals, [{ tooltip: 'outro' }]).map(x => x.kind), ['computer'])
})

test('the "+N" row keeps the orange dot unless its own state seal already says "espera você"', () => {
  const row = (o: Partial<AgentSlotFacts>) => tabListRowOf({ slot: slot(o) }, 'hidden', NOW)
  // "terminou" is a dim seal: the pane counted in the "+N" dot (done), so its row shows the dot too.
  assert.equal(tabListAttention(row({ attention: 'done' }), true), true)
  // An extension's seal raises the pane's attention with no say in the slot: the row is "livre" and needs the dot.
  assert.equal(tabListAttention(row({}), true), true)
  // The alert seal is the indicator already (no double mark).
  assert.equal(tabListAttention(row({ attention: 'waiting' }), true), false)
  assert.equal(tabListAttention(row({}), false), false)
})
