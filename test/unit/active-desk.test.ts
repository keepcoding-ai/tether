import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeDeskOf, activeDeskSender, ActiveDeskHub, parseActiveDesk, type ActiveDesk } from '../../app/shared/active-desk.ts'
import { hueHex, oklchHex, specialDeskColors } from '../../app/shared/palette.ts'

test('a work desk takes its hue in the dark scheme', () => {
  const d = activeDeskOf({ id: 'desk-1', name: 'Casa', color: 'blue' }, false)
  assert.deepEqual(d, { id: 'desk-1', name: 'Casa', color: 'blue', special: false, hex: hueHex('blue', 'dark') })
})

test('a special desk is the light grey, with no colour', () => {
  const d = activeDeskOf({ id: 'drawer.a', name: 'Gaveta', color: 'blue' }, true)
  assert.equal(d.color, null)
  assert.equal(d.special, true)
  assert.equal(d.hex, oklchHex(specialDeskColors('dark').fill))
})

test('an unknown hue falls back to the grey without claiming to be special', () => {
  const d = activeDeskOf({ id: 'x', name: 'X', color: 'chartreuse' }, false)
  assert.deepEqual([d.color, d.special, d.hex], [null, false, oklchHex(specialDeskColors('dark').fill)])
})

test('the sender sends only when the value changes', () => {
  const sent: ActiveDesk[] = []
  const push = activeDeskSender(d => sent.push(d))
  const a = activeDeskOf({ id: 'a', name: 'A', color: 'red' }, false)
  push(a); push({ ...a }); push(undefined)
  push(activeDeskOf({ id: 'a', name: 'A2', color: 'red' }, false))
  push(activeDeskOf({ id: 'a', name: 'A2', color: 'green' }, false))
  push(a)
  assert.deepEqual(sent.map(d => `${d.name}/${d.color}`), ['A/red', 'A2/red', 'A2/green', 'A/red'])
})

test('parseActiveDesk accepts a good value and refuses junk', () => {
  const a = activeDeskOf({ id: 'a', name: 'A', color: 'red' }, false)
  assert.deepEqual(parseActiveDesk(a), a)
  for (const bad of [null, 'x', {}, { ...a, hex: 'red' }, { ...a, id: '' }, { ...a, special: 'no' }, { ...a, color: 3 }]) assert.equal(parseActiveDesk(bad), undefined)
})

test('the hub notifies on change only, and a bad listener hurts nobody', async () => {
  const logs: string[] = []
  const hub = new ActiveDeskHub(m => logs.push(m))
  const got: string[] = []
  hub.onDidChangeActive(() => { throw new Error('boom') })
  hub.onDidChangeActive(() => Promise.reject(new Error('late boom')))
  hub.onDidChangeActive(() => new Promise(() => {}))
  const off = hub.onDidChangeActive(d => { got.push(d!.name) })
  const a = activeDeskOf({ id: 'a', name: 'A', color: 'red' }, false)
  assert.equal(hub.active(), undefined)
  hub.set(a); hub.set({ ...a })
  assert.deepEqual(got, ['A'])
  assert.equal(hub.active(), a)
  off.dispose()
  hub.set(activeDeskOf({ id: 'b', name: 'B', color: 'red' }, false))
  assert.deepEqual(got, ['A'])
  await new Promise(r => setImmediate(r))
  assert.ok(logs.some(l => l.includes('boom')) && logs.some(l => l.includes('late boom')))
})
