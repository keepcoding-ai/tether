// The Panel: the summary of the chosen desk, with no filter bar. Five big numbers (one per status; a click goes to the Kanban filtered
// on that status), "Com você" (the open decisions with the question), "Parados", "Mexidos por último" and "Por agente".
// It is small (at most a few dozen nodes besides the lists), so it is rebuilt on a change, keyed by a signature of its data.
import { STATUS_LABEL, STATUSES, type Status, type Summary } from '../rules.ts'
import { el } from './dom.ts'
import type { OpenHow } from './host.ts'
import { clickHowOf, ownerBlock, type DrawCtx } from './card.ts'
import { rowStatuses, type PanelData } from './mural-rules.ts'
import { relativeTime } from './workbench-rules.ts'

export interface PanelView {
  element: HTMLElement
  update(data: PanelData, ctx: DrawCtx, now: Date): void
  tick(now: Date): void
}

export function createPanel(open: (id: string, how: OpenHow) => void, goStatus: (status: Status) => void): PanelView {
  const element = el('div', 'ef-panel')
  let sig = ''

  element.addEventListener('click', ev => {
    const t = ev.target as HTMLElement
    const stat = t.closest<HTMLElement>('.ef-stat')
    if (stat?.dataset.status) { goStatus(stat.dataset.status as Status); return }
    const row = t.closest<HTMLElement>('.ef-prow')
    const how = row?.dataset.effort ? clickHowOf(ev) : undefined
    if (row?.dataset.effort && how) open(row.dataset.effort, how)
  })

  const row = (s: Summary, ctx: DrawCtx, now: Date, detail: 'question' | 'now' | 'status'): HTMLElement => {
    const r = el('div', 'ef-prow')
    r.tabIndex = 0
    r.setAttribute('role', 'button')
    r.dataset.effort = s.id
    r.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(s.id, { alt: false, ctrl: false, ...(ev.key === ' ' ? { space: true } : {}) }) } })
    const head = el('div', 'ef-prow-h')
    head.append(el('span', 'ef-prow-t', s.title))
    const ago = el('span', 'ef-prow-ago', relativeTime(s.updated, now))
    ago.dataset.iso = s.updated
    head.append(ago)
    r.append(head)
    if (detail === 'question') {
      const q = el('div', 'ef-prow-q')
      const mark = el('span', 'ef-qm', '?')
      mark.setAttribute('aria-hidden', 'true')
      q.append(mark, el('span', 'ef-prow-q-tx', s.question?.text ?? 'Decisão aberta'))
      if (s.openDecisions > 1) q.append(el('span', 'ef-plusn', `+${s.openDecisions - 1}`))
      r.append(q)
      const by = el('div', 'ef-prow-by')
      by.append(ownerBlock(s, ctx, false))
      if (s.question?.askedByName) by.append(el('span', 'ef-prow-asked', `perguntou ${s.question.askedByName}`))
      r.append(by)
    } else {
      const by = el('div', 'ef-prow-by')
      by.append(ownerBlock(s, ctx, false), el('span', 'ef-prow-ln', detail === 'status' ? `${STATUS_LABEL[s.status]}${s.now ? `: ${s.now}` : ''}` : s.now ?? ''))
      r.append(by)
    }
    return r
  }

  const box = (title: string, count: number | undefined, wide = false): { root: HTMLElement; body: HTMLElement } => {
    const root = el('section', `ef-pbox${wide ? ' wide' : ''}`)
    const h = el('h4')
    h.append(document.createTextNode(title))
    if (count !== undefined) h.append(el('span', 'ef-pbox-n', String(count)))
    const body = el('div', 'ef-pbox-body')
    root.append(h, body)
    return { root, body }
  }

  function update(data: PanelData, ctx: DrawCtx, now: Date): void {
    // The times change with the clock (`tick`), not with the signature.
    const next = JSON.stringify([data, [...data.withYou, ...data.stalled, ...data.recent].map(s => drawSigOf(s, ctx))])
    if (next === sig) return
    sig = next

    const stats = el('div', 'ef-stats')
    for (const k of STATUSES) {
      const b = el('button', `ef-stat s-${k}`)
      b.type = 'button'
      b.dataset.status = k
      b.title = `Ver no Kanban: ${STATUS_LABEL[k]}`
      b.append(el('b', '', String(data.counts[k])), el('span', '', STATUS_LABEL[k]))
      stats.append(b)
    }

    const boxes = el('div', 'ef-pboxes')
    const you = box('Com você', data.withYou.reduce((n, e) => n + e.openDecisions, 0))
    you.root.classList.add('ef-p-you')
    for (const e of data.withYou) you.body.append(row(e, ctx, now, 'question'))
    if (data.withYou.length === 0) you.body.append(el('div', 'ef-pnone', 'Nenhuma decisão sua'))

    const stalled = box('Parados', data.stalled.length)
    stalled.root.classList.add('ef-p-stalled')
    for (const e of data.stalled) stalled.body.append(row(e, ctx, now, 'now'))
    if (data.stalled.length === 0) stalled.body.append(el('div', 'ef-pnone', 'Nada parado'))

    const recent = box('Mexidos por último', data.recent.length)
    recent.root.classList.add('ef-p-recent')
    for (const e of data.recent) recent.body.append(row(e, ctx, now, 'status'))
    if (data.recent.length === 0) recent.body.append(el('div', 'ef-pnone', 'Nenhum effort ainda'))

    const owners = box('Por agente', data.byOwner.length, true)
    owners.root.classList.add('ef-p-owners')
    for (const r of data.byOwner) {
      const line = el('div', 'ef-pown')
      line.dataset.owner = r.owner
      const who = el('span', 'ef-who')
      const nm = r.name
      who.append(el('span', 'ef-who-nm', nm))
      const cs = el('div', 'ef-pown-cs')
      for (const k of rowStatuses(r)) cs.append(el('span', `ef-pown-c s-${k}`, `${STATUS_LABEL[k]} ${r.counts[k]}`))
      line.append(who, cs)
      owners.body.append(line)
    }
    if (data.byOwner.length === 0) owners.body.append(el('div', 'ef-pnone', 'Nenhum agente ainda'))

    boxes.append(you.root, stalled.root, recent.root, owners.root)
    element.replaceChildren(stats, boxes)
  }

  return {
    element, update,
    tick(now) { for (const t of Array.from(element.querySelectorAll<HTMLElement>('.ef-prow-ago'))) t.textContent = relativeTime(t.dataset.iso ?? '', now) },
  }
}

/** What a panel row shows of an effort, besides what `PanelData` already carries: the state of the owner's tab. */
const drawSigOf = (s: Summary, ctx: DrawCtx): string => `${s.id}|${ctx.ownerState(s)}`
