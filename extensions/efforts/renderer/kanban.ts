// The Kanban: five columns in the order of the statuses. A column with nobody in the chosen desk is drawn narrow. `update`
// reconciles the cards, so an event that moves one card touches that card only.
import { STATUS_LABEL, STATUSES, type Status, type Summary } from '../rules.ts'
import { card, clickHowOf, drawSig, fitLabelRows, howOf, type DrawCtx } from './card.ts'
import { el, reconcile } from './dom.ts'
import { glyph } from './glyphs.ts'
import type { OpenHow } from './host.ts'
import { neighbourCard } from './effort-rules.ts'
import { columnCount, type Column } from './workbench-rules.ts'

export interface KanbanView {
  element: HTMLElement
  update(columns: readonly Column[], narrowed: boolean, onlyDecisions: boolean, ctx: DrawCtx, allDone: boolean): void
  refit(): void
}

interface Col { root: HTMLElement; count: HTMLElement; body: HTMLElement; none: HTMLElement; more: HTMLButtonElement }

export function createKanban(open: (id: string, how: OpenHow) => void, toggleAllDone: () => void): KanbanView {
  const element = el('div', 'ef-board')
  const cols = new Map<Status, Col>()
  for (const status of STATUSES) {
    const root = el('section', 'ef-col')
    root.dataset.status = status
    root.setAttribute('aria-label', STATUS_LABEL[status])
    const h = el('h3')
    const count = el('span', 'ef-col-n')
    h.append(el('span', 'ef-col-t', STATUS_LABEL[status]), count)
    const body = el('div', 'ef-col-body')
    const none = el('p', 'ef-colnone')
    none.hidden = true
    const more = el('button', 'ef-more')
    more.type = 'button'
    more.hidden = true
    more.addEventListener('click', () => { toggleAllDone() })
    root.append(h, body, none, more)
    element.append(root)
    cols.set(status, { root, count, body, none, more })
  }

  const byId = (target: EventTarget | null): string | undefined => (target as HTMLElement | null)?.closest<HTMLElement>('.ef-card')?.dataset.effort
  element.addEventListener('click', ev => { const id = byId(ev.target); const how = id ? clickHowOf(ev) : undefined; if (id && how) open(id, how) })
  element.addEventListener('keydown', ev => {
    if (ev.target !== (ev.target as HTMLElement).closest('.ef-card')) return
    const id = byId(ev.target)
    if (!id) return
    if (ev.key === 'Enter') { ev.preventDefault(); open(id, howOf(ev)) }
    else if (ev.key === ' ') { ev.preventDefault(); open(id, howOf(ev, true)) }
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      // Within the column: the cards in the order drawn.
      const ids = Array.from((ev.target as HTMLElement).parentElement?.querySelectorAll<HTMLElement>(':scope > .ef-card') ?? []).map(c => c.dataset.effort ?? '')
      const next = neighbourCard(ids, id, ev.key)
      if (next && next !== id) {
        ev.preventDefault()
        element.querySelector<HTMLElement>(`.ef-card[data-effort="${CSS.escape(next)}"]`)?.focus()
      }
    }
  })

  function update(columns: readonly Column[], narrowed: boolean, onlyDecisions: boolean, ctx: DrawCtx, allDone: boolean): void {
    element.style.gridTemplateColumns = columns.map(c => (c.empty ? '84px' : 'minmax(150px, 1fr)')).join(' ')
    for (const c of columns) {
      const v = cols.get(c.status)!
      v.root.classList.toggle('empty', c.empty)
      v.count.textContent = columnCount(c, narrowed)
      v.count.title = narrowed && c.total > 0 ? `${c.filtered} de ${c.total} com o filtro` : ''
      const built = reconcile<Summary>(v.body, c.cards, s => s.id, s => drawSig(s, ctx), s => card(s, ctx))
      if (built.length > 0) fitLabelRows(v.body)
      v.none.hidden = !(narrowed && c.total > 0 && c.filtered === 0)
      v.none.textContent = onlyDecisions && c.filtered === 0 ? 'Nenhuma decisão aqui' : 'Nenhum com esse filtro'
      const showMore = c.status === 'done' && (c.hidden > 0 || (allDone && c.filtered > 0))
      v.more.hidden = !showMore
      if (showMore) v.more.replaceChildren(document.createTextNode(allDone ? 'Só os de hoje' : `Ver todos (${c.hidden} mais)`), glyph('caret-down'))
    }
  }
  return { element, update, refit: () => { fitLabelRows(element) } }
}
