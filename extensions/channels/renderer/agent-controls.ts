// The agent's settings by the box (a conversation of two whose source has `controls`: the Direto): one discreet pill that sums
// them up in a line ("Opus 5.5 · alto · automático · ⚡") and, on a click, a card anchored to it, opening upward. Each choice
// the agent declares is a tab, in the declared order, its name over the value that holds; the open tab's options are a list
// with ✓ on the current one. The toggles are switches under the list, whatever tab is open; a single choice has no tab bar.
// The card opens on the tab last opened in this view. All the panels are stacked in one cell and only the open one is seen,
// so the card has the height of the tallest and the tabs do not move under the mouse. The card stays open while the person
// changes several things and closes on a click outside it or Esc. The values are the agent's: read when the pill is made,
// after each change (and again a moment later: what the agent shows lags), and when lines arrive (at most once per
// READ_EVERY). An agent that declares nothing draws nothing.
//
// What an option looks like is declared, never named here: its `tone` (`strong`, `max`) colors the word in the pill and the
// label in the list (`warn` colors only its icon: an alert), `description` is the line under the label, `icon` or `level`
// (dots out of the highest level of the control) goes before it. A toggle's `mark` is its sign in the pill while it is on,
// and its `icon` the one beside its switch.
//
// Cost: one pill per conversation on screen; the card is drawn only while open, and its outside-click listener on the
// document lives only while it is open. No timer while nothing asked for one, and a timer that fires out of sight only marks
// the pill stale (the pointer over it, or the next line in sight, reads again). Every timer and listener goes with `dispose`.
import type { PairControl, PairControlResult, PairControls } from './pair.ts'
import { CONTROLS_TEXT as T } from './texts.ts'
import { glyph, type GlyphName } from './glyphs.ts'

/** The least time between two reads moved by new lines, and the late read after a change (the agent's own screen lags). */
export const READ_EVERY = 2000
export const READ_LATE = 1500

export interface ControlsClock {
  now(): number
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

/** Where the card listens, while open, for a click outside it and for Esc (the page's document; the tests' own). */
export interface ControlsDocument {
  addEventListener(type: 'pointerdown' | 'keydown', fn: (ev: Event) => void, capture: boolean): void
  removeEventListener(type: 'pointerdown' | 'keydown', fn: (ev: Event) => void, capture: boolean): void
}

export interface ControlsStripDeps {
  controls: PairControls
  /** Where the box says a refusal (its error line); undefined clears it. */
  alert(text: string | undefined): void
  /** The pill is on screen now (a hidden pane reads nothing by itself). */
  visible(): boolean
  /** A question of the agent waits on screen: the card opening upward would cover its buttons, so it stays closed. */
  asking?(): boolean
  /** Time and timers (the tests' own). */
  clock?: ControlsClock
  doc?: ControlsDocument
}

export interface ControlsStripSnapshot {
  hidden: boolean
  stale: boolean
  open: boolean
  /** The pill's words, as read. */
  pill: string
  /** The controls applying now. */
  busy: string[]
  /** The refusal at the card's foot ('' when none). */
  refusal: string
}

export interface ControlsStrip {
  readonly element: HTMLElement
  /** Reads the settings now. */
  read(): Promise<void>
  /** Lines arrived in the conversation: a read, at most once per READ_EVERY. */
  linesArrived(): void
  /** Closes the card (a question arrived), whatever the answer of the control was. */
  closeCard(): void
  dispose(): void
  snapshot(): ControlsStripSnapshot
}

const realClock: ControlsClock = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: h => { clearTimeout(h as ReturnType<typeof setTimeout>) },
}

/** One word of the pill: its text and, when the value weighs, its tone. */
export interface PillPart { id: string; text: string; tone?: 'strong' | 'max' }

/**
 * The pill's words, in the declared order: the first choice reads as the agent names it (`display`, the option's label: a
 * name, "Opus 5.5"), the next ones in lower case ("alto", "automático"); a value not known reads as the control's name with a
 * dash ("Modo —"). A toggle shows only while on, by its `mark` (else its label in lower case).
 */
