// "Espiar" on screen (RR6): the terminal of a live pane, seen from afar at the PTY's real size and drawn in scale to fit;
// typing in it once the person asks ("Digitar", the biometrics). Four designs (peek-rules.ts decides, this file draws):
//   - the phone: the whole screen, with a head (the agent, its desk, "Voltar"); the width fits, a pinch zooms up to four
//     times and a finger moves the view and scrolls the history; typing is a line of text with Enter and a strip of keys
//     (Esc, Tab, Ctrl+C, the arrows, Enter) of 44 px, since a virtual keyboard does not speak well with a terminal;
//   - the tablet and the desk: the centre of the Regency, with the tree beside it; typing goes straight into the terminal
//     (a physical keyboard; a screen of fingers gets the line and the strip, as the phone);
//   - the TV: the centre, only seeing; the arrows scroll the history, Back closes.
// The terminal's script (term.js: xterm.js) is loaded when the first peek opens. The flow (frames, acknowledgement, keys) is
// peek.ts's; this file only draws and hands the keys over.
import { identityMark, identityOf, type IdentityInput } from '../../../app/renderer/agent-identity.ts'
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import { PANE_STATE_TEXT, type PaneState } from '../../../app/shared/pane-state.ts'
import { DEFAULT_APPEARANCE, terminalTheme } from '../../../app/shared/terminal-theme.ts'
import type { Tier } from '../../../extensions/regency/renderer/layout-rules.ts'
import type { Peeker, PeekRun, PeekSink, PeekSource } from './peek.ts'
import {
  ANSWER_TEXT, anchoredScroll, clearsOnSecretOff, fitScale, inputFormOf, keyBytes, lineBytes, looksLikeSecretPrompt, PEEK_TEXT, pinchZoom, secretAfterSend, secretLineType, SecretKeys, STRIP, toggleSecretLine, typeStraightIn, VIEW_TEXT, viewsDiffer, withoutTerminalReports, type InputForm, type PhoneView,
} from './peek-rules.ts'
import type { TermView } from './peek-term.ts'
import { el } from './ui-lite.ts'

type TermModule = typeof import('./peek-term.ts')

let termModule: Promise<TermModule> | undefined
/** term.js, once: a script of this origin next to app.js (the CSP's script-src 'self'). */
function loadTerm(): Promise<TermModule> {
  termModule ??= import(/* the terminal's own script */ new URL('term.js', document.baseURI).href) as Promise<TermModule>
  termModule.catch(() => { termModule = undefined })
  return termModule
}

/** What the screen says of the pane it peeks at (the house's tree). */
export interface PeekFacts {
  name: string; desk: string; color: string
  /** An agent runs in the pane: it has a last answer to read. */
  agent: boolean
  /** The agent's identity (engine, emblem or letter in its hue): the head draws it in place of the generic glyph. */
  identity?: IdentityInput
  /** The pane's state, said as everywhere (app/shared/pane-state.ts): the head shows it while the person looks. */
  state?: PaneState
}

export interface PeekViewDeps {
  peeker: Peeker
  tier(): Tier
  /** The screen is touched by fingers (no fine pointer): typing is the line and the strip. */
  coarse(): boolean
  /** The pane as the house shows it now (undefined: not in the tree). */
  facts(slotId: string): PeekFacts | undefined
  /** The house's tree is read (a pane missing from it then has left; before, it is only not known yet). */
  treeKnown(): boolean
  /** Where the peek lives: the casing (the phone, or no session) or the Regency's centre. */
  place(full: boolean): HTMLElement
  /** The peek opened or closed (the row that shows it is marked). */
  changed(): void
  /** "Última resposta" of the agent in the pane peeked at (RR6 6.4): a reading, in the web's box. */
  lastAnswer(slotId: string): void
}

const NOTE_MS = 6_000
const FONT_PX = 13
/** How many rows an arrow of the TV scrolls. */
const TV_ROWS = 3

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

