// The one drawer of the narrow window (narrow.ts, `body.nw`): whatever opens over the work there comes up from the bottom, above
// the bars and below the top. A root view and the ones pushed over it, each with "‹ Voltar" to the one before. Pulling the handle up opens it whole, down
// closes it; a tap outside, Esc and the phone's back close it too. Who opens it brings the content; the look is phone-drawer.css.
import { isAfar } from './afar.ts'
import { FREEZES_ATTR } from './overlay-freeze.ts'

export interface PhoneView {
  /** Plain text. */
  title: string
  /** Scrolls. */
  body: HTMLElement
  /** Fixed under the body (a search field). */
  foot?: HTMLElement
  /** Opens at full height. */
  tall?: boolean
  /** This view left the screen, whatever the way. */
  onClose?(): void
}

export interface PhoneDrawer {
  /** Opens with this view as the root; what was open closes first. `key` says who is open ("menu:…", "pad:…", "desks"). */
  open(key: string, view: PhoneView): void
  /** A view over the one in front, with "‹ Voltar" to it; each goes over the last (a pad, its menu, a submenu). */
  push(view: PhoneView): void
  back(): void
  close(): void
  readonly key: string | undefined
  onChange(fn: () => void): { dispose(): void }
}

/** For who lends a live element to the drawer (a pad): the view stays drawn while the drawer goes down, and this says its element is free. */
export interface LentView extends PhoneView { onLeft?(): void }

/** How long the drawer takes to leave (phone-drawer.css has the same time). */
const LEAVE_MS = 200
/** The handle moved this much: it was pulled, not tapped. */
const PULL_SLACK = 6
const PULL_UP = 30
const PULL_DOWN = 70
/** A pull this long closes even the drawer that is whole; a shorter one brings it back to its first height. */
const PULL_DOWN_WHOLE = 220
/** Inside the drawer, Esc is what these run or edit takes. */
const ESC_OWNERS = '.xterm, .monaco-editor, .md-editor'

interface Shown { view: LentView; element: HTMLElement }

class Drawer implements PhoneDrawer {
  private stack: Shown[] = []
  /** What closed and is still drawn, on its way down. */
  private left: Shown[] = []
  private openKey: string | undefined
  private readonly listeners = new Set<() => void>()
  private root: HTMLElement | undefined
  private sheet!: HTMLElement
  private grab!: HTMLButtonElement
  private views!: HTMLElement
  private leaving = 0
  private count = 0
  /** Where the keyboard was when the drawer opened. */
  private from: HTMLElement | undefined
  /** The browser's history, only on the web page: our entry is there (`held`), or on its way out (`dropping`). */
  private held = false
  private dropping = false

  get key(): string | undefined { return this.openKey }

  onChange(fn: () => void): { dispose(): void } {
    this.listeners.add(fn)
    return { dispose: () => { this.listeners.delete(fn) } }
  }

  open(key: string, view: PhoneView): void {
    if (!document.body.classList.contains('nw')) return
    const root = this.build()
    const already = this.openKey !== undefined
    if (!already) {
      const at = document.activeElement
      this.from = at instanceof HTMLElement && at !== document.body ? at : undefined
    }
    const old = this.stack
    this.stack = []
    this.openKey = undefined
    this.gone(old)
    this.left.push(...old)
    this.settleLeave()
    const home = this.home()
    if (root.parentElement !== home) home.append(root)
    root.classList.toggle('in-dialog', home !== document.body)
    root.dataset.key = key
    this.openKey = key
    this.sheet.classList.toggle('full', view.tall === true)
    this.show(view)
    if (!already) this.sheet.getBoundingClientRect() // the way up starts from below
    root.classList.add('on')
    this.sheet.focus({ preventScroll: true })
    this.changed()
  }

  push(view: PhoneView): void {
    if (this.openKey === undefined) { this.open('view', view); return }
    const front = this.stack.at(-1)
    front?.element.classList.add('under')
    front?.element.toggleAttribute('inert', true)
    if (view.tall) this.sheet.classList.add('full')
    this.show(view)
    this.sheet.focus({ preventScroll: true })
    this.changed()
  }

