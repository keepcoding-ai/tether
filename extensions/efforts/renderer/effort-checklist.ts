// The effort's checklist in the pane: two trees ("Marcos" and "Fica para você") with their progress. A click, Enter or Space on a
// step takes it to its next state (the daemon's `check`, signed by the connection); on a group it only opens or closes it, which
// is the person's own and lives in the pane's params. The rows are kept by step id and changed in place, so an event never takes
// the focus, the scroll or a click halfway; a step asked for and not yet read again shows (and advances from) what was asked.
import { tierOf } from '../../regency/renderer/layout-rules.ts'
import { CHECK_LIST_LABEL, CHECK_LISTS, CHECK_STATE_LABEL, countChecklist, type CheckList, type Checklist, type CheckState } from '../checklist-rules.ts'
import { el } from './dom.ts'
import { checkKey, checkRows, closedOf, closedParams, keepFocus, nextState, tallyText, withStates, type CheckRow } from './effort-checklist-rules.ts'
import { PLACES, type EffortActs, type EffortRead } from './effort-rules.ts'
import { createSection, type Section } from './effort-section.ts'
import { glyph } from './glyphs.ts'

export interface ChecklistDeps {
  acts: EffortActs
  /** Keeps the closed groups in the pane's params. */
  keep(params: Record<string, unknown>): void
  /** How many reads of the effort have started: the last one's number. */
  reads(): number
  /** Reads the effort again (one read that starts after this call). */
  reread(): void
}

export interface ChecklistSection {
  section: Section
  /** The closed groups of a restored pane. */
  restore(params: unknown): void
  /** What the read of this number gave. */
  update(r: EffortRead, read: number): void
  dispose(): void
}

/** A step the person moved: the state to show until a read that started after the daemon's answer (`after`) tells the truth. */
interface Asked { want: CheckState; saved?: CheckState; busy: boolean; after: number }

interface Row { element: HTMLElement; paint(r: CheckRow): void }

function createRow(id: string): Row {
  const element = el('div', 'ef-cl-row')
  element.setAttribute('role', 'treeitem')
  element.dataset.item = id
  element.tabIndex = -1
  const mark = el('span', 'ef-cl-mark')
  const text = el('span', 'ef-cl-text')
  const count = el('span', 'ef-cl-n')
  element.append(mark, text, count)
  let drawn = ''
  return {
    element,
    paint({ item, group, open, tally, level, pos, size }) {
      const state = CHECK_STATE_LABEL[item.state]
      const sign = group ? 'caret-down' : item.state === 'doing' ? 'play' : item.state === 'done' ? 'check' : ''
      if (drawn !== `${group} ${sign}`) {
        drawn = `${group} ${sign}`
        mark.replaceChildren(...(sign === '' ? [] : [glyph(sign)]))
      }
      element.classList.toggle('group', group)
      element.dataset.state = item.state
      element.style.setProperty('--ck-level', String(level - 1))
      if (text.textContent !== item.text) text.textContent = item.text
      count.textContent = group ? tallyText(tally) : item.state === 'doing' ? state : ''
      count.hidden = count.textContent === ''
      const attrs: Record<string, string | undefined> = {
        'aria-level': String(level), 'aria-posinset': String(pos), 'aria-setsize': String(size),
        'aria-expanded': group ? String(open) : undefined,
        'aria-checked': group ? undefined : item.state === 'done' ? 'true' : item.state === 'doing' ? 'mixed' : 'false',
        'aria-label': group ? `${item.text}: ${state}, ${tallyText(tally)}` : `${item.text}: ${state}`,
        title: group ? (open ? 'Fechar o grupo' : 'Abrir o grupo') : `${state}; clique para marcar como ${CHECK_STATE_LABEL[nextState(item.state)]}`,
      }
      for (const [k, v] of Object.entries(attrs)) { if (v === undefined) element.removeAttribute(k); else if (element.getAttribute(k) !== v) element.setAttribute(k, v) }
    },
  }
}

