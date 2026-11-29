// "Espiar" a browser tab (RR6, fio-spec 21) on screen: a PHOTO of the page as it is drawn on the machine, only an image (no
// click, no keys, no address). "Atualizar" takes another, and the screen takes one by itself every SHOT_REFRESH_MS while it is
// open, the device's page visible and the session unlocked. The image arrives in chunks (the first with the answer, the rest
// by `peek.browser.part`), is checked whole (a JPEG of the size the house said), drawn from a `blob:` URL (the page's CSP has
// `img-src 'self' blob:`), and the URL of the photo before is revoked each time. Four sizes (shot-rules.ts): the phone's whole
// screen with the photo fitted to the width, "Ampliar" and a pinch; the tablet and the desk in the Regency's centre; the TV
// only seeing. The classes of the terminal's peek (rr-peek…) dress it, so the two screens look the same.
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import type { Tier } from '../../../extensions/regency/renderer/layout-rules.ts'
import type { Manager } from './manage.ts'
import {
  assembleShot, canRefreshByHand, canZoom, headButtonsIconOnly, partOffsets, pinchTo, refreshDue, SHOT_TEXT, shotForm, shotWords, ZOOM_IN,
} from './shot-rules.ts'
import { el } from './ui-lite.ts'

/** What the screen says of the tab (the house's tree): its title, its desk and the desk's id the request names. */
export interface ShotFacts { name: string; desk: string; deskId: string; color: string }

export interface ShotViewDeps {
  manager: Pick<Manager, 'read'>
  tier(): Tier
  /** The tab as the house shows it now (undefined: not in the tree). */
  facts(paneId: string): ShotFacts | undefined
  treeKnown(): boolean
  /** Where it lives: the casing (the phone, or no session) or the Regency's centre. */
  place(full: boolean): HTMLElement
  changed(): void
  now?: () => number
}

/** How often the screen looks whether a new photo is due. */
const TICK_MS = 500

