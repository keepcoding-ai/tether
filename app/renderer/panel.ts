// One dockview panel = one slot: a header strip (agent, title, folder, status) over an xterm, plus an
// overlay for the states that need the user (unconfirmed binding, error, exited, queued).
// Attaches when its xterm mounts, streams `data`, sends `input`/`resize`, detaches when the xterm is released or on dispose.
import { agentTable, isAgentUnavailable } from './agent-ui.ts'
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer, ITabRenderer, TabPartInitParameters } from 'dockview-core'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import type { LinkTarget } from '../shared/links.ts'
import { FOLLOW_LINK_TIP, terminalLinkProvider } from './terminal-links.ts'
import { isModifierDown, isPeekModifier, openLink } from './link-open.ts'
import { showLinkMenu } from './link-menu.ts'
import { paneOfLink } from './link-menu-rules.ts'
import { linkTargetOfUrl } from '../shared/links.ts'
import { tabMark, tabMarkTip } from './turn-rules.ts'
import { attentionLines, routedAttention } from './seal-rules.ts'
import type { ErrorCode, SlotKind, SlotState, SlotStatus } from '../../src/daemon/protocol.ts'
import type { DialogChoice } from '../shared/dialog.ts'
import { terminalFontOptions, terminalTheme, type TerminalAppearance } from '../shared/terminal-theme.ts'
import type { ColorScheme } from '../shared/theme.ts'
import { renderChoices, roveWithArrows } from './dialog.ts'
import { decodeOsc52 } from './clipboard.ts'
import { createTabHeader } from './tab-header.ts'
import { icon, KIND_ICON, setIcon, type IconName } from './icons.ts'
import { rondaLabel, rondaTooltip } from './ronda-rules.ts'
import { afarTypingLeft } from './afar-rules.ts'
import { createAfarMark, type AfarMark } from './afar-mark.ts'
import { detailsOpen } from './pane-details.ts'
import { IS_MAC, paneShortcutOf, shortcutHint } from './shortcuts.ts'
import { folderName } from './situations.ts'
import { slotTitle } from '../shared/agent-info.ts'
import { loadingStage, type PaneHint } from './loading.ts'
import { isMouseMotion, NO_SUSPEND_TIP, RESUMING_LABEL, SUSPENDED_LABEL, SUSPENDED_TIP } from './suspend.ts'
import { applyAppearance, loadTerminalFonts, TerminalAddons, terminalFontsLoaded, type TerminalRenderer } from './terminal-theme.ts'
import { mountTabEmblem, setTabLetter } from './tab-emblems.ts'
import { letterOf } from './agent-identity-rules.ts'
import { agentHue } from '../shared/agent-color.ts'
import { focusIfStillActive, followActive, type ActivePanelApi } from './focus-follow.ts'
import { startProbe } from '../../src/core/perf-probe.ts'
import { perfKey } from './perf-collector.ts'

/** Key->echo probe: the main loads the page with ?probe when TETHER_PROBE=1. Off, a key costs one `if`. */
export const PROBE = new URLSearchParams(location.search).has('probe')
let probeSeq = 0

const IS_WINDOWS = typeof navigator !== 'undefined' && !IS_MAC && /Win/i.test(navigator.platform)
/** The key Claude Code reads as "paste the clipboard image": Alt+V (ESC v) on Windows, ^V elsewhere. */
const IMAGE_PASTE_KEY = IS_WINDOWS ? '\x1bv' : '\x16'

// The palette and the font come from the terminal appearance (app/shared/terminal-theme.ts: preset per
// scheme over the window background, bundled font, weight, size, line height, contrast 4.5). The host owns
// the current value; every panel is repainted through setAppearance when it or the scheme changes.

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
  })
  // Unicode 11 widths (emoji, symbols like ⏵), as Claude Code measures them; the default table is Unicode 6 and misplaces the cursor.
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  return term
}

export const KIND_LABEL: Record<SlotKind, string> = agentTable('Shell', ui => ui.label, n => n)
export const STATUS_LABEL: Record<SlotStatus, string> = {
  running: 'rodando',
  queued: 'na fila',
  starting: 'iniciando…',
  exited: 'encerrado',
  unconfirmed: 'não confirmado',
  error: 'erro',
}

export type SlotError = { code: ErrorCode; message: string }

/** What the user can do from a panel overlay. */
export type PanelAction = 'start' | 'resume' | 'new' | 'pick-folder' | 'close'

/**
 * The status the panel shows. The daemon reports a slot whose binding was inferred (not confirmed by the
 * agent) as `exited`; starting it is refused until the user chooses, so the panel treats it as `unconfirmed`.
 */