export function pillParts(controls: readonly PairControl[]): PillPart[] {
  const out: PillPart[] = []
  let first = true
  for (const c of controls) {
    if (c.kind === 'toggle') {
      if (c.value === true) out.push({ id: c.id, text: c.mark ?? c.label.toLowerCase() })
      continue
    }
    const option = typeof c.value === 'string' ? c.options?.find(o => o.value === c.value) : undefined
    const known = typeof c.value === 'string' && c.value !== ''
    const named = known ? c.display ?? option?.label ?? (c.value as string) : undefined
    out.push({
      id: c.id,
      text: named === undefined ? T.unknown(c.label) : first ? named : named.toLowerCase(),
      ...(option?.tone && option.tone !== 'warn' ? { tone: option.tone } : {}),
    })
    first = false
  }
  return out
}

/** The pill's whole line ("Opus 5.5 · alto · automático"), as a screen reader and the snapshot read it. */
export const pillText = (controls: readonly PairControl[]): string => pillParts(controls).map(p => p.text).join(' · ')

/** The words of a change that did not hold; undefined when it did, and when it waits on a question (the question itself is there). */
export function refusalOf(c: Pick<PairControl, 'label'>, r: PairControlResult): string | undefined {
  return r.state === 'applied' || r.state === 'asks' ? undefined : T.failed(c.label, r.state, r.reason)
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const btn = (className: string, text?: string): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  return b
}
const toneClass = (tone: 'strong' | 'max' | 'warn' | undefined): string => (tone ? ` tone-${tone}` : '')

/** Numbers the strips of this window: the ids that tie a tab to its panel are unique across panes. */
let strips = 0

/** The value a tab says under its name: the option's own label (short), else how the agent names it; a dash when not known. */
function tabValue(c: PairControl): string {
  if (typeof c.value !== 'string' || c.value === '') return '—'
  return c.options?.find(o => o.value === c.value)?.label ?? c.display ?? c.value
}

