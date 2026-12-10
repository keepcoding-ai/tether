// The replay of one computer-use session, the detail of the pad "Computador" (pad.ts hands it to the mold's renderDetail; the
// bar's trail reads "‹ Computador / <session>"). Two modes (modelo das pranchetas de gestão, Computador):
//   - Carrossel, on entry: "‹" / "›" over the image, or ← →, one step at a time;
//   - Tocando, by ▶ or space: the steps pass by themselves at 1×, 2× or 4×, the side arrows hide, ❚❚ pauses; a pause or the
//     end goes back to Carrossel.
// On each step: the image as the agent left the screen, the action's point marked on it (a circle; red when it failed), the
// caption (time, the action in words, the result), the progress bar and the position. The steps are listed below: the current
// one stands out, a click jumps to it and goes back to Carrossel. A run of the same read-only action is one step ("12 capturas
// da tela"); the log's JSON never shows. Rules in session-rules.ts (replayItems, itemWords, resultWords, markOf, framesOf...).
//
// What it costs (mind: a tela leve do tether): the session's log is read once, when the replay opens; ONE capture is asked at a
// time, the one on screen (the pad's cache answers a capture seen before), playing included; one timer while playing, none in
// Carrossel, and it stops when the pad hides (setVisible) or the replay closes; the step list is a fixed-height window over the
// steps (resource-pad-rules.ts windowOf), its height from the ResizeObserver's entry, its scrollTop read inside its own scroll
// event; the progress bar's width is read only inside a click on it. The picture is the step's thumbnail while it is shown
// small; shown large (the quick view, or wider than session-rules.ts REPLAY_ORIGINAL_ABOVE device pixels by the stage's
// ResizeObserver entry) the step's original is asked, decoded off screen and swapped in (the thumbnail stays until then; a
// missing original keeps it, silently). The listeners on the pad's element (the keys) and the
// observer leave with dispose().
import { icon } from '../../app/renderer/icons.ts'
import { windowOf } from '../../app/renderer/resource-pad-rules.ts'
import type { JournalEntry, LogPage } from './journal.ts'
import { whenText } from './pad-rules.ts'
import {
  actionsText, clampStep, durationText, failuresText, frameName, framesOf, itemWords, markOf, nextSpeed, outcomeOf, type ReplayItem,
  replayItems, resultWords, scrollToShow, type Speed, speedText, stepForKey, stepMsAt, wantsOriginal,
} from './session-rules.ts'

export const REPLAY_ROW = 32
const REPLAY_OVERSCAN = 4

export const REPLAY_LOADING = 'Carregando a sessão…'
export const REPLAY_EMPTY = 'Nenhuma ação registrada nesta sessão.'
export const REPLAY_NO_FRAME = 'Nenhuma captura da tela até esta ação.'
export const REPLAY_PREV = 'Ação anterior (←)'
export const REPLAY_NEXT = 'Próxima ação (→)'
export const REPLAY_PLAY = 'Tocar (espaço)'
export const REPLAY_PAUSE = 'Pausar (espaço)'
export const REPLAY_SPEED = 'Velocidade'
export const REPLAY_EXPORT = 'Exportar sessão'
export const REPLAY_EXPAND = 'Expandir'
export const REPLAY_GRIP = 'Arraste para mudar a altura do player'
/** The player's screen height (px): the person's choice is kept across opens; min and default. */
export const REPLAY_HEIGHT_KEY = 'tether.computer.replayHeight'
export const REPLAY_HEIGHT_MIN = 160
export const REPLAY_HEIGHT_DEFAULT = 200
/** The action list always keeps at least this much room below the player. */
export const REPLAY_LIST_MIN = 120
/** `h` held between the minimum and `max` (a max under the minimum gives the minimum). */
export const clampReplayHeight = (h: number, max: number): number => Math.round(Math.max(REPLAY_HEIGHT_MIN, Math.min(h, max)))
/** The stored choice, or the default. */
export function loadReplayHeight(): number {
  try {
    const n = Number(localStorage.getItem(REPLAY_HEIGHT_KEY))
    return Number.isFinite(n) && n >= REPLAY_HEIGHT_MIN ? Math.round(n) : REPLAY_HEIGHT_DEFAULT
  } catch { return REPLAY_HEIGHT_DEFAULT }
}
export const MODE_CAROUSEL = 'Carrossel'
export const MODE_PLAYING = 'Tocando'
export const replayFailed = (message: string): string => `Não foi possível ler a sessão: ${message}`
/** The position under the image: '3/30'. */
export const replayPosition = (step: number, count: number): string => (count <= 0 ? '0/0' : `${step + 1}/${count}`)