export class PeekView {
  readonly element = el('section', 'rr-peek')
  private readonly d: PeekViewDeps
  private readonly head = el('header', 'rr-peek-h')
  private readonly title = el('span', 'rr-peek-t')
  private readonly size = el('span', 'rr-peek-size')
  private readonly typeBtn = button('rr-btn rr-peek-type', PEEK_TEXT.type, 'terminal')
  private readonly answerBtn = button('rr-btn rr-peek-answer', ANSWER_TEXT.title, 'file-text')
  /** The phone's "Ver tudo" / "Ampliar" (peek-rules.ts PhoneView): hidden where the two would look the same. */
  private readonly viewBtn = button('rr-btn rr-peek-view', VIEW_TEXT.all, 'arrows-in-simple')
  private view: PhoneView = 'read'
  /** The person moved the view (a finger, a pinch): the end of the output is no longer followed until she is back at the foot. */
  private dragged = false
  private readonly band = el('div', 'rr-peek-band')
  private readonly bandText = el('span', 'rr-peek-band-t', PEEK_TEXT.typing)
  private readonly stopBtn = button('rr-btn rr-peek-stop', PEEK_TEXT.stop, 'stop-circle')
  private readonly note = el('div', 'rr-peek-note')
  private readonly stage = el('div', 'rr-peek-stage')
  private readonly fit = el('div', 'rr-peek-fit')
  private readonly host = el('div', 'rr-peek-term')
  private readonly cover = el('div', 'rr-peek-cover')
  private readonly coverText = el('p', 'rr-peek-cover-t')
  private readonly againBtn = button('rr-btn rr-peek-again', PEEK_TEXT.again, 'arrows-clockwise')
  private readonly kb = el('div', 'rr-peek-kb')
  private readonly line = el('form', 'rr-peek-line')
  private readonly field = el('input', 'rr-peek-field')
  private readonly secretBtn = button('rr-btn rr-peek-secret', PEEK_TEXT.secret, 'lock')
  /** "Senha" typing straight in: in the band, beside "Parar de digitar" (the line's own switch is hidden there). */
  private readonly bandSecretBtn = button('rr-btn rr-peek-secret', PEEK_TEXT.secret, 'lock')
  /** The line is a password for its next send (peek-rules.ts secretLineType); typing straight in, the keys are held until Enter. */
  private secret = false
  /** The keys held while "Senha" is on, typing straight in (peek-rules.ts SecretKeys): only in memory. */
  private readonly held = new SecretKeys()
  private run: PeekRun | undefined
  private term: TermView | undefined
  /** What came before the terminal's script did: drawn, in order, once it is loaded. */
  private early: ((t: TermView) => void)[] = []
  private cols = 80
  private rows = 24
  private zoom = 1
  private scale = 1
  private noteTimer: ReturnType<typeof setTimeout> | undefined
  private opener: HTMLElement | undefined
  private readonly ro: ResizeObserver
  private gesture: { pts: Map<number, { x: number; y: number }>; d0: number; z0: number; acc: number } = { pts: new Map(), d0: 0, z0: 1, acc: 0 }
  private disposed = false
  /** Typing was on at the last paint (the keyboard moves only when it turns on or off). */
  private wasOn = false

