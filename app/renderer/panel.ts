// One dockview panel = one slot: a header strip (agent, title, folder, status) over an xterm, plus an
// overlay for the states that need the user (unconfirmed binding, error, exited, queued).
// Attaches when its xterm mounts, streams `data`, sends `input`/`resize`, detaches when the xterm is released or on dispose.
import { isAgentUnavailable } from './agent-ui.ts'
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { Terminal } from '@xterm/xterm'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import type { LinkTarget } from '../shared/links.ts'
import { FOLLOW_LINK_TIP, terminalLinkProvider } from './terminal-links.ts'
import { isModifierDown, isPeekModifier, openLink } from './link-open.ts'
import { linkGesture } from './link-gesture-rules.ts'
import { showLinkMenu } from './link-menu.ts'
import { paneOfLink } from './link-menu-rules.ts'
import { linkTargetOfUrl } from '../shared/links.ts'
import { attentionLines, routedAttention } from './seal-rules.ts'
import type { ErrorCode, SlotState } from '../../src/daemon/protocol.ts'
import type { DialogChoice } from '../shared/dialog.ts'
import { terminalFontOptions, terminalTheme, type TerminalAppearance } from '../shared/terminal-theme.ts'
import type { ColorScheme } from '../shared/theme.ts'
import { renderChoices, roveWithArrows } from './dialog.ts'
import { decodeOsc52 } from './clipboard.ts'
import { createActionBar, type ActionBar } from './action-bar.ts'
import type { ContextMenuEntry, ContextMenuRow, PaneFace, PaneFaceView, PaneFootView } from './ext-api.ts'
import type { PlacedFoot } from './pane-feet.ts'
import { icon, setIcon, type IconName } from './icons.ts'
import { rondaLabel, rondaTooltip } from './ronda-rules.ts'
import { headerKey } from './panel-header-rules.ts'
import { elsewhereNotice } from './elsewhere-rules.ts'
import { detailsOpen } from './pane-details.ts'
import { IS_MAC, paneShortcutOf, shortcutHint } from './shortcuts.ts'
import { hintParam, loadingStage, type PaneHint } from './loading.ts'
import { isFocusReport, isMouseMotion, RESUMING_LABEL, SUSPENDED_LABEL, SUSPENDED_TIP } from './suspend.ts'
import { applyAppearance, loadTerminalFonts, TerminalAddons, terminalFontsLoaded, type TerminalRenderer } from './terminal-theme.ts'
import { focusIfStillActive, followActive, type ActivePanelApi } from './focus-follow.ts'
import { answerNothing } from './terminal-watch.ts'
import { startProbe } from '../../src/core/perf-probe.ts'
import { perfKey } from './perf-collector.ts'
import { DEFAULT_SCROLL_BAR_WIDTH, gridFor, measuringCell, type Cell, type Grid, type TermBox } from './term-grid.ts'
import { PANE_SHOWN_OSC } from '../shared/pane-shown.ts'

/** The full reset the main puts before a whole ring (panel-route.ts, onLinkReset). */
const TERMINAL_RESET = '\x1bc'
import { effectiveStatus, KIND_LABEL, NO_PROFILE_LABEL, panelTitle, STATUS_LABEL, UNSAFE_LABEL, UNSAFE_TOOLTIP } from './slot-text.ts'

export { effectiveStatus, KIND_LABEL, panelTitle, STATUS_LABEL, UNSAFE_LABEL, UNSAFE_TOOLTIP } from './slot-text.ts'

/**
 * What the last measure in view learned, for a terminal that does not exist yet (its pty is born at the grid it will show):
 * the cell, the xterm's paddings and scrollbar, what the pane's body takes of its group's content (`chrome`) and what the
 * group takes above that content (`headerH`, its tab strip). Forgotten when the font changes: the cell is not the same.
 */
interface ViewMetrics { cell: Cell; padLeft: number; padRight: number; padTop: number; padBottom: number; scrollbar: number; chromeW: number; chromeH: number; headerH: number }
let viewMetrics: ViewMetrics | undefined

function rememberViewMetrics(box: TermBox, cell: Cell, parent: HTMLElement): void {
  const content = parent.closest<HTMLElement>('.dv-content-container')
  const group = content?.parentElement
  if (!content || !group || content.clientHeight === 0) return
  viewMetrics = {
    cell: { width: cell.width, height: cell.height },
    padLeft: box.padLeft, padRight: box.padRight, padTop: box.padTop, padBottom: box.padBottom, scrollbar: box.scrollbar,
    chromeW: content.clientWidth - box.width, chromeH: content.clientHeight - box.height, headerH: group.clientHeight - content.clientHeight,
  }
}

/** The grid a terminal born in a group whose content area is `content` will show, from the last measure in view; undefined with none yet or no size. */
export function estimateGrid(content: { width: number; height: number }): Grid | undefined {
  const m = viewMetrics
  if (!m || !(content.width > 0) || !(content.height > 0)) return undefined
  return gridFor({ width: content.width - m.chromeW, height: content.height - m.chromeH, padLeft: m.padLeft, padRight: m.padRight, padTop: m.padTop, padBottom: m.padBottom, scrollbar: m.scrollbar }, m.cell)
}

/** What a group takes above its content (its tab strip), as last measured in view; undefined with no measure yet. */
export function groupHeaderHeight(): number | undefined { return viewMetrics?.headerH }

/** Key->echo probe: the main loads the page with ?probe when TETHER_PROBE=1. Off, a key costs one `if`. */
export const PROBE = new URLSearchParams(location.search).has('probe')
let probeSeq = 0

const IS_WINDOWS = typeof navigator !== 'undefined' && !IS_MAC && /Win/i.test(navigator.platform)
/** The key Claude Code reads as "paste the clipboard image": Alt+V (ESC v) on Windows, ^V elsewhere. */
const IMAGE_PASTE_KEY = IS_WINDOWS ? '\x1bv' : '\x16'

// The palette and the font come from the terminal appearance (app/shared/terminal-theme.ts: preset per
// scheme over the window background, bundled font, weight, size, line height, contrast 4.5). The host owns
// the current value; every panel is repainted through setAppearance when it or the scheme changes.

/** The host's ConPTY description (null off Windows): the host owns the build number, so it is asked once. */
const HOST_WINDOWS_PTY = typeof window !== 'undefined' ? window.tether?.windowsPtySync?.() ?? null : null

/** An xterm with the appearance's font and palette for the scheme (every terminal pane: the agents' and a process' output). */
export function createTerminal(appearance: TerminalAppearance, scheme: ColorScheme, opts: { cursorBlink?: boolean; disableStdin?: boolean; size?: { cols: number; rows: number } } = {}): Terminal {
  const term = new Terminal({
    ...terminalFontOptions(appearance),
    cursorBlink: opts.cursorBlink ?? true,
    ...(opts.disableStdin ? { disableStdin: true } : {}),
    ...(opts.size && opts.size.cols > 0 && opts.size.rows > 0 ? { cols: opts.size.cols, rows: opts.size.rows } : {}),
    scrollback: appearance.scrollback,
    allowProposedApi: true,
    theme: terminalTheme(appearance, scheme),
    ...(HOST_WINDOWS_PTY ? { windowsPty: HOST_WINDOWS_PTY } : {}),
  })
  // Unicode 11 widths (emoji, symbols like ⏵), as Claude Code measures them; the default table is Unicode 6 and misplaces the cursor.
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  return term
}

export type SlotError = { code: ErrorCode; message: string }

/** What the user can do from a panel overlay. */
export type PanelAction = 'start' | 'resume' | 'new' | 'pick-folder' | 'give-folder' | 'sync-passphrase' | 'close'

/** The marker element: shield icon + (optionally) the label; hidden unless the slot is unsafe. */
export function unsafeBadge(withLabel: boolean): HTMLElement {
  const el = document.createElement('span')
  el.className = 'unsafe'
  el.title = UNSAFE_TOOLTIP
  el.setAttribute('aria-label', UNSAFE_TOOLTIP)
  el.append(icon('shield-warning'))
  if (withLabel) el.append(document.createTextNode(UNSAFE_LABEL))
  el.hidden = true
  return el
}

/** A choice on a panel overlay: the same card as the dialog's, whose id is the panel action it fires. */
type OverlayChoice = DialogChoice & { id: PanelAction }

/** An in-panel situation: same structure as the dialog (icon, title, text, choices with consequences), inside the panel. */
export interface OverlaySpec {
  icon: IconName
  title: string
  text: string
  tone: 'info' | 'warn' | 'error'
  choices: OverlayChoice[]
}

const CLOSE: OverlayChoice = { id: 'close', icon: 'x', label: 'Fechar painel', consequence: 'O slot fica em Slots fechados.', tone: 'neutral' }
const NEW_SESSION = (consequence: string): OverlayChoice => ({ id: 'new', icon: 'plus', label: 'Começar nova sessão', consequence, tone: 'safe' })

