// The two bars at the bottom of the narrow window (narrow.ts): the fixed one, six places always the same, and over it the pads of
// the side the person asked for, five places she chooses (phone-pins.ts) and "Ajustar". A place never moves and never stretches: an
// empty one takes its room and does nothing. Whatever a place opens comes up in the drawer (phone-drawer.ts).
import { icon, ICON_NAMES, type IconName } from './icons.ts'
import { phoneDrawer } from './phone-drawer.ts'
import { barName, flipPin, pinRow, PIN_SLOTS, readPins, swapPins, type PhonePins, type Pin, type PinRow, type PinStore } from './phone-pins.ts'
import { countLabel, type Badge } from './seal-rules.ts'
import type { Side } from './sidebar-rules.ts'

export interface PhoneBarsHost {
  /** The pads of a side, in its order. */
  pads(side: Side): readonly Pin[]
  badge(padId: string): Badge | undefined
  /** Opens a pad in the drawer. */
  openPad(padId: string): void
  /** The pad's own menu (a long press on its place). */
  padMenu(padId: string, x: number, y: number, opener: HTMLElement): void
  /** How many desks, and how many conversations, wait for the person. */
  waiting(): { desks: number; chats: number }
  openDesks(): void
  openChats(): void
  openSearch(): void
  openMenu(): void
  pins: PinStore
}

/** The keys the drawer says when it is a tab's: the funnel's (phone-funnel.ts), the palette's, the app menu's (menu-phone.ts). */
const TAB_KEY = { desks: 'desks', chats: 'chats', search: 'palette', menu: 'menu:app-menu' } as const
type Tab = keyof typeof TAB_KEY

const SIDE_NAME: Record<Side, string> = { left: 'Esquerda', right: 'Direita' }

interface Place {
  icon: string
  /** Under the icon. */
  text: string
  /** Read aloud. */
  label: string
  count?: number
  /** Something waits, with no number. */
  pip?: boolean
  /** The count only informs: nobody waits. */
  plain?: boolean
  on?: boolean
  /** It keeps its place, dimmed, and does nothing. */
  off?: boolean
  expanded?: boolean
  mirrored?: boolean
  run(): void
  menu?(x: number, y: number, opener: HTMLElement): void
}

const glyph = (name: string): SVGSVGElement => icon(ICON_NAMES.includes(name as IconName) ? name as IconName : 'squares-four')

/** One place of a bar: the same button for as long as the bar lives, so a tap is never lost to a redraw. */
class PlaceButton {
  readonly element = document.createElement('button')
  private place: Place | undefined
  private key: string | undefined

  constructor() {
    this.element.type = 'button'
    this.element.className = 'nw-place'
    this.element.addEventListener('mousedown', ev => { ev.preventDefault() }) // the keyboard stays where it is until something opens
    this.element.addEventListener('click', () => { if (!this.place?.off) this.place?.run() })
    this.element.addEventListener('contextmenu', ev => {
      ev.preventDefault()
      this.place?.menu?.(ev.clientX, ev.clientY, this.element)
    })
  }

  set(place: Place | undefined): void {
    this.place = place
    const key = JSON.stringify(place ?? null)
    if (key === this.key) return
    this.key = key
    const b = this.element
    b.disabled = !place || place.off === true
    b.classList.toggle('empty', !place)
    b.classList.toggle('on', place?.on === true)
    b.classList.toggle('off', place?.off === true)
    b.classList.toggle('mirrored', place?.mirrored === true)
    b.removeAttribute('aria-hidden')
    if (place?.expanded === undefined) b.removeAttribute('aria-expanded'); else b.setAttribute('aria-expanded', String(place.expanded))
    if (!place) { b.setAttribute('aria-hidden', 'true'); b.removeAttribute('aria-label'); b.replaceChildren(); return }
    b.setAttribute('aria-label', place.count ? `${place.label}, ${place.count}` : place.label)
    const text = document.createElement('small')
    text.textContent = place.text
    b.replaceChildren(glyph(place.icon), text)
    if (place.count || place.pip) {
      const n = document.createElement('span')
      n.className = `cnt${place.plain ? ' plain' : ''}${place.count ? '' : ' pip'}`
      n.textContent = place.count ? countLabel(place.count) : ''
      b.append(n)
    }
  }
}

