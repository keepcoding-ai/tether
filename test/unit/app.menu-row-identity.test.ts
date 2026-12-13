// The mark on a menu row about an agent ("Ir para ‹agente›", ContextMenuRow.agent): its letter is the initial of the name the
// row's label says. The name is the slot's own (slotTitle), whether or not the agent has a tab: an agent with no tab (a session
// "Sem guia") has no panel title to read, and falling back to the slot id drew the id's first character as if it were the initial.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { menuRowIdentity } from '../../app/renderer/agent-identity-rules.ts'
import { slotTitle } from '../../app/shared/agent-info.ts'

const root = join(import.meta.dirname, '..', '..')
const slot = { slotId: 'f3a9c2d1-0000-4000-8000-000000000001', kind: 'claude', cwd: 'C:/work/zeta' }

describe('menuRowIdentity', () => {
  test('the letter is the initial of the slot name (its own name, else its title, else its folder)', () => {
    const letter = (s: Parameters<typeof menuRowIdentity>[0]): string => { const m = menuRowIdentity(s).mark; return m.type === 'letter' ? m.letter : '' }
    assert.equal(letter({ ...slot, name: 'revisora' }), 'R')
    assert.equal(letter({ ...slot, title: 'Atrium' }), 'A')
    assert.equal(letter({ ...slot, name: 'revisora', title: 'Atrium' }), 'R')
    assert.equal(letter(slot), 'Z')
  })

  test('it is the name the row\'s label is built from, and never the slot id', () => {
    const s = { ...slot, name: 'Marta' }
    assert.equal(menuRowIdentity(s).name, slotTitle(s))
    assert.notEqual((menuRowIdentity(s).mark as { letter: string }).letter, 'F')
  })

  test('the slot id seeds the colour only; an emblem wins over the letter', () => {
    const emblem = { name: 'Revisor', icon: 'eye', color: 'teal' } as never
    assert.equal(menuRowIdentity({ ...slot, name: 'Marta' }, emblem).mark.type, 'emblem')
    assert.equal(menuRowIdentity({ ...slot, name: 'Marta' }).mark.type, 'letter')
  })
})

describe('main.ts draws the row mark from the slot', () => {
  const main = readFileSync(join(root, 'app', 'renderer', 'main.ts'), 'utf8').replace(/\r\n/g, '\n')
  test('the mark of a row about an agent does not read the pane\'s tab title, and has no fallback to the slot id', () => {
    const from = main.indexOf('function fromExtMenu')
    const body = main.slice(from, main.indexOf('\n}\n', from))
    assert.ok(from > 0)
    assert.equal(/api\.title/.test(body), false)
    assert.equal(/leadOf\(agent,/.test(body), false)
    assert.match(body, /leadOf\(agent\)/)
  })
  test('leadOf names the mark through menuRowIdentity', () => {
    const from = main.indexOf('function leadOf')
    const body = main.slice(from, main.indexOf('\n}\n', from))
    assert.ok(from > 0)
    assert.match(body, /menuRowIdentity\(/)
  })
})
