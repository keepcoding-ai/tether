// A menu row with a control in it (app/renderer/menu-control.ts), the base's inline item: a switch or a segmented choice that
// applies its value at once and never closes the menu (no click reaches it), reads the value from its owner (one source),
// and takes Space/Enter (flip a switch) and ←/→ (move a choice) from the focused row, leaving Up/Down to the menu.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bindMenuControl, choiceStep, controlKeyValue, controlValueText, stepControl, type MenuChoice, type MenuSwitch } from '../../app/renderer/menu-control.ts'

type Listener = (ev: FakeEvent) => void
interface FakeEvent { key: string; ctrlKey?: boolean; stopped: boolean; prevented: boolean; stopPropagation(): void; preventDefault(): void }
const event = (init: Partial<FakeEvent> = {}): FakeEvent => {
  const ev: FakeEvent = { key: '', stopped: false, prevented: false, ...init, stopPropagation() { ev.stopped = true }, preventDefault() { ev.prevented = true } }
  return ev
}

/** The little of the DOM the control uses; a click bubbles to the parent unless stopped (the menu listens on the row's parent). */
class El {
  className = ''
  textContent = ''
  type = ''
  tabIndex = 0
  parent: El | null = null
  readonly children: El[] = []
  readonly dataset: Record<string, string> = {}
  readonly attrs: Record<string, string> = {}
  private readonly on = new Map<string, Listener[]>()
  readonly tag: string
  constructor(tag: string) { this.tag = tag }
  setAttribute(k: string, v: string): void { this.attrs[k] = String(v) }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null }
  append(...nodes: El[]): void { for (const n of nodes) { n.parent = this; this.children.push(n) } }
  addEventListener(type: string, fn: Listener): void { this.on.set(type, [...(this.on.get(type) ?? []), fn]) }
  dispatch(type: string, ev: FakeEvent): FakeEvent {
    for (const fn of this.on.get(type) ?? []) fn(ev)
    if (!ev.stopped && this.parent) this.parent.dispatch(type, ev)
    return ev
  }
  click(): FakeEvent { return this.dispatch('click', event()) }
  all(): El[] { return this.children.flatMap(c => [c, ...c.all()]) }
}
const doc = { createElement: (tag: string) => new El(tag) } as unknown as Pick<Document, 'createElement'>

/** A menu (the parent that would close on a click reaching it) with one row bound to `c`. */
function rig<C extends MenuSwitch | MenuChoice>(c: C) {
  const menu = new El('ul')
  let menuClicks = 0
  menu.addEventListener('click', () => { menuClicks++ })
  const row = new El('li')
  row.setAttribute('role', 'menuitem')
  menu.append(row)
  const view = bindMenuControl(row as unknown as HTMLElement, c, 'Rótulo', doc)
  row.append(view.element as unknown as El)
  const buttons = (): El[] => (view.element as unknown as El).all().filter(e => e.tag === 'button')
  return { menu, row, view, buttons, menuClicks: () => menuClicks }
}

/** An owner holding the value (the one source), counting the writes. */
function owned<T>(start: T) {
  const box = { value: start, writes: [] as T[] }
  return { box, get: () => box.value, set: (v: T) => { box.value = v; box.writes.push(v) } }
}

const WIDTHS = [{ value: 'narrow', label: 'Estreita' }, { value: 'medium', label: 'Média' }, { value: 'wide', label: 'Larga' }, { value: 'full', label: 'Inteira' }]

test('a switch row: a click on the row or on the switch flips the value at once, and the menu never sees the click', () => {
  const o = owned(true)
  const r = rig({ kind: 'switch', get: o.get, set: o.set })
  assert.equal(r.row.getAttribute('role'), 'menuitemcheckbox')
  assert.equal(r.row.getAttribute('aria-checked'), 'true')
  r.row.click()
  assert.deepEqual(o.box.writes, [false])
  assert.equal(r.row.getAttribute('aria-checked'), 'false')
  assert.equal(r.buttons()[0]!.getAttribute('aria-checked'), 'false')
  r.buttons()[0]!.click()
  assert.deepEqual(o.box.writes, [false, true])
  assert.equal(r.buttons()[0]!.getAttribute('aria-checked'), 'true')
  assert.equal(r.menuClicks(), 0, 'the menu stays open: no click reached it')
})