const row = (className: string, label: string): { element: HTMLElement; places: PlaceButton[] } => {
  const element = document.createElement('nav')
  element.className = `nw-bar ${className}`
  element.setAttribute('aria-label', label)
  const places = Array.from({ length: PIN_SLOTS + 1 }, () => new PlaceButton())
  element.append(...places.map(p => p.element))
  return { element, places }
}

export class PhoneBars {
  readonly element = document.createElement('div')
  private readonly host: PhoneBarsHost
  private readonly pads = row('nw-pads', 'Pranchetas')
  private readonly base = row('nw-base', 'Navegação')
  private side: Side | undefined
  private pins: PhonePins = {}
  private changedHere = false
  /** "Ajustar" on screen: its side, and where it is drawn. */
  private config: { side: Side; body: HTMLElement; key: string } | undefined
  private dragging = false

  constructor(host: PhoneBarsHost) {
    this.host = host
    this.element.className = 'nw-bars'
    this.pads.element.hidden = true
    this.element.append(this.pads.element, this.base.element)
    phoneDrawer.onChange(() => { this.draw() })
    void host.pins.load().then(raw => {
      if (this.changedHere) return
      this.pins = readPins(raw)
      this.draw()
    })
  }

  /** The second bar goes away (a tab, the bell, a window that got wide). */
  collapse(): void { this.showSide(undefined) }

  private showSide(side: Side | undefined): void {
    this.side = side
    this.pads.element.hidden = side === undefined
    document.body.classList.toggle('nw-stacked', side !== undefined)
    this.draw()
  }

  private tab(tab: Tab, open: () => void): void {
    const same = phoneDrawer.key === TAB_KEY[tab]
    this.collapse()
    if (same) { phoneDrawer.close(); return }
    // After the tap: what is open closes itself on a click outside it.
    setTimeout(open, 0)
  }

  private toggleSide(side: Side): void {
    this.showSide(this.side === side ? undefined : side)
    phoneDrawer.close()
  }

  /** The places of a side as they are shown; a pad that is not on this side now keeps its place, `off`. */
  private row(side: Side): (null | { pin: Pin; off: boolean })[] {
    const pads = this.host.pads(side)
    return pinRow(this.pins, side, pads).map(pin => (pin ? { pin, off: !pads.some(p => p.id === pin.id) } : null))
  }

  /** What waits for the person in these pads: the counts summed, or only that something does. */
  private waits(pads: readonly Pin[]): { count?: number; pip?: boolean } {
    const waiting = pads.map(p => this.host.badge(p.id)).filter(b => b?.attention === true)
    const count = waiting.reduce((n, b) => n + (b?.count ?? 0), 0)
    return count > 0 ? { count } : waiting.length > 0 ? { pip: true } : {}
  }

