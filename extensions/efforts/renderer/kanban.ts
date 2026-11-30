// The Kanban: five columns in the order of the statuses. A column with nobody in the chosen desk is drawn narrow. Each tier draws it
// its own way (CSS by `data-tier`): mobile shows one column at a time under a tab per state; tablet wraps the columns with someone and
// folds the empty ones into a thin rail; desktop shows the five; wide adds the effort's now and next to each card. `update`
// reconciles the cards, so an event that moves one card touches that card only.
import { STATUS_LABEL, STATUSES, type Status, type Summary } from '../rules.ts'
import type { Tier } from '../../regency/renderer/layout-rules.ts'
import { activeTab, kanbanUsesTabs } from './board-rules.ts'
import { card, drawSig, fitLabelRows, howOf, type DrawCtx } from './card.ts'
import { el, reconcile } from './dom.ts'
import { glyph } from './glyphs.ts'
import type { OpenHow } from './host.ts'
import { neighbourCard } from './effort-rules.ts'
import { columnCount, type Column } from './workbench-rules.ts'

export interface KanbanView {
  element: HTMLElement
  update(columns: readonly Column[], narrowed: boolean, onlyDecisions: boolean, ctx: DrawCtx, allDone: boolean, view?: { tier: Tier; tab?: Status }): void
  refit(): void
}

interface Tab { btn: HTMLButtonElement; count: HTMLElement }
interface Col { root: HTMLElement; count: HTMLElement; body: HTMLElement; none: HTMLElement; more: HTMLButtonElement }

export function createKanban(open: (id: string, how: OpenHow) => void, toggleAllDone: () => void, pickTab: (status: Status) => void = () => { /* no memory */ }): KanbanView {
  const element = el('div', 'ef-board')
  const strip = el('div', 'ef-col-tabs')
  strip.setAttribute('role', 'tablist')
  const tabs = new Map<Status, Tab>()
  for (const status of STATUSES) {
    const btn = el('button', 'ef-col-tab')
    btn.type = 'button'
    btn.setAttribute('role', 'tab')
    btn.dataset.status = status
    const count = el('span', 'ef-col-tab-n')
    btn.append(el('span', 'ef-col-tab-t', STATUS_LABEL[status]), count)
    btn.addEventListener('click', () => { pickTab(status) })
    strip.append(btn)
    tabs.set(status, { btn, count })
  }
  element.append(strip)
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
  element.addEventListener('click', ev => { const id = byId(ev.target); if (id) open(id, howOf(ev)) })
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

  function update(columns: readonly Column[], narrowed: boolean, onlyDecisions: boolean, ctx: DrawCtx, allDone: boolean, view?: { tier: Tier; tab?: Status }): void {
    const mobile = kanbanUsesTabs(view?.tier ?? 'desktop')
    const open = activeTab(columns, view?.tab)
    for (const c of columns) {
      const v = cols.get(c.status)!
      v.root.classList.toggle('empty', c.empty)
      v.root.classList.toggle('active', c.status === open)
      const t = tabs.get(c.status)!
      t.count.textContent = columnCount(c, narrowed)
      t.btn.setAttribute('aria-selected', String(c.status === open))
      t.btn.classList.toggle('empty', c.empty)
      v.count.textContent = columnCount(c, narrowed)
      v.count.title = narrowed && c.total > 0 ? `${c.filtered} de ${c.total} com o filtro` : ''
      const built = reconcile<Summary>(v.body, c.cards, s => s.id, s => `${drawSig(s, ctx)}${s.next ?? ''}`, s => richCard(s, ctx))
      if (built.length > 0) fitLabelRows(v.body)
      const filteredOut = narrowed && c.total > 0 && c.filtered === 0
      v.none.hidden = !(filteredOut || (mobile && c.status === open && c.cards.length === 0))
      v.none.textContent = !filteredOut ? 'Nenhuma frente aqui' : onlyDecisions ? 'Nenhuma decisão aqui' : 'Nenhum com esse filtro'
      const showMore = c.status === 'done' && (c.hidden > 0 || (allDone && c.filtered > 0))
      v.more.hidden = !showMore
      if (showMore) v.more.replaceChildren(document.createTextNode(allDone ? 'Só os de hoje' : `Ver todos (${c.hidden} mais)`), glyph('caret-down'))
    }
  }
  /** The card of the other tiers plus what only the wide one shows: the effort's next step, and its now when a decision took that line. */
  function richCard(s: Summary, ctx: DrawCtx): HTMLElement {
    const c = card(s, ctx)
    const extra = el('div', 'ef-wide-only')
    if (s.openDecisions > 0 && s.now) extra.append(el('div', 'ef-ln', `Agora: ${s.now}`))
    if (s.next) extra.append(el('div', 'ef-ln', `Próximo: ${s.next}`))
    if (extra.childElementCount > 0) c.insertBefore(extra, c.querySelector('.ef-ev'))
    return c
  }
  return { element, update, refit: () => { fitLabelRows(element) } }
}
