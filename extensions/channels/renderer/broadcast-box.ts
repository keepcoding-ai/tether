// The box "Quem recebe" of a broadcast's next message: the packs at the left, who receives at the right, one search over both. It
// edits its own copy of the packs and answers with it (Enter, "Pronto"), or with nothing (Esc, the x, a press outside). The rows are
// broadcast-rules.ts's; here they become a modal <dialog> in the list picker's look (its classes, app/renderer/door/picker.css).
//   - The keyboard lives in the search field: the arrows move the cursor of the current column (`aria-activedescendant`), Tab changes column.
//   - Rows are kept by key: a mark or an agent that changes state updates the rows that differ, and never makes the list again.
//   - Every row, headings included, is ROW_PX tall, so the place of a row is known without measuring: whatever comes or goes above, the
//     row under the cursor stays where it is on the screen.
import { glyph } from './glyphs.ts'
import {
  dropAsleep, giveBack, hitParts, includeAsleep, listRows, PACK_TEXT, packRows, resolvePacks, STATE_ONE, toggleAgent, togglePack,
  type AgentRow, type BroadcastAgent, type GiveBackRow, type HeadRow, type PackRow, type Packs, type Reach, type RoundIds, type RoundPack,
} from './broadcast-rules.ts'
import { el, warningEls } from './broadcast-view.ts'

const ROW_PX = 30
/** How many rows PageUp and PageDown walk. */
const PAGE_ROWS = 10

export type BoxColumn = 'packs' | 'list'

export interface BroadcastBoxOptions {
  packs: Packs
  /** The column with the keyboard. */
  column: BoxColumn
  /** Where the packs' cursor starts: a pack's key, or the start of one ("desk:" is the first desk). */
  at?: string
  /** Who the target may reach now: read at every paint, one walk. */
  agents(): readonly BroadcastAgent[]
  /** The groups of the earlier messages it offers, the newest message first. */
  groups(): readonly RoundPack[]
  roundIds: RoundIds
  /** The identity cells of an agent (engine, then emblem or letter). */
  cells(a: BroadcastAgent): HTMLElement[]
  /** Called once, with the box already gone: the packs she confirmed, or undefined when she left. */
  done(packs: Packs | undefined): void
}

export interface BroadcastBox {
  /** The box's own packs now. */
  readonly packs: Packs
  /** The agents or a round changed: the numbers and the rows follow, the cursor and the scroll stay. */
  refresh(): void
  /** Leaves with everything as it was. */
  close(): void
}

type Row = HeadRow | PackRow | AgentRow | GiveBackRow
interface Placed { key: string; row: Row }
/** A drawn row: `sig` is what its contents were made from, `count` the number that changes alone. */
interface Drawn { li: HTMLElement; sig: string; count?: HTMLElement }
interface Column {
  name: BoxColumn
  root: HTMLElement
  title: HTMLElement
  list: HTMLElement
  empty: HTMLElement
  rows: Placed[]
  drawn: Map<string, Drawn>
  cursor: string | undefined
}

interface PaintHow {
  /** Brings the cursor of the current column into view. */
  reveal?: boolean
  /** The search changed: both columns start again from their first row. */
  restart?: boolean
}

let serial = 0

const isItem = (p: Placed): boolean => p.row.kind !== 'head'

/** The rows with a stable key each; two headings with the same words (desks may share a name) are told apart by their order. */
function placed(rows: readonly Row[]): Placed[] {
  const seen = new Map<string, number>()
  return rows.map(row => {
    if (row.kind !== 'head') return { key: row.key, row }
    const n = seen.get(row.text) ?? 0
    seen.set(row.text, n + 1)
    return { key: `head:${n}:${row.text}`, row }
  })
}

const labelEl = (text: string, query: string): HTMLElement => {
  const out = el('span', 'pk-label')
  const [before, hit, after] = hitParts(text, query)
  if (hit) out.append(before, el('b', '', hit), after)
  else out.append(text)
  return out
}

