// The acts of a card without opening it: ONE strip for the pane (discuss, copy the link, more), moved into the card under the
// pointer or with the keyboard's focus, and the card's menu (the issue's own, by right click, "⋯" and M). Alt+click peeks. One
// listener of each kind on the pane's body, none on a card; the issue is read only when its menu is asked for. With the issues'
// feed off what is left is Abrir and Copiar link. The pane gives the keys (`key`) and wraps what repaints cards (`keep`).
// "Card" here is also a row of the list and a line of the panel; the same issue may be drawn twice, so it is the node in hand
// that counts, and only when a repaint replaced it, the issue in the same group or section.
import type { ContextMenuRow } from '../../../app/renderer/ext-api.ts'
import { icon } from '../../../app/renderer/icons.ts'
import { isPeekModifier } from '../../../app/renderer/link-open.ts'
import type { IssueActsFeed } from '../../issues/renderer/issue-acts-feed.ts'
import { el } from './dom.ts'

/** The kinds of card the strip and the menu serve: a card, a row of the list, a line of the panel. */
export const CARDS = '.bd-card, .bd-lr, .bd-pr'
/** A group of the list or a section of the panel. */
const SCOPES = '.bd-gg, .bd-ps'
/** Lit while its menu is up. Not `held`: that is a row being dragged. */
const LIT = 'lit'

const COPIED_MS = 1800
const COPY_TITLE = 'Copiar link'

export interface CardActsHost {
  /** The pane's body: it holds the cards and gets the listeners. */
  root: HTMLElement
  /** The issues' own acts; absent or inactive: only Abrir and Copiar link. */
  acts?: IssueActsFeed | undefined
  menu(x: number, y: number, rows: readonly ContextMenuRow[], opener: HTMLElement): void
  open(issue: string): void
  /** The plain copy of the issue's link, for when the feed is off. */
  copy(issue: string): void
  say(text: string): void
  /** The pane is on screen and alive. */
  visible(): boolean
  /** A dialog, a picker or a field of the board is open. */
  busy(): boolean
  /** What this surface adds to the issue's menu, after its heading; `whole`: it is the menu, and the issue is not read. */
  own?(issue: string, card: HTMLElement): OwnRows | undefined
}

export interface OwnRows { whole: boolean; rows: readonly ContextMenuRow[] }

/** A card at one moment: what finds it again if a repaint replaces the node (a detached node has no group to tell). */
interface Spot { node: HTMLElement; issue: string; scope: string | undefined }

const scopeOf = (card: HTMLElement): string | undefined => {
  const s = card.closest<HTMLElement>(SCOPES)
  return s ? s.dataset.gk ?? s.dataset.sec : undefined
}
const spotOf = (node: HTMLElement | undefined): Spot | undefined => {
  const issue = node?.dataset.open
  return node && issue !== undefined ? { node, issue, scope: scopeOf(node) } : undefined
}

/** The issue's rows with the surface's own between its heading and the rest. */
function led(rows: readonly ContextMenuRow[], own: readonly ContextMenuRow[]): ContextMenuRow[] {
  const [first, ...rest] = rows
  return first !== undefined && first !== 'sep' && 'heading' in first ? [first, ...own, 'sep', ...rest] : [...own, 'sep', ...rows]
}

export interface Strip { element: HTMLElement; talk: HTMLButtonElement; copy: HTMLButtonElement; more: HTMLButtonElement }

export function buildStrip(): Strip {
  const element = el('span', 'bd-qa float')
  const button = (act: string, label: string, mark: Parameters<typeof icon>[0]): HTMLButtonElement => {
    const b = el('button')
    b.type = 'button'
    b.dataset.qa = act
    b.title = label
    b.setAttribute('aria-label', label)
    b.append(icon(mark))
    return b
  }
  const talk = button('talk', 'Discutir esse assunto', 'chat-circle-dots')
  const copy = button('copy', COPY_TITLE, 'link-simple')
  const more = button('more', 'Mais ações (M)', 'dots-three')
  more.setAttribute('aria-haspopup', 'menu')
  element.append(talk, copy, more)
  return { element, talk, copy, more }
}

/** The menu that is open: its card (kept lit, with the strip) and the button that reads aria-expanded while it is up. */
interface Held { spot: Spot; opener: HTMLElement; watch: MutationObserver }

export class CardActs {
  private readonly host: CardActsHost
  private strip: Strip | undefined
  /** The last card the pointer was over, until it leaves the body. */
  private pointer: HTMLElement | undefined
  private held: Held | undefined
  private copied: ReturnType<typeof setTimeout> | undefined
  /** The menu request that counts: a later one, or the pane's end, drops the one still reading. */
  private asked = 0
  /** A repaint, or our own move of the strip, is under way: the focus events it causes say nothing. */
  private moving = 0
  private gone = false
  private readonly listeners: readonly (readonly [string, (e: Event) => void])[]