/** What the overlay says for a daemon error code (from the slot's state or from a refused `start`). */
export function errorOverlay(s: SlotState, err: SlotError): OverlaySpec {
  switch (err.code) {
    case 'unconfirmed':
      return unconfirmedOverlay(s)
    case 'session-missing':
      return {
        icon: 'x-circle', title: 'Sessão não encontrada', tone: 'error',
        text: `${KIND_LABEL[s.kind]} não tem mais a sessão deste painel${s.binding?.sessionId ? ` (${s.binding.sessionId.slice(0, 8)})` : ''}.`,
        choices: [NEW_SESSION('Abre uma conversa nova nesta pasta.'), CLOSE],
      }
    case 'cwd-missing':
      return {
        icon: 'folder-open', title: 'A pasta não existe mais', tone: 'error',
        text: s.cwd,
        choices: [{ id: 'pick-folder', icon: 'folder-open', label: 'Escolher outra pasta…', consequence: 'Abre um slot novo do mesmo tipo na pasta escolhida, neste mesmo lugar.', tone: 'safe' }, CLOSE],
      }
    case 'already-open':
      return {
        icon: 'warning', title: 'Esta sessão já está aberta em outro painel', tone: 'warn',
        text: 'Duas cópias da mesma conversa não podem rodar ao mesmo tempo.',
        choices: [NEW_SESSION('Uma conversa nova nesta pasta; a outra continua no painel dela.'), CLOSE],
      }
    case 'agent-unavailable':
      return {
        icon: 'warning', title: 'Agente indisponível', tone: 'warn',
        text: err.message,
        choices: [{ id: 'start', icon: 'arrow-clockwise', label: 'Tentar de novo', consequence: 'Funciona quando o agente voltar a estar disponível.', tone: 'safe' }, CLOSE],
      }
    case 'spawn-failed':
      return {
        icon: 'x-circle', title: 'O processo não subiu', tone: 'error',
        text: err.message,
        choices: [{ id: 'start', icon: 'arrow-clockwise', label: 'Tentar de novo', consequence: 'Tenta iniciar o processo outra vez.', tone: 'safe' }, CLOSE],
      }
    default:
      return {
        icon: 'x-circle', title: 'Erro', tone: 'error',
        text: err.message,
        choices: [{ id: 'start', icon: 'arrow-clockwise', label: 'Tentar de novo', consequence: 'Tenta iniciar o processo outra vez.', tone: 'safe' }, CLOSE],
      }
  }
}

function unconfirmedOverlay(s: SlotState): OverlaySpec {
  const what = s.title ? ` "${s.title}"` : s.binding?.sessionId ? ` (${s.binding.sessionId.slice(0, 8)})` : ''
  return {
    icon: 'question', title: 'Qual sessão este painel estava rodando?', tone: 'warn',
    text: `O Tether não tem certeza de qual sessão de ${KIND_LABEL[s.kind]} era a deste painel${what}.`,
    choices: [
      { id: 'resume', icon: 'clock-counter-clockwise', label: 'Retomar a última sessão', consequence: 'Continua a conversa mais recente desta pasta.', tone: 'safe' },
      NEW_SESSION(`A conversa anterior continua no histórico de ${KIND_LABEL[s.kind]}.`),
    ],
  }
}

function exitedOverlay(s: SlotState): OverlaySpec {
  const shell = s.kind === 'shell'
  const away = elsewhereNotice(s)
  return {
    icon: 'stop-circle', title: shell ? 'O shell terminou' : `${KIND_LABEL[s.kind]} terminou`, tone: away ? 'warn' : 'info',
    text: away?.exited ?? (shell ? 'Nenhum processo neste painel.' : 'Nenhum processo neste painel; a conversa está salva.'),
    choices: [
      { id: 'start', icon: 'play', label: 'Iniciar de novo', consequence: away?.start ?? (shell ? 'Abre um shell novo na mesma pasta.' : 'Retoma a conversa deste slot.'), tone: 'safe' },
      CLOSE,
    ],
  }
}

function asleepOverlay(s: SlotState): OverlaySpec {
  const away = elsewhereNotice(s)
  return {
    icon: 'eye-closed', title: 'Guia hibernada', tone: away ? 'warn' : 'info',
    text: away?.asleep ?? (s.kind === 'shell' ? 'O shell foi parado para poupar a máquina.' : `O ${KIND_LABEL[s.kind]} foi parado para poupar a máquina. A conversa está salva e volta de onde parou.`),
    choices: [
      { id: 'start', icon: 'sun', label: 'Despertar', consequence: away?.start ?? (s.kind === 'shell' ? 'Abre um shell novo na mesma pasta.' : 'Retoma a conversa de onde parou.'), tone: 'safe' },
      CLOSE,
    ],
  }
}

const UNKNOWN: OverlaySpec = {
  icon: 'x-circle', title: 'Slot desconhecido', tone: 'error', text: 'O tetherd não conhece mais este painel.',
  choices: [{ id: 'close', icon: 'x', label: 'Fechar painel', consequence: 'Só remove o painel: não há slot por trás dele.', tone: 'safe' }],
}

export interface PanelHost {
  /** The terminals are only observed here (afar.ts): attached with `observe`, drawn at the pty's own size, which this screen never sets. */
  observes?: boolean
  getSlot(slotId: string): SlotState | undefined
  /** What a pane without a slot says when the sync brought it and its slot waits (waiting-pane.ts); undefined: the slot is unknown. */
  waitingOf?(slotId: string): OverlaySpec | undefined
  /** The seal a pane shows: the terminal's own merged with the extensions' (seal-rules.ts), and its tooltip lines. Without it, the slot's own. */
  attentionOf?(slotId: string): { level: 'done' | 'waiting' | undefined; lines: string[] }
  /** The error of the last refused `start` (cleared when the slot comes up). */
  getStartError(slotId: string): SlotError | undefined
  /** A `start` was sent and not answered yet: show "iniciando…" instead of "encerrado". */
  isStartPending(slotId: string): boolean
  /** The pane was hibernated on purpose: it shows "hibernada" and offers to wake it. */
  isAsleep?(slotId: string): boolean
  /** The app stopped the pane's idle agent to save resources (suspend.ts): it keeps its screen and resumes when used. */
  isSuspended?(slotId: string): boolean
  /** The person's input before it goes to the pane: true when the host holds it (a suspended pane resuming). */
  takeInput?(slotId: string, data: string): boolean
  /** A click or a scroll in the pane's terminal (use of the pane; resumes a suspended one). */
  onUse?(slotId: string, kind: 'pointer' | 'scroll'): void
  /** An extension's face by its id (`TetherUi.panes.registerFace`); the pane's params say which one it shows (`face`). */
  faceOf?(faceId: string): PaneFace | undefined
  /** This screen draws no terminal (afar-face.ts): the face the pane shows in place of it, whatever its params say. No xterm is made and nothing attaches. */
  faceFor?(slotId: string): string
  /** The extension's foot placed on the pane (`TetherUi.panes.setFoot`). */
  footOf?(slotId: string): PlacedFoot | undefined
  /** The pane is the active one of the place in use (each desk, the drawer and a pad's frames have an active pane of their own). */
  isCurrentPane?(slotId: string): boolean
  /** The pane's panel was disposed (closed, or moved: then another one is born in the same go). */
  onGone?(slotId: string): void
  onAction(slotId: string, action: PanelAction): void
  /** Keys the terminal must not swallow (app shortcuts); return true when handled here. */
  onKey(ev: KeyboardEvent, panel: TerminalPanel): boolean
  /** The scheme painted right now (new terminals start with it; setAppearance follows later switches). */
  getScheme(): ColorScheme
  /** The terminal appearance in force (preset, font, weight, size, line height). */
  getAppearance(): TerminalAppearance
  /** "Trocar perfil…" from the status bar's pinned action. */
  onSwitchProfile(slotId: string): void
  /** "Abrir pasta no Explorer" from the status bar's pinned action. */
  onOpenFolder(slotId: string): void
  /** "Copiar pasta" from the status bar's pinned action. */
  onCopyFolder(slotId: string): void
  /** The "⋮" of the status bar's action bar: the pane's menu without the strip of pins, or the `rows` of a pinned group, on the bar's surface. */
  onStatusMenu(slotId: string, x: number, y: number, opener: HTMLElement, rows?: ContextMenuRow[]): void
  /** The pane's tab menu as rows (the extensions' `ui.panes.tabMenuEntries`): the status bar and its "⋮" list them after their own. */
  tabEntries(slotId: string): ContextMenuEntry[]
  /** A path printed in the pane's terminal was Ctrl+clicked. */
  onOpenLink(slotId: string, target: LinkTarget): void
  /** The status-bar toggle at the tab strip's right end (and Ctrl+Shift+H): show or hide the pane's header. */
  onToggleDetails(slotId: string): void
  /** The daemon answered and its slot list is loaded. */
  isDaemonReady(): boolean
  /** Resolves once the daemon is ready (the pane attaches then). */
  daemonReady(): Promise<void>
  /** Resolves once the terminal font is loaded: only the xterm waits for it, the chrome paints right away. */
  fontsReady(): Promise<void>
  /** 1-based place in the start queue, when known. */
  queuePosition(slotId: string): number | undefined
  /** A tab's rename has the keyboard, or is about to: a terminal that came forward or just mounted does not take it. */
  renameHoldsKeyboard(): boolean
}

/** How long a running pane with an empty scrollback waits for its first output before showing the terminal anyway. */
const FIRST_OUTPUT_GRACE_MS = 1500
/** How long a pane shown waits for PANE_SHOWN_MARK before it fits anyway (the mark lost: a reconnect, a reload mid-way). */
const SHOWN_MARK_WAIT_MS = 1000
/** Gap between the redraw's two sizes: Node emits `resize` only when the size it reads changed, so it must read the smaller one. */
const REDRAW_GAP_MS = 150
/** The loading skeleton's fade-out (matches the CSS transition). */
const LOADING_FADE_MS = 160

