// The Regency's one pane, `regency:main`: three columns over the model. Left: "Esperam você" and "Conversas". Centre: the
// chosen channel, the channels extension's view embedded (its members' column goes to "Neste canal" on the right). Right:
// "Neste canal" (folded: only the faces), the tree "Tether" (by desk or by agent, with a state filter, a search and the
// keyboard of a tree, roving tabindex) and the reserved "Fechadas" and "Sistema". The pane keeps its
// layout (channel, folded desks, "Neste canal" open) in its parameters, so layout.json carries it. Nothing here takes the
// focus or changes desk by itself: only a click or a key of the person does.
// The pane asks everything of its `RegencyHost` and of the frame it is given in `init` (the tab it is the content of, or
// the remote web client's own): it knows neither the app's `TetherUi` nor the dockview. Its tab is tab.ts.
import { quickAbilities, type QuickFrame } from '../../../app/renderer/quick-card-rules.ts'
import { PANE_STATE_TEXT } from '../../../app/shared/pane-state.ts'
import type { IdentityInput } from '../../../app/renderer/agent-identity.ts'
import { cardHow } from '../../../app/shared/card-gesture.ts'
import type { ContextMenuEntry } from '../../../app/renderer/ext-api.ts'
import { sumWork, type PaneWork, type Pending } from '../../../app/renderer/pane-work.ts'
import type { ChannelSummary } from '../../channels/daemon/requests.ts'
import { channelGroupFolds, GROUP_IDS } from '../../channels/renderer/channel-groups.ts'
import type { EmbeddedChannel, EmbedOptions } from '../../channels/renderer/embed.ts'
import { EffortWork, type Part } from '../../efforts/renderer/effort-work.ts'
import type { RegencyModel, StateCounts, Target, TreeFilter } from '../model.ts'
import { CLOSED_ID, DEFAULT_FILTER, TREE_FILTERS, channelPlaceOf, modelSignature, narrows, safeName } from '../model.ts'
import type { CreateFixed } from '../create-rules.ts'
import { EffortClicks, type EffortChannel } from '../effort-click-rules.ts'
import {
  DEFAULT_LAYOUT, backToTether, layoutOnTier, layoutParams, openSystemOn, openingTab, otherSide, readLayout, rightColumnOf, selectChannel,
  resetFilter, setFilter, setNarrowTab, setSystemSection, setTabletSide, setView, systemSectionOf, systemShownOf, tabletSideOf, tierOf, tierStep,
  foldAll, foldableIds, modeActionLabel, toggleEffortFold, unfoldAll, toggleGroup, toggleOneOpen, tierPlan, toggleCollapsed, toggleMembers, toggleMode, toggleWaitingFolded, treeColumnOf, type NarrowTab, type RegencyLayout, type RegencyMode, type RegencyView,
  type TabletSide, type Tier,
} from './layout-rules.ts'
import {
  LEFT_MIN, leftDragEnd, leftDragMoved, leftKeyStep, leftTierOf, leftWidthOf, type LeftWidth, type LeftWidthStore,
} from './left-width.ts'
import { systemSummary } from '../system-rules.ts'
import { paintSummary } from './summary-view.ts'
import {
  el, glyph, paintConversations, paintEfforts, paintFaces, paintFavorites, paintTree, paintWaiting, targetOf, type ColumnsContext, type DoneKey,
} from './columns.ts'
import { entersPane, flatRows, paneRowKey, treeKeyStep, type FlatRow } from './tree-keys.ts'
import { AnswerDrafts, CenterSeats, RegencyDraft, type AnswerField } from './regency-work.ts'
import { SystemView, type SystemViewHost } from './system-view.ts'
import type { SystemSection } from '../system-rules.ts'

/** What the tree is narrowed by: the folds, the state filter and the search. */
export interface TreeQuery { collapsed: readonly string[]; filter: TreeFilter; query: string; /** The "Frentes" section's folds. */ effortFolds?: readonly string[] }

/** The efforts' acts the pane asks (absent: the host has no efforts, as the remote's). */
export interface RegencyEffortActs {
  /** Opens the effort's tab (the row menu's "Abrir como guia"); Alt peeks it; Ctrl peeks it large. */
  open(effortId: string, how: { alt: boolean; ctrl: boolean }): void
  /** The effort's channel as it is known here: a plain click chooses it in the centre, waits for it, or opens the tab. */
  channelOf(effortId: string): EffortChannel
  /** A click that waited for the channel ended with nothing open: says why, without taking the keyboard. */
  clickFailed(why: 'late' | 'none'): void
  /** Space on a row: the quick view, in the last size. */
  peek(effortId: string): void
  create(opener: HTMLElement | undefined): void
  /** Both settle once the house answered; false = refused, and the host says why. */
  answer(effortId: string, decisionId: string, a: { choice?: number; answer?: string; rev?: number }): Promise<boolean>
  accept(effortId: string): Promise<boolean>
  /** "Reabrir" of a done effort: it goes back to "Andando", its channel reopened when closed. */
  reopen(effortId: string): Promise<boolean>
}

/**
 * The frame the pane is the content of, as much as the pane uses of it: its id and where its layout is kept (dockview's panel
 * api satisfies it; the remote web client keeps the layout itself).
 */
export interface RegencyFrame {
  readonly id: string
  updateParameters(params: Record<string, unknown>): void
}

/** What the pane asks of the extension (renderer.ts). */
/** The rows a click opens the quick view of: a pane's or an agent's line in the tree, and "Esperam você". */
const QUICK_ROWS = '[data-row="pane"][data-target], [data-row="agent"][data-target], .rg-wait[data-target]'

export interface RegencyHost {
  /**
   * The pane only reads (the remote, while it does not manage): the element carries `data-readonly` and the host's sheet
   * takes away what creates, manages or opens "Sistema"; the gestures that remain ask the host as always.
   */
  readonly readOnly?: boolean
  /**
   * The phone takes the channels' list and the conversation in turns, each on the whole screen (the remote on a phone): the
   * list first; a channel chosen opens its conversation, whose head goes back to the list. Absent: the list sits over the
   * conversation and folds into one line (the app's narrow pane). The element carries `data-convs="list|conv"` on the phone.
   */
  readonly phoneTurns?: boolean
  /**
   * The width the tier is read from, when it is not the pane's own: a host that frames the pane (a margin, a border) gives
   * the width of what it frames, so the ruler's breaks stay the screen's. Absent: the pane's width.
   */
  tierWidth?(): number
  /** Where the person's width of the left column is kept. Absent: no divider, and each tier keeps its own width. */
  readonly leftWidth?: LeftWidthStore
  /** The model narrowed by `q`, and the panes counted by state before any filter (the chips). */
  view(q: TreeQuery): { model: RegencyModel; counts: StateCounts }
  /** Space on a row of the tree, a click (or Space) on a pane or an agent in "Esperam você": the one place that opens a target's quick view. */
  quickView(target: Target): void
  /** A click on a pane's or agent's row: opens its quick view; the one already in the card closes it. */
  toggleQuick(target: Target): void
  /** The id of the pane in the quick view's card right now (none: undefined). */
  quicked(): string | undefined
  /** Closes the card when the tree's quick view is in it. */
  closeQuick(): void
  /**
   * The Menu key, Shift+F10, a right click or the row's "⋯": the one place that opens the row's menu, at `at` (page
   * coordinates; by default under the row's start). The row has the keyboard and gets it back when the menu closes.
   */
  rowMenu(target: Target, anchor: HTMLElement, at?: { x: number; y: number }): void
  /** "Falar com": the agent's quick view with the keyboard in its terminal (the Regency stays). */
  talk(target: Target): void
  /** The desk's moon or sun: the core's "Hibernar mesa" / "Acordar mesa" for it; a refusal says why. */
  sleepDesk(deskId: string, wake: boolean): void
  /** A rename typed in a row was refused (the name stays as it was). */
  renameRefused(what: 'desk' | 'pane'): void
  /** The channels' list has not come yet. */
  loading(): boolean
  identity(paneId: string): IdentityInput | undefined
  lines(paneId: string): readonly string[] | undefined
  /** The pane is seen or typed into from afar (`slotFacts().afar`); the host arms the repaint that ends "typing". */
  afar?(paneId: string): { typedAt?: number } | undefined
  /** Which panes wear the mark now and which one (part of the paint signature, so a mark appearing or ending repaints). */
  afarKey?(): string
  channel(id: string): ChannelSummary | undefined
  /**
   * Puts the person's star on a channel (`on`) or takes it off. It settles once the house answered and, refused, the person
   * was told why (the host says it); until then the pane asks nothing more of this channel, and it draws the star by the
   * data alone. Read at each paint: absent, no line has the button and one with a star shows a plain sign.
   */
  readonly star?: ((channelId: string, on: boolean) => Promise<void>) | undefined
  /** The open channels, for "Escolher conversa…". */
  openChannels(): readonly ChannelSummary[]
  mount(host: HTMLElement, channelId: string, opts: EmbedOptions): EmbeddedChannel | undefined
  /** Goes to a pane or an agent (its desk comes forward): a click of the person. */
  go(target: Target): void
  pickChannel(): Promise<string | undefined>
  /** The layout changed: save it with the window's layout. */
  saved(): void
  /** The Regency is the visible desk. */
  visible(): boolean
  /** The pane went (dockview disposed it). */
  gone(pane: RegencyPane): void
  /** The immersion's key as the key table shows it ('' when the person unbound it). */
  immersionKey(): string
  /** A menu at page coordinates (the core's menu). Absent from afar: the fold button is not drawn there. */
  menu?(x: number, y: number, entries: ContextMenuEntry[]): void
  /**
   * "+ Novo" (no desk) or a desk row's "+" (`deskId`): the card of steps. `restore` gives the keyboard back to where it was
   * when the card closes with nothing made.
   */
  /** `what`: a tile already chosen (the empty centre's "Criar canal" opens the card on the channel). */
  create(fixed: CreateFixed, restore: () => void, what?: 'channel', call?: string): Promise<void> | void
  /** "Sistema": its model and its acts. */
  system: SystemViewHost
  /** The efforts' acts (the "Efforts" section, the decisions and "Conferir" of "Esperam você"). */
  efforts?: RegencyEffortActs
}

const SYSTEM_TIP = 'Sistema: processos, ronda, perfis, projetos e ajustes'

/**
 * "Fechadas" starts folded, but the model folds by what `collapsed` holds: the layout keeps the opposite for it (this id in
 * `collapsed` means "open"), so a layout with no entry, an old one included, has it folded.
 */
const CLOSED_OPEN = 'closed:open'
/** How long a reopened session's new row stays in the highlight's wait, and how long the highlight lasts. */
const FRESH_WAIT_MS = 10_000
const FRESH_SHOWN_MS = 2_200

/** The phone's three places, in the bottom bar's order. */
const NARROW_PLACES: readonly { tab: NarrowTab; label: string; icon: string }[] = [
  { tab: 'waiting', label: 'Esperam você', icon: 'bell' },
  { tab: 'conversation', label: 'Canal', icon: 'chats-circle' },
  { tab: 'tether', label: 'Mesas', icon: 'tree-view' },
]

const VIEWS: readonly { view: RegencyView; label: string; tip: string }[] = [
  { view: 'desk', label: 'Por mesa', tip: 'Cada mesa com as suas guias' },
  { view: 'agent', label: 'Por agente', tip: 'Cada agente com o que ele usa; cada guia uma vez só' },
]

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
const FILTERS: Record<TreeFilter, { label: string; tip: string }> = {
  awake: { label: 'Acordadas', tip: 'Todas as guias, menos as hibernando' },
  all: { label: 'Todos', tip: 'Mostrar todas as guias' },
  waiting: { label: 'Esperam você', tip: 'Só as guias que esperam você' },
  busy: { label: cap(PANE_STATE_TEXT.busy), tip: 'Só as guias que estão trabalhando' },
  idle: { label: cap(PANE_STATE_TEXT.idle), tip: 'Só as guias livres: nada pede você nem trabalha (as que terminaram e as encerradas também)' },
  suspended: { label: cap(PANE_STATE_TEXT.suspended), tip: 'Só as guias suspensas para poupar recursos (voltam ao serem usadas)' },
  asleep: { label: cap(PANE_STATE_TEXT.asleep), tip: 'Só as guias e mesas hibernando' },
}

/**
 * Where the keyboard is in a line of "Favoritos", "Frentes" or "Canais": its channel (what it keeps from section to section;
 * an effort with none, its target), the button of the line it is on (none: the row), the row's group in "Canais" and the
 * section the line was in.
 */
interface LineSpot { channel?: string; target?: string; part?: string; group?: string; section?: HTMLElement | null }

function spotOf(line: HTMLElement, focused: HTMLElement): LineSpot {
  const row = line.querySelector<HTMLElement>('[data-target]')
  const part = focused.closest<HTMLElement>('[data-part]')?.dataset.part
  return {
    section: line.parentElement,
    ...(line.dataset.channel !== undefined ? { channel: line.dataset.channel } : {}),
    ...(row?.dataset.target !== undefined ? { target: row.dataset.target } : {}),
    ...(part !== undefined ? { part } : {}),
    ...(row?.dataset.group !== undefined ? { group: row.dataset.group } : {}),
  }
}

/** The line of a spot among `lines`: the same row first (a closed channel and its effort are two), else the same channel's. */
const lineAt = (lines: readonly HTMLElement[], spot: LineSpot): HTMLElement | undefined =>
  lines.find(l => spot.target !== undefined && l.querySelector<HTMLElement>('[data-target]')?.dataset.target === spot.target)
  ?? lines.find(l => spot.channel !== undefined && l.dataset.channel === spot.channel)

const shows = (e: HTMLElement): boolean => e.getClientRects().length > 0

type RenameCommit = (name: string) => boolean | Promise<boolean>
type Renamed = 'desk' | 'pane'

/** A name being typed in a row (or, `sent`, being saved). */
interface Rename { key: string; what: Renamed; old: string; commit: RenameCommit; input: HTMLInputElement; sent: boolean }

/** A name not saved. `commit` is the gesture's own, which knows its desk or pane and nothing of the pane it was made in. */
interface RenameValue { key: string; what: Renamed; old: string; text: string; commit: RenameCommit }

const RENAME = 'rename'

