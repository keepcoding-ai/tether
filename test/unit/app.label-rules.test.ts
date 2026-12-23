import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addPaneLabel, createLabel, deleteLabel, editLabel, labelIdsOf, labelParam, LABEL_NAME_MAX, readLabels, removePaneLabel, shownLabels, type Label, relabel } from '../../app/shared/label-rules.ts'

const known = (n: string): boolean => n !== 'gone'
const a: Label = { id: 'l-a', name: 'Urgente', color: 'red', icon: 'bug' }
const b: Label = { id: 'l-b', name: 'Depois', color: 'blue', icon: 'clock' }

test('readLabels drops malformed entries and repairs the icon', () => {
  assert.deepEqual(readLabels(undefined, known), [])
  const raw = [a, { ...a, name: 'dup' }, { ...b, color: 'beige' }, { ...b, name: '  ' }, null, { ...b, icon: 'gone' }]
  assert.deepEqual(readLabels(raw, known), [a, { ...b, icon: 'tag' }])
})

test('create, edit and delete in the catalog', () => {
  const made = createLabel([a], { name: ` ${'x'.repeat(40)} `, color: 'lime', icon: 'eye' }, 1)!
  assert.equal(made.label.name.length, LABEL_NAME_MAX)
  assert.deepEqual(made.catalog, [a, made.label])
  assert.equal(createLabel([a], { name: ' ', color: 'lime', icon: 'eye' }), undefined)
  const again = createLabel(made.catalog, { name: 'y', color: 'lime', icon: 'eye' }, 1)!
  assert.notEqual(again.label.id, made.label.id)
  assert.deepEqual(editLabel([a, b], 'l-a', { name: 'Agora', color: 'pink' }), [{ ...a, name: 'Agora', color: 'pink' }, b])
  assert.deepEqual(editLabel([a], 'l-a', { name: ' ' }), [a])
  assert.deepEqual(deleteLabel([a, b], 'l-a'), [b])
})

test('pane ids: add once, remove, unknown ids are not shown', () => {
  assert.deepEqual(addPaneLabel(addPaneLabel([], 'l-a'), 'l-a'), ['l-a'])
  assert.deepEqual(removePaneLabel(['l-a', 'l-b'], 'l-a'), ['l-b'])
  assert.deepEqual(shownLabels([a, b], ['l-b', 'l-deleted', 'l-a']), [a, b])
})

test('a slot pane reads its slot, a pane with no slot its param', () => {
  assert.deepEqual(labelParam({ labels: ['l-a', 3, ''] }), ['l-a'])
  assert.deepEqual(labelIdsOf(undefined, { labels: ['l-b'] }), ['l-b'])
  assert.deepEqual(labelIdsOf({}, { labels: ['l-b'] }), [])
  assert.deepEqual(labelIdsOf({ labels: ['l-a'] }, undefined), ['l-a'])
})

test('relabel: by name without case, creating the unknown ones; removing an unknown name changes nothing', () => {
  const a = relabel([], [], { add: ['Bug'], remove: [], color: 'red', icon: 'bug' }, 1)
  assert.equal(a.created, true)
  assert.deepEqual(a.catalog.map(l => [l.name, l.color, l.icon]), [['Bug', 'red', 'bug']])
  const b = relabel(a.catalog, a.ids, { add: ['BUG', 'novo'], remove: ['nada'] }, 2)
  assert.equal(b.ids.length, 2)
  assert.equal(b.catalog[1]!.icon, 'tag')
  const c = relabel(b.catalog, b.ids, { add: [], remove: ['bug'] })
  assert.equal(c.created, false)
  assert.deepEqual(c.ids, [b.ids[1]])
})
