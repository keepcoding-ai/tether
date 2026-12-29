// "Código do autenticador" in "Aparelhos": the section that says whether it is on, and the sheet that makes a key (the QR and
// the field for its first code). The otpauth URI of `code.new` IS the key: it lives in one local variable of `begin`, is drawn
// on a canvas (pixels, never an attribute of the page as a path would be) and is let go. Nothing here keeps, logs or copies it,
// and the canvas is emptied when the sheet closes or the key is over. Words and states: code-rules.ts.
import {
  CODE_STEPS, CODE_TITLE, codeSection, confirmFail, confirmNote, DONE_TEXT, KEY_WARNING, leftText, OVER_TEXT, removeAsk, type AskWords,
} from './code-rules.ts'
import type { DevicesHost } from './devices-view.ts'
import { encodeQr, qrPath } from './qr.ts'
import { sasDigits } from '../rules.ts'

/** What the view of the devices lends: its buttons, its dialog, and the room of the screen while the sheet is open. */
export interface CodeViewParts {
  host: DevicesHost
  button(id: string, label: string, tip: string, look?: 'sec' | 'pri' | 'danger' | 'link'): HTMLButtonElement
  close(id: string, tip: string): HTMLButtonElement
  ask(words: AskWords, go: () => void, opener: string): void
  /** The sheet opened or closed: the rest of the screen hides or comes back. */
  onSheet(): void
  errText(e: unknown): string
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/** Pixels of the canvas per module: whole, so the edges are sharp at any size it is shown. */
const MODULE_PX = 6

function drawKey(canvas: HTMLCanvasElement, uri: string): void {
  const m = encodeQr(uri, { level: 'M' })
  const side = m.size + 8
  canvas.width = canvas.height = side * MODULE_PX
  // Kept in memory, not on the graphics card: a card that drops what it holds would leave an empty square, and the key is
  // no longer here to be drawn again.
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Não consegui desenhar o QR.')
  // Both colours are drawn, from the theme of now: changing it with the sheet open cannot make the QR unreadable.
  const look = getComputedStyle(canvas)
  ctx.fillStyle = look.backgroundColor
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = look.color
  ctx.scale(MODULE_PX, MODULE_PX)
  ctx.fill(new Path2D(qrPath(m)))
}

interface Making { expiresAt: number; canvas: HTMLCanvasElement; input: HTMLInputElement; note: string | undefined; over: boolean; busy: boolean; error?: string }

export class CodeView {
  readonly section = el('section', 'rr-code')
  readonly sheet = el('section', 'rr-sheet rr-code-sheet')
  private readonly p: CodeViewParts
  private making: Making | undefined
  private busy = false
  private error = ''
  private said = ''
  private saidTimer: ReturnType<typeof setTimeout> | undefined
  private clock: ReturnType<typeof setInterval> | undefined
  private sig = ''

  constructor(p: CodeViewParts) {
    this.p = p
    this.section.setAttribute('aria-label', CODE_TITLE)
    this.sheet.setAttribute('aria-label', CODE_TITLE)
    this.sheet.hidden = true
  }

  get open(): boolean { return this.making !== undefined }

  dispose(): void { this.shut(); clearTimeout(this.saidTimer) }

  // ---------------------------------------------------------------- the section

  paint(shown: boolean): void {
    const c = shown ? codeSection(this.p.host.status(), this.p.host.now()) : undefined
    const sig = JSON.stringify([c, this.busy, this.error, this.said])
    if (sig === this.sig) return
    this.sig = sig
    this.section.hidden = c === undefined
    if (!c) { this.section.replaceChildren(); return }
    const active = document.activeElement
    const focus = active instanceof HTMLElement && this.section.contains(active) ? active.dataset.rr : undefined
    const sh = el('div', 'rr-sh')
    sh.append(el('h3', '', CODE_TITLE))
    const line = el('div', 'rr-state')
    const dot = el('i', `rr-dot ${c.intent}`)
    dot.setAttribute('aria-hidden', 'true')
    const text = el('p', 'rr-text', c.text)
    text.dataset.role = 'code-state'
    line.append(dot, text)
    const parts: HTMLElement[] = [sh]
    if (this.said) { const t = el('p', 'rr-toast', this.said); t.setAttribute('role', 'status'); parts.push(t) }
    parts.push(line, ...c.notes.map((n) => el('p', n.tone === 'warn' ? 'rr-warn' : 'rr-note', n.text)))
    if (this.error) parts.push(this.alert(this.error))
    const acts = el('div', 'rr-acts')
    for (const a of c.acts) { const b = this.p.button(a.id, a.label, a.tip, a.main ? 'pri' : a.id === 'code-remove' ? 'danger' : 'sec'); b.disabled = this.busy; acts.append(b) }
    parts.push(acts)
    this.section.replaceChildren(...parts)
    if (focus) this.section.querySelector<HTMLElement>(`[data-rr="${focus}"]`)?.focus({ preventScroll: true })
  }