export interface ReplayDeps {
  /** One page of the session's log from `offset` (most recent first, the daemon's `log` with `session`). */
  page(offset: number): Promise<LogPage>
  /** A capture of the session's agent already in the pad's cache. */
  cachedShot(name: string): string | undefined
  /** Asks one capture (deduplicated and cached by the pad). */
  askShot(name: string): Promise<string | undefined>
  /** The native-size original of a capture already known to the pad: its URL, null (none: never kept or removed), undefined (not asked yet). */
  cachedOriginal?(name: string): string | null | undefined
  /** Asks one capture's original (deduplicated and cached by the pad); undefined when there is none. */
  askOriginal?(name: string): Promise<string | undefined>
  /** The agent's name and the session's numbers, for the line under the player. */
  summary: { agent: string; actions: number; failures: number; durationMs: number; lease?: string }
  /** "Exportar sessão" of this session. */
  exportSession(): void
  exporting: boolean
  /** Where the keys are heard (the pad's element: the focus may be on the mold's "← voltar"). */
  keys: HTMLElement
  /** The entry to open on (a request about an error opens on the failing action): the step that holds it. Default: the first. */
  startAt?: 'first' | 'last-failure'
  /** The step to open on (the quick view opens where the pad was); wins over `startAt`. */
  startStep?: number
  /** Large (the quick view): the screen fills the card, no list, no grip, no expand. */
  large?: boolean
  /** "Expandir": the pad hands the session and the step on screen to the quick view. Absent: no button. */
  onExpand?(step: number): void
  /** Esc in the large replay. */
  onEscape?(): void
}

export interface ReplayTestView {
  loading: boolean
  /** Steps (actions, with the repeated read-only runs merged) and log entries. */
  count: number
  entries: number
  step: number
  position: string
  mode: 'carousel' | 'playing'
  /** The player screen's height (px) and whether the pad's grip / expand button are there. */
  stageHeight: number
  grip: boolean
  expand: boolean
  large: boolean
  /** The side arrows over the image show. */
  arrows: boolean
  speed: string
  frame: string
  frameLoaded: boolean
  /** Which picture of the step is on screen: its thumbnail, its original, or none. */
  src: 'thumb' | 'original' | ''
  words: string
  result: string
  time: string
  outcome: string
  /** The action's point on the image, in percent; null: none on this step. */
  mark: { left: number; top: number; failed: boolean } | null
  progress: number
  /** Step rows in the list's DOM, and the one marked current (-1: none mounted). */
  listRows: number
  current: number
}

export interface ReplayHandle {
  setExporting(on: boolean): void
  /** The pad hid (or came back): playing stops when it hides. */
  setVisible(visible: boolean): void
  /** The step on screen. */
  step(): number
  /** Goes to a step (back to Carrossel); before the log is read it is the step the replay opens on. */
  setStep(step: number): void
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
  let items: ReplayItem[] = []
  let frames = new Int32Array(0)
  let step = 0
  let loading = true
  let disposed = false
  let frame = 0
  let shownFrame: string | undefined
  let playing = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let speed: Speed = 1
  let stageH = loadReplayHeight()
  let wantStep = deps.startStep
  let shownSrc: 'thumb' | 'original' | '' = ''
  let stageBox: { w: number; h: number } | undefined
  let ratio: number | undefined

