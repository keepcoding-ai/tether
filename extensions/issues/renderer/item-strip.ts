// The strip of an item: the signs at the right end of every row of the issue's tab (question, deliverable, plan, yours, the workflow's
// rules and deviations, attachments). They are the pins of the item's own menu (the surface `ext:issues:item`): "Discutir esse assunto"
// with the caret of "Discutir com outro canal ou agente", and "Copiar link", pinned by the app; what the person pins or takes away
// there follows on every row. A row pays one node per sign: the two of the app are masks (marks.ts), and no sign has a listener: the
// list that holds the row hands its one click to `signOf`.
import { icon } from '../../../app/renderer/icons.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { ActMenuRow } from './acts.ts'

export const DISCUSS_ROW = 'issues.discuss'
export const OTHER_ROW = 'issues.discuss-other'
export const LINK_ROW = 'issues.copy-link'
/** Not a pin: the "…" that opens the item's whole menu where there is no right button (a finger). The style shows it in the place of the signs. */
export const MENU_SIGN = 'menu'
export const MENU_TEXT = 'Mais ações'
export const TALK_TEXT = { discuss: 'Discutir esse assunto', other: 'Discutir com outro canal ou agente', link: 'Copiar link', copied: 'Link copiado', who: 'Discutir com quem?', ask: 'O que você quer dizer sobre isso?', where: 'Esta issue ainda não tem canal. Onde vocês conversam?' } as const

/** The pins every item has while the person wrote none. */
export const ITEM_PINS: readonly string[] = [DISCUSS_ROW, LINK_ROW]
const COPIED_MS = 1800
/** The widths of a sign and of the caret (issues.css). */
const SIGN = 22
const CARET = 14

/** The pins of the item's menu as the app has them (`of` resolves rows against the person's marks, in the strip's order). */
export interface ItemPins { of(rows: readonly ActMenuRow[]): readonly string[]; onDidChange(listener: () => void): IDisposable }

type Glyph = Parameters<typeof icon>[0]
type Item = Exclude<ActMenuRow, 'sep'>

export interface StripPorts {
  pins?: ItemPins
  /** Every row an item's menu can have, whatever the item: what a pin is resolved against, once for the whole tab. */
  template(): readonly ActMenuRow[]
  /** The item's own rows now: read only when the person pinned something besides the app's two. */
  rows(id: string): readonly ActMenuRow[]
  discuss(id: string): void
  /** The caret: the menu "Discutir com quem?" at the sign. */
  other(id: string, opener: HTMLElement): void
  /** Resolves true when the link was copied. */
  copy(id: string): Promise<boolean>
  /** The item's menu, at page coordinates. Absent, the strips have no "…". */
  menu?(id: string, at: { x: number; y: number }, opener: HTMLElement): void
  /** The strips in the page, for a change of the pins. */
  root: HTMLElement
  /** Whether they are in sight: out of sight a change is only marked. */
  visible(): boolean
}

export class ItemStrips {
  private readonly p: StripPorts
  private ids: readonly string[] | undefined
  private stale = false
  private disposed = false
  private readonly sub: IDisposable | undefined
  private copied: { b: HTMLElement; timer: ReturnType<typeof setTimeout> } | undefined

  constructor(p: StripPorts) {
    this.p = p
    this.sub = p.pins?.onDidChange(() => { this.ids = undefined; if (p.visible()) this.repaint(); else this.stale = true })
  }

  /** The strip of an item, made with its row. Whatever else the row puts in it (the block's sign) comes before the signs. */
  make(id: string): HTMLElement {
    const s = document.createElement('span')
    s.className = 'is-ia'
    s.dataset.own = 'strip'
    s.dataset.item = id
    this.fill(s, id)
    return s
  }

  /** The item changed: only the pins that depend on its state can differ, and the app's two do not. */
  update(s: HTMLElement, id: string): void { if (this.extra()) this.fill(s, id) }

  /** The tab came back into sight. */
  shown(): void { if (this.stale) this.repaint() }

  /** The Tab stop of the row reaches its signs too. */
  tab(s: HTMLElement, index: number): void { for (const b of [...s.children] as HTMLElement[]) if (b.tabIndex !== index) b.tabIndex = index }