  back(): void {
    if (this.stack.length < 2) { this.close(); return }
    const top = this.stack.splice(-1)
    this.takeOut(top)
    const under = this.stack.at(-1)!
    under.element.classList.remove('under')
    under.element.removeAttribute('inert')
    this.sheet.setAttribute('aria-labelledby', under.element.dataset.title!)
    this.gone(top)
    if (this.openKey !== undefined) this.sheet.focus({ preventScroll: true })
    this.changed()
  }

  close(): void {
    if (this.openKey === undefined || !this.root) return
    const old = this.stack
    const held = this.root.contains(document.activeElement)
    this.stack = []
    this.left.push(...old)
    this.openKey = undefined
    this.root.classList.remove('on')
    this.leaving = window.setTimeout(() => { this.settleLeave(); if (this.openKey === undefined) this.root?.remove() }, LEAVE_MS)
    const from = this.from
    this.from = undefined
    // Back to where the keyboard was, but not to a field under a finger: that would bring the keys up over the work.
    const field = matchMedia('(pointer: coarse)').matches && from?.matches('input, textarea, [contenteditable="true"]')
    if (held && from?.isConnected && !field) from.focus({ preventScroll: true })
    else if (held) (document.activeElement as HTMLElement | null)?.blur()
    this.gone(old)
    this.changed()
  }

  /** Tells views they left, the one in front first. */
  private gone(views: readonly Shown[]): void {
    for (const s of [...views].reverse()) {
      try { s.view.onClose?.() } catch (err) { console.error('gaveta do celular: erro ao fechar', err) }
    }
  }

  /** The way down ended, or something opens before it did: the last view leaves the page. */
  private settleLeave(): void {
    clearTimeout(this.leaving)
    this.takeOut(this.left.splice(0))
  }

  private takeOut(views: readonly Shown[]): void {
    for (const s of views) {
      try { s.view.onLeft?.() } catch (err) { console.error('gaveta do celular: erro ao devolver', err) }
      s.element.remove()
    }
  }

  private changed(): void {
    document.body.classList.toggle('dwr-open', this.openKey !== undefined)
    this.keepHistory()
    for (const fn of [...this.listeners]) fn()
  }

  private show(view: PhoneView): void {
    const id = `phone-drawer-title-${++this.count}`
    const second = this.stack.length > 0
    const element = document.createElement('div')
    element.className = 'dwr-view'
    element.dataset.title = id
    const head = document.createElement('div')
    head.className = 'dwr-head'
    if (second) {
      const back = document.createElement('button')
      back.type = 'button'
      back.className = 'dwr-back'
      back.textContent = '‹ Voltar'
      back.addEventListener('click', () => { this.back() })
      head.append(back)
    }
    const title = document.createElement('h2')
    title.id = id
    title.textContent = view.title
    head.append(title)
    this.pull(head)
    const body = document.createElement('div')
    body.className = 'dwr-body'
    body.append(view.body)
    element.append(head, body)
    if (view.foot) {
      const foot = document.createElement('div')
      foot.className = 'dwr-foot'
      foot.append(view.foot)
      element.append(foot)
    }
    this.stack.push({ view, element })
    this.views.append(element)
    this.sheet.setAttribute('aria-labelledby', id)
  }

  /** Where it is drawn: a modal dialog on screen makes everything outside it inert, so the drawer goes in it. */
  private home(): HTMLElement {
    return [...document.querySelectorAll<HTMLElement>('dialog:modal')].at(-1) ?? document.body
  }

