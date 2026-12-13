// Shared bits of app.tab-gallery.test.ts: reads every tab on screen (geometry, colours, font, marks, names), says what differs
// between two tabs in the same state or is wrong in one, and takes the enlarged captures of the strip.
import { writeFileSync } from 'node:fs'
import type { ElectronApplication, Page } from 'playwright-core'

/** Half a CSS pixel: less than that is rounding, more is a tab that does not match. */
export const TOLERANCE = 0.5
export const TAB_MIN = 112
/** The most of a title a tab shows; the tab itself has no limit. */
export const TITLE_MAX = 160
/** The least of a title that stays readable in a tab: two or three letters and the ellipsis. A shorter title shows whole. */
export const TITLE_MIN = 24

/** A piece of a tab, in px from the tab's own left and top. `ink` also covers what its children draw outside it. */
export interface Part {
  what: string
  left: number; right: number; top: number; bottom: number
  inkLeft: number; inkRight: number; inkTop: number; inkBottom: number
  /** The vertical centre of the glyph inside, when there is one. */
  glyphY?: number
  title: string
  aria: string
  role: string
}

export interface TabReading {
  id: string
  type: string
  active: boolean
  activeGroup: boolean
  hover: boolean
  /** No other tab is visible in its strip. */
  alone: boolean
  /** What the strip shows of its tabs, on the window's x: anything past it is cut. */
  strip: { left: number; right: number }
  /** `.dv-tab` and `.tether-tab`. */
  box: { width: number; height: number; tabHeight: number; minWidth: string; maxWidth: string; shrink: string }
  /** The shape of both: every radius and border, plus the outline of the tab. */
  shape: { radius: string; border: string; outline: string; dvRadius: string; dvBorder: string }
  shadow: string
  background: string
  dvBackground: string
  dvImage: string
  /** What the tab's group paints its content with: the active tab opens into it. */
  groupBackground: string
  font: string
  fontStyle: string
  textColor: string
  iconColor: string
  /** `width` is what the title shows; `full` is what the whole text would take; `maxWidth` is the title's own computed max-width. */
  text: { value: string; clipped: boolean; overflow: string; width: number; y: number; full: number; maxWidth: string }
  icon: { width: number; height: number; y: number; left: number; svg: string }
  close?: { width: number; height: number; glyph: number; y: number; right: number; visible: boolean; title: string; aria: string }
  pin: boolean
  muted: boolean
  extLine: boolean
  attention: string
  seal: string
  parts: Part[]
  screen: { left: number; top: number; width: number; height: number }
}