export const SWITCH_PROFILE_TOOLTIP = 'Trocar perfil…'
export const OPEN_FOLDER_TOOLTIP = 'Abrir pasta no Explorer'
export const COPY_FOLDER_TOOLTIP = 'Copiar pasta'

/** How long a terminal must stay off screen before the main is told (a panel moved between groups is off screen for a moment). */
export const HIDE_DELAY_MS = 300

/** The face a pane's params ask for (`TetherUi.panes.setFace`), undefined for the terminal. */
const faceParam = (p: unknown): string | undefined => { const f = (p as { face?: unknown } | undefined)?.face; return typeof f === 'string' && f !== '' ? f : undefined }

/**
 * Reports whether `el` is on screen: laid out, intersecting the viewport and not `visibility:hidden` (an inactive dockview
 * tab is display:none; another desk, the closed drawer and a hidden pad are visibility:hidden, which IntersectionObserver
 * ignores, so a MutationObserver on the nearest layer re-reads the computed visibility when its class or data-open flips).
 * Showing is reported at once, hiding after HIDE_DELAY_MS.
 */
export class VisibilityReporter {
  private visible = true
  private told: boolean | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private intersecting = true
  private readonly io: IntersectionObserver | undefined
  private readonly mo: MutationObserver | undefined
  private watched: Element | null = null
  private readonly el: Element
  private readonly send: (visible: boolean) => void

  constructor(el: Element, send: (visible: boolean) => void) {
    this.el = el
    this.send = send
    if (typeof IntersectionObserver === 'undefined') return
    this.io = new IntersectionObserver(entries => {
      const e = entries[entries.length - 1]
      if (!e) return
      this.intersecting = e.isIntersecting && e.boundingClientRect.width > 0 && e.boundingClientRect.height > 0
      this.rewatch()
      this.recompute()
    })
    this.io.observe(el)
    this.mo = new MutationObserver(() => this.recompute())
    this.rewatch()
  }

  /** The layer that hides this terminal as a whole (desk, drawer, pad) is the one whose class flips are watched. */
  private rewatch(): void {
    const layer = this.el.closest('.desk-layer, .drawer, .pad')
    if (layer === this.watched) return
    this.mo?.disconnect()
    this.watched = layer
    if (layer) this.mo?.observe(layer, { attributes: true, attributeFilter: ['class', 'data-open'] })
  }

  private recompute(): void {
    const shown = (this.el as Element & { checkVisibility?: (o: { visibilityProperty: boolean }) => boolean }).checkVisibility?.({ visibilityProperty: true }) ?? true
    this.set(this.intersecting && shown)
  }

  private set(visible: boolean): void {
    this.visible = visible
    if (visible && this.timer) { clearTimeout(this.timer); this.timer = undefined }
    if (visible) { this.tell(true); return }
    if (this.timer) return
    this.timer = setTimeout(() => { this.timer = undefined; if (!this.visible) this.tell(false) }, HIDE_DELAY_MS)
  }

  private tell(visible: boolean): void {
    if (this.told === visible) return
    this.told = visible
    this.send(visible)
  }

  /**
   * Reads the state again now: the element moved to another place in the DOM (a terminal lent to the peek card and given
   * back), where the IntersectionObserver may see no change (visibility:hidden layers intersect too) and the layer to watch differs.
   */
  refresh(): void {
    this.rewatch()
    this.recompute()
  }

  /** Says the current state again when it is hidden (the main starts a pane visible; on a fresh attach it must hear "hidden" again). */
  resend(): void {
    if (!this.visible && !this.timer) { this.told = undefined; this.tell(false) }
  }

  dispose(): void {
    this.io?.disconnect()
    this.mo?.disconnect()
    if (this.timer) clearTimeout(this.timer)
  }
}

/**
 * A pane's xterm exists only while it serves someone: the slot is live (starting or running), the pane is in view, or its
 * body is lent to the peek card. A parked pane (ended, hibernated, suspended, in error, unconfirmed, agent unavailable)
 * releases it when it leaves the view, never in front of the person, and mounts a new one when it shows again: the
 * scrollback comes back from tetherd's ring through the same `attach` (selection and scroll position are not kept).
 * `syncMount()` is the one place that decides; render(), the visibility report and lend/takeBack call it.
 */
export class TerminalPanel implements IContentRenderer {
  readonly element: HTMLElement
  /** The xterm while mounted; undefined for a parked pane out of view. Readers that need the buffer use `terminal()`. */
  term: Terminal | undefined
  slotId = ''
  private readonly head: { status: HTMLElement; bell: HTMLElement; ronda: HTMLButtonElement; profile: HTMLElement; unsafe: HTMLElement; cwd: HTMLElement; bar: ActionBar }
  /** Whether the "Trocar perfil…" action shows (an agent, or a shell with a profile). */
  private profileShown = false
  private readonly termHost: HTMLElement
  /** The link under the pointer right now (terminal-links.ts reports it), for the right-click menu and Alt+click. */
  private hoveredLink: LinkTarget | undefined
  private readonly details: HTMLElement
  private readonly overlay: HTMLElement
  /** The discreet "Suspensa" sign over a suspended pane's last screen. */
  private readonly suspendedSign: HTMLElement
  /** The strip that says the conversation stayed on the other machine, while no card says it. */
  private readonly elsewhereSign: HTMLElement
  private readonly loading: { root: HTMLElement; icon: HTMLElement; text: HTMLElement }
  /** The xterm is open in the DOM (after the font loaded). */
  private opened = false
  private disposed = false
  /** Attached and showed its first output (or the grace period passed): the loading skeleton goes. */
  private ready = false
  private graceTimer: ReturnType<typeof setTimeout> | undefined
  private fadeTimer: ReturnType<typeof setTimeout> | undefined
  private loadingKey = ''
  /** What the status bar shows now (panel-header-rules.ts); empty: draw it on the next render. */
  private headerKey = ''
  private observer: ResizeObserver | undefined
  /** Tells the main when the terminal is on screen (hosted panes stop receiving output while off screen). */
  private visibility: VisibilityReporter | undefined
  private attached = false
  private attaching: Promise<void> | undefined
  /** The pty's size as far as this pane knows: what it last sent (measured) or what tetherd answered on attach. */
  private lastSize = { cols: 0, rows: 0 }
  /**
   * Whether this pane has measured its grid. Until it has, it never sends a size to the pty: an attach goes without one
   * (tetherd leaves the pty as it is and answers its size) instead of xterm's 80×24 default, which would resize a live
   * program to a size nobody sees (a pane mounted out of view after a reload cannot measure until it is shown).
   */
  private measured = false
  /** The cell of the renderer that draws this terminal in view (term-grid.ts): out of view the grid is measured with it. */
  private viewCell: Cell | undefined
  /** The next fit sends its size to the pty even if `lastSize` says it did not change (a terminal given back by the peek card). */
  private forceResize = false
  /** The screen was rebuilt from the host ring (an attach, a reset): the program is asked to redraw once, in view and measured. */
  private rebuilt = false
  /** The pty is one row short for a redraw: when it runs, the measured size goes back (or `lastSize`, out of view). */
  private redrawTimer: ReturnType<typeof setTimeout> | undefined
  private fitTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * Reported out of view since its last fit: the pane keeps its grid (no xterm resize, no pty resize) and, once shown, fits
   * only after PANE_SHOWN_MARK, which the main puts after the output the pane missed (app/shared/pane-shown.ts).
   */
  private awaitingShown = false
  private shownTimer: ReturnType<typeof setTimeout> | undefined
  /** The terminal's body (xterm, loading skeleton, suspended sign, overlays): the part lent to the peek card. */
  private readonly body: HTMLElement
  /** While the body is lent: what stands in its place in the pane, and who hears if the pane goes away meanwhile. */
  private loan: { notice: HTMLElement; lost: () => void } | undefined
  private readonly host: PanelHost
  /** WebGL and ligatures, in xterm's order (created with each xterm; started after `open()`). */
  private addons: TerminalAddons | undefined
  /** Which renderer the terminal is on right now (WebGL until a lost context; DOM before `open()` or without an xterm). */
  get renderer(): TerminalRenderer { return this.addons?.renderer ?? 'dom' }
  /** Whether the ligatures addon is loaded on this terminal. */
  get ligaturesActive(): boolean { return this.addons?.ligaturesActive ?? false }
  /** Fonts loaded and the daemon ready: from here on `syncMount()` mounts and releases the xterm. */
  private booted = false
  /** The last visibility report (false until the first one: a parked pane mounts only once it is seen). */
  private inView = false
  /** The slot is starting or running (what the last render() saw). */
  private live = false
  /** Bumped on every unmount and reattach: an `attach` reply of an older generation is dropped. */
  private gen = 0
  private api: Pick<ActivePanelApi, 'isActive'> | undefined