  constructor(d: PeekViewDeps) {
    this.d = d
    const e = this.element
    e.hidden = true
    e.setAttribute('role', 'dialog')
    const back = button('rr-ib rr-peek-back', PEEK_TEXT.back, 'arrow-left')
    back.title = PEEK_TEXT.back
    back.setAttribute('aria-label', PEEK_TEXT.back)
    back.addEventListener('click', () => this.close(true))
    this.typeBtn.title = PEEK_TEXT.typeTip
    this.typeBtn.addEventListener('click', () => { void this.run?.startTyping() })
    this.stopBtn.addEventListener('click', () => { this.run?.stopTyping(); this.stage.focus({ preventScroll: true }) })
    this.answerBtn.title = ANSWER_TEXT.title
    this.answerBtn.setAttribute('aria-label', ANSWER_TEXT.title)
    this.answerBtn.hidden = true
    this.answerBtn.addEventListener('click', () => { if (this.run) this.d.lastAnswer(this.run.slotId) })
    this.viewBtn.hidden = true
    this.viewBtn.addEventListener('click', () => {
      this.view = this.view === 'read' ? 'all' : 'read'
      this.zoom = 1
      this.dragged = false
      this.refit()
    })
    this.head.append(back, this.title, el('span', 'rr-sp'), this.size, this.answerBtn, this.viewBtn, this.typeBtn)
    this.band.setAttribute('role', 'status')
    this.bandSecretBtn.title = PEEK_TEXT.secretDirectTip
    this.bandSecretBtn.setAttribute('aria-label', `${PEEK_TEXT.secret}: ${PEEK_TEXT.secretDirectTip}`)
    this.bandSecretBtn.hidden = true
    this.bandSecretBtn.addEventListener('pointerdown', ev => ev.preventDefault())
    this.bandSecretBtn.addEventListener('click', () => {
      this.secret = toggleSecretLine(this.secret)
      if (!this.secret) this.held.clear()
      this.paintSecret()
      this.term?.focus()
    })
    this.band.append(glyph('shield-warning'), this.bandText, el('span', 'rr-sp'), this.bandSecretBtn, this.stopBtn)
    this.note.setAttribute('role', 'status')
    this.note.hidden = true
    this.stage.tabIndex = 0
    this.stage.setAttribute('aria-label', 'Terminal')
    this.fit.append(this.host)
    this.stage.append(this.fit)
    this.againBtn.addEventListener('click', () => this.run?.again())
    const coverBox = el('div', 'rr-peek-cover-in')
    coverBox.setAttribute('role', 'status')
    coverBox.append(this.coverText, this.againBtn)
    this.cover.append(coverBox)

    // The phone's line: Enter sends the line and its Enter; the strip sends one key each.
    const strip = el('div', 'rr-peek-keys')
    strip.setAttribute('role', 'group')
    strip.setAttribute('aria-label', PEEK_TEXT.keys)
    for (const k of STRIP) {
      const b = el('button', 'rr-peek-key', k.label)
      b.type = 'button'
      b.dataset.key = k.key
      b.setAttribute('aria-label', k.name)
      // The field keeps the keyboard up: a key of the strip does not take the focus from it.
      b.addEventListener('pointerdown', ev => ev.preventDefault())
      b.addEventListener('click', () => { this.run?.type(keyBytes(k.key, this.term?.appCursor() ?? false)) })
      strip.append(b)
    }
    this.paintSecret()
    this.field.enterKeyHint = 'send'
    this.field.autocomplete = 'off'
    this.field.spellcheck = false
    this.field.setAttribute('autocapitalize', 'off')
    this.field.setAttribute('autocorrect', 'off')
    this.field.placeholder = PEEK_TEXT.line
    this.field.setAttribute('aria-label', PEEK_TEXT.line)
    const send = el('button', 'rr-btn rr-peek-send', PEEK_TEXT.send)
    send.type = 'submit'
    send.addEventListener('pointerdown', ev => ev.preventDefault())
    this.secretBtn.title = PEEK_TEXT.secretTip
    this.secretBtn.setAttribute('aria-label', `${PEEK_TEXT.secret}: ${PEEK_TEXT.secretTip}`)
    this.secretBtn.addEventListener('pointerdown', ev => ev.preventDefault())
    this.secretBtn.addEventListener('click', () => {
      const before = this.secret
      this.secret = toggleSecretLine(before)
      if (clearsOnSecretOff(before, this.secret)) this.field.value = ''
      this.paintSecret()
      this.field.focus({ preventScroll: true })
    })
    this.line.append(this.secretBtn, this.field, send)
    this.line.addEventListener('submit', ev => {
      ev.preventDefault()
      const sent = this.run?.type(lineBytes(this.field.value)) === true
      if (sent) this.field.value = ''
      this.secret = secretAfterSend(this.secret, sent)
      this.paintSecret()
    })
    this.kb.append(strip, this.line)

    e.append(this.head, this.band, this.note, this.stage, this.cover, this.kb)
    // The keys typed here are the terminal's: the pane's own keys (the tree's, the casing's) never see them.
    e.addEventListener('keydown', ev => this.onKey(ev))
    this.stage.addEventListener('pointerdown', ev => this.onDown(ev))
    this.stage.addEventListener('pointermove', ev => this.onMove(ev))
    for (const n of ['pointerup', 'pointercancel', 'pointerleave'] as const) this.stage.addEventListener(n, ev => this.onUp(ev))
    // The wheel scrolls the history; a click while typing straight into it gives the terminal the keyboard.
    // Captured, so it runs before xterm's own: typing straight in, xterm would turn the wheel (alternate buffer) into arrow keys.
    this.stage.addEventListener('wheel', ev => {
      if (this.run?.typing === 'on' && this.form() === 'direct') { ev.stopPropagation(); ev.preventDefault() }
      if (!this.term || ev.ctrlKey || this.full()) return
      ev.preventDefault()
      this.term.scrollLines(Math.sign(ev.deltaY) * TV_ROWS)
    }, { passive: false, capture: true })
    this.stage.addEventListener('click', () => {
      if (this.run?.typing === 'on' && this.form() === 'direct') this.term?.focus()
    })
    this.ro = new ResizeObserver(() => this.refit())
    this.ro.observe(this.stage)
    this.ro.observe(this.host)
  }