  draw(): void {
    if (!document.body.classList.contains('nw')) return
    const key = phoneDrawer.key
    const wait = this.host.waiting()
    const sideOf = (side: Side, text: string): Place => ({
      icon: 'sidebar-simple', text, label: `Pranchetas: ${SIDE_NAME[side]}`, on: this.side === side, expanded: this.side === side, mirrored: side === 'right',
      ...(this.side === side ? {} : this.waits(this.host.pads(side))), run: () => { this.toggleSide(side) },
    })
    const tab = (id: Tab, name: IconName, text: string, count: number, open: () => void): Place => ({
      icon: name, text, label: text, count, on: key === TAB_KEY[id], run: () => { this.tab(id, open) },
    })
    const base: Place[] = [
      sideOf('left', 'Esq'),
      tab('desks', 'squares-four', 'Mesas', wait.desks, () => { this.host.openDesks() }),
      tab('chats', 'chats-circle', 'Conversas', wait.chats, () => { this.host.openChats() }),
      tab('search', 'magnifying-glass', 'Buscar', 0, () => { this.host.openSearch() }),
      tab('menu', 'list', 'Menu', 0, () => { this.host.openMenu() }),
      sideOf('right', 'Dir'),
    ]
    this.base.places.forEach((p, i) => { p.set(base[i]) })
    const side = this.side
    if (side) {
      this.pads.element.setAttribute('aria-label', `Pranchetas: ${SIDE_NAME[side]}`)
      const places = this.row(side)
      const pinned = new Set(places.map(p => p?.pin.id))
      const configKey = `pads:${side}`
      const all: (Place | undefined)[] = [
        ...places.map((p): Place | undefined => {
          if (!p) return undefined
          const { pin, off } = p
          const badge = off ? undefined : this.host.badge(pin.id)
          return {
            icon: pin.icon, text: barName(pin), label: pin.title, off, on: isPadKey(key, pin.id),
            ...(badge ? { ...(badge.count ? { count: badge.count } : { pip: true }), plain: badge.attention !== true } : {}),
            run: () => { if (isPadKey(phoneDrawer.key, pin.id)) phoneDrawer.close(); else this.host.openPad(pin.id) },
            menu: (x, y, opener) => { this.host.padMenu(pin.id, x, y, opener) },
          }
        }),
        {
          icon: 'sliders-horizontal', text: 'Ajustar', label: `Ajustar as pranchetas: ${SIDE_NAME[side]}`, on: key === configKey,
          ...this.waits(this.host.pads(side).filter(p => !pinned.has(p.id))),
          run: () => { if (phoneDrawer.key === configKey) phoneDrawer.close(); else this.openConfig(side) },
        },
      ]
      this.pads.places.forEach((p, i) => { p.set(all[i]) })
    }
    if (this.config) this.drawConfig()
  }

  // ---------- "Ajustar" ----------

  private openConfig(side: Side): void {
    const body = document.createElement('div')
    body.className = 'nw-config'
    const config = { side, body, key: '' }
    phoneDrawer.open(`pads:${side}`, {
      title: `Pranchetas: ${SIDE_NAME[side]}`, body,
      onClose: () => { if (this.config === config) this.config = undefined },
    })
    if (phoneDrawer.key !== `pads:${side}`) return
    this.config = config
    this.drawConfig()
  }

  private keep(side: Side, pins: PinRow): void {
    this.changedHere = true
    this.pins = { ...this.pins, [side]: pins }
    this.host.pins.save(this.pins)
    this.draw()
  }

  private pinsNow(side: Side): PinRow { return pinRow(this.pins, side, this.host.pads(side)) }