  constructor(host: PanelHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'panel'
    // The status bar (the preview's `.stb`): state as icons, information as text, three pinned icon-only actions.
    const head = document.createElement('div')
    head.className = 'status-bar'
    head.setAttribute('role', 'group'); head.setAttribute('aria-label', 'Barra de status')
    const status = document.createElement('span'); status.className = 'status'; status.setAttribute('role', 'img')
    const bell = document.createElement('span'); bell.className = 'bell'; bell.setAttribute('role', 'img'); bell.hidden = true
    const diamond = document.createElement('span'); diamond.className = 'diamond'
    bell.append(diamond, icon('bell'))
    const profile = document.createElement('span'); profile.className = 'info-profile'; profile.hidden = true
    const cwd = document.createElement('span'); cwd.className = 'info-cwd'
    const unsafe = unsafeBadge(true)
    // The ronda (tether's nudge clock for this agent): visible while on; one click switches it off, no questions asked.
    const ronda = document.createElement('button'); ronda.type = 'button'; ronda.className = 'ronda'; ronda.dataset.action = 'ronda-off'; ronda.hidden = true
    ronda.append(icon('timer'), document.createElement('span'))
    ronda.addEventListener('click', ev => { ev.stopPropagation(); if (this.slotId) void window.tether.request({ t: 'ronda-off', slotId: this.slotId, force: true }) })
    // The extensions' lines (TetherUi.panes.setHeadItem): filled by app/renderer/door/tab-emblem-rules.ts, hidden while empty.
    const extHead = document.createElement('span'); extHead.className = 'ext-head'; extHead.hidden = true
    const spacer = document.createElement('span'); spacer.className = 'sp'
    // The three pinned actions are the action bar of the status bar (the pane's folder and profile rows, as pins).
    const bar = createActionBar({
      entries: () => this.barEntries(),
      tabRows: () => (this.slotId ? this.host.tabEntries(this.slotId) : []),
      label: 'Ações da barra de status',
      surface: { id: 'panel-status', label: 'Barra de status do painel' },
      moreLabel: 'Mais ações do painel',
      actions: { 'pane.switch-profile': 'switch-profile', 'pane.open-folder': 'open-folder', 'pane.copy-folder': 'copy-folder' },
      openMenu: (x, y, opener, rows) => { if (this.slotId) this.host.onStatusMenu(this.slotId, x, y, opener, rows) },
    })
    head.append(status, bell, profile, cwd, unsafe, ronda, extHead, spacer, bar.element)
    this.head = { status, bell, ronda, profile, unsafe, cwd, bar }
    this.termHost = document.createElement('div')
    this.termHost.className = 'panel-term'
    this.overlay = document.createElement('div')
    this.overlay.className = 'panel-overlay'
    this.overlay.hidden = true
    const loading = document.createElement('div'); loading.className = 'panel-loading'
    loading.setAttribute('role', 'status')
    const loadingIcon = document.createElement('span'); loadingIcon.className = 'badge'
    const loadingText = document.createElement('span'); loadingText.className = 'text'
    const stageLine = document.createElement('div'); stageLine.className = 'stage'; stageLine.append(loadingIcon, loadingText)
    const lines = document.createElement('div'); lines.className = 'lines'
    for (let i = 0; i < 4; i++) lines.append(document.createElement('span'))
    loading.append(stageLine, lines)
    this.loading = { root: loading, icon: loadingIcon, text: loadingText }
    const body = document.createElement('div')
    body.className = 'panel-body'
    // A suspended pane shows its last screen with a discreet sign; a click on it (or anywhere in the terminal) resumes.
    const sign = document.createElement('div'); sign.className = 'panel-suspended'; sign.hidden = true
    sign.title = SUSPENDED_TIP; sign.setAttribute('role', 'status'); sign.setAttribute('aria-label', SUSPENDED_TIP)
    const signText = document.createElement('span'); signText.textContent = SUSPENDED_LABEL
    sign.append(icon('leaf'), signText)
    this.suspendedSign = sign
    const away = document.createElement('div'); away.className = 'panel-elsewhere'; away.hidden = true
    away.setAttribute('role', 'status')
    this.elsewhereSign = away
    body.append(this.termHost, loading, sign, away, this.overlay)
    this.body = body
    for (const type of ['pointerdown', 'wheel'] as const) {
      body.addEventListener(type, ev => {
        if (!this.slotId) return
        this.host.onUse?.(this.slotId, type === 'wheel' ? 'scroll' : 'pointer')
      }, { passive: true, capture: true })
    }
    // Of the terminal and the foot, the last to have the keyboard gets it when the pane is active again.
    for (const type of ['pointerdown', 'focusin'] as const) body.addEventListener(type, () => { if (this.foot && !this.loan) this.foot.placed.keyboard = false })
    // The header sits in a grid wrapper whose row animates between 0fr and 1fr (styles.css); `inert` while
    // collapsed keeps its pill out of the tab order.
    const details = document.createElement('div')
    details.className = 'panel-details'
    const detailsInner = document.createElement('div')
    detailsInner.className = 'panel-details-inner'
    detailsInner.append(head)
    details.append(detailsInner)
    this.details = details
    this.element.append(details, body)
    this.setDetails(false)

    // Right-click on a link opens the link's menu (link-menu.ts); Ctrl+Alt+click peeks and Ctrl+Shift+click views it (the table
    // of link-gesture-rules.ts, the hints of the menu), and Alt+click alone still peeks at a link to a pane (xterm would take the
    // Alt+click to move the cursor, so it never sees that press). Anywhere else all are left to the terminal as before.
    this.termHost.addEventListener('contextmenu', ev => {
      const target = this.hoveredLink
      if (!target || !this.slotId) return
      if (showLinkMenu(ev.clientX, ev.clientY, target, { slotId: this.slotId })) { ev.preventDefault(); ev.stopPropagation() }
    })
    this.termHost.addEventListener('mousedown', ev => {
      const target = this.hoveredLink
      if (ev.button !== 0 || !target || !this.slotId) return
      const act = linkGesture(ev, { mac: IS_MAC })
      const how = act === 'peek' || act === 'view' ? act : isPeekModifier(ev) && paneOfLink(target) ? 'peek' : undefined
      if (!how) return
      ev.preventDefault(); ev.stopPropagation()
      openLink(target, { slotId: this.slotId, how })
    }, true)
  }

  /** What every new xterm of this pane hears: links, input, the pane's keys, OSC 52 (all go with it on dispose). */
  private wireTerm(term: Terminal): void {
    // Ctrl+click on a URL or on a path that exists (relative ones read against the folder this pane was opened in): the app's links.
    term.registerLinkProvider(terminalLinkProvider(term, {
      openingCwd: () => this.host.getSlot(this.slotId)?.cwd ?? this.hint?.cwd,
      open: target => this.host.onOpenLink(this.slotId, target),
      hovered: target => { this.hoveredLink = target },
    }))
    // OSC 8 hyperlinks (the ones agents print, e.g. Claude Code): without a handler xterm falls back to a native
    // window.confirm ("This link could potentially be dangerous"). They follow the same path as every other link:
    // underlined with the pane's tip, followed only by Ctrl (Cmd) + click, opened by the app — no dialog.
    const tip = (text: string | undefined): void => { if (text) term.element?.setAttribute('title', text); else term.element?.removeAttribute('title') }
    term.options.linkHandler = {
      activate: (event, text) => { if (isModifierDown(event)) this.host.onOpenLink(this.slotId, linkTargetOfUrl(text)) },
      hover: (_event, text) => { this.hoveredLink = linkTargetOfUrl(text); tip(FOLLOW_LINK_TIP) },
      leave: () => { this.hoveredLink = undefined; tip(undefined) },
      allowNonHttpProtocols: true,
    }
    term.onData(data => {
      if (!this.slotId) return
      if (this.host.observes && isFocusReport(data)) return // which pane has the front is the computer's to tell
      // Mouse movement with no button (a program with mouse mode on gets one report per pointer move) is not use of the
      // pane: it never resumes a suspended pane, is dropped while suspended or resuming (it must not reach the agent when it
      // returns), and while the agent is up it goes through without renewing the pane's last use.
      if (isMouseMotion(data) || isFocusReport(data)) { // focus reports (CSI I / CSI O) likewise (suspend.ts)
        if (!this.host.isSuspended?.(this.slotId)) window.tether.notice({ t: 'input', slotId: this.slotId, data })
        return
      }
      if (this.host.takeInput?.(this.slotId, data)) return
      perfKey(this.slotId)
      if (PROBE) window.tether.notice({ t: 'input', slotId: this.slotId, data, probe: startProbe(++probeSeq) }) // renderer-send stamp
      else window.tether.notice({ t: 'input', slotId: this.slotId, data })
    })
    // xterm calls this for keydown, keypress and keyup of the same chord: a command is decided on keydown only.
    // What is handled here is also prevented, so Chromium's own copy/paste on the textarea never runs on top
    // of it (a native paste would reach xterm's `paste` listener and paste twice; a native copy would overwrite
    // the clipboard with the selection xterm has just cleared).
    term.attachCustomKeyEventHandler(ev => {
      if (ev.type !== 'keydown') return true
      const command = paneShortcutOf(ev, term.hasSelection())
      if (command) {
        ev.preventDefault()
        if (command === 'copy') this.copy()
        else void this.paste(command === 'paste-or-raw')
        return false
      }
      const handled = this.host.onKey(ev, this)
      if (handled) ev.preventDefault()
      return !handled
    })
    if (this.host.observes) answerNothing(term)
    term.parser.registerOscHandler(PANE_SHOWN_OSC, () => { this.shownMark(); return true })
    // OSC 52 from the program (Claude, tmux, neovim's clipboard provider): straight to the Windows clipboard.
    term.parser.registerOscHandler(52, data => {
      const text = decodeOsc52(data)
      if (text !== undefined) window.tether.writeClipboard(text)
      return true
    })
  }

