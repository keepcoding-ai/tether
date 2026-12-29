// The tether's select: a button that shows the current choice and, on click, opens the tether's own menu under it. It is the one
// select of the app, its extensions and the remote web (a system select is refused by test/unit/arch.native-select.test.ts).
// The menu belongs to the page: the app hands over its context menu and the web its own, once, with `setSelectMenu`. This file
// turns that menu into a select's list: dots, one choice (radio rows), place, keys, type to find.
//
// Keys: Space, Enter, Up and Down on the button open it. In the list Up/Down/Home/End walk (a disabled option is skipped), Enter
// or Space picks, Esc closes only the list, Tab closes it and goes on from the button. Typing goes to the option that starts
// with it, or, with more than FILTER_FROM options, filters the list. The focus goes back to the button.
// Looks: select.css. On the phone the menu is a sheet from the bottom (the web's own; the app's drawer, menu-phone.ts) and keeps its own place.
import type { ContextMenuRow } from './ext-api.ts'
import { icon } from './icons.ts'
import {
  FILTER_FROM, GAP, TYPE_MS, buttonName, buttonText, filterLine, filterRows, filterable, findOption, isOption, nextQuery, optionsOf, placeList,
  startIndex, stepTo, typeTo,
} from './select-rules.ts'
import type { SelectOption, SelectRow } from './select-rules.ts'

export type { SelectOption, SelectRow } from './select-rules.ts'
export { FILTER_FROM }

/** The open menu: its element (one child per row, in order) and how to close it. */
export interface SelectMenu { readonly element: HTMLElement; close(): void }

/** How the select opens the page's menu: page coordinates, the rows, the button that opened it, and what to call however it closes. */
export type SelectMenuHost = (x: number, y: number, rows: ContextMenuRow[], opener: HTMLElement, onClose: () => void) => SelectMenu | undefined

let menuHost: SelectMenuHost | undefined
/** Called once by the page that owns the menu (the app's window, the remote web). */
export function setSelectMenu(host: SelectMenuHost | undefined): void { menuHost = host }

export interface SelectInit {
  rows: readonly SelectRow[]
  value: string
  onChange?(value: string): void
  /** What the select is about ("Dono"): a screen reader reads it with the current choice; `data-label` carries it. */
  label: string
  /** Shown when no option has the value. */
  placeholder?: string
  icon?: HTMLElement
  disabled?: boolean
  className?: string
}

export interface SelectButton {
  /** Its DOM `value` always repeats the select's. */
  readonly element: HTMLButtonElement
  /** The options there are, in order. */
  readonly options: readonly SelectOption[]
  value: string
  disabled: boolean
  onChange: ((value: string) => void) | undefined
  /** Swaps the options without recreating the button; `shown` stands in for a current value the menu does not offer. */
  setOptions(rows: readonly SelectRow[], shown?: SelectOption): void
  open(): void
  focus(): void
}

/** On the phone, a list longer than this has a field to filter it at the foot of the drawer. */
const FIELD_FROM = 10

const made = new WeakMap<Element, SelectButton>()
/** The select behind a button found in the page. */
export const selectOf = (element: Element | null | undefined): SelectButton | undefined => (element ? made.get(element) : undefined)

function dotOf(color: string): HTMLElement {
  const dot = document.createElement('span')
  dot.className = 'tsel-d'
  dot.setAttribute('aria-hidden', 'true')
  dot.style.background = color
  return dot
}

