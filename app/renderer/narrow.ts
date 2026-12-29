// The tether when the window is narrow (a phone, or a thin window on the PC): one board of the desk at a time, the pads in one bar
// at the bottom, the desk in front and what needs the person at the top. It only arranges what is on screen: which board is in
// front is the desk's own focus, the pad open over the work is the side bars' `phone` state, and nothing here is saved.
// The looks are narrow.css, all under `body.nw`; from NARROW_PX up the class is gone and the window is as it always was.
import type { Desk } from './desk.ts'
import type { DeskMark } from './desk-mark.ts'
import { markAttention } from './desk-mark.ts'
import { icon, type IconName } from './icons.ts'

/** Below this window width the tether shows one thing at a time. */
export const NARROW_PX = 700
/** A finger this long on the same place asks for the menu; a browser that says `contextmenu` by itself does it sooner. */
const HOLD_MS = 600
const HOLD_SLACK = 10
/** The window lost this much height with a field being written: the keyboard is on screen. */
const KEYBOARD_PX = 120

const coarse = matchMedia('(pointer: coarse)')
/** The main pointer is a finger: focusing a field on its own would bring the keyboard over the work. */
export const byTouch = (): boolean => coarse.matches
export const isNarrow = (): boolean => document.body.classList.contains('nw')

export interface NarrowDesk { id: string; name: string; color?: string; icon?: IconName; active: boolean; asleep?: boolean; mark: DeskMark }
export interface NarrowNeed { label: string; count: number; icon: IconName; color?: string; run(): void }

export interface NarrowHost {
  /** The desk on screen. */
  desk(): Desk | undefined
  /** The desks to choose from: the row's own, then the fixed ones (`fixed`). */
  desks(): { row: NarrowDesk[]; fixed: NarrowDesk[] }
  goTo(id: string): void
  /** The desk's own menu; undefined for one that has none. */
  deskMenu(id: string, x: number, y: number): void
  /** What waits for the person, in every desk. */
  needs(): NarrowNeed[]
  /** The bell's list, opened from what needs the person. */
  notices(): void
  create?(): void
  /** The window became narrow, or stopped being. */
  changed(narrow: boolean): void
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const button = (className: string, label: string, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = el('button', className, ...children)
  b.type = 'button'
  b.setAttribute('aria-label', label)
  return b
}
const count = (n: number): HTMLElement => el('span', 'cnt', n > 99 ? '99+' : String(n))
const dot = (color: string | undefined): HTMLElement => { const d = el('span', 'nw-dot'); if (color) d.style.setProperty('--c', color); return d }

export class Narrow {
  private readonly host: NarrowHost
  private readonly deskButton = button('nw-desk', 'Mesas')
  private readonly needButton = button('ib nw-need', 'Precisa de você')
  private readonly stack = el('div', 'nw-stack-bar')
  private sheet: HTMLElement | undefined
  private queued = false
  private shownKey = ''
  private stackKey = ''
  /** The tallest window seen at this width: what the keyboard takes is measured from it. */
  private tall = { width: 0, height: 0 }

  constructor(toolbar: HTMLElement, workbench: HTMLElement, host: NarrowHost) {
    this.host = host
    this.deskButton.setAttribute('aria-haspopup', 'dialog')
    this.needButton.setAttribute('aria-haspopup', 'dialog')
    this.deskButton.addEventListener('click', () => { this.toggleSheet('desks') })
    this.needButton.addEventListener('click', () => { this.toggleSheet('needs') })
    this.stack.setAttribute('role', 'tablist')
    this.stack.setAttribute('aria-label', 'Quadros desta mesa')
    this.stack.hidden = true
    toolbar.prepend(el('div', 'nw-top', this.deskButton, this.needButton))
    workbench.prepend(this.stack)
    window.addEventListener('resize', () => { this.fit() })
    window.visualViewport?.addEventListener('resize', () => { this.fitKeyboard() })
    window.visualViewport?.addEventListener('scroll', () => { this.fitKeyboard() })
    document.addEventListener('focusin', () => { this.fitKeyboard() })
    document.addEventListener('focusout', () => { requestAnimationFrame(() => { this.fitKeyboard() }) })
    coarse.addEventListener('change', () => { document.body.classList.toggle('by-touch', byTouch()) })
    document.body.classList.toggle('by-touch', byTouch())
    tellViewport()
    holdForMenu()
    this.fit()
  }

