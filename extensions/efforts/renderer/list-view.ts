// The List: one row per effort (Title, Owner, Status, Decision, Labels, Desk, Touched), sorted by clicking a header. The time
// column is read again by `tick` (the pane's one clock); the rows are reconciled like the cards.
import { STATUS_LABEL, type Summary } from '../rules.ts'
import { clip, codeMark, decisionMark, deskTag, drawSig, clickHowOf, fitLabelRows, howOf, labelRow, ownerBlock, type DrawCtx } from './card.ts'
import { el, reconcile } from './dom.ts'
import type { OpenHow } from './host.ts'
import { relativeTime, type Sort, type SortKey } from './workbench-rules.ts'

export interface ListView {
  element: HTMLElement
  update(rows: readonly Summary[], sort: Sort, ctx: DrawCtx, emptyText: string, now: Date): void
  tick(now: Date): void
  refit(): void
}

const HEADS: readonly { key: SortKey; text: string }[] = [
  { key: 'title', text: 'Título' }, { key: 'owner', text: 'Dono' }, { key: 'status', text: 'Status' }, { key: 'decision', text: 'Decisão' },
  { key: 'labels', text: 'Labels' }, { key: 'desk', text: 'Mesa' }, { key: 'updated', text: 'Mexido' },
]

export function createList(open: (id: string, how: OpenHow) => void, sortBy: (key: SortKey) => void): ListView {
  const element = el('div', 'ef-listwrap')
  const table = el('table', 'ef-tb')
  const thead = el('thead')
  const hr = el('tr')
  const buttons = new Map<SortKey, HTMLButtonElement>()
  for (const h of HEADS) {
    const th = el('th')
    const b = el('button', 'ef-th')
    b.type = 'button'
    b.dataset.sort = h.key
    b.append(el('span', '', h.text), el('span', 'ef-th-dir'))
    b.addEventListener('click', () => { sortBy(h.key) })
    th.append(b)
    hr.append(th)
    buttons.set(h.key, b)
  }
  thead.append(hr)
  const tbody = el('tbody')
  const empty = el('p', 'ef-listnone')
  empty.hidden = true
  table.append(thead, tbody)
  element.append(table, empty)

  const byId = (target: EventTarget | null): string | undefined => (target as HTMLElement | null)?.closest<HTMLElement>('tr.ef-row')?.dataset.effort
  tbody.addEventListener('click', ev => { const id = byId(ev.target); const how = id ? clickHowOf(ev) : undefined; if (id && how) open(id, how) })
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

  const cell = (cls: string, ...kids: (Node | undefined)[]): HTMLElement => {
    const td = el('td', cls)
    td.append(...kids.filter((k): k is Node => k !== undefined))
    return td
  }
  const row = (s: Summary, ctx: DrawCtx, now: Date): HTMLElement => {
    const tr = el('tr', 'ef-row')
    tr.tabIndex = 0
    tr.dataset.effort = s.id
    tr.dataset.status = s.status
    const ago = cell('ef-c-ago', document.createTextNode(relativeTime(s.updated, now)))
    ago.dataset.iso = s.updated
    ago.title = new Date(s.updated).toLocaleString('pt-BR')
    tr.append(
      cell('ef-c-title', el('span', 'ef-c-title-tx', s.title), clip(s), codeMark(ctx.codeSignalOf?.(s))),
      cell('ef-c-owner', ownerBlock(s, ctx)),
      cell('ef-c-status', el('span', 'ef-badge', STATUS_LABEL[s.status])),
      cell('ef-c-dec', decisionMark(s) ?? (s.now ? el('span', 'ef-c-now', s.now) : el('span', 'ef-mut', '—'))),
      cell('ef-c-labels', labelRow(s.labels, ctx) ?? el('span', 'ef-mut', '—')),
      cell('ef-c-desk', deskTag(s, ctx)),
      ago,
    )
    return tr
  }

  return {
    element,
    update(rows, sort, ctx, emptyText, now) {
      for (const [key, b] of buttons) {
        const on = key === sort.key
        b.parentElement!.setAttribute('aria-sort', on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none')
        b.lastElementChild!.textContent = on ? (sort.dir === 'asc' ? '▲' : '▼') : ''
      }
      const built = reconcile<Summary>(tbody, rows, s => s.id, s => drawSig(s, ctx), s => row(s, ctx, now))
      if (built.length > 0) fitLabelRows(tbody)
      empty.hidden = rows.length > 0
      empty.textContent = emptyText
    },
    tick(now) {
      for (const td of Array.from(tbody.querySelectorAll<HTMLElement>('td.ef-c-ago'))) td.textContent = relativeTime(td.dataset.iso ?? '', now)
    },
    refit: () => { fitLabelRows(tbody) },
  }
}
