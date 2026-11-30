// The channels icon of the top bar (slice U3, `contributes.status`): the icon's state says there is something for the person
// (amber `warn`: a line addressed to her) and the popover lists the open channels, the unread of each and which ones have a
// line for her. A click on a row opens that channel's pane (`channels.open` with the channel as its argument). Quiet by rule:
// no number for lines to everyone, no colour either (they only show in the popover and as the ring on the pane's tab).
import type { Disposable, TetherUi } from '../../../app/renderer/ext-api.ts'
import type { ChannelSummary } from '../daemon/requests.ts'
import { CMD, STATUS_ID } from '../manifest.ts'
import { icon } from '../../../app/renderer/icons.ts'
import { channelGroupFolds } from './channel-groups.ts'
import { channelEmbeds } from './embed.ts'
import { glyph } from './glyphs.ts'
import type { Marks } from './marks.ts'
import { STAR_TEXT, refusedDialog } from './texts.ts'
import { popGroups, popRows, stateOf, titleOf } from './view-model.ts'

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

const closePopover = (): void => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) }

export function createStatus(ui: TetherUi, marks: Marks, list: () => readonly ChannelSummary[]): Disposable[] {
  /** What is for her in a channel: the lines addressed to her, the reactions that ask her and the polls that wait for her vote. */
  const marksOf = (id: string): { unread: number; toMe: number } => { const m = marks.of(id); return { unread: m.unread, toMe: m.toMe + marks.asksOf(id).length + marks.owedOf(id).length } }
  /** The popover element the bar gave to `render` (one per icon, reused), to find the focus inside it. */
  let shown: HTMLElement | undefined
  /** The channels whose star is being asked: a second click meanwhile asks nothing (the screen only follows the data). */
  const asking = new Set<string>()
  const toggleStar = async (channelId: string): Promise<void> => {
    if (asking.has(channelId)) return
    asking.add(channelId)
    try {
      const now = list().find(c => c.id === channelId)?.starred === true
      const r = await channelEmbeds.star(channelId, !now)
      if ('refusal' in r) await ui.dialogs.ask(refusedDialog(STAR_TEXT.failed, r.refusal)).catch(() => undefined)
    } finally { asking.delete(channelId) }
  }
  const render = (pop: HTMLElement): void => {
    shown = pop
    pop.replaceChildren()
    pop.classList.add('ch-pop')
    pop.append(el('h5', 'ch-pop-head', 'Canais'))
    const groups = popGroups(list(), marksOf)
    if (groups.length === 0) pop.append(el('p', 'ch-pop-empty', 'Nenhum canal aberto.'))
    for (const g of groups) {
      const closed = channelGroupFolds.isClosed(g.id)
      const head = el('button', 'ch-pop-group')
      head.type = 'button'
      head.dataset.group = g.id
      head.setAttribute('aria-expanded', String(!closed))
      const caret = el('span', 'ch-pop-caret')
      caret.setAttribute('aria-hidden', 'true')
      caret.append(icon(closed ? 'caret-right' : 'caret-down'))
      head.append(caret, el('span', 'ch-pop-group-label', g.label), el('span', 'ch-pop-group-count', String(g.rows.length)))
      // What a folded group hides is told on its header; an open group tells it on its rows, so nothing is said twice.
      if (closed && g.sign !== '') head.append(el('span', `ch-pop-group-sign${g.toMe > 0 ? ' me' : ''}`, g.sign))
      head.addEventListener('click', () => { channelGroupFolds.set(g.id, !channelGroupFolds.isClosed(g.id)) })
      pop.append(head)
      if (closed) continue
      for (const r of g.rows) {
        const b = el('button', `ch-pop-row${r.toMe > 0 ? ' to-me' : ''}`)
        b.type = 'button'
        b.dataset.channel = r.id
        b.dataset.group = g.id
        b.append(glyph('chats-circle'), el('span', 'ch-pop-name', `#${r.name}`), el('span', 'ch-pop-meta', r.members))
        const tail = el('span', `ch-pop-tail${r.toMe > 0 ? ' me' : ''}`)
        if (r.unread > 0 && r.toMe === 0) tail.append(el('span', 'ch-ring'))
        if (r.text !== '') tail.append(r.text)
        b.append(tail)
        b.addEventListener('click', () => { closePopover(); void ui.commands.run(CMD.open, r.id) })
        // The row and the star are two buttons side by side (never one inside the other); the star neither opens the channel nor closes the popover.
        const item = el('div', 'ch-pop-item')
        const label = r.starred ? STAR_TEXT.takeNamed(r.name) : STAR_TEXT.putNamed(r.name)
        const s = el('button', 'ch-pop-star')
        s.type = 'button'
        s.dataset.channel = r.id
        s.dataset.group = g.id
        s.title = label
        s.setAttribute('aria-label', label)
        s.setAttribute('aria-pressed', String(r.starred))
        s.append(icon(r.starred ? 'star-fill' : 'star'))
        s.addEventListener('click', ev => { ev.stopPropagation(); void toggleStar(r.id) })
        item.append(b, s)
        pop.append(item)
      }
    }
    const more = el('button', 'ch-pop-more', 'Abrir canal…')
    more.type = 'button'
    more.addEventListener('click', () => { closePopover(); void ui.commands.run(CMD.open) })
    pop.append(more)
  }

  /**
   * Repaints the popover when it is open without losing the focus. The bar empties the popover before it calls `render`, so the
   * focused element is noted here, before `update`, and given back after it (only if it fell to the body).
   */
  const redraw = (): void => {
    const pop = shown
    const had = pop && pop.contains(document.activeElement) ? (document.activeElement as HTMLElement) : undefined
    const keep = had ? { channel: had.dataset.channel, group: had.dataset.group, more: had.classList.contains('ch-pop-more'), star: had.classList.contains('ch-pop-star') } : undefined
    handle.update()
    if (!pop || !keep) return
    const a = document.activeElement
    if (a && a !== document.body) return
    const withChannel = (cls: string): HTMLElement | undefined => keep.channel === undefined ? undefined : [...pop.querySelectorAll<HTMLElement>(cls)].find(r => r.dataset.channel === keep.channel)
    const header = (group: string | undefined): HTMLElement | undefined => [...pop.querySelectorAll<HTMLElement>('.ch-pop-group')].find(h => h.dataset.group === group)
    // The star follows its channel to the group it moved to; when that group is folded, the focus goes to its header.
    const home = keep.star && keep.channel !== undefined ? popGroups(list(), marksOf).find(g => g.rows.some(r => r.id === keep.channel))?.id : undefined
    const target = keep.more ? pop.querySelector<HTMLElement>('.ch-pop-more')
      : (keep.star ? withChannel('.ch-pop-star') ?? header(home ?? keep.group) : withChannel('.ch-pop-row') ?? header(keep.group))
    target?.focus({ preventScroll: true })
  }

  const handle = ui.status.register({
    id: STATUS_ID,
    title: () => titleOf(marks.totals()),
    state: () => stateOf(marks.totals()),
    badge: () => { const n = marks.totals().toMe; return n > 0 ? n : undefined },
    render,
  })
  ui.test.expose('status', () => {
    const t = marks.totals()
    // `rows` keeps its meaning (every open channel, flat); it now follows the groups' order. `groups` adds the folds.
    return {
      state: stateOf(t), title: titleOf(t), badge: t.toMe > 0 ? t.toMe : undefined, unread: t.unread, toMe: t.toMe, rows: popRows(list(), marksOf),
      groups: popGroups(list(), marksOf).map(g => ({ id: g.id, label: g.label, count: g.rows.length, closed: channelGroupFolds.isClosed(g.id), sign: g.sign })),
    }
  })
  // The popover redraws while open when the person's choice or a link changes (`update` repaints it only if it is open); both
  // subscriptions end with the extension.
  return [handle, marks.onDidChange(redraw), channelGroupFolds.onDidChange(redraw), channelEmbeds.onDidChange(redraw)]
}
