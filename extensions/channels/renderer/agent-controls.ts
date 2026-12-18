// The agent's settings by the box (a conversation of two whose source has `controls`: the Direto): one discreet pill that sums
// them up in a line ("Opus 5.5 · alto · automático · ⚡") and, on a click, a card anchored to it, opening upward, with every
// setting the agent declares, in the declared order. A choice with few short options is a segmented row, any other a list
// with ✓ on the current one (`layoutOf`); a toggle is a row with a switch. The card stays open while the person changes
// several things and closes on a click outside it or Esc. The values are the agent's: read when the pill is made, after each
// change (and again a moment later: what the agent shows lags), and when lines arrive (at most once per READ_EVERY). An
// agent that declares nothing draws nothing.
//
// Colors are declared, never named here: an option's `tone` (`strong`, `max`) colors the word in the pill and the current
// segment in the card; a toggle's `mark` is its sign in the pill while it is on.
//
// Cost: one pill per conversation on screen; the card is drawn only while open, and its outside-click listener on the
// document lives only while it is open. No timer while nothing asked for one, and a timer that fires out of sight only marks
// the pill stale (the pointer over it, or the next line in sight, reads again). Every timer and listener goes with `dispose`.
import type { PairControl, PairControlResult, PairControls } from './pair.ts'
import { CONTROLS_TEXT as T } from './texts.ts'

/** The least time between two reads moved by new lines, and the late read after a change (the agent's own screen lags). */
export const READ_EVERY = 2000
export const READ_LATE = 1500

/**
 * A choice reads as a segmented row when it has at most SEGMENT_MAX options and every label has at most SEGMENT_LABEL_MAX
 * characters ("Muito alto" fits); else as a list of rows. A toggle is always a row with a switch.
 */
export const SEGMENT_MAX = 5
export const SEGMENT_LABEL_MAX = 10

export type ControlLayout = 'segmented' | 'list' | 'toggle'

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

/** How a choice is drawn in the card (see SEGMENT_MAX). */
export function layoutOf(c: PairControl): ControlLayout {
  if (c.kind === 'toggle') return 'toggle'
  const options = c.options ?? []
  return options.length <= SEGMENT_MAX && options.every(o => o.label.length <= SEGMENT_LABEL_MAX) ? 'segmented' : 'list'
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
      ...(option?.tone ? { tone: option.tone } : {}),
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
const toneClass = (tone: 'strong' | 'max' | undefined): string => (tone ? ` tone-${tone}` : '')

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
    const nextCard = JSON.stringify([controls, [...busy], refusal])
    if (nextCard === cardSig) return
    cardSig = nextCard
    // The focus inside the card stays on the same option across a redraw.
    const had = keyOf.get(document.activeElement as HTMLElement)
    keyed = new Map()
    card.replaceChildren(...cardBody())
    keyOf = new Map([...keyed].map(([k, b]) => [b, k]))
    if (had !== undefined) refocus(keyed.get(had))
  }

  const cardBody = (): HTMLElement[] => {
    const out: HTMLElement[] = []
    let prev: ControlLayout | undefined
    for (const c of controls) {
      const layout = layoutOf(c)
      if (prev !== undefined && !(prev === 'toggle' && layout === 'toggle')) out.push(el('div', 'ch-ctl-line'))
      prev = layout
      const working = busy.has(c.id)
      if (layout === 'toggle') { out.push(toggleRow(c, working)); continue }
      out.push(el('div', 'ch-ctl-h', c.label))
      const group = el('div', layout === 'segmented' ? 'ch-ctl-seg' : 'ch-ctl-list')
      group.setAttribute('role', 'radiogroup')
      group.setAttribute('aria-label', c.label)
      group.dataset.control = c.id
      if (working) { group.classList.add('busy'); group.setAttribute('aria-busy', 'true'); group.title = T.busy }
      for (const o of c.options ?? []) {
        const on = o.value === c.value
        const b = btn(layout === 'segmented' ? `ch-ctl-opt${on ? ' on' : ''}${toneClass(o.tone)}` : `ch-ctl-row${on ? ' on' : ''}`)
        b.setAttribute('role', 'radio')
        b.setAttribute('aria-checked', String(on))
        b.dataset.control = c.id
        b.dataset.value = o.value
        keyed.set(`${c.id}:${o.value}`, b)
        b.disabled = working
        if (layout === 'segmented') b.textContent = o.label
        else b.append(el('span', 'ch-ctl-lab', o.label), el('span', 'ch-ctl-k', on ? '✓' : ''))
        b.addEventListener('click', ev => { if (!on) { pointerPick = (ev as MouseEvent).detail > 0; void set(c, o.value, `${c.id}:${o.value}`) } })
        group.append(b)
      }
      out.push(group)
    }
    if (refusal) {
      const err = el('div', 'ch-ctl-err', refusal)
      err.setAttribute('role', 'alert')
      out.push(el('div', 'ch-ctl-line'), err)
    }
    return out
  }

  const toggleRow = (c: PairControl, working: boolean): HTMLButtonElement => {
    const on = c.value === true
    const b = btn('ch-ctl-row ch-ctl-tog')
    b.setAttribute('role', 'switch')
    b.setAttribute('aria-checked', String(on))
    b.dataset.control = c.id
    keyed.set(c.id, b)
    b.title = working ? T.busy : T.toggleTip(c.label, on)
    if (working) { b.classList.add('busy'); b.setAttribute('aria-busy', 'true'); b.disabled = true }
    b.append(el('span', 'ch-ctl-lab', c.mark ? `${c.mark} ${c.label}` : c.label), el('span', `ch-ctl-sw${on ? ' on' : ''}`))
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
    // The focus goes into the card: on the first setting's current value (else its first button), for Tab and Esc.
    const buttons = [...keyed.values()].filter(b => !b.disabled)
    ;(buttons.find(b => b.getAttribute('aria-checked') === 'true') ?? buttons[0])?.focus()
    if (stale) void read()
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
      if (!a || a === document.body || element.contains(a)) { const b = keyed.get(key); if (b && !b.disabled) refocus(b) }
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
