// The rules of the label menu and editor (app/renderer/label-menu-rules.ts).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createOrReuse, deleteQuestion, iconChoices, LABEL_ICON_CHOICES, nameTaken, wearerCount } from '../../app/renderer/label-menu-rules.ts'
import { EMBLEM_ICONS } from '../../app/renderer/emblem-icons.ts'
import type { Label } from '../../app/shared/label-rules.ts'

const CATALOG: Label[] = [{ id: 'a', name: 'Revisão', color: 'purple', icon: 'eye' }, { id: 'b', name: 'urgente', color: 'red', icon: 'fire' }]

describe('label menu rules', () => {
  test('every offered icon is in the icon library', () => {
    const known = new Set(EMBLEM_ICONS.map(i => i.n))
    assert.deepEqual(LABEL_ICON_CHOICES.filter(n => !known.has(n)), [])
  })
  test('a label\'s own icon leads the grid only when it is not a choice', () => {
    assert.deepEqual(iconChoices('fire'), [...LABEL_ICON_CHOICES])
    assert.equal(iconChoices('tag')[0], 'tag')
    assert.equal(iconChoices('tag').length, LABEL_ICON_CHOICES.length + 1)
  })
  test('wearers are counted per pane', () => {
    assert.equal(wearerCount([['a'], ['a', 'b'], []], 'a'), 2)
    assert.equal(wearerCount([], 'a'), 0)
  })
  test('the delete question says how many panes wear the label', () => {
    assert.equal(deleteQuestion('cliente', 2), 'Excluir "cliente"? Está em 2 guias, que ficam sem ela.')
    assert.equal(deleteQuestion('cliente', 1), 'Excluir "cliente"? Está em 1 guia, que fica sem ela.')
    assert.equal(deleteQuestion('cliente', 0), 'Excluir "cliente"? Não está em nenhuma guia.')
  })
  test('a name is taken without case, except by the label being edited', () => {
    assert.equal(nameTaken(CATALOG, 'revisão'), true)
    assert.equal(nameTaken(CATALOG, 'REVISÃO', 'a'), false)
    assert.equal(nameTaken(CATALOG, 'outra'), false)
  })
  test('creating an existing name reuses its label', () => {
    const made = createOrReuse(CATALOG, { name: ' URGENTE ', color: 'blue', icon: 'tag' })
    assert.equal(made?.label.id, 'b')
    assert.equal(made?.catalog.length, 2)
    assert.equal(createOrReuse(CATALOG, { name: 'nova', color: 'blue', icon: 'tag' }, 1)?.catalog.length, 3)
    assert.equal(createOrReuse(CATALOG, { name: '  ', color: 'blue', icon: 'tag' }), undefined)
  })
})