  init(params: GroupPanelPartInitParameters): void {
    this.slotId = String(params.params.slotId ?? params.api.id)
    this.element.dataset.slotId = this.slotId
    this.layoutTitle = params.title
    this.hint = hintParam(params.params)
    this.setDetails(detailsOpen(params.params))
    this.faceId = faceParam(params.params)
    params.api.onDidParametersChange(p => { if ('details' in p) this.setDetails(detailsOpen(p)); this.faceId = faceParam(p); this.syncFace() })
    // The chrome (header, loading skeleton) paints now, from the layout's hint if the daemon has not answered.
    this.render()
    // Keyboard focus follows the active panel. dockview may activate the panel before this init runs,
    // so the current state is applied too (deferred: the element is not laid out yet).
    this.api = params.api
    followActive(params.api, () => this.followFocus())
    this.syncFoot()
    void this.boot()
  }

  /** The tab title and the hint the layout file carried (the header before the daemon answers). */
  private layoutTitle: string | undefined
  private hint: PaneHint | undefined

  /**
   * The observers watch the terminal's host (it outlives every xterm) once the font is loaded; once the daemon is ready
   * the pane is booted and `syncMount()` decides. A live pane mounts and attaches even as a hidden tab (zero size): its
   * scrollback must land and `data` must flow whether or not it is visible. Fits only send `resize` afterwards.
   */
  private async boot(): Promise<void> {
    await this.host.fontsReady()
    if (this.disposed) return
    this.observer = new ResizeObserver(() => this.scheduleFit())
    this.observer.observe(this.termHost)
    this.visibility = new VisibilityReporter(this.termHost, visible => {
      this.inView = visible
      this.syncMount()
      this.addons?.setVisible(visible)
      // Back in view, with the renderer in view: measure again (layout may have changed while out of view), once the
      // output it missed is written (PANE_SHOWN_MARK).
      if (!visible) this.awaitingShown = true
      else this.fitWhenShown()
      window.tether.panelVisible?.(this.slotId, visible)
    })
    await this.host.daemonReady()
    if (this.disposed) return
    this.booted = true
    this.syncMount()
    this.syncFace()
  }

  /** Mounts or releases the xterm by the rule in the class comment; nothing before boot or after dispose. */
  private syncMount(): void {
    if (!this.booted || this.disposed || this.host.faceFor) return
    // A pane whose slot waits has nothing to attach to: the xterm comes with the slot.
    const waits = !this.host.getSlot(this.slotId) && this.host.waitingOf?.(this.slotId) !== undefined
    const want = !waits && (this.live || this.inView || this.loan !== undefined)
    if (want && !this.term) this.mountTerm()
    else if (!want && this.term) this.unmountTerm()
  }

  /**
   * The xterm for a reader that needs the buffer (test hooks, a paste), mounted now if it was released; the next
   * `syncMount()` releases it again when the pane is still parked and out of view. Undefined before boot and once disposed.
   */
  terminal(): Terminal | undefined {
    if (!this.term && this.booted && !this.disposed && !this.host.faceFor) this.mountTerm()
    return this.term
  }

  /**
   * A new xterm with the current appearance at the pty's last size (so the scrollback does not repaint at 80 columns
   * when the host is not measured yet), opened in the host and attached: tetherd sends the ring back.
   */
  private mountTerm(): void {
    const term = createTerminal(this.host.getAppearance(), this.host.getScheme(), { size: this.lastSize })
    this.term = term
    this.addons = new TerminalAddons(term)
    this.wireTerm(term)
    term.open(this.termHost)
    this.opened = true
    this.addons.setVisible(this.inView) // out of view, WebGL waits for the "in view" report
    this.loadRenderer()
    this.ensureFont()
    this.scheduleFit()
    const api = this.api
    if (api?.isActive) focusIfStillActive(api, () => this.followFocus())
    void this.attach()
  }

  /**
   * Releases the xterm and its addons; the pane detaches in tetherd (no output is owed to it now: the next mount's
   * attach brings the whole ring). An attach in flight is detached too and its reply is dropped by the generation.
   */
  private unmountTerm(): void {
    const term = this.term
    if (!term) return
    this.gen++
    if (this.graceTimer) { clearTimeout(this.graceTimer); this.graceTimer = undefined }
    if ((this.attached || this.attaching) && this.slotId) void window.tether.request({ t: 'detach', slotId: this.slotId })
    this.attaching = undefined
    this.attached = false
    this.ready = false
    this.opened = false
    this.hoveredLink = undefined
    this.addons?.dispose()
    term.dispose()
    this.term = undefined
    this.addons = undefined
    this.renderLoading()
  }

  /**
   * Expands or collapses the header. The terminal refits when the height transition ends (and while it runs,
   * through the ResizeObserver); with reduced motion there is no transition, so it refits right away.
   */
  private setDetails(open: boolean): void {
    if (this.element.dataset.details === String(open)) return
    this.element.dataset.details = String(open)
    this.details.inert = !open
    this.details.setAttribute('aria-hidden', String(!open))
    this.scheduleFit()
    if (!this.detailsEnd) {
      this.detailsEnd = ev => { if (ev.target === this.details) this.scheduleFit() }
      this.details.addEventListener('transitionend', this.detailsEnd)
    }
  }
  private detailsEnd: ((ev: TransitionEvent) => void) | undefined

  /** The face the params ask for (`face`); shown once the pane booted and an extension registered it. */
  private faceId: string | undefined
  /** The face in place of the terminal: its host element, its own visibility report, and the view while on screen. */
  private face: { id: string; provider: PaneFace; host: HTMLElement; reporter: VisibilityReporter; view: PaneFaceView | undefined } | undefined

  /**
   * Puts the face the params ask for in place of the terminal, or the terminal back. The terminal under a face is hidden
   * (visibility), so its report says "out of view": no output reaches it and its WebGL goes, as for any hidden pane. The face's
   * view lives only while its host is on screen (its own report, with the same delay before hiding).
   */
  syncFace(): void {
    if (this.disposed || !this.booted) return
    if (this.host.faceFor) this.faceId = this.host.faceFor(this.slotId)
    const provider = this.faceId ? this.host.faceOf?.(this.faceId) : undefined
    if (this.face && (this.face.id !== this.faceId || this.face.provider !== provider)) this.dropFace()
    if (!provider || this.face || !this.faceId) return
    const host = document.createElement('div')
    host.className = 'panel-face'
    host.dataset.face = this.faceId
    this.body.insertBefore(host, this.overlay)
    this.body.classList.add('faced')
    const face: NonNullable<TerminalPanel['face']> = { id: this.faceId, provider, host, view: undefined, reporter: undefined as unknown as VisibilityReporter }
    face.reporter = new VisibilityReporter(host, visible => {
      if (this.face !== face) return
      if (visible && !face.view) {
        try { face.view = provider.mount(host, this.slotId) } catch (e) { console.error('panes.setFace mount', e); return }
        if (this.api?.isActive) this.followFocus()
      } else if (!visible && face.view) this.unmountFace(face)
    })
    this.face = face
    this.visibility?.refresh()
  }

  private unmountFace(face: NonNullable<TerminalPanel['face']>): void {
    const view = face.view
    face.view = undefined
    try { view?.dispose() } catch (e) { console.error('panes.setFace dispose', e) }
    face.host.replaceChildren()
  }

  /** The face goes and the terminal comes back (it reports "in view" again and refits when shown). */
  private dropFace(): void {
    const face = this.face
    if (!face) return
    this.face = undefined
    this.unmountFace(face)
    face.reporter.dispose()
    face.host.remove()
    this.body.classList.remove('faced')
    if (this.disposed) return
    this.visibility?.refresh()
    if (this.api?.isActive) this.followFocus()
  }

  /** The extension's foot under the terminal: its host element, its own visibility report, and the view while on screen. */
  private foot: { placed: PlacedFoot; host: HTMLElement; reporter: VisibilityReporter; view: PaneFootView | undefined } | undefined

  /**
   * Draws the foot the host has for this pane, or takes it away. It goes after the body, in the flow: the terminal gives it the
   * room and refits, and the peek card, which borrows the body alone, leaves it in the tab. Its view lives as a face's does.
   */
  syncFoot(): void {
    if (this.disposed || this.foot?.placed === this.host.footOf?.(this.slotId)) return
    const hadKeyboard = this.dropFoot()
    const placed = this.host.footOf?.(this.slotId)
    if (!placed) { if (hadKeyboard) this.focus(); return }
    const host = document.createElement('div')
    host.className = 'panel-foot'
    host.addEventListener('focusin', () => { placed.keyboard = true })
    this.element.append(host)
    const foot: NonNullable<TerminalPanel['foot']> = { placed, host, view: undefined, reporter: undefined as unknown as VisibilityReporter }
    // The pane is what is watched: a foot not mounted yet has no height, so it would never be reported on screen.
    foot.reporter = new VisibilityReporter(this.element, visible => {
      if (this.foot !== foot) return
      if (visible && !foot.view) {
        const takes = placed.keyboard && this.api?.isActive && (this.host.isCurrentPane?.(this.slotId) ?? true)
        try { foot.view = placed.foot.mount(host, this.slotId) } catch (e) {
          console.error('panes.setFoot mount', e)
          host.replaceChildren()
          placed.keyboard = false // the terminal gets it
        }
        if (takes) this.followFocus()
      } else if (!visible && foot.view) this.unmountFoot(foot)
    })
    this.foot = foot
  }

