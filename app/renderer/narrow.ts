// The tether when the window is narrow (a phone, or a thin window on the PC): one board of the desk at a time, the desk in front and
// the bell at the top, the bars at the bottom (phone-bars.ts), and everything that opens over the work in one drawer
// (phone-drawer.ts). It only arranges what is on screen: which board is in front is the desk's own focus. The looks are narrow.css,
// all under `body.nw`; from NARROW_PX up the class is gone and the window is as it always was.
import type { Desk } from './desk.ts'
import { icon, type IconName } from './icons.ts'
import { PhoneBars, type PhoneBarsHost } from './phone-bars.ts'
import { phoneDrawer } from './phone-drawer.ts'

/** Below this window width the tether shows one thing at a time. */
export const NARROW_PX = 700
/** How long a dialog that just opened may still send the focus to its field by itself. */
const ARRIVE_MS = 400
/** A finger this long on the same place asks for the menu; a browser that says `contextmenu` by itself does it sooner. */
const HOLD_MS = 600
const HOLD_SLACK = 10
/** The window lost this much height with a field being written: the keyboard is on screen. */
const KEYBOARD_PX = 120

const coarse = matchMedia('(pointer: coarse)')
/** The main pointer is a finger: focusing a field on its own would bring the keyboard over the work. */
export const byTouch = (): boolean => coarse.matches
export const isNarrow = (): boolean => document.body.classList.contains('nw')

export interface NarrowDesk { id: string; name: string; color?: string; icon?: IconName }

export interface NarrowHost {
  /** The desk on screen. */
  desk(): Desk | undefined
  /** The same desk, as the top says it. */
  front(): NarrowDesk | undefined
  /** The desk's own menu (a long press on its name). */
  deskMenu(id: string, x: number, y: number): void
  bars: PhoneBarsHost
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
const dot = (color: string | undefined): HTMLElement => { const d = el('span', 'nw-dot'); if (color) d.style.setProperty('--c', color); return d }

/**
 * The dockview splits on the way from the desk down to the board in front: the ones narrow.css lets be seen. A desk with no board
 * has its empty state in the grid of its frame, and that is what is in front.
 */
export function wayToFront(desk: Pick<Desk, 'element' | 'activeFrame' | 'frames'>, board: Element | undefined): Set<Element> {
  const on = new Set<Element>()
  const frame = desk.activeFrame ?? [...desk.frames.values()][0]
  for (let e = board ?? frame?.element.querySelector('.dv-dockview') ?? null; e && e !== desk.element; e = e.parentElement) if (e.classList.contains('dv-view')) on.add(e)
  return on
}

export class Narrow {
  private readonly host: NarrowHost
  private readonly deskName = el('div', 'nw-desk')
  private readonly bars: PhoneBars
  private readonly stack = el('div', 'nw-stack-bar')
  private queued = false
  private shownKey = ''
  private stackKey = ''
  /** The tallest window seen at this width: what the keyboard takes is measured from it. */
  private tall = { width: 0, height: 0 }

  constructor(toolbar: HTMLElement, workbench: HTMLElement, bell: HTMLElement, host: NarrowHost) {
    this.host = host
    this.bars = new PhoneBars(host.bars)
    this.deskName.addEventListener('contextmenu', ev => {
      const desk = host.front()
      if (!desk) return
      ev.preventDefault()
      ev.stopPropagation()
      host.deskMenu(desk.id, ev.clientX, ev.clientY)
    })
    // Before the bell opens its list: the pads' bar gives it the room.
    bell.addEventListener('click', () => { if (isNarrow()) this.bars.collapse() }, true)
    this.stack.setAttribute('role', 'tablist')
    this.stack.setAttribute('aria-label', 'Quadros desta mesa')
    this.stack.hidden = true
    toolbar.prepend(el('div', 'nw-top', this.deskName))
    workbench.prepend(this.stack)
    workbench.append(this.bars.element)
    window.addEventListener('resize', () => { this.fit() })
    window.visualViewport?.addEventListener('resize', () => { this.fitKeyboard() })
    window.visualViewport?.addEventListener('scroll', () => { this.fitKeyboard() })
    document.addEventListener('focusin', () => { this.fitKeyboard() })
    document.addEventListener('focusout', () => { requestAnimationFrame(() => { this.fitKeyboard() }) })
    coarse.addEventListener('change', () => { document.body.classList.toggle('by-touch', byTouch()) })
    document.body.classList.toggle('by-touch', byTouch())
    tellViewport()
    holdForMenu()
    tellKeys()
    holdKeyboard()
    this.fit()
  }

