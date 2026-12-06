// The search of a channel's pane (Ctrl+F or the header's lupa): the conversation itself is the filter. One smart field sits at the top
// of the conversation; while it holds something to look for, the pane draws only the speeches that match (find-rules.ts keepRows),
// under their day separators, with the typed words marked by the CSS highlight (no node is changed for it). Older pages are asked
// for one after the other until the history ends or the next key. A hit is selected by a click or the arrows; Enter, Esc or a double
// click ends the search and the pane brings the selected speech into view (or gives the conversation back where it was).
// Cost: one pass over the held rows per search (a row list and a filtered redraw of the hits, debounced), never per key; the marks
// are made only for the hits that come into view.
import {
  compileText, counterLabel, enterTarget, exitPlan, findMatches, isEmptyQuery, keepRows, keepSelection, moveSelection, NO_FLAGS, parseQuery, EMPTY_QUERY,
  type ExitPlan, type FindFlags, type FindQuery, type Saved, type TextMatcher,
} from './find-rules.ts'
import { glyph } from './glyphs.ts'
import { FIND_TEXT } from './texts.ts'
import type { Row } from './view-model.ts'

/** The wait after the last key before the search runs. */
export const FIND_DEBOUNCE_MS = 150
/** The most older pages one search asks for before it offers "Continuar buscando" (50 lines a page). */
export const FIND_PAGES_MAX = 200
/** A page that brought nothing (another load was running): the wait before asking again, and how many times. */
const STALL_MS = 120
const STALL_MAX = 8

export interface FindBarDeps {
  /** Where the bar goes (as its first child): the conversation's column. */
  host: HTMLElement
  /** The box of the drawn speeches (`.ch-msg[data-seq]`). */
  msgs: HTMLElement
  /** The seqs of the pinned speeches (for the 📌 of the field). */
  pinned: () => ReadonlySet<number>
  /** Whether the channel has older lines than the held ones, and the first held one (to tell whether a page came). */
  more: () => boolean
  firstSeq: () => number | undefined
  loadOlder: () => Promise<void>
  disposed: () => boolean
  /** Where the conversation is now (taken when the filter begins, so the search can give it back). */
  position: () => Saved
  /** Draws the conversation again through `filter` (the pane's paint), and with 'end' puts it at the end of what it draws. */
  repaint: (anchor: 'end' | 'keep') => void
  /** The search ended: the pane draws the whole conversation and does what the plan says. */
  leave: (plan: ExitPlan) => void
  /** The search opened or closed (the header's button follows). */
  changed: (open: boolean) => void
  /** Where the focus goes on closing when the place it came from is gone. */
  fallbackFocus: () => void
}

export interface FindBar {
  readonly element: HTMLElement
  open(): void
  /** Ends the search taking the selection (the plan decides: the selected speech, or the conversation as it was). */
  close(): void
  isOpen(): boolean
  /** Whether the conversation must be drawn through `filter` now. */
  isFiltering(): boolean
  /** The rows of the filtered conversation; the count and the hits are made here, from the rows the pane just built. */
  filter(rows: readonly Row[]): Row[]
  /** The conversation was drawn: the selection, the marks and the counter follow. */
  painted(): void
  dispose(): void
}

/** The one highlight every pane's search paints into (the registry is the document's): each pane adds and takes away only its own ranges. */
let shared: Highlight | undefined
function highlight(): Highlight | undefined {
  if (typeof CSS === 'undefined' || typeof Highlight === 'undefined' || !('highlights' in CSS)) return undefined
  if (!shared) { shared = new Highlight(); CSS.highlights.set('ch-find', shared) }
  return shared
}

/** The ranges the matcher finds in the text of a speech, across its nodes (a word split by a bold run is one range). */
function rangesIn(speech: Element, matcher: TextMatcher): Range[] {
  const nodes: Text[] = []
  const starts: number[] = []
  let text = ''
  const walk = document.createTreeWalker(speech, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) { starts.push(text.length); nodes.push(n as Text); text += (n as Text).data }
  const at = (off: number, end: boolean): { node: Text; off: number } | undefined => {
    for (let i = 0; i < nodes.length; i++) {
      const from = starts[i]!
      const to = from + nodes[i]!.data.length
      if (end ? off > from && off <= to : off >= from && off < to) return { node: nodes[i]!, off: off - from }
    }
    return undefined
  }
  const out: Range[] = []
  for (const [a, b] of matcher.ranges(text)) {
    const s = at(a, false)
    const e = at(b, true)
    if (!s || !e) continue
    const r = document.createRange()
    r.setStart(s.node, s.off)
    r.setEnd(e.node, e.off)
    out.push(r)
  }
  return out
}

