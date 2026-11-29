// The rule of the "O que este aparelho pode" section (extensions/remote/renderer/scopes-rules.ts): what it lists, which
// switches are blocked and why, and the list a flipped switch sends to `device.scopes`.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { PAIR_SCOPES, scopeRows } from '../../extensions/remote/rules.ts'
import { scopeSection, scopesAfterFlip, SCOPES_TITLE } from '../../extensions/remote/renderer/scopes-rules.ts'

const row = (held: readonly string[] | undefined, can = held !== undefined) => ({ scopes: scopeRows(held), can: { end: false, revoke: true, scopes: can } })

describe('the scopes section of a device row', () => {
  test('no section without the permission to change them or without the list (an older daemon)', () => {
    assert.equal(scopeSection(row(undefined)), undefined)
    assert.equal(scopeSection(row([], false)), undefined)
    assert.equal(scopeSection({ scopes: [], can: { end: false, revoke: true, scopes: true } }), undefined)
  })

  test('every scope in order, on or off, with the count', () => {
    const s = scopeSection(row(PAIR_SCOPES))!
    assert.equal(s.title, SCOPES_TITLE)
    assert.equal(s.lines.length, PAIR_SCOPES.length)
    assert.ok(s.lines.every(l => l.on && !l.disabled && l.hint === undefined))
    assert.equal(s.summary, `${PAIR_SCOPES.length} de ${PAIR_SCOPES.length} ligadas`)
    assert.equal(scopeSection(row(['attention']))!.summary, `1 de ${PAIR_SCOPES.length} ligadas`)
  })

  test('a scope whose need is off is off, disabled and says what it depends on', () => {
    const held = PAIR_SCOPES.filter(s => s !== 'peek:browser')
    const line = (id: string) => scopeSection(row(held))!.lines.find(l => l.id === id)!
    assert.deepEqual([line('peek:browser:person').on, line('peek:browser:person').disabled], [false, true])
    assert.equal(line('peek:browser:person').hint, 'depende de: ver as guias do navegador dos agentes')
    assert.equal(line('peek:browser').disabled, false)
    const typing = scopeSection(row(PAIR_SCOPES.filter(s => s !== 'peek:terminal:read')))!.lines.find(l => l.id === 'peek:terminal:write')!
    assert.deepEqual([typing.on, typing.disabled, typing.hint], [false, true, 'depende de: ver os terminais'])
  })
})

describe('the list a flipped switch sends', () => {
  test('switching one off sends the others, in order', () => {
    const sent = scopesAfterFlip(row(PAIR_SCOPES), 'peek:browser:person')!
    assert.deepEqual(sent, PAIR_SCOPES.filter(s => s !== 'peek:browser:person'))
  })

  test('switching a mother off takes its dependents out of the list', () => {
    const sent = scopesAfterFlip(row(PAIR_SCOPES), 'peek:browser')!
    assert.ok(!sent.includes('peek:browser') && !sent.includes('peek:browser:person'))
    assert.ok(!scopesAfterFlip(row(PAIR_SCOPES), 'peek:terminal:read')!.includes('peek:terminal:write'))
  })

  test('switching one on adds it; a blocked or unknown one sends nothing', () => {
    assert.deepEqual(scopesAfterFlip(row(['attention']), 'channels'), ['attention', 'channels'])
    assert.equal(scopesAfterFlip(row(['attention']), 'peek:browser:person'), undefined, 'its mother is off')
    assert.equal(scopesAfterFlip(row(['attention']), 'nope'), undefined)
    assert.equal(scopesAfterFlip(row(undefined), 'attention'), undefined)
  })

  test('the mother back on, then the dependent can be switched on', () => {
    assert.deepEqual(scopesAfterFlip(row(['attention']), 'peek:browser'), ['attention', 'peek:browser'])
    assert.deepEqual(scopesAfterFlip(row(['attention', 'peek:browser']), 'peek:browser:person'), ['attention', 'peek:browser', 'peek:browser:person'])
  })
})