function glyph(name: IconName): SVGSVGElement {
  const g = icon(name)
  g.setAttribute('aria-hidden', 'true')
  return g
}
function button(cls: string, text: string, name?: IconName): HTMLButtonElement {
  const b = el('button', cls)
  b.type = 'button'
  if (name) b.append(glyph(name))
  b.append(el('span', '', text))
  return b
}
const clock = (ms: number): string => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export class ShotView {
  readonly element = el('section', 'rr-peek rr-shot')
  private readonly d: ShotViewDeps
  private readonly now: () => number
  private readonly head = el('header', 'rr-peek-h')
  private readonly title = el('span', 'rr-peek-t')
  private readonly when = el('span', 'rr-shot-at')
  private readonly zoomBtn = button('rr-btn rr-shot-zoom', SHOT_TEXT.zoomIn, 'magnifying-glass-plus')
  private readonly refreshBtn = button('rr-btn rr-shot-refresh', SHOT_TEXT.refresh, 'arrows-clockwise')
  private readonly stage = el('div', 'rr-peek-stage rr-shot-stage')
  private readonly img = el('img', 'rr-shot-img')
  private readonly cover = el('div', 'rr-peek-cover')
  private readonly coverText = el('p', 'rr-peek-cover-t')
  private paneId: string | undefined
  private url: string | undefined
  private flying = false
  private stopped = false
  private lastAt = Number.NEGATIVE_INFINITY
  private timer: ReturnType<typeof setInterval> | undefined
  private zoom = 1
  private gesture = { pts: new Map<number, { x: number; y: number }>(), d0: 0, z0: 1 }
  private opener: HTMLElement | undefined
  /** What a test reads: the photos drawn, the URLs revoked, the last photo's size and how long it took end to end. */
  private stats = { shots: 0, revoked: 0, width: 0, height: 0, bytes: 0, ms: 0, text: '' }
  /** A generation per open: an answer for a tab closed or changed since is dropped. */
  private gen = 0

  constructor(d: ShotViewDeps) {
    this.d = d
    this.now = d.now ?? Date.now
    const e = this.element
    e.hidden = true
    e.setAttribute('role', 'dialog')
    const back = button('rr-ib rr-peek-back', SHOT_TEXT.back, 'arrow-left')
    back.title = SHOT_TEXT.back
    back.setAttribute('aria-label', SHOT_TEXT.back)
    back.addEventListener('click', () => this.close(true))
    // Named whole by label and tooltip: on the phone the word is hidden (regency.css, data-buttons="icon").
    this.refreshBtn.title = SHOT_TEXT.refreshTip
    this.refreshBtn.setAttribute('aria-label', `${SHOT_TEXT.refresh}: ${SHOT_TEXT.refreshTip.toLowerCase()}`)
    this.refreshBtn.addEventListener('click', () => { this.stopped = false; void this.take() })
    this.zoomBtn.addEventListener('click', () => this.setZoom(this.zoom > 1 ? 1 : ZOOM_IN))
    this.when.setAttribute('aria-live', 'off')
    this.head.append(back, this.title, el('span', 'rr-sp'), this.when, this.zoomBtn, this.refreshBtn)
    this.img.alt = ''
    this.img.decoding = 'async'
    this.img.draggable = false
    this.stage.tabIndex = 0
    this.stage.append(this.img)
    const coverBox = el('div', 'rr-peek-cover-in')
    coverBox.setAttribute('role', 'status')
    coverBox.append(this.coverText)
    this.cover.append(coverBox)
    e.append(this.head, this.stage, this.cover)
    e.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' || ev.key === 'GoBack' || ev.key === 'BrowserBack') { ev.preventDefault(); ev.stopPropagation(); this.close(true) }
    })
    this.stage.addEventListener('pointerdown', ev => this.onDown(ev))
    this.stage.addEventListener('pointermove', ev => this.onMove(ev))
    for (const n of ['pointerup', 'pointercancel', 'pointerleave'] as const) this.stage.addEventListener(n, ev => this.onUp(ev))
  }

  /** The tab shown now. */
  shown(): string | undefined { return this.paneId }

  open(paneId: string): void {
    if (this.paneId === paneId) { this.stage.focus({ preventScroll: true }); return }
    this.stop()
    const active = document.activeElement
    this.opener = active instanceof HTMLElement && active !== document.body && !this.element.contains(active) ? active : undefined
    this.paneId = paneId
    this.gen++
    this.stopped = false
    this.lastAt = Number.NEGATIVE_INFINITY
    this.stats = { shots: 0, revoked: this.stats.revoked, width: 0, height: 0, bytes: 0, ms: 0, text: '' }
    this.element.dataset.pane = paneId
    this.setZoom(1)
    this.place()
    this.element.hidden = false
    this.say(SHOT_TEXT.loading)
    this.paint()
    this.d.changed()
    this.timer = setInterval(() => this.tick(), TICK_MS)
    void this.take()
    this.stage.focus({ preventScroll: true })
  }

  close(focus = false): void {
    if (!this.paneId) return
    this.stop()
    this.element.hidden = true
    delete this.element.dataset.pane
    this.d.changed()
    if (focus && this.opener?.isConnected) this.opener.focus({ preventScroll: true })
    this.opener = undefined
  }

  /** The casing changed tier, or the session came or went. */
  replace(): void { if (this.paneId) { this.place(); this.paint() } }

  /** The house changed: the head follows the tab; a tab gone from the tree closes its photo. */
  refresh(): void {
    if (!this.paneId) return
    if (!this.d.facts(this.paneId)) { if (this.d.treeKnown()) this.close(); return }
    this.paint()
  }

  dispose(): void { this.stop(); this.element.remove() }

  snapshot(): { pane: string | undefined; form: string | undefined; zoom: number; shots: number; revoked: number; width: number; height: number; bytes: number; ms: number; text: string; src: string } {
    return { pane: this.paneId, form: this.element.dataset.form, zoom: this.zoom, ...this.stats, src: this.img.getAttribute('src')?.slice(0, 5) ?? '' }
  }

  // ---------------------------------------------------------------- the photos

  private stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.paneId = undefined
    this.gen++
    this.flying = false
    this.img.removeAttribute('src')
    this.img.alt = ''
    this.revoke()
  }

  private revoke(): void {
    if (!this.url) return
    URL.revokeObjectURL(this.url)
    this.url = undefined
    this.stats.revoked++
  }

  private tick(): void {
    const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden'
    if (refreshDue({ open: this.paneId !== undefined, visible, locked: false, flying: this.flying, stopped: this.stopped, lastAt: this.lastAt, now: this.now() })) void this.take()
  }

  private async take(): Promise<void> {
    const paneId = this.paneId
    const f = paneId ? this.d.facts(paneId) : undefined
    if (!paneId || this.flying) return
    if (!f) { this.fail('unknown-pane'); return }
    const gen = this.gen
    this.flying = true
    this.lastAt = this.now()
    const started = performance.now()
    this.paint()
    try {
      const r = await this.d.manager.read('peek.browser.shot', { deskId: f.deskId, paneId })
      if (gen !== this.gen) return
      if (!r.ok) { this.fail(r.code); return }
      const b = r.body as { shot?: unknown; width?: unknown; height?: unknown; size?: unknown; data?: unknown; more?: unknown }
      const size = typeof b.size === 'number' ? b.size : 0
      const chunks = [typeof b.data === 'string' ? b.data : '']
      if (b.more === true && typeof b.shot === 'string') {
        for (const offset of partOffsets(size)) {
          const p = await this.d.manager.read('peek.browser.part', { shot: b.shot, offset })
          if (gen !== this.gen) return
          if (!p.ok) { this.fail(p.code); return }
          chunks.push(typeof p.body.data === 'string' ? p.body.data : '')
        }
      }
      const bytes = assembleShot(size, chunks)
      if (!bytes) { this.fail('failed'); return }
      await this.draw(bytes, gen)
      if (gen !== this.gen) return
      this.stats = { ...this.stats, shots: this.stats.shots + 1, width: Number(b.width) || 0, height: Number(b.height) || 0, bytes: size, ms: Math.round(performance.now() - started), text: '' }
      this.when.textContent = SHOT_TEXT.at(clock(Date.now()))
      this.img.alt = SHOT_TEXT.alt(f.name)
      this.say('')
    } finally {
      if (gen === this.gen) { this.flying = false; this.paint() }
    }
  }

  /** The new photo takes the screen once it is decoded; only then the URL of the one before is revoked. */
  private async draw(bytes: Uint8Array, gen: number): Promise<void> {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' }))
    const probe = new Image()
    probe.src = url
    try { await probe.decode() } catch { /* drawn as it is: the browser says what it can */ }
    if (gen !== this.gen) { URL.revokeObjectURL(url); this.stats.revoked++; return }
    this.img.src = url
    this.revoke()
    this.url = url
  }

  private fail(code: string): void {
    const words = shotWords(code)
    if (words === undefined) return
    // A refusal that says something stops the photos by themselves until "Atualizar"; the last photo goes (it is no longer true).
    this.stopped = true
    this.stats.text = words
    this.img.removeAttribute('src')
    this.revoke()
    this.say(words)
  }

  // ---------------------------------------------------------------- the place, the zoom and what is drawn around it

  private full(): boolean { return shotForm(this.d.tier(), true) === 'full' }

  private place(): void {
    const full = this.full()
    const to = this.d.place(full)
    this.element.dataset.form = shotForm(this.d.tier(), to.classList.contains('rg-center'))
    this.element.dataset.tier = this.d.tier()
    if (this.element.parentElement !== to) to.append(this.element)
  }

  private setZoom(z: number): void {
    this.zoom = z
    this.element.style.setProperty('--rr-shot-zoom', String(z))
    const zoomed = z > 1
    const word = zoomed ? SHOT_TEXT.zoomOut : SHOT_TEXT.zoomIn
    this.zoomBtn.lastElementChild!.textContent = word
    this.zoomBtn.title = word
    this.zoomBtn.setAttribute('aria-label', word)
    this.zoomBtn.replaceChild(glyph(zoomed ? 'magnifying-glass-minus' : 'magnifying-glass-plus'), this.zoomBtn.firstElementChild!)
  }

  private paint(): void {
    const id = this.paneId
    if (!id) return
    const f = this.d.facts(id)
    if (f) {
      const name = el('b', 'rr-peek-n', f.name)
      const where = el('small', 'rr-peek-w')
      const swatch = el('span', 'rr-swatch')
      swatch.style.setProperty('--rr-desk', `var(--x-${f.color}, var(--accent))`)
      where.append(swatch, `Mesa ${f.desk} · ${SHOT_TEXT.what}`)
      this.title.replaceChildren(glyph('globe-simple'), el('span', 'rr-peek-tt'))
      this.title.lastElementChild!.append(name, where)
      this.element.setAttribute('aria-label', `Foto da guia ${f.name}`)
    }
    const tier = this.d.tier()
    this.element.dataset.buttons = headButtonsIconOnly(tier) ? 'icon' : 'label'
    this.refreshBtn.hidden = !canRefreshByHand(tier)
    this.refreshBtn.disabled = this.flying
    this.zoomBtn.hidden = !canZoom(tier) || !this.url
    this.element.dataset.state = this.flying ? 'taking' : this.stopped ? 'refused' : this.url ? 'shown' : 'waiting'
  }

  private say(text: string): void {
    this.cover.hidden = text === ''
    this.coverText.textContent = text
  }

  /** The phone: two fingers pinch the zoom (1 to 4); one moves the photo (the stage scrolls by itself). */
  private onDown(ev: PointerEvent): void {
    if (!canZoom(this.d.tier()) || ev.pointerType === 'mouse') return
    this.gesture.pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
    if (this.gesture.pts.size === 2) {
      const [a, b] = [...this.gesture.pts.values()]
      this.gesture.d0 = Math.hypot(a!.x - b!.x, a!.y - b!.y)
      this.gesture.z0 = this.zoom
    }
  }

  private onMove(ev: PointerEvent): void {
    const g = this.gesture
    if (!g.pts.has(ev.pointerId)) return
    g.pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
    if (g.pts.size < 2 || g.d0 <= 0) return
    ev.preventDefault()
    const [a, b] = [...g.pts.values()]
    const z = pinchTo(g.z0, g.d0, Math.hypot(a!.x - b!.x, a!.y - b!.y))
    if (Math.abs(z - this.zoom) > 0.01) this.setZoom(z)
  }

  private onUp(ev: PointerEvent): void {
    this.gesture.pts.delete(ev.pointerId)
    if (this.gesture.pts.size < 2) this.gesture.d0 = 0
  }
}