  private build(): HTMLElement {
    if (this.root) return this.root
    const root = document.createElement('div')
    root.id = 'phone-drawer'
    root.setAttribute(FREEZES_ATTR, '') // a native page (the browser's) would be painted over it
    const shade = document.createElement('div')
    shade.className = 'dwr-shade'
    shade.addEventListener('click', ev => { ev.stopPropagation(); this.close() })
    const sheet = document.createElement('section')
    sheet.className = 'dwr-sheet'
    sheet.setAttribute('role', 'dialog')
    sheet.tabIndex = -1
    const grab = document.createElement('button')
    grab.type = 'button'
    grab.className = 'dwr-grab'
    grab.setAttribute('aria-label', 'Abrir inteira ou reduzir')
    const views = document.createElement('div')
    views.className = 'dwr-views'
    sheet.append(grab, views)
    root.append(shade, sheet)
    this.root = root
    this.sheet = sheet
    this.grab = grab
    this.views = views
    this.pull(grab)
    document.addEventListener('keydown', ev => { this.escape(ev) }, true)
    // The dialog it was drawn in closed: so does it.
    document.addEventListener('close', ev => { if (ev.target instanceof Node && ev.target !== root && ev.target.contains(root)) this.close() }, true)
    if (isAfar()) window.addEventListener('popstate', () => { this.popped() })
    return root
  }

  private escape(ev: KeyboardEvent): void {
    if (ev.key !== 'Escape' || this.openKey === undefined || ev.defaultPrevented) return
    if (this.home() !== this.root!.parentElement) return // a dialog came over it: Esc is the dialog's
    const menu = document.getElementById('ctx-menu')
    if (menu && !this.root!.contains(menu)) return // a menu drawn over the drawer
    const t = ev.target instanceof Element ? ev.target : undefined
    if (t && this.root!.contains(t) && t.closest(ESC_OWNERS)) return
    ev.preventDefault()
    ev.stopPropagation()
    this.back()
  }

  /** The handle and the title are pulled: up opens it whole, down brings it back or closes it. A tap on the handle does the same. */
  private pull(el: HTMLElement): void {
    let press: { id: number; y: number; dy: number } | undefined
    let moved = false
    el.addEventListener('pointerdown', ev => {
      moved = false
      if (!ev.isPrimary || ev.button !== 0) return
      if (el !== this.grab && (ev.target as Element).closest('button')) return
      press = { id: ev.pointerId, y: ev.clientY, dy: 0 }
      el.setPointerCapture(ev.pointerId)
      this.sheet.style.transition = 'none'
    })
    el.addEventListener('pointermove', ev => {
      if (press?.id !== ev.pointerId) return
      press.dy = ev.clientY - press.y
      if (Math.abs(press.dy) > PULL_SLACK) moved = true
      this.sheet.style.transform = `translateY(${Math.max(0, press.dy)}px)`
    })
    const end = (ev: PointerEvent): void => {
      if (press?.id !== ev.pointerId) return
      const dy = ev.type === 'pointercancel' ? 0 : press.dy
      press = undefined
      this.sheet.style.transition = ''
      this.sheet.style.transform = ''
      const whole = this.sheet.classList.contains('full')
      if (dy < -PULL_UP) this.sheet.classList.add('full')
      else if (dy > PULL_DOWN) {
        if (whole && dy < PULL_DOWN_WHOLE) this.sheet.classList.remove('full')
        else this.close()
      }
    }
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
    if (el === this.grab) el.addEventListener('click', () => { if (!moved) this.sheet.classList.toggle('full') })
  }

  // ---------- the phone's back, on the web page ----------

  /** One entry of the history while something is open. `history.back()` answers later, so what changed meanwhile is settled then. */
  private keepHistory(): void {
    if (!isAfar() || this.dropping) return
    const open = this.openKey !== undefined
    if (open && !this.held) {
      const state: unknown = history.state
      history.pushState({ ...(typeof state === 'object' ? state : {}), phoneDrawer: true }, '')
      this.held = true
    } else if (!open && this.held) {
      // Closed to open another in the same turn: the entry stays.
      setTimeout(() => {
        if (this.openKey !== undefined || !this.held || this.dropping) return
        this.dropping = true
        history.back()
      }, 0)
    }
  }

  private popped(): void {
    if (this.dropping) { this.dropping = false; this.held = false; this.keepHistory(); return }
    if (!this.held) return
    this.held = false
    this.back()
  }
}

/** One per window; opens only while the window is narrow (narrow.ts isNarrow). */
export const phoneDrawer: PhoneDrawer = new Drawer()
