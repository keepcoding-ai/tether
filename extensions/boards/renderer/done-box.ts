// The closed issues past the latest five (closed-rules.ts), in the closed column and under the list: "Ver todos (N)" opens in
// place "Últimos 7 dias" and "Arquivo" with "Reabrir" on each row, "Mostrar só 5" collapses. The pane's one click listener does
// the acts (`data-act`, and `data-open` on the row).
import { icon } from '../../../app/renderer/icons.ts'
import type { Summary } from '../../issues/schema.ts'
import { ownerAway } from '../../issues/away-rules.ts'
import { closedAtOf, type ClosedView } from '../closed-rules.ts'
import { titleButton, whenWord } from './card.ts'
import { el, reconcile, setHidden } from './dom.ts'

export interface DoneBox {
  element: HTMLElement
  update(view: ClosedView | undefined, now: number): void
}

export function createDoneBox(): DoneBox {
  const element = el('div', 'bd-done')
  element.hidden = true
  const button = (cls: string, act: string): HTMLButtonElement => {
    const b = el('button', cls)
    b.type = 'button'
    b.dataset.act = act
    return b
  }
  const none = el('p', 'bd-kz', 'Nada nos últimos 7 dias')
  const toggle = button('bd-more', 'done-all')
  const recentHead = el('div', 'bd-done-sep')
  const recent = el('div')
  const oldHead = el('div', 'bd-done-sep')
  const old = el('div')
  const older = button('bd-more', 'done-older')
  element.append(none, toggle, recentHead, recent, oldHead, old, older)

  const row = (s: Summary, when: string): HTMLElement => {
    const r = el('div', 'bd-dr')
    const main = titleButton('bd-dr-t', s)
    main.dataset.open = s.id
    const text = el('div', 'bd-dr-main')
    text.append(main, el('span', 'bd-dim', `${ownerAway(s) ?? (s.ownerName || 'sem dono')}, ${when}`))
    const re = button('bd-btn', 'done-reopen')
    re.dataset.id = s.id
    re.textContent = 'Reabrir'
    re.setAttribute('aria-label', `Reabrir ${s.title}`)
    r.append(text, re)
    return r
  }
  const head = (into: HTMLElement, title: string, note: string): void => { into.replaceChildren(el('span', '', title), el('small', '', note)) }

  return {
    element,
    update(v, now) {
      setHidden(element, !v || !(v.link || v.noneRecent))
      if (!v) return
      const open = v.open
      setHidden(none, !v.noneRecent)
      setHidden(toggle, !v.link)
      toggle.replaceChildren(icon(open ? 'caret-up' : 'caret-down'), el('span', '', open ? 'Mostrar só 5' : v.total === undefined ? 'Ver todos' : `Ver todos (${v.total})`))
      setHidden(recentHead, !open || v.recent.length === 0)
      head(recentHead, 'Últimos 7 dias', v.recentComplete ? String(v.recent.length) : '')
      setHidden(oldHead, !open || !(v.older.length > 0 || v.hasOlder))
      head(oldHead, 'Arquivo', v.archivedTotal === undefined ? '' : `${v.archivedTotal} com mais de 7 dias`)
      const when = (s: Summary): string => whenWord(closedAtOf(s), now).text
      const sig = (s: Summary): string => JSON.stringify([s.number, s.title, ownerAway(s) ?? s.ownerName, when(s)])
      reconcile<Summary>(recent, open ? v.recent : [], (s) => s.id, sig, (s) => row(s, when(s)))
      reconcile<Summary>(old, v.older, (s) => s.id, sig, (s) => row(s, when(s)))
      setHidden(older, !v.hasOlder)
      older.textContent = v.archivedTotal === undefined ? 'Ver mais antigos' : `Ver mais antigos (${v.archivedTotal - v.older.length})`
    },
  }
}