  private unmountFoot(foot: NonNullable<TerminalPanel['foot']>): void {
    const view = foot.view
    foot.view = undefined
    try { view?.dispose() } catch (e) { console.error('panes.setFoot dispose', e) }
    foot.host.replaceChildren()
  }

  /** The foot leaves the pane; whether the keyboard was in it. */
  private dropFoot(): boolean {
    const foot = this.foot
    if (!foot) return false
    const hadKeyboard = foot.host.contains(document.activeElement)
    this.foot = undefined
    this.unmountFoot(foot)
    foot.reporter.dispose()
    foot.host.remove()
    return hadKeyboard
  }

  /** The pane's request (pane-requests.ts) goes under the status bar, in the flow: the terminal gives it the room and refits. */
  dockRequest(request: HTMLElement): void { this.details.after(request) }

  /** Current slot state applied to the header and the overlay (on init and on every `state` event). */
  render(): void {
    const s = this.host.getSlot(this.slotId)
    if (!s) {
      this.headerKey = '' // the hint or the error below writes the bar: the next real state draws it again
      if (!this.host.isDaemonReady()) this.renderHint()
      else {
        const waiting = this.host.waitingOf?.(this.slotId)
        if (waiting) this.setStatus('exited', 'à espera')
        else this.setStatus('error', 'desconhecido')
        this.showOverlay(waiting ?? UNKNOWN)
      }
      this.renderLoading()
      this.live = false
      this.syncMount()
      if (this.host.faceFor) this.syncFace()
      return
    }
    const startError = this.host.getStartError(this.slotId)
    const pending = this.host.isStartPending(this.slotId)
    let status = effectiveStatus(s)
    if (startError?.code === 'unconfirmed') status = 'unconfirmed'
    else if (startError && status === 'exited') status = 'error'
    else if (pending && status === 'exited') status = 'starting'
    const asleep = !!this.host.isAsleep?.(this.slotId)
    const suspended = !!this.host.isSuspended?.(this.slotId) && !asleep
    const att = this.host.attentionOf?.(this.slotId) ?? { level: s.attention, lines: attentionLines(s.attention, [], s.attentionHeld) }
    // An attention that waits for an agent owner: the diamond and the bell in the owner's colour, in place of the orange (seal-rules.ts routedAttention).
    const routed = routedAttention(s, id => { const o = this.host.getSlot(id); return o ? panelTitle(o) : undefined }, att.level)
    const bellTip = routed ? routed.tooltip : att.lines.join('\n')
    // The header is drawn only when what it shows changed: a state event that moved only memory leaves it alone.
    const key = headerKey(s, { status, attentionLevel: att.level, attentionLines: att.lines, routed, suspended, asleep })
    if (key !== this.headerKey) {
      this.headerKey = key
      // The profile is plain text; "Trocar perfil…" is the pinned action. Both show on every agent panel, and on a shell only when it has a profile.
      const profileLabel = s.profileName ?? (s.profileId ? `${s.profileId} (apagado)` : NO_PROFILE_LABEL)
      this.head.profile.textContent = profileLabel
      this.head.profile.classList.toggle('none', !s.profileName)
      const profileTip = s.profileName ? `Perfil de lançamento: ${s.profileName}` : s.profileId ? `O perfil ${s.profileId} foi apagado; o painel usa a cópia guardada dos argumentos` : 'Sem perfil de lançamento: só os argumentos do painel'
      this.head.profile.title = profileTip
      const showProfile = !(s.kind === 'shell' && !s.profileId)
      this.head.profile.hidden = !showProfile
      this.showProfile(showProfile)
      this.head.unsafe.hidden = !s.unsafe
      this.head.ronda.hidden = !s.ronda
      if (s.ronda) {
        this.head.ronda.lastElementChild!.textContent = rondaLabel(s.ronda)
        const tip = rondaTooltip(s.ronda)
        this.head.ronda.title = tip
        this.head.ronda.setAttribute('aria-label', tip)
        this.head.ronda.classList.toggle('due', !!s.ronda.due)
        this.head.ronda.classList.toggle('busy', s.turn === 'busy')
      }
      this.head.cwd.textContent = s.cwd
      this.head.cwd.title = s.cwd
      this.head.bell.hidden = !att.level && !routed
      this.head.bell.className = `bell${att.level ? ` ${att.level}` : routed ? ' routed' : ''}`
      if (routed) this.head.bell.style.setProperty('--attn-hue', String(routed.hue)); else this.head.bell.style.removeProperty('--attn-hue')
      this.head.bell.title = bellTip
      this.head.bell.setAttribute('aria-label', bellTip)
      const suspended = !!this.host.isSuspended?.(this.slotId) && !this.host.isAsleep?.(this.slotId)
      if (s.restarting) this.setStatus('starting', 'reiniciando…')
      else if (status === 'exited' && asleep) this.setStatus(status, 'hibernada')
      else if (status === 'exited' && suspended) this.setStatus('suspended', SUSPENDED_TIP)
      else if (status === 'starting' && suspended) this.setStatus(status, RESUMING_LABEL)
      else this.setStatus(status, STATUS_LABEL[status])
      this.element.dataset.status = status
  
    }
    const err = s.status === 'error' && s.error ? s.error : startError
    // An agent whose extension is off here: the pane keeps its place and says so (the daemon may still run it).
    if (isAgentUnavailable(s.kind)) this.showOverlay(errorOverlay(s, { code: 'agent-unavailable', message: `O agente ${s.kind} não está disponível neste app (extensão desligada ou ausente); o painel continua guardado.` }))
    else if (status === 'unconfirmed') this.showOverlay(unconfirmedOverlay(s))
    else if (status === 'error' && err) this.showOverlay(errorOverlay(s, err))
    else if (status === 'exited' && suspended) this.overlay.hidden = true // the last screen stays in view; any use resumes
    else if (status === 'exited') this.showOverlay(this.host.isAsleep?.(this.slotId) ? asleepOverlay(s) : exitedOverlay(s))
    else this.overlay.hidden = true
    const away = this.overlay.hidden ? elsewhereNotice(s)?.running : undefined
    this.elsewhereSign.hidden = !away
    if (away && this.elsewhereSign.textContent !== away) this.elsewhereSign.textContent = away
    const sign = suspended && (status === 'exited' || status === 'starting')
    if (this.suspendedSign.hidden !== !sign) this.suspendedSign.hidden = !sign
    const resuming = sign && status === 'starting'
    this.suspendedSign.classList.toggle('resuming', resuming)
    const signText = this.suspendedSign.lastElementChild!
    const label = resuming ? RESUMING_LABEL : SUSPENDED_LABEL
    if (signText.textContent !== label) signText.textContent = label
    this.renderLoading()
    this.live = !isAgentUnavailable(s.kind) && (status === 'starting' || status === 'running' || !!s.restarting)
    this.syncMount()
    if (this.host.faceFor) this.syncFace() // it goes by the pane's kind
  }

  /** The status bar from the layout's hint, before the daemon answers: folder, profile, unsafe. */
  private renderHint(): void {
    const hint = this.hint
    const showProfile = !!hint && !(hint.kind === 'shell' && !hint.profileName)
    this.head.profile.textContent = hint?.profileName ?? NO_PROFILE_LABEL
    this.head.profile.classList.toggle('none', !hint?.profileName)
    this.head.profile.hidden = !showProfile
    this.showProfile(showProfile)
    this.head.unsafe.hidden = !hint?.unsafe
    this.head.ronda.hidden = true
    this.head.bell.hidden = true
    this.head.cwd.textContent = hint?.cwd ?? ''
    this.head.cwd.title = hint?.cwd ?? ''
    this.setStatus('starting', 'conectando…')
    this.element.dataset.status = 'starting'
    this.overlay.hidden = true
  }

  /** The loading skeleton for the current stage; a quick fade when the terminal (or an overlay) takes over. */
  private renderLoading(): void {
    const stage = loadingStage({
      daemonReady: this.host.isDaemonReady(),
      slot: this.host.getSlot(this.slotId),
      startPending: this.host.isStartPending(this.slotId),
      startError: this.host.getStartError(this.slotId) !== undefined,
      queuePosition: this.host.queuePosition(this.slotId),
      ready: this.ready || this.host.faceFor !== undefined,
    })
    const root = this.loading.root
    if (stage) {
      if (this.fadeTimer) { clearTimeout(this.fadeTimer); this.fadeTimer = undefined }
      root.classList.remove('leaving')
      root.hidden = false
      root.dataset.stage = stage.id
      const key = `${stage.icon}|${stage.text}`
      if (key !== this.loadingKey) {
        this.loadingKey = key
        setIcon(this.loading.icon, stage.icon)
        this.loading.text.textContent = stage.text
      }
      return
    }
    if (root.hidden || root.classList.contains('leaving')) return
    this.loadingKey = ''
    root.classList.add('leaving')
    this.fadeTimer = setTimeout(() => { this.fadeTimer = undefined; root.hidden = true; root.classList.remove('leaving') }, LOADING_FADE_MS)
  }

  /** The terminal has something to show: the loading skeleton fades out. */
  private markReady(): void {
    if (this.graceTimer) { clearTimeout(this.graceTimer); this.graceTimer = undefined }
    if (this.ready) return
    this.ready = true
    this.renderLoading()
  }

