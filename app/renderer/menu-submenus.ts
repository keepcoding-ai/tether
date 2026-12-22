/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Submenu behavior of the ≡ menu, after VS Code's menu widget.
// Origin: https://github.com/microsoft/vscode, commit 7faf984945fefaceb533ca1d851697a2e72e4e68
//   src/vs/base/browser/ui/menu/menu.ts   (SubmenuMenuActionViewItem: a submenu opens on hover after a short delay, on
//                                          ArrowRight/Enter/click; closes on ArrowLeft/Escape, returning the focus to its row;
//                                          the submenu is placed beside the row, flipped to the other side when the viewport
//                                          has no room, and kept inside the viewport vertically)
// Adapted: the submenu is a `position: fixed` <ul> nested in its row (so the root's scrolling fallback does not clip it), and
// the pointer's trip to it is protected by a "safe triangle" (the apex is the last pointer position over the opener's row, the
// base is the submenu's near edge): while the pointer is inside it, hovering the rows in between does not switch or close.
// The geometry is pure (unit-tested); the controller is the only DOM here.

export interface Rect { left: number; top: number; right: number; bottom: number }
export interface Point { x: number; y: number }

/** Delay before a hovered submenu row opens (VS Code: 250 ms; a little shorter here, the menu is small). */
export const SUBMENU_SHOW_DELAY = 150
/** Delay before leaving the opener for another row closes/switches the submenu. */
export const SUBMENU_HIDE_DELAY = 150
/** Margin kept between a submenu and the viewport edge. */
const EDGE = 4

export interface SubmenuPlacement { left: number; top: number; side: 'right' | 'left'; maxHeight: number }

/**
 * Where a submenu of `size` goes: on the right of the menu (`parent`), overlapping its border by 2 px so the pointer never
 * crosses a gap; flipped to the left when it does not fit on the right and the left has more room; top aligned with the row
 * (less the menu's padding) and slid up to stay inside the viewport; taller than the viewport → capped (it scrolls).
 */
export function placeSubmenu(parent: Rect, row: Rect, size: { width: number; height: number }, viewport: { width: number; height: number }): SubmenuPlacement {
  const roomRight = viewport.width - EDGE - (parent.right - 2)
  const roomLeft = parent.left + 2 - EDGE
  const side: 'right' | 'left' = size.width <= roomRight || roomRight >= roomLeft ? 'right' : 'left'
  let left = side === 'right' ? parent.right - 2 : parent.left + 2 - size.width
  left = Math.max(EDGE, Math.min(left, viewport.width - EDGE - size.width))
  const maxHeight = Math.max(0, viewport.height - EDGE * 2)
  const height = Math.min(size.height, maxHeight)
  const top = Math.max(EDGE, Math.min(row.top - 5, viewport.height - EDGE - height))
  return { left, top, side, maxHeight }
}

/** Whether `p` lies inside the triangle (a, b, c), edges included. */
export function inTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const cross = (o: Point, u: Point, v: Point): number => (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x)
  const d1 = cross(a, b, p), d2 = cross(b, c, p), d3 = cross(c, a, p)
  const neg = d1 < 0 || d2 < 0 || d3 < 0, pos = d1 > 0 || d2 > 0 || d3 > 0
  return !(neg && pos)
}

/** The safe triangle toward a submenu: apex at the pointer's last spot over the opener, base the submenu's near edge. */
export function safeTriangle(apex: Point, sub: Rect, side: 'right' | 'left'): [Point, Point, Point] {
  const x = side === 'right' ? sub.left : sub.right
  return [apex, { x, y: sub.top }, { x, y: sub.bottom }]
}

export interface SubmenuController {
  /** Closes every open submenu and cancels pending hovers (call when the menu opens or closes). */
  closeAll(): void
  /** Keyboard inside the menu: arrows/Home/End within the focused list, ArrowRight/Enter/Space open a submenu, ArrowLeft/Escape close it. True when handled. */
  handleKey(ev: KeyboardEvent): boolean
  /** A click on a submenu row opens it (no command to run). True when the click was on a submenu row. */
  handleClick(ev: MouseEvent): boolean
  /** Opens the submenu of a row at once (a menu drawn again in place reopens what was open). */
  open(li: HTMLElement): void
}

