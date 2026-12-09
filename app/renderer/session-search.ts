// The toolbar's tab search (DOM): a magnifier button at the start of .tb-right; a click or
// the chord opens its box over the desk switcher, until blur or Esc. Typing lists the matching tabs of
// every kind and place under it, Enter or a click jumps to one. The ranking is session-search-rules.ts; main.ts feeds
// the tabs, snapshotted when the box gains focus (keystrokes filter the snapshot), and does the jump.
import { highlightRuns } from './fuzzy.ts'
import { activationOf, moveSelection, searchTabs, type SearchHit, type SearchTab } from './session-search-rules.ts'

export interface SessionSearchHost {
  /** Every tab (desks, drawer, pads), in the desks' order. */
  sessions(): SearchTab[]
  /** Where the tab is ("Mesa 1", "Gaveta"); asked only for the rows shown. */
  placeOf(id: string): string | undefined
  /** Brings the pane to the front and focuses it. */
  jump(id: string): void
}

export interface SessionSearch {
  /** Opens the box over the desk switcher and puts the caret in it (the chord). */
  focus(): void
}

export function setupSessionSearch(wrap: HTMLElement, host: SessionSearchHost): SessionSearch {
  const box = wrap.querySelector<HTMLElement>('.ss-box')!
  const input = wrap.querySelector<HTMLInputElement>('input')!
  const list = wrap.querySelector<HTMLElement>('.ss-list')!
  let snapshot: SearchTab[] = []
  let hits: SearchHit[] = []
  let selected = -1
  let rows: HTMLElement[] = []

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
  }
  const collapse = (): void => wrap.classList.remove('expanded')
  // The chord on a box that already has the caret: focus does not fire again, so the snapshot is taken here.
  const open = (): void => { expand(); if (document.activeElement === input) snapshot = host.sessions(); else input.focus(); input.select() }
  wrap.querySelector<HTMLElement>('.ss-open')?.addEventListener('click', open)

  const close = (): void => { list.hidden = true; input.setAttribute('aria-expanded', 'false') }

  const render = (): void => {
    list.replaceChildren()
    rows = []
    hits.forEach((h, i) => {
      const row = document.createElement('div')
      row.className = 'ss-item' + (i === selected ? ' selected' : '')
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(i === selected))
      const title = document.createElement('span')
      title.className = 'ss-title'
      for (const run of highlightRuns(h.label, h.positions)) {
        if (run.hit) { const b = document.createElement('b'); b.textContent = run.text; title.append(b) }
        else title.append(document.createTextNode(run.text))
      }
      const place = document.createElement('span')
      place.className = 'ss-place'
      const where = host.placeOf(h.id)
      place.textContent = h.ended ? (where ? `${where} · encerrada` : 'encerrada') : where ?? ''
      if (h.ended) row.classList.add('ended')
      row.append(title, place)
      // mousedown, not click: the input's blur would close the list before the click lands.
      row.addEventListener('mousedown', e => { e.preventDefault(); go(i) })
      list.append(row)
      rows.push(row)
    })
    if (hits.length === 0 && input.value.trim() !== '') {
      const empty = document.createElement('div')
      empty.className = 'ss-empty'
      empty.textContent = 'Nenhuma guia encontrada'
      list.append(empty)
    }
    const show = input.value.trim() !== ''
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

  const update = (): void => {
    hits = searchTabs(input.value, snapshot)
    selected = hits.length > 0 ? 0 : -1
    render()
  }

  const clear = (): void => { input.value = ''; hits = []; selected = -1; close() }

  const go = (i: number): void => {
    const h = hits[i]
    if (!h) return
    // An ended session with no pane is only listed: the row shows its id (to copy, to ask for it) and nothing else happens.
    if (activationOf(h) === 'show-id') {
      const place = rows[i]?.querySelector<HTMLElement>('.ss-place')
      if (place) { place.textContent = `encerrada · ${h.id}`; rows[i]!.title = `Sessão encerrada: ${h.id}` }
      return
    }
    clear()
    input.blur()
    host.jump(h.id)
  }

  input.addEventListener('input', update)
  input.addEventListener('focus', () => { snapshot = host.sessions(); if (input.value.trim() !== '') update() })
  input.addEventListener('blur', () => { close(); collapse() })
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      select(moveSelection(selected, e.key === 'ArrowDown' ? 1 : -1, hits.length))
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

  return { focus: open }
}
