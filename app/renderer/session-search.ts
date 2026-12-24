// The toolbar's tab search (DOM): a magnifier button at the start of .tb-right; a click or
// the chord opens its box over the desk switcher, until blur or Esc. Typing lists the matching tabs of
// every kind and place under it, then the rows of the extensions' sources; Enter or a click jumps to one. Ranking, merging
// and selection are session-search-rules.ts; main.ts feeds the tabs, snapshotted when the box gains focus (keystrokes
// filter the snapshot), and the sources, and does the jump.
import type { SearchSource } from './ext-api.ts'
import { highlightRuns } from './fuzzy.ts'
import { iconByName } from './icons.ts'
import { labelChip } from './label-menu.ts'
import type { Label } from '../shared/label-rules.ts'
import {
  activationOf, emptyText, keptSelection, moveSelection, rowChips, SearchAnswers, SEARCH_LIMIT, searchList, searchPlaceholder, searchTabs, tabPlaceText,
  type ItemRow, type SearchHit, type SearchRow, type SearchTab, type TabRow,
} from './session-search-rules.ts'

export interface SessionSearchHost {
  /** Every tab (desks, drawer, pads), in the desks' order. */
  sessions(): SearchTab[]
  /** Where the tab is ("Mesa 1", "Gaveta"); asked only for the rows shown. */
  placeOf(id: string): string | undefined
  /** Brings the pane to the front and focuses it. */
  jump(id: string): void
  /** The extensions' sources (TetherUi.search), in registration order. */
  sources(): readonly SearchSource[]
}

export interface SessionSearch {
  /** Opens the box over the desk switcher and puts the caret in it (the chord). */
  focus(): void
  /** A source came or went: the placeholder and the open list follow. */
  sourcesChanged(): void
}

const span = (className: string, text?: string): HTMLSpanElement => {
  const el = document.createElement('span')
  el.className = className
  if (text !== undefined) el.textContent = text
  return el
}

