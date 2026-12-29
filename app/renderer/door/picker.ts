// The list picker (the `pick` block of TetherUi): a box at the top of the window, in the palette's language, that an extension's
// command opens when the person asks for it and that resolves with what was chosen. One step (`list`) or two (`steps`); the
// rules (rows, selection, back and close) are in picker-rules.ts. One modal <dialog>, made on first use and kept.
// Keys: type to filter, ↑/↓ (wrapping), PageUp/PageDown and Home/End move, Enter chooses, 1 to 9 choose the row of that number while the
// filter is empty, Esc goes back (second step) or closes, a click on a row chooses, a click outside closes. Rows with a group
// are drawn under its heading; with `folds` the heading is a line too (Enter or a click toggles it, → opens, ← closes) and the
// list is a tree. The row on top (`featured`) is selected when the box opens. When it closes, the
// focus goes back to what had it before; nothing is shown unless a command asked.
// The rich box: `tags` draws filter chips under the field; a long list (or a paged one, `page`) is drawn as virtual rows,
// only the window in view plus some overscan, all of one height; a paged list asks for its next page near the end.
import type { createActionBar } from '../action-bar.ts'
import type { ContextMenuRow, ContextMenuSurface, PickItem, PickManySpec, PickSpec } from '../ext-api.ts'
import { engineOf as pickEngine } from '../agent-ui.ts'
import { normalizeHue } from './desk-seal-rules.ts'
import { PickerBars } from './picker-bars.ts'
import { PAGER_START, PICK_NUMBERED, PICK_PAGE_AHEAD, PICK_ROW_PX, PICK_ROW_TOUCH_PX, PICK_VIRTUAL_MIN, confirmText, displayRows, filterByTags, foldKey, hasEngineColumn, hasStateColumn, isRowMenuKey, leavingRows, stateMark, headingName, listViewport, manyChosen, manyCount, manyFooter, moveLine, numberedRow, orderedItems, pagedRows, pagerFail, pagerNext, pagerReset, pagerSettle, pickLines, rankPicks, rereadPages, reselectLine, rowWindow, runList, runMany, runSteps, sameWindow, scrollToShow, spotOf, tagGroups, toggleMark, toggleTag, type Ask, type AskContext, type PickAnswer, type PickDisplay, type PickEntry, type PickHeading, type PickLine, type PickRow, type PickSpot, type RowWindow, type TypedPickSpec } from './picker-rules.ts'

/** The icon for a name the app has; undefined for one it does not (the row then draws without one). */
type MakeIcon = (name: string) => SVGSVGElement | undefined
let makeIcon: MakeIcon | undefined
/** The tab's emblem chip (tab-emblems.ts imports icons.ts too, so it loads with them). */
let makeBadge: ((e: NonNullable<PickItem<unknown>['emblem']>) => HTMLElement) | undefined
/** The app's action bar, for the rows with a menu (it draws icons, so it loads with them). */
let makeBar: typeof createActionBar | undefined

/** icons.ts holds the SVG text (a build-time import), so it is loaded on first use: this file stays loadable by the unit tests. */
async function loadIcons(): Promise<MakeIcon> {
  if (makeIcon) return makeIcon
  makeBadge = (await import('../tab-emblems.ts')).emblemBadge
  makeBar = (await import('../action-bar.ts')).createActionBar
  const { ICON_NAMES, icon } = await import('../icons.ts')
  const names = ICON_NAMES as readonly string[]
  makeIcon = name => (names.includes(name) ? icon(name as Parameters<typeof icon>[0]) : undefined)
  return makeIcon
}

export const LOADING_TEXT = 'Carregando…'
export const NOTHING_TEXT = 'Nada para escolher.'
export const FAILED_TEXT = 'Não foi possível montar a lista.'
export const NOTHING_FILTERED_TEXT = 'Nada com esses filtros.'

/** The menus of the extension that asks, for the rows of a box (`PickSpec.rowMenu`). Given per call by the door, so the rows run as its own. */
export interface PickRowMenus {
  /** Opens a row's menu in the app's context menu: at page coordinates, with the row's "⋯" as the opener (the menu then lives inside the box's modal dialog). */
  open(x: number, y: number, rows: readonly ContextMenuRow[], opener: HTMLElement, surface?: ContextMenuSurface): void
  /** The surface the marks of those menus are kept under, for the rows' bars. */
  surface(menu?: ContextMenuSurface): { id: string; label: string }
}

export class Picker {
  private dialog: HTMLDialogElement | undefined
  /** Settles the ask on screen (a newer picker takes the place of an open one). */
  private settleCurrent: ((a: PickAnswer<never>) => void) | undefined
  /** What had the focus before the box opened; the focus goes back there when it closes. */
  private opener: Element | null = null
  private session = 0
  /** The row menus of the ask on screen (none: `rowMenu` draws nothing). */
  private rowMenus: PickRowMenus | undefined