  private fit(): void {
    const narrow = window.innerWidth < NARROW_PX
    if (narrow !== isNarrow()) {
      document.body.classList.toggle('nw', narrow)
      this.closeSheet()
      this.host.changed(narrow)
      if (!narrow) this.unstack()
    }
    this.fitKeyboard()
    this.refresh()
  }

  /** The screen may have changed (a desk, a board in front, a mark): drawn once, however many ask in the same turn. */
  refresh(): void {
    if (this.queued || !isNarrow()) return
    this.queued = true
    queueMicrotask(() => { this.queued = false; if (isNarrow()) this.draw() })
  }

  private draw(): void {
    this.drawTop()
    this.drawStack()
    if (this.sheet) this.fillSheet()
  }

  private drawTop(): void {
    const { row, fixed } = this.host.desks()
    const desk = [...row, ...fixed].find(d => d.active)
    const waiting = this.host.needs().reduce((n, x) => n + x.count, 0)
    const key = JSON.stringify([desk?.name, desk?.color, desk?.icon, waiting])
    if (key === this.shownKey) return
    this.shownKey = key
    this.deskButton.replaceChildren(desk?.icon ? icon(desk.icon) : dot(desk?.color), el('span', 'nw-name', desk?.name ?? 'Mesas'), icon('caret-down'))
    this.deskButton.style.setProperty('--c', desk?.color ?? 'var(--fg)')
    this.deskButton.setAttribute('aria-label', `Mesa ${desk?.name ?? ''}: trocar de mesa`)
    this.needButton.replaceChildren(icon('bell'), ...(waiting > 0 ? [count(waiting)] : []))
    this.needButton.setAttribute('aria-label', waiting > 0 ? `${waiting} esperando você` : 'Nada espera por você')
  }

  // ---------- one board at a time ----------