export function createChecklist(deps: ChecklistDeps): ChecklistSection {
  const section = createSection(PLACES.checklist, 'Checklist', 'clique num passo para mudar o estado')
  section.element.hidden = true
  section.body.classList.add('ef-cl')

  let effort = ''
  let last: Checklist = { agent: [], user: [] }
  let counts = countChecklist(last)
  let closed = new Set<string>()
  const asked = new Map<string, Asked>()
  const nodes = new Map<string, Row>()

  const makeList = (list: CheckList) => {
    const box = el('section', 'ef-cl-list')
    box.dataset.list = list
    box.hidden = true
    const head = el('div', 'ef-cl-h')
    const count = el('span', 'ef-cl-count')
    head.append(el('h3', 'ef-cl-t', CHECK_LIST_LABEL[list]), count)
    const tree = el('div', 'ef-cl-tree')
    tree.setAttribute('role', 'tree')
    tree.setAttribute('aria-label', CHECK_LIST_LABEL[list])
    box.append(head, tree)
    section.body.append(box)
    const v = { box, count, tree, rows: [] as CheckRow[], tab: undefined as string | undefined }
    tree.addEventListener('click', ev => { const id = rowId(ev); if (id !== undefined) act(v.rows, id) })
    tree.addEventListener('focusin', ev => { const id = rowId(ev); if (id !== undefined) { v.tab = id; setTab() } })
    tree.addEventListener('keydown', ev => {
      if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return
      const id = rowId(ev)
      const k = id === undefined ? undefined : checkKey(v.rows, id, ev.key)
      if (id === undefined || k === undefined) return
      ev.preventDefault()
      // A held key must not run a step through its states.
      if (k === 'act') { if (!ev.repeat) act(v.rows, id) }
      else if ('go' in k) nodes.get(k.go)?.element.focus()
      else fold(id, k.fold)
    })
    return v
  }
  const rowId = (ev: Event): string | undefined => (ev.target as HTMLElement).closest<HTMLElement>('.ef-cl-row')?.dataset.item
  const views = { agent: makeList('agent'), user: makeList('user') }

  // ---- the gestures ------------------------------------------------------------------------------

  const act = (rows: readonly CheckRow[], id: string): void => {
    const row = rows.find(r => r.item.id === id)
    if (!row) return
    if (row.group) { fold(id, !row.open); return }
    const a: Asked = asked.get(id) ?? { want: row.item.state, busy: false, after: 0 }
    a.want = nextState(a.want)
    asked.set(id, a)
    paint()
    if (!a.busy) void send(id, a)
  }

  /** One request at a time for a step: clicks meanwhile only move `want`, and the last one is sent after the answer. */
  const send = async (id: string, a: Asked): Promise<void> => {
    a.busy = true
    let ok = true
    do {
      const state = a.want
      ok = await deps.acts.act('check', { effort, op: 'set', item: id, state })
      if (ok) a.saved = state
    } while (ok && a.want !== a.saved)
    a.busy = false
    if (!ok) {
      // Back to the last state the daemon took; with none, to what was read.
      if (a.saved === undefined) asked.delete(id)
      else a.want = a.saved
    }
    a.after = deps.reads()
    paint()
    deps.reread()
  }

  const fold = (id: string, open: boolean): void => {
    if (open) closed.delete(id)
    else closed.add(id)
    deps.keep(closedParams(closed, last))
    paint()
  }

  // ---- the drawing -------------------------------------------------------------------------------

  /** One row of each tree is in the Tab order: the last focused one, else the first. */
  const setTab = (): void => {
    for (const list of CHECK_LISTS) {
      const v = views[list]
      const tab = v.rows.some(r => r.item.id === v.tab) ? v.tab : v.rows[0]?.item.id
      for (const r of v.rows) nodes.get(r.item.id)!.element.tabIndex = r.item.id === tab ? 0 : -1
    }
  }

  const paint = (): void => {
    const shown = withStates(last, new Map([...asked].map(([id, a]) => [id, a.want])))
    const count = asked.size === 0 ? counts : countChecklist(shown)
    const focused = section.body.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.item : undefined
    // A focused step that goes away gives the focus to a neighbour in its own list; one that moved to the other list keeps it.
    const before = CHECK_LISTS.map(l => views[l].rows.map(r => r.item.id)).find(ids => focused !== undefined && ids.includes(focused)) ?? []
    for (const list of CHECK_LISTS) {
      const v = views[list]
      v.rows = checkRows(shown[list], closed)
      v.box.hidden = v.rows.length === 0
      v.count.textContent = tallyText(count[list])
    }
    const after = CHECK_LISTS.flatMap(l => views[l].rows.map(r => r.item.id))
    const keep = new Set(after)
    for (const [id, row] of nodes) if (!keep.has(id)) { row.element.remove(); nodes.delete(id) }
    for (const list of CHECK_LISTS) {
      const v = views[list]
      v.rows.forEach((r, i) => {
        let row = nodes.get(r.item.id)
        if (!row) { row = createRow(r.item.id); nodes.set(r.item.id, row) }
        row.paint(r)
        if (v.tree.children[i] !== row.element) v.tree.insertBefore(row.element, v.tree.children[i] ?? null)
      })
    }
    section.element.hidden = after.length === 0
    const target = focused === undefined ? undefined : keepFocus(before, focused, after)
    const node = target === undefined ? undefined : nodes.get(target)?.element
    if (node && node !== document.activeElement) node.focus({ preventScroll: true })
    setTab()
  }

  // The tier is the pane's (its width, by the ruler of four), written on the section: on the pane's root it would turn on the
  // Workbench's own layouts (`.ef-wb[data-tier]`).
  const resize = new ResizeObserver(() => { const w = deps.acts.root.clientWidth; if (w > 0) section.element.dataset.tier = tierOf(w) })
  resize.observe(deps.acts.root)

  return {
    section,
    restore(params) { closed = closedOf(params) },
    update(r, read) {
      effort = r.effort.id
      last = r.checklist ?? { agent: [], user: [] }
      counts = r.checklistCount ?? countChecklist(last)
      for (const [id, a] of asked) if (!a.busy && read > a.after) asked.delete(id)
      paint()
    },
    dispose() { resize.disconnect() },
  }
}