  /** The pane peeked at now (a process's record is no pane). */
  shown(): string | undefined { return this.run?.source === 'term' ? this.run.slotId : undefined }

  /** "Espiar o registro": the record of the background process `name`, live and read only (no "Digitar", no keys). */
  openProc(name: string): void { this.open(name, 'proc') }

  /** "Espiar": the terminal of `slotId`. The same pane again only gives the keyboard back to it. */
  open(slotId: string, source: PeekSource = 'term'): void {
    if (this.disposed) return
    if (this.run?.slotId === slotId && this.run.source === source) { this.stage.focus({ preventScroll: true }); return }
    this.stopRun()
    const active = document.activeElement
    this.opener = active instanceof HTMLElement && active !== document.body && !this.element.contains(active) ? active : undefined
    this.zoom = 1
    this.view = 'read'
    this.dragged = false
    this.field.value = ''
    this.secret = false
    this.paintSecret()
    this.early = []
    this.term?.reset()
    this.element.dataset.slot = slotId
    this.element.dataset.source = source
    const sink: PeekSink = {
      screen: (cols, rows, reset) => this.draw(t => {
        if (reset) t.reset()
        this.cols = cols
        this.rows = rows
        t.resize(cols, rows)
        this.refit()
      }),
      write: (data, drawn) => this.draw(t => t.write(data, () => { drawn(); this.follow(); this.paintSecretHint() })),
      changed: () => this.paint(),
    }
    this.run = this.d.peeker.open(slotId, sink, source)
    this.place()
    this.element.hidden = false
    this.paint()
    this.d.changed()
    void this.ensureTerm()
    this.stage.focus({ preventScroll: true })
    // A menu that opened it gives the keyboard back to its row as it goes: the terminal takes it once that is done.
    const run = this.run
    setTimeout(() => { if (this.run === run && !this.element.contains(document.activeElement)) this.stage.focus({ preventScroll: true }) }, 80)
  }

  close(focus = false): void {
    if (!this.run) return
    this.stopRun()
    this.element.hidden = true
    delete this.element.dataset.slot
    this.d.changed()
    if (focus && this.opener?.isConnected) this.opener.focus({ preventScroll: true })
    this.opener = undefined
  }

  /** The casing changed tier, or the session came or went: the peek goes to its place and fits again. */
  replace(): void {
    if (!this.run) return
    this.place()
    this.paint()
    this.refit()
  }

