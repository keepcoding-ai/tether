// Batch actions on the members' list (extensions/channels/renderer/batch-rules.ts): which actions a selection offers and how many
// members each affects, the owner blocking only "Retirar", the plan that undoes a batch, and the words of the notices.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  OWNER_BLOCKS_REMOVE, BATCH_ICON, NOTHING_MARKED, idleBatchActions, batchActions, clickGesture, keyGesture, openTip, zoneOf, doneText, failureText, membersHeading, removeBatchDialog, selectedLabel, undoPlan, type BatchMember,
} from '../../extensions/channels/renderer/batch-rules.ts'

const m = (id: string, o: Partial<BatchMember> = {}): BatchMember => ({ id, name: id.toUpperCase(), owner: false, muted: false, deafened: false, ...o })
const view = (sel: BatchMember[], canDeafen = true) => batchActions(sel, canDeafen).map(a => [a.act, a.count, a.ids.length])

test('nobody selected offers nothing', () => {
  assert.deepEqual(batchActions([], true), [])
})

test('a plain selection offers each act once, with no count', () => {
  assert.deepEqual(view([m('a'), m('b')]), [['deafen', null, 2], ['mute', null, 2], ['remove', null, 2]])
})

test('an all-deaf and all-muted selection offers only the inverses', () => {
  assert.deepEqual(view([m('a', { deafened: true, muted: true }), m('b', { deafened: true, muted: true })]), [['undeafen', null, 2], ['unmute', null, 2], ['remove', null, 2]])
})

test('a mixed selection splits each act with the count it affects ("Ensurdecer 1 · Chamar de volta 1 · Calar 2")', () => {
  const sel = [m('r'), m('i', { deafened: true })]
  assert.deepEqual(view(sel), [['deafen', 1, 1], ['undeafen', 1, 1], ['mute', null, 2], ['remove', null, 2]])
  const mixed = [m('a'), m('b', { muted: true }), m('c', { muted: true })]
  assert.deepEqual(view(mixed), [['deafen', null, 3], ['mute', 1, 1], ['unmute', 2, 2], ['remove', null, 3]])
})

test('each half lists exactly the members it affects', () => {
  const acts = batchActions([m('a'), m('b', { deafened: true }), m('c')], true)
  assert.deepEqual(acts.find(a => a.act === 'deafen')?.ids, ['a', 'c'])
  assert.deepEqual(acts.find(a => a.act === 'undeafen')?.ids, ['b'])
})

test('the owner in the batch blocks only Retirar, and says why', () => {
  const acts = batchActions([m('g', { owner: true }), m('k')], true)
  const rm = acts.find(a => a.act === 'remove')!
  assert.equal(rm.disabled, true)
  assert.equal(rm.why, OWNER_BLOCKS_REMOVE)
  assert.equal(rm.danger, true)
  assert.ok(acts.filter(a => a.act !== 'remove').every(a => !a.disabled))
  assert.equal(batchActions([m('k')], true).find(a => a.act === 'remove')?.disabled, undefined)
})

test('a host that cannot deafen (the remote) offers no Ensurdecer nor Chamar de volta', () => {
  assert.deepEqual(view([m('a'), m('b', { deafened: true })], false).map(r => r[0]), ['mute', 'remove'])
})

test('"Você" is not a member row, so it cannot be in a selection: the rules only know members', () => {
  // The pane gives the rules the rows of the answer (members); the moderator's row has no id there and no box that can be ticked.
  assert.ok(batchActions([m('a')], true).every(a => !a.ids.includes('moderator')))
})

test('the undo plan reverts each act on the members it did, and a removal comes back by join', () => {
  assert.deepEqual(undoPlan('deafen', ['a', 'b']), { kind: 'act', act: 'undeafen', ids: ['a', 'b'] })
  assert.deepEqual(undoPlan('undeafen', ['a']), { kind: 'act', act: 'deafen', ids: ['a'] })
  assert.deepEqual(undoPlan('mute', ['a']), { kind: 'act', act: 'unmute', ids: ['a'] })
  assert.deepEqual(undoPlan('unmute', ['a']), { kind: 'act', act: 'mute', ids: ['a'] })
  assert.deepEqual(undoPlan('remove', ['a', 'b']), { kind: 'join', ids: ['a', 'b'] })
})

test('the undo plan holds only who the act really changed (a copy, not the caller\'s list)', () => {
  const done = ['a']
  const plan = undoPlan('mute', done)
  done.push('x')
  assert.deepEqual(plan.ids, ['a'])
})

