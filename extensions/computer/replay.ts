// The replay of one computer-use session, the detail of the pad "Computador" (pad.ts hands it to the mold's renderDetail):
// one screen at a time, a scrubber over the actions, "‹" / "›" and the arrow keys, the caption of the action under the screen
// (time, tool, duration, arguments, result or failure), "Exportar sessão", and the session's actions below, a click jumps.
// Rules in session-rules.ts (framesOf, stepForKey, scrollToShow), texts of an action in pad-rules.ts (entryView).
//
// What it costs (mind: a tela leve do tether): the session's log is read once, when the replay opens; ONE capture is asked at a
// time, the one on screen (the pad's cache answers a capture seen before); the action list is a fixed-height window
// (resource-pad-rules.ts windowOf) over the steps, so a session of thousands of actions holds a screenful of rows; the only
// layout read is the list's scrollTop inside its own scroll event, its height comes from the ResizeObserver's entry, and the
// rows redraw in one frame. The listeners on the pad's element (the keys) and the observer leave with dispose().
import { windowOf } from '../../app/renderer/resource-pad-rules.ts'
import type { JournalEntry, LogPage } from './journal.ts'
import { entryView } from './pad-rules.ts'
import { actionsText, clampStep, durationText, failuresText, frameName, framesOf, positionText, scrollToShow, stepForKey } from './session-rules.ts'

export const REPLAY_ROW = 24
const REPLAY_OVERSCAN = 4

export const REPLAY_LOADING = 'Carregando a sessão…'
export const REPLAY_EMPTY = 'Nenhuma ação registrada nesta sessão.'
export const REPLAY_NO_FRAME = 'Nenhuma captura da tela até esta ação.'
export const REPLAY_PREV = 'Ação anterior (←)'
export const REPLAY_NEXT = 'Próxima ação (→)'
export const REPLAY_EXPORT = 'Exportar sessão'
export const replayFailed = (message: string): string => `Não foi possível ler a sessão: ${message}`
/** Under the caption when the screen is an earlier action's: 'Tela da ação 3'. */
export const frameFromText = (step: number): string => `Tela da ação ${step + 1}`

export interface ReplayDeps {
  /** One page of the session's log from `offset` (most recent first, the daemon's `log` with `session`). */
  page(offset: number): Promise<LogPage>
  /** A capture of the session's agent already in the pad's cache. */
  cachedShot(name: string): string | undefined
  /** Asks one capture (deduplicated and cached by the pad). */
  askShot(name: string): Promise<string | undefined>
  /** The agent's name and the session's numbers, for the line on top. */
  summary: { agent: string; actions: number; failures: number; durationMs: number }
  /** "Exportar sessão" of this session. */
  exportSession(): void
  exporting: boolean
  /** Where the arrow keys are heard (the pad's element: the focus may be on the mold's "← voltar"). */
  keys: HTMLElement
}

export interface ReplayTestView {
  loading: boolean
  count: number
  step: number
  position: string
  frame: string
  frameLoaded: boolean
  tool: string
  text: string
  outcome: string
  from: string
  /** Action rows in the list's DOM. */
  listRows: number
  current: number
}

export interface ReplayHandle {
  setExporting(on: boolean): void
  testView(): ReplayTestView
  dispose(): void
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

const button = (className: string, text: string, label?: string): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  if (label) { b.title = label; b.setAttribute('aria-label', label) }
  return b
}

type ListRow = HTMLDivElement & { _step?: number }