export function createSelect(init: SelectInit): SelectButton {
  const element = document.createElement('button')
  element.type = 'button'
  element.className = `tsel${init.className ? ` ${init.className}` : ''}`
  element.setAttribute('aria-haspopup', 'menu')
  element.setAttribute('aria-expanded', 'false')
  element.dataset.label = init.label
  const mark = document.createElement('span')
  mark.className = 'tsel-m'
  mark.setAttribute('aria-hidden', 'true')
  const text = document.createElement('span')
  text.className = 'tsel-t'
  const caret = icon('caret-down', 'tsel-c')
  caret.setAttribute('aria-hidden', 'true')
  element.append(...(init.icon ? [init.icon] : []), mark, text, caret)

  let rows = [...init.rows]
  let value = init.value
  let shown: SelectOption | undefined
  let menu: SelectMenu | undefined
  let release: (() => void) | undefined
  /** The press under way began on the button with the list open: its click closes the list instead of opening it again. */
  let closing = false

  const paint = (): void => {
    const current = findOption(rows, value) ?? (shown?.value === value ? shown : undefined)
    const words = buttonText(rows, value, shown, init.placeholder)
    text.textContent = words
    text.style.fontFamily = current?.font ?? ''
    mark.replaceChildren(...(current?.dot ? [dotOf(current.dot)] : []))
    mark.hidden = !current?.dot
    element.value = value
    element.setAttribute('aria-label', buttonName(init.label, words))
    if (!element.dataset.keepTitle) element.title = words
    element.classList.toggle('empty', current === undefined)
  }

  /** The list is gone (closed by its page, or taken out by another menu): the listeners go and the button reads closed. */
  const closed = (): void => {
    release?.()
    release = undefined
    menu = undefined
    element.setAttribute('aria-expanded', 'false')
  }

  const open = (): void => {
    if (element.disabled || !menuHost || menu?.element.isConnected) return
    closed()
    const entries: ContextMenuRow[] = rows.map((r): ContextMenuRow => {
      if (r === 'sep' || !isOption(r)) return r
      return { icon: r.icon ?? '', label: r.label, checked: r.value === value, disabled: r.disabled, ...(r.hint ? { hint: r.hint } : {}), run: () => pick(r.value) }
    })
    const box = element.getBoundingClientRect()
    const opened = menuHost(box.left, box.bottom + GAP, entries, element, closed)
    if (!opened) return
    menu = opened
    element.setAttribute('aria-expanded', 'true')
    release = dress(opened, box)
  }

  const shut = (): void => {
    menu?.close()
    element.focus()
  }

  /** The page's menu becomes the select's list; gives back what lets go of the listeners. */
  function dress(opened: SelectMenu, box: DOMRect): () => void {
    const list = opened.element
    // The list as it opened: an update of the options while it is up shows the next time.
    const drawn = [...rows]
    const opts = optionsOf(drawn)
    const nodes = [...list.children] as HTMLElement[]
    const items = nodes.filter(n => n.getAttribute('role')?.startsWith('menuitem'))
    list.classList.add('tsel-menu')
    list.setAttribute('aria-label', init.label)
    // Where one option has a dot, every option keeps its place, so the labels line up.
    const dotted = opts.some(o => o.dot)
    opts.forEach((o, i) => {
      const item = items[i]
      if (!item) return
      item.setAttribute('role', 'menuitemradio')
      if (o.font) item.style.fontFamily = o.font
      if (o.tip) item.title = o.tip
      if (dotted) item.prepend(dotOf(o.dot ?? 'transparent'))
    })
    const enabled = (n: HTMLElement): boolean => n.getAttribute('aria-disabled') !== 'true' && !n.hasAttribute('disabled')
    // Only the list scrolls to a row, never what is around it (the line of the filter covers the list's top).
    const go = (n: HTMLElement | undefined): void => {
      if (!n) return
      n.focus({ preventScroll: true })
      // In the drawer it is the drawer that scrolls (menu-phone.css leaves the line of the filter its room).
      if (inDrawer) { n.scrollIntoView({ block: 'nearest' }); return }
      const view = list.getBoundingClientRect()
      const row = n.getBoundingClientRect()
      const top = filters ? line.getBoundingClientRect().bottom : view.top
      if (row.top < top) list.scrollTop -= top - row.top
      else if (row.bottom > view.bottom) list.scrollTop += row.bottom - view.bottom
    }

    const filters = filterable(drawn)
    const inDrawer = list.classList.contains('phone-menu')
    let query = ''
    // The phone has no keys until a field is touched: a long list has one, under it (menu-phone.ts leaves the place).
    const foot = inDrawer && optionsOf(drawn).length > FIELD_FROM ? list.closest('.dwr-view')?.querySelector<HTMLElement>('.phone-menu-foot') : undefined
    const field = foot ? document.createElement('input') : undefined
    if (foot && field) {
      field.type = 'search'
      field.placeholder = 'Buscar'
      field.autocomplete = 'off'
      field.spellcheck = false
      field.setAttribute('aria-label', `Buscar em ${init.label}`)
      field.addEventListener('input', () => { filter(field.value) })
      foot.append(field)
    }
    const line = document.createElement(list.tagName === 'UL' ? 'li' : 'div')
    if (filters) {
      line.className = 'tsel-q'
      line.setAttribute('role', 'presentation')
      line.setAttribute('aria-live', 'polite')
      line.textContent = filterLine('', 0)
      // It invites to type, and a phone shows no keyboard here: it comes with the first letter.
      line.hidden = inDrawer
      list.prepend(line)
    }

    // The phone's sheet has its own place.
    const anchored = list.dataset.form !== 'sheet'
    if (anchored) {
      list.style.minWidth = `${Math.min(Math.max(box.width, 160), window.innerWidth - GAP * 2)}px`
      const at = placeList(box, { width: list.offsetWidth, height: list.offsetHeight }, { width: window.innerWidth, height: window.innerHeight })
      list.style.left = `${at.left}px`
      // By its foot when it is over the button, so a filtered (shorter) list stays by the button.
      list.style.top = at.up ? 'auto' : `${box.bottom + GAP}px`
      list.style.bottom = at.up ? `${window.innerHeight - box.top + GAP}px` : 'auto'
      list.style.maxHeight = `${at.maxHeight}px`
      if (filters) list.style.width = `${list.offsetWidth}px`
    }
    go(items[startIndex(drawn, value)])

    /** The original rows stay in memory; the list's children are swapped for the ones that still match. */
    const filter = (next: string): void => {
      query = next
      const kept = filterRows(drawn, query)
      line.textContent = filterLine(query, optionsOf(kept).length)
      line.hidden = field !== undefined || (inDrawer && query === '')
      // A separator has no identity of its own (the same string repeats), so it is drawn fresh.
      const sep = nodes[drawn.indexOf('sep')]
      const left = kept.map(r => (r === 'sep' ? sep?.cloneNode(true) as HTMLElement | undefined : nodes[drawn.indexOf(r)])).filter(n => n !== undefined)
      list.replaceChildren(line, ...left)
      if (field && document.activeElement === field) return // the person is writing in it
      if (field) field.value = query
      const first = items.find(n => n.isConnected && enabled(n))
      if (first) go(first)
    }

    let typed = ''
    let typedAt = 0
    // On the window: before the menu's own keys, and before those of the dialog or pad around the button.
    const onKey = (ev: KeyboardEvent): void => {
      if (!list.isConnected) { closed(); return }
      if (ev.isComposing) return
      if (field && ev.target === field) {
        // The field has its own keys; the menu under it must not take them.
        ev.stopPropagation()
        const first = items.find(n => n.isConnected && enabled(n))
        if (ev.key === 'Escape' || ev.key === 'Tab') shut()
        else if (ev.key === 'Enter') first?.click()
        else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') go(first)
        else return
        ev.preventDefault()
        return
      }
      const bare = !ev.ctrlKey && !ev.metaKey && !ev.altKey
      const up = items.filter(n => n.isConnected)
      const at = up.indexOf(document.activeElement as HTMLElement)
      const step = bare ? stepTo(up.map(enabled), at, ev.key) : undefined
      if (step !== undefined) go(up[step])
      else if (ev.key === 'Escape') shut()
      else if (ev.key === 'Tab') {
        // The browser's own Tab goes on from the button.
        ev.stopPropagation()
        shut()
        return
      } else if (filters) {
        const next = nextQuery(query, ev)
        if (next === undefined) return
        filter(next)
      } else {
        if (ev.key === 'Backspace') return
        const now = Date.now()
        const next = nextQuery(now - typedAt < TYPE_MS ? typed : '', ev)
        if (next === undefined) return
        typed = next
        typedAt = now
        const to = typeTo(drawn, at, typed)
        if (to >= 0) go(items[to])
      }
      ev.preventDefault()
      ev.stopPropagation()
    }
    const onDown = (ev: Event): void => { closing = list.isConnected && ev.target instanceof Node && element.contains(ev.target) }
    // The button moved away from its list, or the window changed size (the list's room with it): the list closes.
    const size = `${window.innerWidth}x${window.innerHeight}`
    const onMove = (): void => {
      if (!list.isConnected) { closed(); return }
      if (!anchored) return
      const at = element.getBoundingClientRect()
      if (Math.abs(at.left - box.left) > 1 || Math.abs(at.top - box.top) > 1 || size !== `${window.innerWidth}x${window.innerHeight}`) shut()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
    }
  }

  function pick(next: string): void {
    // The menu closed and left nothing focused: back to the button before the caller hears of it.
    if (document.activeElement === null || document.activeElement === document.body) element.focus()
    if (next === value) return
    value = next
    paint()
    init.onChange?.(next)
  }

  element.addEventListener('click', ev => {
    ev.preventDefault()
    const toggle = closing
    closing = false
    if (toggle) shut()
    else open()
  })
  element.addEventListener('keydown', ev => {
    closing = false
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); ev.stopPropagation(); open() }
  })
  element.disabled = init.disabled === true
  paint()

  const api: SelectButton = {
    element,
    get options() { return optionsOf(rows) },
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
  made.set(element, api)
  return api
}