/** Every tab on screen now. With `wait`, first waits (each frame, up to `ms`) for `selector` inside the tab of `id`. */
export function readTabs(page: Page, wait?: { id: string; selector: string; ms: number }): Promise<TabReading[]> {
  return page.evaluate(async w => {
    const seen = (el: Element): boolean => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none'
    }
    if (w) {
      const end = Date.now() + w.ms
      while (Date.now() < end && !document.querySelector(`.tether-tab[data-slot="${CSS.escape(w.id)}"] ${w.selector}`)) await new Promise(r => requestAnimationFrame(r))
      // What came changed the tab's width: the strip measures itself within this frame.
      await new Promise(r => requestAnimationFrame(r))
    }
    const round = (n: number): number => Math.round(n * 100) / 100
    // What the whole title would take on one line (a ghost with the title's font; the title itself may wrap or clip).
    const fullWidth = (text: HTMLElement): number => {
      const ghost = document.createElement('span')
      ghost.textContent = text.textContent
      const own = getComputedStyle(text)
      ghost.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap'
      // The title's own font, weight and italic (the empty pane's tab has its italic on the title, not on the tab).
      ghost.style.fontFamily = own.fontFamily; ghost.style.fontSize = own.fontSize; ghost.style.fontWeight = own.fontWeight
      ghost.style.fontStyle = own.fontStyle; ghost.style.letterSpacing = own.letterSpacing
      text.parentElement!.append(ghost)
      const w = ghost.getBoundingClientRect().width
      ghost.remove()
      return round(w)
    }
    const out = []
    for (const tab of document.querySelectorAll<HTMLElement>('.tether-tab')) {
      const dv = tab.closest<HTMLElement>('.dv-tab')
      const group = tab.closest<HTMLElement>('.dv-groupview')
      if (!dv || !group || !seen(dv) || !dv.checkVisibility({ visibilityProperty: true })) continue
      const t = tab.getBoundingClientRect()
      const d = dv.getBoundingClientRect()
      const list = dv.parentElement!
      const strip = (list.closest('.dv-scrollable') ?? list).getBoundingClientRect()
      const ts = getComputedStyle(tab)
      const ds = getComputedStyle(dv)
      const text = tab.querySelector<HTMLElement>('.text')
      const kind = tab.querySelector<HTMLElement>('.kind')
      const glyph = kind?.firstElementChild
      if (!text || !kind || !glyph) continue
      const xs = getComputedStyle(text)
      const whole = fullWidth(text)
      const radius = (s: CSSStyleDeclaration): string => [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].join(' ')
      const border = (s: CSSStyleDeclaration): string => [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].join(' ')
      const partOf = (el: Element) => {
        const r = el.getBoundingClientRect()
        const ink = { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
        // Text is cut by its own box; anything else may draw a child outside (the engine on the owner's corner).
        if (el !== text) {
          for (const c of el.querySelectorAll('*')) {
            if (c.closest('svg') !== null && c.tagName.toLowerCase() !== 'svg') continue
            if (!seen(c)) continue
            const q = c.getBoundingClientRect()
            ink.left = Math.min(ink.left, q.left); ink.right = Math.max(ink.right, q.right)
            ink.top = Math.min(ink.top, q.top); ink.bottom = Math.max(ink.bottom, q.bottom)
          }
        }
        const direct = [...el.children].find(c => c.tagName.toLowerCase() === 'svg' || c.tagName.toLowerCase() === 'img')
        const g = direct && seen(direct) ? direct.getBoundingClientRect() : undefined
        return {
          what: el.getAttribute('class')?.split(' ').slice(0, 2).join('.') ?? el.tagName,
          left: round(r.left - t.left), right: round(r.right - t.left), top: round(r.top - t.top), bottom: round(r.bottom - t.top),
          inkLeft: round(ink.left - t.left), inkRight: round(ink.right - t.left), inkTop: round(ink.top - t.top), inkBottom: round(ink.bottom - t.top),
          ...(g ? { glyphY: round((g.top + g.bottom) / 2 - t.top) } : {}),
          title: el.getAttribute('title') ?? '', aria: el.getAttribute('aria-label') ?? '', role: el.getAttribute('role') ?? '',
        }
      }
      const pieces = [...tab.children].flatMap(el => (el.classList.contains('ext-emblems') ? [...el.children] : [el])).filter(seen)
      const x = text.getBoundingClientRect()
      const k = glyph.getBoundingClientRect()
      const close = tab.querySelector<HTMLElement>(':scope > .close')
      const c = close && seen(close) ? close.getBoundingClientRect() : undefined
      const cg = close?.firstElementChild?.getBoundingClientRect()
      const attn = tab.querySelector<HTMLElement>(':scope > .lead > .attn')
      out.push({
        id: tab.dataset.slot ?? '', type: tab.dataset.paneType ?? '',
        active: dv.classList.contains('dv-active-tab'), activeGroup: group.classList.contains('dv-active-group'), hover: tab.matches(':hover'),
        alone: [...list.children].filter(el => el.classList.contains('dv-tab') && seen(el)).length === 1,
        strip: { left: strip.left, right: strip.right },
        box: { width: round(d.width), height: round(d.height), tabHeight: round(t.height), minWidth: ds.minWidth, maxWidth: ds.maxWidth, shrink: ds.flexShrink },
        shape: { radius: radius(ts), border: border(ts), outline: ts.outlineStyle, dvRadius: radius(ds), dvBorder: border(ds) },
        shadow: ts.boxShadow, background: ts.backgroundColor, dvBackground: ds.backgroundColor, dvImage: ds.backgroundImage,
        groupBackground: getComputedStyle(group).backgroundColor,
        font: `${xs.fontFamily} | ${xs.fontSize} | ${xs.fontWeight}`, fontStyle: xs.fontStyle, textColor: xs.color, iconColor: getComputedStyle(glyph).color,
        text: { value: text.textContent ?? '', clipped: whole > text.clientWidth + 0.5, overflow: xs.textOverflow, width: round(x.width), y: round((x.top + x.bottom) / 2 - t.top), full: whole, maxWidth: xs.maxWidth },
        icon: { width: round(k.width), height: round(k.height), y: round((k.top + k.bottom) / 2 - t.top), left: round(k.left - t.left), svg: glyph.outerHTML },
        ...(close && c ? {
          close: {
            width: round(c.width), height: round(c.height), glyph: round(cg?.width ?? 0), y: round((c.top + c.bottom) / 2 - t.top), right: round(t.right - c.right),
            visible: getComputedStyle(close).visibility === 'visible', title: close.title, aria: close.getAttribute('aria-label') ?? '',
          },
        } : {}),
        pin: [...tab.querySelectorAll(':scope > .tab-fixed')].some(seen),
        muted: tab.dataset.muted === 'true', extLine: tab.classList.contains('ext-line'),
        attention: tab.dataset.attention ?? '', seal: attn && seen(attn) ? attn.className : '',
        parts: pieces.map(partOf),
        screen: { left: d.left, top: d.top, width: d.width, height: d.height },
      })
    }
    return out
  }, wait)
}