  constructor(host: CardActsHost) {
    this.host = host
    const on = <E extends Event>(type: string, run: (e: E) => void): readonly [string, (e: Event) => void] =>
      [type, (e: Event) => { if (!this.gone && this.host.visible()) run(e as E) }]
    this.listeners = [
      on<PointerEvent>('pointerover', (e) => { this.over(e) }),
      on<PointerEvent>('pointerleave', () => { this.pointer = undefined; this.settle(this.focused()) }),
      on<FocusEvent>('focusin', (e) => { this.focusIn(e) }),
      on<FocusEvent>('focusout', (e) => { this.focusOut(e) }),
      on<MouseEvent>('click', (e) => { this.click(e) }),
      on<MouseEvent>('contextmenu', (e) => { this.context(e) }),
    ]
    for (const [type, fn] of this.listeners) host.root.addEventListener(type, fn)
  }

  /** M: the menu of the card with the focus, else of the one under the pointer. True when the key was taken. */
  key(e: KeyboardEvent): boolean {
    if (this.gone || !this.host.visible() || e.key.toLowerCase() !== 'm' || e.ctrlKey || e.metaKey || e.altKey) return false
    const t = e.target as HTMLElement | null
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return false
    if (this.held || this.host.busy()) return false
    const card = this.cardOf(document.activeElement) ?? this.cardOf(this.pointer)
    if (!card) return false
    e.preventDefault()
    e.stopPropagation()
    const r = card.getBoundingClientRect()
    void this.ask(card, r.left + 12, Math.min(r.bottom, r.top + 34), false)
    return true
  }

  /** Runs a repaint of cards: the strip (and the focus in it) stays on its node, or goes to the new node of the same issue. */
  keep(paint: () => void): void {
    if (this.moving > 0 || this.gone) { paint(); return }
    const strip = this.strip?.element
    const at = spotOf(strip?.parentElement ?? undefined)
    const point = spotOf(this.pointer)
    const focus = strip?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : undefined
    this.moving++
    try {
      paint()
      if (strip && at) {
        const card = this.again(at)
        if (!card) this.lift()
        else {
          if (strip.parentElement !== card) card.append(strip)
          if (focus && document.activeElement !== focus) focus.focus({ preventScroll: true })
        }
      }
      if (point) this.pointer = this.again(point)
      const held = this.held && this.again(this.held.spot)
      if (held && this.held) { held.classList.add(LIT); this.held.spot = spotOf(held)! }
    } finally { this.moving-- }
  }

  dispose(): void {
    if (this.gone) return
    this.gone = true
    this.asked++
    for (const [type, fn] of this.listeners) this.host.root.removeEventListener(type, fn)
    this.release()
    this.lift()
  }

  // ---- where the strip is ----------------------------------------------------------------

  private cardOf(node: EventTarget | null | undefined): HTMLElement | undefined {
    const card = (node as HTMLElement | null | undefined)?.closest?.<HTMLElement>(CARDS)
    return card && this.host.root.contains(card) ? card : undefined
  }

  /** The same node while it is on the page; else the same issue, in the same group or section when it is there. */
  private again(at: Spot): HTMLElement | undefined {
    if (this.host.root.contains(at.node)) return at.node
    const same = [...this.host.root.querySelectorAll<HTMLElement>(CARDS)].filter((c) => c.dataset.open === at.issue)
    return same.find((c) => scopeOf(c) === at.scope) ?? same[0]
  }

  /** The card the keyboard is in. */
  private focused(): HTMLElement | undefined {
    const at = document.activeElement as HTMLElement | null
    return at?.matches?.(':focus-visible') ? this.cardOf(at) : undefined
  }

  private place(card: HTMLElement): void {
    const strip = this.strip ??= buildStrip()
    strip.talk.hidden = !this.host.acts?.active
    const was = strip.element.parentElement
    if (was === card) return
    if (was?.dataset.open !== card.dataset.open) this.calm()
    this.moving++
    card.append(strip.element)
    this.moving--
  }

  private lift(): void {
    this.calm()
    this.moving++
    this.strip?.element.remove()
    this.moving--
  }

  /** The keyboard's card, else the pointer's, else nowhere. A card with its menu open keeps the strip. */
  private settle(keyboard: HTMLElement | undefined): void {
    if (this.held) return
    const card = keyboard ?? this.cardOf(this.pointer)
    if (card) this.place(card)
    else this.lift()
  }

  private over(e: Event): void {
    const card = this.cardOf(e.target)
    if (!card) return
    this.pointer = card
    // The keyboard in the strip holds it where it is.
    const inStrip = this.strip?.element.contains(document.activeElement) && (document.activeElement as HTMLElement).matches(':focus-visible')
    if (!this.held && !inStrip) this.place(card)
  }

  private focusIn(e: Event): void {
    if (this.moving > 0 || this.held) return
    const at = e.target as HTMLElement
    if (!at.matches(':focus-visible')) return
    const card = this.cardOf(at)
    if (card) this.place(card)
    else if (!this.pointer) this.lift()
  }