  /** Marks the way down to the board in front, in the desk's grid and in its frame's; narrow.css shows that way alone, over the whole room. */
  private drawStack(): void {
    const desk = this.host.desk()
    const groups = desk ? [...desk.frames.values()].flatMap(f => f.dock?.groups.map(g => ({ frame: f, group: g })) ?? []) : []
    groups.sort((a, b) => a.group.element.compareDocumentPosition(b.group.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
    const frame = desk?.activeFrame
    const front = groups.find(g => g.frame === frame && g.group === frame?.dock.activeGroup) ?? groups.find(g => g.frame === frame) ?? groups[0]
    if (desk) {
      const on = new Set<Element>()
      for (let e: Element | null = front?.group.element ?? null; e && e !== desk.element; e = e.parentElement) if (e.classList.contains('dv-view')) on.add(e)
      for (const e of desk.element.querySelectorAll('.nw-on')) if (!on.has(e)) e.classList.remove('nw-on')
      for (const e of on) e.classList.add('nw-on')
    }
    const chips = groups.map(({ frame: f, group }, i) => ({ frame: f.id, group: group.id, on: group === front?.group, title: group.activePanel?.title ?? `Quadro ${i + 1}`, more: group.panels.length - 1, attn: group.element.querySelector('.tether-tab .attn:not([hidden]):not(.busy), .tether-tab .tab-count:not([hidden])') !== null }))
    const key = JSON.stringify([desk?.meta.id, chips])
    if (key === this.stackKey) return
    this.stackKey = key
    this.stack.hidden = groups.length < 2
    this.stack.replaceChildren(...chips.map((c, i) => {
      const group = groups[i]!.group
      const b = button(`nw-chip${c.on ? ' on' : ''}`, `Quadro ${i + 1} de ${chips.length}: ${c.title}`)
      const glyph = group.element.querySelector('.dv-active-tab .tether-tab .kind .ph')?.cloneNode(true)
      if (glyph) b.append(glyph)
      b.append(el('span', 'nw-name', c.title))
      if (c.more > 0) b.append(el('span', 'nw-more', `+${c.more}`))
      if (c.attn) b.append(el('span', 'nw-attn'))
      b.setAttribute('role', 'tab')
      b.setAttribute('aria-selected', String(c.on))
      b.addEventListener('click', () => {
        // Looked up now: the desk may have been drawn again since this chip was.
        const now = this.host.desk()
        const at = now?.frames.get(c.frame)
        now?.focusFrame(c.frame)
        at?.dock.getGroup(c.group)?.activePanel?.api.setActive()
        this.refresh()
      })
      return b
    }))
    this.stack.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  private unstack(): void {
    for (const e of document.querySelectorAll('.nw-on')) e.classList.remove('nw-on')
    this.stackKey = ''
  }

  // ---------- the list of desks, and what needs the person ----------

  private toggleSheet(kind: 'desks' | 'needs'): void {
    const same = this.sheet?.dataset.kind === kind
    this.closeSheet()
    if (same) return
    const sheet = el('div', 'nw-sheet')
    sheet.dataset.kind = kind
    sheet.setAttribute('role', 'dialog')
    sheet.setAttribute('aria-label', kind === 'desks' ? 'Mesas' : 'Precisa de você')
    this.sheet = sheet
    ;(kind === 'desks' ? this.deskButton : this.needButton).setAttribute('aria-expanded', 'true')
    this.fillSheet()
    document.body.append(sheet)
    document.addEventListener('pointerdown', this.outside, true)
    document.addEventListener('keydown', this.escape, true)
    sheet.querySelector('.on')?.scrollIntoView({ block: 'center' })
  }

  private readonly outside = (ev: Event): void => {
    const t = ev.target as Element | null
    if (t?.closest('.nw-sheet, .nw-top, .menu, dialog')) return
    this.closeSheet()
  }

  private readonly escape = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || document.getElementById('ctx-menu')) return
    ev.preventDefault()
    ev.stopPropagation()
    this.closeSheet()
  }

  closeSheet(): void {
    this.sheet?.remove()
    this.sheet = undefined
    this.deskButton.setAttribute('aria-expanded', 'false')
    this.needButton.setAttribute('aria-expanded', 'false')
    document.removeEventListener('pointerdown', this.outside, true)
    document.removeEventListener('keydown', this.escape, true)
  }

  private fillSheet(): void {
    const sheet = this.sheet!
    const at = sheet.scrollTop
    sheet.replaceChildren(...(sheet.dataset.kind === 'desks' ? this.deskRows() : this.needRows()))
    sheet.scrollTop = at
  }

  private deskRows(): HTMLElement[] {
    const { row, fixed } = this.host.desks()
    const head = (text: string): HTMLElement => el('p', 'nw-head', text)
    const line = (d: NarrowDesk, menu: boolean): HTMLElement => {
      const n = markAttention(d.mark)
      const waiting = n.done + n.waiting
      const go = button('nw-go', d.name, d.icon ? icon(d.icon) : dot(d.color), el('span', 'nw-name', d.name))
      if (waiting > 0) go.append(count(waiting))
      else if (d.mark === 'busy') go.append(el('span', 'busy-dot'))
      if (d.active) go.setAttribute('aria-current', 'true')
      go.addEventListener('click', () => { this.closeSheet(); this.host.goTo(d.id) })
      const li = el('div', `nw-row${d.active ? ' on' : ''}${d.asleep ? ' asleep' : ''}`, go)
      if (d.color) li.style.setProperty('--c', d.color)
      if (menu) {
        const more = button('ib nw-dots', `Mais opções de ${d.name}`, icon('dots-three'))
        const open = (x: number, y: number): void => { this.host.deskMenu(d.id, x, y) }
        more.addEventListener('click', ev => { ev.stopPropagation(); const r = more.getBoundingClientRect(); open(r.right, r.bottom) })
        go.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); open(ev.clientX, ev.clientY) })
        li.append(more)
      }
      return li
    }
    const asleep = row.filter(d => d.asleep && !d.active)
    const awake = row.filter(d => !asleep.includes(d))
    const add = this.host.create && button('nw-go nw-add', 'Nova mesa', icon('plus'), el('span', 'nw-name', 'Nova mesa'))
    add?.addEventListener('click', () => { this.closeSheet(); this.host.create?.() })
    return [
      head('Mesas'), ...awake.map(d => line(d, true)), ...(add ? [el('div', 'nw-row', add)] : []),
      ...(fixed.length > 0 ? [head('Fixas'), ...fixed.map(d => line(d, false))] : []),
      ...(asleep.length > 0 ? [head('Hibernadas'), ...asleep.map(d => line(d, true))] : []),
    ]
  }

  private needRows(): HTMLElement[] {
    const needs = this.host.needs()
    const line = (label: string, glyph: Node, run: () => void, n = 0): HTMLElement => {
      const go = button('nw-go', label, glyph, el('span', 'nw-name', label), ...(n > 0 ? [count(n)] : []))
      go.addEventListener('click', () => { this.closeSheet(); run() })
      return el('div', 'nw-row', go)
    }
    return [
      el('p', 'nw-head', 'Precisa de você'),
      ...(needs.length > 0 ? needs.map(n => line(n.label, n.color ? dot(n.color) : icon(n.icon), n.run, n.count)) : [el('p', 'nw-none', 'Nada espera por você agora.')]),
      line('Notificações', icon('bell'), () => { this.host.notices() }),
    ]
  }

  // ---------- the keyboard on screen ----------

  /** The page takes the height the keyboard leaves (a browser that only covers the page says it in `visualViewport`), and the field stays in it. */
  private fitKeyboard(): void {
    const vv = window.visualViewport
    if (!byTouch() || !vv || vv.scale > 1.01) return
    if (this.tall.width !== window.innerWidth) this.tall = { width: window.innerWidth, height: 0 }
    this.tall.height = Math.max(this.tall.height, vv.height)
    const field = document.activeElement instanceof HTMLElement && document.activeElement.matches('input, textarea, [contenteditable="true"], [contenteditable=""]') ? document.activeElement : undefined
    const open = !!field && this.tall.height - vv.height > KEYBOARD_PX
    const covered = window.innerHeight - vv.height > 1
    document.body.style.height = covered ? `${Math.round(vv.height)}px` : ''
    if (covered && window.scrollY) window.scrollTo(0, 0)
    const was = document.body.classList.contains('nw-writing')
    document.body.classList.toggle('nw-writing', open)
    if (open && !was) setTimeout(() => { if (field?.isConnected) field.scrollIntoView({ block: 'nearest' }) }, 60)
  }
}

