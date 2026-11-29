// The terminal of "Espiar" (RR6): xterm.js, the app's own dependency, in a script of its own (term.js) that the page loads
// only when a peek opens, so the PWA's first paint does not carry it. It draws at the PTY's real size, never its own: the
// columns and rows are the portal's, and the screen fits it by scale (peek-view.ts).
//
// The page's CSP takes no inline style: xterm writes its sheets (the theme, the cell's size, the scrollbar) into <style>
// elements it makes. The build (bundle.mjs) has xterm make a `tether-xterm-style` instead, defined here: the same text, set
// into a constructed sheet the document adopts (the CSSOM, which the CSP allows), and let go when xterm removes it.
import { Terminal, type ITheme } from '@xterm/xterm'
import { confirmLink } from './peek-link-view.ts'
import { isTap, linkVerdict, rangeText } from './peek-link-rules.ts'

const STYLE_TAG = 'tether-xterm-style'

if (typeof customElements !== 'undefined' && !customElements.get(STYLE_TAG)) {
  class XtermStyle extends HTMLElement {
    readonly sheet = new CSSStyleSheet()
    css = ''
    #doc: Document | undefined

    connectedCallback(): void {
      const doc = this.ownerDocument
      this.#doc = doc
      if (!doc.adoptedStyleSheets.includes(this.sheet)) doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, this.sheet]
    }

    disconnectedCallback(): void {
      const doc = this.#doc
      this.#doc = undefined
      if (doc) doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(s => s !== this.sheet)
    }
  }
  // xterm sets the sheet by `textContent`: here it fills the adopted sheet and puts no text node into the page.
  Object.defineProperty(XtermStyle.prototype, 'textContent', {
    configurable: true,
    get(this: XtermStyle) { return this.css },
    set(this: XtermStyle, v: string | null) { this.css = v ?? ''; this.sheet.replaceSync(this.css) },
  })
  customElements.define(STYLE_TAG, XtermStyle)
}

export interface TermOptions {
  cols: number
  rows: number
  fontSize: number
  /** The page's colours (tokens.css), read where the terminal lives. */
  theme: ITheme
}

export interface TermView {
  /** The element xterm draws into (its own size is the PTY's at the font). */
  readonly element: HTMLElement
  /** Bytes of output (UTF-8, decoded as a stream); `drawn` once xterm parsed them into its screen. */
  write(data: Uint8Array, drawn: () => void): void
  /** Forget everything drawn: a new screen follows. */
  reset(): void
  /** The PTY's size changed. */
  resize(cols: number, rows: number): void
  /** The terminal's own size in pixels (unscaled), and the height of one row. */
  size(): { w: number; h: number; row: number }
  /** What is typed into the terminal itself (a physical keyboard, a paste), as the PTY takes it. */
  onData(listener: (data: string) => void): void
  /** Typing into it is on (the elevation window and the person's "Digitar"). */
  setInput(on: boolean): void
  focus(): void
  /** History: lines up (negative) or down. */
  scrollLines(n: number): void
  scrollPages(n: number): void
  /** The terminal's arrows are in application mode (the bytes of the phone's arrows follow it). */
  appCursor(): boolean
  /** The last line of the screen (not the history) that is not blank, as text ('' when there is none). */
  lastLine(): string
  dispose(): void
}

export function createTerm(host: HTMLElement, o: TermOptions): TermView {
  const term = new Terminal({
    cols: o.cols, rows: o.rows, fontSize: o.fontSize, theme: o.theme,
    fontFamily: '"Cascadia Mono", "Cascadia Code", ui-monospace, Menlo, Consolas, "Courier New", monospace',
    scrollback: 5000, disableStdin: true, cursorBlink: false, allowProposedApi: false,
    // The device never decides the size: nothing here measures the box to resize the PTY.
    // A link the program prints (OSC 8) never opens on the touch: the sheet names its real host first (B-3), and only the
    // second touch opens it, as an address of the web, in a tab with no way back to this page.
    linkHandler: {
      activate: (_ev, uri, range) => {
        // A press that moved is the person scrolling the screen, not a touch on the link.
        if (!tapped || asking) return
        const verdict = linkVerdict(uri, rangeText(range, y => term.buffer.active.getLine(y - 1)?.translateToString(true)))
        if (!verdict.openable) return
        asking = true
        const tier = host.closest<HTMLElement>('[data-tier]')?.dataset.tier
        void confirmLink(tier === 'tablet' || tier === 'desktop' || tier === 'wide' ? tier : 'mobile', verdict)
          .then(yes => { if (yes) window.open(verdict.address, '_blank', 'noopener,noreferrer') })
          .catch(() => undefined)
          .finally(() => { asking = false })
      },
      allowNonHttpProtocols: false,
    },
  })
  let asking = false
  let tapped = true
  let down: { x: number; y: number } | undefined
  host.addEventListener('pointerdown', ev => { down = { x: ev.clientX, y: ev.clientY }; tapped = true }, true)
  host.addEventListener('pointermove', ev => { if (down && !isTap(down, { x: ev.clientX, y: ev.clientY })) tapped = false }, true)
  host.addEventListener('pointercancel', () => { tapped = false }, true)
  host.addEventListener('wheel', () => { tapped = false }, true)
  term.open(host)
  // The device only watches: the machine's own terminal answers what a program asks of its terminal (the cursor's place,
  // which terminal it is, a mode, a colour). Were this one to answer too while the person types, the PTY would get each
  // answer twice, typed as keys. So the questions stop here.
  const swallow = (): boolean => true
  const p = term.parser
  for (const id of [{ final: 'c' }, { prefix: '>', final: 'c' }, { prefix: '=', final: 'c' }, { final: 'n' }, { prefix: '?', final: 'n' },
    { intermediates: '$', final: 'p' }, { prefix: '?', intermediates: '$', final: 'p' }, { final: 't' }]) p.registerCsiHandler(id, swallow)
  p.registerDcsHandler({ intermediates: '$', final: 'q' }, swallow)
  p.registerDcsHandler({ intermediates: '+', final: 'q' }, swallow)
  // A colour asked (`?`) is a question; a colour set is drawn as it is.
  for (const n of [4, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 52]) p.registerOscHandler(n, data => data.includes('?') || n === 52)
  const element = term.element ?? host
  let listener: (data: string) => void = () => {}
  term.onData(d => listener(d))
  return {
    element,
    write: (data, drawn) => term.write(data, drawn),
    reset: () => term.reset(),
    resize: (cols, rows) => { if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows) },
    size: () => {
      const screen = element.querySelector<HTMLElement>('.xterm-screen') ?? element
      const h = screen.offsetHeight
      return { w: screen.offsetWidth, h, row: term.rows > 0 ? h / term.rows : 0 }
    },
    onData: f => { listener = f },
    setInput: on => { term.options.disableStdin = !on; term.options.cursorBlink = on },
    focus: () => term.focus(),
    scrollLines: n => term.scrollLines(n),
    scrollPages: n => term.scrollPages(n),
    appCursor: () => term.modes.applicationCursorKeysMode,
    lastLine: () => {
      const b = term.buffer.active
      for (let y = b.baseY + term.rows - 1; y >= b.baseY; y--) {
        const text = b.getLine(y)?.translateToString(true) ?? ''
        if (text.trim() !== '') return text
      }
      return ''
    },
    dispose: () => term.dispose(),
  }
}
