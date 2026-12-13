// One draft per channel shared by every live view (extensions/channels/renderer/draft-store.ts: createDraftRegistry).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDraftRegistry, draftKey, type BoxDraft, type DraftStorage, type DraftView } from '../../extensions/channels/renderer/draft-store.ts'

function rig() {
  const store = new Map<string, string>()
  let writes = 0
  const storage: DraftStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => { writes++; store.set(k, v) }, removeItem: k => { writes++; store.delete(k) } }
  const timers: Array<() => void> = []
  const reg = createDraftRegistry({ storage: () => storage, setTimer: fn => timers.push(fn) - 1, clearTimer: t => { timers[t as number] = () => {} } })
  const view = (focused = false) => {
    const v = { text: '', painted: 0, focused, view: undefined as unknown as DraftView }
    v.view = { read: (): BoxDraft => ({ text: v.text }), paint: d => { v.text = d.text; v.painted++ }, focused: () => v.focused }
    return v
  }
  const fire = () => { for (const t of timers.splice(0)) t() }
  return { store, reg, view, fire, writes: () => writes }
}

test('two views: one leaves, the other keeps the text', () => {
  const r = rig()
  const a = r.view(true), b = r.view()
  const sa = r.reg.join('c1', a.view), sb = r.reg.join('c1', b.view)
  a.text = 'olá'; sa.changed()
  sa.leave()
  assert.equal(b.text, 'olá')
  b.text = 'olá mundo'; sb.changed(); r.fire()
  assert.equal(r.store.get(draftKey('c1')), JSON.stringify({ text: 'olá mundo' }))
  sb.leave()
  assert.equal(r.reg.size(), 0)
})

test('the unfocused view repaints; the focused one is left alone', () => {
  const r = rig()
  const a = r.view(true), b = r.view(false), c = r.view(true)
  const sa = r.reg.join('c1', a.view); r.reg.join('c1', b.view); r.reg.join('c1', c.view)
  a.text = 'x'; sa.changed()
  assert.equal(b.text, 'x'); assert.equal(b.painted, 1)
  assert.equal(c.painted, 0); assert.equal(a.painted, 0)
})

test('storage is written once per change burst, after the delay, by one saver', () => {
  const r = rig()
  const a = r.view(), b = r.view()
  const sa = r.reg.join('c1', a.view), sb = r.reg.join('c1', b.view)
  a.text = 'a'; sa.changed(); a.text = 'ab'; sa.changed(); b.text = 'abc'; sb.changed()
  assert.equal(r.writes(), 0)
  r.fire()
  assert.equal(r.writes(), 1)
  assert.equal(r.store.get(draftKey('c1')), JSON.stringify({ text: 'abc' }))
})

test('a view born later starts from the shared draft; a lone view starts from storage', () => {
  const r = rig()
  r.store.set(draftKey('c1'), JSON.stringify({ text: 'guardado' }))
  const a = r.view(), b = r.view()
  const sa = r.reg.join('c1', a.view)
  assert.equal(sa.initial?.text, 'guardado')
  a.text = 'novo'; sa.changed()
  assert.equal(r.reg.join('c1', b.view).initial?.text, 'novo')
  assert.equal(r.reg.join('c2', b.view).initial, undefined)
})

test('leaving writes what is pending and is idempotent', () => {
  const r = rig()
  const a = r.view(), s = r.reg.join('c1', a.view)
  a.text = 'pendente'; s.changed(); s.leave(); s.leave(); s.changed()
  assert.equal(r.writes(), 1)
  assert.equal(r.store.get(draftKey('c1')), JSON.stringify({ text: 'pendente' }))
})
