// The keyboard over the lines of an issue: ↑ ↓ Home End → ← between the lines on show, whoever drew them, and only when the line itself
// has the keyboard and nobody took the key before.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { doc, FNode, type Ev } from './issues-pane-rig.ts'
import { bindLineKeys } from '../../extensions/issues/renderer/line-keys.ts'

class LNode extends FNode {
  gone = false
  get offsetParent(): FNode | null { for (let e: FNode | undefined = this; e; e = e.parent) if (e.hidden || (e as LNode).gone) return null; return this.parent ?? null }
  click(): void { this.fire('click') }
}

/** Two sections: `a` with a1 (open, a passlist inside), a2 (folded), a3 (nothing inside); `b` folded; `c` with c1. */
function page() {
  const root = new LNode('div')
  const clicked: string[] = []
  const at = new Map<string, LNode>()
  const line = (into: FNode, name: string, open?: boolean, up?: string): LNode => {
    const e = new LNode(open === undefined ? 'div' : 'button')
    e.dataset.line = ''
    if (open !== undefined) { e.dataset.foldItem = `i:${name}`; e.setAttribute('aria-expanded', String(open)) }
    if (up) e.dataset.up = up
    e.addEventListener('click', () => { clicked.push(name); e.setAttribute('aria-expanded', String(e.getAttribute('aria-expanded') !== 'true')) })
    into.append(e)
    at.set(name, e)
    return e
  }
  const section = (name: string, open: boolean): FNode => {
    const s = new LNode('section')
    s.dataset.sec = name
    root.append(s)
    line(s, name, open)
    const body = new LNode('div')
    body.hidden = !open
    s.append(body)
    return body
  }
  const a = section('a', true)
  line(a, 'a1', true)
  line(a, 'a1p', false, 'i:a1')
  line(a, 'a2', false)
  line(a, 'a3')
  line(section('b', false), 'b1', true)
  line(section('c', true), 'c1')
  const keys = bindLineKeys(root as never)
  const on = (): string | undefined => [...at].find(([, e]) => e === doc.activeElement)?.[0]
  const press = (key: string, more: object = {}): Ev => doc.activeElement.fire('keydown', { key, ...more })
  return { root, at, clicked, keys, on, press, go: (name: string) => { at.get(name)!.focus() } }
}

test('↑ ↓ Home End walk the lines on show, through the sections, and stop at the ends', () => {
  const p = page()
  p.go('a')
  const seen: (string | undefined)[] = []
  for (let i = 0; i < 8; i++) { assert.equal(p.press('ArrowDown').defaultPrevented, true); seen.push(p.on()) }
  assert.deepEqual(seen, ['a1', 'a1p', 'a2', 'a3', 'b', 'c', 'c1', 'c1'], 'what a folded section hides is passed over')
  p.press('ArrowUp'); p.press('ArrowUp'); p.press('ArrowUp')
  assert.equal(p.on(), 'a3')
  p.press('End'); assert.equal(p.on(), 'c1')
  p.press('Home'); assert.equal(p.on(), 'a')
  assert.deepEqual(p.at.get('a')!.scrolled.at(-1), { block: 'nearest' })
  assert.deepEqual(p.clicked, [], 'walking folds nothing')
})

test('→ opens a folded line, then goes to the next; ← folds an open one, then goes to what it hangs from', () => {
  const p = page()
  p.go('a2')
  p.press('ArrowRight')
  assert.deepEqual([p.clicked, p.on()], [['a2'], 'a2'])
  p.press('ArrowRight')
  assert.equal(p.on(), 'a3')
  p.press('ArrowRight')
  assert.equal(p.on(), 'a3', 'nothing inside: nothing happens')
  p.go('a2'); p.press('ArrowLeft')
  assert.deepEqual([p.clicked, p.on()], [['a2', 'a2'], 'a2'])
  p.press('ArrowLeft')
  assert.equal(p.on(), 'a', 'the head of its section')
  p.go('a1p'); p.press('ArrowLeft')
  assert.equal(p.on(), 'a1', 'the line it is part of')
  p.go('b'); p.press('ArrowLeft')
  assert.equal(p.on(), 'b', 'a folded head has nowhere above it')
})

test('Enter and Space are the button\'s; a field, a sign, a chord and a key already taken are not touched', () => {
  const p = page()
  p.go('a1')
  for (const k of ['Enter', ' ', 'Tab', 'x']) assert.equal(p.press(k).defaultPrevented, false, k)
  assert.equal(p.press('ArrowDown', { ctrlKey: true }).defaultPrevented, false)
  const field = new LNode('textarea')
  p.at.get('a1')!.append(field)
  field.focus()
  assert.equal(p.press('ArrowDown').defaultPrevented, false)
  assert.equal(doc.activeElement, field)
  p.go('a1')
  p.at.get('a1')!.addEventListener('keydown', (e) => { e.preventDefault() })
  p.press('ArrowDown')
  assert.equal(p.on(), 'a1', 'the plan walked its own rows')
  p.go('a2')
  p.keys.dispose()
  assert.equal(p.press('ArrowDown').defaultPrevented, false)
})
