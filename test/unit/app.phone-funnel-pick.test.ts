// Picking a desk in the phone's funnel (app/renderer/phone-funnel.ts, "Mover…" from afar): the tap wins over the close that comes
// before it, any other close answers undefined, only desks a pane can go to are offered, and the cuts of "Mesas" stay as they were.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type FakeElement, loadView, page } from './support/channel-dom.ts'

interface Desk { id: string; name: string; active: boolean; asleep: boolean; kind?: string; attention: number; busy: boolean }
interface Views {
  openDesksFunnel(host: unknown): void
  pickDeskInFunnel(host: unknown, o: { title: string; from: string }): Promise<string | undefined>
}

Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {} }) })
Object.assign(page, { querySelectorAll: () => [] })
const { openDesksFunnel, pickDeskInFunnel } = await loadView<Views>('app/renderer/phone-funnel.ts')
const store = new Map<string, string>()
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } } })
Object.assign(globalThis.window, { setTimeout, clearTimeout })
page.body.classList.add('nw')

const desk = (id: string, kind: string | undefined, more: Partial<Desk> = {}): Desk => ({ id, name: `Mesa ${id}`, active: false, asleep: false, attention: 0, busy: false, ...(kind ? { kind } : {}), ...more })
const went: string[] = []
let watching = 0
const host = {
  desks: () => [desk('a', 'mine', { active: true }), desk('b', 'mine'), desk('c', 'agent'), desk('z', 'mine', { asleep: true }), desk('web', 'browser'), desk('regency', undefined), desk('drawer', 'drawer')],
  visitedDesks: () => ['a', 'c'],
  goToDesk: (id: string) => { went.push(id) },
  deskMenu: () => { throw new Error('no menu while picking') },
  createDesk: () => {},
  watch: () => { watching++; return { dispose: () => { watching-- } } },
}
const pick = (): Promise<string | undefined> => pickDeskInFunnel(host, { title: 'Mover x para', from: 'a' })

/** The view in front: one that closed is still drawn while the drawer goes down. */
const view = (): FakeElement => page.body.querySelectorAll('.dwr-view').at(-1)!
const keys = (prefix: string): string[] => view().querySelectorAll('button').map(b => b.dataset.key ?? '').filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length))
const at = (key: string): FakeElement => {
  const b = view().querySelectorAll('button').find(e => e.dataset.key === key)
  assert.ok(b, `no button ${key}`)
  return b
}
const shade = (): void => { page.body.querySelector('.dwr-shade')!.click() }

test('a tap answers the desk, though the drawer closes first; it goes nowhere by itself', async () => {
  const picked = pick()
  at('row:c').click()
  assert.equal(await picked, 'c')
  assert.deepEqual(went, [])
  assert.equal(watching, 0)
})

test('closing it, or opening something else in its place, answers undefined; a tap on the way down is late', async () => {
  const closed = pick()
  const row = at('row:b')
  shade()
  row.click()
  assert.equal(await closed, undefined)

  const replaced = pick()
  openDesksFunnel(host)
  assert.equal(await replaced, undefined)
  shade()
  assert.equal(watching, 0)
})

test('it offers the desks of the row but the one it leaves, with no new desk and no menu', async () => {
  const picked = pick()
  assert.equal(view().querySelector('.dwr-head')!.textContent, 'Mover x para')
  assert.deepEqual(keys('row:'), ['c', 'b'])
  assert.deepEqual(keys('block:kind:'), ['mine', 'agent'])
  assert.deepEqual(keys('add'), [])
  at('row:b').fire('contextmenu')
  const field = view().querySelector('input')!
  field.value = 'mesa'
  field.fire('input')
  assert.deepEqual(keys('row:').sort(), ['b', 'c', 'z'], 'the search reaches the sleeping one')
  field.value = ''
  field.fire('input')
  at('block:state:sleep').click()
  assert.deepEqual(keys('row:'), ['z'])
  at('row:z').click()
  assert.equal(await picked, 'z')
})

test('its cuts start empty each time and leave those of "Mesas" alone; the pinned blocks are the same', async () => {
  openDesksFunnel(host)
  at('block:kind:agent').fire('contextmenu')
  at('block:kind:mine').click()
  shade()

  let picked = pick()
  assert.deepEqual(keys('chip:'), [])
  assert.deepEqual(keys('block:kind:'), ['agent', 'mine'], 'pinned in "Mesas"')
  at('block:state:sleep').click()
  assert.deepEqual(keys('chip:'), ['state'])
  shade()
  await picked

  picked = pick()
  assert.deepEqual(keys('chip:'), [])
  shade()
  await picked

  openDesksFunnel(host)
  assert.deepEqual(keys('chip:'), ['kind'])
  shade()
})

test('in a wide window it answers undefined and opens nothing', async () => {
  page.body.classList.remove('nw')
  try { assert.equal(await pick(), undefined) } finally { page.body.classList.add('nw') }
  assert.equal(watching, 0)
})
