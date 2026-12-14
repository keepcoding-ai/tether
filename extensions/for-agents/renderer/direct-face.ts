// The Direto's face on the PC (tether de bolso): a chat in place of an agent's terminal, the same conversation. It exists only
// while on screen (the app's `panes.setFace` mounts and disposes it): mounting opens the Direto in the daemon and reads the newest
// page; disposing closes it. The DOM holds a window of at most WINDOW_CAP events (direct-model.ts): scrolling to an edge slides
// the window over what is loaded, and at the top of what is loaded reads the next older page with the cursor. Live events come
// from the extension's single feed listener (direct.ts), routed to the face of their slot.
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import { linkTargetOfUrl } from '../../../app/shared/links.ts'
import { markdownNodes } from '../../channels/renderer/speech-markdown.ts'
import {
  DirectModel, grown, shifted, slideDown, slideUp, tailSpan, WINDOW_CAP, type DirectItem, type Note, type SendResult, type Span,
} from './direct-model.ts'
import { DIRECT_TEXT as T } from './texts.ts'

export const DIRECT_REQ = { open: 'direct.open', close: 'direct.close', read: 'direct.read', card: 'direct.card', send: 'direct.send', answer: 'direct.answer' } as const
/** A page of the service: at most 200 (DIRECT_MAX_LIMIT). */
const PAGE = 100

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/** What the face needs of the extension: the daemon, the links, the agent's name, the way back to the terminal and the drafts. */
export interface FaceDeps {
  ui: Pick<TetherUi, 'daemon' | 'links' | 'agents'>
  toTerminal(): void
  draftOf(slot: string): string
  keepDraft(slot: string, text: string): void
  /** The face left the screen: the extension forgets it (no feed for it any more). */
  gone(face: DirectFace): void
}

/** Counters of the face's work, read by the tests (`ui.test.expose`): how much of the DOM a gesture rebuilt. */
export const directStats = { rowsBuilt: 0, pagesRead: 0, opens: 0, closes: 0 }

export class DirectFace {
  readonly slot: string
  private readonly deps: FaceDeps
  private readonly model = new DirectModel()
  private readonly root: HTMLElement
  private readonly list: HTMLElement
  private readonly top: HTMLElement
  private readonly bottom: HTMLElement
  private readonly cardBox: HTMLElement
  private readonly noteLine: HTMLElement
  private readonly box: HTMLTextAreaElement
  private readonly sendBtn: HTMLButtonElement
  private readonly io: IntersectionObserver
  /** The rows in the DOM now, by event id, in the window's order. */
  private readonly rows = new Map<string, HTMLElement>()
  private span: Span = { start: 0, end: 0 }
  private atTop = false
  private atBottom = true
  private readingOlder = false
  private opened = false
  private disposed = false
  private sending = false
  private stick = false
  private frame = 0