test('a choice row: a click on an option picks it; a click on the row goes to the next option; the menu stays open', () => {
  const o = owned('medium')
  const r = rig({ kind: 'choice', options: WIDTHS, get: o.get, set: o.set })
  const opt = (v: string): El => r.buttons().find(b => b.dataset.value === v)!
  assert.deepEqual(r.buttons().map(b => b.textContent), ['Estreita', 'Média', 'Larga', 'Inteira'])
  assert.equal(opt('medium').getAttribute('aria-checked'), 'true')
  assert.equal(r.row.getAttribute('aria-label'), 'Rótulo: Média')
  opt('full').click()
  assert.equal(o.box.value, 'full')
  assert.equal(opt('full').getAttribute('aria-checked'), 'true')
  assert.equal(opt('medium').getAttribute('aria-checked'), 'false')
  r.row.click()
  assert.equal(o.box.value, 'narrow', 'the next option goes round at the end')
  assert.equal(r.row.getAttribute('aria-label'), 'Rótulo: Estreita')
  assert.equal(r.menuClicks(), 0)
})

test('the buttons take no focus: the keyboard stays on the row', () => {
  const r = rig({ kind: 'choice', options: WIDTHS, ...owned('wide') })
  for (const b of r.buttons()) {
    assert.equal(b.tabIndex, -1)
    assert.equal(b.dispatch('mousedown', event()).prevented, true)
  }
})

test('keys on a switch row: Space and Enter flip it; arrows and other keys are the menu\'s', () => {
  const o = owned(false)
  const r = rig({ kind: 'switch', get: o.get, set: o.set })
  const space = event({ key: ' ' })
  assert.equal(r.view.handleKey(space), true)
  assert.equal(space.prevented && space.stopped, true, 'the menu does not act on it (no pick, no close)')
  assert.equal(o.box.value, true)
  assert.equal(r.view.handleKey(event({ key: 'Enter' })), true)
  assert.equal(o.box.value, false)
  for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Escape', 'Tab', 'a']) assert.equal(r.view.handleKey(event({ key })), false, key)
  assert.equal(r.view.handleKey(event({ key: ' ', ctrlKey: true })), false, 'a chord is not the control\'s')
  assert.deepEqual(o.box.writes, [true, false])
})

test('keys on a choice row: ←/→ move to the option beside, going round; Up/Down stay with the menu', () => {
  const o = owned('medium')
  const r = rig({ kind: 'choice', options: WIDTHS, get: o.get, set: o.set })
  assert.equal(r.view.handleKey(event({ key: 'ArrowRight' })), true)
  assert.equal(o.box.value, 'wide')
  r.view.handleKey(event({ key: 'ArrowRight' }))
  r.view.handleKey(event({ key: 'ArrowRight' }))
  assert.equal(o.box.value, 'narrow', 'past the last it goes round to the first')
  r.view.handleKey(event({ key: 'ArrowLeft' }))
  assert.equal(o.box.value, 'full', 'before the first it goes round to the last')
  assert.equal(r.view.handleKey(event({ key: 'ArrowDown' })), false)
  assert.equal(r.view.handleKey(event({ key: 'ArrowUp' })), false)
  assert.equal(r.buttons().find(b => b.dataset.value === 'full')!.getAttribute('aria-checked'), 'true')
})

test('a disabled row takes no click and no key', () => {
  const o = owned(true)
  const r = rig({ kind: 'switch', get: o.get, set: o.set })
  r.row.setAttribute('aria-disabled', 'true')
  r.row.click()
  assert.equal(r.view.handleKey(event({ key: ' ' })), false)
  assert.deepEqual(o.box.writes, [])
})

test('one source: a value changed by its owner elsewhere shows on the next sync', () => {
  const o = owned('medium')
  const r = rig({ kind: 'choice', options: WIDTHS, get: o.get, set: o.set })
  o.box.value = 'wide' // the "Nesta guia" box, a command…
  r.view.sync()
  assert.equal(r.buttons().find(b => b.dataset.value === 'wide')!.getAttribute('aria-checked'), 'true')
  assert.equal(r.row.dataset.value, 'wide')
})

test('the pure steps: what a pin does (flip, next), the value said for a person, the key\'s value', () => {
  const s = owned(true)
  const sw: MenuSwitch = { kind: 'switch', get: s.get, set: s.set }
  stepControl(sw)
  assert.equal(s.box.value, false)
  assert.equal(controlValueText(sw), 'desligado')
  const c = owned('full')
  const ch: MenuChoice = { kind: 'choice', options: WIDTHS, get: c.get, set: c.set }
  assert.equal(choiceStep(ch, 1), 'narrow')
  assert.equal(choiceStep(ch, -1), 'wide')
  stepControl(ch)
  assert.equal(c.box.value, 'narrow')
  assert.equal(controlValueText(ch), 'Estreita')
  assert.equal(controlKeyValue(ch, 'Escape'), undefined)
  c.box.value = 'unknown'
  assert.equal(choiceStep(ch, 1), 'narrow', 'an unknown value starts from the first')
})