  /** The house changed: the head follows the pane; a pane gone from the tree closes its peek. */
  refresh(): void {
    if (!this.run) return
    // A process's record is not in the house's tree: nothing there says it left (the stream's own close does).
    if (this.run.source === 'proc') return
    const f = this.d.facts(this.run.slotId)
    if (!f) { if (this.d.treeKnown() && this.run.state.s !== 'waiting') this.close(); return }
    this.paintTitle(f)
    if (this.element.parentElement !== this.d.place(this.full())) this.place()
  }

  dispose(): void {
    this.disposed = true
    this.stopRun()
    this.ro.disconnect()
    if (this.noteTimer) clearTimeout(this.noteTimer)
    this.term?.dispose()
    this.term = undefined
    this.element.remove()
  }

  /** What a test or a capture reads of the peek (text and flags, never the terminal's content). */
  snapshot(): { slot: string | undefined; source: string | undefined; state: string | undefined; typing: string | undefined; input: InputForm; scale: number; cols: number; rows: number } {
    return { slot: this.run?.slotId, source: this.run?.source, state: this.run?.state.s, typing: this.run?.typing, input: this.form(), scale: this.scale, cols: this.cols, rows: this.rows }
  }

  // ---------------------------------------------------------------- the terminal

  private stopRun(): void {
    const r = this.run
    this.run = undefined
    r?.close()
    this.term?.setInput(false)
    this.early = []
    this.wasOn = false
    this.secret = false
    this.held.clear()
    this.field.value = ''
    this.paintSecret()
  }

  /** The field, both switches and the band's words follow `secret`. The band never says how much is held. */
  private paintSecret(): void {
    this.field.type = secretLineType(this.secret)
    this.field.autocomplete = 'off'
    this.secretBtn.setAttribute('aria-pressed', String(this.secret))
    this.bandSecretBtn.setAttribute('aria-pressed', String(this.secret))
    const words = this.secret && this.form() === 'direct' ? PEEK_TEXT.secretHolding : PEEK_TEXT.typing
    if (this.bandText.textContent !== words) this.bandText.textContent = words
  }

  /** The last line of the screen reads as a password prompt: "Senha" stands out (a hint only; the mode never changes by itself). */
  private paintSecretHint(): void {
    const lit = this.run?.typing === 'on' && this.term !== undefined && looksLikeSecretPrompt(this.term.lastLine())
    this.secretBtn.classList.toggle('hint', lit)
    this.bandSecretBtn.classList.toggle('hint', lit)
  }

  /**
   * Keys typed straight in. Without "Senha" each batch goes as it comes (~100 ms): the residue is that whoever sees the
   * relay or the network sees the rhythm of the keys, their count and the missing echo. With "Senha" they are held and go
   * in one request on Enter (peek-rules.ts SecretKeys); a secret longer than one request holds goes as any long input does.
   */
  private typeDirect(keys: string): void {
    const before = this.secret
    this.secret = typeStraightIn(keys, this.secret, this.held, k => this.run?.type(k) === true)
    if (this.secret !== before) this.paintSecret()
  }

  private draw(f: (t: TermView) => void): void {
    if (this.term) f(this.term)
    else this.early.push(f)
  }

  private async ensureTerm(): Promise<void> {
    if (this.term) return
    let mod: TermModule
    try { mod = await loadTerm() } catch {
      if (this.run) this.say('Não consegui carregar o terminal neste navegador.')
      return
    }
    if (this.term || this.disposed) return
    // The app's own colours for a terminal (its default preset), in the page's scheme.
    const light = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches
    const theme = terminalTheme(DEFAULT_APPEARANCE, light ? 'light' : 'dark')
    this.element.style.setProperty('--rr-term-bg', theme.background)
    this.term = mod.createTerm(this.host, { cols: this.cols, rows: this.rows, fontSize: FONT_PX, theme })
    this.term.onData(data => {
      if (this.form() !== 'direct') return
      const keys = withoutTerminalReports(data)
      if (keys) this.typeDirect(keys)
    })
    const early = this.early
    this.early = []
    for (const f of early) f(this.term)
    this.paint()
    this.refit()
  }