  private setStatus(status: string, label: string): void {
    // Icon only: the label is the tooltip and the accessible name.
    this.head.status.className = `status ${status}`
    this.head.status.title = label
    this.head.status.setAttribute('aria-label', label)
    this.head.status.replaceChildren(icon('circle-fill', 'status-dot'))
  }

  /** The overlay re-renders on every state event; the same situation is left alone (focus and arrows stay put). */
  private overlayKey = ''

  private showOverlay(spec: OverlaySpec): void {
    const key = JSON.stringify(spec)
    if (!this.overlay.hidden && key === this.overlayKey) return
    this.overlayKey = key
    this.overlay.replaceChildren()
    this.overlay.className = `panel-overlay ${spec.tone}`
    const card = document.createElement('div'); card.className = 'card'
    card.setAttribute('role', 'group')
    card.setAttribute('aria-label', spec.title)
    const head = document.createElement('header')
    const badge = document.createElement('span'); badge.className = 'badge'; badge.append(icon(spec.icon))
    const h = document.createElement('h3'); h.textContent = spec.title
    head.append(badge, h)
    const p = document.createElement('p'); p.textContent = spec.text
    card.append(head, p)
    if (spec.choices.length) {
      const def = spec.choices.find(c => c.tone === 'safe')?.id
      const choices = renderChoices(spec.choices, id => this.host.onAction(this.slotId, id as PanelAction), { defaultId: def })
      for (const b of choices.querySelectorAll<HTMLButtonElement>('button.choice')) b.dataset.action = b.dataset.choice
      choices.addEventListener('keydown', ev => { roveWithArrows(choices, ev) })
      card.append(choices)
    }
    this.overlay.append(card)
    this.overlay.hidden = false
  }

  /**
   * Live output. Without an xterm (or before the attach reply) it is dropped: the next mount's attach brings the whole
   * ring, and output only reaches a pane after its attach reply, so the ring and the live stream never overlap.
   */
  write(data: string): void {
    const term = this.term
    if (!this.attached || !term) return
    term.write(data)
    if (data.startsWith(TERMINAL_RESET)) { this.rebuilt = true; this.scheduleFit() }
    if (!this.ready && data.length > 0) this.markReady()
  }

  /**
   * Focuses the xterm when there is one; a pane that mounts while active takes the focus then (mountTerm). The foot comes first
   * when it had the keyboard last; not mounted yet, it takes the focus when it mounts (syncFoot), and the terminal does not.
   */
  focus(): void {
    if (this.foot?.placed.keyboard && !this.loan) {
      try { this.foot.view?.focus() } catch (e) { console.error('panes.setFoot focus', e) }
    } else if (this.face?.view) this.face.view.focus()
    else this.term?.focus()
  }

  /** The focus that comes by itself (activation, a new xterm), unlike the one the person asks for. */
  private followFocus(): void {
    // Every frame of a desk has an active pane: on a screen that keeps its own front (afar.ts), only the one in front takes it.
    if (this.host.observes && !this.host.isCurrentPane?.(this.slotId)) return
    if (!this.host.renameHoldsKeyboard()) this.focus()
  }

  private loadRenderer(): void {
    this.addons?.start(this.host.getAppearance())
  }

  /**
   * The renderer loads the appearance's font before any panel exists, so xterm measures the real glyphs.
   * Should a panel still open with the font not ready (a face evicted, a slow disk), it is loaded now and
   * the options are reapplied so the cells are measured again.
   */
  private ensureFont(): void {
    const appearance = this.host.getAppearance()
    if (terminalFontsLoaded(appearance)) return
    void loadTerminalFonts(appearance).then(() => {
      if (this.term?.element === undefined) return
      this.setAppearance(this.host.getAppearance(), this.host.getScheme(), { remeasure: true })
    })
  }

  /**
   * Repaints the terminal with the appearance's palette for the scheme and its font; refits (scrollback kept). A pane
   * without an xterm is skipped: the next mount reads the appearance in force.
   */
  setAppearance(appearance: TerminalAppearance, scheme: ColorScheme, opts: { remeasure?: boolean } = {}): void {
    const term = this.term
    if (!term) return
    // xterm only measures again when a font option changes: a font that loaded after `open()` needs the nudge.
    if (opts.remeasure) term.options.fontFamily = 'monospace'
    applyAppearance(term, appearance, scheme)
    this.addons?.update(appearance)
    term.refresh(0, term.rows - 1)
    this.viewCell = undefined // the font may have changed the cell: out of view, wait to measure in view again
    viewMetrics = undefined
    this.scheduleFit()
  }

  /**
   * Pastes the clipboard text through xterm (bracketed paste when the program asked for it). With no text and
   * `rawWhenEmpty`, the image-paste key goes to the process instead: Claude Code pastes an image from the
   * clipboard when it receives it (^V on macOS/Linux, Alt+V = ESC v on Windows, where ^V is ignored), and a
   * screenshot in the clipboard has no text form.
   */
  async paste(rawWhenEmpty = false): Promise<void> {
    const text = await window.tether.readClipboard()
    if (text) this.terminal()?.paste(text)
    else if (rawWhenEmpty && this.slotId && !this.host.takeInput?.(this.slotId, IMAGE_PASTE_KEY)) window.tether.notice({ t: 'input', slotId: this.slotId, data: IMAGE_PASTE_KEY })
  }

  /** Types raw bytes into the terminal's pty (same path as keyboard input). */
  sendInput(data: string): void {
    if (this.slotId && !this.host.takeInput?.(this.slotId, data)) window.tether.notice({ t: 'input', slotId: this.slotId, data })
  }

  /** Copies the selection to the clipboard and clears it; nothing without a selection. */
  copy(): void {
    // A released xterm has no selection, and a new one would not either: nothing to copy without one.
    const term = this.term
    if (!term?.hasSelection()) return
    window.tether.writeClipboard(term.getSelection())
    term.clearSelection()
  }

  /**
   * Re-attach after a daemon reconnect: replaces the screen by the daemon's scrollback (an empty ring after tetherd
   * restarted leaves an empty screen). Without an xterm there is nothing to do: the next mount attaches.
   */
  async reattach(): Promise<void> {
    const term = this.term
    if (!this.opened || !term) return // the next mount (or boot) attaches
    this.gen++
    this.attaching = undefined
    this.attached = false
    this.ready = false
    term.reset()
    this.render()
    if (this.term !== term) return // render() released it (parked, out of view)
    await this.attach()
  }

  private scheduleFit(): void {
    if (this.fitTimer) clearTimeout(this.fitTimer)
    this.fitTimer = setTimeout(() => { this.fitTimer = undefined; this.applyFit() }, 40)
  }

  /** The grid for the xterm's box, measured with the cell of the renderer in view (term-grid.ts); undefined: do not measure. */
  private measure(term: Terminal): { cols: number; rows: number } | undefined {
    const el = term.element
    const parent = el?.parentElement
    if (!el || !parent) return undefined
    const dims = (term as unknown as { _core?: { _renderService?: { dimensions?: { css: { cell: Cell } } } } })._core?._renderService?.dimensions
    const pick = measuringCell(this.inView, dims?.css.cell, this.viewCell)
    this.viewCell = pick.keep
    if (!pick.cell) return undefined
    const ps = window.getComputedStyle(parent)
    const es = window.getComputedStyle(el)
    const box: TermBox = {
      width: parseInt(ps.getPropertyValue('width')),
      height: parseInt(ps.getPropertyValue('height')),
      padLeft: parseInt(es.getPropertyValue('padding-left')),
      padRight: parseInt(es.getPropertyValue('padding-right')),
      padTop: parseInt(es.getPropertyValue('padding-top')),
      padBottom: parseInt(es.getPropertyValue('padding-bottom')),
      scrollbar: term.options.scrollback === 0 ? 0 : (term.options.overviewRuler?.width || DEFAULT_SCROLL_BAR_WIDTH),
    }
    if (this.inView) rememberViewMetrics(box, pick.cell, parent)
    return gridFor(box, pick.cell)
  }

  /**
   * The grid this terminal shows in view, measured now: a new tab born in its group gets the same box and the same cell, so
   * its pty can be born at this grid (`create` with cols/rows). Undefined when it is out of view or has not measured yet.
   * Reads layout: call it on a gesture, before any write.
   */
  viewGrid(): Grid | undefined {
    const term = this.term
    if (!term || !this.inView || !this.measured || !this.termHost.isConnected || this.termHost.clientHeight === 0) return undefined
    return this.measure(term)
  }

  /** Shown: fits now, or after PANE_SHOWN_MARK when it was out of view (at most SHOWN_MARK_WAIT_MS later). */
  private fitWhenShown(): void {
    if (!this.awaitingShown) { this.scheduleFit(); return }
    if (this.shownTimer) clearTimeout(this.shownTimer)
    this.shownTimer = setTimeout(() => { this.shownTimer = undefined; this.shownMark() }, SHOWN_MARK_WAIT_MS)
  }

  /** The xterm parsed PANE_SHOWN_MARK: what the pane missed is written, so it fits to its box (not while out of view again). */
  private shownMark(): void {
    if (!this.inView) return
    if (this.shownTimer) { clearTimeout(this.shownTimer); this.shownTimer = undefined }
    this.awaitingShown = false
    this.scheduleFit()
  }