  private fit(): void {
    const narrow = window.innerWidth < NARROW_PX
    if (narrow !== isNarrow()) {
      document.body.classList.toggle('nw', narrow)
      phoneDrawer.close()
      this.bars.collapse()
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
    this.bars.draw()
  }

  private drawTop(): void {
    const desk = this.host.front()
    const key = JSON.stringify([desk?.name, desk?.color, desk?.icon])
    if (key === this.shownKey) return
    this.shownKey = key
    this.deskName.replaceChildren(desk?.icon ? icon(desk.icon) : dot(desk?.color), el('span', 'nw-name', desk?.name ?? ''))
    document.body.style.setProperty('--nw-desk', desk?.color ?? 'var(--fg-dim)')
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
      const on = wayToFront(desk, front?.group.element)
      const was = [...desk.element.querySelectorAll('.nw-on')]
      if (was.length !== on.size || was.some(e => !on.has(e))) {
        for (const e of was) if (!on.has(e)) e.classList.remove('nw-on')
        for (const e of on) e.classList.add('nw-on')
        tellSight(desk.element)
      }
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
    for (const e of document.querySelectorAll('.desk-layer')) tellSight(e)
    this.stackKey = ''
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
    // What is fixed to the window's foot goes up by what the keyboard covers.
    document.body.style.setProperty('--nw-kb', covered ? `${Math.round(window.innerHeight - vv.height)}px` : '0px')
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

/**
 * A board came to the front, or left it, with its desk still in place. Who watches whether a pane is seen (the terminal's reporter,
 * a board, a channel) looks again when the class of its desk's layer changes: it changes here, after the way to the board is marked.
 */
function tellSight(inside: Element): void { inside.closest('.desk-layer')?.classList.toggle('nw-turn') }

/**
 * A dialog that opens by touch does not call the keyboard: the field it goes to when it opens waits for the finger, and the dialog
 * itself takes the focus. By keyboard it goes to the field as always.
 */
function holdKeyboard(): void {
  const known = new WeakSet<Element>()
  let arriving: { dialog: HTMLElement; until: number } | undefined
  document.addEventListener('focusin', ev => {
    if (!isNarrow() || document.body.classList.contains('nw-keys') || !(ev.target instanceof Element)) return
    const dialog = ev.target.closest<HTMLElement>('dialog[open]')
    if (!dialog) return
    if (!known.has(dialog)) { known.add(dialog); arriving = { dialog, until: performance.now() + ARRIVE_MS } }
    if (arriving?.dialog !== dialog || performance.now() > arriving.until || !ev.target.matches('input:not([type="checkbox"], [type="radio"]), textarea, [contenteditable="true"]')) return
    if (!dialog.hasAttribute('tabindex')) dialog.tabIndex = -1
    dialog.focus({ preventScroll: true })
  }, true)
  document.addEventListener('pointerdown', () => { arriving = undefined }, true)
  document.addEventListener('close', ev => { if (ev.target instanceof Element) known.delete(ev.target) }, true)
}

/** `body.nw-keys`: the person moves by keyboard, so where the focus is shows. A menu focuses its first row however it was opened, and the browser alone would ring it after a tap. */
function tellKeys(): void {
  const say = (on: boolean): void => { document.body.classList.toggle('nw-keys', on) }
  document.addEventListener('keydown', ev => { if (/^(?:Tab|Arrow|Home$|End$|Page)/.test(ev.key)) say(true) }, true)
  document.addEventListener('pointerdown', () => { say(false) }, true)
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