  /** A click on a sign (from the list's one listener): true when it was one. */
  click(target: HTMLElement): boolean {
    const b = target.closest('[data-do]') as HTMLElement | null
    const id = (b?.closest('.is-ia') as HTMLElement | null)?.dataset.item
    if (!b || id === undefined) return false
    const row = b.dataset.do!
    if (row === DISCUSS_ROW) this.p.discuss(id)
    else if (row === OTHER_ROW) this.p.other(id, b)
    else if (row === MENU_SIGN) { const { left: x, bottom: y } = b.getBoundingClientRect(); this.p.menu?.(id, { x, y }, b) }
    else if (row === LINK_ROW) void this.p.copy(id).then((copied) => { if (copied && !this.disposed) this.said(b) })
    else this.p.rows(id).find((r): r is Item => r !== 'sep' && r.id === row)?.run()
    return true
  }

  dispose(): void { this.disposed = true; this.sub?.dispose(); if (this.copied) clearTimeout(this.copied.timer) }

  // ---- drawing -----------------------------------------------------------------------------

  private pins(): readonly string[] {
    if (this.ids) return this.ids
    this.ids = this.p.pins?.of(this.p.template()) ?? ITEM_PINS
    // The room the rows leave for the signs: one number for the whole tab, no row is measured.
    const talk = this.ids.includes(DISCUSS_ROW)
    const width = this.ids.reduce((w, id) => w + (id === DISCUSS_ROW ? SIGN + CARET : id === OTHER_ROW ? (talk ? 0 : CARET) : SIGN), 0)
    this.p.root.style.setProperty('--is-sw', `${width}px`)
    return this.ids
  }
  private extra(): boolean { return this.pins().some((id) => !ITEM_PINS.includes(id)) }

  private repaint(): void {
    this.stale = false
    for (const s of this.p.root.querySelectorAll<HTMLElement>('.is-ia')) this.fill(s, s.dataset.item!)
  }

  private fill(s: HTMLElement, id: string): void {
    const tab = [...s.children].some((b) => (b as HTMLElement).tabIndex === 0) ? 0 : -1
    for (const b of [...s.children] as HTMLElement[]) if (b.dataset.do !== undefined) b.remove()
    const rows = this.extra() ? this.p.rows(id) : []
    for (const pin of this.pins()) {
      if (pin === DISCUSS_ROW) s.append(sign(pin, 'is-tk', TALK_TEXT.discuss), caret())
      else if (pin === LINK_ROW) s.append(sign(pin, 'is-lk', TALK_TEXT.link))
      else if (pin === OTHER_ROW) { if (!this.pins().includes(DISCUSS_ROW)) s.append(caret()) }
      else {
        const row = rows.find((r): r is Item => r !== 'sep' && r.id === pin)
        if (!row) continue
        const b = sign(pin, 'is-xp', row.label)
        b.append(icon(row.icon as Glyph))
        if (row.disabled) b.disabled = true
        s.append(b)
      }
    }
    if (this.p.menu) {
      const dots = sign(MENU_SIGN, 'is-dots', MENU_TEXT)
      dots.setAttribute('aria-haspopup', 'menu')
      dots.append(icon('dots-three'))
      s.append(dots)
    }
    if (tab === 0) this.tab(s, 0)
  }

  /** The link's sign says for a moment that it was copied. */
  private said(b: HTMLElement): void {
    if (this.copied) { clearTimeout(this.copied.timer); named(this.copied.b, TALK_TEXT.link); this.copied.b.classList.remove('ok') }
    b.classList.add('ok')
    named(b, TALK_TEXT.copied)
    this.copied = { b, timer: setTimeout(() => { this.copied = undefined; b.classList.remove('ok'); named(b, TALK_TEXT.link) }, COPIED_MS) }
  }
}

const named = (b: HTMLElement, label: string): void => { b.title = label; b.setAttribute('aria-label', label) }

function sign(row: string, className: string, label: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = className
  b.dataset.do = row
  b.tabIndex = -1
  named(b, label)
  return b
}
function caret(): HTMLButtonElement {
  const b = sign(OTHER_ROW, 'is-ot', TALK_TEXT.other)
  b.setAttribute('aria-haspopup', 'menu')
  return b
}