export function setupSessionSearch(wrap: HTMLElement, host: SessionSearchHost): SessionSearch {
  const box = wrap.querySelector<HTMLElement>('.ss-box')!
  const input = wrap.querySelector<HTMLInputElement>('input')!
  const list = wrap.querySelector<HTMLElement>('.ss-list')!
  let snapshot: SearchTab[] = []
  let hits: SearchHit[] = []
  /** The selectable rows on screen, and their elements. */
  let listed: SearchRow[] = []
  let rows: HTMLElement[] = []
  let selected = -1
  /** The listed-only row that shows its id: a late answer redraws the list, and it keeps showing. */
  let shownId: string | undefined
  const answers = new SearchAnswers({ settle: () => render() })
  /** The label the list is filtered by (a click on a row's chip), shown as a chip in the field. */
  let filter: Label | undefined
  const filterSlot = span('ss-filter')
  input.before(filterSlot)

  /** A chip that acts on mousedown, before the input's blur closes the list (and without picking the row). */
  const chipButton = (label: Label, title: string, act: () => void): HTMLElement => {
    const chip = labelChip(label)
    chip.title = title
    chip.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); act() })
    return chip
  }
  const setFilter = (label: Label | undefined): void => {
    filter = label
    filterSlot.replaceChildren(...(label ? [chipButton(label, 'Tirar o filtro (Backspace)', () => setFilter(undefined))] : []))
    input.value = ''
    placehold()
    update()
  }

  /** The list is wider than its box: centred on it, kept inside the toolbar. */
  const placeList = (): void => {
    if (!bar) return
    const b = bar.getBoundingClientRect(), r = box.getBoundingClientRect()
    const width = Math.min(440, b.width - 16)
    const left = Math.max(8, Math.min(r.left - b.left + (r.width - width) / 2, b.width - width - 8))
    list.style.width = `${width}px`
    list.style.left = `${left - (r.left - b.left)}px`
  }

  const bar = wrap.closest<HTMLElement>('#toolbar')
  const expand = (): void => {
    if (wrap.classList.contains('expanded')) return
    const sw = bar?.querySelector<HTMLElement>('#desk-switch')
    if (bar && sw) {
      const b = bar.getBoundingClientRect(), r = sw.getBoundingClientRect()
      const width = Math.max(r.width, 240)
      box.style.width = `${width}px`
      box.style.left = `${r.left - b.left + (r.width - width) / 2}px`
    }
    wrap.classList.add('expanded')
    placeList()
  }
  const collapse = (): void => wrap.classList.remove('expanded')
  // The chord on a box that already has the caret: focus does not fire again, so the snapshot is taken here.
  const open = (): void => { expand(); if (document.activeElement === input) snapshot = host.sessions(); else input.focus(); input.select() }
  wrap.querySelector<HTMLElement>('.ss-open')?.addEventListener('click', open)

  const close = (): void => { answers.close(); list.hidden = true; input.setAttribute('aria-expanded', 'false') }

  const showId = (row: HTMLElement, id: string): void => {
    const place = row.querySelector<HTMLElement>('.ss-place')
    if (place) { place.textContent = `encerrada · ${id}`; row.title = `Sessão encerrada: ${id}` }
  }

  const tabRow = ({ tab: h, detail }: TabRow): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'ss-item'
    const title = span('ss-title')
    for (const run of highlightRuns(h.label, h.positions)) {
      if (run.hit) { const b = document.createElement('b'); b.textContent = run.text; title.append(b) }
      else title.append(document.createTextNode(run.text))
    }
    if (h.ended) row.classList.add('ended')
    row.append(title)
    if (h.labels) {
      const { shown, more, rest } = rowChips(h.labels, input.value, filter?.id)
      row.append(...shown.map(l => chipButton(l, `Filtrar por ${l.name}`, () => setFilter(l))))
      if (more > 0) { const plus = span('lbl-more', `+${more}`); plus.title = rest; row.append(plus) }
    }
    row.append(span('ss-place', tabPlaceText(host.placeOf(h.id), h.ended, detail)))
    if (h.id === shownId) showId(row, h.id)
    return row
  }

  const itemRow = ({ item }: ItemRow): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'ss-item'
    if (item.icon) { const i = span('ss-ico'); i.append(iconByName(item.icon)); row.append(i) }
    row.append(span('ss-title', item.name), span('ss-place', item.detail ?? ''))
    return row
  }

  const render = (): void => {
    // Under a label filter only tabs are listed: a source's item wears no label.
    const sources = filter ? [] : host.sources()
    const said = answers.read(sources, input.value)
    const next = searchList(input.value, hits, said)
    selected = keptSelection(next.rows, listed[selected])
    listed = next.rows
    list.replaceChildren()
    rows = []
    const add = (row: HTMLElement): void => {
      const i = rows.length
      row.classList.toggle('selected', i === selected)
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(i === selected))
      // mousedown, not click: the input's blur would close the list before the click lands.
      row.addEventListener('mousedown', e => { e.preventDefault(); go(i) })
      list.append(row)
      rows.push(row)
    }
    for (const r of next.tabs) add(tabRow(r))
    for (const group of next.groups) {
      const head = document.createElement('div')
      head.className = 'ss-head'
      head.setAttribute('role', 'presentation')
      head.textContent = group.label
      list.append(head)
      for (const r of group.rows) add(itemRow(r))
    }
    const show = input.value.trim() !== '' || filter !== undefined
    const text = emptyText(listed.length, said.some(a => a.waiting), sources.length)
    if (show && text) {
      const empty = document.createElement('div')
      empty.className = 'ss-empty'
      empty.textContent = text
      list.append(empty)
    }
    list.hidden = !show
    input.setAttribute('aria-expanded', String(show))
    list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  }

  /** Moves the selection between the existing rows, without rebuilding them. */
  const select = (next: number): void => {
    rows[selected]?.classList.remove('selected')
    rows[selected]?.setAttribute('aria-selected', 'false')
    selected = next
    const row = rows[selected]
    if (!row) return
    row.classList.add('selected')
    row.setAttribute('aria-selected', 'true')
    row.scrollIntoView({ block: 'nearest' })
  }

  /** A new text: the selection starts again at the first row. */
  const update = (): void => {
    hits = searchTabs(input.value, snapshot, filter ? snapshot.length : SEARCH_LIMIT, filter?.id)
    listed = []
    selected = -1
    shownId = undefined
    render()
  }

  const clear = (): void => { filter = undefined; filterSlot.replaceChildren(); input.value = ''; placehold(); hits = []; listed = []; selected = -1; close() }

  const go = (i: number): void => {
    const r = listed[i]
    if (!r) return
    // An ended session with no pane is only listed: the row shows its id (to copy, to ask for it) and nothing else happens.
    if (r.tab && activationOf(r.tab) === 'show-id') {
      shownId = r.tab.id
      showId(rows[i]!, shownId)
      return
    }
    clear()
    input.blur()
    if (r.tab) host.jump(r.tab.id)
    else r.source.open(r.item.id)
  }

  function placehold(): void { input.placeholder = filter ? '' : searchPlaceholder(host.sources().map(s => s.noun)) }

  input.addEventListener('input', update)
  input.addEventListener('focus', () => { snapshot = host.sessions(); if (input.value.trim() !== '' || filter) update() })
  input.addEventListener('blur', () => { close(); collapse() })
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      select(moveSelection(selected, e.key === 'ArrowDown' ? 1 : -1, listed.length))
    } else if (e.key === 'Backspace' && input.value === '' && filter) {
      e.preventDefault()
      setFilter(undefined)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      go(selected)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      clear()
      input.blur()
    }
  })

  placehold()
  return {
    focus: open,
    // The list's state tells whether the box is open: the input stays the active element when the window loses focus.
    sourcesChanged: () => {
      placehold()
      answers.close()
      if (!list.hidden) render()
    },
  }
}