/** The page's viewport, for a phone: edge to edge, and the keyboard takes room instead of covering (where the browser knows how). */
function tellViewport(): void {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  if (!meta) { meta = document.createElement('meta'); meta.name = 'viewport'; document.head.append(meta) }
  meta.content = 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content'
}

/** A long press asks for the menu a right click opens, on the browsers that do not say it by themselves (iOS). */
function holdForMenu(): void {
  let press: { id: number; x: number; y: number; target: Element; timer: number } | undefined
  let swallow = false
  const drop = (): void => { if (press) clearTimeout(press.timer); press = undefined }
  document.addEventListener('contextmenu', ev => {
    if (!ev.isTrusted) return
    drop()
    if (swallow) { ev.preventDefault(); ev.stopImmediatePropagation() } // said late, on the release: the menu is already open
  }, true)
  document.addEventListener('pointerdown', ev => {
    drop()
    swallow = false
    if (!isNarrow() && !byTouch()) return
    if (ev.pointerType !== 'touch' || !ev.isPrimary || !(ev.target instanceof Element)) return
    if (ev.target.closest('input, textarea, [contenteditable="true"], .monaco-editor')) return
    const target = ev.target
    const { clientX: x, clientY: y } = ev
    press = { id: ev.pointerId, x, y, target, timer: window.setTimeout(() => {
      press = undefined
      if (!target.isConnected) return
      // Nobody took it: the finger only rested, and its tap still counts.
      swallow = !target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 2 }))
    }, HOLD_MS) }
  }, true)
  document.addEventListener('pointermove', ev => { if (press?.id === ev.pointerId && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > HOLD_SLACK) drop() }, true)
  for (const type of ['pointerup', 'pointercancel', 'scroll'] as const) document.addEventListener(type, drop, true)
  document.addEventListener('click', ev => { if (!swallow) return; swallow = false; ev.preventDefault(); ev.stopImmediatePropagation() }, true)
}
