// The tether's thin scrollbar, one source for every document that draws it: the app's styles.css (a static copy, proven equal by
// test), the markdown preview frame (variable variant) and the guest pages the app does not author (literal variant, injected as
// user-origin CSS by app/main/scrollbar-main.ts).
//
// Only the ::-webkit-scrollbar pseudo-elements are used. `color-scheme` would repaint the page's canvas and form controls, and
// `scrollbar-color` / `scrollbar-width`, once set on an element, make Chromium ignore ::-webkit-scrollbar there.

/** The thumb ink: the theme's --fg-dim (app/renderer/tokens.css) per scheme. */
export const SCROLLBAR_INK = { dark: '#9a9aa3', light: '#5f6368' } as const
export type ScrollbarScheme = keyof typeof SCROLLBAR_INK

/** The rules for an ink given as a CSS color (a literal or `var(--fg-dim)`). */
export function scrollbarRules(ink: string): string {
  return [
    '::-webkit-scrollbar { width: 10px; height: 10px; background: transparent; }',
    '::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }',
    '::-webkit-scrollbar-button { display: none; width: 0; height: 0; }',
    `::-webkit-scrollbar-thumb { background: color-mix(in srgb, ${ink} 38%, transparent); background-clip: padding-box; border: 2px solid transparent; border-radius: 6px; min-height: 28px; min-width: 28px; }`,
    `::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, ${ink} 65%, transparent); background-clip: padding-box; }`,
  ].join('\n')
}

/** For documents that define the tokens (styles.css, the preview frame). */
export const scrollbarRulesVars = (): string => scrollbarRules('var(--fg-dim)')

/** For documents that do not: concrete colors of one scheme. */
export const scrollbarRulesLiteral = (scheme: ScrollbarScheme): string => scrollbarRules(SCROLLBAR_INK[scheme])

/** The minimal surface of a web contents this needs (Electron's WebContents satisfies it). */
export interface ScrollbarTarget {
  isDestroyed(): boolean
  insertCSS(css: string, options?: { cssOrigin?: 'user' | 'author' }): Promise<string>
  removeInsertedCSS(key: string): Promise<void>
  on(event: 'dom-ready' | 'destroyed', listener: () => void): unknown
  removeListener(event: 'dom-ready' | 'destroyed', listener: () => void): unknown
}

/**
 * Keeps the literal scrollbar in every target given to `track`, in the current scheme. `dom-ready` fires on each main-frame load
 * (an insertion dies with its document), so it inserts again; a scheme change swaps the sheet. User origin: a page that styles
 * its own scrollbar wins over this one. State is one entry per live target, dropped when it is destroyed.
 */
export class ScrollbarKeeper {
  private readonly keys = new Map<ScrollbarTarget, string | undefined>()
  private readonly offs = new Map<ScrollbarTarget, () => void>()
  private scheme: ScrollbarScheme
  constructor(scheme: ScrollbarScheme) { this.scheme = scheme }

  get size(): number { return this.keys.size }

  track(t: ScrollbarTarget): void {
    if (this.offs.has(t)) return
    const onReady = (): void => { this.keys.set(t, undefined); void this.insert(t) }
    const onGone = (): void => this.untrack(t)
    t.on('dom-ready', onReady)
    t.on('destroyed', onGone)
    this.keys.set(t, undefined)
    this.offs.set(t, () => { t.removeListener('dom-ready', onReady); t.removeListener('destroyed', onGone) })
  }

  untrack(t: ScrollbarTarget): void {
    this.offs.get(t)?.()
    this.offs.delete(t)
    this.keys.delete(t)
  }

  /** The scheme changed: every tracked document that already carries the sheet gets the new one. */
  setScheme(scheme: ScrollbarScheme): void {
    if (scheme === this.scheme) return
    this.scheme = scheme
    for (const [t, key] of [...this.keys]) {
      if (t.isDestroyed()) { this.untrack(t); continue }
      if (key === undefined) continue
      this.keys.set(t, undefined)
      void t.removeInsertedCSS(key).catch(() => {}).then(() => this.insert(t))
    }
  }

  private async insert(t: ScrollbarTarget): Promise<void> {
    if (t.isDestroyed()) { this.untrack(t); return }
    const scheme = this.scheme
    try {
      const key = await t.insertCSS(scrollbarRulesLiteral(scheme), { cssOrigin: 'user' })
      if (!this.keys.has(t)) return
      if (scheme !== this.scheme) { // the scheme moved while inserting: swap now
        await t.removeInsertedCSS(key).catch(() => {})
        return this.insert(t)
      }
      this.keys.set(t, key)
    } catch { /* the page went away mid-insert */ }
  }
}