export function openBroadcastBox(o: BroadcastBoxOptions): BroadcastBox {
  let packs = o.packs
  let reach: Reach | undefined
  let query = ''
  let active: BoxColumn = o.column
  let warned = ''
  let done = false
  const id = `bc-box-${++serial}`
  let rowSerial = 0

  const dialog = el('dialog', 'picker many bc-box')
  dialog.setAttribute('aria-label', PACK_TEXT.box.title)
  const head = el('div', 'pk-head')
  head.append(el('span', 'pk-title', PACK_TEXT.box.title))
  const field = el('div', 'pk-field')
  const lens = el('span', 'pk-lens')
  lens.append(glyph('magnifying-glass'))
  const input = el('input', '')
  input.type = 'text'
  input.placeholder = PACK_TEXT.box.placeholder
  input.spellcheck = false
  input.autocomplete = 'off'
  for (const [k, v] of [['role', 'combobox'], ['aria-expanded', 'true'], ['aria-autocomplete', 'list'], ['aria-label', PACK_TEXT.box.placeholder]] as const) input.setAttribute(k, v)
  const leave = el('button', 'ib pk-x')
  leave.type = 'button'
  leave.title = PACK_TEXT.box.leave
  leave.setAttribute('aria-label', PACK_TEXT.box.leave)
  leave.append(glyph('x'))
  field.append(lens, input, el('kbd', '', 'Esc'), leave)

  const column = (name: BoxColumn, label: string): Column => {
    const root = el('section', 'bc-col')
    root.dataset.col = name
    const title = el('h3', '', label)
    const empty = el('p', 'pk-empty')
    const list = el('ul', 'pk-list')
    list.id = `${id}-${name}`
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-multiselectable', 'true')
    list.setAttribute('aria-label', label)
    list.style.setProperty('--pk-row', `${ROW_PX}px`)
    root.append(title, empty, list)
    return { name, root, title, list, empty, rows: [], drawn: new Map(), cursor: undefined }
  }
  const columns: Record<BoxColumn, Column> = { packs: column('packs', PACK_TEXT.box.packs), list: column('list', PACK_TEXT.box.listLabel) }
  const cols = el('div', 'bc-cols')
  cols.append(columns.packs.root, columns.list.root)
  const warnings = el('div', 'bc-box-warn')
  const foot = el('div', 'pk-foot')
  const confirm = el('button', 'pk-confirm')
  confirm.type = 'button'
  foot.append(el('span', 'pk-hint', PACK_TEXT.box.hint), confirm)
  dialog.append(head, field, cols, warnings, foot)

  /** The contents of a row, made again only when what they say changed; the row's element and its marks stay. */
  const fill = (d: Drawn, row: Row): void => {
    const li = d.li
    if (row.kind === 'head') { if (d.sig !== row.text) { li.textContent = row.text; d.sig = row.text } return }
    if (row.kind !== 'giveBack') { li.classList.toggle('marked', row.on); li.setAttribute('aria-selected', String(row.on)) }
    if (row.kind === 'giveBack') {
      if (d.sig === row.label) return
      d.sig = row.label
      const ic = el('span', 'pk-icon')
      ic.append(glyph('arrow-counter-clockwise'))
      li.replaceChildren(ic, el('span', 'pk-text', row.label))
      return
    }
    const check = (): HTMLElement => { const c = el('span', 'pk-check'); c.setAttribute('aria-hidden', 'true'); return c }
    const text = el('span', 'pk-text')
    if (row.kind === 'pack') {
      const sig = JSON.stringify([row.label, query])
      if (d.sig !== sig || !d.count) {
        d.sig = sig
        d.count = el('span', 'bc-n')
        text.append(labelEl(row.label, query))
        if (row.pack.kind === 'state') li.dataset.st = row.pack.state
        li.replaceChildren(check(), ...(row.pack.kind === 'state' ? [el('span', 'bc-wdot')] : []), text, d.count)
      }
      if (d.count.textContent !== row.count) d.count.textContent = row.count
      return
    }
    const a = row.agent
    li.classList.toggle('out', row.by === 'minus')
    const sig = JSON.stringify([a.name, a.kind, a.state, row.detail, query])
    if (d.sig === sig) return
    d.sig = sig
    li.classList.toggle('asleep', a.state === 'asleep')
    text.append(labelEl(a.name, query))
    if (row.detail) text.append(el('span', 'pk-detail', row.detail))
    const state = el('span', `pk-state${a.state === 'live' ? ' idle' : a.state === 'suspended' ? ' suspended' : ''}`)
    if (a.state) { state.title = STATE_ONE[a.state]; state.setAttribute('role', 'img'); state.setAttribute('aria-label', STATE_ONE[a.state]) }
    if (a.state === 'suspended') state.append(glyph('bc-pause'))
    if (a.state === 'asleep') state.append(glyph('bc-moon'))
    li.replaceChildren(check(), ...o.cells(a), text, state)
  }

  const draw = (c: Column, rows: readonly Placed[]): void => {
    const keep = new Set(rows.map(r => r.key))
    for (const [key, d] of c.drawn) if (!keep.has(key)) { d.li.remove(); c.drawn.delete(key) }
    rows.forEach(({ key, row }, i) => {
      let d = c.drawn.get(key)
      if (!d) {
        const li = el('li', row.kind === 'head' ? 'pk-group' : row.kind === 'giveBack' ? 'pk-item act' : 'pk-item')
        li.id = `${id}-${++rowSerial}`
        li.setAttribute('role', row.kind === 'head' ? 'presentation' : 'option')
        if (row.kind !== 'head') li.dataset.key = key
        c.drawn.set(key, d = { li, sig: '' })
      }
      fill(d, row)
      if (row.kind !== 'head') d.li.classList.toggle('selected', key === c.cursor)
      const there = c.list.children[i]
      if (there !== d.li) c.list.insertBefore(d.li, there ?? null)
    })
  }

  /** The cursor's row when the one it was on is gone: the row that took its place. */
  const cursorIn = (c: Column, rows: readonly Placed[], how: PaintHow): string | undefined => {
    const items = rows.filter(isItem)
    if (!how.restart && c.cursor !== undefined && items.some(r => r.key === c.cursor)) return c.cursor
    const was = how.restart ? 0 : Math.max(0, c.rows.filter(isItem).findIndex(r => r.key === c.cursor))
    const i = Math.min(was, items.length - 1)
    // "Devolver" is never where the cursor lands by itself: a Space there would undo her marks.
    return (items[i]?.row.kind === 'giveBack' ? items[i + 1] ?? items[i] : items[i])?.key
  }

  const paintColumn = (c: Column, rows: Placed[], how: PaintHow): void => {
    const top = c.list.scrollTop, height = c.list.clientHeight
    const at = new Map(rows.map((r, i) => [r.key, i] as const))
    // The row that must not move on the screen: the cursor's when in view, else the first one in view that is still here.
    const first = Math.floor(top / ROW_PX)
    const old = c.rows.findIndex(r => r.key === c.cursor)
    const inView = old >= 0 && old * ROW_PX + ROW_PX > top && old * ROW_PX < top + height
    const still = (i: number): boolean => { const r = c.rows[i]; return r !== undefined && isItem(r) && r.row.kind !== 'giveBack' && at.has(r.key) }
    let anchor = inView && still(old) ? old : first
    while (anchor < c.rows.length && !still(anchor)) anchor++
    const moved = how.restart || anchor >= c.rows.length ? 0 : at.get(c.rows[anchor]!.key)! - anchor

    c.cursor = cursorIn(c, rows, how)
    draw(c, rows)
    c.rows = rows
    c.empty.hidden = rows.length > 0
    let next = how.restart ? 0 : top + moved * ROW_PX
    const cur = c.cursor === undefined ? undefined : at.get(c.cursor)
    if (how.reveal && c.name === active && cur !== undefined) {
      // "Devolver" stays stuck to the top of its list, over the rows that scroll under it.
      const stuck = rows[0]?.row.kind === 'giveBack' && cur > 0 ? ROW_PX : 0
      const y = cur * ROW_PX
      const from = cur > 0 && !isItem(rows[cur - 1]!) ? y - ROW_PX : y
      if (from - stuck < next) next = Math.max(0, from - stuck)
      else if (y + ROW_PX > next + height) next = y + ROW_PX - height
    }
    if (next !== top) c.list.scrollTop = next
  }

  const paintCursor = (): void => {
    for (const c of Object.values(columns)) c.root.classList.toggle('at', c.name === active)
    const c = columns[active]
    input.setAttribute('aria-controls', c.list.id)
    const li = c.cursor === undefined ? undefined : c.drawn.get(c.cursor)?.li
    if (li) input.setAttribute('aria-activedescendant', li.id)
    else input.removeAttribute('aria-activedescendant')
  }

  const paint = (how: PaintHow = {}): void => {
    const agents = o.agents()
    reach = resolvePacks(packs, agents, o.roundIds)
    const n = reach?.ids.length
    const title = [PACK_TEXT.box.list(n), ...(reach?.minus.length ? [PACK_TEXT.minus(reach.minus.length)] : []), ...(reach?.plus.length ? [PACK_TEXT.plus(reach.plus.length)] : [])]
    if (columns.list.title.dataset.said !== title.join(' ')) {
      columns.list.title.dataset.said = title.join(' ')
      columns.list.title.replaceChildren(title[0]!, ...title.slice(1).flatMap(t => [' ', el('small', '', t)]))
    }
    confirm.textContent = PACK_TEXT.box.done(n)
    // The lines go first: they take height from the columns, which is read next.
    const lines = reach ? warningEls(reach, act => {
      if (reach) change(act === 'dropAsleep' ? dropAsleep(packs, reach) : includeAsleep(packs))
    }) : []
    const said = lines.map(l => l.textContent).join('\n')
    if (said !== warned) { warned = said; warnings.replaceChildren(...lines) }
    const nothing = query.trim() === '' ? PACK_TEXT.box.empty : PACK_TEXT.box.noMatch
    columns.packs.empty.textContent = nothing
    columns.list.empty.textContent = reach ? nothing : PACK_TEXT.box.reading
    paintColumn(columns.packs, placed(packRows(packs, agents, reach, o.groups(), o.roundIds, query)), how)
    paintColumn(columns.list, placed(reach ? listRows(agents, reach, query) : []), how)
    paintCursor()
  }

  const change = (next: Packs, how: PaintHow = {}): void => { packs = next; paint(how) }

  const hit = (c: Column, key: string | undefined, how: PaintHow = {}): void => {
    const row = c.rows.find(r => r.key === key)?.row
    if (!row || row.kind === 'head') return
    if (row.kind === 'pack') change(togglePack(packs, row.pack), how)
    else if (row.kind === 'giveBack') change(giveBack(packs), how)
    else if (reach) change(toggleAgent(packs, reach, row.agent.id), how)
  }

  /** Moves the cursor of the current column: two rows change, nothing is resolved again. */
  const go = (to: (i: number, last: number) => number): void => {
    const c = columns[active]
    const items = c.rows.filter(isItem)
    if (items.length === 0) return
    const i = items.findIndex(r => r.key === c.cursor)
    if (c.cursor !== undefined) c.drawn.get(c.cursor)?.li.classList.remove('selected')
    c.cursor = items[Math.max(0, Math.min(items.length - 1, to(i, items.length - 1)))]!.key
    paintColumn(c, c.rows, { reveal: true })
    paintCursor()
  }

  const finish = (keep: boolean): void => {
    if (done) return
    done = true
    if (dialog.open) dialog.close()
    dialog.remove()
    o.done(keep ? packs : undefined)
  }

  dialog.addEventListener('keydown', ev => {
    if (ev.isComposing || ev.ctrlKey || ev.altKey || ev.metaKey) return
    switch (ev.key) {
      case 'Escape': ev.stopPropagation(); finish(false); break
      case 'Tab':
        active = active === 'packs' ? 'list' : 'packs'
        paintColumn(columns[active], columns[active].rows, { reveal: true })
        paintCursor()
        break
      // The key that opened the box, still held, neither confirms nor marks.
      case 'Enter': if (!ev.repeat) finish(true); break
      case ' ': if (!ev.repeat) hit(columns[active], columns[active].cursor, { reveal: true }); break
      case 'ArrowDown': go(i => i + 1); break
      case 'ArrowUp': go(i => i - 1); break
      case 'PageDown': go(i => i + PAGE_ROWS); break
      case 'PageUp': go(i => i - PAGE_ROWS); break
      // With Shift they select the field's text.
      case 'Home': if (ev.shiftKey) return; go(() => 0); break
      case 'End': if (ev.shiftKey) return; go((_, last) => last); break
      default: return
    }
    ev.preventDefault()
  })
  input.addEventListener('input', () => { query = input.value; paint({ restart: true }) })
  // The keyboard never leaves the field; a press on the backdrop lands on the dialog itself and leaves.
  dialog.addEventListener('mousedown', ev => {
    if (ev.target === input) return
    ev.preventDefault()
    if (ev.target === dialog) finish(false)
  })
  for (const c of Object.values(columns)) {
    c.list.addEventListener('click', ev => {
      const key = ev.target instanceof Element ? ev.target.closest<HTMLElement>('.pk-item')?.dataset.key : undefined
      if (key === undefined) return
      active = c.name
      c.cursor = key
      hit(c, key)
    })
  }
  leave.addEventListener('click', () => finish(false))
  confirm.addEventListener('click', () => finish(true))
  dialog.addEventListener('cancel', ev => { ev.preventDefault(); finish(false) })
  dialog.addEventListener('close', () => finish(false))

  document.body.append(dialog)
  dialog.showModal()
  input.focus()
  paint()
  const at = o.at
  if (at !== undefined) {
    const c = columns.packs
    const i = [c.rows.findIndex(r => r.key === at), c.rows.findIndex(r => isItem(r) && r.key.startsWith(at))].find(x => x >= 0)
    if (i !== undefined) {
      c.cursor = c.rows[i]!.key
      paintColumn(c, c.rows, {})
      // The row before it stays in sight: for the first of a section, its heading.
      c.list.scrollTop = Math.max(0, i - 1) * ROW_PX
      paintCursor()
    }
  }
  return { get packs() { return packs }, refresh: () => { if (!done) paint() }, close: () => finish(false) }
}
