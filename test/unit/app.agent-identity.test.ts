import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerAgentUi } from '../../app/renderer/agent-ui.ts'
import { identityLabel, identityOf, letterOf, whoIs } from '../../app/renderer/agent-identity-rules.ts'
import { identityMark, markOf } from '../../app/renderer/agent-identity.ts'
import { PERSON_SEAT } from '../../src/daemon/users/identity.ts'
import { FakeElement, page } from './support/channel-dom.ts'
import { agentHue } from '../../app/shared/agent-color.ts'

Object.assign(globalThis, { document: page })
Object.assign(page, { createElementNS: (_ns: string, tag: string) => new FakeElement(tag) })

registerAgentUi({ name: 'soul-identity', label: 'Soul', icon: 'soul-mark', keywords: [], argsPlaceholder: '' })

const emblem = { name: 'Revisor', color: 'teal' as const, icon: 'eye' }

test('an agent with an emblem: engine and emblem, no letter', () => {
  const id = identityOf({ kind: 'soul-identity', name: 'conferente', seed: 's1', emblem })
  assert.deepEqual(id.engine, { icon: 'soul-mark', label: 'Soul' })
  assert.deepEqual(id.mark, { type: 'emblem', emblem })
  assert.equal(identityLabel(id), 'Soul, emblema Revisor: conferente')
})

test('an agent with no emblem: engine and the letter in the emblem\'s place, hue from the slot id', () => {
  const id = identityOf({ kind: 'soul-identity', name: 'bancada', seed: 's2' })
  assert.deepEqual(id.mark, { type: 'letter', letter: 'B', hue: agentHue('s2') })
  assert.equal(identityLabel(id), 'Soul: bancada')
})

test('a shell follows the same rule with the terminal\'s icon', () => {
  const id = identityOf({ kind: 'shell', name: 'pwsh', seed: 'sh1' })
  assert.deepEqual(id.engine, { icon: 'terminal-window', label: 'Shell' })
  assert.equal(id.mark.type, 'letter')
  assert.equal(identityOf({ kind: 'shell', name: 'pwsh', seed: 'sh1', emblem }).mark.type, 'emblem')
})

test('an unknown engine keeps its own name and the terminal\'s icon; the letter takes a whole code point', () => {
  assert.deepEqual(identityOf({ kind: 'ghost', name: 'x', seed: 'g' }).engine, { icon: 'terminal-window', label: 'ghost' })
  assert.equal(letterOf('😀 festa'), '😀')
  assert.equal(letterOf('   '), '?')
})

test('who is who: the declared type; without one, a being is a soul, the person is human and the rest are agents', () => {
  assert.equal(whoIs(PERSON_SEAT), 'human')
  assert.equal(whoIs('being-ana'), 'soul')
  assert.equal(whoIs('being-ana', 'agent'), 'agent')
  assert.equal(whoIs('s1'), 'agent')
  assert.equal(identityOf({ kind: 'soul-identity', name: 'guia', seed: 's1' }).type, 'agent', 'a pane of the soul CLI is an agent')
})

test('a soul is read by its name, with no engine', () => {
  assert.equal(identityLabel(identityOf({ kind: 'soul-identity', name: 'Ana', seed: 'being-ana', emblem })), 'Ana')
})

test('drawn: an agent has its engine and a square; a soul and the person only a circle, which keeps the crown and the badge', () => {
  const drawn = (seed: string) => identityMark(identityOf({ kind: 'soul-identity', name: 'Ana', seed }), { compact: true }) as unknown as FakeElement
  const classes = (el: FakeElement): string[] => el.children.map((c) => c.className)
  assert.deepEqual(classes(drawn('s1')), ['aid-mark', 'aid-eng'])
  assert.deepEqual(classes(drawn('being-ana')), ['aid-mark aid-round'])
  assert.deepEqual(classes(drawn('being-ana').children[0]!), ['aid-letter aid-round'])
  assert.deepEqual(classes(drawn(PERSON_SEAT).children[0]!), ['aid-person aid-round'])
  const badge = { kind: 'state', tip: 'livre', tone: 'dim', state: 'idle' } as const
  const mark = markOf(identityOf({ kind: '', name: 'Ana', seed: 'being-ana' }), { crown: true, badge }) as unknown as FakeElement
  assert.equal(mark.className, 'aid-mark aid-round crown')
  assert.deepEqual(classes(mark), ['aid-letter aid-round', 'aid-badge'])
})
