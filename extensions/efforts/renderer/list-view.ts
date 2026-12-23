// The List: one row per effort (Title, Status, Owner, Decision, Labels, Desk, Touched; the wide tier adds Now), sorted by clicking a header.
// Each tier shows its own columns (CSS by `data-tier`, columns in board-rules.ts): mobile turns each row into a card. The time
// column is read again by `tick` (the pane's one clock); the rows are reconciled like the cards.
import { STATUS_LABEL, type Summary } from '../rules.ts'
import { checklistMark, clip, codeMark, decisionMark, deskTag, drawSig, fitLabelRows, howOf, labelRow, ownerBlock, type DrawCtx } from './card.ts'
import { createDoneBox, type DoneActs } from './done-box.ts'
import { el, reconcile } from './dom.ts'
import type { OpenHow } from './host.ts'
import type { ListColumn } from './board-rules.ts'
import { relativeTime, type DoneView, type Sort, type SortKey } from './workbench-rules.ts'

export interface ListView {
  element: HTMLElement
  update(rows: readonly Summary[], sort: Sort, ctx: DrawCtx, emptyText: string, now: Date, done: DoneView): void
  tick(now: Date): void
  refit(): void
}

/** `key` absent: a column the list does not sort by (Now). */
const HEADS: readonly { col: ListColumn; key?: SortKey; text: string }[] = [
  { col: 'title', key: 'title', text: 'Título' }, { col: 'status', key: 'status', text: 'Estado' }, { col: 'owner', key: 'owner', text: 'Dono' },
  { col: 'decision', key: 'decision', text: 'Decisão' }, { col: 'now', text: 'Agora' },
  { col: 'labels', key: 'labels', text: 'Etiquetas' }, { col: 'desk', key: 'desk', text: 'Mesa' }, { col: 'updated', key: 'updated', text: 'Mexido' },
]

export function createList(open: (id: string, how: OpenHow) => void, sortBy: (key: SortKey) => void, doneActs: DoneActs): ListView {
  const element = el('div', 'ef-listwrap')
  const table = el('table', 'ef-tb')
  const thead = el('thead')
  const hr = el('tr')
  const buttons = new Map<SortKey, HTMLButtonElement>()
  for (const h of HEADS) {
    const th = el('th')
    th.dataset.col = h.col
    hr.append(th)
    const key = h.key
    if (!key) { th.append(el('span', 'ef-th ef-th-plain', h.text)); continue }
    const b = el('button', 'ef-th')
    b.type = 'button'
    b.dataset.sort = key
    b.append(el('span', '', h.text), el('span', 'ef-th-dir'))
    b.addEventListener('click', () => { sortBy(key) })
    th.append(b)
    buttons.set(key, b)
  }
  thead.append(hr)
  const tbody = el('tbody')
  const empty = el('p', 'ef-listnone')
  empty.hidden = true
  table.append(thead, tbody)
  const doneBox = createDoneBox(doneActs)
  element.append(table, empty, doneBox.element)

  const byId = (target: EventTarget | null): string | undefined => (target as HTMLElement | null)?.closest<HTMLElement>('tr.ef-row')?.dataset.effort
  tbody.addEventListener('click', ev => { const id = byId(ev.target); if (id) open(id, howOf(ev)) })
  tbody.addEventListener('keydown', ev => {
    if (ev.target !== (ev.target as HTMLElement).closest('tr.ef-row')) return
    const id = byId(ev.target)
    if (!id) return
    if (ev.key === 'Enter') { ev.preventDefault(); open(id, howOf(ev)) }
    else if (ev.key === ' ') { ev.preventDefault(); open(id, howOf(ev, true)) }
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      const row = ev.target as HTMLElement
      const next = ev.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling
      if (next instanceof HTMLElement) { ev.preventDefault(); next.focus() }
    }
  })

  const cell = (col: ListColumn, cls: string, ...kids: (Node | undefined)[]): HTMLElement => {
    const td = el('td', cls)
    td.dataset.col = col
    td.append(...kids.filter((k): k is Node => k !== undefined))
    return td
  }
  const row = (s: Summary, ctx: DrawCtx, now: Date): HTMLElement => {
    const tr = el('tr', 'ef-row')
    tr.tabIndex = 0
    tr.dataset.effort = s.id
    tr.dataset.status = s.status
    const ago = cell('updated', 'ef-c-ago', document.createTextNode(relativeTime(s.updated, now)))
    ago.dataset.iso = s.updated
    ago.title = new Date(s.updated).toLocaleString('pt-BR')
    tr.append(
      cell('title', 'ef-c-title', el('span', 'ef-c-title-tx', s.title), clip(s), checklistMark(s), codeMark(ctx.codeSignalOf?.(s))),
      cell('status', 'ef-c-status', el('span', 'ef-badge', STATUS_LABEL[s.status])),
      cell('owner', 'ef-c-owner', ownerBlock(s, ctx)),
      cell('decision', 'ef-c-dec', decisionMark(s) ?? (s.now ? el('span', 'ef-c-now', s.now) : el('span', 'ef-mut', '—'))),
      cell('now', 'ef-c-agora', s.now ? el('span', 'ef-c-now', s.now) : el('span', 'ef-mut', '—')),
      cell('labels', 'ef-c-labels', labelRow(s.labels, ctx) ?? el('span', 'ef-mut', '—')),
      cell('desk', 'ef-c-desk', deskTag(s, ctx)),
      ago,
    )
    return tr
  }

  return {
    element,
    update(rows, sort, ctx, emptyText, now, done) {
      for (const [key, b] of buttons) {
        const on = key === sort.key
        b.parentElement!.setAttribute('aria-sort', on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none')
        b.lastElementChild!.textContent = on ? (sort.dir === 'asc' ? '▲' : '▼') : ''
      }
      const built = reconcile<Summary>(tbody, rows, s => s.id, s => drawSig(s, ctx), s => row(s, ctx, now))
      if (built.length > 0) fitLabelRows(tbody)
      empty.hidden = rows.length > 0 || done.total > 0
      empty.textContent = emptyText
      doneBox.update(done, now)
    },
    tick(now) {
      doneBox.tick(now)
      for (const td of Array.from(tbody.querySelectorAll<HTMLElement>('td.ef-c-ago'))) td.textContent = relativeTime(td.dataset.iso ?? '', now)
    },
    refit: () => { fitLabelRows(tbody) },
  }
}