  /** True while a picker is on screen. */
  get open(): boolean { return this.dialog?.open ?? false }

  list<T>(spec: PickSpec<T>, menu?: PickRowMenus): Promise<T | undefined> {
    return this.within(ask => runList(ask, spec), menu)
  }

  steps<A, B>(first: PickSpec<A>, second: (a: A) => PickSpec<B>, menu?: PickRowMenus): Promise<{ first: A; second: B } | undefined> {
    return this.within(ask => runSteps(ask, first, second), menu)
  }

  many<T>(spec: PickManySpec<T>, menu?: PickRowMenus): Promise<T[] | undefined> {
    return this.within(ask => runMany(ask, spec), menu)
  }

  /** The box stays open from the first ask to the last answer; a newer picker closes this one (it resolves as closed). */
  private async within<R>(body: (ask: Ask) => Promise<R | undefined>, menu?: PickRowMenus): Promise<R | undefined> {
    if (typeof document === 'undefined') return undefined
    const icons = await loadIcons()
    this.settleCurrent?.({ kind: 'close' })
    const mine = ++this.session
    this.rowMenus = menu
    const dialog = (this.dialog ??= this.build(icons))
    if (!dialog.open) {
      this.opener = document.activeElement
      dialog.showModal()
    }
    try {
      return await body((spec, ctx) => this.ask(dialog, icons, spec, ctx))
    } finally {
      if (this.session === mine) {
        if (dialog.open) dialog.close()
        const back = this.opener
        this.opener = null
        if (back instanceof HTMLElement && back.isConnected) back.focus()
      }
    }
  }

  private build(icons: MakeIcon): HTMLDialogElement {
    const d = document.createElement('dialog')
    d.className = 'picker'
    d.innerHTML = `<div class="pk-head"><span class="pk-title"></span><span class="pk-step"></span></div>
<div class="pk-field"><span class="pk-lens"></span><input type="text" role="combobox" aria-expanded="true" aria-autocomplete="list" spellcheck="false" autocomplete="off"><kbd>Esc</kbd><button type="button" class="ib pk-x" title="Fechar (Esc)" aria-label="Fechar"></button></div>
<div class="pk-tags" role="group" aria-label="Filtros" hidden></div>
<ul class="pk-list" role="listbox"></ul>
<p class="pk-empty" hidden></p>
<div class="pk-foot" hidden><span class="pk-hint"></span><button type="button" class="pk-confirm"></button></div>`
    d.querySelector('.pk-lens')!.append(icons('magnifying-glass') ?? '')
    d.querySelector('.pk-x')!.append(icons('x') ?? '×')
    const list = d.querySelector('ul')!
    d.querySelector('input')!.setAttribute('aria-controls', (list.id = 'picker-list'))
    document.body.append(d)
    return d
  }