/** The name to save: the typed one through the one filter of names (no control or bidi characters); undefined: no change. */
function newName(text: string, old: string, what: Renamed): string | undefined {
  const next = safeName(text)
  // A desk needs a name; a pane's empty name gives it back its own.
  return next !== old.trim() && (what === 'pane' || next !== '') ? next : undefined
}

/** The pane itself is what the core holds (`PaneShell.content`), so it is the one that answers what would be lost. */
export class RegencyPane implements PaneWork {
  readonly element: HTMLElement
  /** The layout kept in the pane's parameters (`layout` is dockview's resize hook). */
  state: RegencyLayout = { ...DEFAULT_LAYOUT }
  private readonly host: RegencyHost
  private api: RegencyFrame | undefined
  private readonly waitHost = el('div', 'rg-waiting')
  private readonly convHost = el('div', 'rg-convs')
  private readonly center = el('section', 'rg-col rg-center')
  private readonly embedHost = el('div', 'rg-embed')
  /** The place the quick view docks on: the conversation under its bar, the same element whatever conversation is shown. */
  private readonly quickHost = el('div', 'rg-quick')
  private readonly closedBar = el('div', 'rg-closed-bar', 'Canal encerrado: só leitura.')
  private readonly voidBox = el('div', 'rg-void')
  private readonly members = el('section', 'rg-members')
  private readonly membersHead = el('button', 'rg-tg rg-members-tg')
  private readonly facesHost = el('span', 'rg-faces')
  private readonly membersHost = el('div', 'rg-members-host')
  private readonly treeHost = el('div', 'rg-tree')
  private readonly reservedHost = el('div', 'rg-reserved')
  /** "Sistema" at the column's foot (it swaps the right column), with the red dot of a process that fell. */
  private readonly sysBtn = el('button', 'rg-sys-open')
  private readonly sysDot = el('span', 'rg-sys-dot')
  /** The dot's words beside it on the foot ("1 processo caiu"), in the same red. */
  private readonly sysDotText = el('span', 'rg-sys-dot-t')
  /** The same on the immersion's right edge. */
  private readonly edgeSys = el('button', 'rg-edge-b rg-edge-sys')
  private readonly edgeSysDot = el('span', 'rg-sys-dot')
  private readonly sysView: SystemView
  /** The plain clicks on efforts, and the one that waits for its channel. */
  private readonly clicks: EffortClicks
  /** The Regency is the visible desk. */
  private onScreen = false
  private readonly left = el('aside', 'rg-col rg-left')
  /** The divider that sets the left column's width (only with `host.leftWidth`). */
  private sash: HTMLElement | undefined
  /** Takes the divider's listeners off (dispose). */
  private readonly sashOff = new AbortController()
  /** The left column as drawn now (undefined: its width cannot be adjusted here). */
  private leftNow: LeftWidth | undefined
  /** The drag of the divider in course; `width` is what the pointer asks, and only the screen follows it. */
  private leftDrag: { pointerId: number; startX: number; from: number; moved: boolean; width: number | undefined } | undefined
  private readonly right = el('aside', 'rg-col rg-right')
  /** Immersion: the thin edges that stand for the side columns. */
  private readonly edgeLeft = el('button', 'rg-edge rg-edge-l')
  private readonly edgeCount = el('span', 'rg-edge-cnt')
  private readonly edgeRight = el('div', 'rg-edge rg-edge-r')
  /** The visible switch between "Gerir" and "Imersão" (the pane's top right corner, in both modes). */
  private readonly modeBtn = el('button', 'rg-mode')
  private readonly treeHd = el('div', 'rg-hd')
  /** The phone's bottom bar: "Esperam você", "Conversa", "Tether". */
  private readonly tabBar = el('nav', 'rg-tabbar')
  /** "Por mesa · Por agente", the search and the state chips: built once, only updated (a repaint never replaces them). */
  private readonly viewSeg = el('div', 'rg-seg')
  private readonly tools = el('div', 'rg-tools')
  /** The search lives behind an icon in the heading: the field shows while open or while it holds text. */
  private readonly searchBtn = el('button', 'rg-hd-b rg-search-open')
  /** The button of the fold menu ("Recolher tudo", "Expandir tudo", "Uma de cada vez"). `rg-hd-b` is the look the heading's buttons share; `rg-search-open` names the search's alone. */
  private readonly foldBtn = el('button', 'rg-hd-b rg-fold-open')
  /** The ids of the groups of the view in use that hold panes, as the last paint saw them. */
  private foldable: readonly string[] = []
  private readonly searchBox = el('div', 'rg-search')
  private searchOpen = false
  /** On the phone "Conversas" sits over the conversation and folds (open until a conversation is chosen there). */
  private convsOpen = true
  private readonly searchInput = el('input', 'rg-search-in')
  private readonly searchClear = el('button', 'rg-search-x')
  private readonly chips = el('div', 'rg-chips')
  /** The search text: only in the open pane, never in the layout. */
  private query = ''
  /** The tree's one tab stop (roving tabindex), by row key. */
  private focusKey: string | undefined
  /** The tree's rows on screen, in order (the keyboard walks them). */
  private rows: FlatRow[] = []
  /** Paints of the columns so far (the E2E proves a repaint happened). */
  paints = 0
  /** What is typed and what is in progress, but for the channels' (their seats have it). */
  private readonly work = new EffortWork(() => { this.paintLeft() })
  private readonly answers = new AnswerDrafts(this.work, () => this.answerFields(), () => { this.paintLeft() })
  private readonly seats = new CenterSeats(() => { this.paintLeft() })
  /** The views that left the centre with an operation in progress, out of the page, each with its members' column. */
  private readonly parked = new Map<string, { view: EmbeddedChannel; members: HTMLElement }>()
  private readonly sum = sumWork(() => [{ key: 'regency', work: this.work }, ...this.seats.parts()])
  /** What could not go back to its place (over "Esperam você"), and what of it is drawn. */
  private readonly leftHost = el('div', 'rg-left-over')
  private leftDrawn = ''
  /** The row whose name is being typed (its field in place of the name). */
  private rename: Rename | undefined
  /** Ends the rename in course (`keep`: the typed name is kept). */
  private endRename: ((keep: boolean) => void) | undefined
  /** Watches the row menu that is up, to give the keyboard back to its row (openMenu). */
  private menuWatch: MutationObserver | undefined
  private waitingCount = 0
  /** The phone's opening tab was chosen (once, when the first model with the channels' list came). */
  private opened = false
  private embed: EmbeddedChannel | undefined
  private embedSub: { dispose(): void } | undefined
  /** The groups of "Canais" folded or opened, here or on another screen. */
  private groupSub: { dispose(): void } | undefined
  /** "N guias paradas" open (a moment's look: not kept). */
  /** The done lists opened by "Ver todos": archive blocks drawn. Not kept: each opening starts at the 5 latest. */
  private readonly doneBlocks = new Map<DoneKey, number>()
  private stalledOpen = false
  /** The "Efforts" section, between "Esperam você" and "Canais" (hidden with efforts off). */
  private readonly efHost = el('div', 'rg-efforts')
  /** "Favoritos", between "Esperam você" and "Frentes" (hidden while empty); on the phone, over "Canais". */
  private readonly favHost = el('div', 'rg-favs')
  /** The phone's lists over the conversation ("Favoritos" and "Canais", scrolling as one); empty on a wider pane. */
  private readonly listsHost = el('div', 'rg-lists')
  /** The channels whose star was asked and not answered yet: one request at a time for each. */
  private readonly starring = new Set<string>()
  /** The model of the last paint (the keyboard asks it where a line went). */
  private painted: RegencyModel | undefined
  /**
   * A row just made (a session reopened from "Fechadas", a pane or a desk of "+ Novo"): it gets a brief highlight once the
   * tree draws it, by its targets (`agent:<id>`, `pane:<id>`, `desk:<id>`); `focus`: and the keyboard.
   */
  private fresh: { targets: readonly string[]; until: number; focus: boolean } | undefined
  /** "+ Novo" in the heading of the tree. */
  private readonly newBtn = el('button', 'rg-new')
  /** Tablet: the switch on top of the one side column ("Esperam você", with its count always in view, or "Tether"). */
  private readonly sideSeg = el('div', 'rg-side-seg')
  /** Tablet: the thin rail at the right edge whose button brings the other place as a panel over the conversation. */
  private readonly sheetRail = el('div', 'rg-trail')
  private readonly sheetBtn = el('button', 'rg-trail-b')
  private readonly sheetCount = el('span', 'cnt rg-trail-cnt')
  /** The panel over the conversation is up (tablet only; never kept: it is a moment's look). */
  private sheetOpen = false
  /** TV: the quick view's fixed column beside the conversation (the card sits in it), with its empty state. */
  private readonly quickCol = el('section', 'rg-col rg-qcol')
  /** TV: the rail of "Sistema", always in view: the summary over the sections. */
  private readonly sysRail = el('aside', 'rg-col rg-srail')
  private readonly sumHost = el('div', 'rg-sum')
  private sumSignature = ''
  private signature = ''
  private ro: ResizeObserver | undefined
  private disposed = false
  /** The last thing the person used was the keyboard (undefined: nothing yet, the browser decides). */
  private byKeys: boolean | undefined
  private readonly onInput = (ev: Event): void => { this.byKeys = ev.type === 'keydown' }

