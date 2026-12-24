// The "Identidade" block (app/renderer/identity-menu-rules.ts): which rows a target has and where the block goes in a menu.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EMBLEM_LABEL, HUE_LABEL, IDENTITY_IDS, RENAME_LABEL, identityKinds, withIdentityBlock, type IdentityKind } from '../../app/renderer/identity-menu-rules.ts'

type Row = { id: string; label: string }
const SEP = 'sep' as const
type E = Row | typeof SEP
const row = (id: string, label: string): Row => ({ id, label })
const R = row(IDENTITY_IDS.rename, RENAME_LABEL)
const EM = row(IDENTITY_IDS.emblem, EMBLEM_LABEL)
const HU = row(IDENTITY_IDS.hue, HUE_LABEL)
const kindOf = (e: E): IdentityKind | undefined =>
  e === SEP ? undefined : (Object.keys(IDENTITY_IDS) as IdentityKind[]).find(k => IDENTITY_IDS[k] === e.id)
const text = (es: readonly E[]): string[] => es.map(e => (e === SEP ? '—' : e.label))

describe('identityKinds', () => {
  test('an agent: name, emblem, labels, colour, in that order', () => {
    assert.deepEqual(identityKinds({ canRename: true, hasEmblem: true, isSlot: true }), ['rename', 'emblem', 'labels', 'hue'])
  })
  test('a pane with no slot has no colour (it lives in the slot)', () => {
    assert.deepEqual(identityKinds({ canRename: true, hasEmblem: true, isSlot: false }), ['rename', 'emblem', 'labels'])
  })
  test('nothing to edit: an empty block', () => {
    assert.deepEqual(identityKinds({ canRename: false, hasEmblem: false, isSlot: false }), [])
  })
})

describe('withIdentityBlock', () => {
  const menu = (): E[] => [row('pane.new', 'Novo painel…'), SEP, R, row('pane.switch-profile', 'Trocar perfil…'), SEP, row('pane.close', 'Fechar painel…')]

  test('the whole block takes the place of the menu\'s rename row', () => {
    const own = row(IDENTITY_IDS.rename, 'Renomear… (do gerente)')
    assert.deepEqual(text(withIdentityBlock<E>(menu(), [own, EM, HU], SEP, kindOf)),
      ['Novo painel…', '—', 'Renomear… (do gerente)', EMBLEM_LABEL, HUE_LABEL, 'Trocar perfil…', '—', 'Fechar painel…'])
  })
  test('a block without a rename keeps the menu\'s and follows it', () => {
    const out = withIdentityBlock<E>(menu(), [EM, HU], SEP, kindOf)
    assert.deepEqual(text(out), ['Novo painel…', '—', RENAME_LABEL, EMBLEM_LABEL, HUE_LABEL, 'Trocar perfil…', '—', 'Fechar painel…'])
    assert.equal(out[2], R, 'the menu\'s own rename row (a pane type\'s rename) stays as it was')
  })
  test('no rename row: a group of its own before the last group', () => {
    assert.deepEqual(text(withIdentityBlock<E>([row('x', 'Recarregar'), SEP, row('pane.close', 'Fechar')], [EM], SEP, kindOf)),
      ['Recarregar', '—', EMBLEM_LABEL, '—', 'Fechar'])
    assert.deepEqual(text(withIdentityBlock<E>([row('x', 'Recarregar')], [EM], SEP, kindOf)), ['Recarregar', '—', EMBLEM_LABEL])
  })
  test('no rename row but a `before` row (the tab menu\'s peek): the block heads the identity rows there', () => {
    const rows: E[] = [row('x', 'Entregar'), SEP, row('tab.peek', 'Espiar'), row('pane.move', 'Mover…'), SEP, row('pane.close', 'Fechar')]
    const peek = (e: E): boolean => e !== SEP && e.id === 'tab.peek'
    assert.deepEqual(text(withIdentityBlock<E>(rows, [EM], SEP, kindOf, peek)), ['Entregar', '—', EMBLEM_LABEL, 'Espiar', 'Mover…', '—', 'Fechar'])
    // No such row: as before, a group of its own before the last group.
    assert.deepEqual(text(withIdentityBlock<E>([row('x', 'Recarregar'), SEP, row('pane.close', 'Fechar')], [EM], SEP, kindOf, peek)), ['Recarregar', '—', EMBLEM_LABEL, '—', 'Fechar'])
  })
  test('rows of the block already in the menu leave their old place: never doubled', () => {
    const out = withIdentityBlock<E>([R, SEP, EM, SEP, row('pane.close', 'Fechar')], [EM, HU], SEP, kindOf)
    assert.deepEqual(text(out), [RENAME_LABEL, EMBLEM_LABEL, HUE_LABEL, '—', 'Fechar'])
  })
  test('an empty block changes nothing', () => {
    assert.deepEqual(withIdentityBlock<E>(menu(), [], SEP, kindOf), menu())
  })
})