  private focusOut(e: FocusEvent): void {
    const to = e.relatedTarget as Node | null
    if (this.moving > 0 || (to && this.host.root.contains(to))) return
    this.settle(undefined)
  }

  // ---- the acts --------------------------------------------------------------------------

  private click(e: MouseEvent): void {
    const card = this.cardOf(e.target)
    const issue = card?.dataset.open
    if (!card || issue === undefined) return
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-qa]')?.dataset.qa
    if (!act) {
      // A row's own controls and its open answer keep what they do, Alt or not.
      if ((e.target as HTMLElement).closest('[data-act], .bd-ra')) return
      // Taken from the pane's click (which would open) only when something peeked.
      if (isPeekModifier(e) && this.host.acts?.peek(issue)) e.preventDefault()
      return
    }
    e.preventDefault()
    const strip = this.strip
    if (!strip) return
    if (act === 'talk') this.host.acts?.discuss(issue, strip.talk)
    else if (act === 'copy') this.copy(issue)
    else {
      const r = strip.more.getBoundingClientRect()
      void this.ask(card, r.left, r.bottom + 3, true)
    }
  }

  private context(e: MouseEvent): void {
    const card = this.cardOf(e.target)
    // Inside an open answer the click stays the text's.
    if (!card || e.defaultPrevented || (e.target as HTMLElement).closest('.bd-ra')) return
    e.preventDefault()
    e.stopPropagation()
    const r = e.clientX || e.clientY ? undefined : card.getBoundingClientRect()
    void this.ask(card, r ? r.left + 12 : e.clientX, r ? Math.min(r.bottom, r.top + 34) : e.clientY, false)
  }

  private copy(issue: string): void {
    if (!this.host.acts?.copyLink(issue)) this.host.copy(issue)
    this.calm()
    this.copyWord(true)
    this.copied = setTimeout(() => { this.copied = undefined; this.copyWord(false) }, COPIED_MS)
  }

  private calm(): void {
    if (this.copied === undefined) return
    clearTimeout(this.copied)
    this.copied = undefined
    this.copyWord(false)
  }

  private copyWord(done: boolean): void {
    const b = this.strip?.copy
    if (!b) return
    b.classList.toggle('ok', done)
    b.title = done ? 'Link copiado' : COPY_TITLE
    b.setAttribute('aria-label', b.title)
    b.replaceChildren(icon(done ? 'check' : 'link-simple'))
  }

  /** The menu of a card. `byMore`: asked by the strip's "⋯", which then takes the focus back; else the card's title does. */
  private async ask(card: HTMLElement, x: number, y: number, byMore: boolean): Promise<void> {
    const spot = spotOf(card)
    if (!spot) return
    const { issue } = spot
    const mine = ++this.asked
    const own = this.host.own?.(issue, card)
    const acts = this.host.acts
    let rows: readonly ContextMenuRow[] = own?.whole ? own.rows : []
    try {
      if (!own?.whole && acts?.active) rows = await acts.menu(issue, byMore ? this.strip?.more : card)
    } catch {
      if (mine === this.asked && !this.gone) this.host.say('Não consegui ler a issue.')
      return
    }
    if (mine !== this.asked || this.gone || !this.host.visible() || this.host.busy()) return
    const now = this.again(spot)
    if (!now) return
    if (!own?.whole) {
      if (rows.length === 0) rows = this.plainRows(issue)
      if (own) rows = led(rows, own.rows)
    }
    this.release()
    if (byMore) this.place(now)
    const opener = byMore ? this.strip?.more : now.querySelector<HTMLElement>('.bd-t, .bd-lt')
    if (!opener) return
    this.host.menu(x, y, rows, opener)
    this.hold(now, opener)
  }

  private plainRows(issue: string): ContextMenuRow[] {
    return [
      { id: 'boards.card-open', icon: 'arrow-square-out', label: 'Abrir', hint: 'Clique', run: () => { this.host.open(issue) } },
      { id: 'boards.card-copy', icon: 'link-simple', label: COPY_TITLE, run: () => { this.host.copy(issue) } },
    ]
  }

  /** While the menu is up (the app says so on the opener, aria-expanded) the card stays lit and keeps the strip. */
  private hold(card: HTMLElement, opener: HTMLElement): void {
    if (opener.getAttribute('aria-expanded') !== 'true') return
    this.place(card)
    card.classList.add(LIT)
    const watch = new MutationObserver(() => {
      if (opener.getAttribute('aria-expanded') === 'true') return
      this.release()
      if (this.host.visible()) this.settle(this.focused())
    })
    watch.observe(opener, { attributes: true, attributeFilter: ['aria-expanded'] })
    this.held = { spot: spotOf(card)!, opener, watch }
  }

  private release(): void {
    const h = this.held
    if (!h) return
    this.held = undefined
    h.watch.disconnect()
    h.opener.removeAttribute('aria-expanded')
    this.again(h.spot)?.classList.remove(LIT)
  }
}