/** What is wrong, once per kind of problem and tab type, with every place it was seen. */
export class Problems {
  private readonly found = new Map<string, { first: string; where: Set<string> }>()

  add(key: string, detail: string, where: string): void {
    const p = this.found.get(key)
    if (p) p.where.add(where); else this.found.set(key, { first: detail, where: new Set([where]) })
  }

  get size(): number { return this.found.size }

  lines(): string[] {
    return [...this.found].map(([key, p]) => `${key}: ${p.first}  [${p.where.size}x: ${[...p.where].slice(0, 4).join('; ')}]`)
  }
}

const near = (a: number, b: number): boolean => Math.abs(a - b) <= TOLERANCE + 0.001

/** What must hold in a tab by itself, whatever the others are. */
export function checkTab(t: TabReading, where: string, problems: Problems): void {
  const bad = (key: string, detail: string): void => problems.add(`${t.type} ${key}`, `${detail} (${t.id}, "${t.text.value}")`, where)
  if (!t.id) bad('data-slot', 'empty')
  if (!t.type || t.type === 'unknown') bad('data-pane-type', t.type)
  if (!/^0px( 0px){3}$/.test(t.shape.radius)) bad('radius', t.shape.radius)
  if (!/^0px( 0px){3}$/.test(t.shape.border)) bad('border', t.shape.border)
  if (t.shape.outline !== 'none') bad('outline', t.shape.outline)
  if (!t.extLine && t.shadow !== 'none') bad('shadow', t.shadow)
  // The width is judged by what is on screen. A tab is never narrower than TAB_MIN and has no limit of its own: only its
  // title has one.
  if (t.box.width < TAB_MIN - TOLERANCE) bad('width', `${t.box.width} is under ${TAB_MIN}`)
  if (t.box.maxWidth !== 'none') bad('width rule', `max-width ${t.box.maxWidth}`)
  if (t.text.maxWidth !== `${TITLE_MAX}px`) bad('title width rule', `max-width ${t.text.maxWidth}`)
  if (t.text.width > TITLE_MAX + TOLERANCE) bad('title width', `${t.text.width} is over ${TITLE_MAX}`)
  // Beside another tab the title has all of its width (up to its most); alone, it keeps its least, however many marks.
  const due = Math.min(t.alone ? TITLE_MIN : TITLE_MAX, t.text.full)
  if (t.text.width < due - TOLERANCE) bad(t.alone ? 'title width' : 'title shrunk beside another tab', `${t.text.width} of at least ${due}`)
  if (t.box.shrink !== (t.alone ? '1' : '0')) bad('shrink rule', `flex-shrink ${t.box.shrink}, alone ${t.alone}`)
  if (t.text.overflow !== 'ellipsis') bad('text-overflow', t.text.overflow)
  if (!t.muted && t.fontStyle !== 'normal') bad('font style', t.fontStyle)
  // The active tab opens into its group's content: the same colour (a terminal's group is darker than the others, by its own rule).
  if (t.active && t.dvBackground !== t.groupBackground) bad('active background', `${t.dvBackground}, the group is ${t.groupBackground}`)
  if (t.pin === (t.close !== undefined)) bad('pin or close', `pin ${t.pin}, close ${t.close !== undefined}`)
  if (t.close && (!t.close.title || !t.close.aria)) bad('close name', JSON.stringify(t.close))
  if (t.close && (t.active || t.hover) && !t.close.visible) bad('close hidden', `active ${t.active}, hover ${t.hover}`)
  if (t.close && !t.active && !t.hover && t.close.visible) bad('close shown', 'on an inactive tab without the mouse')

  const mid = t.box.tabHeight / 2
  let previous: Part | undefined
  for (const p of t.parts) {
    const name = p.what
    if (!near((p.top + p.bottom) / 2, mid)) bad(`${name} centre`, `${(p.top + p.bottom) / 2}, the tab's is ${mid}`)
    if (p.glyphY !== undefined && !near(p.glyphY, mid)) bad(`${name} glyph centre`, `${p.glyphY}, the tab's is ${mid}`)
    if (p.inkLeft < -TOLERANCE || p.inkRight > t.screen.width + TOLERANCE || p.inkTop < -TOLERANCE || p.inkBottom > t.box.tabHeight + TOLERANCE) {
      bad(`${name} outside the tab`, `x ${p.inkLeft}..${p.inkRight} of ${t.screen.width}, y ${p.inkTop}..${p.inkBottom} of ${t.box.tabHeight}`)
    }
    if (t.screen.left + p.inkLeft < t.strip.left - TOLERANCE || t.screen.left + p.inkRight > t.strip.right + TOLERANCE) {
      bad(`${name} cut by the strip`, `x ${t.screen.left + p.inkLeft}..${t.screen.left + p.inkRight} of ${t.strip.left}..${t.strip.right}`)
    }
    if (previous && p.inkLeft < previous.inkRight - TOLERANCE) bad(`${name} over ${previous.what}`, `starts at ${p.inkLeft}, the other ends at ${previous.inkRight}`)
    // The `lead` holds the icon (and the state seal, named by its own title). The icon repeats the title's kind and the letter repeats the name; everything else says something of its own.
    const plain = name === 'lead' || name === 'kind' || name === 'text' || name.startsWith('emb-chip.is-letter')
    if (!plain && !p.aria) bad(`${name} accessible name`, `none (title "${p.title}", role "${p.role}")`)
    previous = p
  }
}

