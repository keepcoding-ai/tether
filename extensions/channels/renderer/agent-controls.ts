// The agent's settings by the box (a conversation of two whose source has `controls`: the Direto): a row of small chips on the
// line of the keys under the box, one per setting the agent declares (model, effort, mode, fast mode). A choice opens the app's
// menu with its options (the current one checked); a toggle flips on click. The values are the agent's: read when the strip is
// made, after each change (and again a moment later: what the agent shows lags), and when lines arrive (at most once per
// READ_EVERY). An agent that declares nothing draws nothing.
//
// Cost: one strip per conversation on screen; no timer while nothing asked for one, and a timer that fires out of sight only
// marks the strip stale (the pointer over it, or the next line in sight, reads again). Every timer goes with `dispose`.
import type { ContextMenuEntry, ContextMenuSurface } from '../../../app/renderer/ext-api.ts'
import type { PairControl, PairControlResult, PairControls } from './pair.ts'
import { CONTROLS_TEXT as T } from './texts.ts'

/** The least time between two reads moved by new lines, and the late read after a change (the agent's own screen lags). */
export const READ_EVERY = 2000
export const READ_LATE = 1500

/** The id of an option's row in the menu (dynamic: it names a setting and a value, and takes no mark). */
export const CONTROL_ROW = 'channels.agent-control'

/** A setting's menu: a plain list of its values (no marks, no pins), opened upward from the chip so the strip stays in sight. */
export const CONTROL_MENU: ContextMenuSurface = { menu: 'agent-control', plain: true, above: true }

export interface ControlsClock {
  now(): number
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export interface ControlsStripDeps {
  controls: PairControls
  /** The app's menu at page coordinates, `opener` gets the focus back; `surface` is CONTROL_MENU (`y`: the chip's top edge). */
  menu(x: number, y: number, rows: ContextMenuEntry[], opener: HTMLElement, surface: ContextMenuSurface): void
  /** Where the box says a refusal (its error line); undefined clears it. */
  alert(text: string | undefined): void
  /** The strip is on screen now (a hidden pane reads nothing by itself). */
  visible(): boolean
  /** Time and timers (the tests' own). */
  clock?: ControlsClock
}

export interface ControlsStripSnapshot {
  hidden: boolean
  stale: boolean
  chips: Array<{ id: string; text: string; busy: boolean; off: boolean; title: string }>
}

export interface ControlsStrip {
  readonly element: HTMLElement
  /** Reads the settings now. */
  read(): Promise<void>
  /** Lines arrived in the conversation: a read, at most once per READ_EVERY. */
  linesArrived(): void
  dispose(): void
  snapshot(): ControlsStripSnapshot
}

const realClock: ControlsClock = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: h => { clearTimeout(h as ReturnType<typeof setTimeout>) },
}

/** What a chip reads: a choice's value (`display`, the option's label, the value) or its name with a dash; a toggle's name. */
export function chipText(c: PairControl): string {
  if (c.kind === 'toggle') return c.label
  if (c.value === undefined || c.value === '' || typeof c.value !== 'string') return c.display ?? T.unknown(c.label)
  return c.display ?? c.options?.find(o => o.value === c.value)?.label ?? c.value
}

/** The tooltip of a chip. */
export function chipTitle(c: PairControl): string {
  if (c.kind === 'toggle') return T.toggleTip(c.label, c.value === true)
  const text = chipText(c)
  return text === T.unknown(c.label) ? c.label : T.tip(c.label, text)
}

/** The words of a change that did not hold; undefined when it did. */
export function refusalOf(c: Pick<PairControl, 'label'>, r: PairControlResult): string | undefined {
  return r.state === 'applied' ? undefined : T.failed(c.label, r.state, r.reason)
}