  private alert(text: string): HTMLElement {
    const e = el('p', 'rr-err', text)
    e.setAttribute('role', 'alert')
    return e
  }

  private repaint(): void { this.sig = ''; this.paint(!this.section.hidden) }

  /** True when the click was one of this view's. */
  click(id: string): boolean {
    switch (id) {
      case 'code-new': case 'code-again': void this.begin(); return true
      case 'code-remove': this.p.ask(removeAsk(this.p.host.status()), () => { void this.remove() }, 'code-remove'); return true
      case 'code-close': this.shut(); this.refocus(); return true
      case 'code-go': void this.confirm(); return true
    }
    return false
  }

  key(ev: KeyboardEvent): boolean {
    if (!this.making) return false
    if (ev.key === 'Enter' && ev.target === this.making.input) { ev.preventDefault(); void this.confirm(); return true }
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.shut(); this.refocus(); return true }
    return false
  }

  input(ev: Event): boolean {
    const m = this.making
    if (!m || ev.target !== m.input) return false
    const { digits, complete } = sasDigits(m.input.value)
    if (m.input.value !== digits) m.input.value = digits
    const go = this.sheet.querySelector<HTMLButtonElement>('[data-rr="code-go"]')
    if (go) go.disabled = !complete || m.busy
    return true
  }

  private async remove(): Promise<void> {
    this.busy = true
    this.error = ''
    this.repaint()
    try { await this.p.host.request('code.remove') } catch (e) { this.error = this.p.errText(e) } finally {
      this.busy = false
      await this.p.host.refresh().catch(() => undefined)
      this.repaint()
      this.refocus()
    }
  }

  private refocus(): void { this.section.querySelector<HTMLElement>('[data-rr="code-new"]')?.focus({ preventScroll: true }) }

  // ---------------------------------------------------------------- the sheet