export function effectiveStatus(s: SlotState): SlotStatus {
  if (s.status === 'exited' && s.binding && !s.binding.confirmed) return 'unconfirmed'
  return s.status
}

/**
 * Text shown in the tab (next to the agent's icon): the slot name (chosen by the user: tab rename, CLI --name),
 * else the session title (set by the agent), else the folder name.
 */
export function panelTitle(s: SlotState): string {
  return slotTitle(s)
}

/** The unsafe marker (tab and header): the launch carries --dangerously-skip-permissions. */
export const UNSAFE_LABEL = 'sem restrições'
export const UNSAFE_TOOLTIP = 'Sem restrições: o Claude age sem pedir confirmação (--dangerously-skip-permissions).'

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

export function panelTooltip(s: SlotState): string {
  const lines = [panelTitle(s), `${KIND_LABEL[s.kind]} · ${STATUS_LABEL[effectiveStatus(s)]}`, `Pasta: ${s.cwd}`, `Slot: ${s.slotId}`]
  if (s.name && s.title) lines.push(`Título: ${s.title}`)
  if (!s.profileName && !s.profileId) lines.push(`Perfil: ${NO_PROFILE_LABEL}`)
  if (s.profileName) lines.push(`Perfil: ${s.profileName}`)
  else if (s.profileId) lines.push(`Perfil: ${s.profileId} (apagado)`)
  if (s.unsafe) lines.push(UNSAFE_TOOLTIP)
  if (s.restarting) lines.push('Reiniciando com o novo perfil…')
  if (s.binding?.sessionId) lines.push(`Sessão: ${s.binding.sessionId}`)
  if (s.error) lines.push(`Erro: ${s.error.message}`)
  return lines.join('\n')
}

/** A choice on a panel overlay: the same card as the dialog's, whose id is the panel action it fires. */
type OverlayChoice = DialogChoice & { id: PanelAction }

/** An in-panel situation: same structure as the dialog (icon, title, text, choices with consequences), inside the panel. */
interface OverlaySpec {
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
  return {
    icon: 'stop-circle', title: shell ? 'O shell terminou' : `${KIND_LABEL[s.kind]} terminou`, tone: 'info',
    text: shell ? 'Nenhum processo neste painel.' : 'Nenhum processo neste painel; a conversa está salva.',
    choices: [
      { id: 'start', icon: 'play', label: 'Iniciar de novo', consequence: shell ? 'Abre um shell novo na mesma pasta.' : 'Retoma a conversa deste slot.', tone: 'safe' },
      CLOSE,
    ],
  }
}

function asleepOverlay(s: SlotState): OverlaySpec {
  return {
    icon: 'eye-closed', title: 'Guia hibernada', tone: 'info',
    text: s.kind === 'shell' ? 'O shell foi parado para poupar a máquina.' : `O ${KIND_LABEL[s.kind]} foi parado para poupar a máquina. A conversa está salva e volta de onde parou.`,
    choices: [
      { id: 'start', icon: 'sun', label: 'Despertar', consequence: s.kind === 'shell' ? 'Abre um shell novo na mesma pasta.' : 'Retoma a conversa de onde parou.', tone: 'safe' },
      CLOSE,
    ],
  }
}

const UNKNOWN: OverlaySpec = {
  icon: 'x-circle', title: 'Slot desconhecido', tone: 'error', text: 'O tetherd não conhece mais este painel.',
  choices: [{ id: 'close', icon: 'x', label: 'Fechar painel', consequence: 'Só remove o painel: não há slot por trás dele.', tone: 'safe' }],
}