export function createFindBar(d: FindBarDeps): FindBar {
  const root = document.createElement('div')
  root.className = 'ch-find'
  root.hidden = true
  root.setAttribute('role', 'search')
  const field = document.createElement('div')
  field.className = 'ch-find-field'
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'ch-find-input'
  input.placeholder = FIND_TEXT.placeholder
  input.setAttribute('aria-label', FIND_TEXT.label)
  input.autocomplete = 'off'
  input.spellcheck = false
  const toggle = (cls: string, text: string, tip: string): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `ch-find-tg ${cls}`
    b.textContent = text
    b.title = tip
    b.setAttribute('aria-label', tip)
    b.setAttribute('aria-pressed', 'false')
    return b
  }
  const tgCase = toggle('ch-find-case', 'Aa', FIND_TEXT.caseTip)
  const tgWord = toggle('ch-find-word', 'ab', FIND_TEXT.wordTip)
  const tgRegex = toggle('ch-find-regex', '.*', FIND_TEXT.regexTip)
  field.append(input, tgCase, tgWord, tgRegex)
  const count = document.createElement('span')
  count.className = 'ch-find-count'
  count.setAttribute('role', 'status')
  count.setAttribute('aria-live', 'polite')
  const status = document.createElement('span')
  status.className = 'ch-find-status'
  status.textContent = FIND_TEXT.searching
  status.hidden = true
  const older = document.createElement('button')
  older.type = 'button'
  older.className = 'ch-btn ch-find-older'
  older.textContent = FIND_TEXT.older
  older.title = FIND_TEXT.olderTip
  older.hidden = true
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'ch-find-close'
  closeBtn.append(glyph('x'))
  closeBtn.title = FIND_TEXT.close
  closeBtn.setAttribute('aria-label', FIND_TEXT.close)
  const step = (icon: 'caret-up' | 'caret-down', tip: string): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ch-find-step'
    b.append(glyph(icon))
    b.title = tip
    b.setAttribute('aria-label', tip)
    return b
  }
  const prevBtn = step('caret-up', FIND_TEXT.prevTip)
  const nextBtn = step('caret-down', FIND_TEXT.nextTip)
  root.append(field, count, status, older, prevBtn, nextBtn, closeBtn)
  d.host.prepend(root)

  let flags: FindFlags = NO_FLAGS
  let query: FindQuery = EMPTY_QUERY
  let matcher: TextMatcher | undefined
  let invalid = false
  /** Whether the conversation is being drawn through the filter (a query with something to look for). */
  let filtering = false
  let hits: number[] = []
  let selected: number | undefined
  /** Where the conversation was when the filter began. */
  let saved: Saved | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Each search (and each key) takes a number: the loop of older pages ends when it is no longer the current one. */
  let gen = 0
  let seeking = false
  let returnTo: HTMLElement | null = null

  // ---------- the marks of the words (only for the hits in view) ----------

  const marks = new Map<Element, Range[]>()
  let io: IntersectionObserver | undefined
  const unmark = (row: Element): void => {
    const rs = marks.get(row)
    if (!rs) return
    const h = highlight()
    for (const r of rs) h?.delete(r)
    marks.delete(row)
  }
  const clearMarks = (): void => {
    for (const row of [...marks.keys()]) unmark(row)
    io?.disconnect()
  }
  function markRow(row: Element): void {
    if (!matcher || marks.has(row)) return
    const speech = row.querySelector('.ch-speech')
    const h = highlight()
    if (!speech || !h) return
    const rs = rangesIn(speech, matcher)
    marks.set(row, rs)
    for (const r of rs) h.add(r)
  }
  function observeRows(): void {
    clearMarks()
    if (!matcher || typeof IntersectionObserver === 'undefined') return
    io ??= new IntersectionObserver(entries => {
      for (const e of entries) { if (e.isIntersecting) markRow(e.target); else unmark(e.target) }
    }, { root: d.msgs, rootMargin: '300px 0px' })
    for (const row of d.msgs.querySelectorAll<HTMLElement>(':scope > .ch-msg')) io.observe(row)
  }

  // ---------- the bar ----------

  const rowOf = (seq: number): HTMLElement | null => d.msgs.querySelector<HTMLElement>(`:scope > .ch-msg[data-seq="${seq}"]`)

  function markSelected(): void {
    d.msgs.querySelector('.ch-find-sel')?.classList.remove('ch-find-sel')
    if (selected !== undefined) rowOf(selected)?.classList.add('ch-find-sel')
  }

  function paintBar(): void {
    count.textContent = invalid ? FIND_TEXT.badRegex : counterLabel(hits.length, !filtering, selected === undefined ? undefined : hits.indexOf(selected) + 1)
    count.classList.toggle('bad', invalid)
    status.hidden = !seeking
    const at = selected === undefined ? -1 : hits.indexOf(selected)
    prevBtn.hidden = nextBtn.hidden = !filtering || invalid || hits.length === 0
    prevBtn.disabled = at <= 0
    nextBtn.disabled = at >= hits.length - 1
    older.hidden = !filtering || seeking || !d.more()
    for (const [b, on] of [[tgCase, flags.caseSensitive], [tgWord, flags.word], [tgRegex, flags.regex]] as const) {
      b.classList.toggle('on', on)
      b.setAttribute('aria-pressed', String(on))
    }
  }

  function select(seq: number | undefined): void {
    selected = seq
    markSelected()
    paintBar()
    if (seq !== undefined) rowOf(seq)?.scrollIntoView({ block: 'nearest' })
  }

  // ---------- the search ----------

  /** Asks for older pages, one by one, until the history ends, the next search starts or the cap is reached. */
  async function seekOlder(mine: number): Promise<void> {
    if (seeking || !filtering) return
    seeking = true
    paintBar()
    let pages = 0
    let stalls = 0
    try {
      while (mine === gen && !d.disposed() && filtering && d.more() && pages < FIND_PAGES_MAX) {
        const first = d.firstSeq()
        await d.loadOlder()
        if (mine !== gen || d.disposed()) return
        if (d.firstSeq() === first) {
          if (++stalls > STALL_MAX) break
          await new Promise(r => setTimeout(r, STALL_MS))
          continue
        }
        stalls = 0
        pages++
      }
    } finally {
      // A newer search takes over `seeking` itself: only the one that is still current gives it back.
      if (mine === gen) { seeking = false; if (!d.disposed() && !root.hidden) paintBar() }
    }
  }

  function run(): void {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    const q = parseQuery(input.value)
    const c = compileText(q.text, flags)
    if (!c.ok) { invalid = true; paintBar(); return }
    invalid = false
    query = q
    matcher = c.matcher
    const was = filtering
    filtering = !isEmptyQuery(q)
    gen++
    // A search that takes over from one that was asking for pages: the old loop ends at its next look, this one starts when it has.
    seeking = false
    if (!filtering) {
      hits = []
      selected = undefined
      clearMarks()
      const plan = exitPlan(undefined, saved, was)
      saved = undefined
      paintBar()
      if (was) d.leave(plan)
      return
    }
    if (!was) saved = d.position()
    d.repaint('end')
    void seekOlder(gen)
  }

  function leaveWith(target: number | undefined): void {
    if (root.hidden) return
    if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    gen++
    seeking = false
    const plan = exitPlan(target, saved, filtering)
    filtering = false
    hits = []
    selected = undefined
    saved = undefined
    query = EMPTY_QUERY
    matcher = undefined
    invalid = false
    clearMarks()
    root.hidden = true
    const back = returnTo
    returnTo = null
    d.changed(false)
    d.leave(plan)
    if (plan.kind === 'reveal') return
    if (back && back.isConnected) back.focus({ preventScroll: true })
    else d.fallbackFocus()
  }

  const onInput = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    // A key cancels the pages being asked for: the loop looks at the number before each page.
    gen++
    seeking = false
    timer = setTimeout(run, FIND_DEBOUNCE_MS)
  }
  input.addEventListener('input', onInput)

  input.addEventListener('keydown', ev => {
    if (ev.isComposing) return
    if (ev.key === 'Enter') {
      ev.preventDefault(); ev.stopPropagation()
      if (timer !== undefined) run()
      leaveWith(filtering ? enterTarget(hits, selected) : undefined)
    } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      ev.preventDefault(); ev.stopPropagation()
      if (timer !== undefined) run()
      stepBy(ev.key === 'ArrowUp' ? -1 : 1)
    }
  })
  // Esc ends the search from the field or from a speech of the filtered conversation (a menu or a box that took it first has marked it).
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || ev.defaultPrevented || root.hidden) return
    const t = ev.target
    if (!(t instanceof Node) || !(root.contains(t) || d.msgs.contains(t))) return
    ev.preventDefault(); ev.stopPropagation()
    leaveWith(selected)
  }
  d.host.addEventListener('keydown', onKey)

  const flip = (b: HTMLButtonElement, key: keyof FindFlags): void => {
    b.addEventListener('click', () => {
      flags = { ...flags, [key]: !flags[key] }
      run()
      paintBar()
      input.focus({ preventScroll: true })
    })
  }
  flip(tgCase, 'caseSensitive')
  flip(tgWord, 'word')
  flip(tgRegex, 'regex')
  closeBtn.addEventListener('click', () => leaveWith(selected))
  const stepBy = (dir: 1 | -1): void => {
    if (timer !== undefined) run()
    select(moveSelection(hits, selected, dir))
    input.focus({ preventScroll: true })
  }
  prevBtn.addEventListener('click', () => stepBy(-1))
  nextBtn.addEventListener('click', () => stepBy(1))
  older.addEventListener('click', () => { gen++; void seekOlder(gen) })

  // A click on a hit selects it (the field keeps the keys); a double click ends the search on it.
  const hitOf = (ev: Event): { seq: number; interactive: boolean } | undefined => {
    if (root.hidden || !filtering || !(ev.target instanceof Element)) return undefined
    const row = ev.target.closest<HTMLElement>('.ch-msg')
    if (!row || row.parentElement !== d.msgs) return undefined
    return { seq: Number(row.dataset.seq), interactive: ev.target.closest('a, button, input, textarea, .ch-pill') !== null }
  }
  const onClick = (ev: MouseEvent): void => {
    const h = hitOf(ev)
    if (!h || h.interactive) return
    select(h.seq)
    if (window.getSelection()?.isCollapsed !== false) input.focus({ preventScroll: true })
  }
  const onDouble = (ev: MouseEvent): void => {
    const h = hitOf(ev)
    if (!h || h.interactive) return
    leaveWith(h.seq)
  }
  d.msgs.addEventListener('click', onClick)
  d.msgs.addEventListener('dblclick', onDouble)

  return {
    element: root,
    open() {
      if (root.hidden) {
        const a = document.activeElement
        returnTo = a instanceof HTMLElement && a !== document.body && !root.contains(a) ? a : null
        root.hidden = false
        paintBar()
        d.changed(true)
      }
      input.focus()
      input.select()
    },
    close: () => leaveWith(selected),
    isOpen: () => !root.hidden,
    isFiltering: () => !root.hidden && filtering,
    filter(rows) {
      const say = rows.filter((r): r is Extract<Row, { kind: 'say' }> => r.kind === 'say' && !r.deleted)
      hits = findMatches(say, query, matcher, { now: Date.now(), pinned: d.pinned() })
      return keepRows(rows, new Set(hits))
    },
    painted() {
      if (root.hidden) return
      if (!filtering) { paintBar(); return }
      selected = keepSelection(hits, selected)
      markSelected()
      observeRows()
      paintBar()
    },
    dispose() {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      gen++
      seeking = false
      clearMarks()
      io = undefined
      input.removeEventListener('input', onInput)
      d.host.removeEventListener('keydown', onKey)
      d.msgs.removeEventListener('click', onClick)
      d.msgs.removeEventListener('dblclick', onDouble)
    },
  }
}