/**
 * What must be the same in two tabs of the same state. `colors` is for two tabs read at the same moment: a strip's ground
 * follows the content its group shows. Only the muted (empty) tab may have a quiet icon and a quiet, italic title.
 */
export function compareTabs(ref: TabReading, t: TabReading, where: string, problems: Problems, colors: boolean): void {
  const differs = (key: string, a: string | number, b: string | number): void => {
    if (typeof a === 'number' && typeof b === 'number' ? !near(a, b) : a !== b) problems.add(`${t.type} differs in ${key}`, `${b}, the terminal has ${a} (${t.id})`, where)
  }
  differs('dv-tab height', ref.box.height, t.box.height)
  differs('tether-tab height', ref.box.tabHeight, t.box.tabHeight)
  differs('dv-tab radius', ref.shape.dvRadius, t.shape.dvRadius)
  differs('dv-tab border', ref.shape.dvBorder, t.shape.dvBorder)
  differs('background', ref.background, t.background)
  differs('font', ref.font, t.font)
  differs('text centre', ref.text.y, t.text.y)
  differs('icon width', ref.icon.width, t.icon.width)
  differs('icon height', ref.icon.height, t.icon.height)
  differs('icon centre', ref.icon.y, t.icon.y)
  differs('icon left', ref.icon.left, t.icon.left)
  if (ref.close && t.close) {
    differs('close width', ref.close.width, t.close.width)
    differs('close height', ref.close.height, t.close.height)
    differs('close glyph', ref.close.glyph, t.close.glyph)
    differs('close centre', ref.close.y, t.close.y)
    differs('close right', ref.close.right, t.close.right)
  }
  if (!colors) return
  differs('dv-tab background', ref.dvBackground, t.dvBackground)
  differs('dv-tab image', ref.dvImage, t.dvImage)
  if (t.muted) return
  differs('text colour', ref.textColor, t.textColor)
  differs('icon colour', ref.iconColor, t.iconColor)
}