export interface PanelHost {
  getSlot(slotId: string): SlotState | undefined
  /** The seal a pane shows: the terminal's own merged with the extensions' (seal-rules.ts), and its tooltip lines. Without it, the slot's own. */
  attentionOf?(slotId: string): { level: 'done' | 'waiting' | undefined; lines: string[] }
  /** The person clicked the pane's seal: the extensions that raised one hear it (the core focuses the pane when none listens). */
  onSealClick?(slotId: string): void
  /** The error of the last refused `start` (cleared when the slot comes up). */
  getStartError(slotId: string): SlotError | undefined
  /** A `start` was sent and not answered yet: show "iniciando…" instead of "encerrado". */
  isStartPending(slotId: string): boolean
  /** The pane was hibernated on purpose: it shows "hibernada" and offers to wake it. */
  isAsleep?(slotId: string): boolean
  /** The app stopped the pane's idle agent to save resources (suspend.ts): it keeps its screen and resumes when used. */
  isSuspended?(slotId: string): boolean
  /** The person marked the pane "Não suspender": the tab wears a discreet pin. */
  isNoSuspend?(slotId: string): boolean
  /** The person's input before it goes to the pane: true when the host holds it (a suspended pane resuming). */
  takeInput?(slotId: string, data: string): boolean
  /** A click or a scroll in the pane's terminal (use of the pane; resumes a suspended one). */
  onUse?(slotId: string): void
  onAction(slotId: string, action: PanelAction): void
  /** The user renamed the tab; an empty name removes the custom name (the session title shows again). */
  onRename(slotId: string, name: string): void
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
  /** A path printed in the pane's terminal was Ctrl+clicked. */
  onOpenLink(slotId: string, target: LinkTarget): void
  /** The status-bar toggle at the tab strip's right end (and Ctrl+Shift+H): show or hide the pane's header. */
  onToggleDetails(slotId: string): void
  /** Right-click on a tab: the host shows the panel's context menu at the pointer. */
  onTabMenu(slotId: string, ev: MouseEvent): void
  /** The daemon answered and its slot list is loaded. */
  isDaemonReady(): boolean
  /** Resolves once the daemon is ready (the pane attaches then). */
  daemonReady(): Promise<void>
  /** Resolves once the terminal font is loaded: only the xterm waits for it, the chrome paints right away. */
  fontsReady(): Promise<void>
  /** 1-based place in the start queue, when known. */
  queuePosition(slotId: string): number | undefined
  /** The pane's terminal is lent to the peek card: its tab shows a discreet eye; the text is the eye's tooltip. */
  lentTip?(slotId: string): string | undefined
  /** Alt+click on the pane's tab: peek at it without activating the tab. */
  onPeek?(slotId: string): void
}

/** The hint the layout keeps in a pane's params (main.ts addPanel/updateHint), when there is one. */
function hintParam(params: Record<string, unknown> | undefined): PaneHint | undefined {
  const h = params?.hint as PaneHint | undefined
  return h && typeof h === 'object' && typeof h.kind === 'string' ? h : undefined
}

/** How long a running pane with an empty scrollback waits for its first output before showing the terminal anyway. */
const FIRST_OUTPUT_GRACE_MS = 1500
/** The loading skeleton's fade-out (matches the CSS transition). */
const LOADING_FADE_MS = 160

/** The status bar's profile text: the profile's name, or what its absence means. */
export const NO_PROFILE_LABEL = 'sem perfil'
export const SWITCH_PROFILE_TOOLTIP = 'Trocar perfil…'
export const OPEN_FOLDER_TOOLTIP = 'Abrir pasta no Explorer'
export const COPY_FOLDER_TOOLTIP = 'Copiar pasta'