  constructor(host: HTMLElement, slot: string, deps: FaceDeps) {
    this.slot = slot
    this.deps = deps
    this.root = el('div', 'fa-direct')
    this.root.dataset.slot = slot
    const head = el('div', 'fa-dr-head')
    head.append(el('span', 'fa-dr-title', T.head(deps.ui.agents.nameOf(slot))))
    const back = el('button', 'fa-dr-back', T.toTerminal)
    back.type = 'button'
    back.addEventListener('click', () => deps.toTerminal())
    head.append(back)
    this.list = el('div', 'fa-dr-list')
    this.list.setAttribute('role', 'log')
    this.list.setAttribute('aria-label', T.listLabel)
    this.list.tabIndex = 0
    this.top = el('div', 'fa-dr-edge top', T.loading)
    this.bottom = el('div', 'fa-dr-edge bottom')
    this.list.append(this.top, this.bottom)
    this.cardBox = el('div', 'fa-dr-card')
    this.cardBox.hidden = true
    this.cardBox.setAttribute('role', 'alert')
    this.noteLine = el('div', 'fa-dr-note')
    this.noteLine.hidden = true
    this.noteLine.setAttribute('role', 'status')
    const compose = el('div', 'fa-dr-compose')
    this.box = el('textarea', 'fa-dr-box')
    this.box.rows = 2
    this.box.placeholder = T.placeholder
    this.box.setAttribute('aria-label', T.boxLabel)
    this.box.value = deps.draftOf(slot)
    this.box.addEventListener('input', () => deps.keepDraft(slot, this.box.value))
    this.box.addEventListener('keydown', ev => {
      if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing || ev.ctrlKey || ev.altKey || ev.metaKey) return
      ev.preventDefault()
      void this.send()
    })
    this.sendBtn = el('button', 'fa-dr-send', T.send)
    this.sendBtn.type = 'button'
    this.sendBtn.addEventListener('click', () => { void this.send() })
    compose.append(this.box, this.sendBtn)
    this.root.append(head, this.list, this.cardBox, this.noteLine, compose)
    host.append(this.root)
    // The two edges say when the person reached the top (older) or the bottom (newer, and following the live end).
    this.io = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (e.target === this.top) this.atTop = e.isIntersecting
        else if (e.target === this.bottom) this.atBottom = e.isIntersecting
      }
      this.edges()
    }, { root: this.list, rootMargin: '240px 0px' })
    this.io.observe(this.top)
    this.io.observe(this.bottom)
    void this.start()
  }

  focus(): void { this.box.focus({ preventScroll: true }) }

  /** Opens the Direto, then reads the page and the card (the feed may repeat lines of the page: the model dedupes). */
  async start(): Promise<void> {
    const { daemon } = this.deps.ui
    try {
      directStats.opens++
      const o = await daemon.request<{ degraded?: boolean }>(DIRECT_REQ.open, { slot: this.slot })
      this.opened = true
      if (this.disposed) { this.closeNow(); return }
      if (o?.degraded) { this.model.reset(true); this.paintDegraded(); return }
      await Promise.all([this.readPage(), this.readCard()])
    } catch (e) {
      if (this.disposed) return
      this.top.textContent = T.failed((e as Error).message)
    }
  }

  private async readPage(): Promise<void> {
    directStats.pagesRead++
    const r = await this.deps.ui.daemon.request<{ events: unknown[]; cursor: string | null; degraded: boolean }>(DIRECT_REQ.read, { slot: this.slot, limit: PAGE })
    if (this.disposed) return
    this.model.page(r.events ?? [], r.cursor ?? null, !!r.degraded)
    if (this.model.degraded) { this.paintDegraded(); return }
    this.span = tailSpan(this.model.items.length)
    this.redraw()
    this.toEnd()
  }

  private async readCard(): Promise<void> {
    const c = await this.deps.ui.daemon.request<unknown>(DIRECT_REQ.card, { slot: this.slot })
    if (this.disposed) return
    this.model.setCard(c)
    this.paintCard()
  }

  // ---- from the feed (direct.ts routes the events of this slot here) -------------------------------------------------------

  onEvents(events: readonly unknown[]): void {
    const before = this.model.items.length
    const { added, updated } = this.model.feed(events)
    if (this.model.degraded) return
    // A reply that grew: its row (when in the window) is built again in place; the rest of the list stays.
    for (const e of updated) {
      const row = this.rows.get(e.id)
      if (!row) continue
      const fresh = this.rowOf(e)
      row.replaceWith(fresh)
      this.rows.set(e.id, fresh)
    }
    if (updated.length > 0 && this.atBottom && added.length === 0) this.toEnd()
    if (added.length === 0) return
    const total = this.model.items.length
    const next = grown(this.span, before, total)
    if (next === this.span) { this.edgeText(); return }
    const follow = this.atBottom
    this.span = next
    this.sync()
    if (follow) this.toEnd()
  }

  onCard(card: unknown): void { this.model.setCard(card); this.paintCard() }

  /** Another session or /clear: the page is read again. */
  onReset(degraded: boolean): void {
    this.model.reset(degraded)
    if (degraded) { this.paintDegraded(); return }
    this.span = { start: 0, end: 0 }
    this.top.textContent = T.loading
    this.sync()
    void this.readPage().catch(e => { if (!this.disposed) this.top.textContent = T.failed((e as Error).message) })
  }

  /** The connection to tetherd came back: it forgot this Direto; open and read again. */
  reconnect(): void {
    if (this.disposed) return
    this.opened = false
    this.model.reset(false)
    this.span = { start: 0, end: 0 }
    this.sync()
    void this.start()
  }

  // ---- the list ---------------------------------------------------------------------------------------------------------------

  /** Reached an edge: slide over what is loaded, or read the next older page at the top of it. */
  private edges(): void {
    if (this.disposed || !this.model.loaded || this.model.degraded) return
    if (this.atTop) {
      if (this.span.start > 0) { this.span = slideUp(this.span); this.sync(); return }
      if (!this.model.atStart && !this.readingOlder) void this.readOlder()
    } else if (this.atBottom && this.span.end < this.model.items.length) {
      this.span = slideDown(this.span, this.model.items.length)
      this.sync()
    }
  }

  private async readOlder(): Promise<void> {
    const cursor = this.model.cursor
    if (typeof cursor !== 'string') return
    this.readingOlder = true
    this.edgeText()
    try {
      directStats.pagesRead++
      const r = await this.deps.ui.daemon.request<{ events: unknown[]; cursor: string | null }>(DIRECT_REQ.read, { slot: this.slot, cursor, limit: PAGE })
      if (this.disposed || this.model.cursor !== cursor) return
      const n = this.model.older(r.events ?? [], r.cursor ?? null)
      this.span = slideUp(shifted(this.span, n))
      this.sync()
    } catch { /* the edge stays; the next time the person reaches it, it reads again */ } finally {
      this.readingOlder = false
      if (!this.disposed) this.edgeText()
    }
  }

  /** Every row of the window drawn again (a page read). */
  private redraw(): void {
    for (const r of this.rows.values()) r.remove()
    this.rows.clear()
    this.sync()
  }

  /**
   * The DOM follows the window: rows that left it go, rows that came are built (only those), in order. Rows above the view that
   * come or go keep what the person reads in place (the browser's scroll anchoring).
   */
  private sync(): void {
    const items = this.model.items
    const want = items.slice(this.span.start, this.span.end)
    const keep = new Set(want.map(e => e.id))
    for (const [id, row] of this.rows) if (!keep.has(id)) { row.remove(); this.rows.delete(id) }
    let before: Element = this.bottom
    for (let i = want.length - 1; i >= 0; i--) {
      const e = want[i]!
      let row = this.rows.get(e.id)
      if (!row) {
        row = this.rowOf(e)
        this.rows.set(e.id, row)
        this.list.insertBefore(row, before)
      } else if (row.nextElementSibling !== before) this.list.insertBefore(row, before)
      before = row
    }
    // The map in window order (the face reads the first and the last).
    if (this.rows.size > 1) {
      const ordered = want.map(e => [e.id, this.rows.get(e.id)!] as const)
      this.rows.clear()
      for (const [id, row] of ordered) this.rows.set(id, row)
    }
    this.edgeText()
  }

  private edgeText(): void {
    const m = this.model
    const text = !m.loaded ? T.loading : this.readingOlder ? T.older : this.span.start === 0 && m.atStart ? (m.items.length === 0 ? T.empty : T.start) : ''
    if (this.top.textContent !== text) this.top.textContent = text
  }

  private rowOf(e: DirectItem): HTMLElement {
    directStats.rowsBuilt++
    if (e.kind === 'activity') {
      const row = el('div', 'fa-dr-act', e.text)
      row.dataset.id = e.id
      if (e.detail) row.title = e.detail
      return row
    }
    const row = el('div', `fa-dr-row ${e.kind}`)
    row.dataset.id = e.id
    const bubble = el('div', 'fa-dr-bubble')
    if (e.kind === 'agent') {
      bubble.classList.add('md')
      bubble.append(markdownNodes(e.text, {
        leaf: (text, parent) => { parent.append(text) },
        link: href => {
          if (!/^(https?:|tether:)/i.test(href)) return undefined
          const a = this.deps.ui.links.element(linkTargetOfUrl(href), { plainOpens: true })
          a.replaceChildren()
          return a
        },
      }))
    } else {
      bubble.textContent = e.text
      if (e.detail) bubble.append(el('div', 'fa-dr-detail', e.detail))
    }
    if (e.at) row.title = new Date(e.at).toLocaleString('pt-BR')
    row.append(bubble)
    return row
  }

  /** To the newest event, once the frame has laid out what came. One write per frame, nothing read. */
  private toEnd(): void {
    this.stick = true
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (this.disposed || !this.stick) return
      this.stick = false
      this.bottom.scrollIntoView({ block: 'end' })
    })
  }

  private paintDegraded(): void {
    for (const r of this.rows.values()) r.remove()
    this.rows.clear()
    const msg = el('div', 'fa-dr-degraded')
    msg.append(el('p', '', T.degraded))
    const b = el('button', 'fa-dr-back pri', T.toTerminal)
    b.type = 'button'
    b.addEventListener('click', () => this.deps.toTerminal())
    msg.append(b)
    this.list.replaceChildren(msg)
    this.cardBox.hidden = true
    this.box.disabled = true
    this.sendBtn.disabled = true
  }

  // ---- the card and the box ---------------------------------------------------------------------------------------------------

  private paintCard(): void {
    const c = this.model.card
    if (c.state === 'none') { this.cardBox.hidden = true; this.cardBox.replaceChildren(); return }
    this.cardBox.dataset.state = c.state
    const title = el('div', 'fa-dr-card-title', c.card.title || T.card[c.state])
    const kids: HTMLElement[] = [el('div', 'fa-dr-card-kind', T.card[c.state]), title]
    if (c.card.text && c.card.text.trim() !== c.card.title.trim()) kids.push(el('div', 'fa-dr-card-text', c.card.text))
    const opts = el('div', 'fa-dr-card-opts')
    for (const o of c.card.options) {
      const b = el('button', 'fa-dr-opt', o.label)
      b.type = 'button'
      b.dataset.choice = o.id
      b.addEventListener('click', () => { void this.answer(o.id) })
      opts.append(b)
    }
    kids.push(opts)
    this.cardBox.replaceChildren(...kids)
    this.cardBox.hidden = false
  }

  private async answer(choice: string): Promise<void> {
    try {
      const r = await this.deps.ui.daemon.request<{ ok: boolean; reason?: string }>(DIRECT_REQ.answer, { slot: this.slot, choice })
      if (this.disposed) return
      this.model.answered(r.ok ? { ok: true } : { ok: false, reason: r.reason ?? 'failed' })
    } catch (e) {
      if (this.disposed) return
      this.model.answered({ ok: false, reason: (e as Error).message })
    }
    this.paintCard()
    this.paintNote()
    // What the screen asks now (the next card, or none) is read again, whatever the answer was.
    void this.readCard().catch(() => { /* the feed's card event still comes */ })
  }

  private async send(): Promise<void> {
    const text = this.box.value
    if (this.sending || text.trim() === '' || this.model.degraded) return
    this.sending = true
    this.sendBtn.disabled = true
    this.model.draft = text
    try {
      const r = await this.deps.ui.daemon.request<{ ok: boolean; reason?: string }>(DIRECT_REQ.send, { slot: this.slot, text })
      if (this.disposed) return
      const res: SendResult = r.ok ? { ok: true } : { ok: false, reason: r.reason ?? 'failed' }
      this.model.sent(text, res)
    } catch (e) {
      if (this.disposed) return
      this.model.sendFailed(text, (e as Error).message)
    } finally {
      this.sending = false
      if (!this.disposed) this.sendBtn.disabled = false
    }
    // A sent text leaves the box only if the person did not type more meanwhile.
    if (this.model.draft === '' && this.box.value === text) { this.box.value = ''; this.deps.keepDraft(this.slot, '') }
    this.paintNote()
  }

  private paintNote(): void {
    const n: Note | undefined = this.model.note
    const text = !n ? '' : n.kind === 'failed' ? T.note.failed(n.detail ?? '') : T.note[n.kind]
    this.noteLine.hidden = text === ''
    if (this.noteLine.textContent !== text) this.noteLine.textContent = text
    if (n) this.noteLine.dataset.kind = n.kind
    else delete this.noteLine.dataset.kind
  }

  // ---- for the tests ------------------------------------------------------------------------------------------------------------

  probe(): { slot: string; loaded: boolean; degraded: boolean; rows: number; items: number; span: Span; card: string; note: string | undefined; draft: string; ids: string[] } {
    return {
      slot: this.slot, loaded: this.model.loaded, degraded: this.model.degraded, rows: this.rows.size, items: this.model.items.length,
      span: { ...this.span }, card: this.model.card.state, note: this.model.note?.kind, draft: this.box.value, ids: [...this.rows.keys()],
    }
  }

  // ---- the end ------------------------------------------------------------------------------------------------------------------

  private closeNow(): void {
    if (!this.opened) return
    this.opened = false
    directStats.closes++
    void this.deps.ui.daemon.request(DIRECT_REQ.close, { slot: this.slot }).catch(() => { /* tetherd away: it forgot the reader already */ })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.frame) cancelAnimationFrame(this.frame)
    this.io.disconnect()
    this.deps.keepDraft(this.slot, this.box.value)
    this.closeNow() // an open still in flight closes when it answers (start)
    this.root.remove()
    this.deps.gone(this)
  }
}

/** The cap of the DOM, for the tests. */
export const DIRECT_WINDOW_CAP = WINDOW_CAP
