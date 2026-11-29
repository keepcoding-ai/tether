// The Mural: a wall of large cards in a grid that fits the width, for a screen left open. Each card says who has it (and the state
// of the tab), the title, the labels, the open question (orange) or `now`, and in the foot the status, how long ago it was
// touched and a flag when the decision is the person's. A hover shows the quick acts. The cards are reconciled: a card that
// changed is rebuilt and blinks once; the others keep their node. The times are rewritten by `tick`, with no redraw.
import { STATUS_LABEL, STATUSES, type Status, type Summary } from '../rules.ts'
import { clickHowOf, codeMark, drawSig, fitLabelRows, howOf, labelRow, ownerBlock, type DrawCtx } from './card.ts'
import { el, reconcile } from './dom.ts'
import { glyph } from './glyphs.ts'
import type { OpenHow } from './host.ts'
import { relativeTime } from './workbench-rules.ts'

export interface MuralView {
  element: HTMLElement
  update(list: readonly Summary[], ctx: DrawCtx, empty: string, now: Date): void
  tick(now: Date): void
  refit(): void
}

export interface MuralActs {
  open(id: string, how: OpenHow): void
  setStatus(id: string, status: Status): void
}

/** The card's sig: what the card draws, but not the clock (the time is `tick`'s). */
const sigOf = (s: Summary, ctx: DrawCtx): string => `${drawSig(s, ctx)}\u0001${s.updated}`

function muralCard(s: Summary, ctx: DrawCtx, now: Date, acts: MuralActs): HTMLElement {
  const c = el('div', `ef-mc s-${s.status}${s.openDecisions > 0 ? ' dec' : ''}${s.status === 'done' ? ' done' : ''}`)
  c.tabIndex = 0
  c.setAttribute('role', 'button')
  c.dataset.effort = s.id
  c.dataset.status = s.status
  c.setAttribute('aria-label', `${s.title}${s.openDecisions > 0 ? ', decisão sua' : ''}`)
  c.title = s.title

  const top = el('div', 'ef-mc-top')
  top.append(ownerBlock(s, ctx))
  const t = el('div', 'ef-mc-t', s.title)
  const body = el('div', 'ef-mc-body')
  if (s.openDecisions > 0) {
    const q = el('div', 'ef-mc-q')
    const mark = el('span', 'ef-qm', '?')
    mark.setAttribute('aria-hidden', 'true')
    q.append(mark, el('span', 'ef-mc-q-tx', s.question?.text ?? 'Decisão aberta'))
    if (s.openDecisions > 1) q.append(el('span', 'ef-plusn', `+${s.openDecisions - 1}`))
    body.append(q)
  } else {
    body.append(el('p', `ef-mc-ln${s.now ? '' : ' none'}`, s.now ?? 'Sem novidade'))
  }

  const foot = el('div', 'ef-mc-foot')
  const st = el('span', 'ef-mc-st')
  st.append(el('i'), document.createTextNode(STATUS_LABEL[s.status]))
  const ago = el('span', 'ef-mc-ago', relativeTime(s.updated, now))
  ago.dataset.iso = s.updated
  foot.append(st, ago)
  const cm = codeMark(ctx.codeSignalOf?.(s))
  if (cm) foot.append(cm)
  if (s.openDecisions > 0) {
    const flag = el('span', 'ef-mc-flag')
    flag.append(glyph('flag'), document.createTextNode('Decisão sua'))
    foot.append(flag)
  }

  // The quick acts cover the foot while the pointer is on the card.
  const quick = el('div', 'ef-mc-acts')
  const openBtn = el('button', 'ef-btn', 'Abrir')
  openBtn.type = 'button'
  openBtn.dataset.act = 'open'
  openBtn.tabIndex = -1
  const peekBtn = el('button', 'ef-btn', 'Espiar')
  peekBtn.type = 'button'
  peekBtn.dataset.act = 'peek'
  peekBtn.tabIndex = -1
  const sel = el('select', 'ef-sel ef-mc-sel')
  sel.dataset.act = 'status'
  sel.tabIndex = -1
  sel.title = 'Mudar o status'
  sel.setAttribute('aria-label', 'Mudar o status')
  for (const k of STATUSES) sel.append(new Option(STATUS_LABEL[k], k))
  sel.value = s.status
  quick.append(openBtn, peekBtn, sel)

  c.append(top, t)
  const lr = labelRow(s.labels, ctx)
  if (lr) c.append(lr)
  c.append(body, foot, quick)
  return c
}

export function createMural(acts: MuralActs): MuralView {
  const element = el('div', 'ef-mural')
  const grid = el('div', 'ef-mu-grid')
  const none = el('p', 'ef-mu-none')
  none.hidden = true
  element.append(grid, none)
  let drawn = false

  const cardOf = (target: EventTarget | null): HTMLElement | null => (target as HTMLElement | null)?.closest<HTMLElement>('.ef-mc') ?? null
  element.addEventListener('click', ev => {
    const card = cardOf(ev.target)
    if (!card) return
    const id = card.dataset.effort
    if (!id) return
    const target = ev.target as HTMLElement
    const act = target.closest<HTMLElement>('[data-act]')?.dataset.act
    if (act === 'status') return
    if (act === 'open') { acts.open(id, { alt: false, ctrl: false }); return }
    if (act === 'peek') { acts.open(id, { ...howOf(ev), alt: true }); return }
    const how = clickHowOf(ev)
    if (how) acts.open(id, how)
  })
  element.addEventListener('change', ev => {
    const sel = ev.target as HTMLElement
    const id = cardOf(sel)?.dataset.effort
    if (id && sel instanceof HTMLSelectElement && sel.dataset.act === 'status') acts.setStatus(id, sel.value as Status)
  })
  element.addEventListener('keydown', ev => {
    const card = cardOf(ev.target)
    if (!card || ev.target !== card) return
    const id = card.dataset.effort
    if (!id) return
    if (ev.key === 'Enter') { ev.preventDefault(); acts.open(id, howOf(ev)) }
    else if (ev.key === ' ') { ev.preventDefault(); acts.open(id, howOf(ev, true)) }
    else if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
      const next = ev.key === 'ArrowRight' ? card.nextElementSibling : card.previousElementSibling
      if (next instanceof HTMLElement) { ev.preventDefault(); next.focus() }
    }
  })

  function update(list: readonly Summary[], ctx: DrawCtx, empty: string, now: Date): void {
    const built = reconcile<Summary>(grid, list, s => s.id, s => sigOf(s, ctx), s => muralCard(s, ctx, now, acts))
    // The first painting does not blink; what changes afterwards does, once.
    if (drawn) {
      for (const n of built) {
        n.classList.add('flash')
        n.addEventListener('animationend', () => { n.classList.remove('flash') }, { once: true })
      }
    }
    if (list.length > 0) drawn = true
    if (built.length > 0) fitLabelRows(grid)
    none.hidden = list.length > 0
    none.textContent = empty
  }

  return {
    element, update,
    tick(now) {
      for (const t of Array.from(grid.querySelectorAll<HTMLElement>('.ef-mc-ago'))) t.textContent = relativeTime(t.dataset.iso ?? '', now)
    },
    refit: () => { fitLabelRows(grid) },
  }
}
