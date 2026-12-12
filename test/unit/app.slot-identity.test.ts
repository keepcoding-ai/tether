// The agent's emblem and hue live in its slot: the chosen hue wins over the automatic one everywhere a mark is drawn, the
// emblem is read from the slot (an agent with no tab keeps it), the old `emblem` param moves to the slot once, and the
// "Cor…" menu never offers a colour of state.
import { afterEach, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { identityOf } from '../../app/renderer/agent-identity-rules.ts'
import { bindChosenHue, hueOf } from '../../app/renderer/agent-hue.ts'
import { routedHue } from '../../app/renderer/desk-mark.ts'
import { routedAttention } from '../../app/renderer/seal-rules.ts'
import { slotTabLetter } from '../../app/renderer/terminal-tab.ts'
import { hintOf, sameHint } from '../../app/renderer/loading.ts'
import { chosenHueOf, emblemIdOf, planEmblemMigration } from '../../app/renderer/slot-identity-rules.ts'
import { agentHue, chosenHue, effectiveHue } from '../../app/shared/agent-color.ts'
import { AGENT_HUE_CHOICES, STATE_HUES } from '../../app/shared/agent-hue-choices.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

afterEach(() => bindChosenHue(() => undefined))

// ---------- (a) the chosen hue wins over the automatic one ----------

test('effectiveHue: a valid chosen hue wins; anything else falls back to agentHue of the slot id', () => {
  assert.equal(effectiveHue('s1', 216), 216)
  assert.equal(effectiveHue('s1', undefined), agentHue('s1'))
  for (const bad of [360, -1, 12.5, '216', null, Number.NaN]) assert.equal(effectiveHue('s1', bad), agentHue('s1'), String(bad))
  assert.equal(chosenHue(0), 0)
})

test('hueOf, identityOf, the tab letter, the routed seal and the desk mark all wear the chosen hue', () => {
  const chosen = new Map([['s1', 216]])
  bindChosenHue(id => chosen.get(id))
  assert.equal(hueOf('s1'), 216)
  assert.equal(hueOf('s2'), agentHue('s2'))
  assert.deepEqual(identityOf({ kind: 'shell', name: 'elo', seed: 's1' }).mark, { type: 'letter', letter: 'E', hue: 216 })
  assert.deepEqual(identityOf({ kind: 'shell', name: 'elo', seed: 's2' }).mark, { type: 'letter', letter: 'E', hue: agentHue('s2') })
  const slot = { slotId: 's1', kind: 'shell', cwd: '.', status: 'running' } as SlotState
  assert.equal(slotTabLetter({ id: 's1', title: 'elo', params: {} } as never, slot, true)?.hue, 216)
  assert.equal(routedAttention({ attentionFor: { slotId: 's1', value: 'done' } }, () => 'Elo')?.hue, 216)
  assert.equal(routedHue([{ attentionFor: { slotId: 's1', value: 'waiting' } }]), 216)
  // Back to automatic: the same marks follow.
  chosen.delete('s1')
  assert.deepEqual(identityOf({ kind: 'shell', name: 'elo', seed: 's1' }).mark, { type: 'letter', letter: 'E', hue: agentHue('s1') })
})

// ---------- (b) the emblem is read from the slot ----------

test('emblemIdOf: an agent wears its slot\'s emblem with or without a tab; the old param is no longer a source', () => {
  assert.equal(emblemIdOf({ emblem: 'reviewer' }, undefined), 'reviewer', 'no tab: the slot alone')
  assert.equal(emblemIdOf({ emblem: 'reviewer' }, { emblem: 'other' }), 'reviewer')
  assert.equal(emblemIdOf({}, { emblem: 'stale' }), undefined, 'a slot without emblem ignores the param')
  // Before the daemon answers: the layout's hint, then the old param.
  assert.equal(emblemIdOf(undefined, { hint: { kind: 'shell', emblem: 'reviewer' } }), 'reviewer')
  assert.equal(emblemIdOf(undefined, { hint: { kind: 'shell' }, emblem: 'old' }), 'old')
  // A pane with no slot (a note, a browser tab) keeps its emblem in its param.
  assert.equal(emblemIdOf(undefined, { emblem: 'note-mark' }), 'note-mark')
  assert.equal(chosenHueOf({ hue: 216 }, undefined), 216)
  assert.equal(chosenHueOf(undefined, { hint: { kind: 'shell', hue: 331 } }), 331)
})

test('the hint carries the emblem and the hue, and a change of either is a new hint', () => {
  const s = { slotId: 's1', kind: 'shell', cwd: 'C:/w', status: 'running', emblem: 'reviewer', hue: 216 } as SlotState
  const h = hintOf(s)
  assert.equal(h.emblem, 'reviewer')
  assert.equal(h.hue, 216)
  assert.equal(sameHint(h, hintOf(s)), true)
  assert.equal(sameHint(h, hintOf({ ...s, hue: 331 })), false)
  assert.equal(sameHint(h, hintOf({ ...s, emblem: 'other' })), false)
})

// ---------- (c) the once-only move of the param ----------

test('planEmblemMigration: a slot pane\'s param moves to its slot; a slot that has one keeps it; unknown slots and slotless panes are left alone', () => {
  const slots = new Map<string, { emblem?: string }>([['a', {}], ['b', { emblem: 'kept' }], ['c', {}]])
  const plan = planEmblemMigration([
    { id: 'a', params: { emblem: 'reviewer', hint: { kind: 'shell' } } },
    { id: 'b', params: { emblem: 'old' } },
    { id: 'c', params: {} },
    { id: 'orphan', params: { emblem: 'lost?' } },
    { id: 'note', params: { emblem: 'note-mark' } },
  ], id => slots.get(id))
  assert.deepEqual(plan.moves, [{ slotId: 'a', emblem: 'reviewer' }])
  assert.deepEqual(plan.strip, ['b'])
})

// ---------- (d) the menu's colours ----------

test('AGENT_HUE_CHOICES: the palette without red, orange, yellow and green, each with a Portuguese label and its own hue', () => {
  assert.deepEqual([...STATE_HUES].sort(), ['green', 'orange', 'red', 'yellow'])
  const names = AGENT_HUE_CHOICES.map(c => c.name)
  for (const s of STATE_HUES) assert.equal(names.includes(s), false, s)
  assert.equal(names.includes('lime'), false, 'lime hugs yellow and green')
  assert.deepEqual(names, ['teal', 'cyan', 'sky', 'blue', 'purple', 'magenta', 'pink'])
  assert.equal(new Set(AGENT_HUE_CHOICES.map(c => c.hue)).size, AGENT_HUE_CHOICES.length)
  for (const c of AGENT_HUE_CHOICES) {
    assert.equal(chosenHue(c.hue), c.hue, `${c.name} is a valid chosen hue`)
    assert.match(c.label, /^[A-ZÁÉÍÓÚÇ]/)
  }
})

// ---------- (e) the emblem reaches layout.json ----------

test('the emblem a person picks is saved in the layout hint and comes back on reopen', () => {
  const slot = { slotId: 's1', kind: 'shell', cwd: 'C:/x', emblem: 'b-cliente' } as unknown as SlotState
  // What dockview serializes into layout.json for the pane, and what the next launch reads before the daemon answers.
  const saved = JSON.parse(JSON.stringify({ slotId: slot.slotId, hint: hintOf(slot) })) as { hint: { emblem?: string } }
  assert.equal(saved.hint.emblem, 'b-cliente')
  assert.equal(emblemIdOf(undefined, saved), 'b-cliente')
})

test('setSlotIdentity schedules a save: a parameter-only change (the hint) alone never does (isPersonChange)', () => {
  const src = readFileSync(join(import.meta.dirname, '..', '..', 'app', 'renderer', 'main.ts'), 'utf8')
  const i = src.indexOf('function setSlotIdentity(')
  assert.ok(i >= 0)
  const body = src.slice(i, i + src.slice(i).search(/\r?\n\}\r?\n/))
  assert.match(body, /scheduleSave\(\)/)
})