const ROW = 'li[role^=menuitem]'

/**
 * The focus goes with the pointer, so a menu has ONE lit row (the CSS lights only the focused one) and Enter runs the row that is lit. Only
 * when the pointer moves: a menu drawn under a pointer at rest keeps the row the keyboard starts from. Not while a button is down (a
 * control of a row being dragged), nor from a field being typed in inside a row.
 */
export function followPointer(menu: HTMLElement): void {
  menu.addEventListener('mousemove', ev => {
    if (ev.buttons !== 0 || document.activeElement?.closest('.ctx-own-keys')) return
    const li = (ev.target as Element).closest<HTMLElement>('li')
    // The focus may already be in it, on a control the row draws.
    if (li && menu.contains(li) && li.matches(ROW) && document.activeElement?.closest('li') !== li) li.focus({ preventScroll: true })
  })
}

/** What a key does in a menu with submenus (`submenuKey`); 'pass' leaves the key to the menu's own handler. */
export type SubmenuKeyAct = 'next' | 'prev' | 'first' | 'last' | 'open' | 'up' | 'swallow' | 'pass'

/**
 * The keys of a menu with submenus, pure: arrows, Home and End move within the focused list (the root or the submenu the focus is
 * in); →, Enter and Space open the submenu of a submenu row and focus its first row; ← and Esc inside a submenu close that level
 * alone and give the focus back to its row ('up'); → on a plain row of a submenu is swallowed, ← on the root is swallowed too.
 */
export function submenuKey(key: string, at: { inSub: boolean; onSubRow: boolean }): SubmenuKeyAct {
  switch (key) {
    case 'ArrowDown': return 'next'
    case 'ArrowUp': return 'prev'
    case 'Home': return 'first'
    case 'End': return 'last'
    case 'ArrowRight': return at.onSubRow ? 'open' : at.inSub ? 'swallow' : 'pass'
    case 'Enter': case ' ': return at.onSubRow ? 'open' : 'pass'
    case 'ArrowLeft': return at.inSub ? 'up' : 'swallow'
    case 'Escape': return at.inSub ? 'up' : 'pass'
    default: return 'pass'
  }
}