  private drawConfig(): void {
    const config = this.config!
    if (this.dragging) return
    const { side, body } = config
    const pads = this.host.pads(side)
    const places = this.row(side)
    const full = places.every(p => p !== null)
    // A pinned pad that is not offered on this side is listed too: its place can be freed.
    const rows = [...pads.map(pin => ({ pin, off: false })), ...places.flatMap(p => (p?.off ? [p] : []))].map(r => ({
      ...r, pinned: places.some(p => p?.pin.id === r.pin.id), ...(r.off ? {} : this.waits([r.pin])),
    }))
    const key = JSON.stringify([places, rows])
    if (key === config.key) return
    config.key = key
    const focused = body.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.at : undefined

    const slots = document.createElement('div')
    slots.className = 'nw-slots'
    slots.append(...places.map((p, i) => this.slot(side, p, i)))
    const fixed = document.createElement('div')
    fixed.className = 'nw-slot fixed'
    const word = document.createElement('small')
    word.textContent = 'fixo'
    fixed.append(icon('sliders-horizontal'), word)
    slots.append(fixed)

    const hint = document.createElement('p')
    hint.className = 'nw-hint'
    hint.textContent = full ? `As ${PIN_SLOTS} posições estão cheias. Tire uma para pôr outra.` : 'Arraste para mudar de lugar. O alfinete põe ou tira da barra.'

    const list = rows.map(r => {
      const line = document.createElement('div')
      line.className = `nw-pad${r.off ? ' off' : ''}`
      const go = document.createElement('button')
      go.type = 'button'
      go.className = 'nw-pad-go'
      go.disabled = r.off
      go.dataset.at = `go:${r.pin.id}`
      const name = document.createElement('span')
      name.className = 'nw-name'
      name.textContent = r.pin.title
      go.append(glyph(r.pin.icon), name)
      if (r.count || r.pip) {
        const n = document.createElement('span')
        n.className = `cnt${r.count ? '' : ' pip'}`
        n.textContent = r.count ? countLabel(r.count) : ''
        go.append(n)
      }
      go.addEventListener('click', () => { this.host.openPad(r.pin.id) })
      const pin = document.createElement('button')
      pin.type = 'button'
      pin.className = 'nw-pin'
      pin.dataset.at = `pin:${r.pin.id}`
      pin.disabled = full && !r.pinned
      pin.setAttribute('aria-pressed', String(r.pinned))
      pin.setAttribute('aria-label', `${r.pinned ? 'Tirar da barra' : 'Pôr na barra'}: ${r.pin.title}`)
      pin.append(icon(r.pinned ? 'push-pin-fill' : 'push-pin'))
      pin.addEventListener('click', () => { this.keep(side, flipPin(this.pinsNow(side), r.pin)) })
      line.append(go, pin)
      return line
    })
    body.replaceChildren(slots, hint, ...list)
    if (focused) body.querySelector<HTMLElement>(`[data-at="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true })
  }

  /** One of the five places in "Ajustar": dragged over another, the two trade places; so do the arrows on the keyboard. */
  private slot(side: Side, p: { pin: Pin; off: boolean } | null, index: number): HTMLElement {
    const text = document.createElement('small')
    text.textContent = p ? barName(p.pin) : 'vazio'
    const el = document.createElement(p ? 'button' : 'div')
    el.className = `nw-slot${p ? ' has' : ''}${p?.off ? ' off' : ''}`
    el.dataset.slot = String(index)
    if (!p) { el.append(text); return el }
    ;(el as HTMLButtonElement).type = 'button'
    el.dataset.at = `slot:${p.pin.id}`
    el.setAttribute('aria-label', `${p.pin.title}, posição ${index + 1} de ${PIN_SLOTS}. As setas mudam de lugar.`)
    el.append(glyph(p.pin.icon), text)
    el.addEventListener('keydown', ev => {
      const to = index + (ev.key === 'ArrowLeft' ? -1 : ev.key === 'ArrowRight' ? 1 : 0)
      if (to === index || to < 0 || to >= PIN_SLOTS) return
      ev.preventDefault()
      this.keep(side, swapPins(this.pinsNow(side), index, to))
    })
    el.addEventListener('contextmenu', ev => { ev.preventDefault() })
    el.addEventListener('pointerdown', ev => {
      if (!ev.isPrimary || ev.button !== 0 || this.dragging) return
      this.dragging = true
      el.setPointerCapture(ev.pointerId)
      el.classList.add('drag')
      let over: HTMLElement | undefined
      const move = (e: PointerEvent): void => {
        const at = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.nw-slot[data-slot]') ?? undefined
        const next = at !== el && at?.parentElement === el.parentElement ? at : undefined
        if (next === over) return
        over?.classList.remove('over')
        next?.classList.add('over')
        over = next
      }
      const end = (e: PointerEvent): void => {
        el.removeEventListener('pointermove', move)
        el.removeEventListener('pointerup', end)
        el.removeEventListener('pointercancel', end)
        el.removeEventListener('lostpointercapture', end)
        this.dragging = false
        el.classList.remove('drag')
        over?.classList.remove('over')
        if (e.type === 'pointerup' && over) this.keep(side, swapPins(this.pinsNow(side), index, Number(over.dataset.slot)))
        else this.draw()
      }
      el.addEventListener('pointermove', move)
      el.addEventListener('pointerup', end)
      el.addEventListener('pointercancel', end)
      el.addEventListener('lostpointercapture', end) // the drawer closed under the finger
    })
    return el
  }
}

/** The key a pad's drawer opens with (sidebars.ts): `pad:<side>:<id>`. */
const isPadKey = (key: string | undefined, id: string): boolean => key === `pad:left:${id}` || key === `pad:right:${id}`