export function createControlsStrip(deps: ControlsStripDeps): ControlsStrip {
  const clock = deps.clock ?? realClock
  const doc: ControlsDocument = deps.doc ?? document
  const element = el('div', 'ch-ctls')
  element.hidden = true
  const pill = btn('ch-ctl-pill')
  pill.setAttribute('aria-haspopup', 'dialog')
  pill.setAttribute('aria-expanded', 'false')
  const card = el('div', 'ch-ctl-card')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', T.strip)
  card.hidden = true
  element.append(pill, card)
  let controls: PairControl[] = []
  const busy = new Set<string>()
  let open = false
  let refusal = ''
  let disposed = false
  let stale = false
  let lastRead = -Infinity
  /** Reads are numbered: only the newest asked paints (an older answer arriving late is dropped). */
  let asked = 0
  let linesTimer: unknown
  let lateTimer: unknown
  let pillSig = ''
  let cardSig = ''
  const uid = `ch-ctl-${++strips}`
  /** The tab open now, or last: the card opens on it again. */
  let tab: string | undefined
  /** The panels drawn, by control: a redraw keeps where each list was scrolled to. */
  let panels = new Map<string, HTMLElement>()
  const choices = (): PairControl[] => controls.filter(c => c.kind === 'choice')
  const openTab = (): string | undefined => { const all = choices(); return (all.find(c => c.id === tab) ?? all[0])?.id }
  /** The card's buttons by `<control>:<value>` (a toggle: its id), drawn again with the card: the focus follows them. */
  let keyed = new Map<string, HTMLButtonElement>()
  let keyOf = new Map<HTMLElement, string>()
  /** The last choice came from a pointer: a focus put back by script then draws no keyboard ring. */
  let pointerPick = false
  const refocus = (b: HTMLElement | undefined): void => { (b as { focus(o?: unknown): void } | undefined)?.focus({ focusVisible: !pointerPick }) }

  const paint = (): void => {
    element.hidden = controls.length === 0
    if (element.hidden && open) close(false)
    const parts = pillParts(controls)
    const nextPill = JSON.stringify([parts, busy.size > 0])
    if (nextPill !== pillSig) {
      pillSig = nextPill
      const kids: Array<Node | string> = []
      parts.forEach((p, i) => {
        if (i > 0) kids.push(el('span', 'ch-ctl-sep', '·'))
        kids.push(el('span', `ch-ctl-w${toneClass(p.tone)}`, p.text))
      })
      kids.push(el('span', 'ch-ctl-caret', '▾'))
      pill.replaceChildren(...kids)
      const text = pillText(controls)
      pill.title = busy.size > 0 ? T.busy : T.tip(text)
      pill.setAttribute('aria-label', `${T.strip}: ${text}`)
      pill.classList.toggle('busy', busy.size > 0)
    }
    pill.classList.toggle('open', open)
    pill.setAttribute('aria-expanded', String(open))
    card.hidden = !open
    if (!open) { if (cardSig !== '') { cardSig = ''; card.replaceChildren() } return }
    const nextCard = JSON.stringify([controls, [...busy], refusal, openTab()])
    if (nextCard === cardSig) return
    cardSig = nextCard
    // The focus inside the card stays on the same option across a redraw.
    const had = keyOf.get(document.activeElement as HTMLElement)
    const scrolled = [...panels].map(([id, p]) => [id, p.scrollTop] as const)
    keyed = new Map()
    panels = new Map()
    card.replaceChildren(...cardBody())
    for (const [id, top] of scrolled) { const p = panels.get(id); if (p && top) p.scrollTop = top }
    keyOf = new Map([...keyed].map(([k, b]) => [b, k]))
    if (had !== undefined) refocus(keyed.get(had))
  }

  const cardBody = (): HTMLElement[] => {
    const out: HTMLElement[] = []
    const all = choices()
    const current = openTab()
    const tabbed = all.length > 1
    if (tabbed) out.push(tabBar(all, current!))
    if (all.length > 0) {
      const stack = el('div', 'ch-ctl-panels')
      for (const c of all) {
        const panel = el('div', `ch-ctl-panel${c.id === current ? '' : ' off'}`)
        if (tabbed) {
          panel.id = `${uid}-panel-${c.id}`
          panel.setAttribute('role', 'tabpanel')
          panel.setAttribute('aria-labelledby', `${uid}-tab-${c.id}`)
        }
        panel.dataset.panel = c.id
        panel.append(optionList(c))
        panels.set(c.id, panel)
        stack.append(panel)
      }
      out.push(stack)
    }
    if (refusal) {
      const err = el('div', 'ch-ctl-err', refusal)
      err.setAttribute('role', 'alert')
      out.push(err)
    }
    const toggles = controls.filter(c => c.kind === 'toggle')
    if (toggles.length > 0) {
      const foot = el('div', 'ch-ctl-foot')
      for (const c of toggles) foot.append(toggleRow(c, busy.has(c.id)))
      out.push(foot)
    }
    return out
  }

  /** One tab per choice, one Tab stop among them: the arrows, Home and End open the next one and take the focus there. */
  const tabBar = (all: PairControl[], current: string): HTMLElement => {
    const bar = el('div', 'ch-ctl-tabs')
    bar.setAttribute('role', 'tablist')
    bar.setAttribute('aria-label', T.strip)
    all.forEach((c, i) => {
      const on = c.id === current
      const b = btn('ch-ctl-tab')
      b.id = `${uid}-tab-${c.id}`
      b.setAttribute('role', 'tab')
      b.setAttribute('aria-selected', String(on))
      b.setAttribute('aria-controls', `${uid}-panel-${c.id}`)
      b.setAttribute('tabindex', on ? '0' : '-1')
      b.dataset.tab = c.id
      const value = tabValue(c)
      b.title = `${c.label}: ${value}`
      b.append(el('span', 'ch-ctl-tab-name', c.label), el('span', 'ch-ctl-tab-now', value))
      keyed.set(`tab:${c.id}`, b)
      b.addEventListener('click', ev => { pointerPick = (ev as MouseEvent).detail > 0; showTab(c.id) })
      b.addEventListener('keydown', ev => {
        const k = ev as KeyboardEvent
        const to = k.key === 'ArrowRight' ? (i + 1) % all.length : k.key === 'ArrowLeft' ? (i + all.length - 1) % all.length
          : k.key === 'Home' ? 0 : k.key === 'End' ? all.length - 1 : undefined
        if (to === undefined) return
        k.preventDefault()
        k.stopPropagation()
        pointerPick = false
        showTab(all[to]!.id)
      })
      bar.append(b)
    })
    return bar
  }

  const showTab = (id: string): void => {
    tab = id
    paint()
    refocus(keyed.get(`tab:${id}`))
  }

  const optionList = (c: PairControl): HTMLElement => {
    const working = busy.has(c.id)
    const options = c.options ?? []
    const levels = Math.max(0, ...options.map(o => o.level ?? 0))
    const icons = options.some(o => o.icon)
    const group = el('div', `ch-ctl-list${levels ? ' lead-meter' : icons ? ' lead-icon' : ''}`)
    group.setAttribute('role', 'radiogroup')
    group.setAttribute('aria-label', c.label)
    group.dataset.control = c.id
    if (working) { group.classList.add('busy'); group.setAttribute('aria-busy', 'true'); group.title = T.busy }
    for (const o of options) {
      const on = o.value === c.value
      const b = btn(`ch-ctl-row${on ? ' on' : ''}${toneClass(o.tone)}`)
      b.setAttribute('role', 'radio')
      b.setAttribute('aria-checked', String(on))
      b.dataset.control = c.id
      b.dataset.value = o.value
      keyed.set(`${c.id}:${o.value}`, b)
      b.disabled = working
      if (levels || icons) {
        const lead = el('span', 'ch-ctl-lead')
        lead.setAttribute('aria-hidden', 'true')
        if (levels) for (let n = 1; n <= levels; n++) lead.append(el('span', `ch-ctl-dot${n <= (o.level ?? 0) ? ' on' : ''}`))
        else if (o.icon) lead.append(glyph(o.icon as GlyphName))
        b.append(lead)
      }
      const text = el('span', 'ch-ctl-text')
      text.append(el('span', 'ch-ctl-lab', o.label))
      if (o.description) text.append(el('span', 'ch-ctl-desc', o.description))
      b.append(text, el('span', 'ch-ctl-k', on ? '✓' : ''))
      b.addEventListener('click', ev => { if (!on) { pointerPick = (ev as MouseEvent).detail > 0; void set(c, o.value, `${c.id}:${o.value}`) } })
      group.append(b)
    }
    return group
  }

  const toggleRow = (c: PairControl, working: boolean): HTMLButtonElement => {
    const on = c.value === true
    const b = btn('ch-ctl-tog')
    b.setAttribute('role', 'switch')
    b.setAttribute('aria-checked', String(on))
    b.dataset.control = c.id
    keyed.set(c.id, b)
    b.title = working ? T.busy : T.toggleTip(c.label, on)
    if (working) { b.classList.add('busy'); b.setAttribute('aria-busy', 'true'); b.disabled = true }
    const name = el('span', 'ch-ctl-tog-name')
    if (c.icon) name.append(glyph(c.icon as GlyphName))
    name.append(el('span', 'ch-ctl-lab', !c.icon && c.mark ? `${c.mark} ${c.label}` : c.label))
    b.append(name, el('span', `ch-ctl-sw${on ? ' on' : ''}`))
    b.addEventListener('click', ev => { pointerPick = (ev as MouseEvent).detail > 0; void set(c, !on, c.id) })
    return b
  }

  const outside = (ev: Event): void => { if (!element.contains(ev.target as Node)) close(false) }
  const show = (): void => {
    if (open || disposed || controls.length === 0 || deps.asking?.()) return
    open = true
    doc.addEventListener('pointerdown', outside, true)
    doc.addEventListener('keydown', onKey, true)
    paint()
    fitCard()
    // The focus goes into the card: on the current value of the open tab (else its first button), for Tab and Esc.
    const first = openTab()
    const buttons = [...keyed.values()].filter(b => !b.disabled && b.dataset.control === first)
    ;(buttons.find(b => b.getAttribute('aria-checked') === 'true') ?? buttons[0])?.focus()
    if (stale) void read()
  }
  /** The card never grows past the pane's top (the pane clips): in a short pane its lists scroll. */
  const fitCard = (): void => {
    const pane = element.closest('.ch-pane')
    if (!pane) return
    const room = pill.getBoundingClientRect().top - pane.getBoundingClientRect().top - 10
    if (room > 0) card.style.maxHeight = `${Math.round(room)}px`
  }
  /** Closes the card; `focusPill` gives the focus back to the pill (Esc), a click outside leaves it where it went. */
  const close = (focusPill: boolean): void => {
    if (!open) return
    open = false
    refusal = ''
    doc.removeEventListener('pointerdown', outside, true)
    doc.removeEventListener('keydown', onKey, true)
    paint()
    if (focusPill) pill.focus()
  }
  pill.addEventListener('click', ev => { (ev as Event).stopPropagation?.(); if (open) close(false); else show() })
  /** Esc is heard on the document while the card is open: a disabled button (applying) loses the focus, so the pill's own element would miss it. */
  const onKey = (ev: Event): void => {
    const k = ev as KeyboardEvent
    if (k.key !== 'Escape' || !open) return
    k.preventDefault()
    k.stopPropagation()
    close(true)
  }

  const set = async (c: PairControl, value: string | boolean, key: string): Promise<void> => {
    if (busy.has(c.id)) return
    busy.add(c.id)
    refusal = ''
    deps.alert(undefined)
    paint()
    let r: PairControlResult
    try { r = await deps.controls.set(c.id, value) } catch (e) { r = { state: 'failed', ...(e instanceof Error && e.message ? { reason: e.message } : {}) } }
    if (disposed) return
    busy.delete(c.id)
    settled(c, value, r)
    // The clicked button was disabled while it applied and lost the focus: it comes back so the keyboard goes on.
    if (open) {
      const a = document.activeElement
      // With another tab opened meanwhile the option is out of sight: the focus stays where the person took it.
      if (!a || a === document.body || element.contains(a)) { const b = keyed.get(key); if (b && !b.disabled && c.id === openTab()) refocus(b) }
    }
    readNowAndLater()
  }
  /** What came of a change: only a proven one takes the new value; one that waits on a question gives the question the room. */
  const settled = (c: PairControl, value: string | boolean | undefined, r: PairControlResult): void => {
    const said = refusalOf(c, r)
    // One place for a refusal: the card while it is open, else the box's error line.
    if (said) { refusal = said; if (!open) deps.alert(said) }
    else if (r.state === 'applied' && value !== undefined) controls = controls.map(x => (x.id === c.id ? { ...withoutDisplay(x), value } : x))
    if (r.state === 'asks') close(false)
    paint()
  }
  const readNowAndLater = (): void => {
    void read()
    if (lateTimer !== undefined) clock.clear(lateTimer)
    lateTimer = clock.set(() => { lateTimer = undefined; if (!disposed) readIfSeen() }, READ_LATE)
  }
  // The end of a change that waited on a question: the value comes from the agent's own read.
  const changes = deps.controls.onChange?.(change => {
    const c = controls.find(x => x.id === change.id)
    if (disposed || !c || busy.has(c.id)) return
    settled(c, undefined, change)
    readNowAndLater()
  })
  const read = async (): Promise<void> => {
    if (disposed) return
    const n = ++asked
    lastRead = clock.now()
    stale = false
    let next: PairControl[]
    try { next = await deps.controls.read() } catch { return /* the next line or gesture reads again */ }
    if (disposed || n !== asked) return
    controls = next
    paint()
  }
  const others = deps.controls.onDidChange?.(() => { void read() })
  /** Out of sight a read waits: the pill is marked stale and the pointer over it, or a line in sight, reads. */
  const readIfSeen = (): void => { if (deps.visible()) void read(); else stale = true }
  const linesArrived = (): void => {
    // The visibility (a layout read) is asked only when a read would go: at most once per READ_EVERY, whatever the burst.
    if (disposed || linesTimer !== undefined) return
    const wait = lastRead + READ_EVERY - clock.now()
    if (wait <= 0) { readIfSeen(); return }
    linesTimer = clock.set(() => { linesTimer = undefined; if (!disposed) readIfSeen() }, wait)
  }
  element.addEventListener('pointerenter', () => { if (stale && !disposed) void read() })

  return {
    element,
    read,
    linesArrived,
    closeCard: () => close(false),
    dispose: () => {
      if (open) { doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('keydown', onKey, true) }
      open = false
      disposed = true
      changes?.dispose()
      others?.dispose()
      if (linesTimer !== undefined) clock.clear(linesTimer)
      if (lateTimer !== undefined) clock.clear(lateTimer)
      linesTimer = lateTimer = undefined
    },
    snapshot: () => ({ hidden: element.hidden, stale, open, pill: pillText(controls), busy: [...busy], refusal }),
  }
}

/** A control without its `display` key (a value set here reads by its option's label until the agent's own read comes). */
function withoutDisplay(c: PairControl): PairControl {
  const { display: _gone, ...rest } = c
  return rest
}