  // ── DOM ──
  const root = el('div', deps.large ? 'cu-replay is-large' : 'cu-replay')
  if (!deps.large) root.style.setProperty('--cu-rp-h', `${stageH}px`)
  const player = el('div', 'cu-rp-player')
  player.dataset.mode = 'carousel'
  const stage = el('div', 'cu-rp-stage')
  const pic = el('div', 'cu-rp-pic')
  const img = el('img', 'cu-rp-frame')
  img.alt = 'Tela depois desta ação'
  img.decoding = 'async'
  img.addEventListener('load', () => {
    if (img.naturalHeight <= 0) return
    const ar = img.naturalWidth / img.naturalHeight
    if (ar !== ratio) { ratio = ar; pic.style.setProperty('--cu-rp-ar', String(ar)) }
  })
  const mark = el('span', 'cu-rp-mark')
  mark.hidden = true
  pic.append(img, mark)
  pic.hidden = true
  const noFrame = el('div', 'cu-rp-noframe', REPLAY_LOADING)
  const prev = button('cu-rp-nav cu-rp-prev', '‹', REPLAY_PREV)
  const next = button('cu-rp-nav cu-rp-next', '›', REPLAY_NEXT)
  const modeTag = el('span', 'cu-rp-mode', MODE_CAROUSEL)
  stage.append(pic, noFrame, prev, next, modeTag)
  const cap = el('div', 'cu-rp-cap')
  const capTime = el('span', 'cu-rp-time')
  const capWords = el('b', 'cu-rp-words')
  const capResult = el('span', 'cu-rp-result')
  cap.append(capTime, capWords, capResult)
  const ctl = el('div', 'cu-rp-ctl')
  const play = button('cu-rp-play', '▶', REPLAY_PLAY)
  const bar = el('div', 'cu-rp-bar')
  bar.setAttribute('role', 'slider')
  bar.setAttribute('aria-label', 'Progresso da sessão')
  const fill = el('i', 'cu-rp-fill')
  bar.append(fill)
  const pos = el('span', 'cu-rp-pos')
  const speedBtn = button('cu-rp-speed', speedText(speed), REPLAY_SPEED)
  const exp = button('cu-rp-export', '⤓', REPLAY_EXPORT)
  // Marked busy, never disabled: a disabled button drops the focus, and the keys (Esc, the arrows) with it.
  exp.setAttribute('aria-disabled', String(deps.exporting))
  const expand = button('cu-rp-expand', '', REPLAY_EXPAND)
  expand.append(icon('arrows-out'))
  ctl.append(play, bar, pos, speedBtn)
  if (deps.onExpand && !deps.large) ctl.append(expand)
  ctl.append(exp)
  player.append(stage, cap, ctl)
  // The grip on the player's bottom edge (the pad only): the height is the person's, kept for the next open.
  const grip = el('div', 'cu-rp-grip')
  grip.title = REPLAY_GRIP
  grip.setAttribute('role', 'separator')
  grip.setAttribute('aria-orientation', 'horizontal')
  if (!deps.large) player.append(grip)
  const sumLine = el('div', 'cu-rp-sum')
  const s = deps.summary
  sumLine.append(el('span', 'cu-rp-agent', s.agent), el('span', 'cu-rp-nums', `${actionsText(s.actions)} · ${durationText(s.durationMs)}`))
  if (s.failures > 0) sumLine.append(el('span', 'cu-fails', failuresText(s.failures)))
  if (s.lease) sumLine.append(el('span', 'cu-rp-lease', s.lease))
  const list = el('div', 'cu-rp-list')
  list.setAttribute('role', 'list')
  list.setAttribute('aria-label', 'Ações da sessão')
  // Focusable: a click on a row keeps the focus inside the pad, where the keys and Esc are heard.
  list.tabIndex = 0
  const spacer = el('div', 'cu-rp-spacer')
  list.append(spacer)
  root.append(player, sumLine, list)
  host.append(root)
  setEnabled()