  private ask<T>(d: HTMLDialogElement, icons: MakeIcon, spec: PickSpec<T>, ctx: AskContext): Promise<PickAnswer<T>> {
    const input = d.querySelector<HTMLInputElement>('input')!
    const list = d.querySelector<HTMLUListElement>('ul')!
    const empty = d.querySelector<HTMLElement>('.pk-empty')!
    const foot = d.querySelector<HTMLElement>('.pk-foot')!
    const tagsBox = d.querySelector<HTMLElement>('.pk-tags')!
    const confirmBtn = d.querySelector<HTMLButtonElement>('.pk-confirm')!
    const many = ctx.many
    // `pick.many`: the marks live here, by the item's value; a filter, a chip or a new page hides rows but never drops a mark.
    const premarked = many ? ((spec as PickManySpec<T>).marked ?? []) : []
    let marks: ReadonlySet<unknown> = new Set([...(many?.held ?? []), ...premarked.map(i => i.value)])
    const held: ReadonlySet<unknown> = many?.held ?? new Set()
    const ac = new AbortController()
    const { signal } = ac
    return new Promise(resolve => {
      let items: readonly PickItem<T>[] = []
      // Every item seen in this ask, by value: a paged list forgets the rows of an older text, a mark keeps its item here.
      const known = new Map<unknown, PickItem<T>>(premarked.map(i => [i.value, i] as const))
      // `rows` are the visible items; `lines` are what the selection walks: the same items, plus the headings that fold.
      // `shown` is the list as drawn (lines, plain headings, the rule) and `at[line]` the place of each line in it. `els` holds
      // the drawn element of each line by its index: every line, or in a virtual list only those in the window.
      let rows: PickRow<T>[] = []
      let lines: PickLine<T>[] = []
      let shown: PickDisplay[] = []
      let at: number[] = []
      let els = new Map<number, HTMLElement>()
      const folds = many ? undefined : spec.folds
      const tags = spec.tags ?? []
      const typed = !many && (spec as TypedPickSpec<T>).typed === true
      const page = spec.page
      let on: ReadonlySet<string> = new Set((spec.tagsOn ?? []).filter(id => tags.some(t => t.id === id)))
      let pager = PAGER_START
      // Virtual rows: the scroll as last read or set (never read after a write), the window drawn, the frame asked by a scroll.
      let virtual = false
      // One source for the virtual rows' height, read by picker.css: the rules' number, or a finger's in the narrow window, where the list takes the room there is (narrow.css).
      const phone = document.body.classList.contains('nw')
      const rowPx = phone ? PICK_ROW_TOUCH_PX : PICK_ROW_PX
      list.style.setProperty('--pk-row', `${rowPx}px`)
      let top = 0
      let win: RowWindow | undefined
      let frame = 0
      // What every row of the current drawing shows (set by draw, read by the rows made later in the window).
      let numbered = false
      let agentList = false
      let stateColumn = false
      // `spec.rowMenu`: only when the door gave the menus for this ask.
      const menus = this.rowMenus
      const rowMenu = menus && spec.rowMenu ? spec.rowMenu : undefined
      let selected = 0
      let done = false
      const settle = (a: PickAnswer<T>): void => {
        if (done) return
        done = true
        ac.abort()
        if (this.settleCurrent === settleAny) this.settleCurrent = undefined
        resolve(a)
      }
      const settleAny = (a: PickAnswer<never>): void => settle(a)
      this.settleCurrent = settleAny
      signal.addEventListener('abort', () => { if (frame) cancelAnimationFrame(frame); frame = 0; bars?.dispose() })
      /** What a row does leaves the box: it closes (answering as closed) and the row runs once the box is gone and the focus went back. */
      const leave = (run: () => void): void => { settle({ kind: 'close' }); setTimeout(run, 0) }
      const bars = menus && rowMenu && makeBar ? new PickerBars<T>({
        create: makeBar, surface: menus.surface(spec.rowMenuSurface), list, rows: rowMenu,
        open: (item, x, y, more, sub) => {
          const k = lines.findIndex(l => l.kind === 'item' && l.row.item.value === item.value)
          if (k >= 0) select(k, false)
          if (sub) menus.open(x, y, sub, more, barSurface)
          else openRowMenu(item, false, { x, y })
        },
        run: (id, run) => { if (spec.rowInPlace?.(id)) run(); else leave(run) },
      }) : undefined
      /** The surface of a menu opened from a bar: without the strip (the bar is the strip). */
      const barSurface: ContextMenuSurface = { menu: 'context', ...spec.rowMenuSurface, strip: false }
      const back = (): PickAnswer<T> => (ctx.step > 1 ? { kind: 'back' } : { kind: 'close' })
      const choose = (i: number): void => { const row = rows[i]; if (row) settle({ kind: 'pick', item: row.item, query: input.value }) }

      d.classList.toggle('many', many !== undefined)
      foot.hidden = many === undefined
      if (many) list.setAttribute('aria-multiselectable', 'true'); else list.removeAttribute('aria-multiselectable')
      // The dialog is reused: each ask sets the roles of its own kind of list.
      list.setAttribute('role', folds ? 'tree' : 'listbox')
      if (folds) input.setAttribute('aria-haspopup', 'tree'); else input.removeAttribute('aria-haspopup')
      d.querySelector('.pk-hint')!.textContent = many ? manyFooter(many) : ''
      const confirm = (): void => {
        if (!many) return
        const ordered = orderedItems(spec.featured, page ? [...known.values()] : [...items, ...premarked.filter(i => !items.some(x => x.value === i.value))])
        const chosen = manyChosen(ordered, marks, rows[selected]?.item, held)
        if (chosen.length > 0) settle({ kind: 'many', items: chosen, query: input.value })
      }

      // One drawn line as the selection and the marks have it. In a many box aria-selected means "marked"; the cursor is the
      // active descendant. A heading locked by a query cannot be selected, so it has no aria-selected.
      const paintLine = (k: number): void => {
        const li = els.get(k)
        const line = lines[k]
        if (!li || !line) return
        const on = k === selected
        li.classList.toggle('selected', on)
        if (line.kind === 'group' && !line.foldable) li.removeAttribute('aria-selected')
        else if (!many) li.setAttribute('aria-selected', String(on))
        if (many && line.kind === 'item') {
          const marked = marks.has(line.row.item.value)
          li.classList.toggle('marked', marked)
          li.setAttribute('aria-selected', String(marked))
          li.setAttribute('aria-checked', String(marked))
        }
        if (on) input.setAttribute('aria-activedescendant', li.id)
      }
      // The marks drawn on the rows, and the button's count.
      const paintMarks = (): void => {
        if (!many) return
        for (const k of els.keys()) paintLine(k)
        const cur = rows[selected]
        const n = manyCount(marks, cur !== undefined && !held.has(cur.item.value), held)
        confirmBtn.textContent = confirmText(many, n)
        confirmBtn.disabled = n === 0
      }
      if (many) { confirmBtn.textContent = confirmText(many, 0); confirmBtn.disabled = true }
      const toggle = (i: number): void => { const row = rows[i]; if (row) { marks = toggleMark(marks, row.item.value); paintMarks() } }
      d.setAttribute('aria-label', spec.title)
      d.querySelector('.pk-title')!.textContent = spec.title
      d.querySelector('.pk-step')!.textContent = ctx.steps > 1 ? `${ctx.step} de ${ctx.steps}${ctx.chosen ? ` · ${ctx.chosen}` : ''}` : ''
      input.placeholder = spec.placeholder ?? 'Digite para filtrar'
      input.value = ctx.query ?? ''
      input.removeAttribute('aria-activedescendant')
      list.replaceChildren()
      list.classList.remove('virtual')
      empty.textContent = LOADING_TEXT
      empty.hidden = false

      // The chips (`spec.tags`), by group; a click turns one on or off and the list is drawn again (or asked again, when paged).
      tagsBox.replaceChildren()
      tagsBox.hidden = tags.length === 0
      for (const g of tagGroups(tags)) {
        const box = document.createElement('div'); box.className = 'pk-tag-group'
        if (g.group !== '') {
          box.setAttribute('role', 'group'); box.setAttribute('aria-label', g.group)
          const name = document.createElement('span'); name.className = 'pk-tag-name'; name.textContent = g.group; box.append(name)
        }
        for (const t of g.tags) {
          const chip = document.createElement('button')
          chip.type = 'button'; chip.className = 'pk-tag'; chip.tabIndex = -1; chip.dataset.tag = t.id; chip.textContent = t.label
          chip.setAttribute('aria-pressed', String(on.has(t.id)))
          box.append(chip)
        }
        tagsBox.append(box)
      }

      /** The list's height while it scrolls (picker.css caps it at min(52vh, 420px)); innerHeight forces no layout. */
      const viewport = (): number => (phone ? window.innerHeight : listViewport(window.innerHeight))

      const paintHeading = (li: HTMLElement, h: PickHeading): void => {
        li.className = h.foldable ? 'pk-group pk-fold' : 'pk-group pk-fold locked'
        li.dataset.group = h.group
        li.setAttribute('role', 'treeitem')
        li.setAttribute('aria-level', '1')
        li.setAttribute('aria-expanded', String(h.open))
        li.setAttribute('aria-label', headingName(h))
        const caret = document.createElement('span'); caret.className = 'pk-caret'; caret.setAttribute('aria-hidden', 'true')
        caret.append(icons(h.open ? 'caret-down' : 'caret-right') ?? '')
        const name = document.createElement('span'); name.className = 'pk-group-label'; name.textContent = h.group
        const count = document.createElement('span'); count.className = 'pk-group-count'; count.textContent = String(h.count)
        li.replaceChildren(caret, name, count)
      }

      const plainHeading = (text: string): HTMLElement => {
        const hd = document.createElement('li'); hd.className = 'pk-group'; hd.setAttribute('role', 'presentation'); hd.textContent = text
        return hd
      }
      const ruleEl = (): HTMLElement => { const sep = document.createElement('li'); sep.className = 'pk-sep'; sep.setAttribute('role', 'presentation'); return sep }

      const itemEl = (k: number, line: PickEntry<T>): HTMLElement => {
        const { row, index: i } = line
        const li = document.createElement('li')
        li.id = `pk-opt-${i}`
        li.className = row.featured ? 'pk-item featured' : 'pk-item'
        li.setAttribute('role', folds ? 'treeitem' : 'option')
        if (folds) li.setAttribute('aria-level', String(line.level))
        // A virtual list draws a window of it: the reader is told where the row sits in the whole.
        if (virtual) { li.setAttribute('aria-setsize', String(rows.length)); li.setAttribute('aria-posinset', String(i + 1)) }
        li.dataset.index = String(i)
        li.dataset.line = String(k)
        const { type } = row.item
        const hue = type === 'human' ? undefined : normalizeHue(row.item.hue)
        if (hue !== undefined) { li.classList.add('hued'); li.style.setProperty('--pk-hue', String(hue)) }
        const ic = document.createElement('span'); ic.className = 'pk-icon'
        const letter = Array.from(typeof row.item.letter === 'string' ? row.item.letter.trim() : '')[0]
        if (type === 'human') { ic.classList.add('aid-person', 'aid-round'); const glyph = icons('user'); if (glyph) ic.append(glyph) }
        else if (letter) { ic.classList.add('letter'); if (type === 'soul') ic.classList.add('aid-round'); ic.textContent = letter }
        else { const glyph = row.item.icon ? icons(row.item.icon) : undefined; if (glyph) ic.append(glyph) }
        const text = document.createElement('span'); text.className = 'pk-text'
        const label = document.createElement('span'); label.className = 'pk-label'
        for (const run of row.runs) {
          if (run.hit) { const b = document.createElement('b'); b.textContent = run.text; label.append(b) }
          else label.append(document.createTextNode(run.text))
        }
        text.append(label)
        if (row.item.detail) { const dt = document.createElement('span'); dt.className = 'pk-detail'; dt.textContent = row.item.detail; text.append(dt) }
        if (numbered && i < PICK_NUMBERED) { const n = document.createElement('kbd'); n.className = 'pk-num'; n.textContent = String(i + 1); li.append(n) }
        // Past the ninth row of an agent list the number's place stays, so the engine column does not move.
        else if (numbered && agentList) { const n = document.createElement('span'); n.className = 'pk-num'; n.setAttribute('aria-hidden', 'true'); li.append(n) }
        if (many) { const box = document.createElement('span'); box.className = 'pk-check'; box.setAttribute('aria-hidden', 'true'); li.append(box) }
        // An agent list: the engine's icon in a fixed column before the avatar, and the emblem's slot kept at the right end.
        if (agentList) {
          const eng = document.createElement('span'); eng.className = 'pk-engine'
          if (row.item.engine && (type ?? 'agent') === 'agent') {
            const e = pickEngine(row.item.engine)
            const glyph = icons(e.icon) ?? icons('terminal-window')
            if (glyph) eng.append(glyph)
            eng.title = e.label; eng.setAttribute('role', 'img'); eng.setAttribute('aria-label', e.label)
          } else eng.setAttribute('aria-hidden', 'true')
          li.append(eng)
        }
        // An agent's row: [engine icon] [emblem OR letter] name; the emblem takes the letter's place. Another list keeps the emblem at the right end.
        const badge = row.item.emblem && type !== 'human' ? makeBadge?.(row.item.emblem) : undefined
        if (badge && type === 'soul') badge.classList.add('aid-round')
        if (badge && (agentList || type === 'soul')) li.append(badge, text)
        else {
          li.append(ic, text)
          if (badge) li.append(badge)
        }
        // A list with states: the state at the right end, in a column of its own (the identity stays at the left).
        if (stateColumn) {
          const st = document.createElement('span')
          if (row.item.state) {
            const m = stateMark(row.item.state)
            st.className = m.className; st.title = m.title; st.setAttribute('role', 'img'); st.setAttribute('aria-label', m.title)
            if (m.icon) { const g = icons(m.icon); if (g) st.append(g) }
            if (m.dim) li.classList.add('asleep')
          } else { st.className = 'pk-state'; st.setAttribute('aria-hidden', 'true') }
          li.append(st)
        }
        // The row's action bar at the right end: the person's pins and the "⋯" (out of the Tab order; Shift+F10 opens the menu).
        if (bars && !row.created) li.append(bars.holder(row.item))
        return li
      }

      /**
       * Opens a row's menu at its "⋯" (or at the given point): whole, or without the strip from the bar's "⋯". Nothing when the row
       * has no menu or is not drawn.
       */
      const openRowMenu = (item: PickItem<T> | undefined, strip: boolean, at?: { x: number; y: number }): void => {
        const more = item && bars?.more(item)
        if (!rowMenu || !menus || !item || !more) return
        // One read, before anything is written: where the menu goes.
        const r = at ?? (b => ({ x: b.left, y: b.bottom }))(more.getBoundingClientRect())
        const entries = rowMenu(item, r)
        if (entries.length === 0) return
        menus.open(r.x, r.y, leavingRows(entries, leave), more, strip ? spec.rowMenuSurface : barSurface)
      }

      /** The element of place `p` of `shown`: the line's (made once and kept in `els` while it is drawn), a heading or the rule. */
      const placeEl = (p: number, headingId: string): HTMLElement => {
        const place = shown[p]!
        if (place.kind === 'heading') return plainHeading(place.text)
        if (place.kind === 'sep') return ruleEl()
        const k = place.line
        const had = els.get(k)
        if (had) return had
        const line = lines[k]!
        let li: HTMLElement
        if (line.kind === 'group') { li = document.createElement('li'); li.id = headingId; li.dataset.line = String(k); paintHeading(li, line) }
        else li = itemEl(k, line)
        els.set(k, li)
        paintLine(k)
        return li
      }

      /** A virtual list: the rows of the window at `top`, between two spacers; the rows still in the window are kept as they are. */
      const drawWindow = (): void => {
        const w = rowWindow(top, viewport(), shown.length, rowPx)
        if (sameWindow(win, w)) return
        win = w
        for (const k of [...els.keys()]) if (at[k]! < w.start || at[k]! >= w.end) els.delete(k)
        const spacer = (h: number): HTMLElement => {
          const s = document.createElement('li'); s.className = 'pk-spacer'; s.setAttribute('role', 'presentation'); s.setAttribute('aria-hidden', 'true'); s.style.height = `${h}px`
          return s
        }
        const out: HTMLElement[] = [spacer(w.before)]
        for (let p = w.start; p < w.end; p++) out.push(placeEl(p, `pk-group-${p}`))
        out.push(spacer(w.after))
        list.replaceChildren(...out)
        bars?.sweep()
      }

      /** A virtual list: the scroll that shows line `k`, and the window drawn there. The scroll is written after the rows, never read back. */
      const showLine = (k: number, force = false): void => {
        const t = scrollToShow(at[k] ?? 0, top, viewport(), shown.length, rowPx)
        const moved = t !== top
        top = t
        drawWindow()
        if (moved || force) list.scrollTop = t
      }

      const select = (i: number, scroll = true): void => {
        const before = selected
        selected = i
        if (virtual && scroll) showLine(i)
        paintLine(before)
        paintLine(i)
        if (!virtual && scroll) els.get(i)?.scrollIntoView({ block: 'nearest' })
      }

      /** The words when no line is left: still loading the first page, nothing at all, nothing for the text, nothing for the chips. */
      const emptyText = (): string => {
        if (page && !pager.started) return LOADING_TEXT
        const q = input.value.trim()
        if (q !== '') return `Nada para “${q}”.`
        if (on.size > 0) return NOTHING_FILTERED_TEXT
        return spec.emptyText ?? NOTHING_TEXT
      }

      // `kept` is the heading just toggled: its element stays in the document while the rest is drawn again around it, so a
      // screen reader following the active descendant hears the new state. `stay`: a page came in, so a virtual list keeps its
      // scroll (the person may be reading far from the selected row).
      const draw = (keep?: PickSpot<T>, kept?: HTMLElement, stay = false): void => {
        const featured = !page && spec.featured && filterByTags([spec.featured], tags, on).length > 0 ? spec.featured : undefined
        const ranked = typed && input.value.trim() !== '' ? [] : page ? pagedRows(items, input.value) : rankPicks(featured, filterByTags(items, tags, on), input.value)
        const made = !many && spec.create && input.value.trim() !== '' ? spec.create(input.value) : undefined
        if (made) ranked.push({ item: made, featured: false, runs: [{ text: made.label, hit: false }], created: true })
        lines = pickLines(ranked, input.value, folds)
        rows = lines.flatMap(l => (l.kind === 'item' ? [l.row] : []))
        const wasVirtual = virtual
        virtual = !folds && (page !== undefined || lines.length >= PICK_VIRTUAL_MIN)
        list.classList.toggle('virtual', virtual)
        ;({ rows: shown, at } = displayRows(lines, folds !== undefined, virtual))
        els = new Map()
        win = undefined
        for (const child of [...list.children]) if (child !== kept) child.remove()
        if (lines.length === 0) {
          empty.textContent = items.length === 0 && !spec.featured && !page && on.size === 0 ? (spec.emptyText ?? NOTHING_TEXT) : emptyText()
          empty.hidden = false
          input.removeAttribute('aria-activedescendant')
          top = 0
          bars?.sweep()
          paintMarks()
          return
        }
        empty.hidden = true
        numbered = input.value === '' && !many && !typed
        agentList = hasEngineColumn(items, spec.featured)
        stateColumn = hasStateColumn(items, spec.featured)
        selected = reselectLine(lines, keep)
        if (virtual) {
          // Coming from a plain drawing the list's scroll is not ours yet: start from the top and write it.
          if (!wasVirtual) top = 0
          if (stay && wasVirtual) { drawWindow(); list.scrollTop = top } else showLine(selected, true)
          paintMarks()
          return
        }
        // New lines go before the kept heading until its turn comes, and after it from there on.
        let before: HTMLElement | null = kept ?? null
        let headings = 0
        shown.forEach((place, p) => {
          const line = place.kind === 'line' ? lines[place.line] : undefined
          const id = line?.kind === 'group' ? `pk-group-${headings++}` : ''
          if (place.kind === 'line' && line?.kind === 'group' && kept?.id === id) {
            kept.dataset.line = String(place.line)
            paintHeading(kept, line)
            els.set(place.line, kept)
            before = null
            return
          }
          list.insertBefore(placeEl(p, id), before)
        })
        input.removeAttribute('aria-activedescendant')
        for (const k of els.keys()) paintLine(k)
        bars?.sweep()
        paintMarks()
      }

      // ---- pages (`spec.page`) ----
      /** Asks for a page when one is due: the first of an ask, or the next when the window nears the end. One at a time. */
      const pump = (): void => {
        if (!page || done || rereading) return
        const near = win === undefined || win.end >= shown.length - PICK_PAGE_AHEAD
        const r = pagerNext(pager, near)
        pager = r.state
        if (!r.ask) return
        const { gen, cursor } = r.ask
        page({ query: input.value, tags: [...on], ...(cursor !== undefined ? { cursor } : {}) }).then(got => {
          if (done) return
          const s = pagerSettle(pager, gen, got.next)
          pager = s.state
          if (s.fresh) {
            items = [...items, ...got.items]
            for (const item of got.items) known.set(item.value, item)
            draw(spotOf(lines[selected]), undefined, true)
          }
          if (stale) void reread(); else pump()
        }, (err: unknown) => {
          if (done) return
          console.error('pick: a page failed', err)
          const s = pagerFail(pager, gen)
          pager = s.state
          if (s.fresh && items.length === 0) { empty.textContent = FAILED_TEXT; empty.hidden = false }
          pump()
        })
      }
      /** A new text or new chips: the pages start over, and an answer still on its way is dropped when it comes. */
      const restartPages = (): void => {
        pager = pagerReset(pager)
        items = []
        top = 0
        draw()
        pump()
      }

      // ---- what the rows show changed (`spec.onDidChange`) ----
      let stale = false
      let rereading = false
      /** The pages read so far, asked again and put in the place of the old ones; a request already out goes first. */
      const reread = async (): Promise<void> => {
        if (!page || done) return
        if (rereading || pager.inFlight !== undefined) { stale = true; return }
        stale = false
        if (!pager.started) { pump(); return }
        rereading = true
        const { gen } = pager
        const got = await rereadPages(page, { query: input.value, tags: [...on] }, items.length, () => !done && pager.gen === gen)
          .catch((err: unknown) => { console.error('pick: the pages could not be read again', err); return undefined })
        rereading = false
        if (done) return
        if (got) {
          items = got.items
          for (const item of got.items) known.set(item.value, item)
          pager = { gen, started: true, ...(got.next !== undefined ? { cursor: got.next } : {}), done: got.next === undefined }
          draw(spotOf(lines[selected]), undefined, true)
        }
        if (stale) void reread(); else pump()
      }
      const heard = spec.onDidChange?.(() => { if (done) return; if (page) void reread(); else bars?.refresh() })
      signal.addEventListener('abort', () => heard?.dispose())

      // Opens or closes the group of a heading line; the selection goes to (or stays on) it and the scroll stays put.
      const fold = (i: number, closed: boolean): void => {
        const line = lines[i]
        if (!folds || line?.kind !== 'group' || !line.foldable) return
        if (closed !== line.open) { select(i, false); return } // already as asked
        const scrolled = list.scrollTop
        folds.set(line.group, closed)
        draw({ group: line.group }, els.get(i))
        list.scrollTop = scrolled
      }

      input.addEventListener('input', () => { if (page) restartPages(); else draw(spotOf(lines[selected])) }, { signal })
      input.addEventListener('keydown', ev => {
        // Shift+F10 and the menu key: the menu of the row under the cursor.
        if (rowMenu && !ev.isComposing && isRowMenuKey(ev)) {
          ev.preventDefault()
          if (lines[selected]?.kind === 'item') openRowMenu((lines[selected] as PickEntry<T>).row.item, true)
          return
        }
        // Keys of the selected heading. A side key with a modifier, or any key of an IME composition, is the field's.
        const modified = ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey
        const closed = ev.isComposing || (modified && ev.key !== 'Enter') ? undefined : foldKey(lines[selected], ev.key, input.value)
        if (closed !== undefined) {
          ev.preventDefault()
          if (!(ev.key === 'Enter' && ev.repeat)) fold(selected, closed) // a held Enter toggles once
          return
        }
        switch (ev.key) {
          case 'Home': case 'End':
            if (modified || ev.isComposing) break // Shift+Home selects the field's text
            ev.preventDefault(); if (lines.length) select(moveLine(lines, selected, ev.key)); if (many) paintMarks(); pump(); break
          case 'ArrowDown': case 'ArrowUp': case 'PageDown': case 'PageUp':
            ev.preventDefault(); if (lines.length) select(moveLine(lines, selected, ev.key)); if (many) paintMarks(); pump(); break
          case 'Enter': {
            ev.preventDefault()
            if (many) { confirm(); break }
            const line = lines[selected]
            if (line?.kind === 'item') choose(line.index)
            break
          }
          case ' ':
            if (!many || ev.ctrlKey || ev.altKey || ev.metaKey || ev.isComposing) break
            ev.preventDefault(); toggle(selected); break
          case 'Escape': ev.preventDefault(); ev.stopPropagation(); settle(back()); break
          case 'Tab': ev.preventDefault(); break // the field is the only stop
          default: {
            if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.isComposing) break
            // The digits choose a row only where the rows wear numbers; a many box or a typed one draws none, so a digit there is text.
            const n = many || typed ? undefined : numberedRow(ev.key, input.value, rows.length)
            if (n !== undefined) { ev.preventDefault(); choose(n) }
          }
        }
      }, { signal })
      // Esc raised by the browser itself (the keydown above normally takes it first).
      d.addEventListener('cancel', ev => { ev.preventDefault(); settle(back()) }, { signal })
      // A click on the backdrop lands on the dialog element itself, never on a child.
      d.addEventListener('mousedown', ev => { if (ev.target === d) { ev.preventDefault(); settle({ kind: 'close' }) } }, { signal })
      // The visible ✕ closes the whole card (as the backdrop does); Esc alone steps back first.
      d.querySelector<HTMLButtonElement>('.pk-x')!.addEventListener('click', () => settle({ kind: 'close' }), { signal })
      // Choosing with the mouse must not move the focus out of the field.
      list.addEventListener('mousedown', ev => ev.preventDefault(), { signal })
      tagsBox.addEventListener('mousedown', ev => ev.preventDefault(), { signal })
      tagsBox.addEventListener('click', ev => {
        const chip = (ev.target as HTMLElement).closest<HTMLButtonElement>('button.pk-tag')
        const id = chip?.dataset.tag
        if (!chip || id === undefined) return
        on = toggleTag(on, id)
        chip.setAttribute('aria-pressed', String(on.has(id)))
        if (page) restartPages(); else draw(spotOf(lines[selected]))
      }, { signal })
      // A virtual list draws its window again at most once a frame while it scrolls, and only then; the scroll is read first.
      list.addEventListener('scroll', () => {
        if (!virtual || frame) return
        frame = requestAnimationFrame(() => {
          frame = 0
          if (done || !virtual) return
          top = list.scrollTop
          drawWindow()
          pump()
        })
      }, { signal, passive: true })
      list.addEventListener('click', ev => {
        const heading = (ev.target as HTMLElement).closest<HTMLElement>('li.pk-fold')
        if (heading) {
          const k = Number(heading.dataset.line)
          const line = lines[k]
          if (line?.kind === 'group') fold(k, line.open)
          return
        }
        const li = (ev.target as HTMLElement).closest<HTMLElement>('li.pk-item')
        if (!li) return
        // The row's bar acts alone: it neither chooses nor marks.
        if ((ev.target as HTMLElement).closest('.pk-bar')) return
        if (!many) { choose(Number(li.dataset.index)); return }
        select(Number(li.dataset.line), false)
        toggle(Number(li.dataset.index))
      }, { signal })
      if (rowMenu) {
        // The right button on a row: its menu at the pointer.
        list.addEventListener('contextmenu', ev => {
          const li = (ev.target as HTMLElement).closest<HTMLElement>('li.pk-item')
          if (!li) return
          ev.preventDefault()
          select(Number(li.dataset.line), false)
          openRowMenu(rows[Number(li.dataset.index)]?.item, true, { x: ev.clientX, y: ev.clientY })
        }, { signal })
        // A menu gives the focus back to the bar's button when it closes: the box's keys live in the field, so the focus goes on there.
        list.addEventListener('focusin', ev => { if ((ev.target as HTMLElement).closest('.pk-bar')) input.focus() }, { signal })
        list.addEventListener('dblclick', ev => { if ((ev.target as HTMLElement).closest('.pk-bar')) ev.stopImmediatePropagation() }, { signal })
      }
      if (many) {
        // A double click confirms with the row marked (its two clicks left the mark as it was).
        list.addEventListener('dblclick', ev => {
          const li = (ev.target as HTMLElement).closest<HTMLElement>('li.pk-item')
          const row = li ? rows[Number(li.dataset.index)] : undefined
          if (!row) return
          if (!marks.has(row.item.value)) marks = toggleMark(marks, row.item.value)
          confirm()
        }, { signal })
        foot.addEventListener('mousedown', ev => ev.preventDefault(), { signal })
        confirmBtn.addEventListener('click', confirm, { signal })
      }

      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
      if (page) { draw(); pump(); return }
      void (async () => {
        try {
          items = typeof spec.items === 'function' ? await spec.items() : spec.items
        } catch (err) {
          console.error('pick: the list failed', err)
          if (!done) { empty.textContent = FAILED_TEXT; empty.hidden = false }
          return
        }
        if (done) return
        draw(ctx.previous ? { item: ctx.previous as PickItem<T> } : undefined)
        // The item picked before may be below the fold of a long tree.
        if (folds && ctx.previous) els.get(selected)?.scrollIntoView({ block: 'nearest' })
      })()
    })
  }
}
