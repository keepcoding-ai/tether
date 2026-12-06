// The search bar of a channel's pane (Ctrl+F): a small bar at the top of the conversation. It reads the held lines (find-rules.ts),
// marks the matching speeches with a class (no repaint of the conversation per keystroke: the typing is debounced and the marks are
// one pass over the drawn rows) and walks them. Older pages are asked for only by the person's word ("Procurar em mensagens mais
// antigas") or by going "previous" past the oldest match.
import { counterLabel, findMatches, indexOfSeq, isEmptyQuery, parseQuery, startIndex, stepIndex, type FindLine, type FindQuery } from './find-rules.ts'
import { FIND_TEXT } from './texts.ts'

/** The wait after the last key before the search runs. */
export const FIND_DEBOUNCE_MS = 150
/** The most older pages one "procurar em mensagens mais antigas" asks for. */
export const FIND_PAGES_MAX = 10

export interface FindBarDeps {
  /** Where the bar goes (as its first child): the conversation's column. */
  host: HTMLElement
  /** The box of the drawn speeches (`.ch-msg[data-seq]`). */
  msgs: HTMLElement
  lines: () => readonly FindLine[]
  /** Whether the channel has older lines than the held ones. */
  more: () => boolean
  loadOlder: () => Promise<void>
  disposed: () => boolean
  /** Where the focus goes on closing when the place it came from is gone. */
  fallbackFocus: () => void
}

export interface FindBar {
  readonly element: HTMLElement
  open(): void
  close(): void
  isOpen(): boolean
  /** The conversation was drawn again (a line came, older ones came): marks and counter follow. */
  repainted(): void
  dispose(): void
}

export function createFindBar(d: FindBarDeps): FindBar {
  const root = document.createElement('div')
  root.className = 'ch-find'
  root.hidden = true
  root.setAttribute('role', 'search')
  const input = document.createElement('input')
  input.type = 'search'
  input.className = 'ch-find-input'
  input.placeholder = FIND_TEXT.placeholder
  input.setAttribute('aria-label', FIND_TEXT.label)
  input.autocomplete = 'off'
  input.spellcheck = false
  const count = document.createElement('span')
  count.className = 'ch-find-count'
  count.setAttribute('role', 'status')
  count.setAttribute('aria-live', 'polite')
  const btn = (cls: string, text: string, label: string): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = cls
    b.textContent = text
    b.title = label
    b.setAttribute('aria-label', label)
    return b
  }
  const prev = btn('ch-btn ch-find-prev', '↑', FIND_TEXT.prev)
  const next = btn('ch-btn ch-find-next', '↓', FIND_TEXT.next)
  const closeBtn = btn('ch-btn ch-find-close', '×', FIND_TEXT.close)
  const older = btn('ch-btn ch-find-older', FIND_TEXT.older, FIND_TEXT.older)
  older.hidden = true
  root.append(input, count, prev, next, closeBtn, older)
  d.host.prepend(root)

  let query: FindQuery = { text: '', author: '' }
  let matches: number[] = []
  let index = -1
  let timer: ReturnType<typeof setTimeout> | undefined
  let returnTo: HTMLElement | null = null
  let seeking = false
  let note = ''
  /** The rows holding a mark now (cleared by the next one: no search through the whole box to clean). */
  let marked: HTMLElement[] = []

  const rowOf = (seq: number): HTMLElement | null => d.msgs.querySelector<HTMLElement>(`:scope > .ch-msg[data-seq="${seq}"]`)

  function paintMarks(): void {
    for (const r of marked) r.classList.remove('ch-find-hit', 'ch-find-cur')
    marked = []
    if (matches.length === 0) return
    const hits = new Set(matches)
    const cur = matches[index]
    for (const r of d.msgs.querySelectorAll<HTMLElement>(':scope > .ch-msg')) {
      const seq = Number(r.dataset.seq)
      if (!hits.has(seq)) continue
      r.classList.add('ch-find-hit')
      if (seq === cur) r.classList.add('ch-find-cur')
      marked.push(r)
    }
  }

  function paintBar(): void {
    const empty = isEmptyQuery(query)
    count.textContent = note !== '' ? note : counterLabel(index, matches.length, empty)
    older.hidden = empty || !d.more() || seeking
    older.disabled = seeking
    prev.disabled = next.disabled = matches.length === 0
  }

  function reveal(): void {
    const seq = matches[index]
    if (seq === undefined) return
    rowOf(seq)?.scrollIntoView({ block: 'center' })
  }

  function show(scroll: boolean): void {
    paintMarks()
    paintBar()
    if (scroll) reveal()
  }

  function run(): void {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    query = parseQuery(input.value)
    note = ''
    matches = findMatches(d.lines(), query)
    index = startIndex(matches.length)
    show(true)
  }

  async function seekOlder(): Promise<void> {
    if (seeking || isEmptyQuery(query) || !d.more()) return
    seeking = true
    let found = false
    const from = matches[index] ?? matches[0]
    note = FIND_TEXT.searching
    paintBar()
    try {
      for (let i = 0; i < FIND_PAGES_MAX && !d.disposed(); i++) {
        const first = d.lines()[0]?.seq
        await d.loadOlder()
        if (d.disposed()) return
        matches = findMatches(d.lines(), query)
        const older = from === undefined ? matches.length - 1 : matches.reduce((at, s, k) => (s < from ? k : at), -1)
        if (older >= 0) { found = true; index = older; note = ''; show(true); return }
        if (!d.more()) { note = FIND_TEXT.endOfHistory; return }
        if (d.lines()[0]?.seq === first) break
      }
      note = ''
    } finally {
      seeking = false
      if (!d.disposed() && !found) { index = indexOfSeq(matches, from); paintMarks(); paintBar() }
      else if (!d.disposed()) paintBar()
    }
  }

  function step(dir: 1 | -1): void {
    if (timer !== undefined) run()
    if (matches.length === 0) { if (dir === -1) void seekOlder(); return }
    // Going back past the oldest match with older lines unread: they are asked for, instead of wrapping to the newest.
    if (dir === -1 && index === 0 && d.more()) { void seekOlder(); return }
    note = ''
    index = stepIndex(index, matches.length, dir)
    show(true)
  }

  function close(): void {
    if (root.hidden) return
    if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    root.hidden = true
    matches = []
    index = -1
    query = { text: '', author: '' }
    note = ''
    paintMarks()
    const back = returnTo
    returnTo = null
    if (back && back.isConnected) back.focus({ preventScroll: true })
    else d.fallbackFocus()
  }

  input.addEventListener('input', () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(run, FIND_DEBOUNCE_MS)
  })
  root.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(); return }
    if (ev.key === 'Enter' && ev.target === input) { ev.preventDefault(); step(ev.shiftKey ? -1 : 1) }
  })
  prev.addEventListener('click', () => step(-1))
  next.addEventListener('click', () => step(1))
  closeBtn.addEventListener('click', () => close())
  older.addEventListener('click', () => void seekOlder())

  return {
    element: root,
    open() {
      if (root.hidden) {
        const a = document.activeElement
        returnTo = a instanceof HTMLElement && a !== document.body && !root.contains(a) ? a : null
        root.hidden = false
        paintBar()
      }
      input.focus()
      input.select()
    },
    close,
    isOpen: () => !root.hidden,
    repainted() {
      if (root.hidden || isEmptyQuery(query)) return
      const cur = matches[index]
      matches = findMatches(d.lines(), query)
      index = indexOfSeq(matches, cur)
      show(false)
    },
    dispose() { if (timer !== undefined) clearTimeout(timer); timer = undefined },
  }
}
