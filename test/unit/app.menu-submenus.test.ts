// The ≡ menu's submenu geometry (app/renderer/menu-submenus.ts): placement beside the menu, the flip to the left when
// there is no room on the right, the viewport clamp, the safe triangle the pointer crosses toward a submenu, and the keys of
// a submenu inside a submenu.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { followPointer, inTriangle, placeSubmenu, safeTriangle, submenuKey } from '../../app/renderer/menu-submenus.ts'

const vp = { width: 1280, height: 800 }
const size = { width: 260, height: 200 }

describe('one lit row', () => {
  type Row = { name: string; row: boolean; typing?: boolean; focus(): void; closest(sel: string): Row | null; matches(): boolean }
  const page = globalThis as unknown as { document?: { activeElement: Row | null } }

  test('the focus goes with the pointer that moves, over the rows only; not in a drag, nor out of a field being typed in', () => {
    const before = page.document
    const doc = page.document = { activeElement: null as Row | null }
    try {
      const make = (name: string, row = true, typing = false): Row => {
        const li: Row = { name, row, typing, focus: () => { doc.activeElement = li }, matches: () => row, closest: sel => (sel === 'li' || li.typing === true ? li : null) }
        return li
      }
      const heard: Record<string, (ev: unknown) => void> = {}
      followPointer({ addEventListener: (type: string, f: (ev: unknown) => void) => { heard[type] = f }, contains: () => true } as unknown as HTMLElement)
      assert.deepEqual(Object.keys(heard), ['mousemove'], 'a menu drawn under a pointer at rest keeps the row the keyboard starts from')
      const move = (target: Row, buttons = 0): string | undefined => { heard.mousemove!({ target, buttons }); return doc.activeElement?.name }
      const first = make('first'), third = make('third'), heading = make('heading', false), field = make('field', true, true)
      first.focus()
      assert.equal(move(third), 'third')
      assert.equal(move(heading), 'third', 'a heading lights nothing')
      assert.equal(move(first, 1), 'third', 'a button is down')
      assert.equal(move(first), 'first')
      field.focus()
      assert.equal(move(third), 'field')
    } finally { if (before === undefined) delete page.document; else page.document = before }
  })

  test('the sheet lights the focused row alone', () => {
    const css = readFileSync(new URL('../../app/renderer/styles.css', import.meta.url), 'utf8')
    assert.match(css, /:is\(#ctx-menu, #app-menu\) li:focus \{ background: var\(--bg-hover-2\); \}/)
    assert.doesNotMatch(css, /:is\(#ctx-menu, #app-menu\) li:hover(?:,[^{]*)? \{ background: var\(/)
  })
})

describe('placeSubmenu', () => {
  test('opens to the right when there is room, overlapping the border by 2 px', () => {
    const p = placeSubmenu({ left: 100, top: 40, right: 400, bottom: 420 }, { left: 104, top: 100, right: 396, bottom: 128 }, size, vp)
    assert.equal(p.side, 'right')
    assert.equal(p.left, 398)
    assert.equal(p.top, 95)
  })

  test('flips to the left when the right has no room (the menu hugs the window edge)', () => {
    const p = placeSubmenu({ left: 960, top: 40, right: 1276, bottom: 420 }, { left: 964, top: 100, right: 1272, bottom: 128 }, size, vp)
    assert.equal(p.side, 'left')
    assert.equal(p.left, 960 + 2 - 260)
  })

  test('stays inside the viewport vertically', () => {
    const p = placeSubmenu({ left: 960, top: 40, right: 1276, bottom: 420 }, { left: 964, top: 700, right: 1272, bottom: 728 }, size, vp)
    assert.equal(p.top, 800 - 4 - 200)
    const q = placeSubmenu({ left: 960, top: 0, right: 1276, bottom: 420 }, { left: 964, top: 0, right: 1272, bottom: 28 }, size, vp)
    assert.equal(q.top, 4)
  })

  test('a narrow window picks the roomier side and never leaves the viewport; a very tall submenu is capped', () => {
    const p = placeSubmenu({ left: 10, top: 40, right: 250, bottom: 420 }, { left: 14, top: 100, right: 246, bottom: 128 }, size, { width: 400, height: 300 })
    assert.ok(p.left >= 4 && p.left + size.width <= 396, JSON.stringify(p))
    const t = placeSubmenu({ left: 960, top: 40, right: 1276, bottom: 420 }, { left: 964, top: 100, right: 1272, bottom: 128 }, { width: 260, height: 2000 }, vp)
    assert.equal(t.maxHeight, 792)
    assert.equal(t.top, 4)
  })
})

describe('safe triangle', () => {
  test('a pointer between the opener and the submenu is inside; one away from it is outside', () => {
    const [a, b, c] = safeTriangle({ x: 300, y: 110 }, { left: 398, top: 95, right: 658, bottom: 295 }, 'right')
    assert.ok(inTriangle({ x: 350, y: 140 }, a, b, c), 'moving diagonally toward the submenu')
    assert.ok(!inTriangle({ x: 300, y: 400 }, a, b, c), 'straight down the menu')
    assert.ok(!inTriangle({ x: 350, y: 20 }, a, b, c), 'above the triangle')
  })

  test('mirrored when the submenu is on the left', () => {
    const [a, b, c] = safeTriangle({ x: 1000, y: 110 }, { left: 702, top: 95, right: 962, bottom: 295 }, 'left')
    assert.deepEqual([b.x, c.x], [962, 962])
    assert.ok(inTriangle({ x: 980, y: 150 }, a, b, c))
    assert.ok(!inTriangle({ x: 1000, y: 400 }, a, b, c))
  })
})

describe('a submenu inside a submenu', () => {
  test('placed beside the submenu it opens from, as the first beside the menu; flipped left at the window edge', () => {
    const first = { left: 398, top: 95, right: 658, bottom: 295 }
    const p = placeSubmenu(first, { left: 402, top: 160, right: 654, bottom: 188 }, size, vp)
    assert.deepEqual([p.side, p.left, p.top], ['right', 656, 155])
    const edge = placeSubmenu({ left: 900, top: 95, right: 1160, bottom: 295 }, { left: 904, top: 160, right: 1156, bottom: 188 }, size, vp)
    assert.deepEqual([edge.side, edge.left], ['left', 900 + 2 - 260])
  })

  test('the arrows move within the list the focus is in, at any level', () => {
    for (const inSub of [false, true]) {
      const at = { inSub, onSubRow: false }
      assert.deepEqual(['ArrowDown', 'ArrowUp', 'Home', 'End'].map(k => submenuKey(k, at)), ['next', 'prev', 'first', 'last'])
    }
  })

  test('→, Enter and Space open the submenu of a submenu row, in the root or inside a submenu (one level down)', () => {
    for (const inSub of [false, true]) for (const k of ['ArrowRight', 'Enter', ' ']) assert.equal(submenuKey(k, { inSub, onSubRow: true }), 'open', `${k} inSub=${inSub}`)
  })

  test('← and Esc inside a submenu close that level alone (one level up); on the root ← is kept and Esc goes to the menu', () => {
    assert.equal(submenuKey('ArrowLeft', { inSub: true, onSubRow: false }), 'up')
    assert.equal(submenuKey('Escape', { inSub: true, onSubRow: true }), 'up')
    assert.equal(submenuKey('ArrowLeft', { inSub: false, onSubRow: false }), 'swallow')
    assert.equal(submenuKey('Escape', { inSub: false, onSubRow: false }), 'pass')
  })

  test('as before on plain rows: → is kept inside a submenu and left to the menu on the root; Enter runs the row', () => {
    assert.equal(submenuKey('ArrowRight', { inSub: true, onSubRow: false }), 'swallow')
    assert.equal(submenuKey('ArrowRight', { inSub: false, onSubRow: false }), 'pass')
    assert.equal(submenuKey('Enter', { inSub: true, onSubRow: false }), 'pass')
    assert.equal(submenuKey('a', { inSub: true, onSubRow: false }), 'pass')
  })

  test('the menu draws a submenu row at any depth, with its lead and its trail', () => {
    const main = readFileSync(new URL('../../app/renderer/main.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(main, /item\.children && !sub/, 'no depth limit on a submenu row')
    assert.match(main, /li\.append\(\.\.\.rowIcon\(item\.icon\), \.\.\.\(item\.lead \? \[item\.lead\] : \[\]\), document\.createTextNode\(item\.label\), \.\.\.\(m \? \[slotOf\(item, m\)\] : item\.trail \? \[item\.trail\] : \[\]\), icon\('caret-right'/)
  })
})