test('words: heading, count line and the done notice', () => {
  assert.equal(membersHeading(1), '1 membro')
  assert.equal(membersHeading(6), '6 membros')
  assert.equal(selectedLabel(0), 'Nenhum marcado')
  assert.equal(selectedLabel(1), '1 marcado')
  assert.equal(selectedLabel(3), '3 marcados')
  assert.equal(doneText('remove', ['Kai', 'Rivet']), '2 membros retirados do canal.')
  assert.equal(doneText('undeafen', ['Ink']), 'Ink chamado de volta.')
  assert.equal(doneText('mute', ['A', 'B']), '2 membros calados.')
})

test('the confirmation of Retirar names who leaves', () => {
  const d = removeBatchDialog(['Kai', 'Rivet'], 'geral')
  assert.match(d.title ?? '', /Retirar 2 membros de #geral/)
  assert.match(d.message ?? '', /Kai, Rivet/)
  assert.equal(d.choices[0]?.id, 'remove')
  assert.match(removeBatchDialog(['Kai'], 'geral').title ?? '', /Retirar Kai de #geral/)
})

test('a failure notice says which member, why and what to do', () => {
  const t = failureText('mute', [{ name: 'Proof', code: 'not-found' }], 1)
  assert.match(t, /Calar: 1 ok, 1 não/)
  assert.match(t, /Proof:/)
  assert.match(t, /Atualize a lista/)
  assert.match(failureText('remove', [{ name: 'A', code: 'x' }], 0), /Retirar não foi feito/)
  assert.match(failureText('deafen', [{ name: 'A', code: 'x' }], 0, 'desfazer'), /Desfazer ensurdecer/)
  assert.match(failureText('mute', [1, 2, 3, 4, 5].map(n => ({ name: `N${n}`, code: 'x' })), 0), /E mais 2/)
})

// ---------- the three click areas of the row ----------

test('zoneOf: the icon wins, then the identity, then the bar, else the blank', () => {
  assert.equal(zoneOf({ cli: true, identity: false, bar: false }), 'cli')
  assert.equal(zoneOf({ cli: false, identity: true, bar: false }), 'identity')
  assert.equal(zoneOf({ cli: false, identity: false, bar: true }), 'bar')
  assert.equal(zoneOf({ cli: false, identity: false, bar: false }), 'blank')
  assert.equal(zoneOf({ cli: true, identity: true, bar: true }), 'cli')
})

test('the click: the icon ticks, the identity opens, the blank and the bar do nothing', () => {
  assert.equal(clickGesture('cli', false), 'toggle')
  assert.equal(clickGesture('identity', false), 'open')
  assert.equal(clickGesture('blank', false), 'none')
  assert.equal(clickGesture('bar', false), 'none')
})

test('in the selection mode the whole row ticks; the bar still acts alone', () => {
  assert.equal(clickGesture('cli', false, true), 'toggle')
  assert.equal(clickGesture('identity', false, true), 'toggle')
  assert.equal(clickGesture('blank', false, true), 'toggle')
  assert.equal(clickGesture('bar', false, true), 'none')
})

test('with nothing marked the head keeps the same buttons, out of reach', () => {
  const idle = idleBatchActions(true)
  assert.deepEqual(idle.map(a => a.act), ['deafen', 'mute', 'remove'])
  assert.ok(idle.every(a => a.disabled && a.why === NOTHING_MARKED && a.ids.length === 0))
  assert.deepEqual(idleBatchActions(false).map(a => a.act), ['mute', 'remove'])
  for (const a of ['deafen', 'undeafen', 'mute', 'unmute', 'remove'] as const) assert.ok(BATCH_ICON[a])
})

test('"Você" never ticks (nor opens) by any zone', () => {
  for (const z of ['cli', 'identity', 'blank', 'bar'] as const) { assert.equal(clickGesture(z, true), 'none'); assert.equal(clickGesture(z, true, true), 'none') }
  for (const k of [' ', 'Enter']) assert.equal(keyGesture(k, true), 'none')
})

test('the keyboard on the row: Space ticks, Enter opens, other keys do nothing', () => {
  assert.equal(keyGesture(' ', false), 'toggle')
  assert.equal(keyGesture('Enter', false), 'open')
  assert.equal(keyGesture('a', false), 'none')
  assert.equal(keyGesture('Tab', false), 'none')
})

test('the tip of the identity names the agent', () => {
  assert.equal(openTip('Kai'), 'Abrir Kai')
})