  // ---------------------------------------------------------------- the place and the scale

  private full(): boolean { return this.d.tier() === 'mobile' }

  private form(): InputForm { return inputFormOf(this.d.tier(), this.d.coarse()) }

  private place(): void {
    const full = this.full()
    const to = this.d.place(full)
    // Without the Regency's centre (no session yet) the peek takes the casing whole, as on the phone.
    this.element.dataset.form = full || !to.classList.contains('rg-center') ? 'full' : 'center'
    this.element.dataset.tier = this.d.tier()
    if (this.element.parentElement !== to) to.append(this.element)
  }

  private refit(): void {
    const t = this.term
    if (!t || !this.run) return
    const { w, h, row } = t.size()
    const box = { w: this.stage.clientWidth, h: this.stage.clientHeight }
    const pad = 8
    const inner = { w: Math.max(0, box.w - pad * 2), h: Math.max(0, box.h - pad * 2) }
    const full = this.full()
    // The phone opens with letters that can be read (see peek-rules.ts PhoneView); the others fit the terminal whole.
    const s = fitScale({ w, h }, inner, this.d.tier(), full ? this.view : 'all', row) * (full ? this.zoom : 1)
    this.scale = s
    this.host.style.transform = `scale(${s})`
    this.fit.style.width = `${Math.round(w * s)}px`
    this.fit.style.height = `${Math.round(h * s)}px`
    this.viewBtn.hidden = !(full && viewsDiffer({ w, h }, inner, row))
    const next = this.view === 'read' ? VIEW_TEXT.all : VIEW_TEXT.read
    if (this.viewBtn.lastElementChild!.textContent !== next) this.viewBtn.lastElementChild!.textContent = next
    this.viewBtn.title = this.view === 'read' ? VIEW_TEXT.allTip : VIEW_TEXT.readTip
    this.follow()
  }

  /** The phone follows the end of the output, at the foot and the left (where the prompt is), until the person moves the view. */
  private follow(): void {
    if (!this.full() || this.dragged) return
    this.stage.scrollTop = this.stage.scrollHeight
    this.stage.scrollLeft = 0
  }

  private atFoot(): boolean {
    const s = this.stage
    return s.scrollHeight - s.clientHeight - s.scrollTop < 3 && s.scrollLeft < 3
  }

  // ---------------------------------------------------------------- what is drawn around it

  private paintTitle(f: PeekFacts): void {
    const name = el('b', 'rr-peek-n', f.name)
    const where = el('small', 'rr-peek-w')
    const state = f.state ? el('span', `rr-peek-st ${f.state}`, PANE_STATE_TEXT[f.state]) : undefined
    const swatch = el('span', 'rr-swatch')
    swatch.style.setProperty('--rr-desk', `var(--x-${f.color}, var(--accent))`)
    where.append(swatch, `Mesa ${f.desk}`)
    // An agent: its identity (engine seal on its emblem or letter) in the glyph's place; the name stays the head's own.
    this.title.replaceChildren(f.identity ? identityMark(identityOf(f.identity), { compact: true }) : glyph('terminal-window'), el('span', 'rr-peek-tt'))
    this.title.lastElementChild!.append(name, where, ...(state ? [state] : []))
    this.element.setAttribute('aria-label', `Terminal de ${f.name}`)
  }

  /** The head of a process's record: its name and what it is (there is no desk to name). */
  private paintProcTitle(name: string): void {
    const label = el('b', 'rr-peek-n', name)
    const what = el('small', 'rr-peek-w', 'Registro do processo · só ver')
    this.title.replaceChildren(glyph('terminal-window'), el('span', 'rr-peek-tt'))
    this.title.lastElementChild!.append(label, what)
    this.element.setAttribute('aria-label', `Registro de ${name}`)
  }