/** Wires the ≡ menu's submenu rows (`li.sub` holding a `ul.submenu`), at any depth: one submenu open per level. */
export function attachSubmenus(menu: HTMLElement): SubmenuController {
  /** The open submenu rows, by level: `opened[0]` is a row of the root, `opened[1]` a row of its submenu, and so on. */
  const opened: HTMLElement[] = []
  /** The pointer's last spot over each open row (not its submenu): the apex of that level's safe triangle. */
  const apexes: (Point | undefined)[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let pointer: Point = { x: 0, y: 0 }
  let moved = 0

  const ulOf = (li: HTMLElement): HTMLElement => li.querySelector<HTMLElement>(':scope > ul.submenu')!
  const clear = (): void => { if (timer !== undefined) { clearTimeout(timer); timer = undefined } }
  /** The list a row lies in: the root, or a submenu. */
  const listOf = (li: HTMLElement): HTMLElement => li.parentElement as HTMLElement
  /** A row's level: 0 in the root, 1 in a submenu of the root, and so on. */
  const levelOf = (li: HTMLElement): number => {
    let n = 0
    for (let el = listOf(li); el !== menu; el = (el.parentElement as HTMLElement).parentElement as HTMLElement) n++
    return n
  }

  /** Closes the submenus from `level` down (that level's and every one inside it). */
  const closeFrom = (level: number): void => {
    while (opened.length > level) {
      const li = opened.pop()!
      apexes.length = opened.length
      ulOf(li).hidden = true
      li.setAttribute('aria-expanded', 'false')
    }
  }
  const close = (): void => { clear(); closeFrom(0) }

  const open = (li: HTMLElement, focusFirst: boolean): void => {
    clear()
    const level = levelOf(li)
    if (opened[level] === li) { closeFrom(level + 1); if (focusFirst) focusFirstOf(li); return }
    closeFrom(level)
    const ul = ulOf(li)
    ul.style.maxHeight = ''
    ul.hidden = false
    // Measured from the viewport's left edge: left unset, the room it shrinks to fit is what remains right of the row (a menu hugging the right edge would measure narrower than it ends up).
    ul.style.left = '0px'
    const size = { width: Math.ceil(ul.getBoundingClientRect().width), height: ul.scrollHeight + (ul.offsetHeight - ul.clientHeight) }
    const p = placeSubmenu(listOf(li).getBoundingClientRect(), li.getBoundingClientRect(), size, { width: window.innerWidth, height: window.innerHeight })
    ul.style.left = `${p.left}px`
    ul.style.top = `${p.top}px`
    ul.style.maxHeight = `${p.maxHeight}px`
    li.dataset.side = p.side
    li.setAttribute('aria-expanded', 'true')
    opened[level] = li
    if (focusFirst) focusFirstOf(li)
  }

  const rowsOf = (container: HTMLElement): HTMLElement[] => [...container.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.matches(ROW) && !c.hidden)
  const focusFirstOf = (li: HTMLElement): void => { rowsOf(ulOf(li))[0]?.focus() }
  const go = (li: HTMLElement | undefined): void => { li?.focus(); li?.scrollIntoView({ block: 'nearest' }) }

  /** Runs `fn` after `delay`, but not while the pointer is still moving through the safe triangle toward the submenu open at `level`. */
  const later = (level: number, delay: number, fn: () => void): void => {
    clear()
    const tick = (wait: number): void => {
      timer = setTimeout(() => {
        timer = undefined
        const at = opened[level]
        const apex = apexes[level]
        if (at && apex && !ulOf(at).hidden && Date.now() - moved < 120) {
          const [a, b, c] = safeTriangle(apex, ulOf(at).getBoundingClientRect(), (at.dataset.side as 'right' | 'left') ?? 'right')
          if (inTriangle(pointer, a, b, c)) { tick(60); return }
        }
        fn()
      }, wait)
    }
    tick(delay)
  }

  menu.addEventListener('mousemove', ev => {
    pointer = { x: ev.clientX, y: ev.clientY }
    moved = Date.now()
    // Over an open row itself (not its submenu): the pointer starts its trip from here.
    const t = ev.target as Element
    opened.forEach((li, level) => { if (li.contains(t) && !ulOf(li).contains(t)) apexes[level] = pointer })
  })

  menu.addEventListener('mouseover', ev => {
    const li = (ev.target as Element).closest<HTMLElement>('li')
    if (!li || !menu.contains(li)) return
    const level = levelOf(li)
    if (li === opened[level]) { clear(); return }
    if (li.classList.contains('sub')) later(level, SUBMENU_SHOW_DELAY, () => open(li, false))
    else if (opened[level]) later(level, SUBMENU_HIDE_DELAY, () => closeFrom(level))
    else clear()
  })

  // The root scrolling (the fallback for a short window) would leave a fixed submenu behind.
  menu.addEventListener('scroll', close)

  return {
    closeAll: close,
    open: li => open(li, false),
    handleClick(ev) {
      const li = (ev.target as Element).closest<HTMLElement>(ROW)
      if (!li?.classList.contains('sub')) return false
      if (!ulOf(li).contains(ev.target as Node)) open(li, false)
      return true
    },
    handleKey(ev) {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return false
      const active = document.activeElement as HTMLElement | null
      const li = active && menu.contains(active) ? active.closest<HTMLElement>(ROW) : null
      const container = li ? listOf(li) : menu
      const rows = rowsOf(container)
      const i = li ? rows.indexOf(li) : -1
      const act = submenuKey(ev.key, { inSub: container !== menu, onSubRow: li?.classList.contains('sub') === true })
      switch (act) {
        case 'next': ev.preventDefault(); go(rows[(i + 1) % rows.length]); return true
        case 'prev': ev.preventDefault(); go(rows[(i - 1 + rows.length) % rows.length]); return true
        case 'first': ev.preventDefault(); go(rows[0]); return true
        case 'last': ev.preventDefault(); go(rows[rows.length - 1]); return true
        case 'open': ev.preventDefault(); open(li!, true); return true
        case 'swallow': return true
        case 'up': {
          ev.preventDefault()
          ev.stopPropagation()
          const parent = container.parentElement as HTMLElement
          clear()
          closeFrom(levelOf(parent))
          parent.focus()
          return true
        }
        default: return false
      }
    },
  }
}