/** How long a terminal must stay off screen before the main is told (a panel moved between groups is off screen for a moment). */
export const HIDE_DELAY_MS = 300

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
  private fit: FitAddon | undefined
  private readonly head: { status: HTMLElement; bell: HTMLElement; ronda: HTMLButtonElement; profile: HTMLElement; unsafe: HTMLElement; cwd: HTMLElement; openFolder: HTMLButtonElement; copyFolder: HTMLButtonElement; switchProfile: HTMLButtonElement }
  private readonly termHost: HTMLElement
  /** The link under the pointer right now (terminal-links.ts reports it), for the right-click menu and Alt+click. */
  private hoveredLink: LinkTarget | undefined
  private readonly details: HTMLElement
  private readonly overlay: HTMLElement
  /** The discreet "Suspensa" sign over a suspended pane's last screen. */
  private readonly suspendedSign: HTMLElement
  private readonly loading: { root: HTMLElement; icon: HTMLElement; text: HTMLElement }
  /** The xterm is open in the DOM (after the font loaded). */
  private opened = false
  private disposed = false
  /** Attached and showed its first output (or the grace period passed): the loading skeleton goes. */
  private ready = false
  private graceTimer: ReturnType<typeof setTimeout> | undefined
  private fadeTimer: ReturnType<typeof setTimeout> | undefined
  private loadingKey = ''
  private observer: ResizeObserver | undefined
  /** Tells the main when the terminal is on screen (hosted panes stop receiving output while off screen). */
  private visibility: VisibilityReporter | undefined
  private attached = false
  private attaching: Promise<void> | undefined
  private lastSize = { cols: 0, rows: 0 }
  /** The next fit sends its size to the pty even if `lastSize` says it did not change (a terminal given back by the peek card). */
  private forceResize = false
  private fitTimer: ReturnType<typeof setTimeout> | undefined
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
    const action = (name: string, ic: IconName, label: string, run: () => void): HTMLButtonElement => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'sb-action'; b.dataset.action = name
      b.title = label; b.setAttribute('aria-label', label); b.append(icon(ic))
      b.addEventListener('click', ev => { ev.stopPropagation(); run() })
      return b
    }
    const switchProfile = action('switch-profile', 'swap', SWITCH_PROFILE_TOOLTIP, () => { if (this.slotId) this.host.onSwitchProfile(this.slotId) })
    switchProfile.hidden = true
    const openFolder = action('open-folder', 'folder-open', OPEN_FOLDER_TOOLTIP, () => { if (this.slotId) this.host.onOpenFolder(this.slotId) })
    const copyFolder = action('copy-folder', 'copy', COPY_FOLDER_TOOLTIP, () => { if (this.slotId) this.host.onCopyFolder(this.slotId) })
    head.append(status, bell, profile, cwd, unsafe, ronda, extHead, spacer, switchProfile, openFolder, copyFolder)
    this.head = { status, bell, ronda, profile, unsafe, cwd, openFolder, copyFolder, switchProfile }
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
    body.append(this.termHost, loading, sign, this.overlay)
    this.body = body
    for (const type of ['pointerdown', 'wheel'] as const) body.addEventListener(type, () => { if (this.slotId) this.host.onUse?.(this.slotId) }, { passive: true, capture: true })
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

    // Right-click on a link opens the link's menu (link-menu.ts); Alt+click on a link to a pane peeks at it (xterm would take
    // the Alt+click to move the cursor, so it never sees that press). Anywhere else both are left to the terminal as before.
    this.termHost.addEventListener('contextmenu', ev => {
      const target = this.hoveredLink
      if (!target || !this.slotId) return
      if (showLinkMenu(ev.clientX, ev.clientY, target, { slotId: this.slotId })) { ev.preventDefault(); ev.stopPropagation() }
    })
    this.termHost.addEventListener('mousedown', ev => {
      const target = this.hoveredLink
      if (ev.button !== 0 || !target || !this.slotId || !isPeekModifier(ev) || !paneOfLink(target)) return
      ev.preventDefault(); ev.stopPropagation()
      openLink(target, { slotId: this.slotId, peek: true })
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
      // Mouse movement with no button (a program with mouse mode on gets one report per pointer move) is not use of the
      // pane: it never resumes a suspended pane, is dropped while suspended or resuming (it must not reach the agent when it
      // returns), and while the agent is up it goes through without renewing the pane's last use.
      if (isMouseMotion(data)) {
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
    params.api.onDidParametersChange(p => { if ('details' in p) this.setDetails(detailsOpen(p)) })
    // The chrome (header, loading skeleton) paints now, from the layout's hint if the daemon has not answered.
    this.render()
    // Keyboard focus follows the active panel. dockview may activate the panel before this init runs,
    // so the current state is applied too (deferred: the element is not laid out yet).
    this.api = params.api
    followActive(params.api, () => this.focus())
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
      window.tether.panelVisible?.(this.slotId, visible)
    })
    await this.host.daemonReady()
    if (this.disposed) return
    this.booted = true
    this.syncMount()
  }

  /** Mounts or releases the xterm by the rule in the class comment; nothing before boot or after dispose. */
  private syncMount(): void {
    if (!this.booted || this.disposed) return
    const want = this.live || this.inView || this.loan !== undefined
    if (want && !this.term) this.mountTerm()
    else if (!want && this.term) this.unmountTerm()
  }

  /**
   * The xterm for a reader that needs the buffer (test hooks, a paste), mounted now if it was released; the next
   * `syncMount()` releases it again when the pane is still parked and out of view. Undefined before boot and once disposed.
   */
  terminal(): Terminal | undefined {
    if (!this.term && this.booted && !this.disposed) this.mountTerm()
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
    this.fit = new FitAddon()
    term.loadAddon(this.fit)
    this.wireTerm(term)
    term.open(this.termHost)
    this.opened = true
    this.addons.setVisible(this.inView) // out of view, WebGL waits for the "in view" report
    this.loadRenderer()
    this.ensureFont()
    this.scheduleFit()
    const api = this.api
    if (api?.isActive) focusIfStillActive(api, () => this.focus())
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
    this.fit = undefined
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

  /** Current slot state applied to the header and the overlay (on init and on every `state` event). */
  render(): void {
    const s = this.host.getSlot(this.slotId)
    if (!s) {
      if (!this.host.isDaemonReady()) this.renderHint()
      else {
        this.setStatus('error', 'desconhecido')
        this.showOverlay(UNKNOWN)
      }
      this.renderLoading()
      this.live = false
      this.syncMount()
      return
    }
    const startError = this.host.getStartError(this.slotId)
    const pending = this.host.isStartPending(this.slotId)
    let status = effectiveStatus(s)
    if (startError?.code === 'unconfirmed') status = 'unconfirmed'
    else if (startError && status === 'exited') status = 'error'
    else if (pending && status === 'exited') status = 'starting'
    // The profile is plain text; "Trocar perfil…" is the pinned action. Both show on every agent panel, and on a shell only when it has a profile.
    const profileLabel = s.profileName ?? (s.profileId ? `${s.profileId} (apagado)` : NO_PROFILE_LABEL)
    this.head.profile.textContent = profileLabel
    this.head.profile.classList.toggle('none', !s.profileName)
    const profileTip = s.profileName ? `Perfil de lançamento: ${s.profileName}` : s.profileId ? `O perfil ${s.profileId} foi apagado; o painel usa a cópia guardada dos argumentos` : 'Sem perfil de lançamento: só os argumentos do painel'
    this.head.profile.title = profileTip
    const showProfile = !(s.kind === 'shell' && !s.profileId)
    this.head.profile.hidden = !showProfile
    this.head.switchProfile.hidden = !showProfile
    this.head.switchProfile.title = `${profileTip}\n${SWITCH_PROFILE_TOOLTIP}`
    this.head.switchProfile.setAttribute('aria-label', `Perfil: ${profileLabel} · ${SWITCH_PROFILE_TOOLTIP}`)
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
    const att = this.host.attentionOf?.(this.slotId) ?? { level: s.attention, lines: attentionLines(s.attention, [], s.attentionHeld) }
    // An attention that waits for an agent owner: the diamond and the bell in the owner's colour, in place of the orange (seal-rules.ts routedAttention).
    const routed = routedAttention(s, id => { const o = this.host.getSlot(id); return o ? panelTitle(o) : undefined }, att.level)
    const bellTip = routed ? routed.tooltip : att.lines.join('\n')
    this.head.bell.hidden = !att.level && !routed
    this.head.bell.className = `bell${att.level ? ` ${att.level}` : routed ? ' routed' : ''}`
    if (routed) this.head.bell.style.setProperty('--attn-hue', String(routed.hue)); else this.head.bell.style.removeProperty('--attn-hue')
    this.head.bell.title = bellTip
    this.head.bell.setAttribute('aria-label', bellTip)
    const suspended = !!this.host.isSuspended?.(this.slotId) && !this.host.isAsleep?.(this.slotId)
    if (s.restarting) this.setStatus('starting', 'reiniciando…')
    else if (status === 'exited' && this.host.isAsleep?.(this.slotId)) this.setStatus(status, 'hibernada')
    else if (status === 'exited' && suspended) this.setStatus('suspended', SUSPENDED_TIP)
    else if (status === 'starting' && suspended) this.setStatus(status, RESUMING_LABEL)
    else this.setStatus(status, STATUS_LABEL[status])
    this.element.dataset.status = status

    const err = s.status === 'error' && s.error ? s.error : startError
    // An agent whose extension is off here: the pane keeps its place and says so (the daemon may still run it).
    if (isAgentUnavailable(s.kind)) this.showOverlay(errorOverlay(s, { code: 'agent-unavailable', message: `O agente ${s.kind} não está disponível neste app (extensão desligada ou ausente); o painel continua guardado.` }))
    else if (status === 'unconfirmed') this.showOverlay(unconfirmedOverlay(s))
    else if (status === 'error' && err) this.showOverlay(errorOverlay(s, err))
    else if (status === 'exited' && suspended) this.overlay.hidden = true // the last screen stays in view; any use resumes
    else if (status === 'exited') this.showOverlay(this.host.isAsleep?.(this.slotId) ? asleepOverlay(s) : exitedOverlay(s))
    else this.overlay.hidden = true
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
  }

  /** The status bar from the layout's hint, before the daemon answers: folder, profile, unsafe. */
  private renderHint(): void {
    const hint = this.hint
    const showProfile = !!hint && !(hint.kind === 'shell' && !hint.profileName)
    this.head.profile.textContent = hint?.profileName ?? NO_PROFILE_LABEL
    this.head.profile.classList.toggle('none', !hint?.profileName)
    this.head.profile.hidden = !showProfile
    this.head.switchProfile.hidden = !showProfile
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
      ready: this.ready,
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
    if (!this.ready && data.length > 0) this.markReady()
  }

  /** Focuses the xterm when there is one; a pane that mounts while active takes the focus then (mountTerm). */
  focus(): void { this.term?.focus() }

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

  private applyFit(): void {
    const term = this.term
    if (!term || !this.fit || !this.termHost.isConnected || this.termHost.clientHeight === 0) return
    this.fit.fit()
    if (!this.attached) return // attach() in flight: it schedules a fit when done
    const { cols, rows } = term
    if (!this.forceResize && cols === this.lastSize.cols && rows === this.lastSize.rows) return
    this.forceResize = false
    this.lastSize = { cols, rows }
    void window.tether.request({ t: 'resize', slotId: this.slotId, cols, rows })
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
    else this.element.append(this.body)
    this.forceResize = true
    this.afterMove()
    this.syncMount() // kept while the last report says in view; released when the pane is reported out of view
  }

  /** The body moved in the DOM: fit to the new place and say again whether it is on screen. */
  private afterMove(): void {
    this.scheduleFit()
    this.visibility?.refresh()
    requestAnimationFrame(() => { if (!this.disposed) this.visibility?.refresh() })
  }

  private attach(): Promise<void> {
    if (this.attaching) return this.attaching
    const term = this.term
    if (!term) return Promise.resolve()
    const gen = this.gen
    const { cols, rows } = term
    this.lastSize = { cols, rows }
    this.visibility?.resend() // the main forgets visibility on a reload or reconnect: it must know before the attach
    this.attaching = window.tether.request({ t: 'attach', slotId: this.slotId, cols, rows }).then(reply => {
      // A reply for a released xterm (or one before a reattach) is dropped; the unmount already detached it.
      if (gen !== this.gen || this.term !== term || this.disposed) return
      this.attaching = undefined
      if (reply.t === 'error') {
        term.writeln(`\x1b[31mNão foi possível anexar ao slot: ${reply.message}\x1b[0m`)
        this.markReady()
        return
      }
      this.attached = true
      if (reply.scrollback) { term.write(reply.scrollback); this.markReady() }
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
  dispose(opts: { detach?: boolean } = {}): void {
    this.disposed = true
    this.observer?.disconnect()
    this.visibility?.dispose()
    if (this.fitTimer) clearTimeout(this.fitTimer)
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
    this.fit = undefined
    // Disposed while lent: the borrower drops the body (it closes); there is nothing left to give back.
    const loan = this.loan
    this.loan = undefined
    loan?.lost()
  }
}

/** Writes that skip an unchanged value (see SlotTab). */
function setIfChanged(el: HTMLElement, text: string): void { if (el.textContent !== text) el.textContent = text }
function setClass(el: HTMLElement, value: string): void { if (el.className !== value) el.className = value }
function setAttr(el: HTMLElement, name: 'title', value: string): void { if (el.getAttribute(name) !== value) el.setAttribute(name, value) }

/**
 * Tab: agent icon + title + unsafe shield + attention dot + status dot (not shown while running) + close button
 * (active tab and hover only); tooltip with folder, session id and status. The status-bar toggle and the pane
 * menu live at the strip's fixed right end (tab-strip.ts).
 *
 * Every DOM write skips an unchanged value: a write of the same value still queues a MutationObserver record, and the
 * tab strip re-measures its tabs (a forced layout) on any record of its header.
 */
export class SlotTab implements ITabRenderer {
  readonly element: HTMLElement
  private unmountEmblem: (() => void) | undefined
  private api: DockviewPanelApi | undefined
  private readonly kind: HTMLElement
  private readonly text: HTMLElement
  private readonly dot: HTMLElement
  private readonly unsafe: HTMLElement
  private readonly ronda: HTMLElement
  private readonly pin: HTMLElement
  private readonly attn: HTMLElement
  /** The eye while the pane's terminal is lent to the peek card. */
  private readonly spied: HTMLElement
  /** The phone while the pane is seen or typed into from afar (afar-rules.ts). */
  private readonly afarMark: AfarMark
  /** The one timer that ends "typing from afar" on this tab. */
  private afarTimer: ReturnType<typeof setTimeout> | undefined
  private disposers: Array<() => void> = []
  private readonly host: PanelHost
  /** What the layout file remembers of the pane, painted before the daemon answers. */
  private hint: PaneHint | undefined
  private readonly onClose: (slotId: string) => void

  constructor(host: PanelHost, onClose: (slotId: string) => void) {
    this.host = host
    this.onClose = onClose
    this.dot = document.createElement('span'); this.dot.className = 'dot'; this.dot.append(icon('circle-fill'))
    this.unsafe = unsafeBadge(false)
    this.ronda = document.createElement('span'); this.ronda.className = 'ronda-mark'; this.ronda.hidden = true; this.ronda.append(icon('timer'))
    this.pin = document.createElement('span'); this.pin.className = 'pin-mark'; this.pin.hidden = true; this.pin.title = NO_SUSPEND_TIP; this.pin.append(icon('push-pin'))
    this.attn = document.createElement('span'); this.attn.className = 'attn'
    this.attn.addEventListener('click', () => { if (this.api) this.host.onSealClick?.(this.api.id) })
    this.spied = document.createElement('span'); this.spied.className = 'peek-mark'; this.spied.hidden = true; this.spied.append(icon('eye'))
    this.afarMark = createAfarMark()
    const h = createTabHeader({
      emblems: [this.attn, this.unsafe, this.ronda, this.pin, this.spied, this.afarMark.element], dot: this.dot,
      close: { label: 'Fechar painel', onClose: () => { if (this.api) this.onClose(this.api.id) } },
      onMenu: ev => { if (this.api) this.host.onTabMenu(this.api.id, ev) },
      onDblClick: () => this.startRename(),
      onPeek: () => { if (this.api) this.host.onPeek?.(this.api.id) },
    })
    this.element = h.element; this.kind = h.kind; this.text = h.text
  }

  init(params: TabPartInitParameters): void {
    this.api = params.api
    this.unmountEmblem?.()
    this.unmountEmblem = mountTabEmblem(this.element.querySelector<HTMLElement>('.kind')!, params.api, params.params)
    this.hint = hintParam(params.params)
    // The tab strip's actions (tab-strip.ts) find the panel id of each tab through this attribute.
    this.element.dataset.slot = params.api.id
    this.disposers.push(params.api.onDidTitleChange(() => this.render()).dispose)
    this.render()
  }

  render(): void {
    if (!this.api) return
    const s = this.host.getSlot(this.api.id)
    if (!s && !this.host.isDaemonReady()) {
      // Before the daemon answers: the layout's hint and a "starting" dot.
      const hint = this.hint
      setIcon(this.kind, hint ? KIND_ICON[hint.kind] ?? 'terminal-window' : 'question')
      setTabLetter(this.api.id, hint ? { letter: letterOf(this.api.title ?? this.api.id), hue: agentHue(this.api.id) } : undefined)
      setIfChanged(this.text, this.api.title ?? this.api.id)
      setClass(this.dot, 'dot starting')
      if (this.unsafe.hidden !== !hint?.unsafe) this.unsafe.hidden = !hint?.unsafe
      if (!this.ronda.hidden) this.ronda.hidden = true
      setAttr(this.element, 'title', `${this.api.title ?? this.api.id}\nConectando ao serviço…`)
      return
    }
    setIcon(this.kind, s ? KIND_ICON[s.kind] ?? 'terminal-window' : 'question')
    setTabLetter(this.api.id, s ? { letter: letterOf(this.api.title ?? this.api.id), hue: agentHue(this.api.id) } : undefined)
    setIfChanged(this.text, this.api.title ?? this.api.id)
    // A hibernated pane: a closed eye instead of the "ended" dot. A suspended one: a small leaf (it still counts as working).
    const asleep = !!s && effectiveStatus(s) === 'exited' && !!this.host.isAsleep?.(this.api.id)
    const suspended = !asleep && !!s && effectiveStatus(s) === 'exited' && !!this.host.isSuspended?.(this.api.id)
    const glyph = asleep ? 'eye-closed' : suspended ? 'leaf' : ''
    if (glyph !== (this.dot.dataset.glyph ?? '')) {
      this.dot.dataset.glyph = glyph
      this.dot.replaceChildren(icon(glyph || 'circle-fill'))
    }
    setClass(this.dot, `dot ${asleep ? 'asleep' : suspended ? 'suspended' : s ? effectiveStatus(s) : 'error'}`)
    const dotTip = asleep ? 'Guia hibernada' : suspended ? SUSPENDED_TIP : ''
    if (this.dot.title !== dotTip) this.dot.title = dotTip
    if (this.unsafe.hidden !== !s?.unsafe) this.unsafe.hidden = !s?.unsafe
    if (this.ronda.hidden !== !s?.ronda) this.ronda.hidden = !s?.ronda
    const pinned = !!s && s.kind !== 'shell' && !!this.host.isNoSuspend?.(this.api.id)
    if (this.pin.hidden !== !pinned) this.pin.hidden = !pinned
    if (s?.ronda) setAttr(this.ronda, 'title', rondaTooltip(s.ronda).replace(/\nClique para desligar\.$/, ''))
    const lentTip = this.host.lentTip?.(this.api.id)
    if (this.spied.hidden !== !lentTip) this.spied.hidden = !lentTip
    if (lentTip) setAttr(this.spied, 'title', lentTip)
    if ((this.element.dataset.spied ?? '') !== (lentTip ? 'true' : '')) { if (lentTip) this.element.dataset.spied = 'true'; else delete this.element.dataset.spied }
    this.paintAfar(s?.afar)
    const att = this.host.attentionOf?.(this.api.id) ?? { level: s?.attention, lines: attentionLines(s?.attention, [], s?.attentionHeld) }
    // Attention (the terminal's or an extension's seal) beats busy; the class keeps the level, data-mark says which mark.
    // An attention that waits for an agent owner, not for the person: a diamond in the owner's colour (door.css), not the orange dot.
    const routed = routedAttention(s, id => { const o = this.host.getSlot(id); return o ? panelTitle(o) : undefined }, att.level)
    const mark = att.level ? 'attention' : routed ? 'routed' : tabMark(s)
    setClass(this.attn, `attn${att.level ? ` ${att.level}` : routed ? ' routed' : mark ? ` ${mark}` : ''}`)
    if (this.attn.dataset.mark !== mark) this.attn.dataset.mark = mark
    const hue = routed ? String(routed.hue) : ''
    if (this.attn.style.getPropertyValue('--attn-hue') !== hue) { if (hue) this.attn.style.setProperty('--attn-hue', hue); else this.attn.style.removeProperty('--attn-hue') }
    setAttr(this.attn, 'title', att.level ? att.lines.join('\n') : routed ? routed.tooltip : tabMarkTip(s))
    if (this.element.dataset.attention !== (att.level ?? '')) this.element.dataset.attention = att.level ?? ''
    setAttr(this.element, 'title', s ? panelTooltip(s) + att.lines.map(l => `\n${l}`).join('') : `Slot ${this.api.id} (desconhecido)`)
  }

  /** The mark of a pane seen or typed into from afar; while "typing" shows, one timer repaints the tab when it ends. */
  private paintAfar(afar: SlotState['afar']): void {
    clearTimeout(this.afarTimer)
    this.afarTimer = undefined
    const now = Date.now()
    this.afarMark.paint(afar, now)
    const left = afarTypingLeft(afar, now)
    if (left !== undefined) this.afarTimer = setTimeout(() => { this.afarTimer = undefined; this.render() }, left + 50)
  }

  /**
   * Inline rename: an input takes the text's place with the current custom name (empty when the tab shows
   * the session title or folder). Enter saves, Esc cancels, leaving the field saves; an empty name removes
   * the custom one. The input swallows pointer and key events so dockview does not drag the tab and the
   * app shortcuts stay quiet while typing.
   */
  startRename(): void {
    if (!this.api || this.element.querySelector('input.rename')) return
    const slot = this.host.getSlot(this.api.id)
    if (!slot) return
    const slotId = this.api.id
    const input = document.createElement('input')
    input.className = 'rename'
    input.type = 'text'
    input.value = slot.name ?? ''
    input.placeholder = slot.title ?? folderName(slot.cwd)
    input.title = 'Enter salva, Esc cancela; vazio volta ao título da sessão'
    input.setAttribute('aria-label', 'Nome do painel')
    let done = false
    const finish = (save: boolean): void => {
      if (done) return
      done = true
      const name = input.value.trim()
      input.replaceWith(this.text)
      if (save && name !== (slot.name ?? '')) this.host.onRename(slotId, name)
    }
    for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick'] as const) input.addEventListener(type, ev => ev.stopPropagation())
    input.addEventListener('keydown', ev => {
      ev.stopPropagation()
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true) }
      else if (ev.key === 'Escape') { ev.preventDefault(); finish(false) }
    })
    input.addEventListener('blur', () => finish(true))
    this.text.replaceWith(input)
    input.focus()
    input.select()
  }

  dispose(): void {
    clearTimeout(this.afarTimer)
    this.afarTimer = undefined
    this.unmountEmblem?.()
    this.unmountEmblem = undefined
    for (const d of this.disposers) d()
    this.disposers = []
  }
}