  private paint(): void {
    const r = this.run
    if (!r) return
    if (r.source === 'proc') this.paintProcTitle(r.slotId)
    else {
      const f = this.d.facts(r.slotId)
      if (f) this.paintTitle(f)
    }
    // "Última resposta": only the pane of an agent has one.
    this.answerBtn.hidden = !(r.source === 'term' && this.d.facts(r.slotId)?.agent === true)
    const form = this.form()
    const typing = r.typing
    const open = r.state.s === 'open'
    this.element.dataset.input = form
    this.element.dataset.typing = typing
    this.element.dataset.state = r.state.s
    this.size.textContent = open ? `${this.cols}×${this.rows}` : ''
    this.size.title = 'O tamanho do terminal na máquina'
    // "Digitar": a device that may type, on a screen that types, while the terminal is open.
    this.typeBtn.hidden = !(r.canType && form !== 'none' && open && typing !== 'on')
    this.typeBtn.disabled = typing === 'asking'
    this.typeBtn.lastElementChild!.textContent = typing === 'asking' ? PEEK_TEXT.asking : PEEK_TEXT.type
    this.band.hidden = typing !== 'on'
    this.kb.hidden = !(typing === 'on' && form === 'line' && open)
    const direct = typing === 'on' && form === 'direct' && open
    this.term?.setInput(direct)
    // Typing just turned on: the keyboard goes where the keys are typed (the terminal itself, or the phone's line).
    const on = typing === 'on' && open
    if (on && !this.wasOn) {
      if (direct) this.term?.focus()
      else if (form === 'line') this.field.focus({ preventScroll: true })
    }
    if (!on && this.wasOn && this.element.contains(document.activeElement) && document.activeElement !== this.stage) this.stage.focus({ preventScroll: true })
    // Typing off (or the terminal gone): the switch does not wait for the next time.
    if (!on && this.secret) { this.secret = false; this.field.value = ''; this.paintSecret() }
    // Held keys belong to typing straight in: any other form (or none) drops them.
    if (!direct) this.held.clear()
    this.bandSecretBtn.hidden = !direct
    this.paintSecret()
    this.paintSecretHint()
    this.wasOn = on
    // The cover: opening, waiting for the connection, or closed (with the sentence and, when it makes sense, "Espiar de novo").
    const s = r.state
    const cover = s.s === 'closed' ? s.text : s.s === 'waiting' ? PEEK_TEXT.waiting : s.s === 'opening' ? (r.source === 'proc' ? PEEK_TEXT.procOpening : PEEK_TEXT.opening) : ''
    this.cover.hidden = cover === ''
    this.coverText.textContent = cover
    this.againBtn.hidden = !(s.s === 'closed' && s.again)
    if (r.notice && Date.now() - r.notice.at < NOTE_MS && this.note.dataset.at !== String(r.notice.at)) {
      this.note.dataset.at = String(r.notice.at)
      this.say(r.notice.text)
    }
  }

  private say(text: string): void {
    this.note.textContent = text
    this.note.hidden = false
    if (this.noteTimer) clearTimeout(this.noteTimer)
    this.noteTimer = setTimeout(() => { this.note.hidden = true }, NOTE_MS)
  }

  // ---------------------------------------------------------------- keys and fingers