  constructor(host: RegencyHost) {
    this.host = host
    this.element = el('div', 'rg')
    this.element.tabIndex = -1 // takes the keyboard on an entry with no channel and when nothing in it can (`holdFocus`); outside the Tab order
    this.element.setAttribute('role', 'group') // a name for when it has the keyboard; the landmark is already the frame's
    this.element.setAttribute('aria-label', 'Regência')
    this.element.dataset.tier = 'desktop'
    if (host.readOnly) this.element.dataset.readonly = ''
    if (host.phoneTurns) this.element.dataset.phoneTurns = ''
    this.sysView = new SystemView(host.system, {
      back: () => this.closeSystem(true),
      select: section => this.setSystemSection(section),
      reveal: section => {
        this.setMode('manage')
        if (this.tier === 'mobile') this.setTab('tether')
        this.openSystemColumn(section)
      },
      changed: () => this.paintLeft(),
    }, this.work)
    this.work.add(this.answers)
    this.work.add(this.sysView)
    this.work.add({ parts: () => this.renameParts(), put: (part, byHand) => this.putRename(part, byHand) })
    this.clicks = new EffortClicks({
      channelOf: id => host.efforts?.channelOf(id) ?? { is: 'off' },
      openChannel: id => this.showChannel(id),
      openTab: id => { host.efforts?.open(id, { alt: false, ctrl: false }) },
      here: () => !this.disposed && host.visible() && shows(this.element),
      failed: why => { host.efforts?.clickFailed(why) },
      // Hidden, nothing is painted: the next paint draws it.
      changed: () => { this.signature = ''; if (this.onScreen) this.paint() },
      after: (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) },
    })
  }

  /** The person went somewhere else (a quick view, another tab, a desk): the click that waits for a channel is dropped. */
  cancelClick(): void { this.clicks.cancel() }

  get id(): string | undefined { return this.api?.id }

  /**
   * The shape of dockview's `init`: the frame and the parameters the layout was kept in. `keepTab`: the phone's tab of the
   * parameters was asked for (the web's address names it), so the pane does not choose its opening tab (by default it does).
   */
  init(p: { api: RegencyFrame; params?: unknown; keepTab?: boolean }): void {
    this.api = p.api
    this.state = readLayout(p.params)
    if (p.keepTab === true) this.opened = true
    this.groupSub?.dispose()
    this.groupSub = channelGroupFolds.onDidChange(() => this.paint())
    for (const type of ['keydown', 'pointerdown']) window.addEventListener(type, this.onInput, true)
    this.setShown(this.host.visible())
    this.left.setAttribute('aria-label', 'Esperam você e canais')
    this.efHost.hidden = true
    this.favHost.hidden = true
    this.leftHost.hidden = true
    this.left.append(this.leftHost, this.waitHost, this.favHost, this.efHost, this.convHost)
    this.center.setAttribute('aria-label', 'Canal')
    this.embedHost.hidden = true
    this.closedBar.hidden = true
    this.quickHost.setAttribute('aria-hidden', 'true')
    this.center.append(this.listsHost, this.closedBar, this.embedHost, this.voidBox, this.quickHost)
    // Using what the centre shows is choosing it: a channel that comes later does not take its place. (A click on an effort of
    // the lists the phone has here comes after these, so it waits as it should.)
    for (const type of ['pointerdown', 'keydown'] as const) this.center.addEventListener(type, () => this.clicks.cancel(), true)
    this.right.setAttribute('aria-label', 'Neste canal e as mesas')
    this.membersHead.type = 'button'
    this.membersHead.dataset.action = 'members'
    this.members.append(this.membersHead, this.membersHost)
    this.modeBtn.type = 'button'
    this.modeBtn.dataset.action = 'mode'
    this.newBtn.type = 'button'
    this.newBtn.dataset.action = 'new'
    this.newBtn.title = 'Novo: agente, terminal, nota, navegador, mesa ou canal, sem sair da Regência (paleta: Regência: Novo…)'
    this.newBtn.setAttribute('aria-label', 'Novo: agente, terminal, nota, navegador, mesa ou canal')
    this.newBtn.setAttribute('aria-haspopup', 'dialog')
    const plus = glyph('plus', 'Novo')
    plus.setAttribute('aria-hidden', 'true')
    this.newBtn.append(plus, el('span', '', 'Novo'))
    this.treeHd.append(el('span', 'rg-hd-t', 'Mesas'), this.newBtn, el('span', 'rg-sp'), this.foldBtn, this.searchBtn, this.viewSeg)
    this.buildTools()
    this.treeHost.setAttribute('role', 'tree')
    this.treeHost.setAttribute('aria-label', 'Mesas e guias')
    this.right.append(this.members, this.treeHd, this.tools, this.treeHost, this.reservedHost, this.sysView.element)
    this.buildEdges()
    this.buildTabBar()
    this.buildTiers()
    // The DOM order is the TV's columns' order; each tier shows and places what its design asks (regency.css).
    this.element.append(this.left, this.edgeLeft, this.sideSeg, this.center, this.quickCol, this.right, this.sysRail, this.sheetRail, this.edgeRight, this.modeBtn, this.tabBar)
    if (this.host.leftWidth) this.buildSash(this.host.leftWidth)
    this.sysBtn.type = 'button'
    this.sysBtn.dataset.action = 'system'
    this.sysBtn.dataset.place = 'system'
    this.sysDot.hidden = true
    const gear = glyph('gear-six', 'Sistema')
    gear.setAttribute('aria-hidden', 'true')
    this.sysDotText.hidden = true
    this.sysBtn.append(gear, el('span', 'rg-sys-open-t', 'Sistema'), this.sysDot, this.sysDotText)
    this.reservedHost.append(this.sysBtn)
    this.paintColumn()
    this.element.addEventListener('click', ev => this.onClick(ev))
    this.element.addEventListener('keydown', ev => this.onKey(ev))
    this.element.addEventListener('dblclick', ev => this.onDoubleClick(ev))
    this.treeHost.addEventListener('focusin', ev => {
      const key = ev.target instanceof HTMLElement ? ev.target.dataset.key : undefined
      if (key && key !== this.focusKey) { this.focusKey = key; this.paintRoving() }
    })
    this.treeHost.addEventListener('contextmenu', ev => {
      if (ev.target instanceof Element && ev.target.closest('.rg-rename')) return
      const r = ev.target instanceof Element ? ev.target.closest<HTMLElement>('[data-key]') : null
      const target = targetOf(r?.dataset.target)
      if (!r || !target) return
      ev.preventDefault()
      this.focusRow(r.dataset.key!)
      this.openMenu(target, r, { x: ev.clientX, y: ev.clientY })
    })
    // An effort's line (a section's, in the left column or over the phone's conversation, or a card): its menu.
    this.element.addEventListener('contextmenu', ev => {
      const r = ev.target instanceof Element ? ev.target.closest<HTMLElement>('.rg-ef[data-target], .rg-wait[data-target]') : null
      const target = targetOf(r?.dataset.target)
      if (!r || target?.kind !== 'effort') return
      ev.preventDefault()
      this.host.rowMenu(target, r, { x: ev.clientX, y: ev.clientY })
    })
    this.ro = new ResizeObserver(() => {
      const w = this.host.tierWidth?.() ?? this.element.clientWidth
      if (w > 0) this.applyTier(w)
      // Another tab came over the pane.
      if (!shows(this.element)) this.clicks.cancel()
      this.placeConversations()
    })
    this.ro.observe(this.element)
    this.ro.observe(this.quickCol)
    // Tablet: Esc in the panel over the conversation (or on its button) closes it, once nothing inside took the key.
    this.element.addEventListener('keydown', ev => {
      if (ev.key !== 'Escape' || ev.defaultPrevented || !this.sheetOpen) return
      const t = ev.target instanceof Node ? ev.target : null
      if (!t || !(this.sheetEl().contains(t) || this.sheetBtn.contains(t))) return
      ev.preventDefault()
      this.setSheet(false, true)
    })
    this.paintMode()
    this.paintTabs()
    this.paintVoid()
    this.paintMembersHead()
    this.paintTools()
    this.paintSide()
  }

  /** "Por mesa" or "Por agente", kept in the layout. */
  setView(view: RegencyView): void {
    if (this.state.view === view) return
    this.setLayout(setView(this.state, view))
    this.repaint()
  }

  /** The state filter of the tree, kept in the layout. */
  setFilter(filter: TreeFilter): void {
    if (this.state.filter === filter) return
    this.setLayout(setFilter(this.state, filter))
    this.repaint()
  }

  /** Back to the default filter: not a choice, so nothing is marked as chosen. */
  resetFilter(): void {
    if (this.state.filter === DEFAULT_FILTER) return
    this.setLayout(resetFilter(this.state))
    this.repaint()
  }

  /** The tree's search (not kept). The field is the same element before and after: its caret is untouched. */
  setQuery(query: string): void {
    if (this.searchInput.value !== query) this.searchInput.value = query
    if (this.query === query) return
    this.query = query
    this.repaint()
  }

  get searchText(): string { return this.query }

  /** The tier the pane is drawn in now (the ruler of four, by the pane's width). */
  get tier(): Tier { return (this.element.dataset.tier as Tier | undefined) ?? 'desktop' }

  /** The tablet's panel over the conversation is up. */
  get sheetShown(): boolean { return this.sheetOpen }

  // ---------------------------------------------------------------- the four tiers

  /**
   * The pane's width decides the tier (the ruler of four), and only it. A change of tier moves nothing out of the DOM but
   * "Sistema" (its rail on the TV): what is open (the card, "+ Novo", a menu, "Sistema") stays, and the keyboard with it.
   */
  private applyTier(width: number): void {
    const next = tierOf(width)
    const step = tierStep(width)
    if (step) { if (this.element.dataset.step !== step) this.element.dataset.step = step }
    else delete this.element.dataset.step
    if (this.element.dataset.tier === next) { this.placeLeft(); return }
    const focusIn = this.focusPlace()
    const active = document.activeElement
    this.element.dataset.tier = next
    const l = layoutOnTier(this.state, next, focusIn)
    if (l !== this.state) this.setLayout(l)
    if (next !== 'tablet') this.setSheet(false, false)
    this.placeSystem()
    this.paintSide()
    this.paintColumn()
    this.paintSystem()
    this.placeLeft()
    // A move of "Sistema" between its column and its rail takes the keyboard from it: it goes back to the same element.
    if (active instanceof HTMLElement && active !== document.activeElement && active.isConnected && this.element.contains(active)) active.focus({ preventScroll: true })
    // The new tier may fold away what has the keyboard (a tree row, on the phone): a repaint would then drop it to the body.
    if (active && this.element.contains(active)) this.holdFocus()
  }

  /**
   * The pane itself takes the keyboard unless something visible in it has it. Its ring shows only when the person came by keys:
   * on its own the browser also shows it after a click on what keeps the focus where it was (the capsule, from a terminal).
   */
  private holdFocus(): void {
    const a = document.activeElement
    if (!a || !this.element.contains(a) || a.getClientRects().length === 0) {
      const how: FocusOptions & { focusVisible?: boolean } = { preventScroll: true, ...(this.byKeys === undefined ? {} : { focusVisible: this.byKeys }) }
      this.element.focus(how)
    }
  }

  /** Where the keyboard is among the side places (for the tier's change). */
  private focusPlace(): 'waiting' | 'tether' | 'system' | undefined {
    const a = document.activeElement
    if (!(a instanceof HTMLElement)) return undefined
    if (this.sysView.element.contains(a)) return 'system'
    if (this.left.contains(a)) return 'waiting'
    if (this.right.contains(a)) return 'tether'
    return undefined
  }

  /** "Sistema" lives in the tree's column, or in its own rail on the TV. */
  private placeSystem(): void {
    const host = this.tier === 'wide' ? this.sysRail : this.right
    if (this.sysView.element.parentElement !== host) host.append(this.sysView.element)
  }

  /** The tablet's switch, its panel's button and the counts on them. */
  private buildTiers(): void {
    this.sideSeg.setAttribute('role', 'radiogroup')
    this.sideSeg.setAttribute('aria-label', 'O que a coluna mostra')
    const seg = (side: TabletSide, label: string, name: string, tip: string): HTMLButtonElement => {
      const b = el('button', 'rg-side-b')
      b.type = 'button'
      b.dataset.action = `side:${side}`
      b.dataset.side = side
      b.title = tip
      b.setAttribute('role', 'radio')
      const g = glyph(name, label)
      g.setAttribute('aria-hidden', 'true')
      b.append(g, el('span', 'rg-side-t', label))
      if (side === 'waiting') b.append(el('span', 'cnt rg-side-cnt'))
      return b
    }
    this.sideSeg.append(
      seg('waiting', 'Esperam você', 'bell', 'A coluna mostra quem espera você e os canais'),
      seg('tether', 'Mesas', 'tree-view', 'A coluna mostra as mesas e guias'),
    )
    this.sheetBtn.type = 'button'
    this.sheetBtn.dataset.action = 'sheet'
    this.sheetBtn.setAttribute('aria-expanded', 'false')
    this.sheetRail.append(this.sheetBtn)
    this.sheetCount.hidden = true
    this.quickCol.setAttribute('aria-label', 'Visão rápida')
    this.quickCol.dataset.open = 'false'
    const empty = el('div', 'rg-qcol-empty')
    const eye = glyph('sidebar-simple', 'Visão rápida')
    eye.setAttribute('aria-hidden', 'true')
    empty.append(eye, el('p', 'rg-void-t', 'Clique numa guia para vê-la aqui'), el('p', 'rg-void-s', 'Espaço numa linha da árvore também espia; Enter vai até a guia.'))
    this.quickCol.append(empty)
    this.sysRail.setAttribute('aria-label', 'Sistema')
    this.sysRail.append(this.sumHost)
  }

  /** The tablet's side column and the button of the other place (its icon, its words and, for who waits, the count). */
  private paintSide(): void {
    const side = tabletSideOf(this.state)
    if (this.element.dataset.side !== side) this.element.dataset.side = side
    for (const b of this.sideSeg.querySelectorAll<HTMLElement>('.rg-side-b')) b.setAttribute('aria-checked', String(b.dataset.side === side))
    const other = otherSide(side)
    if (this.sheetBtn.dataset.other === other) return
    this.sheetBtn.dataset.other = other
    const tip = other === 'tether' ? 'Abrir as Mesas por cima do canal' : 'Abrir Esperam você e Canais por cima do canal'
    this.sheetBtn.title = tip
    this.sheetBtn.setAttribute('aria-label', tip)
    const g = glyph(other === 'tether' ? 'tree-view' : 'bell', tip)
    g.setAttribute('aria-hidden', 'true')
    this.sheetBtn.replaceChildren(g, this.sheetCount)
    this.paintCounts()
  }

  /** The tablet's side column shows `side` (kept in the layout); the panel over the conversation closes. */
  setSide(side: TabletSide): void {
    this.setSheet(false, false)
    if (tabletSideOf(this.state) === side) return
    this.setLayout(setTabletSide(this.state, side))
    this.paintSide()
  }

  /** The place in the panel over the conversation: the one the side column does not show. */
  private sheetEl(): HTMLElement { return tabletSideOf(this.state) === 'tether' ? this.left : this.right }

  /**
   * The tablet's panel over the conversation (it does not push it): opened by the rail's button, closed by it, by Esc and by a
   * press outside it. `focus`: opening, the keyboard goes into it; closing, back to the button.
   */
  setSheet(open: boolean, focus: boolean): void {
    if (open && this.tier !== 'tablet') return
    if (this.sheetOpen === open) return
    this.sheetOpen = open
    if (open) this.element.dataset.sheet = 'open'
    else delete this.element.dataset.sheet
    this.sheetBtn.setAttribute('aria-expanded', String(open))
    if (open) {
      document.addEventListener('pointerdown', this.onOutside, true)
      if (focus) {
        const sheet = this.sheetEl()
        const first = sheet.querySelector<HTMLElement>('.rg-tree [data-key][tabindex="0"]') ?? sheet.querySelector<HTMLElement>('[data-target], button')
        first?.focus({ preventScroll: true })
      }
    } else {
      document.removeEventListener('pointerdown', this.onOutside, true)
      if (focus) this.sheetBtn.focus({ preventScroll: true })
    }
  }

  /** A press outside the panel closes it (a menu, the card or a dialog it opened are not outside). */
  private readonly onOutside = (ev: PointerEvent): void => {
    const t = ev.target instanceof Element ? ev.target : null
    if (!t || this.sheetEl().contains(t) || this.sheetBtn.contains(t) || t.closest('#ctx-menu, #peek, dialog')) return
    this.setSheet(false, false)
  }

  /**
   * A row picked in the panel over the conversation (a conversation chosen, a quick view): the panel steps away so what was
   * picked is seen, and the keyboard goes to the panel's button.
   */
  private afterPick(row: HTMLElement): void {
    if (!this.sheetOpen || !this.sheetEl().contains(row)) return
    this.setSheet(false, false)
    this.sheetBtn.focus({ preventScroll: true })
  }

  /** The tree is about to get the keyboard (a row the person made or asked for): on the tablet, the side column shows it. */
  private revealTree(): void {
    if (this.tier === 'tablet' && tabletSideOf(this.state) !== 'tether') this.setSide('tether')
  }

  /** The divider: a drag, a double click or its keys set the left column's width; `store` keeps it. */
  private buildSash(store: LeftWidthStore): void {
    const sash = el('div', 'rg-sash')
    this.sash = sash
    sash.hidden = true // until the pane has a width (placeLeft)
    sash.tabIndex = 0
    sash.title = 'Arraste ou use as setas para mudar a largura; duplo clique volta ao padrão'
    sash.setAttribute('role', 'separator')
    sash.setAttribute('aria-orientation', 'vertical')
    sash.setAttribute('aria-label', 'Largura da coluna da esquerda')
    sash.setAttribute('aria-valuemin', String(LEFT_MIN))
    this.left.after(sash)
    const signal = this.sashOff.signal
    sash.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || this.leftDrag || !this.leftNow) return
      ev.preventDefault()
      sash.setPointerCapture(ev.pointerId)
      this.leftDrag = { pointerId: ev.pointerId, startX: ev.clientX, from: this.leftNow.shown, moved: false, width: undefined }
      this.element.classList.add('rg-left-resizing')
    }, { signal })
    sash.addEventListener('pointermove', ev => {
      const d = this.leftDrag
      if (!d || d.pointerId !== ev.pointerId) return
      const dx = ev.clientX - d.startX
      d.moved = leftDragMoved(d.moved, dx)
      if (!d.moved) return
      d.width = d.from + dx
      this.placeLeft()
    }, { signal })
    sash.addEventListener('pointerup', ev => {
      const d = this.leftDrag
      if (!d || d.pointerId !== ev.pointerId) return
      const keep = this.leftNow && leftDragEnd(d.moved, d.from, this.leftNow.shown)
      this.dropLeftDrag()
      if (keep !== undefined) store.set(keep)
      this.placeLeft()
    }, { signal })
    // After a release the capture is lost too: by then the drag is over and there is nothing to undo.
    for (const type of ['pointercancel', 'lostpointercapture'] as const) {
      sash.addEventListener(type, ev => {
        if (this.leftDrag?.pointerId !== ev.pointerId) return
        this.dropLeftDrag()
        this.placeLeft()
      }, { signal })
    }
    sash.addEventListener('dblclick', ev => {
      ev.preventDefault()
      ev.stopPropagation()
      this.dropLeftDrag()
      store.clear()
      this.placeLeft()
    }, { signal })
    sash.addEventListener('keydown', ev => {
      const step = this.leftNow && leftKeyStep(ev, this.leftNow)
      if (!step) return
      ev.preventDefault()
      ev.stopPropagation()
      if (this.leftDrag || step.type === 'keep') return
      if (step.type === 'clear') store.clear()
      else store.set(step.width)
      this.placeLeft()
    }, { signal })
  }

  /** Ends the drag of the divider and keeps nothing; `placeLeft` then draws the choice again. */
  private dropLeftDrag(): void {
    if (!this.leftDrag) return
    this.leftDrag = undefined
    this.element.classList.remove('rg-left-resizing')
  }

  /**
   * Draws the left column's width for this tier, mode and pane width, then the TV's quick column, which moves with it (its
   * size may stay the same, so its observer would not tell).
   */
  private placeLeft(): void {
    const { sash } = this
    const store = this.host.leftWidth
    if (sash && store) {
      const tier = leftTierOf(this.tier, this.state.mode)
      const width = this.element.clientWidth
      if (!tier) {
        this.dropLeftDrag()
        this.leftNow = undefined
        sash.hidden = true
        this.element.style.removeProperty('--rg-left-w')
      } else if (width > 0) { // 0: the pane is hidden, and what was drawn stays
        const now = leftWidthOf(this.leftDrag?.width ?? store.get(), tier, width)
        this.leftNow = now
        this.element.style.setProperty('--rg-left-w', `${now.shown}px`)
        sash.setAttribute('aria-valuemax', String(now.max))
        sash.setAttribute('aria-valuenow', String(now.shown))
        sash.hidden = false
      }
    }
    this.placeQuickColumn()
  }

  /**
   * TV: the docked card fills the quick view's column. The core docks it over the conversation (quickAnchor); regency.css,
   * on the TV only, moves it by these four values to the column (the card's own place and size come back on any other tier).
   */
  private placeQuickColumn(): void {
    if (this.tier !== 'wide') return
    const r = this.quickCol.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return
    const s = document.documentElement.style
    const gap = 8
    const set = (k: string, v: number): void => { const px = `${Math.round(v)}px`; if (s.getPropertyValue(k) !== px) s.setProperty(k, px) }
    set('--rg-qcol-left', r.left + gap)
    set('--rg-qcol-top', r.top + gap)
    set('--rg-qcol-width', r.width - 2 * gap)
    set('--rg-qcol-height', r.height - 2 * gap)
  }

  /** What the E2E reads of the tiers: the tier, its step, the tablet's side and panel, the TV's quick column. */
  tierSnapshot(): { tier: Tier; step?: string; side: TabletSide; sheet: boolean; quickOpen: boolean } {
    return {
      tier: this.tier,
      ...(this.element.dataset.step ? { step: this.element.dataset.step } : {}),
      side: tabletSideOf(this.state),
      sheet: this.sheetOpen,
      quickOpen: this.quickCol.dataset.open === 'true',
    }
  }

  /**
   * What the quick view docks on: the conversation's body under its bar (the bar's actions stay in reach), else the
   * conversation column, else the whole pane when the column is not on screen (the phone's other tabs).
   */
  quickAnchor(): HTMLElement {
    const r = this.quickHost.getBoundingClientRect()
    return r.width > 0 && r.height > 0 ? this.quickHost : this.element
  }

  /**
   * What the docked card needs of the Regency besides its anchor: the whole Regency (the large card's box and the bounds of
   * a drag) and what the tier allows right now (quick-card-rules.ts quickAbilities; the TV's own column does not move).
   */
  quickFrame(): QuickFrame {
    return { area: this.element, abilities: () => quickAbilities(this.tier, tierPlan(this.tier, this.state).quick === 'column') }
  }

  /** "Gerir" or "Imersão", kept in the pane's layout. */
  setMode(mode: RegencyMode): void {
    if (this.state.mode === mode) return
    // The keyboard leaves a column that folds into an edge for the conversation, never for the page's body.
    const active = document.activeElement
    const lost = active instanceof HTMLElement && (this.left.contains(active) || active === this.sash || this.right.contains(active) || this.sysRail.contains(active))
    this.setLayout(toggleMode(this.state))
    this.paintMode()
    this.setSheet(false, false)
    this.paintColumn()
    this.paintSystem()
    this.placeLeft()
    if (lost && mode === 'immersion') this.focus()
  }

  toggleMode(): void { this.setMode(this.state.mode === 'immersion' ? 'manage' : 'immersion') }

  /** The phone's place shown (kept in the layout as `narrowTab`). */
  setTab(tab: NarrowTab): void {
    if (this.state.narrowTab === tab) return
    this.clicks.cancel()
    this.setLayout(setNarrowTab(this.state, tab))
    this.paintTabs()
  }

  /** Paints what changed since the last paint (the model, the chosen channel, the folds). */
  paint(): void {
    if (this.disposed || !this.api) return
    this.clicks.check() // every change of the efforts or of the channels comes here
    for (const [id, p] of this.parked) if (this.seats.release(p.view)) this.parked.delete(id)
    this.syncCenter()
    this.paintSystem()
    const { model, counts } = this.host.view({ collapsed: this.modelFolds, filter: this.state.filter, query: this.query, effortFolds: this.state.effortFolds ?? [] })
    this.foldable = foldableIds(model, this.state.view)
    const ctx = this.context()
    if (!this.opened && !ctx.loading) {
      this.opened = true
      const tab = openingTab(this.state.narrowTab, model.waiting.length)
      if (tab !== this.state.narrowTab) this.setTab(tab)
    }
    this.paintTools(counts)
    if (this.host.phoneTurns) {
      const convs = ctx.convsOpen === false ? 'conv' : 'list'
      if (this.element.dataset.convs !== convs) this.element.dataset.convs = convs
    }
    const view = this.state.view
    // The minute is in the signature while "Fechadas" shows lines: their "há 5 min" ages.
    const minute = model.closed.rows.length > 0 || this.doneBlocks.size > 0 ? Math.floor(Date.now() / 60_000) : 0
    const sig = `${modelSignature(model)}|${this.state.channelId ?? ''}|${GROUP_IDS.filter(g => ctx.groupClosed(g)).join()}|${ctx.canStar}|${ctx.canOpenEffort}|${ctx.clickedEffort ?? ''}|${[...this.doneBlocks].join()}|${ctx.convsOpen}|${this.stalledOpen}|${ctx.waitingFolded}|${ctx.channelsFolded}|${ctx.loading}|${view}|${minute}|${this.host.afarKey?.() ?? ''}`
    if (sig === this.signature) return
    this.signature = sig
    this.paints++
    this.painted = model
    this.waitingCount = model.waiting.length
    this.paintCounts()
    const narrowed = narrows(this.state.filter) ||this.query.trim() !== ''
    // A name being typed in a row keeps its row: the tree waits (the next paint after the rename draws it whole).
    const holdTree = this.rename !== undefined
    if (holdTree) this.signature = ''
    this.keepFocus(() => {
      // A short answer being typed in a decision card survives the repaint: its text (regency-work.ts), its caret and the keyboard.
      // Keyed by effort and decision (d1 exists in every effort); the card is redone when its decision is edited, the draft stays.
      const carets = this.answerFields().filter(f => f.input.value !== '' || f.input === document.activeElement)
        .map(f => ({ ...f, focused: f.input === document.activeElement, start: f.input.selectionStart, end: f.input.selectionEnd }))
      const open = model.waiting.flatMap(w => (w.decision ? [{ effort: w.target.id, decision: w.decision.id, rev: w.decision.rev }] : []))
      this.answers.repaint(open, () => paintWaiting(this.waitHost, model, ctx))
      for (const { effort, decision, input } of this.answerFields()) {
        const c = carets.find(x => x.effort === effort && x.decision === decision)
        if (!c) continue
        if (c.focused) input.focus({ preventScroll: true })
        input.setSelectionRange(c.start, c.end)
      }
      paintFavorites(this.favHost, model, ctx)
      paintEfforts(this.efHost, model, ctx)
      paintConversations(this.convHost, model, ctx)
      if (holdTree) return
      paintTree(this.treeHost, model, { ...ctx, view, narrowed })
      this.rows = flatRows(model, view)
    })
    this.paintRoving()
    this.markQuick()
    this.markEffortSelected()
    this.markClicked()
    this.markStarring()
    this.showFresh()
    const ch = this.state.channelId ? this.host.channel(this.state.channelId) : undefined
    this.closedBar.hidden = !(ch?.closed)
    this.paintVoid()
    this.work.painted(true)
    this.paintLeft()
  }

  // ---------------------------------------------------------------- what would be lost with this pane (pane-work.ts)

  pending(): Pending { return this.sum.pending() }

  settle(): Promise<boolean> { return this.sum.settle!() }

  capture(): RegencyDraft | undefined {
    const sum = this.sum.capture!()
    return sum === undefined ? undefined : new RegencyDraft(this.seats.ids(), sum)
  }

  /**
   * Before the first painting too. Each part is all or nothing, and one that this pane does not take now (it has something of
   * its own) stays in the draft, for another try. A channel's part gets its seat here, whatever the centre shows.
   */
  restore(draft: unknown): boolean {
    if (!(draft instanceof RegencyDraft) || this.disposed) return false
    this.seats.expect(draft.channels)
    const taken = this.sum.restore!(draft.sum)
    this.seats.prune()
    return taken
  }

  leaving(): () => void {
    const typing = this.rename && !this.rename.sent && this.rename.input === document.activeElement ? this.rename.input : undefined
    const undo = this.sum.leaving!()
    return () => {
      undo()
      // The name being typed goes on: with no keyboard its field would stay open, and the tree would wait for it.
      if (typing?.isConnected && this.rename?.input === typing && (!document.activeElement || document.activeElement === document.body)) typing.focus({ preventScroll: true })
    }
  }

  private answerFields(): Array<AnswerField & { input: HTMLTextAreaElement }> {
    return [...this.waitHost.querySelectorAll<HTMLElement>('[data-decision]')].flatMap(card => {
      const effort = targetOf(card.dataset.target)?.id
      const { decision, rev } = card.dataset
      const input = card.querySelector<HTMLTextAreaElement>('.rg-dec-in')
      return effort === undefined || decision === undefined || !input ? [] : [{ effort, decision, rev: rev === undefined ? undefined : Number(rev), input }]
    })
  }

  private renameParts(): Part[] {
    const r = this.rename
    return r && !r.sent ? this.renamePart(r, r.input.value) : []
  }

  private renamePart({ key, what, old, commit }: Omit<Rename, 'input' | 'sent'>, text: string): Part[] {
    if (newName(text, old, what) === undefined) return []
    const label = what === 'desk' ? 'nome da mesa não salvo' : 'nome da guia não salvo'
    return [{ field: RENAME, label, text: `${old} → ${text}`, value: { key, what, old, text, commit } satisfies RenameValue }]
  }

  /**
   * Only by hand: while a name is being typed the tree waits, so its field opens with the keyboard, which is the person's to
   * give. Its row must be in sight, for the same reason.
   */
  private putRename(part: Part, byHand: boolean): boolean {
    if (part.field !== RENAME || !byHand || this.renameParts().length > 0) return false
    const { key, what, text, commit } = part.value as RenameValue
    if (!this.rowEl(key)) return false
    this.setMode('manage')
    if (this.tier === 'mobile') this.setTab('tether')
    this.revealTree()
    this.closeSystem()
    return this.startRename(key, commit, what, text)
  }

  /** The box of what could not go back to its place: each with what it says and its two ways out. */
  private paintLeft(): void {
    if (this.disposed || !this.painted) return
    // A channel that left the centre is there, in "Canais"; a folded card and another section of "Sistema" are there too.
    const there = (id: string): boolean => this.host.loading() || this.host.channel(id) !== undefined
    const rows = [...this.work.rows(), ...this.answers.rows(), ...this.sysView.rowsLeft(), ...this.seats.rows(there)]
    const drawn = JSON.stringify(rows.map(r => [r.id, r.text]))
    if (drawn === this.leftDrawn) return
    this.leftDrawn = drawn
    this.leftHost.hidden = rows.length === 0
    if (rows.length === 0) { this.leftHost.replaceChildren(); return }
    const head = el('div', 'rg-hd')
    head.append(el('span', 'rg-hd-t', 'Não voltou para o lugar'))
    this.leftHost.replaceChildren(head, el('p', 'rg-empty', 'Isto foi escrito aqui e não foi salvo nem enviado.'), ...rows.map(r => {
      const box = el('div', 'rg-sr-x')
      const said = el('p', 'rg-sr-msg strong', r.label)
      box.append(said)
      if (r.text) {
        const line = el('div', 'rg-dec-free')
        const text = el('textarea', 'rg-dec-in')
        text.rows = 3
        text.readOnly = true
        text.value = r.text
        text.setAttribute('aria-label', r.label)
        line.append(text)
        box.append(line)
      }
      const err = el('p', 'rg-sr-err', 'Ainda não dá para pôr de volta.')
      err.setAttribute('role', 'status')
      err.hidden = true
      const back = el('button', 'rg-sys-btn', 'Pôr de volta')
      back.type = 'button'
      back.addEventListener('click', () => { if (!r.putBack()) err.hidden = false })
      const discard = el('button', 'rg-sys-btn', 'Descartar')
      discard.type = 'button'
      discard.addEventListener('click', () => { r.discard() })
      const acts = el('div', 'rg-sr-btns')
      acts.append(back, discard)
      box.append(err, acts)
      return box
    }))
  }

  /** What the model folds: the layout's folds, plus "Fechadas" unless the layout says it is open. */
  get modelFolds(): readonly string[] {
    const open = this.state.collapsed.includes(CLOSED_OPEN)
    return open ? this.state.collapsed : [...this.state.collapsed, CLOSED_ID]
  }

  /** "Recolher tudo": every group of the view in use folds. */
  foldAllGroups(): void {
    this.setLayout(foldAll(this.state, this.foldable))
    this.repaint()
  }

  /** "Expandir tudo": every group of the view in use opens. */
  unfoldAllGroups(): void {
    this.setLayout(unfoldAll(this.state, this.foldable))
    this.repaint()
  }

  /** "Uma de cada vez" on or off; turning it on changes nothing on screen. */
  toggleOneOpen(): void { this.setLayout(toggleOneOpen(this.state)) }

  private openFoldMenu(): void {
    const r = this.foldBtn.getBoundingClientRect()
    this.host.menu?.(Math.round(r.left), Math.round(r.bottom + 2), [
      { id: 'regency.fold-all', icon: 'arrows-in-line-vertical', label: 'Recolher tudo', run: () => this.foldAllGroups() },
      { id: 'regency.unfold-all', icon: 'arrows-out-line-vertical', label: 'Expandir tudo', run: () => this.unfoldAllGroups() },
      { id: 'regency.one-open', icon: 'list-numbers', label: 'Uma de cada vez', checked: this.state.oneOpen === true, run: () => this.toggleOneOpen() },
    ])
  }

  /** "Fechadas" opened or folded, kept in the layout. */
  setClosedOpen(open: boolean): void {
    if (this.state.collapsed.includes(CLOSED_OPEN) === open) return
    this.setLayout(toggleCollapsed(this.state, CLOSED_OPEN))
    this.repaint()
  }

  /**
   * A session was reopened on `deskId` from "Fechadas": the person stays where she is, and the tree shows the new row (its desk
   * and agent group open if they were folded) with a brief highlight. Nothing takes the keyboard.
   */
  announce(slotId: string, deskId: string, opts: { focus?: boolean } = {}): void {
    let next = this.state
    for (const id of [deskId, slotId]) if (next.collapsed.includes(id)) next = toggleCollapsed(next, id)
    if (next !== this.state) this.setLayout(next)
    this.freshen([`agent:${slotId}`, `pane:${slotId}`], opts.focus === true)
  }

  /** A desk "+ Novo" just made: its row glows (and, with `focus`, gets the keyboard) once the tree draws it. */
  announceDesk(deskId: string, opts: { focus?: boolean } = {}): void {
    if (this.state.view !== 'desk') this.setLayout(setView(this.state, 'desk'))
    this.freshen([`desk:${deskId}`], opts.focus === true)
  }

  private freshen(targets: readonly string[], focus: boolean): void {
    // Made by "+ Novo": a search or a filter that would hide the new row goes (the person asked to see it).
    if (focus && (this.query !== '' || narrows(this.state.filter))) {
      this.query = ''
      this.searchInput.value = ''
      if (narrows(this.state.filter)) this.setLayout(resetFilter(this.state))
    }
    this.fresh = { targets, until: Date.now() + FRESH_WAIT_MS, focus }
    this.repaint()
  }

  /** The new row, once it is in the tree: highlighted for a moment (the style honours reduced motion). */
  private showFresh(): void {
    const f = this.fresh
    if (!f) return
    if (Date.now() > f.until) { this.fresh = undefined; return }
    const row = [...this.treeHost.querySelectorAll<HTMLElement>('[data-key]')].find(r => f.targets.includes(r.dataset.target ?? ''))
    if (!row) return
    this.fresh = undefined
    row.classList.add('rg-fresh')
    row.scrollIntoView({ block: 'nearest' })
    if (f.focus && row.dataset.key) {
      // The person made it here: the keyboard goes to its row (on the phone, the tree is the "Tether" place).
      if (this.tier === 'mobile') this.setTab('tether')
      this.revealTree()
      this.focusRow(row.dataset.key)
    }
    setTimeout(() => row.classList.remove('rg-fresh'), FRESH_SHOWN_MS)
  }

  /**
   * The desk shown or not. The hidden desk's layer keeps its size, so the embedded view would take a line as read while
   * nobody sees it: hidden, the centre is out of the layout (its view has no height and marks nothing as seen).
   */
  setShown(on: boolean): void {
    this.element.classList.toggle('off', !on)
    this.onScreen = on
    if (!on) this.clicks.cancel()
    this.sysView.setShown(on && systemShownOf(this.state, this.tier))
  }

  // ---------------------------------------------------------------- "Sistema"

  /**
   * "Sistema" takes the right column (on `section`, or the one kept); the conversation in the centre does not move. On the
   * tablet it enters by the side column; on the TV its rail is always there and only the section changes.
   */
  openSystemColumn(section?: SystemSection): void {
    const tier = this.tier
    // On the pane itself the keyboard is on nothing yet: it goes to what was opened, as from the page's body.
    const had = this.right.contains(document.activeElement) || this.sysRail.contains(document.activeElement) || document.activeElement === this.element
    this.setLayout(openSystemOn(this.state, tier, section))
    if (tier === 'tablet') { this.setSheet(false, false); this.paintSide() }
    this.paintColumn()
    this.paintSystem()
    if (had || document.activeElement === document.body || document.activeElement === null) this.sysView.focusTab()
  }

  /** The open section of "Sistema" (kept in the layout). */
  setSystemSection(section: SystemSection): void {
    const tier = this.tier
    if (systemShownOf(this.state, tier) && systemSectionOf(this.state) === section) return
    this.setLayout(tier === 'wide' ? openSystemOn(this.state, tier, section) : setSystemSection(this.state, section))
    this.paintColumn()
    this.paintSystem()
  }

  /** "voltar ao tether": the tree comes back; the section stays kept. `focus`: the keyboard goes to the foot's "Sistema". */
  closeSystem(focus = false): void {
    if (rightColumnOf(this.state) !== 'system') return
    this.setLayout(backToTether(this.state))
    this.paintColumn()
    if (focus) this.sysBtn.focus({ preventScroll: true })
  }

  /** The right column shows the tree or "Sistema"; the one clock of "Sistema" runs only while it is on screen. */
  private paintColumn(): void {
    const sys = treeColumnOf(this.state, this.tier) === 'system'
    if (this.right.dataset.column !== (sys ? 'system' : 'tether')) this.right.dataset.column = sys ? 'system' : 'tether'
    this.right.setAttribute('aria-label', sys ? 'Sistema' : 'Neste canal e as mesas')
    this.sysView.setShown(systemShownOf(this.state, this.tier) && this.onScreen)
  }

  /** The red dot on the foot and on the edge, and the open section when "Sistema" shows. */
  private paintSystem(): void {
    const model = this.host.system.model()
    this.sysView.check(model)
    const dot = model.dot
    const tip = dot.show ? `Sistema: ${dot.tooltip}` : SYSTEM_TIP
    for (const [b, d] of [[this.sysBtn, this.sysDot], [this.edgeSys, this.edgeSysDot]] as const) {
      d.hidden = !dot.show
      d.title = dot.tooltip
      if (b.title !== tip) { b.title = tip; b.setAttribute('aria-label', tip) }
    }
    this.sysDotText.hidden = !dot.show
    if (this.sysDotText.textContent !== dot.text) this.sysDotText.textContent = dot.text
    if (systemShownOf(this.state, this.tier)) this.sysView.paint(systemSectionOf(this.state), model)
    if (this.tier === 'wide') {
      const sum = systemSummary(model)
      const sig = JSON.stringify(sum)
      if (sig !== this.sumSignature) { this.sumSignature = sig; paintSummary(this.sumHost, sum) }
    }
  }

  /** What the E2E reads of "Sistema": the column (`rail` on the TV), the section, the dots and the rows as drawn. */
  systemSnapshot(): { column: string; section: SystemSection; dot: { foot: boolean; edge: boolean; tip: string }; view: ReturnType<SystemView['snapshot']> } {
    return {
      column: this.tier === 'wide' ? 'rail' : rightColumnOf(this.state),
      section: systemSectionOf(this.state),
      dot: { foot: !this.sysDot.hidden, edge: !this.edgeSysDot.hidden, tip: this.sysBtn.title },
      view: this.sysView.snapshot(),
    }
  }

  /** Chooses the channel in the centre (undefined clears it). */
  select(channelId: string | undefined): void {
    this.clicks.cancel()
    if (this.state.channelId === channelId) return
    this.setLayout(selectChannel(this.state, channelId))
    this.signature = ''
    this.paint()
  }

  /** The row being renamed now (the E2E reads it). */
  get renamingKey(): string | undefined { return this.rename?.key }

  /**
   * "Renomear" in a row's menu: a field in place of the row's name, with the keyboard. Enter (or leaving the field) keeps
   * the name through `commit`; Esc keeps the old one. Repaints by events leave the row alone meanwhile; once done, the
   * tree is painted again and the row (or the one now in its place) gets the keyboard back. A name refused, or left by
   * another rename, goes to the box of what is not saved. `text`: a name already typed.
   */
  startRename(key: string, commit: RenameCommit, what: Renamed, text?: string): boolean {
    const left = this.renameParts()
    this.endRename?.(false)
    for (const p of left) this.work.keep(p)
    const row = this.rowEl(key)
    const name = row?.querySelector<HTMLElement>('.rg-dn, .rg-gn, .aid-name')
    // The row's name is still being saved.
    if (!row || !name || row.querySelector('.rg-rename')) return false
    const old = name.textContent ?? ''
    const input = el('input', 'rg-rename')
    input.type = 'text'
    input.value = text ?? old
    input.spellcheck = false
    input.autocomplete = 'off'
    input.setAttribute('aria-label', what === 'desk' ? 'Novo nome da mesa' : 'Novo nome da guia')
    input.title = 'Enter grava · Esc cancela'
    const hidden = [name, ...row.querySelectorAll<HTMLElement>('.rg-sub')]
    for (const h of hidden) h.hidden = true
    ;(name.closest('.aid-view') ?? name).after(input)
    row.classList.add('rg-renaming')
    const mine: Rename = { key, what, old, commit, input, sent: false }
    this.rename = mine
    const at = this.rows.findIndex(r => r.key === key)
    let done = false
    // `byKey`: Enter or Esc, the keyboard goes back to the row; a click elsewhere keeps the keyboard where it went.
    const end = (keep: boolean, byKey = false): void => {
      if (done || this.disposed) return
      done = true
      this.endRename = undefined
      const next = keep ? newName(input.value, old, what) : undefined
      const finish = (): void => {
        if (this.rename !== mine) {
          // Another name is being typed, and the tree waits for it: only this row goes back to what it was.
          input.remove()
          for (const h of hidden) h.hidden = false
          row.classList.remove('rg-renaming')
          return
        }
        const back = byKey || document.activeElement === document.body || document.activeElement === input
        this.rename = undefined
        this.repaint()
        if (back) this.focusRowNear(key, at)
      }
      if (next === undefined) { finish(); return }
      mine.sent = true
      input.readOnly = true
      void this.work.saveField('rename', 'nome sendo salvo', async () => {
        let ok = false
        try { ok = await commit(next) } catch { /* refused */ }
        if (!this.disposed) {
          finish()
          if (!ok) for (const p of this.renamePart(mine, input.value)) this.work.keep(p)
        }
        if (!ok) this.host.renameRefused(what)
      })
    }
    this.endRename = end
    input.addEventListener('keydown', ev => {
      ev.stopPropagation()
      if (ev.key === 'Enter') { ev.preventDefault(); end(true, true) }
      else if (ev.key === 'Escape') { ev.preventDefault(); end(false, true) }
    })
    // Not while the pane leaves, nor after: taking the field out may tell it that it lost the focus.
    input.addEventListener('blur', () => { if (!this.work.blurOff) end(true) })
    input.addEventListener('click', ev => ev.stopPropagation())
    input.focus()
    input.select()
    return true
  }

  /**
   * "O que <agente> tem": the view by agent, with the agent's group open and the keyboard on it. The person asked for it:
   * a search or a filter that would hide the group is cleared.
   */
  showAgent(paneId: string): void {
    const key = paneRowKey({ kind: 'agent', id: paneId })
    let next = this.state.view === 'agent' ? this.state : setView(this.state, 'agent')
    if (next.collapsed.includes(paneId)) next = toggleCollapsed(next, paneId)
    if (next !== this.state) this.setLayout(next)
    this.repaint()
    if (!this.rowEl(key) && (this.query !== '' || narrows(this.state.filter))) {
      this.query = ''
      this.searchInput.value = ''
      if (narrows(this.state.filter)) this.setLayout(resetFilter(this.state))
      this.repaint()
    }
    this.revealTree()
    this.focusRow(key)
  }

  /**
   * The automatic focus: the channel in the centre; with none, the pane itself (or what in it already has the keyboard), never
   * a line. A line would count as the person's place when the width changes (`layoutOnTier`); from the pane, the first arrow
   * or Tab goes in (`onEntryKey`).
   */
  focus(): void {
    if (this.embed) this.embed.focus()
    this.holdFocus()
  }

  /** Where the first arrow goes: the first line on screen, else the first control. */
  private firstStop(): HTMLElement | undefined {
    const first = (sel: string): HTMLElement | undefined => [...this.element.querySelectorAll<HTMLElement>(sel)].find(shows)
    return first('[data-target][tabindex]') ?? first('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)')
  }

  /** A key with the keyboard on the pane itself: a plain arrow goes in; where that is the tree, its own keys work too. */
  private onEntryKey(ev: KeyboardEvent): void {
    const first = this.firstStop()
    if (!first) return
    if (entersPane(ev)) {
      ev.preventDefault()
      ev.stopPropagation()
      first.focus({ preventScroll: true })
      first.scrollIntoView({ block: 'nearest' })
    } else if (this.treeHost.contains(first)) this.onTreeKey(ev, this.element) // on no row: Ctrl+F, Esc, Home and End
  }

  dispose(): void {
    this.disposed = true
    this.work.end()
    this.clicks.cancel()
    document.removeEventListener('pointerdown', this.onOutside, true)
    for (const type of ['keydown', 'pointerdown']) window.removeEventListener(type, this.onInput, true)
    this.sashOff.abort()
    this.dropLeftDrag()
    this.ro?.disconnect()
    this.menuWatch?.disconnect()
    this.groupSub?.dispose()
    this.sysView.dispose()
    this.embedSub?.dispose()
    this.embed?.dispose()
    this.embed = undefined
    for (const p of this.parked.values()) p.view.dispose()
    this.parked.clear()
    this.host.gone(this)
  }

  /** Immersion's edges: the left keeps who waits (and lights when someone does); the right keeps "Neste canal" and the tether. */
  private buildEdges(): void {
    this.edgeLeft.type = 'button'
    this.edgeLeft.dataset.action = 'manage'
    this.edgeLeft.title = 'Esperam você · voltar a Gerir'
    // The bell with the number; the words are the tooltip's (no vertical text on a 42 px edge).
    const bell = glyph('bell', 'Esperam você')
    bell.setAttribute('aria-hidden', 'true')
    bell.removeAttribute('title')
    const pill = el('span', 'rg-edge-pill')
    pill.append(this.edgeCount)
    this.edgeLeft.append(bell, pill)
    this.edgeRight.dataset.action = 'manage'
    this.edgeRight.title = 'Voltar a Gerir'
    const to = (action: string, name: string, tip: string): HTMLButtonElement => {
      const b = el('button', 'rg-edge-b')
      b.type = 'button'
      b.dataset.action = action
      b.title = tip
      b.setAttribute('aria-label', tip)
      b.append(glyph(name, tip))
      return b
    }
    this.edgeRight.append(to('manage-members', 'robot', 'Neste canal'), to('manage-tether', 'tree-view', 'Mesas'))
    // "Sistema" on the edge, with the red dot of a process that fell.
    this.edgeSys.type = 'button'
    this.edgeSys.dataset.action = 'manage-system'
    this.edgeSys.title = SYSTEM_TIP
    this.edgeSys.setAttribute('aria-label', SYSTEM_TIP)
    const gear = glyph('gear-six', 'Sistema')
    gear.setAttribute('aria-hidden', 'true')
    this.edgeSysDot.hidden = true
    this.edgeSys.append(gear, this.edgeSysDot)
    this.edgeRight.append(this.edgeSys)
  }

  /** The tree's tools: the view's switch (in the heading), the search field and the state chips. */
  private buildTools(): void {
    this.viewSeg.setAttribute('role', 'radiogroup')
    this.viewSeg.setAttribute('aria-label', 'Organizar as mesas')
    for (const v of VIEWS) {
      const b = el('button', 'rg-seg-b', v.label)
      b.type = 'button'
      b.dataset.action = `view:${v.view}`
      b.dataset.view = v.view
      b.title = v.tip
      b.setAttribute('role', 'radio')
      this.viewSeg.append(b)
    }
    this.foldBtn.type = 'button'
    this.foldBtn.dataset.action = 'fold-menu'
    this.foldBtn.title = 'Recolher e expandir'
    this.foldBtn.setAttribute('aria-label', 'Recolher e expandir')
    this.foldBtn.setAttribute('aria-haspopup', 'menu')
    const stack = glyph('arrows-in-line-vertical', 'Recolher e expandir', 'caret-down')
    stack.setAttribute('aria-hidden', 'true')
    this.foldBtn.append(stack)
    this.foldBtn.hidden = this.host.menu === undefined
    this.searchBtn.type = 'button'
    this.searchBtn.dataset.action = 'search'
    this.searchBtn.title = 'Filtrar mesas e guias (Ctrl+F na árvore)'
    this.searchBtn.setAttribute('aria-label', 'Filtrar mesas e guias')
    const lens = glyph('magnifying-glass', 'Filtrar')
    lens.setAttribute('aria-hidden', 'true')
    this.searchBtn.append(lens)
    const search = this.searchBox
    this.searchInput.type = 'search'
    this.searchInput.placeholder = 'Filtrar mesas e guias…'
    this.searchInput.setAttribute('aria-label', 'Filtrar mesas e guias')
    this.searchInput.spellcheck = false
    this.searchInput.autocomplete = 'off'
    this.searchInput.addEventListener('input', () => {
      if (this.query === this.searchInput.value) return
      this.query = this.searchInput.value
      this.repaint()
    })
    this.searchClear.type = 'button'
    this.searchClear.dataset.action = 'clear-search'
    this.searchClear.title = 'Limpar a busca'
    this.searchClear.setAttribute('aria-label', 'Limpar a busca')
    this.searchClear.append(glyph('x', 'Limpar a busca'))
    search.append(glyph('magnifying-glass', 'Buscar'), this.searchInput, this.searchClear)
    this.chips.setAttribute('role', 'radiogroup')
    this.chips.setAttribute('aria-label', 'Filtrar por estado')
    for (const f of TREE_FILTERS) {
      const c = el('button', 'rg-chip')
      c.type = 'button'
      c.dataset.action = `filter:${f}`
      c.dataset.filter = f
      c.title = FILTERS[f].tip
      c.setAttribute('role', 'radio')
      c.append(el('span', 'rg-chip-t', FILTERS[f].label), el('span', 'rg-chip-n'))
      this.chips.append(c)
    }
    this.tools.append(search, this.chips)
  }

  /** The tools follow the layout and the counts in place: the field keeps its text, caret and focus. */
  private paintTools(counts?: StateCounts): void {
    for (const b of this.viewSeg.querySelectorAll<HTMLElement>('.rg-seg-b')) b.setAttribute('aria-checked', String(b.dataset.view === this.state.view))
    this.searchClear.hidden = this.query === ''
    const shown = this.searchOpen || this.query !== ''
    this.searchBox.hidden = !shown
    this.searchBtn.setAttribute('aria-expanded', String(shown))
    this.searchBtn.classList.toggle('on', this.query !== '')
    for (const c of this.chips.querySelectorAll<HTMLElement>('.rg-chip')) {
      const f = c.dataset.filter as TreeFilter
      c.setAttribute('aria-checked', String(f === this.state.filter))
      if (!counts) continue
      const n = counts[f]
      const cnt = c.querySelector<HTMLElement>('.rg-chip-n')!
      if (cnt.textContent !== String(n)) cnt.textContent = String(n)
      // The orange only on "Esperam você", and only while someone does.
      c.classList.toggle('al', f === 'waiting' && n > 0)
    }
  }

  /** One row of the tree is in the tab order: the focused one, else the first. */
  private paintRoving(): void {
    const rows = [...this.treeHost.querySelectorAll<HTMLElement>('[data-key]')]
    const stop = rows.find(r => r.dataset.key === this.focusKey) ?? rows[0]
    for (const r of rows) {
      const t = r === stop ? 0 : -1
      if (r.tabIndex !== t) r.tabIndex = t
    }
  }

  private rowEl(key: string): HTMLElement | undefined {
    return [...this.treeHost.querySelectorAll<HTMLElement>('[data-key]')].find(r => r.dataset.key === key)
  }

  /** Moves the tree's keyboard to a row (a key of the person: never called by an event). */
  private focusRow(key: string): void {
    this.focusKey = key
    this.paintRoving()
    const r = this.rowEl(key)
    if (!r) return
    r.focus({ preventScroll: true })
    r.scrollIntoView({ block: 'nearest' })
  }

  /**
   * Opens a row's menu (host.rowMenu) and watches it: the menu gives the keyboard back to the row it was opened on, but a
   * repaint by an event may have replaced that row meanwhile. Once no menu is up, a keyboard left on the page's body (and
   * only then: nothing else is taken) goes to the row by its key, or to the row now at its place.
   */
  openMenu(target: Target, row: HTMLElement, at?: { x: number; y: number }): void {
    // The head of "Fechadas" has no menu (it folds).
    if (target.kind === 'session' && target.id === CLOSED_ID) return
    const key = row.dataset.key
    this.host.rowMenu(target, row, at)
    this.menuWatch?.disconnect()
    this.menuWatch = undefined
    if (!key || !document.getElementById('ctx-menu')) return
    const index = this.rows.findIndex(r => r.key === key)
    // After the picked row ran (and the core gave the keyboard back where it could) and after the repaint it caused. A row
    // that asked in a dialog ("Fechar guia", "Mover…") is checked again when its dialog closes.
    const settle = (): void => {
      requestAnimationFrame(() => {
        if (this.disposed || !this.host.visible()) return
        const active = document.activeElement
        const dialog = active instanceof HTMLElement ? active.closest('dialog') : null
        if (dialog?.open) { dialog.addEventListener('close', settle, { once: true }); return }
        if (active === document.body) this.focusRowNear(key, index)
      })
    }
    const watch = new MutationObserver(() => {
      if (document.getElementById('ctx-menu')) return
      watch.disconnect()
      if (this.menuWatch === watch) this.menuWatch = undefined
      settle()
    })
    watch.observe(document.body, { childList: true })
    this.menuWatch = watch
  }

  /** After a gesture of the person on a row: the keyboard back to it, or to the row now at its place when it went. */
  private focusRowNear(key: string, at: number): void {
    if (this.rowEl(key)) { this.focusRow(key); return }
    const near = this.rows[Math.min(Math.max(at, 0), this.rows.length - 1)]
    if (near) this.focusRow(near.key)
  }

  /** Opens or folds a desk or a group (`open` is the state asked for). */
  private fold(foldId: string, open: boolean): void {
    if (foldId === CLOSED_ID) { this.setClosedOpen(open); return }
    if (this.state.collapsed.includes(foldId) === !open) return
    this.setLayout(toggleGroup(this.state, foldId, this.foldable))
    this.repaint()
  }

  private repaint(): void {
    this.signature = ''
    this.paint()
  }

  private buildTabBar(): void {
    this.tabBar.setAttribute('role', 'tablist')
    this.tabBar.setAttribute('aria-label', 'Regência')
    for (const p of NARROW_PLACES) {
      const b = el('button', 'rg-tab')
      b.type = 'button'
      b.dataset.action = `tab:${p.tab}`
      b.dataset.tab = p.tab
      b.setAttribute('role', 'tab')
      b.append(glyph(p.icon, p.label), el('span', 'rg-tab-t', p.label))
      if (p.tab === 'waiting') b.append(el('span', 'cnt rg-tab-cnt'))
      this.tabBar.append(b)
    }
  }

  /** The mode on the element and the switch's look; the switch sits in the pane's top right corner in both modes (regency.css `.rg-mode`). */
  private paintMode(): void {
    const imm = this.state.mode === 'immersion'
    this.element.dataset.mode = this.state.mode
    const key = this.host.immersionKey()
    const tip = modeActionLabel(this.state.mode)
    this.modeBtn.title = key ? `${tip} (${key})` : tip
    this.modeBtn.setAttribute('aria-label', tip)
    this.modeBtn.setAttribute('aria-pressed', String(imm))
    this.modeBtn.replaceChildren(glyph(imm ? 'columns' : 'arrows-out-simple', tip))
  }

  private paintTabs(): void {
    this.element.dataset.tab = this.state.narrowTab
    for (const b of this.tabBar.querySelectorAll<HTMLElement>('.rg-tab')) b.setAttribute('aria-selected', String(b.dataset.tab === this.state.narrowTab))
  }

  /** The count of who waits, on the left edge and on the phone's "Esperam você". */
  private paintCounts(): void {
    const n = this.waitingCount
    const text = n > 0 ? String(n) : ''
    this.edgeCount.textContent = text
    this.edgeLeft.classList.toggle('lit', n > 0)
    const said = n > 0 ? `${n === 1 ? '1 espera você' : `${n} esperam você`} · voltar a Gerir` : 'Ninguém espera você · voltar a Gerir'
    this.edgeLeft.setAttribute('aria-label', said)
    this.edgeLeft.title = said
    const cnt = this.tabBar.querySelector<HTMLElement>('.rg-tab-cnt')
    if (cnt) { cnt.textContent = text; cnt.hidden = n === 0; cnt.title = n === 1 ? '1 espera você' : `${n} esperam você` }
    // The tablet: the count on the switch is always in view, whatever the column shows; on the panel's button while it is who waits.
    const seg = this.sideSeg.querySelector<HTMLElement>('.rg-side-cnt')
    if (seg) { seg.textContent = text; seg.hidden = n === 0; seg.title = cnt?.title ?? '' }
    const waitingOut = this.sheetBtn.dataset.other === 'waiting' && n > 0
    this.sheetCount.textContent = text
    this.sheetCount.hidden = !waitingOut
    this.sheetBtn.classList.toggle('lit', waitingOut)
  }

  private context(): ColumnsContext {
    return {
      identity: id => this.host.identity(id),
      lines: id => this.host.lines(id),
      afar: id => this.host.afar?.(id),
      selected: this.state.channelId,
      groupClosed: id => channelGroupFolds.isClosed(id),
      ...(this.tier !== 'mobile' ? { waitingFolded: this.state.waitingFolded === true } : {}),
      loading: this.host.loading(),
      ...(this.tier === 'mobile' ? { convsOpen: this.convsOpen || !this.state.channelId, ...(this.host.phoneTurns ? { convsTurns: true } : {}) } : {}),
      stalledOpen: this.stalledOpen,
      channelsFolded: (this.state.effortFolds ?? []).includes('channels'),
      canStar: this.host.star !== undefined,
      canOpenEffort: this.host.efforts !== undefined,
      clickedEffort: this.clicks.waiting,
      doneBlocks: key => this.doneBlocks.get(key) ?? 0,
    }
  }

  /**
   * The phone keeps "Esperam você" for who waits: "Favoritos" and "Conversas" move over the conversation (the tab
   * "Conversa"), and back to the left column on a wider pane. The move keeps the keyboard where it was in them.
   */
  private placeConversations(): void {
    const phone = this.tier === 'mobile'
    if (phone === (this.convHost.parentElement === this.listsHost)) return
    const active = document.activeElement
    const held = active instanceof HTMLElement && (this.favHost.contains(active) || this.convHost.contains(active)) ? active : undefined
    if (phone) this.listsHost.append(this.favHost, this.convHost)
    else { this.waitHost.after(this.favHost); this.efHost.after(this.convHost) }
    if (held && document.activeElement === document.body) held.focus({ preventScroll: true })
    this.repaint()
  }

  private setLayout(next: RegencyLayout): void {
    this.state = next
    // dockview merges the parameters: a cleared channel is written as undefined, which the file leaves out.
    this.api?.updateParameters({ channelId: undefined, ...layoutParams(next) })
    this.host.saved()
  }

  /** The centre follows the chosen channel: one embedded view at a time, its members in "Neste canal". */
  private syncCenter(): void {
    const want = this.state.channelId
    if (this.embed && this.embed.channelId === want) return
    this.dropEmbed()
    const parked = want === undefined ? undefined : this.parked.get(want)
    if (want !== undefined && parked) {
      this.parked.delete(want)
      this.embed = parked.view
      this.embedHost.append(parked.view.element)
      this.membersHost.append(...parked.members.children)
    } else if (want) {
      this.embed = this.host.mount(this.embedHost, want, { membersHost: this.membersHost })
      if (this.embed) this.seats.attach(this.embed)
    }
    this.embedSub = this.embed?.onDidChangeMembers(() => this.paintMembersHead())
    this.embedHost.hidden = !this.embed
    this.paintMembersHead()
    this.paintVoid()
  }

  /** The view leaves the centre, and what it has stays (regency-work.ts CenterSeats). */
  private dropEmbed(): void {
    this.embedSub?.dispose()
    this.embedSub = undefined
    const view = this.embed
    this.embed = undefined
    if (!view || this.seats.release(view)) return
    const members = el('div')
    members.append(...this.membersHost.children)
    view.element.remove()
    this.parked.set(view.channelId, { view, members })
  }

  /** No channel in the centre: a sentence and the way to choose or create one. */
  private paintVoid(): void {
    this.voidBox.hidden = !!this.embed
    if (this.embed) return
    const open = this.host.openChannels()
    const box: HTMLElement[] = [glyph('chats-circle', 'Canal')]
    if (open.length > 0) {
      box.push(el('p', 'rg-void-t', 'Escolha um canal à esquerda para acompanhar aqui.'))
      const pick = el('button', 'rg-btn')
      pick.type = 'button'
      pick.dataset.action = 'choose'
      pick.textContent = 'Escolher canal…'
      box.push(pick)
    } else {
      box.push(el('p', 'rg-void-t', this.host.loading() ? 'Carregando os canais…' : 'Nenhum canal ainda.'))
    }
    // The way to make one is a button here ("+ Novo" opened on the channel), not a sentence about where else to look.
    const make = el('button', open.length > 0 ? 'rg-btn rg-btn-q' : 'rg-btn')
    make.type = 'button'
    make.dataset.action = 'create-channel'
    make.title = 'Criar um canal: o nome e com quem'
    make.append(glyph('plus', 'Criar canal'), el('span', '', 'Criar canal'))
    make.querySelector('.rg-ic')?.setAttribute('aria-hidden', 'true')
    box.push(make)
    this.voidBox.replaceChildren(...box)
  }

  /** "Neste canal": the toggle with the count, the faces while folded; the members' column while open. */
  private paintMembersHead(): void {
    const list = this.embed?.members() ?? []
    this.members.hidden = !this.embed
    this.members.dataset.open = String(this.state.membersOpen)
    const open = this.state.membersOpen
    this.membersHead.setAttribute('aria-expanded', String(open))
    this.membersHead.title = open ? 'Recolher os participantes' : 'Mostrar os participantes'
    this.membersHead.replaceChildren(glyph(open ? 'caret-down' : 'caret-right', open ? 'Recolher' : 'Mostrar'), el('span', 'rg-hd-t', `Neste canal · ${list.length}`), this.facesHost)
    this.facesHost.hidden = open
    if (!open) paintFaces(this.facesHost, list, this.context())
    this.membersHost.hidden = !open
  }

  /**
   * A repaint replaces the rows: the focused one is found again (the tree's by its row key; a line of the sections by its
   * channel, whatever section it went to, on the same button of it; the others by target in the same list) and gets the
   * keyboard back; a tree row that went leaves it on the row now in its place. The columns' scroll is kept. The tools are
   * never replaced, so the search field keeps its text, caret and focus by itself.
   */
  private keepFocus(paint: () => void): void {
    const active = document.activeElement
    const within = active instanceof HTMLElement && this.element.contains(active) ? active : undefined
    // A row's button with the keyboard counts as its row (the row is what comes back).
    const inside = within?.closest<HTMLElement>('.rg-tree [data-key]') ?? within
    const list = inside ? [this.waitHost, this.favHost, this.efHost, this.convHost, this.treeHost].find(h => h.contains(inside)) : undefined
    const key = inside?.dataset.key
    const target = inside?.dataset.target
    const at = list === this.treeHost && key ? [...this.treeHost.querySelectorAll('[data-key]')].indexOf(inside!) : -1
    const lineEl = list === this.waitHost || list === this.treeHost ? undefined : inside?.closest<HTMLElement>('.rg-line')
    const spot: LineSpot | undefined = lineEl ? spotOf(lineEl, inside!) : undefined
    const scrolled = [this.left, this.right, this.listsHost].map(e => [e, e.scrollTop] as const)
    paint()
    for (const [e, top] of scrolled) if (e.scrollTop !== top) e.scrollTop = top
    const action = inside && list && list !== this.waitHost && list !== this.treeHost ? inside.dataset.action : undefined
    if (!inside || !list || inside.isConnected || (!key && !target && !action)) return
    // Only when the keyboard fell to the page's body with the row it was on: nothing else is ever taken.
    if (document.activeElement && document.activeElement !== document.body) return
    if (spot) { this.focusLine(spot); return }
    let again: HTMLElement | undefined
    if (list === this.treeHost) {
      const rows = [...this.treeHost.querySelectorAll<HTMLElement>('[data-key]')]
      again = rows.find(r => r.dataset.key === key) ?? (at >= 0 ? rows[Math.min(at, rows.length - 1)] : undefined)
      if (again) this.focusKey = again.dataset.key
    } else if (action) {
      again = [...list.querySelectorAll<HTMLElement>('[data-action]')].find(e => e.dataset.action === action)
      // "Favoritos" (or a group) went with its head: the keyboard goes to the next one.
      if (!again || !shows(again)) { this.focusSomeHead(list); return }
    } else {
      again = [...list.querySelectorAll<HTMLElement>('[data-target]')].find(e => e.dataset.target === target)
    }
    again?.focus({ preventScroll: true })
  }

  /**
   * Gives the keyboard to a line, on the same button of it (or its row, when the button is not there any more). Hidden in a
   * fold (or on another place of the phone), it goes to the nearest head that shows: of its group, of its section, else of
   * the list the line was in. The column scrolls to it only when it went to another section and the person walks by keys:
   * a repaint in place, or a star put by the pointer, moves nothing under her. Only called when nothing has the keyboard.
   */
  private focusLine(spot: LineSpot): void {
    const take = (to: HTMLElement): void => {
      to.focus({ preventScroll: true })
      if (!spot.section?.contains(to) && to.matches(':focus-visible')) to.scrollIntoView({ block: 'nearest' })
    }
    const there = lineAt(this.lineEls().filter(shows), spot)
    if (there) {
      const part = spot.part ? there.querySelector<HTMLElement>(`button[data-part="${spot.part}"]`) : null
      const to = part ?? there.querySelector<HTMLElement>('[data-target]')
      if (to) take(to)
      return
    }
    const place = spot.channel !== undefined && this.painted ? channelPlaceOf(this.painted, spot.channel) : undefined
    const heads = place?.at === 'star' ? ['.rg-fav-tg', '.rg-convs-tg']
      : place?.at === 'effort' ? [`.rg-efg[data-status="${place.status}"]`, '.rg-ef-tg']
        : place ? [`.rg-cg[data-group="${place.group}"]`, '.rg-chan-tg', '.rg-convs-tg']
          : spot.group ? [`.rg-cg[data-group="${spot.group}"]`] : []
    for (const sel of heads) {
      const head = this.element.querySelector<HTMLElement>(sel)
      if (head && shows(head)) { take(head); return }
    }
    this.focusSomeHead(this.favHost)
  }

  /** The first head on screen, the ones of `list` first. */
  private focusSomeHead(list: HTMLElement): void {
    const head = [list, this.favHost, this.convHost, this.efHost]
      .flatMap(h => [...h.querySelectorAll<HTMLElement>('.rg-tg')]).find(shows)
    head?.focus({ preventScroll: true })
  }

  private lineEls(): HTMLElement[] {
    return [this.favHost, this.efHost, this.convHost].flatMap(h => [...h.querySelectorAll<HTMLElement>('.rg-line')])
  }

  /**
   * The star of a channel, put or taken (the line's button, or the row's menu): one request at a time for each channel, and
   * nothing is drawn before the data says it. If the repaint it caused, or the notice of a refusal, left nothing with the
   * keyboard, and it was on the channel's line (or nowhere: a menu's pick just closed it), it goes back to the line.
   */
  toggleStar(channelId: string): void {
    const star = this.host.star
    const channel = this.host.channel(channelId)
    if (!star || !channel || this.starring.has(channelId)) return
    const active = document.activeElement
    const from = active instanceof HTMLElement ? this.lineEls().find(l => l.contains(active)) : undefined
    const spot: LineSpot | undefined = from?.dataset.channel === channelId ? spotOf(from, active as HTMLElement)
      : active === document.body ? { channel: channelId } : undefined
    this.starring.add(channelId)
    this.markStarring()
    void this.work.run('star', 'favorito sendo salvo', async () => star.call(this.host, channelId, channel.starred !== true))
      .catch(e => { console.error('regência: estrela', e) })
      .then(() => {
        this.starring.delete(channelId)
        if (this.disposed) return
        this.markStarring()
        // After the repaint of the change (a frame) and the notice's own return of the keyboard.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (!spot || this.disposed || !this.host.visible()) return
          if (document.activeElement === document.body) this.focusLine(spot)
        }))
      })
  }

  /** The star buttons whose channel is being answered say so (they keep the keyboard: never disabled). */
  private markStarring(): void {
    for (const l of this.lineEls()) {
      const b = l.querySelector<HTMLElement>('button[data-part="star"]')
      if (!b) continue
      if (l.dataset.channel !== undefined && this.starring.has(l.dataset.channel)) b.setAttribute('aria-busy', 'true')
      else b.removeAttribute('aria-busy')
    }
  }

  private onClick(ev: MouseEvent): void {
    const t = ev.target instanceof Element ? ev.target : null
    // The centre is the conversation's own; on the phone "Favoritos" and "Conversas" sit in it and stay the Regency's.
    if (!t || t.closest('.rg-center') && !t.closest('.rg-void [data-action]') && !t.closest('.rg-lists')) return
    if (t.closest('.rg-members-host') || t.closest('.rg-rename')) return
    const button = t.closest<HTMLElement>('[data-action]')
    const action = button?.dataset.action
    if (button && action?.startsWith('row-')) { this.rowAct(action, button); return }
    // An empty Browser or drawer on the shelf: its desk's menu ("Ir até a mesa"…).
    if (button && action?.startsWith('shelf:')) {
      const r = button.getBoundingClientRect()
      this.host.rowMenu({ kind: 'desk', id: action.slice(6) }, button, { x: Math.round(r.left), y: Math.round(r.bottom + 2) })
      return
    }
    // A line's own buttons, beside its row: neither opens the row.
    if (button && (action === 'star' || action === 'effort-tab')) { this.lineAct(action, button); return }
    if (button && action?.startsWith('ef-')) { this.effortAct(action, button); return }
    if (action === 'efforts-new') { this.host.efforts?.create(button ?? undefined); return }
    if (action) { this.act(action); return }
    // The short answer's field is the card's own: typing there opens nothing.
    if (t.closest('.rg-dec-ans')) return
    const row = t.closest<HTMLElement>('[data-target]')
    const effort = targetOf(row?.dataset.target)
    if (effort?.kind === 'effort') { this.clickEffort(effort.id, cardHow(ev)); return }
    // The second click of a double click is the dblclick's (it goes to the tab): it must not close the card the first opened.
    if (row && ev.detail > 1 && row.matches(QUICK_ROWS) && !t.closest('.rg-caret')) return
    if (row) this.activate(row, t.closest('.rg-caret') !== null)
  }

  /** A button of a line: the star of its channel, or its effort's tab (the menu's "Abrir como guia"). */
  private lineAct(action: 'star' | 'effort-tab', button: HTMLElement): void {
    const l = button.closest<HTMLElement>('.rg-line')
    if (!l) return
    if (action === 'star') { if (l.dataset.channel !== undefined) this.toggleStar(l.dataset.channel); return }
    const target = targetOf(l.querySelector<HTMLElement>('[data-target]')?.dataset.target)
    if (target?.kind !== 'effort') return
    this.clicks.cancel()
    this.host.efforts?.open(target.id, { alt: false, ctrl: false })
  }

  /**
   * A click on an effort: with Alt or Ctrl the peek (the host's); plain, its channel in the centre. A channel on its way is
   * waited for (effort-click-rules.ts); an effort with no channel opens its tab.
   */
  private clickEffort(id: string, how: { alt: boolean; ctrl: boolean }): void {
    if (!how.alt && !how.ctrl) { this.clicks.click(id); return }
    this.clicks.cancel()
    this.host.efforts?.open(id, how)
  }

  /** An effort's channel in the centre, as a channel's row does (on the phone it takes the person to the conversation). */
  private showChannel(channel: string): void {
    const phone = this.tier === 'mobile'
    if (phone) { this.convsOpen = false; this.setTab('conversation') }
    this.select(channel)
    if (phone) this.repaint()
  }

  /** The effort rows whose channel is the one in the centre are the selected ones (the mark of a chosen channel). */
  private markEffortSelected(): void {
    const chosen = this.state.channelId
    for (const r of this.element.querySelectorAll<HTMLElement>('.rg-ef[data-target]')) {
      const id = targetOf(r.dataset.target)?.id
      const ch = chosen !== undefined && id !== undefined ? this.host.efforts?.channelOf(id) : undefined
      const on = ch?.is === 'known' && ch.id === chosen
      if (on) r.setAttribute('aria-current', 'true')
      else r.removeAttribute('aria-current')
    }
  }

  /** What stands for the effort whose click waits for its channel (its line, a card, its desk's seal) says it is busy. */
  private markClicked(): void {
    const id = this.clicks.waiting
    for (const r of this.element.querySelectorAll<HTMLElement>('[data-target^="effort:"]')) {
      if (id !== undefined && targetOf(r.dataset.target)?.id === id) r.setAttribute('aria-busy', 'true')
      else r.removeAttribute('aria-busy')
    }
  }

  private onKey(ev: KeyboardEvent): void {
    const t = ev.target instanceof HTMLElement ? ev.target : null
    if (!t || t.closest('.rg-center') && !t.closest('.rg-lists')) return
    if (t === this.element) { this.onEntryKey(ev); return }
    if (t === this.searchInput) { this.onSearchKey(ev); return }
    if (t.dataset.key && this.treeHost.contains(t)) { this.onTreeKey(ev, t); return }
    if (t.matches('.rg-dec-in')) {
      if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return
      ev.preventDefault()
      const send = t.parentElement?.querySelector<HTMLElement>('[data-action="ef-answer"]')
      if (send) this.effortAct('ef-answer', send)
      return
    }
    if (ev.key !== 'Enter' && ev.key !== ' ') return
    if (!t.dataset.target) return
    const effort = targetOf(t.dataset.target)
    if (effort?.kind === 'effort') {
      ev.preventDefault()
      if (ev.key === ' ') { this.clicks.cancel(); this.host.efforts?.peek(effort.id) }
      else this.clickEffort(effort.id, { alt: false, ctrl: false })
      return
    }
    ev.preventDefault()
    this.activate(t, false, ev.key === 'Enter')
  }

  /** The tree's keys, by the pure rule (tree-keys.ts). */
  private onTreeKey(ev: KeyboardEvent, row: HTMLElement): void {
    const step = treeKeyStep(this.rows, row.dataset.key, ev, { query: this.query, filter: this.state.filter })
    if (!step) return
    ev.preventDefault()
    ev.stopPropagation()
    switch (step.type) {
      case 'focus': this.focusRow(step.key); break
      case 'toggle': this.focusKey = step.key; this.fold(step.foldId, step.open); break
      case 'quick': this.host.quickView(step.target); this.afterPick(row); break
      case 'go': this.afterPick(row); this.host.go(step.target); break
      case 'menu': this.openMenu(step.target, row); break
      case 'clear-search': this.setQuery(''); break
      case 'clear-filter': this.resetFilter(); break
      case 'search': this.openSearch(); break
    }
  }

  /** The field behind the heading's icon: shown and given the keyboard (the icon, and Ctrl+F in the tree). */
  openSearch(): void {
    this.searchOpen = true
    this.paintTools()
    this.searchInput.focus({ preventScroll: true })
    this.searchInput.select()
  }

  /** The field folds back into its icon (only when empty), the keyboard to the icon. */
  private closeSearch(): void {
    this.searchOpen = false
    this.paintTools()
    if (this.searchBtn.isConnected) this.searchBtn.focus({ preventScroll: true })
  }

  /** In the field: Esc clears it, then folds it back into its icon; Down and Enter go into the tree. */
  private onSearchKey(ev: KeyboardEvent): void {
    if (ev.ctrlKey || ev.altKey || ev.metaKey) return
    if (ev.key === 'Escape') {
      if (this.query !== '') this.setQuery('')
      else if (this.searchOpen) this.closeSearch()
      else if (narrows(this.state.filter)) this.resetFilter()
      else return
      ev.preventDefault()
      ev.stopPropagation()
    } else if (ev.key === 'ArrowDown' || ev.key === 'Enter') {
      const first = this.rows[0]
      if (!first) return
      ev.preventDefault()
      this.focusRow(first.key)
    }
  }

  /** A button of a row's `.rg-acts`: it acts on the row's target and never folds the row nor goes to it. */
  private rowAct(action: string, button: HTMLElement): void {
    const row = button.closest<HTMLElement>('[data-key]')
    const target = targetOf(row?.dataset.target)
    if (!row || !target) return
    this.focusRow(row.dataset.key!)
    if (action === 'row-menu') {
      const r = button.getBoundingClientRect()
      this.openMenu(target, row, { x: Math.round(r.left), y: Math.round(r.bottom + 2) })
    } else if (action === 'row-talk') this.host.talk(target)
    else if (action === 'row-new' && target.kind === 'desk') this.openCreate({ deskId: target.id }, row.dataset.key!)
    else if ((action === 'row-sleep' || action === 'row-wake') && target.kind === 'desk') this.host.sleepDesk(target.id, action === 'row-wake')
  }

  /**
   * The card of "+ Novo". Closed with nothing made, the keyboard goes back: to the button, or to the desk's row (by its key:
   * the row a repaint replaced is found again, or the one now in its place).
   */
  openCreate(fixed: CreateFixed, rowKey?: string, call?: string): Promise<void> | void {
    this.clicks.cancel()
    const at = rowKey ? this.rows.findIndex(r => r.key === rowKey) : -1
    return this.host.create(fixed, () => {
      if (this.disposed) return
      if (rowKey) this.focusRowNear(rowKey, at)
      else if (this.newBtn.isConnected) this.newBtn.focus({ preventScroll: true })
    }, undefined, call)
  }

  /** A button of a decision card or of "Conferir": answers by option or by text, or accepts the effort. */
  private effortAct(action: string, button: HTMLElement): void {
    const card = button.closest<HTMLElement>('[data-target]')
    const target = targetOf(card?.dataset.target)
    const acts = this.host.efforts
    if (!card || target?.kind !== 'effort' || !acts) return
    if (action === 'ef-accept') { void this.work.run('accept', 'frente sendo aceita', () => acts.accept(target.id)).catch(() => {}); return }
    const decision = card.dataset.decision
    if (!decision) return
    // The revision the card shows goes with the answer: if the question was edited since, the daemon refuses it.
    const shown = card.dataset.rev === undefined ? undefined : Number(card.dataset.rev)
    const rev = shown === undefined ? {} : { rev: shown }
    const place = { effort: target.id, decision, rev: shown }
    if (action === 'ef-choice') void this.answers.send(place, false, () => acts.answer(target.id, decision, { choice: Number(button.dataset.choice), ...rev }))
    else if (action === 'ef-answer') {
      const input = card.querySelector<HTMLTextAreaElement>('.rg-dec-in')
      const text = input?.value.trim() ?? ''
      if (text === '') { input?.focus(); return }
      void this.answers.send(place, true, () => acts.answer(target.id, decision, { answer: text, ...rev }))
    }
  }

  private act(action: string): void {
    if (action === 'stalled-fold') { this.stalledOpen = !this.stalledOpen; this.signature = ''; this.paint(); return }
    if (action.startsWith('done-reopen:')) {
      const id = action.slice('done-reopen:'.length)
      const acts = this.host.efforts
      if (acts) void this.work.run('reopen', 'frente sendo reaberta', () => acts.reopen(id)).catch(e => { console.error('regência: reabrir', e) })
      return
    }
    const done = /^done-(all|older|less):(efforts|effort-done|closed)$/.exec(action)
    if (done) {
      const key = done[2] as DoneKey
      if (done[1] === 'less') this.doneBlocks.delete(key)
      else this.doneBlocks.set(key, (this.doneBlocks.get(key) ?? 0) + 1)
      this.signature = ''
      this.paint()
      // The pressed button may be gone with the repaint: the keyboard goes to the list's own fold or link.
      const next = done[1] === 'less' ? `done-all:${key}` : done[1] === 'all' ? `done-less:${key}` : action
      const host = key === 'efforts' ? this.efHost : this.convHost
      ;(host.querySelector<HTMLElement>(`[data-action="${next}"]`) ?? host.querySelector<HTMLElement>(`[data-action="done-less:${key}"]`))?.focus({ preventScroll: true })
      return
    }
    if (action.startsWith('efforts-fold:')) {
      this.setLayout(toggleEffortFold(this.state, action.slice('efforts-fold:'.length)))
      this.signature = ''
      this.paint()
      this.left.querySelector<HTMLElement>(`[data-action="${action}"]`)?.focus({ preventScroll: true })
      return
    }
    if (action === 'new') { this.openCreate({}); return }
    if (action === 'fold-menu') { this.openFoldMenu(); return }
    if (action.startsWith('new-in:')) { this.openCreate({ deskId: action.slice(7) }); return }
    if (action === 'search') { if (this.searchOpen && this.query === '') this.closeSearch(); else this.openSearch(); return }
    if (action === 'convs') { this.convsOpen = !this.convsOpen; this.repaint(); return }
    if (action.startsWith('tab:')) {
      const tab = action.slice(4) as NarrowTab
      // Taking the phone's place it is already on, in turns: the conversation goes back to the list (as a tab bar does).
      if (this.host.phoneTurns && this.tier === 'mobile' && tab === 'conversation' && this.state.narrowTab === tab && !this.convsOpen) {
        this.convsOpen = true
        this.repaint()
        return
      }
      this.setTab(tab)
      return
    }
    if (action.startsWith('side:')) { this.setSide(action.slice(5) === 'tether' ? 'tether' : 'waiting'); return }
    if (action === 'sheet') { this.setSheet(!this.sheetOpen, true); return }
    if (action.startsWith('sys:')) {
      const section = action.slice(4) as SystemSection
      this.setSystemSection(section)
      this.sysView.focusTab()
      return
    }
    if (action === 'mode') { this.toggleMode(); return }
    if (action === 'system') { this.openSystemColumn(); return }
    if (action === 'manage-system') { this.setMode('manage'); this.openSystemColumn(); this.sysView.focusTab(); return }
    if (action === 'manage' || action === 'manage-members' || action === 'manage-tether') {
      this.setMode('manage')
      // The edge's "Neste canal" and "Tether" are the tree's column: "Sistema" gives it back.
      if (action !== 'manage') this.closeSystem()
      if (action === 'manage-members' && !this.state.membersOpen && this.embed) { this.setLayout(toggleMembers(this.state)); this.paintMembersHead() }
      if (action === 'manage-tether') { this.revealTree(); this.treeHost.querySelector<HTMLElement>('[data-key][tabindex="0"]')?.focus({ preventScroll: true }) }
      return
    }
    if (action.startsWith('view:')) { this.setView(action.slice(5) === 'agent' ? 'agent' : 'desk'); return }
    if (action.startsWith('filter:')) { this.setFilter(TREE_FILTERS.find(f => f === action.slice(7)) ?? 'all'); return }
    if (action === 'clear-search') { this.setQuery(''); this.searchInput.focus(); return }
    if (action === 'clear-narrow') {
      // The button goes with the empty state: the keyboard goes to the field.
      this.searchInput.focus({ preventScroll: true })
      this.query = ''
      this.searchInput.value = ''
      this.setLayout(resetFilter(this.state))
      this.repaint()
      return
    }
    if (action.startsWith('conv-group:')) {
      const id = GROUP_IDS.find(g => g === action.slice('conv-group:'.length))
      if (!id) return
      // The guard tells every screen, this pane included: the repaint is done when `set` returns.
      channelGroupFolds.set(id, !channelGroupFolds.isClosed(id))
      ;(id === 'star' ? this.favHost : this.convHost).querySelector<HTMLElement>(`[data-action="${action}"]`)?.focus({ preventScroll: true })
    }
    else if (action === 'waiting-fold') {
      this.setLayout(toggleWaitingFolded(this.state))
      this.signature = ''
      this.paint()
      // The repaint replaced the button: the keyboard stays on its successor.
      this.waitHost.querySelector<HTMLElement>('[data-action="waiting-fold"]')?.focus({ preventScroll: true })
    }
    else if (action === 'members') { this.setLayout(toggleMembers(this.state)); this.paintMembersHead() }
    else if (action === 'choose') void this.host.pickChannel().then(id => { if (id && !this.disposed) this.select(id) })
    else if (action === 'create-channel') {
      const back = this.voidBox.querySelector<HTMLElement>('[data-action="create-channel"]')
      this.host.create({}, () => { if (back?.isConnected) back.focus({ preventScroll: true }); else this.focus() }, 'channel')
    }
  }

  /** A click (or Space) on a row; `byEnter`: Enter, which goes to the target where a click on "Esperam você" only spies it. */
  private activate(row: HTMLElement, onCaret = false, byEnter = false): void {
    if (row.dataset.key) this.focusKey = row.dataset.key
    // A desk or "Você" folds; an agent's line goes to its pane and folds only by its caret.
    if (row.dataset.row === 'closed-head') { this.setClosedOpen(row.getAttribute('aria-expanded') !== 'true'); return }
    const folds = row.dataset.row === 'desk' || row.dataset.row === 'group' || (row.dataset.row === 'agent' && onCaret)
    if (folds && row.dataset.fold) {
      this.setLayout(toggleGroup(this.state, row.dataset.fold, this.foldable))
      this.repaint()
      return
    }
    const target = targetOf(row.dataset.target)
    if (!target) return
    if (target.kind === 'channel') {
      // On the phone, choosing a conversation takes the person to it, the list folded over it.
      const phone = this.tier === 'mobile'
      if (phone) { this.convsOpen = false; this.setTab('conversation') }
      this.select(target.id)
      if (phone) this.repaint()
      this.afterPick(row)
    }
    else if (target.kind === 'desk') { this.setLayout(toggleGroup(this.state, target.id, this.foldable)); this.signature = ''; this.paint() }
    // An ended session has nowhere to go: its row opens its menu (reopen, forget).
    else if (target.kind === 'session') this.openMenu(target, row)
    // A pane or an agent: the click is the quick view over the conversation (the person stays here); Enter goes to the tab.
    else if (!byEnter && (target.kind === 'pane' || target.kind === 'agent')) { this.host.toggleQuick(target); this.afterPick(row) }
    else { this.afterPick(row); this.host.go(target) }
  }

  /** Marks the row whose pane is in the quick view's card (class and `aria-current`); no card, no mark. */
  markQuick(): void {
    const id = this.host.quicked()
    // The TV's column: open while a pane is in the card (the card fills it), its empty state otherwise.
    this.quickCol.dataset.open = String(id !== undefined)
    this.placeQuickColumn()
    for (const r of this.element.querySelectorAll<HTMLElement>(QUICK_ROWS)) {
      const on = id !== undefined && targetOf(r.dataset.target)?.id === id
      r.classList.toggle('rg-peeked', on)
      if (on) r.setAttribute('aria-current', 'true')
      else r.removeAttribute('aria-current')
    }
  }

  /** A double click on a row of a pane or agent: the card closes and the person goes to the tab. */
  private onDoubleClick(ev: MouseEvent): void {
    const t = ev.target instanceof Element ? ev.target : null
    if (!t || t.closest('.rg-center') || t.closest('.rg-acts') || t.closest('.rg-rename') || t.closest('.rg-caret')) return
    const row = t.closest<HTMLElement>(QUICK_ROWS)
    const target = targetOf(row?.dataset.target)
    if (!target || (target.kind !== 'pane' && target.kind !== 'agent')) return
    this.host.closeQuick()
    this.host.go(target)
  }
}