  private applyFit(): void {
    const term = this.term
    if (!term || !this.termHost.isConnected || this.termHost.clientHeight === 0) return
    if (!this.inView || this.awaitingShown) return // out of view it keeps its grid; shown, it waits for PANE_SHOWN_MARK
    if (this.host.observes) return // the pty's size is the PC's: the xterm keeps it (ptyResized), whatever its box
    const grid = this.measure(term)
    if (!grid) return
    this.measured = true
    if (grid.cols !== term.cols || grid.rows !== term.rows) term.resize(grid.cols, grid.rows)
    if (!this.attached) return // attach() in flight: it schedules a fit when done
    const { cols, rows } = term
    if (this.rebuilt) {
      // The ring keeps only its tail, so the rebuilt screen may miss what the program drew once (a footer): a size with
      // one row less, then the real one, makes the pty signal it (the same size signals nothing) and it redraws.
      this.rebuilt = false
      this.lastSize = { cols, rows }
      this.sendSize({ cols, rows: rows > 1 ? rows - 1 : rows + 1 })
      if (this.redrawTimer) clearTimeout(this.redrawTimer) // rebuilt again within a gap: one gap, from now
      this.redrawTimer = setTimeout(() => this.endRedraw(), REDRAW_GAP_MS)
      return
    }
    if (this.redrawTimer && cols === this.lastSize.cols && rows === this.lastSize.rows) return // the gap runs; endRedraw restores
    if (!this.forceResize && cols === this.lastSize.cols && rows === this.lastSize.rows) return
    this.forceResize = false
    this.lastSize = { cols, rows }
    this.sendSize({ cols, rows })
  }

  /** The one way a size reaches the pty; none from a screen that only observes it. */
  private sendSize(size: { cols: number; rows: number }): void {
    if (this.host.observes) return
    void window.tether.request({ t: 'resize', slotId: this.slotId, ...size })
  }

  /** The pty of a slot this screen observes changed size (tetherd's `resized`): the xterm draws at it. */
  ptyResized(cols: number, rows: number): void {
    if (!this.host.observes || cols <= 0 || rows <= 0) return
    this.lastSize = { cols, rows }
    if (this.term && (this.term.cols !== cols || this.term.rows !== rows)) this.term.resize(cols, rows)
  }

  /** The redraw's gap ended (or the pane goes): the pty takes the size measured now, or the last one sent out of view. */
  private endRedraw(): void {
    if (!this.redrawTimer) return
    clearTimeout(this.redrawTimer)
    this.redrawTimer = undefined
    this.forceResize = true
    if (!this.disposed) this.applyFit()
    if (!this.forceResize || !this.slotId) return // applyFit sent the measured size
    this.forceResize = false
    this.sendSize(this.lastSize)
  }

  /** Whether the terminal is lent to the peek card right now. */
  get isLent(): boolean { return this.loan !== undefined }

  /**
   * Lends the terminal to the peek card: the body (the same xterm, with its scrollback, selection and scroll position; no
   * new attach, no detach) leaves the pane and `notice` takes its place. The caller mounts the returned body elsewhere;
   * the fit, the pty size and the visibility follow it there. `lost` runs if the pane is disposed while lent (closed,
   * moved, its desk hibernated): the caller drops the body then, and nothing is given back.
   */
  lend(notice: HTMLElement, lost: () => void): HTMLElement {
    if (this.loan) throw new Error(`terminal ${this.slotId} is already lent`)
    this.loan = { notice, lost }
    this.syncMount() // a parked pane out of view mounts for the card
    this.body.replaceWith(notice)
    this.afterMove()
    return this.body
  }

  /**
   * The terminal comes back from the peek card, in place of the notice: it refits to the pane and sends its size to the
   * pty even if unchanged by `lastSize` (another view may have left the pty at another size). A pane hidden right now
   * fits when it shows (the ResizeObserver), with the size still forced. Nothing once disposed.
   */
  takeBack(): void {
    const loan = this.loan
    if (!loan || this.disposed) return
    this.loan = undefined
    if (loan.notice.parentNode) loan.notice.replaceWith(this.body)
    else this.element.insertBefore(this.body, this.foot?.host ?? null)
    this.forceResize = true
    this.afterMove()
    this.syncMount() // kept while the last report says in view; released when the pane is reported out of view
  }

  /** The body moved in the DOM: fit to the new place and say again whether it is on screen. */
  private afterMove(): void {
    this.scheduleFit()
    this.visibility?.refresh()
    this.face?.reporter.refresh()
    requestAnimationFrame(() => { if (!this.disposed) { this.visibility?.refresh(); this.face?.reporter.refresh() } })
  }

  private attach(): Promise<void> {
    if (this.attaching) return this.attaching
    const term = this.term
    if (!term) return Promise.resolve()
    const gen = this.gen
    // Measured: the pane's size goes with the attach. Not yet: no size, and tetherd leaves the pty as it is (answering its size).
    // A screen that observes never gives one: the pty stays at the size of whoever is looking at it.
    const size = this.host.observes ? { observe: true } : this.measured ? { cols: term.cols, rows: term.rows } : {}
    if (this.measured) this.lastSize = { cols: term.cols, rows: term.rows }
    this.visibility?.resend() // the main forgets visibility on a reload or reconnect: it must know before the attach
    this.attaching = window.tether.request({ t: 'attach', slotId: this.slotId, ...size }).then(reply => {
      // A reply for a released xterm (or one before a reattach) is dropped; the unmount already detached it.
      if (gen !== this.gen || this.term !== term || this.disposed) return
      this.attaching = undefined
      if (reply.t === 'error') {
        term.writeln(`\x1b[31mNão foi possível anexar ao slot: ${reply.message}\x1b[0m`)
        this.markReady()
        return
      }
      this.attached = true
      // The ring was written at the pty's size: the xterm takes it before the ring lands (a later fit resizes both).
      if (typeof reply.cols === 'number' && typeof reply.rows === 'number' && reply.cols > 0 && reply.rows > 0) {
        this.lastSize = { cols: reply.cols, rows: reply.rows }
        if (term.cols !== reply.cols || term.rows !== reply.rows) term.resize(reply.cols, reply.rows)
      }
      // In view, the ring is the whole screen up to now: nothing missed is still to come (a mark sent before the attach was dropped).
      if (this.inView) this.shownMark()
      if (reply.scrollback) {
        term.write(reply.scrollback)
        // Asked to redraw only when it is on screen: a pane attached out of view takes, once shown, the output it missed (the
        // host's delta, made at the old size, with the program's own erases and repaints); a size flick landing with that delta
        // in a live program swallowed paragraphs at its seam (app.print-hidden: a reload with the program writing in a hidden tab).
        this.rebuilt = this.inView
        this.markReady()
      }
      else {
        // An empty scrollback: wait for the first output; a running process that stays silent shows its terminal anyway.
        this.graceTimer = setTimeout(() => {
          this.graceTimer = undefined
          if (this.host.getSlot(this.slotId)?.status === 'running') this.markReady()
        }, FIRST_OUTPUT_GRACE_MS)
      }
      this.scheduleFit()
    })
    return this.attaching
  }

  /**
   * `detach: false` leaves the slot attached: another view of the same slot (a tab opened while the peek card showed it)
   * attached on its own, and a late detach would cut its output.
   */
  /** The status bar's actions as menu rows (the ids the pane's menu gives the same actions): the bar shows their pins. */
  private barEntries(): ContextMenuEntry[] {
    const id = (): string => this.slotId
    const rows: ContextMenuEntry[] = []
    if (this.profileShown) rows.push({ id: 'pane.switch-profile', icon: 'swap', label: SWITCH_PROFILE_TOOLTIP, pin: 'icon', run: () => { if (id()) this.host.onSwitchProfile(id()) } })
    rows.push(
      { id: 'pane.open-folder', icon: 'folder-open', label: OPEN_FOLDER_TOOLTIP, pin: 'icon', run: () => { if (id()) this.host.onOpenFolder(id()) } },
      { id: 'pane.copy-folder', icon: 'copy', label: COPY_FOLDER_TOOLTIP, pin: 'icon', run: () => { if (id()) this.host.onCopyFolder(id()) } },
    )
    return rows
  }

  private showProfile(on: boolean): void {
    if (on === this.profileShown) return
    this.profileShown = on
    this.head.bar.refresh()
  }

  dispose(opts: { detach?: boolean } = {}): void {
    this.dropFoot()
    this.dropFace()
    this.disposed = true
    if (this.slotId) this.host.onGone?.(this.slotId)
    this.head.bar.dispose()
    this.observer?.disconnect()
    this.visibility?.dispose()
    if (this.fitTimer) clearTimeout(this.fitTimer)
    this.endRedraw() // never leaves the pty one row short
    if (this.shownTimer) clearTimeout(this.shownTimer)
    if (this.graceTimer) clearTimeout(this.graceTimer)
    if (this.fadeTimer) clearTimeout(this.fadeTimer)
    if (this.attached && this.slotId && opts.detach !== false) void window.tether.request({ t: 'detach', slotId: this.slotId })
    this.attached = false
    this.attaching = undefined
    this.gen++
    this.addons?.dispose()
    this.term?.dispose()
    this.term = undefined
    this.addons = undefined
    // Disposed while lent: the borrower drops the body (it closes); there is nothing left to give back.
    const loan = this.loan
    this.loan = undefined
    loan?.lost()
  }
}