/** The tab's numbers, for the log. */
export function summary(t: TabReading): string {
  return JSON.stringify({ box: t.box, shape: t.shape, font: t.font, text: { y: t.text.y, color: t.textColor }, icon: { ...t.icon, svg: undefined, color: t.iconColor }, close: t.close, background: t.dvBackground })
}

/**
 * The strip of the group that has `tab`, enlarged (the window's own scale, TETHER_E2E_SCALE), cut between tabs into pieces of
 * at most `width` px, the pieces one under the other. Returns the PNGs of the pieces, for `saveStack`.
 */
export async function stripPieces(page: Page, tab: string, width = 660): Promise<string[]> {
  const cuts = await page.evaluate(id => {
    const bar = document.querySelector(`.tether-tab[data-slot="${CSS.escape(id)}"]`)!.closest('.dv-tabs-and-actions-container')!
    const r = bar.getBoundingClientRect()
    const edges = [...bar.querySelectorAll('.dv-tab')].map(e => e.getBoundingClientRect()).filter(e => e.width > 0).map(e => e.right)
    // Past the tabs, only as much of an empty strip as shows its ground.
    return { left: r.left, top: r.top, right: Math.min(r.right, Math.max(0, ...edges) + 260), height: r.height, edges }
  }, tab)
  const pieces: { x: number; end: number }[] = []
  let x = cuts.left
  while (cuts.right - x > width) {
    const end = cuts.edges.filter(e => e > x + 1 && e <= x + width).at(-1) ?? x + width
    pieces.push({ x, end })
    x = end
    if (!cuts.edges.some(e => e > x + 1)) break
  }
  pieces.push({ x, end: Math.min(cuts.right, x + width) })
  const out: string[] = []
  for (const p of pieces) {
    const png = await page.screenshot({ scale: 'device', clip: { x: p.x, y: cuts.top, width: p.end - p.x, height: cuts.height } })
    out.push(png.toString('base64'))
  }
  return out
}

/** Writes the pieces as one PNG, one under the other, on a neutral ground. */
export async function saveStack(app: ElectronApplication, pieces: readonly string[], file: string): Promise<void> {
  const png = await app.evaluate(({ nativeImage }, list) => {
    const images = list.map(b64 => nativeImage.createFromBuffer(Buffer.from(b64, 'base64'))).map(i => ({ ...i.getSize(), bitmap: i.toBitmap() }))
    const gap = 12
    const width = Math.max(...images.map(i => i.width)) + 2 * gap
    const height = images.reduce((sum, i) => sum + i.height + gap, gap)
    const out = Buffer.alloc(width * height * 4, 128)
    for (let i = 3; i < out.length; i += 4) out[i] = 255
    let y = gap
    for (const img of images) {
      for (let row = 0; row < img.height; row++) img.bitmap.copy(out, ((y + row) * width + gap) * 4, row * img.width * 4, (row + 1) * img.width * 4)
      y += img.height + gap
    }
    return nativeImage.createFromBitmap(out, { width, height }).toPNG().toString('base64')
  }, pieces)
  writeFileSync(file, Buffer.from(png, 'base64'))
}