  // ── The grip: reads once at the press (before any write of the drag), then only writes ──
  let drag: { y: number; h: number; max: number } | undefined
  function setHeight(h: number): void {
    stageH = h
    root.style.setProperty('--cu-rp-h', `${h}px`)
  }
  grip.addEventListener('pointerdown', e => {
    if (e.button !== 0) return
    e.preventDefault()
    // The room the list has now is what the stage may still take, down to REPLAY_LIST_MIN.
    drag = { y: e.clientY, h: stageH, max: stageH + list.clientHeight - REPLAY_LIST_MIN }
    grip.setPointerCapture(e.pointerId)
    grip.classList.add('is-dragging')
  })
  grip.addEventListener('pointermove', e => {
    if (!drag) return
    const h = clampReplayHeight(drag.h + e.clientY - drag.y, drag.max)
    if (h !== stageH) setHeight(h)
  })
  const endDrag = (): void => {
    if (!drag) return
    drag = undefined
    grip.classList.remove('is-dragging')
    try { localStorage.setItem(REPLAY_HEIGHT_KEY, String(stageH)) } catch { /* storage off: the height lives until the replay closes */ }
  }
  grip.addEventListener('pointerup', endDrag)
  grip.addEventListener('pointercancel', endDrag)

  // ── The step list: a fixed-height window over the steps ──
  const mounted = new Map<number, ListRow>()
  let listTop = 0
  let listViewport = 0
  let spacerHeight = -1
  function renderList(): void {
    const h = items.length * REPLAY_ROW
    if (h !== spacerHeight) { spacerHeight = h; spacer.style.height = `${h}px` }
    const span = windowOf(listTop, listViewport, REPLAY_ROW, items.length, REPLAY_OVERSCAN)
    for (const [i, row] of mounted) if (i < span.start || i >= span.end) { row.remove(); mounted.delete(i) }
    const now = Date.now()
    for (let i = span.start; i < span.end; i++) {
      if (mounted.has(i)) continue
      const it = items[i]!
      const e = entries[it.last]!
      const row = el('div', 'cu-rp-row') as ListRow
      row._step = i
      row.dataset.step = String(i)
      row.dataset.outcome = outcomeOf(e)
      row.setAttribute('role', 'listitem')
      row.style.transform = `translateY(${i * REPLAY_ROW}px)`
      if (i === step) row.setAttribute('aria-current', 'true')
      const main = el('span', 'cu-rp-rmain')
      main.append(el('span', 'cu-rp-rwords', itemWords(it, entries)), el('span', 'cu-rp-rres', resultWords(e)))
      row.append(el('span', 'cu-rp-rtime', whenText(entries[it.first]!.at, now)), main)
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
      const { width: w, height: h } = e.contentRect
      if (e.target === stage) {
        if (w > 0 && h > 0 && (w !== stageBox?.w || h !== stageBox?.h)) { stageBox = { w, h }; upgrade() }
      } else if (h > 0 && h !== listViewport) { listViewport = h; schedule() }
    }
  })
  resize.observe(list)
  resize.observe(stage)

  // ── A step ──
  function setEnabled(): void {
    const n = items.length
    // Marked, never disabled: at an end the focused button would drop the focus, and the keys with it (go() clamps).
    prev.setAttribute('aria-disabled', String(loading || step <= 0))
    next.setAttribute('aria-disabled', String(loading || step >= n - 1))
    play.setAttribute('aria-disabled', String(loading || n === 0))
  }
  function showFrame(): void {
    const it = items[step]
    const name = it ? frameName(entries, frames, it.last) : undefined
    if (name !== shownFrame) {
      shownFrame = name
      if (name === undefined) {
        pic.hidden = true
        img.removeAttribute('src')
        shownSrc = ''
        noFrame.textContent = REPLAY_NO_FRAME
        noFrame.hidden = false
      } else {
        const original = wants() ? deps.cachedOriginal?.(name) : undefined
        const url = original || deps.cachedShot(name)
        if (url) {
          img.src = url
          shownSrc = original ? 'original' : 'thumb'
          pic.hidden = false; noFrame.hidden = true; stage.classList.remove('is-loading')
        } else {
          // The screen before stays (dimmed) until this one arrives: no blank between two steps.
          // Its 'original' state belongs to the previous frame and must not discard this thumbnail.
          shownSrc = ''
          stage.classList.add('is-loading')
          void deps.askShot(name).then(u => {
            if (disposed || shownFrame !== name || shownSrc === 'original') return
            stage.classList.remove('is-loading')
            if (!u) { pic.hidden = true; noFrame.textContent = REPLAY_NO_FRAME; noFrame.hidden = false; return }
            img.src = u
            shownSrc = 'thumb'
            pic.hidden = false
            noFrame.hidden = true
          })
        }
        upgrade()
      }
    }
    // The point: the step's own aim, on the rectangle the shown capture covers.
    const e = it ? entries[it.last] : undefined
    const at = it ? frames[it.last] ?? -1 : -1
    const m = e && at >= 0 ? markOf(e.point, entries[at]!.frame) : undefined
    mark.hidden = !m
    if (m) {
      mark.style.left = `${m.left}%`
      mark.style.top = `${m.top}%`
      mark.classList.toggle('is-failed', outcomeOf(e!) !== 'ok')
    }
  }
  /** Whether the picture is shown large enough for the original (devicePixelRatio is a plain read, no layout). */
  function wants(): boolean { return wantsOriginal(stageBox, ratio, window.devicePixelRatio || 1, !!deps.large) }
  /**
   * The step's original in place of its thumbnail, when it is shown large: asked once, decoded off screen, then swapped in
   * (no blank, no flash); none (an older record, removed by the caps) keeps the thumbnail. Only the step on screen is asked.
   */
  function upgrade(): void {
    const name = shownFrame
    if (name === undefined || shownSrc === 'original' || !deps.askOriginal || !wants()) return
    const known = deps.cachedOriginal?.(name)
    if (known === null) return
    const swap = (u: string): void => {
      if (disposed || shownFrame !== name || shownSrc === 'original') return
      img.src = u
      shownSrc = 'original'
      pic.hidden = false; noFrame.hidden = true; stage.classList.remove('is-loading')
    }
    void (known !== undefined ? Promise.resolve<string | undefined>(known) : deps.askOriginal(name)).then(u => {
      if (!u || disposed || shownFrame !== name) return
      const pre = new Image()
      pre.src = u
      pre.decode().then(() => swap(u), () => { /* not decodable: the thumbnail stays */ })
    })
  }
  function go(to: number): void {
    if (loading || items.length === 0) return
    const was = step
    step = clampStep(to, items.length)
    const it = items[step]!
    const e = entries[it.last]!
    const outcome = outcomeOf(e)
    cap.dataset.outcome = outcome
    capTime.textContent = whenText(e.at, Date.now())
    capWords.textContent = itemWords(it, entries)
    capResult.textContent = resultWords(e)
    pos.textContent = replayPosition(step, items.length)
    fill.style.width = `${((step + 1) / items.length) * 100}%`
    bar.setAttribute('aria-valuenow', String(step + 1))
    setEnabled()
    showFrame()
    mounted.get(was)?.removeAttribute('aria-current')
    mounted.get(step)?.setAttribute('aria-current', 'true')
    const top = scrollToShow(step, listTop, listViewport, REPLAY_ROW)
    if (top !== listTop) { listTop = top; list.scrollTop = top }
    schedule()
  }

  // ── The two modes ──
  function setPlaying(on: boolean): void {
    if (playing === on) return
    playing = on
    player.dataset.mode = on ? 'playing' : 'carousel'
    modeTag.textContent = on ? MODE_PLAYING : MODE_CAROUSEL
    play.textContent = on ? '❚❚' : '▶'
    play.title = on ? REPLAY_PAUSE : REPLAY_PLAY
    play.setAttribute('aria-label', play.title)
    clearTimeout(timer)
    timer = undefined
    if (on) tick()
  }
  function tick(): void {
    timer = setTimeout(() => {
      timer = undefined
      if (!playing || disposed) return
      if (step >= items.length - 1) { setPlaying(false); return }
      go(step + 1)
      if (step >= items.length - 1) setPlaying(false)
      else tick()
    }, stepMsAt(speed))
  }
  function togglePlay(): void {
    if (loading || items.length === 0) return
    if (playing) { setPlaying(false); return }
    // From the end, it plays from the start.
    if (step >= items.length - 1) go(0)
    setPlaying(true)
  }
  /** A manual step (the arrows, the list, the bar, the keys): back to Carrossel. */
  function stepTo(to: number): void {
    setPlaying(false)
    go(to)
  }

  // ── Gestures ──
  prev.addEventListener('click', () => stepTo(step - 1))
  next.addEventListener('click', () => stepTo(step + 1))
  play.addEventListener('click', togglePlay)
  speedBtn.addEventListener('click', () => {
    speed = nextSpeed(speed)
    speedBtn.textContent = speedText(speed)
    // The new pace applies from now: the step on screen gets a full step at it.
    if (playing) { clearTimeout(timer); tick() }
  })
  bar.addEventListener('click', e => {
    if (loading || items.length === 0) return
    // A read inside the gesture, before any write of it.
    const w = bar.clientWidth
    if (w > 0) stepTo(Math.floor((e.offsetX / w) * items.length))
  })
  exp.addEventListener('click', () => deps.exportSession())
  expand.addEventListener('click', () => { setPlaying(false); deps.onExpand?.(step) })
  list.addEventListener('click', e => {
    const row = (e.target as Element).closest('.cu-rp-row') as ListRow | null
    if (row?._step !== undefined) stepTo(row._step)
  })
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && deps.onEscape) { e.preventDefault(); e.stopPropagation(); deps.onEscape(); return }
    if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return
    const t = e.target as Element | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || (t as HTMLElement).isContentEditable)) return
    if (e.key === ' ') {
      // A focused button answers space itself (its click).
      if (t?.tagName === 'BUTTON' || loading) return
      e.preventDefault()
      togglePlay()
      return
    }
    const to = stepForKey(e.key, step, items.length)
    if (to === undefined || loading) return
    e.preventDefault()
    stepTo(to)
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
    items = replayItems(entries)
    frames = framesOf(entries)
    loading = false
    bar.setAttribute('aria-valuemin', '1')
    bar.setAttribute('aria-valuemax', String(items.length))
    if (items.length === 0) {
      noFrame.textContent = REPLAY_EMPTY
      pos.textContent = replayPosition(0, 0)
      setEnabled()
      return
    }
    let first = 0
    if (wantStep !== undefined) first = clampStep(wantStep, items.length)
    else if (deps.startAt === 'last-failure') {
      for (let i = items.length - 1; i >= 0; i--) if (outcomeOf(entries[items[i]!.last]!) === 'failed') { first = i; break }
    }
    go(first)
  })()

  return {
    setExporting(on) { exp.setAttribute('aria-disabled', String(on)) },
    setVisible(visible) { if (!visible) setPlaying(false) },
    step: () => step,
    setStep(to) {
      if (loading) { wantStep = to; return }
      stepTo(to)
    },
    testView() {
      const it = items[step]
      const e = it ? entries[it.last] : undefined
      return {
        loading, count: items.length, entries: entries.length, step, position: pos.textContent ?? '', mode: playing ? 'playing' : 'carousel',
        stageHeight: stageH, grip: grip.isConnected, expand: expand.isConnected, large: !!deps.large,
        arrows: !prev.hidden && prev.isConnected && getComputedStyle(prev).display !== 'none', speed: speedBtn.textContent ?? '',
        frame: shownFrame ?? '', frameLoaded: !pic.hidden && img.complete && img.naturalWidth > 0, src: pic.hidden ? '' : shownSrc,
        words: capWords.textContent ?? '', result: capResult.textContent ?? '', time: capTime.textContent ?? '', outcome: e ? (cap.dataset.outcome ?? '') : '',
        mark: mark.hidden ? null : { left: parseFloat(mark.style.left), top: parseFloat(mark.style.top), failed: mark.classList.contains('is-failed') },
        progress: parseFloat(fill.style.width) || 0,
        listRows: mounted.size, current: Number(list.querySelector<HTMLElement>('.cu-rp-row[aria-current="true"]')?.dataset.step ?? -1),
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      clearTimeout(timer)
      timer = undefined
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      resize.disconnect()
      list.removeEventListener('scroll', onScroll)
      deps.keys.removeEventListener('keydown', onKey)
      root.remove()
    },
  }
}
