// The frame on the screen while an agent holds the turn of the cursor (main.ts draws it, frame.ts owns the windows). Pure:
// when it shows and hides, what it says, the page it loads, the signals that page gives, and the one clock of the app that
// takes it down (FrameDriver, with its timer and its windows injected). The daemon has no timer: a turn lapses at its `until`
// and nobody says so, so the app hides the frame then. Times in a ComputerState are the daemon's clock; the app corrects them
// by the snapshot's `now` against the moment it got the snapshot.
import type { ComputerState } from './control.ts'

/** While a ComputerBatch holds the turn (`until` null) the app asks the daemon again this often (a batch that died with its daemon). */
export const BATCH_RECHECK_MS = 30_000

export const frameText = (name: string): string => `${name} está usando o computador`
export const FRAME_STOP = 'Parar'
export const frameStopTip = (shortcut: string | null): string => (shortcut ? `Para só este agente (todos: ${shortcut})` : 'Para só este agente')

/** What the frame shows now: nothing, or the agent that holds the turn and when (app clock) it lapses (null: a batch holds it). */
export type FrameView = { show: false } | { show: true; slotId: string; name: string; hideAt: number | null }

/** The frame for a snapshot taken by the daemon at `state.now` and received by the app at `receivedAt`, seen at `now`. */
export function frameView(state: ComputerState | null, receivedAt: number, now: number): FrameView {
  if (!state || state.control !== 'agent' || !state.turn) return { show: false }
  const t = state.turn
  if (t.until === null) return { show: true, slotId: t.slotId, name: t.name, hideAt: null }
  const hideAt = t.until + (receivedAt - state.now)
  return hideAt > now ? { show: true, slotId: t.slotId, name: t.name, hideAt } : { show: false }
}

/** How long until the app looks again: at the lapse, or the batch recheck; undefined while nothing shows. */
export function nextWake(view: FrameView, now: number): number | undefined {
  if (!view.show) return undefined
  return view.hideAt === null ? BATCH_RECHECK_MS : Math.max(0, view.hideAt - now)
}

export interface FrameDriverDeps {
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  /** Show (or rename) the frame on every screen. */
  show(name: string): void
  hide(): void
  /** Ask the daemon for its state again (the batch recheck). */
  refresh(): void
}

/** The frame's life in the app: one state, one timer for every agent. */
export class FrameDriver {
  private readonly d: FrameDriverDeps
  private state: ComputerState | null = null
  private receivedAt = 0
  private timer: unknown
  private shown: string | undefined
  private shownId: string | undefined

  constructor(deps: FrameDriverDeps) { this.d = deps }

  /** A snapshot of the daemon (null: none, or the app lost the daemon). */
  update(state: ComputerState | null): void {
    this.state = state
    this.receivedAt = this.d.now()
    this.apply()
  }

  /** What shows now (the name), or undefined. */
  showing(): string | undefined { return this.shown }

  /** The slot of the agent the frame shows now, or undefined. */
  shownSlot(): string | undefined { return this.shownId }

  dispose(): void {
    this.stopTimer()
    this.state = null
    this.shownId = undefined
    if (this.shown !== undefined) { this.shown = undefined; this.d.hide() }
  }

  private apply(): void {
    this.stopTimer()
    const now = this.d.now()
    const v = frameView(this.state, this.receivedAt, now)
    if (v.show) {
      this.shownId = v.slotId
      if (this.shown !== v.name) { this.shown = v.name; this.d.show(v.name) }
    } else if (this.shown !== undefined) {
      this.shown = undefined
      this.shownId = undefined
      this.d.hide()
    }
    const wake = nextWake(v, now)
    if (wake === undefined) return
    const batch = v.show && v.hideAt === null
    this.timer = this.d.setTimer(() => {
      this.timer = undefined
      if (batch) this.d.refresh()
      this.apply()
    }, wake)
  }

  private stopTimer(): void {
    if (this.timer === undefined) return
    this.d.clearTimer(this.timer)
    this.timer = undefined
  }
}

// ---- the global shortcut ----

/** Electron accelerators, in order of preference: the first one the system lets the app register stays. */
export const SHORTCUT_CANDIDATES: readonly string[] = ['Control+Alt+Escape', 'Control+Alt+Shift+Escape']

/** The first candidate `register` accepts, or null when the system refuses them all. */
export function pickShortcut(candidates: readonly string[], register: (accelerator: string) => boolean): string | null {
  for (const c of candidates) {
    let ok = false
    try { ok = register(c) } catch { ok = false }
    if (ok) return c
  }
  return null
}

/** An accelerator as the person reads it: 'Control+Alt+Escape' → 'Ctrl+Alt+Esc'. */
export function shortcutLabel(accelerator: string): string {
  const words: Record<string, string> = { Control: 'Ctrl', CommandOrControl: 'Ctrl', Escape: 'Esc' }
  return accelerator.split('+').map(k => words[k] ?? k).join('+')
}

// ---- the frame's page ----

/** What the frame's page tells main through its title (the page has no preload): hover/leave of the button, a click. */
export type FrameSignal = 'hover' | 'leave' | 'stop'

/** The page sets its title to `<signal>:<n>`, n growing so that every signal is a change. */
export function frameSignal(title: string): FrameSignal | undefined {
  const m = /^(hover|leave|stop):\d+$/.exec(title)
  return m ? m[1] as FrameSignal : undefined
}

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/** The script line that renames the frame in place (main runs it in the page). */
export const renameScript = (name: string): string => `document.getElementById('who').textContent = ${JSON.stringify(frameText(name))}`

/**
 * The frame's page: a thin border along the screen's edges and, at the top centre, the sentence and the button. The window
 * lets every click through (main), except while the pointer is over the button, which the page signals by its title.
 */
export function frameHtml(name: string, shortcut: string | null): string {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>idle:0</title>
<style>
html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; user-select: none; }
.edge { position: fixed; inset: 0; border: 3px solid rgba(245, 158, 11, .92); border-radius: 2px; pointer-events: none; box-sizing: border-box; }
.bar { position: fixed; top: 6px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 10px;
  padding: 5px 6px 5px 12px; border-radius: 8px; background: rgba(24, 24, 27, .9); color: #fff;
  font: 13px "Segoe UI", system-ui, sans-serif; box-shadow: 0 2px 10px rgba(0, 0, 0, .35); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; }
button { height: 24px; padding: 0 12px; border: 0; border-radius: 5px; background: #dc2626; color: #fff; font: 600 12.5px "Segoe UI", system-ui, sans-serif; cursor: pointer; }
button:hover { background: #b91c1c; }
</style></head><body>
<div class="edge"></div>
<div class="bar"><span class="dot"></span><span id="who">${escapeHtml(frameText(name))}</span><button id="stop" type="button" title="${escapeHtml(frameStopTip(shortcut))}">${FRAME_STOP}</button></div>
<script>
let n = 0
const say = s => { n += 1; document.title = s + ':' + n }
const b = document.getElementById('stop')
b.addEventListener('mouseenter', () => say('hover'))
b.addEventListener('mouseleave', () => say('leave'))
b.addEventListener('click', () => say('stop'))
</script></body></html>`
}