  private onKey(ev: KeyboardEvent): void {
    const t = ev.target
    const inTerm = t instanceof Element && t.closest('.xterm') !== null
    const inField = t === this.field
    // Back (Esc, the TV's Back) closes the peek, unless the keys go to the terminal or to the line.
    if ((ev.key === 'Escape' || ev.key === 'GoBack' || ev.key === 'BrowserBack') && !inTerm && !inField) {
      ev.preventDefault()
      ev.stopPropagation()
      this.close(true)
      return
    }
    // The stage holds the keyboard (the TV, or before typing): the arrows and the pages scroll the history.
    if (t === this.stage && this.term) {
      const by: Record<string, () => void> = {
        ArrowUp: () => this.term!.scrollLines(-TV_ROWS), ArrowDown: () => this.term!.scrollLines(TV_ROWS),
        PageUp: () => this.term!.scrollPages(-1), PageDown: () => this.term!.scrollPages(1),
      }
      const f = by[ev.key]
      if (f) { ev.preventDefault(); f() }
      // Left and right walk the head's buttons (the remote has nothing else).
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        const bs = [...this.head.querySelectorAll<HTMLButtonElement>('button')].filter(b => !b.hidden && !b.disabled)
        const b = ev.key === 'ArrowLeft' ? bs[0] : bs[bs.length - 1]
        if (b) { ev.preventDefault(); b.focus() }
      }
    } else if (t instanceof HTMLButtonElement && this.head.contains(t) && (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      const bs = [...this.head.querySelectorAll<HTMLButtonElement>('button')].filter(b => !b.hidden && !b.disabled)
      const i = bs.indexOf(t)
      ev.preventDefault()
      if (ev.key === 'ArrowDown') this.stage.focus({ preventScroll: true })
      else bs[Math.max(0, Math.min(bs.length - 1, i + (ev.key === 'ArrowLeft' ? -1 : 1)))]?.focus()
    }
    ev.stopPropagation()
  }

  /** The phone: one finger moves the view (and past its edge scrolls the history); two pinch the zoom. */
  private onDown(ev: PointerEvent): void {
    if (!this.full() || ev.pointerType === 'mouse') return
    this.gesture.pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
    // A pointer the browser no longer holds (a synthetic one, a lifted finger) has nothing to capture: the gesture goes on without.
    try { this.stage.setPointerCapture?.(ev.pointerId) } catch { /* no such pointer */ }
    if (this.gesture.pts.size === 2) {
      const [a, b] = [...this.gesture.pts.values()]
      this.gesture.d0 = Math.hypot(a!.x - b!.x, a!.y - b!.y)
      this.gesture.z0 = this.zoom
    }
  }

  private onMove(ev: PointerEvent): void {
    const g = this.gesture
    const p = g.pts.get(ev.pointerId)
    if (!p) return
    ev.preventDefault()
    if (g.pts.size >= 2) {
      g.pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
      const [a, b] = [...g.pts.values()]
      const d1 = Math.hypot(a!.x - b!.x, a!.y - b!.y)
      const z = pinchZoom(g.z0, g.d0, d1)
      if (z === this.zoom) return
      this.dragged = true
      const box = this.stage.getBoundingClientRect()
      const mx = (a!.x + b!.x) / 2 - box.left
      const my = (a!.y + b!.y) / 2 - box.top
      const s0 = this.scale
      this.zoom = z
      this.refit()
      this.stage.scrollLeft = anchoredScroll(this.stage.scrollLeft, mx, s0, this.scale)
      this.stage.scrollTop = anchoredScroll(this.stage.scrollTop, my, s0, this.scale)
      return
    }
    const dx = ev.clientX - p.x
    const dy = ev.clientY - p.y
    g.pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
    if (dx !== 0 || dy !== 0) this.dragged = true
    this.stage.scrollLeft -= dx
    const before = this.stage.scrollTop
    this.stage.scrollTop -= dy
    // What the view could not move goes to the history, a row at a time.
    const left = -dy - (this.stage.scrollTop - before)
    const row = (this.term?.size().row ?? 0) * this.scale
    if (row <= 0 || !this.term) return
    g.acc += left
    const n = Math.trunc(g.acc / row)
    if (n !== 0) { this.term.scrollLines(n); g.acc -= n * row }
  }

  private onUp(ev: PointerEvent): void {
    this.gesture.pts.delete(ev.pointerId)
    if (this.gesture.pts.size < 2) this.gesture.d0 = 0
    if (this.gesture.pts.size === 0) {
      this.gesture.acc = 0
      // Back at the foot and the left: the end of the output is followed again.
      if (this.atFoot()) this.dragged = false
    }
  }
}