  private async begin(): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.error = ''
    this.say('')
    this.repaint()
    let failed: string | undefined
    try {
      const canvas = el('canvas', 'rr-code-qr')
      canvas.setAttribute('role', 'img')
      canvas.setAttribute('aria-label', 'QR da chave: leia com o app autenticador')
      // In the page before it is drawn: the colours are the theme's.
      this.sheet.append(canvas)
      // Before the key is asked for: with no protection there is no QR.
      await this.p.host.shield(true)
      const made = await this.p.host.request<{ uri: string; expiresAt: number }>('code.new')
      drawKey(canvas, made.uri)
      this.forget()
      this.making = { expiresAt: made.expiresAt, canvas, input: this.field(), note: confirmNote(this.p.host.status()), over: false, busy: false }
    } catch (e) { failed = this.p.errText(e) }
    this.busy = false
    if (failed !== undefined) {
      if (!this.making || this.making.over) this.unshield()
      if (this.making) { this.making.error = failed; this.paintSheet() } else { this.sheet.replaceChildren(); this.error = failed }
      this.repaint()
      return
    }
    clearInterval(this.clock)
    this.clock = setInterval(() => this.tick(), 1000)
    this.paintSheet()
    this.p.onSheet()
    this.making!.input.focus({ preventScroll: true })
  }

  private field(): HTMLInputElement {
    const input = el('input', 'rr-sas-in')
    input.type = 'text'
    input.inputMode = 'numeric'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.maxLength = 7
    input.placeholder = '000000'
    input.dataset.field = 'code'
    return input
  }

  /** The key leaves the screen. */
  private forget(): void { if (this.making) this.making.canvas.width = this.making.canvas.height = 0 }

  private unshield(): void { void this.p.host.shield(false).catch(() => undefined) }

  private shut(): void {
    clearInterval(this.clock)
    this.forget()
    const was = this.making !== undefined
    if (was) this.unshield()
    this.making = undefined
    this.sheet.hidden = true
    this.sheet.replaceChildren()
    if (was) this.p.onSheet()
  }

  private tick(): void {
    const m = this.making
    if (!m || m.over) return
    const left = leftText(m.expiresAt, this.p.host.now())
    if (!left) { this.over(); return }
    const c = this.sheet.querySelector<HTMLElement>('[data-role="code-clock"]')
    if (c) c.textContent = left
  }

  private over(): void {
    const m = this.making
    if (!m) return
    clearInterval(this.clock)
    this.forget()
    this.unshield()
    m.over = true
    this.paintSheet()
    this.sheet.querySelector<HTMLElement>('[data-rr="code-again"]')?.focus({ preventScroll: true })
  }

  private async confirm(): Promise<void> {
    const m = this.making
    if (!m || m.busy || m.over) return
    const { digits, complete } = sasDigits(m.input.value)
    if (!complete) { m.error = 'Digite os 6 números que o app mostra.'; this.paintSheet(); m.input.focus(); return }
    m.busy = true
    delete m.error
    this.paintSheet()
    let over = false
    try {
      const a = await this.p.host.request<{ confirmed: true } | { confirmed: false; why: 'wrong' | 'over'; triesLeft: number }>('code.confirm', { code: digits })
      if (this.making !== m) return
      if (a.confirmed) { await this.done(); return }
      const f = confirmFail(a)
      over = f.over
      m.error = f.text
      m.input.value = ''
    } catch (e) {
      if (this.making !== m) return
      // Another connection's key (the tether reconnected meanwhile): this QR cannot be confirmed any more.
      over = (e as { code?: unknown }).code === 'door-denied'
      m.error = this.p.errText(e)
    }
    m.busy = false
    if (over) { delete m.error; this.over(); return }
    this.paintSheet()
    m.input.focus({ preventScroll: true })
  }

  private async done(): Promise<void> {
    this.shut()
    await this.p.host.refresh().catch(() => undefined)
    this.say(DONE_TEXT)
    this.repaint()
    this.refocus()
  }

  private say(text: string): void {
    clearTimeout(this.saidTimer)
    this.said = text
    if (text) this.saidTimer = setTimeout(() => { this.said = ''; this.repaint() }, 20_000)
  }

  private paintSheet(): void {
    const m = this.making
    if (!m) return
    const had = document.activeElement === m.input
    this.sheet.hidden = false
    this.sheet.dataset.phase = m.over ? 'over' : 'code'
    const hd = el('div', 'rr-sheet-hd')
    hd.append(el('h4', 'rr-sheet-t', CODE_TITLE))
    const left = m.over ? undefined : leftText(m.expiresAt, this.p.host.now())
    if (left) { const c = el('span', 'rr-clock', left); c.dataset.role = 'code-clock'; c.title = 'Tempo para confirmar'; hd.append(c) }
    hd.append(this.p.close('code-close', m.over ? 'Fechar' : 'Fechar: esta chave não passa a valer'))
    if (m.over) {
      const t = this.alert(m.error ?? OVER_TEXT)
      const acts = el('div', 'rr-acts')
      acts.append(this.p.button('code-again', 'Gerar outro QR', 'Faz uma chave nova e mostra o QR dela', 'pri'), this.p.button('code-close', 'Fechar', 'Volta para a lista'))
      this.sheet.replaceChildren(hd, t, acts)
      return
    }
    const ol = el('ol', 'rr-steps')
    for (const s of CODE_STEPS) ol.append(el('li', '', s))
    const warn = el('p', 'rr-warn', KEY_WARNING)
    const label = el('label', 'rr-sas')
    label.append(el('span', '', 'Os 6 números do app'), m.input)
    m.input.disabled = m.busy
    if (m.error) m.input.setAttribute('aria-invalid', 'true'); else m.input.removeAttribute('aria-invalid')
    const acts = el('div', 'rr-acts')
    const go = this.p.button('code-go', m.busy ? 'Conferindo…' : 'Confirmar', 'Confere os números e liga o código', 'pri')
    go.disabled = m.busy || !sasDigits(m.input.value).complete
    acts.append(go)
    const side = el('div', 'rr-code-side')
    side.append(ol, warn, label, ...(m.error ? [this.alert(m.error)] : []), acts)
    const make = el('div', 'rr-code-make')
    make.append(m.canvas, side)
    this.sheet.replaceChildren(hd, ...(m.note ? [el('p', 'rr-note', m.note)] : []), make)
    if (had && !m.busy) m.input.focus({ preventScroll: true })
  }

  /** For the tests: what is on screen, never the key (it is only in the canvas). */
  snapshot(): { state: string; acts: string[]; sheet?: { phase: string; text: string; drawn: boolean } } | undefined {
    if (this.section.hidden) return undefined
    return {
      state: this.section.textContent ?? '', acts: [...this.section.querySelectorAll<HTMLButtonElement>('button[data-rr]')].map((b) => b.dataset.rr!),
      ...(this.making ? { sheet: { phase: this.sheet.dataset.phase ?? '', text: this.sheet.textContent ?? '', drawn: this.making.canvas.width > 0 } } : {}),
    }
  }
}
