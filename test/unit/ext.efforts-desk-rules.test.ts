import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activityRows, type ActivityItem } from '../../extensions/efforts/renderer/activity-rules.ts'
import { DESK_GONE_TEXT, NEW_DESK_TEXT, NEW_DESK_VALUE, deskOptions, isUnknownDeskRefusal, newDeskName, deskView, isDeskEntry, lastOfDesk } from '../../extensions/efforts/renderer/desk-rules.ts'

const live = new Map([['d1', 'Casa']])

test('deskView: no desk, a live name, gone, and the daemon words while the live list is empty', () => {
  assert.equal(deskView({}, live), undefined)
  assert.deepEqual(deskView({ desk: 'd1', deskName: 'Velho' }, live), { text: 'Casa', gone: false, id: 'd1' })
  assert.deepEqual(deskView({ desk: 'd2' }, live), { text: DESK_GONE_TEXT, gone: true, id: 'd2' })
  assert.deepEqual(deskView({ desk: 'd2', deskName: 'Obra' }, live), { text: DESK_GONE_TEXT, gone: true, id: 'd2' }, 'the live list wins over an older read')
  assert.deepEqual(deskView({ desk: 'd2', deskName: 'Obra' }, new Map()), { text: 'Obra', gone: false, id: 'd2' })
  assert.deepEqual(deskView({ desk: 'd2', deskGone: true }, new Map()), { text: DESK_GONE_TEXT, gone: true, id: 'd2' })
  assert.deepEqual(deskView({ desk: 'd2' }, new Map()), { text: 'd2', gone: false, id: 'd2' })
})

test('deskOptions: "Sem mesa" first, then the desks that exist', () => {
  assert.deepEqual(deskOptions([{ id: 'a', name: 'A' }]), [{ value: '', text: 'Sem mesa' }, { value: 'a', text: 'A' }])
})

test('deskOptions: "Nova mesa para esta frente" comes last, only when the host can make a desk', () => {
  const known = [{ id: 'a', name: 'A' }]
  assert.deepEqual(deskOptions(known, true).at(-1), { value: NEW_DESK_VALUE, text: NEW_DESK_TEXT })
  assert.equal(NEW_DESK_TEXT, 'Nova mesa para esta frente')
  assert.equal(deskOptions(known, true).length, 3)
  assert.equal(deskOptions(known, false).some(o => o.value === NEW_DESK_VALUE), false)
  assert.equal(known.some(d => d.id === NEW_DESK_VALUE), false)
})

test('newDeskName: the effort title, trimmed, or its id when empty', () => {
  assert.equal(newDeskName({ id: 'e1', title: '  Levantar a planta ' }), 'Levantar a planta')
  assert.equal(newDeskName({ id: 'e1', title: '   ' }), 'e1')
  assert.equal(newDeskName({ id: 'e1' }), 'e1')
})

test('isUnknownDeskRefusal: only the daemon not knowing the desk is worth another try', () => {
  assert.equal(isUnknownDeskRefusal('nenhuma mesa tem o id ou o nome "x". Mesas: A (a)'), true)
  assert.equal(isUnknownDeskRefusal('mais de uma mesa se chama "A": use o id'), false)
})

test('lastOfDesk: the effort touched last on that desk', () => {
  const list = [{ desk: 'a', updated: '2026-11-01T10:00:00Z', n: 1 }, { desk: 'a', updated: '2026-11-02T10:00:00Z', n: 2 }, { desk: 'b', updated: '2026-11-03T10:00:00Z', n: 3 }]
  assert.equal(lastOfDesk(list, 'a')?.n, 2)
  assert.equal(lastOfDesk(list, 'z'), undefined)
})

const item = (n: number, o: Partial<ActivityItem>): ActivityItem => ({ n, at: '2026-11-29T10:00:00Z', by: 'user', byName: 'tether', kind: 'note', text: '', ...o })

test('a desk-owner change is recognised by its field, whatever its text', () => {
  const e = item(1, { kind: 'change', field: 'desk-owner', from: 'ana', to: 'bia', text: 'qualquer coisa' })
  assert.equal(isDeskEntry(e), true)
  assert.equal(isDeskEntry({ ...e, field: 'status' }), false)
  assert.deepEqual(activityRows([e], 'changes').map(r => [r.n, r.text, r.desk]), [[1, 'qualquer coisa', true]])
  assert.deepEqual(activityRows([e], 'notes'), [])
})

test('legacy: the daemon words on a desk are changes: kept by "Mudanças", out of "Anotações"', () => {
  const desk = item(1, { text: 'a mesa Obra passou de ana para bia (pela frente)' })
  const plain = item(2, { byName: 'ana', by: 's1', text: 'a mesa ficou boa' })
  const change = item(3, { kind: 'change', field: 'status', to: 'doing', by: 's1', byName: 'ana' })
  assert.equal(isDeskEntry(desk), true)
  assert.equal(isDeskEntry(plain), false)
  const rows = (f: 'all' | 'changes' | 'notes'): number[] => activityRows([desk, plain, change], f).map(r => r.n)
  assert.deepEqual(rows('changes'), [3, 1])
  assert.deepEqual(rows('notes'), [2])
  assert.deepEqual(rows('all'), [3, 2, 1])
  assert.equal(activityRows([desk], 'all')[0]!.desk, true)
})