/** The rows of a choice's menu: one per option, the current one checked. */
export function choiceRows(c: PairControl, pick: (value: string) => void): ContextMenuEntry[] {
  return (c.options ?? []).map(o => ({
    id: `${CONTROL_ROW}:${c.id}:${o.value}`, icon: '', label: o.label, radio: true, checked: o.value === c.value, dynamic: true,
    run: () => pick(o.value),
  }))
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

export function createControlsStrip(deps: ControlsStripDeps): ControlsStrip {
  const clock = deps.clock ?? realClock
  const element = el('div', 'ch-ctls')
  element.setAttribute('role', 'group')
  element.setAttribute('aria-label', T.strip)
  element.hidden = true
  let controls: PairControl[] = []
  const busy = new Set<string>()
  let disposed = false
  let stale = false
  let lastRead = -Infinity
  /** Reads are numbered: only the newest asked paints (an older answer arriving late is dropped). */
  let asked = 0
  let linesTimer: unknown
  let lateTimer: unknown
  let sig = ''

  const paint = (): void => {
    const next = JSON.stringify([controls, [...busy]])
    if (next === sig) return
    sig = next
    element.hidden = controls.length === 0
    element.replaceChildren(...controls.map(chip))
  }
  const chip = (c: PairControl): HTMLButtonElement => {
    const b = el('button', 'ch-ctl', chipText(c))
    b.type = 'button'
    b.dataset.control = c.id
    const working = busy.has(c.id)
    b.title = working ? T.busy : chipTitle(c)
    if (c.kind === 'toggle') {
      b.setAttribute('aria-pressed', String(c.value === true))
      b.classList.toggle('off', c.value !== true)
    } else b.setAttribute('aria-haspopup', 'menu')
    if (working) { b.classList.add('busy'); b.setAttribute('aria-busy', 'true'); b.disabled = true }
    b.addEventListener('click', ev => { (ev as Event).stopPropagation?.(); pressed(c.id, b) })
    return b
  }
  const pressed = (id: string, b: HTMLButtonElement): void => {
    const c = controls.find(x => x.id === id)
    if (!c || busy.has(id)) return
    if (c.kind === 'toggle') { void set(c, c.value !== true); return }
    const r = b.getBoundingClientRect()
    deps.menu(r.left, r.top, choiceRows(c, v => { if (v !== c.value) void set(c, v) }), b, CONTROL_MENU)
    if (stale) void read()
  }
  const set = async (c: PairControl, value: string | boolean): Promise<void> => {
    busy.add(c.id)
    deps.alert(undefined)
    paint()
    let r: PairControlResult
    try { r = await deps.controls.set(c.id, value) } catch (e) { r = { state: 'failed', ...(e instanceof Error && e.message ? { reason: e.message } : {}) } }
    if (disposed) return
    busy.delete(c.id)
    const refusal = refusalOf(c, r)
    if (refusal) deps.alert(refusal)
    else controls = controls.map(x => (x.id === c.id ? { ...withoutDisplay(x), value } : x))
    paint()
    void read()
    if (lateTimer !== undefined) clock.clear(lateTimer)
    lateTimer = clock.set(() => { lateTimer = undefined; if (!disposed) readIfSeen() }, READ_LATE)
  }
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
  /** Out of sight a read waits: the strip is marked stale and the pointer over it, or a line in sight, reads. */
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
    dispose: () => {
      disposed = true
      if (linesTimer !== undefined) clock.clear(linesTimer)
      if (lateTimer !== undefined) clock.clear(lateTimer)
      linesTimer = lateTimer = undefined
    },
    snapshot: () => ({
      hidden: element.hidden,
      stale,
      chips: controls.map(c => ({ id: c.id, text: chipText(c), busy: busy.has(c.id), off: c.kind === 'toggle' && c.value !== true, title: busy.has(c.id) ? T.busy : chipTitle(c) })),
    }),
  }
}

/** A control without its `display` key (a value set here reads by its option's label until the agent's own read comes). */
function withoutDisplay(c: PairControl): PairControl {
  const { display: _gone, ...rest } = c
  return rest
}
