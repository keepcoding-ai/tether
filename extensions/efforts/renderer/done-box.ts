// The done efforts of a column or list, under the screen's own cards or rows: collapsed, only the link "Ver todos (N)" (and the
// words when nothing is recent); open, in place, "Últimos 7 dias" and "Arquivo" (in blocks) with "Reabrir" on each row, and
// "Mostrar só 5". What is shown comes from `doneView` (workbench-rules.ts).
import { effortDoneAt, type Summary } from '../rules.ts'
import { howOf } from './card.ts'
import { el, reconcile } from './dom.ts'
import { glyph } from './glyphs.ts'
import type { OpenHow } from './host.ts'
import { relativeTime, type DoneView } from './workbench-rules.ts'

export interface DoneActs {
  open(id: string, how: OpenHow): void
  reopen(id: string): void
  /** "Ver todos" / "Mostrar só 5". */
  toggle(): void
  /** One more block of the archive. */
  more(): void
}

export interface DoneBox {
  element: HTMLElement
  update(view: DoneView, now: Date): void
  tick(now: Date): void
}

export function createDoneBox(acts: DoneActs): DoneBox {
  const element = el('div', 'ef-done')
  const button = (cls: string, act: () => void): HTMLButtonElement => {
    const b = el('button', cls)
    b.type = 'button'
    b.addEventListener('click', ev => { ev.stopPropagation(); act() })
    return b
  }
  const none = el('p', 'ef-done-none', 'Nada nos últimos 7 dias')
  const toggle = button('ef-more ef-done-all', () => { acts.toggle() })
  const recentHead = el('div', 'ef-done-sep')
  const recent = el('div', 'ef-done-recent')
  const oldHead = el('div', 'ef-done-sep')
  const old = el('div', 'ef-done-old')
  const older = button('ef-more ef-done-older', () => { acts.more() })
  element.append(none, toggle, recentHead, recent, oldHead, old, older)

  const row = (s: Summary, now: Date): HTMLElement => {
    const r = el('div', 'ef-dr')
    r.dataset.effort = s.id
    const main = el('div', 'ef-dr-main')
    main.tabIndex = 0
    main.setAttribute('role', 'button')
    const ago = el('span', 'ef-dr-ago', relativeTime(effortDoneAt(s), now))
    ago.dataset.iso = effortDoneAt(s)
    const sub = el('span', 'ef-dr-sub')
    sub.append(el('span', '', `${s.ownerName || 'sem dono'}, `), ago)
    main.append(el('span', 'ef-dr-t', s.title), sub)
    main.addEventListener('click', ev => { ev.stopPropagation(); acts.open(s.id, howOf(ev)) })
    main.addEventListener('keydown', ev => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return
      ev.preventDefault()
      acts.open(s.id, howOf(ev, ev.key === ' '))
    })
    const re = button('ef-btn ef-dr-re', () => { acts.reopen(s.id) })
    re.textContent = 'Reabrir'
    re.setAttribute('aria-label', `Reabrir ${s.title}`)
    r.append(main, re)
    return r
  }
  const head = (into: HTMLElement, title: string, note: string): void => { into.replaceChildren(el('span', '', title), el('small', '', note)) }

  return {
    element,
    update(v, now) {
      element.hidden = !v.link
      element.classList.toggle('open', v.open)
      // Collapsed, the words stand where the recent cards would be; open, where the recent rows would be.
      none.hidden = !v.noneRecent
      toggle.hidden = !v.link
      toggle.replaceChildren(document.createTextNode(v.open ? 'Mostrar só 5' : `Ver todos (${v.total})`), glyph(v.open ? 'caret-up' : 'caret-down'))
      recentHead.hidden = !v.open || v.recent.length === 0
      head(recentHead, 'Últimos 7 dias', String(v.recent.length))
      oldHead.hidden = !v.open || v.archivedTotal === 0
      head(oldHead, 'Arquivo', `${v.archivedTotal} com mais de 7 dias`)
      const sig = (s: Summary): string => [s.title, s.ownerName, effortDoneAt(s)].join('\u0001')
      reconcile<Summary>(recent, v.open ? v.recent : [], s => s.id, sig, s => row(s, now))
      reconcile<Summary>(old, v.open ? v.older : [], s => s.id, sig, s => row(s, now))
      const left = v.archivedTotal - v.older.length
      older.hidden = !v.open || left === 0
      older.textContent = `Ver mais antigos (${left})`
    },
    tick(now) {
      for (const t of Array.from(element.querySelectorAll<HTMLElement>('.ef-dr-ago'))) t.textContent = relativeTime(t.dataset.iso ?? '', now)
    },
  }
}
