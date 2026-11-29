// The tether's select: a button that shows the current choice and, on click, opens the tether's own menu (the context menu's look
// and keys) anchored under it. It replaces the system <select>. The menu itself belongs to the core; an extension hands it over
// once with `setSelectMenu` (its `ui.menus.context`), so this file never reaches into the core.
//
// Keys: Space/Enter/ArrowDown on the button open it; in the menu Up/Down/Home/End/Enter/Esc are the menu's; with more than
// FILTER_FROM options typing filters. Focus goes back to the button when the menu closes (the menu's own opener rule).
// Touch: the tether's menu has no bottom-sheet mode, so on a coarse pointer it opens anchored with 44 px rows (css below).
import type { ContextMenuRow } from './ext-api.ts'
import { FILTER_FROM, buttonText, filterLine, filterRows, filterable, isOption, nextQuery, optionsOf, startIndex } from './select-rules.ts'
import type { SelectOption, SelectRow } from './select-rules.ts'

export type { SelectOption, SelectRow } from './select-rules.ts'
export { FILTER_FROM }

/** How the select opens the tether's menu: page coordinates, the rows, and the button that opened it. */
export type SelectMenuHost = (x: number, y: number, rows: ContextMenuRow[], opener: HTMLElement) => void

let menuHost: SelectMenuHost | undefined
/** Called once by the extension that owns the tether's menu. */
export function setSelectMenu(host: SelectMenuHost | undefined): void { menuHost = host }

export interface SelectInit {
  rows: readonly SelectRow[]
  value: string
  onChange?(value: string): void
  /** The words of the button's name for a screen reader ("Dono"). */
  label: string
  /** Shown when no option has the value. */
  placeholder?: string
  icon?: HTMLElement
  disabled?: boolean
  className?: string
}

export interface SelectButton {
  readonly element: HTMLButtonElement
  value: string
  disabled: boolean
  onChange: ((value: string) => void) | undefined
  /** Swaps the options without recreating the button; `shown` stands in for a current value the menu does not offer. */
  setOptions(rows: readonly SelectRow[], shown?: SelectOption): void
  open(): void
  focus(): void
}

export function createSelect(init: SelectInit): SelectButton {
  const element = document.createElement('button')
  element.type = 'button'
  element.className = `tsel${init.className ? ` ${init.className}` : ''}`
  element.setAttribute('aria-haspopup', 'menu')
  element.setAttribute('aria-expanded', 'false')
  element.setAttribute('aria-label', init.label)
  const text = document.createElement('span')
  text.className = 'tsel-t'
  const caret = document.createElement('span')
  caret.className = 'tsel-c'
  caret.setAttribute('aria-hidden', 'true')
  caret.textContent = '▾'
  element.append(...(init.icon ? [init.icon] : []), text, caret)

  let rows = [...init.rows]
  let value = init.value
  let shown: SelectOption | undefined
  const paint = (): void => {
    text.textContent = buttonText(rows, value, shown, init.placeholder)
    if (!element.dataset.keepTitle) element.title = text.textContent
    element.classList.toggle('empty', !optionsOf(rows).some(o => o.value === value) && shown?.value !== value)
  }

  const open = (): void => {
    if (element.disabled || !menuHost) return
    const entries: ContextMenuRow[] = rows.map((r): ContextMenuRow => {
      if (r === 'sep' || !isOption(r)) return r
      return { icon: r.icon ?? '', label: r.label, checked: r.value === value, disabled: r.disabled, ...(r.hint ? { hint: r.hint } : {}), run: () => pick(r.value) }
    })
    const box = element.getBoundingClientRect()
    menuHost(box.left, box.bottom + 4, entries, element)
    const menu = document.getElementById('ctx-menu')
    if (!menu) return
    menu.classList.add('tsel-menu')
    menu.style.minWidth = `${Math.max(box.width, 160)}px`
    const items = [...menu.children] as HTMLElement[]
    // The core focuses the first row; start on the current one instead.
    const at = startIndex(rows, value)
    if (at >= 0) rowsOf(items)[at]?.focus()
    if (filterable(rows)) attachFilter(menu, items)
  }
  // The rows of the menu that are options, in order (headings and separators are not).
  const rowsOf = (items: HTMLElement[]): HTMLElement[] => items.filter(li => li.getAttribute('role')?.startsWith('menuitem'))

  // Typing filters: the original rows stay in memory and the menu's children are swapped for the ones that still match.
  function attachFilter(menu: HTMLElement, items: HTMLElement[]): void {
    let query = ''
    const line = document.createElement('li')
    line.className = 'hd tsel-q'
    line.setAttribute('role', 'presentation')
    line.setAttribute('aria-live', 'polite')
    line.textContent = filterLine('', 0)
    menu.prepend(line)
    // Row i of `rows` is child i of the menu: map each kept row back to its node.
    const nodeOf = new Map<SelectRow, HTMLElement>()
    rows.forEach((r, i) => { const n = items[i]; if (n && r !== 'sep') nodeOf.set(r, n) })
    const onKey = (ev: KeyboardEvent): void => {
      if (!menu.isConnected) { window.removeEventListener('keydown', onKey, true); return }
      const q = nextQuery(query, ev)
      if (q === undefined) return
      // Before the menu's own handler (on document): a space typed into the filter must not pick the focused row.
      ev.preventDefault()
      ev.stopPropagation()
      query = q
      const kept = filterRows(rows, query)
      line.textContent = filterLine(query, optionsOf(kept).length)
      // A separator has no identity of its own (the same string repeats), so it is drawn fresh.
      const drawn = kept.map(r => {
        if (r !== 'sep') return nodeOf.get(r)
        const s = document.createElement('li'); s.className = 'sep'; s.setAttribute('role', 'separator'); return s
      }).filter((n): n is HTMLElement => n !== undefined)
      menu.replaceChildren(line, ...drawn)
      rowsOf(drawn).find(li => li.getAttribute('aria-disabled') !== 'true')?.focus()
    }
    window.addEventListener('keydown', onKey, true)
  }

  function pick(next: string): void {
    if (next === value) return
    value = next
    paint()
    init.onChange?.(next)
  }

  element.addEventListener('click', ev => { ev.preventDefault(); open() })
  element.addEventListener('keydown', ev => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); open() }
  })
  element.disabled = init.disabled === true
  paint()

  const api: SelectButton = {
    element,
    get value() { return value },
    set value(v: string) { value = v; paint() },
    get disabled() { return element.disabled },
    set disabled(d: boolean) { element.disabled = d },
    get onChange() { return init.onChange },
    set onChange(f: ((v: string) => void) | undefined) { init.onChange = f },
    setOptions(next, stand) { rows = [...next]; shown = stand; paint() },
    open,
    focus() { element.focus() },
  }
  return api
}