export function openReplay(host: HTMLElement, deps: ReplayDeps): ReplayHandle {
  let entries: JournalEntry[] = []
  let frames = new Int32Array(0)
  let step = 0
  let loading = true
  let disposed = false
  let frame = 0
  let shownFrame: string | undefined

  // ── DOM ──
  const root = el('div', 'cu-replay')
  const sumLine = el('div', 'cu-rp-sum')
  const s = deps.summary
  sumLine.append(el('span', 'cu-rp-agent', s.agent), el('span', 'cu-rp-nums', `${actionsText(s.actions)} · ${durationText(s.durationMs)}`))
  if (s.failures > 0) sumLine.append(el('span', 'cu-fails', failuresText(s.failures)))
  const stage = el('div', 'cu-rp-stage')
  const img = el('img', 'cu-rp-frame')
  img.alt = 'Tela capturada nesta ação'
  img.hidden = true
  const noFrame = el('div', 'cu-rp-noframe', REPLAY_LOADING)
  stage.append(img, noFrame)
  const cap = el('div', 'cu-rp-cap')
  const capN = el('span', 'cu-rp-n')
  const capWhen = el('span', 'cu-when')
  const capTool = el('span', 'cu-tool')
  const capMs = el('span', 'cu-ms')
  const l1 = el('div', 'cu-l1')
  l1.append(capN, capWhen, capTool, capMs)
  const capArgs = el('div', 'cu-args')
  const capText = el('div', 'cu-text')
  const capFrom = el('div', 'cu-rp-from')
  cap.append(l1, capArgs, capText, capFrom)
  const ctl = el('div', 'cu-rp-ctl')
  const prev = button('rpad-btn cu-rp-prev', '‹', REPLAY_PREV)
  const scrub = el('input', 'cu-rp-scrub')
  scrub.type = 'range'
  scrub.min = '0'
  scrub.step = '1'
  scrub.setAttribute('aria-label', 'Linha do tempo da sessão')
  const next = button('rpad-btn cu-rp-next', '›', REPLAY_NEXT)
  const pos = el('span', 'cu-rp-pos')
  const exp = button('rpad-btn cu-rp-export', REPLAY_EXPORT)
  // Marked busy, never disabled: a disabled button drops the focus, and the keys (Esc, the arrows) with it. A click while
  // busy is ignored by the pad (exportSession).
  exp.setAttribute('aria-disabled', String(deps.exporting))
  ctl.append(prev, scrub, next, pos, exp)
  const list = el('div', 'cu-rp-list')
  list.setAttribute('role', 'list')
  list.setAttribute('aria-label', 'Ações da sessão')
  // Focusable: a click on a row keeps the focus inside the pad, where the arrow keys and Esc are heard.
  list.tabIndex = 0
  const spacer = el('div', 'cu-rp-spacer')
  list.append(spacer)
  root.append(sumLine, stage, cap, ctl, list)
  host.append(root)
  setEnabled()

  // ── The action list: a fixed-height window over the steps ──
  const mounted = new Map<number, ListRow>()
  let listTop = 0
  let listViewport = 0
  let spacerHeight = -1
  function renderList(): void {
    const h = entries.length * REPLAY_ROW
    if (h !== spacerHeight) { spacerHeight = h; spacer.style.height = `${h}px` }
    const span = windowOf(listTop, listViewport, REPLAY_ROW, entries.length, REPLAY_OVERSCAN)
    for (const [i, row] of mounted) if (i < span.start || i >= span.end) { row.remove(); mounted.delete(i) }
    const now = Date.now()
    for (let i = span.start; i < span.end; i++) {
      if (mounted.has(i)) continue
      const v = entryView(entries[i]!, now)
      const row = el('div', 'cu-rp-row') as ListRow
      row._step = i
      row.dataset.step = String(i)
      row.dataset.outcome = v.outcome
      row.setAttribute('role', 'listitem')
      row.style.transform = `translateY(${i * REPLAY_ROW}px)`
      if (i === step) row.setAttribute('aria-current', 'true')
      row.append(el('span', 'cu-rp-n', String(i + 1)), el('span', 'cu-when', v.when), el('span', 'cu-tool', v.tool), el('span', 'cu-text', v.text))
      if (v.shots.length) row.classList.add('has-shot')
      spacer.append(row)
      mounted.set(i, row)
    }
  }
  function schedule(): void {
    if (frame || disposed) return
    frame = requestAnimationFrame(() => { frame = 0; if (!disposed) renderList() })
  }
  const onScroll = (): void => { listTop = list.scrollTop; schedule() }
  list.addEventListener('scroll', onScroll, { passive: true })
  const resize = new ResizeObserver(es => {
    for (const e of es) {
      const h = e.contentRect.height
      if (h > 0 && h !== listViewport) { listViewport = h; schedule() }
    }
  })
  resize.observe(list)

  // ── A step ──
  function setEnabled(): void {
    const n = entries.length
    // Marked, never disabled: at an end the focused button would drop the focus, and the keys with it (go() clamps).
    prev.setAttribute('aria-disabled', String(loading || step <= 0))
    next.setAttribute('aria-disabled', String(loading || step >= n - 1))
    scrub.disabled = loading || n <= 1
  }
  function showFrame(): void {
    const name = frameName(entries, frames, step)
    const at = frames[step] ?? -1
    capFrom.textContent = name !== undefined && at !== step ? frameFromText(at) : ''
    if (name === shownFrame) return
    shownFrame = name
    if (name === undefined) {
      img.hidden = true
      img.removeAttribute('src')
      noFrame.textContent = REPLAY_NO_FRAME
      noFrame.hidden = false
      return
    }
    const url = deps.cachedShot(name)
    if (url) { img.src = url; img.hidden = false; noFrame.hidden = true; return }
    // The screen before stays (dimmed) until this one arrives: no blank between two steps.
    stage.classList.add('is-loading')
    void deps.askShot(name).then(u => {
      if (disposed || shownFrame !== name) return
      stage.classList.remove('is-loading')
      if (!u) { img.hidden = true; noFrame.textContent = REPLAY_NO_FRAME; noFrame.hidden = false; return }
      img.src = u
      img.hidden = false
      noFrame.hidden = true
    })
  }
  function go(to: number): void {
    if (loading || entries.length === 0) return
    const was = step
    step = clampStep(to, entries.length)
    const v = entryView(entries[step]!, Date.now())
    cap.dataset.outcome = v.outcome
    capN.textContent = `#${step + 1}`
    capWhen.textContent = v.when
    capTool.textContent = v.tool
    capMs.textContent = v.ms
    capArgs.textContent = v.args
    capText.textContent = v.text
    scrub.value = String(step)
    pos.textContent = positionText(step, entries.length)
    setEnabled()
    showFrame()
    mounted.get(was)?.removeAttribute('aria-current')
    mounted.get(step)?.setAttribute('aria-current', 'true')
    const top = scrollToShow(step, listTop, listViewport, REPLAY_ROW)
    if (top !== listTop) { listTop = top; list.scrollTop = top }
    schedule()
  }

  // ── Gestures ──
  prev.addEventListener('click', () => go(step - 1))
  next.addEventListener('click', () => go(step + 1))
  scrub.addEventListener('input', () => go(Number(scrub.value)))
  exp.addEventListener('click', () => deps.exportSession())
  list.addEventListener('click', e => {
    const row = (e.target as Element).closest('.cu-rp-row') as ListRow | null
    if (row?._step !== undefined) go(row._step)
  })
  const onKey = (e: KeyboardEvent): void => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return
    // The scrubber moves itself with the arrows (its `input` event lands here); a text field keeps its keys.
    const t = e.target as Element | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || (t as HTMLElement).isContentEditable)) return
    const to = stepForKey(e.key, step, entries.length)
    if (to === undefined || loading) return
    e.preventDefault()
    go(to)
  }
  deps.keys.addEventListener('keydown', onKey)

  // ── The session's log, read once ──
  void (async () => {
    const all: JournalEntry[] = []
    try {
      let offset: number | undefined = 0
      while (offset !== undefined && !disposed) {
        const p: LogPage = await deps.page(offset)
        all.push(...p.entries)
        offset = p.next
      }
    } catch (e) {
      if (disposed) return
      loading = false
      noFrame.textContent = replayFailed(e instanceof Error ? e.message : String(e))
      setEnabled()
      return
    }
    if (disposed) return
    all.reverse()
    entries = all
    frames = framesOf(entries)
    loading = false
    scrub.max = String(Math.max(0, entries.length - 1))
    if (entries.length === 0) {
      noFrame.textContent = REPLAY_EMPTY
      pos.textContent = positionText(0, 0)
      setEnabled()
      return
    }
    go(0)
  })()

  return {
    setExporting(on) { exp.setAttribute('aria-disabled', String(on)) },
    testView() {
      const v = entries[step]
      return {
        loading, count: entries.length, step, position: pos.textContent ?? '', frame: shownFrame ?? '',
        frameLoaded: !img.hidden && img.complete && img.naturalWidth > 0,
        tool: capTool.textContent ?? '', text: capText.textContent ?? '', outcome: v ? (cap.dataset.outcome ?? '') : '',
        from: capFrom.textContent ?? '', listRows: mounted.size, current: Number(list.querySelector<HTMLElement>('.cu-rp-row[aria-current="true"]')?.dataset.step ?? -1),
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      resize.disconnect()
      list.removeEventListener('scroll', onScroll)
      deps.keys.removeEventListener('keydown', onKey)
      root.remove()
    },
  }
}
