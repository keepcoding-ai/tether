// The issue's tab, in reading: the header (the title with the signs of the description and of the link; the "com você" line with the
// flip and the ⋯; the properties bar, folded, prop-bar.ts), the strip of an issue that rests or is closed, the state of the reading in
// words, and the sections. It holds ONE reference to the issue's document (client.open) and redraws only
// what an event names: the rows by id (sections.ts), the header when the summary was replaced. A tab out of sight marks itself
// stale and does nothing; on show it applies what is pending once. The document is the client's. One timer
// at most, in sight, aimed at the next deadline of an impediment or at the next check of what one waits for, which no event tells: then the
// issue is read once and only the words of that check are redone. One reading at most of each issue it waits for.
import type { GroupPanelPartInitParameters } from 'dockview-core'
import { icon } from '../../../app/renderer/icons.ts'
import { whenSeen } from '../../../app/renderer/when-seen.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { derivePlan, type PlanView } from '../plan-walk.ts'
import type { IssueDocument, Summary } from '../schema.ts'
import type { ContextMenuEntry, PickSpec } from '../../../app/renderer/ext-api.ts'
import type { LinkHow } from '../../../app/renderer/link-gesture-rules.ts'
import { AttachSection, trackFileDrag } from './attachments.ts'
import { openIssueFolder, type IssueFolder } from './issue-folder.ts'
import { Blocks, BlocksInSight, Edit, type EditorFactory, type EditorSlot } from './blocks.ts'
import { blockTakerOf, DESCRIPTION_KEY, descTakerOf, editorKey, isField, opensBorn, scrollsBorn } from './block-rules.ts'
import { Acts, type ActMenuHead, type ActMenuEntry, type ActMenuRow, type ActsChannels, type ActsClient, type ActsDesks } from './acts.ts'
import type { ChannelInfo } from './channel-rules.ts'
import { attachmentName } from '../../../app/shared/tether-url.ts'
import type { EmbeddedChannel, OutsideQuote } from '../../channels/renderer/embed.ts'
import { DISCUSS_ROW, ItemStrips, LINK_ROW, OTHER_ROW, TALK_TEXT, type ItemPins } from './item-strip.ts'
import { groupId } from '../../../app/shared/actions/types.ts'
import { gathered, headingOf } from './menu-groups.ts'
import { signVars } from './marks.ts'
import type { ActivityLine, DocChange, DocRef, DocState, IssuesClient } from './client.ts'
import { effectiveView, FLIP_WORD, flipChannel, flipRow, flipTips, headTabRows, otherView, viewOf, wishAfter, type PaneView } from './flip-rules.ts'
import { issueNo, issueSpoken } from '../words.ts'
import { putRows } from './own-pad-rules.ts'
import { foldsOf, issueParams, noticeOf, paneTitle, type Notice } from './pane-rules.ts'
import { createFoldMemory, type FoldMemory, type ItemFolds } from './fold-memory.ts'
import { allButton, paintAll } from './fold-parts.ts'
import { itemKey, sectionKey } from './fold-rules.ts'
import { bindLineKeys } from './line-keys.ts'
import type { PlanFolds } from './plan-rows.ts'
import type { PlanViewOptions } from './plan-view.ts'
import { newsRing, TURN_MARK } from './marks.ts'
import type { CardView } from './quote-rules.ts'
import { Sections, type PlanLike, type SectionFolds } from './sections.ts'
import { issueUrl, USER } from '../rules.ts'
import { closedLead, deskWord, firstWaiting, formOf, headerOf, isLight, layoutOf, nameOf, pauseView, propsOf, STAGE_NAME, waitingPause, whenText, withHolds, type HeaderPart, type LayoutView, type StripView, type TurnView } from './view-rules.ts'
import { DeadlineTimer } from './deadline.ts'
import { CHECK_MINUTES } from '../hold-view.ts'
import { awaitedIn, holdViewOf, type HoldView } from './hold-rows.ts'
import { agentMark, personMark, PropBar } from './prop-bar.ts'
import { linkAgent, type AgentLinkDeps } from './agent-link.ts'
import { createPropMemory, descKey, propKey, type PropMemory } from './prop-memory.ts'
import { FLIP_MARK, flipMarks, flipMarksSig, hasNews, itemsToSee, itemsWithNews, newsItemsOf } from './news-rules.ts'
import type { NewsMemory } from './news-memory.ts'
import type { EmbedMarks } from '../../channels/renderer/embed.ts'
import { VisionSection } from './vision-section.ts'
import { askDraftText, takerOf } from './vision-edit-rules.ts'
import { visionOf } from './vision-view-rules.ts'
import { WorkflowActs } from './workflow-acts.ts'
import { WorkflowSection } from './workflow-section.ts'
import { headCount, propText as workflowProp, wfTakerOf } from './wf-rules.ts'

/** The app's markdown for reading, in a frame (description.ts). */
export interface MarkdownReader { element: HTMLElement; set(text: string): void; dispose(): void }

/** The header's action bar. */
export interface IssueBar { element: HTMLElement; dispose(): void; /** The rows changed: the bar is redone when it is next in sight (the app's action bar has it). */ changed?(): void }

/** What the tab asks of the app. */
export interface IssueHost {
  /** Puts an issue in an own pad ("Pôr na prancheta ▸"): `can` says whether there is a focused panel / active desk to put it in. */
  ownPads?: { can(kind: 'panel' | 'desk'): boolean; put(kind: 'panel' | 'desk', issue: string): void }
  client: Pick<IssuesClient, 'setReview' | 'summary' | 'readNumber' | 'readOnce' | 'onSeen' | 'open' | 'activity' | 'set' | 'seePause' | 'block' | 'setBlock' | 'attach' | 'detach' | 'pathOf' | 'workflowSet' | 'workflowApply' | 'workflowSave' | 'workflowList' | 'workflowRead' | 'seeVisionChange' | 'restoreVision'> & ActsClient
  /** Opens another issue's tab (or brings it forward); absent, an awaited issue is plain text. */
  openIssue?(issue: string): void
  /** The app's `ui.links.linkify`. */
  linkify(text: string): Node
  /** Copies the link of the issue (or of one item) and says whether it did; resolves true only when the text was copied. */
  copyLink(issue: string, item: string | undefined): Promise<boolean>
  /** The app's context menu: built when it opens. */
  menu(x: number, y: number, rows: readonly ActMenuEntry[], opener?: HTMLElement, surface?: 'item'): void
  /** The pins of the items' menu, which are the signs of every row; absent, the app's two. */
  itemPins?: ItemPins
  /**
   * A place in sight that already has the channel, other than the pane `from`: the channel's own tab, else an issue's tab turned to it.
   * It comes forward with the quote in its box. Undefined: there is none.
   */
  channelInSight?(channel: string, quote: OutsideQuote, from: string): boolean | undefined
  /** Opens the channel's panel at the right of the pane `from` (which stays in sight); when the channel already has its panel, goes to it. */
  openChannelBeside?(channel: string, from: string): void
  /** Whether the channel's own panel is in sight now, on the desk the person is at (beside the issue); absent: never. */
  channelBeside?(channel: string): boolean
  /** The header's ⋯: the app's action bar (its "more" button is the base's), whose menu is the issue's own acts. */
  bar(o: { label: string; entries(): ActMenuRow[]; tabRows?(): readonly ContextMenuEntry[]; /** Pins that stand elsewhere in the header, by id (ActionBarOptions.homes). */ homes?: Readonly<Record<string, HTMLElement>>; /** The rows a pinned submenu opens, read at the press (ActionBarOptions.groupRows). */ groupRows?(id: string): readonly ActMenuEntry[] | undefined; openMenu(x: number, y: number, opener: HTMLElement, rows?: readonly ActMenuEntry[]): void }): IssueBar
  /** The tab menu of the issue's guide (`ui.panes.tabMenuEntries`): the header's bar and its ⋯ list it after the issue's acts. */
  tabRows?(paneId: string): ContextMenuEntry[]
  /** The app's list picker (it asks for a typed text too). */
  pick<T>(spec: PickSpec<T>): Promise<T | undefined>
  /** The channels: the directory, the creation of one, and the way to take a quote to one. */
  channels: ActsChannels
  /** Told when the name or the closed state of this channel changes (the bar's word). */
  onChannel(id: string, listener: () => void): IDisposable
  /** The desks: the ones an issue can be taken to, the name of one (any desk, system ones too; undefined when it does not exist), and the hearing of their changes. */
  desks: ActsDesks & { nameOf(id: string): string | undefined; onDidChange(listener: () => void): IDisposable }
  /** Told when this issue closes (the one a pause waits for): one hearing for the whole client, only while some tab waits for it. */
  onClosed(issue: string, listener: () => void): IDisposable
  /** The agents the person can name as owner or receiver. */
  agents(): readonly { id: string; name: string; kind: string; alive?: boolean }[]
  /** Brings an agent's tab (or its quick view) to the front. */
  showAgent?(id: string): void
  /** The box to write to an agent about this issue, at the foot of its tab; false or absent: the app's pick box. */
  askAgent?(issue: string, agent: { id: string; name: string }, item: string | undefined, card: CardView): boolean
  /** A passing notice. */
  say(text: string): void
  /** The pane is never shown (the one held for a menu with no tab): what it would say in its header goes out as a passing notice. */
  unseen?: boolean
  /** The shared workflows' tabs: one workflow's (the model's name in the origin line) and the list of all of them ("Ver todos"). */
  workflows?: { open(id: string): void; openAll(): void }
  mountPlan(options: PlanViewOptions): PlanLike
  /** Mounts the channel view of `issue` in `host` (the channels' embed), whose header leaves that issue out: it is this tab's; undefined while the channels are off. Absent: the tab offers no flip. */
  mountChannel?(host: HTMLElement, channelId: string, issue: string): EmbeddedChannel | undefined
  /** The reading piece for the description (and for a block); asked the first time the person opens it. `onPress`: the person pressed the text, to write it. */
  markdown(onPress?: () => void): Promise<MarkdownReader>
  /** The one editor of the window and its maker; absent, nothing on the tab is written in place. */
  editors?: { slot: EditorSlot; factory: EditorFactory }
  /** Holds the shown web surfaces still under a modal window (the window "Pasta da issue"), until disposed. */
  freeze?(): { dispose(): void }
  /** The files: the system's picker, the path of a dropped File, opening a file and a folder. Absent, the tab takes no attachments. */
  files?: { pickFile(): Promise<string | null>; pathOf(file: File): string; open(path: string, how: LinkHow): void; mac?: boolean; openFolder(path: string): Promise<{ ok: true } | { ok: false; message: string }> }
  /** The right button on the header: the same rows as its ⋯, with the strip of pins on top. Absent, the header has no menu of its own. */
  headMenu?(x: number, y: number, rows: readonly ActMenuEntry[]): void
  /** The app's "Mover…" of a pane (`ui.panes.move`); absent, the menu has no such row. */
  move?(paneId: string): void
  /** The identity badge of an agent and its name, as the app draws it (compact, as the drawing's header); absent, the name alone. */
  chip?(id: string, name: string): HTMLElement
  /** What that badge shows now (emblem, letter, name): it is drawn again only when this changes. */
  chipKey?(id: string, name: string): string
  /** The same agent in its whole form (engine icon, emblem or letter, name), leading to its tab; absent, the chip. */
  identity?(id: string, name: string): HTMLElement
  /** What the names drawn as plain text (the history) need to lead to the agent's tab; absent: they stay text. */
  agentLinks?: AgentLinkDeps
  /** Told when an agent's pane appeared, was renamed, went to sleep or ended (by slot id): the badges drawn for it are redone. */
  agentChanged?(listener: (slot: string) => void): IDisposable
  /** The tab's chip stands for another view now (the flip was used, or stopped being offered). */
  chipChanged?(paneId: string): void
  /** The issues with this tag: the pad "Issues" filtered by it. */
  openTag?(tag: string): void
  /** Which issues have the properties bar open (prop-memory.ts); absent, this tab's own memory. */
  props?: PropMemory
  /** How the person left each issue folded (fold-memory.ts); absent, this tab's own memory. */
  folds?: FoldMemory
  /** What the person has seen of each issue (news-memory.ts); absent: no news marks. */
  news?: NewsMemory
  /** The channels' marks (their unread count and what is to the person) and when they move. */
  channelMarks?: { marksOf(channel: string): EmbedMarks; onDidChange(listener: () => void): IDisposable }
  /** The tab's saved params changed. */
  saved(): void
  now(): number
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/** The description as its panel reads and writes it, without the vision: that one has its own section, and the daemon keeps it when the new text comes without one. */
const descriptionOf = (doc: IssueDocument): string => visionOf(doc.description).body

const ACTIVITY_PAGE = 30
/** The items and the owner a reading of the clock was made for: with another of either, whom it asks and when may be another. */
const lookKey = (doc: IssueDocument): string => `${doc.rev} ${doc.summary.owner ?? ''}`
/** The pin of the submenu "Discutir com outro canal ou agente" (a submenu is pinned by its label). */
const OTHER_PIN = groupId(TALK_TEXT.other)
/**
 * The pins a header has before the person writes any: to discuss (its row), its caret and the link (the "copied" look for a moment),
 * whose buttons stand beside the title. Every other row loses the pin the core's menu gave it (a bar's pins are the person's).
 */
export function withDefaultPins(rows: readonly ActMenuEntry[], copied: boolean): ActMenuEntry[] {
  return rows.map((r): ActMenuEntry => {
    if (r === 'sep' || 'heading' in r) return r
    const { pin: _pin, ...bare } = r
    const kids = bare.children === undefined ? {} : { children: withDefaultPins(bare.children, copied) }
    if (r.id === DISCUSS_ROW || r.id === OTHER_ROW) return { ...bare, ...kids, pin: 'icon' }
    if (r.id === LINK_ROW) return { ...bare, ...kids, pin: 'icon', ...(copied ? { icon: 'check', label: TALK_TEXT.copied } : {}) }
    return { ...bare, ...kids }
  })
}
/** For how long the link's sign beside the title says the link was copied. */
const COPIED_MS = 2000

/** What changed while the tab could not look. */
interface Pending { all: boolean; ids: Set<string> }

/** What the tests read of a tab. */
export interface IssueSnapshot {
  issueId: string
  title: string
  notice: string | undefined
  light: boolean
  rows: string[]
  visible: boolean
  stale: boolean
  paints: number
  description: { open: boolean; sign: boolean }
  /** The properties bar: open, and what it drew so far (rows of the table, values of the folded bar). */
  props: { open: boolean; rows: number; values: number }
  /** The flip: offered, the view in force, and whether the channel's view is mounted (and for which channel). */
  flip: { offered: boolean; view: PaneView; mounted: string | undefined }
  /** The blocks open (reading frames, the item being written) and the live editors in this tab; the attachments listed. */
  blocks: { open: string[]; editing: string | undefined; frames: number; editors: number }
  attachments: string[]
  descriptionEditing: boolean
}

export class IssuePane {
  readonly element = make('div', 'is-pane')
  readonly issueId: string
  private readonly host: IssueHost
  private api: GroupPanelPartInitParameters['api'] | undefined
  private ref: DocRef | undefined
  private readonly subs: IDisposable[] = []
  private visible = true
  private pending: Pending = { all: true, ids: new Set() }
  private stale = false
  /** The ids whose news she saw during this visit of the tab: the memory has them as seen, the ring stays until she leaves. */
  private readonly lingering = new Set<string>()
  /** The rows last drawn with a ring, at the change drawn: a later change of one of them flashes again. */
  private ringed = new Map<string, string>()
  private visitEnded = false
  private asked: string | undefined
  private drawn: IssueDocument | undefined
  private drawnSummary: Summary | undefined
  private walk: { plan: IssueDocument['plan']; view: PlanView } | undefined
  private light = false
  /** The form on screen is not the one the document asks for: it is held while something is open for writing. */
  private formHeld = false
  /** The form is to be decided again on the next drawing, even if the document is the same one. */
  private redo = false
  private painting = false
  private paintCount = 0
  private disposed = false
  /** One object for the life of the tab: the sections, the attachments and the workflow read and write this very one. */
  private readonly folds: SectionFolds = {}
  private foldMemory: FoldMemory = createFoldMemory(() => undefined)
  /** While a gesture moves many folds at once they are kept only at its end; `owed`: something moved meanwhile. */
  private holdingFolds = false
  private foldsOwed = false
  /** The blocks are following a change of the document, and not a gesture of hers. */
  private arriving = false
  /** Lines that hold nothing but their block, open: the block is made when the line is seen. */
  private blocksInSight: BlocksInSight | undefined
  private planFolds: PlanFolds = {}
  private noticeSig = ''
  /** The `at` of the agent's pause the person was last told to have seen (once per pause, never again while it stands). */
  private seenAt: string | undefined
  /** The channel whose change the header hears, and the listening. */
  private watched: string | undefined
  private watching: IDisposable | undefined
  /** The desk the header's word stands for, and the hearing of the desks (only while the issue is in one). */
  private deskWatched: string | undefined
  private deskWord = ''
  private deskWatching: IDisposable | undefined
  /** The agents whose badge this screen has drawn: only their changes redo it. */
  private readonly badged = new Set<string>()
  /** The issue the pause waits for and the hearing of its closing (only while the pause waits for one and cannot return yet). */
  private backWatched: string | undefined
  private backWatching: IDisposable | undefined
  /** "O que impede" as last drawn, on which day, and the timer of its next deadline. */
  private hold: HoldView | undefined
  private holdDay = ''
  private readonly deadline = new DeadlineTimer(() => { this.timePassed() })
  /** The deadline already drawn as passed: the timer is not aimed at it again. */
  private passed: number | undefined
  /** What the clock of the impediments said in the last reading made for it alone, when that was, and for which items and owner. */
  private looks: { checks: IssueDocument['checks']; ask: IssueDocument['ask'] } | undefined
  private lookedAt = 0
  private lookedFor = ''
  /** The issues it waits for that the client does not hold: how they go, the ones already asked for, and the hearing of them. */
  private readonly awaited = new Map<string, Summary>()
  private readonly awaitAsked = new Set<string>()
  private awaiting: IDisposable | undefined
  /** The channel changed its name or closed while the tab was out of sight: the header is redone on show. */
  private headDirty = false
  /** The signs at the end of the items' rows, in every section. */
  private strips!: ItemStrips
  /**
   * The flip. `visible` above is "the issue's view is in sight" (tab in sight AND the issue shown), which is what pauses its paints;
   * `tabVisible` is the tab itself. `want` is the person's wish (saved), `view` the one in force. The channel's view is mounted the first
   * time it is wanted in sight, kept (hidden) while the issue shows, and dropped when the channel changes, closes or goes.
   */
  private tabVisible = true
  private want: PaneView = 'issue'
  private view: PaneView = 'issue'
  private savedView = false
  private tiedKnown = false
  private tied: string | undefined
  private flipRoom: ChannelInfo | undefined
  /** A discussion waiting for this pane to read the channel the issue was just tied to. */
  private talk: { channel: string; quote: OutsideQuote } | undefined
  private flipSig = ''
  private chost: HTMLElement | undefined
  private embed: EmbeddedChannel | undefined
  private embedFor: string | undefined
  /** The Esc now held down closed what was over the conversation: its repeats are not the channel's. */
  private escTook = false
  /** The issue's scroll position while the channel's view is in front. */
  private scrollKept: number | undefined
  private readonly flip = make('span', 'is-flip')
  private readonly flipBtn: Record<PaneView, { button: HTMLButtonElement; word: HTMLElement }> = { issue: this.flipEnd('issue', 'flag'), channel: this.flipEnd('channel', 'chats-circle') }

  private readonly notice = make('div', 'is-notice')
  private readonly miss = make('p', 'is-miss')
  private readonly head = make('header', 'is-head')
  /** The issue's number, drawn apart from the title; the title's accessible name says it. */
  private readonly no = make('span', 'is-no')
  private readonly title = make('h1', 'is-t')
  private readonly sign = make('button', 'is-dsc')
  /** The properties bar (made in `init`, where the saved open state is read) and the row under the title: the line, then the flip and the ⋯. */
  private propBar: PropBar | undefined
  private memory: PropMemory = createPropMemory(() => undefined)
  private readonly nl = make('div', 'is-nl')
  private readonly right = make('span', 'is-right')
  private readonly pnote = make('p', 'is-pnote')
  private readonly line = make('div', 'is-line')
  private chipTold: PaneView = 'issue'
  private lineSig = ''
  private stripSig = ''
  private barSig = ''
  /** The signs at the right of the title: the description's and, in `links`, the pins of the header's bar that live there. */
  private readonly signs = make('span', 'is-signs')
  private readonly links = make('span', 'is-signs-p')
  private copied: ReturnType<typeof setTimeout> | undefined
  /** Folds or opens the whole issue; at the end of the title's line. */
  private readonly allBtn = allButton('issue')
  private readonly strip = make('div', 'is-strip')
  private readonly desc = make('div', 'is-desc')
  /**
   * Where the description sits: in the issue's view, in its place under the header (both boxes are only `display: contents`); over the
   * channel, the box opens on top of the speeches, under the header, with the properties' table moved into it above the description.
   */
  private readonly over = make('div', 'is-hov')
  private readonly overBox = make('div', 'is-hov-b')
  private readonly secs = make('div', 'is-secs')
  private reader: MarkdownReader | undefined
  private readerAsked = false
  private descOpen = false
  private descShown: string | undefined
  private sections: Sections | undefined
  private vision: VisionSection | undefined
  private blocks: Blocks | undefined
  /** The box under the header of the texts whose item left the issue while she wrote (a block's and a field's); only while there is one. */
  private goneBox: HTMLElement | undefined
  private attach: AttachSection | undefined
  /** The window "Pasta da issue", while it is open. */
  private folderWin: IssueFolder | undefined
  private attachDrawn: IssueDocument['attachments']
  /** The workflow's section (made the first time the issue has rules or the person writes them) and its gestures. */
  private wf: WorkflowSection | undefined
  private wfActs: WorkflowActs | undefined
  private descEdit: Edit | undefined
  /** The description as the issue last had it while she writes it: a new one may be somebody else's (`checkDescription`). */
  private descSeen = ''
  /** The summary's `updated` her own last save of the description left: the event of it is hers. */
  private descMine: string | undefined
  /** A look at the description waits for her save on its way. */
  private descWait = false
  private acts: Acts | undefined
  private bar: IssueBar | undefined
  private titleRow: HTMLElement | undefined
  private readonly anote = make('p', 'is-anote')
  private readonly actv = make('div', 'is-actv')
  private activityOpen = false
  private activityRun = 0
  private descNote: HTMLElement | undefined
  private shownActivity: ActivityLine[] = []

  constructor(host: IssueHost, issueId: string) {
    this.host = host
    this.issueId = issueId
    this.element.tabIndex = -1
    for (const [name, url] of signVars()) this.element.style.setProperty(name, url)
    this.sign.type = 'button'
    this.sign.append(icon('text-align-left'))
    this.paintSign()
    this.sign.hidden = true
    const titleRow = make('div', 'is-title')
    this.flip.setAttribute('role', 'group')
    this.flip.setAttribute('aria-label', 'Alternar entre issue e canal')
    this.flip.hidden = true
    this.signs.append(this.sign, this.links)
    this.no.setAttribute('aria-hidden', 'true')
    this.allBtn.hidden = true
    titleRow.append(this.no, this.title, this.signs, this.allBtn)
    this.titleRow = titleRow
    this.right.append(this.flip)
    this.nl.append(this.line, this.right)
    this.anote.hidden = true
    this.anote.setAttribute('role', 'status')
    this.actv.hidden = true
    this.pnote.hidden = true
    this.head.append(titleRow, this.nl, this.pnote, this.anote)
    this.strip.hidden = true
    this.notice.setAttribute('role', 'status')
    this.notice.hidden = true
    this.miss.setAttribute('role', 'status')
    this.miss.hidden = true
    this.desc.hidden = true
    this.overBox.append(this.desc)
    this.over.append(this.overBox)
    this.head.hidden = true
    this.secs.hidden = true
    this.element.append(this.notice, this.head, this.strip, this.over, this.actv, this.miss, this.secs)
    // Esc over the channel closes what opened on top of the speeches (the properties' table and the description), both at once.
    this.element.addEventListener('keydown', (e) => { this.onKey(e) })
  }

  init(p: GroupPanelPartInitParameters): void {
    this.api = p.api
    const params = p.params as { folds?: unknown; plan?: unknown; view?: unknown } | undefined
    if (this.host.folds) this.foldMemory = this.host.folds
    const kept = this.foldMemory.read(this.issueId)
    Object.assign(this.folds, kept?.folds ?? foldsOf(params?.folds))
    this.planFolds = { ...(kept?.plan ?? foldsOf(params?.plan)) }
    this.visible = p.api.isVisible !== false
    this.tabVisible = this.visible
    this.want = viewOf(params)
    this.savedView = this.want === 'channel'
    // Folded by default; open when the person left it open in this issue (over the channel the choice is another one).
    if (this.host.props) this.memory = this.host.props
    this.propBar = new PropBar({
      chip: (id, name) => this.chip(id, name),
      chipKey: (id, name) => this.host.chipKey?.(id, name) ?? name,
      goChannel: (x, y) => { if (this.flipRoom) this.flipTo('channel'); else this.acts?.channelMenu(x, y) },
      channelMenu: (x, y) => { this.acts?.channelMenu(x, y) },
      goSection: (section) => { this.goSection(section) },
      goTag: (tag) => { this.host.openTag?.(tag) },
      toggled: (open) => { this.memory.set(propKey(this.issueId, this.view === 'channel'), open); this.paintOver() },
      now: () => this.host.now(),
    }, this.memory.isOpen(propKey(this.issueId, false)))
    this.head.insertBefore(this.propBar.bar, this.pnote)
    this.head.insertBefore(this.propBar.table, this.pnote)
    // The description too: open when the person left it open in this issue's view (the header's first paint closes it when there is none).
    if (this.memory.isOpen(descKey(this.issueId, false))) { this.descOpen = true; this.desc.hidden = false; this.paintSign() }
    const acts = new Acts({
      issue: this.issueId, client: this.host.client,
      doc: () => this.ref?.state().doc,
      linkify: (t) => this.host.linkify(t),
      menu: (x, y, rows, opener, surface) => { this.host.menu(x, y, rows, opener, surface) },
      converse: (channel, quote) => this.converse(channel, quote),
      converseSoon: (channel, quote) => this.converseSoon(channel, quote),
      talkAnchor: (item) => this.talkAnchor(item),
      channels: this.host.channels,
      desks: this.host.desks,
      pick: (spec) => this.host.pick(spec),
      agents: () => this.host.agents(),
      showAgent: (id) => { this.host.showAgent?.(id) },
      askAgent: (agent, item, card) => this.host.askAgent?.(this.issueId, agent, item, card) ?? false,
      copyLink: (item) => {
        void this.host.copyLink(this.issueId, item).then((copied) => { if (copied && item === undefined && !this.disposed) this.markCopied() })
      },
      goChannel: () => (this.flipRoom && this.view !== 'channel' ? () => { this.flipTo('channel') } : undefined),
      besideChannel: () => {
        const room = this.flipRoom, from = this.api?.id
        const open = this.host.openChannelBeside
        return room && from && open && this.view !== 'channel' ? () => { open.call(this.host, room.id, from) } : undefined
      },
      say: (text) => { this.host.say(text) },
      visible: () => this.visible,
      focusPane: () => { this.element.focus({ preventScroll: true }) },
      headNote: (text) => { this.paintHeadNote(text) },
      boxOfGone: () => this.boxOfGone(),
      changed: () => { this.paintBusy() },
      ended: () => { this.settleForm() },
      openActivity: () => { this.toggleActivity(true) },
      itemRows: (id) => { const file = attachmentName(id); return file !== undefined ? this.attach?.rowsOf(file) ?? [] : this.blocks?.menuRows(id) ?? [] },
      ...(this.host.files ? { pickAttachment: () => { void this.attach?.pick() }, openFolderWindow: () => { this.openFolderWindow() } } : {}),
      workflowRows: () => this.wfActs?.issueRows() ?? [],
      editVision: (topic) => { this.sections?.editVision(topic) },
    })
    this.wfActs = new WorkflowActs({
      issue: this.issueId, doc: () => this.ref?.state().doc, client: this.host.client, pick: (spec) => this.host.pick(spec),
      say: (text) => { this.host.say(text) }, note: (text) => { this.paintHeadNote(text) }, write: () => { this.writeWorkflow() }, openAll: () => { this.host.workflows?.openAll() }, disposed: () => this.disposed,
    })
    this.strips = new ItemStrips({
      root: this.element, visible: () => this.visible, ...(this.host.itemPins ? { pins: this.host.itemPins } : {}),
      template: () => acts.itemTemplate(), rows: (id) => acts.itemRows(id),
      discuss: (id) => { void acts.discuss(id) }, other: (id, opener) => { acts.otherMenu(id, opener) }, copy: (id) => this.host.copyLink(this.issueId, id),
      menu: (id, at) => { acts.itemMenu(id, at) },
    })
    this.makeBlocks()
    this.acts = acts
    this.vision = this.makeVision()
    this.sections = new Sections({
      root: this.secs, scroller: this.element, linkify: (t) => this.host.linkify(t), acts,
      focusFallback: () => { this.element.focus({ preventScroll: true }) },
      strips: this.strips,
      onMenu: (id, at) => { acts.itemMenu(id, at) },
      onRow: (row) => { this.blocks?.decorate(row) }, writing: () => this.blocks?.written ?? [],
      vision: this.vision,
      holds: {
        now: () => this.host.now(), visible: () => this.visible, say: (text) => { this.host.say(text) },
        ...(this.host.openIssue ? { openIssue: (id: string) => { this.host.openIssue!(id) } } : {}),
        menu: (x, y, rows, opener) => { this.host.menu(x, y, rows, opener) },
        setReview: (step, at) => this.host.client.setReview(this.issueId, step, at),
        talk: (agent, step) => { void acts.tellAgent(agent, step) },
      },
      who: (id, name) => ({ key: this.host.chipKey?.(id, name) ?? name, build: () => this.identity(id, name) }),
      mountPlan: (root) => this.host.mountPlan({
        root, scroller: this.element, linkify: (t) => this.host.linkify(t),
        strips: this.strips, onMenu: (id, at) => { acts.itemMenu(id, at) },
        onRow: (row) => { this.blocks?.decorate(row) }, writing: () => this.blocks?.written ?? [],
        ...(this.blocks ? { blocks: this.blocks } : {}),
        folds: this.planFolds, onFolds: (f) => { this.planFolds = f; this.keep(); this.sections?.refold() }, onShown: () => { this.seeShown() }, visible: this.visible,
      }),
      folds: this.folds, onFolds: () => { this.keep() }, onShown: () => { this.seeShown() }, visible: this.visible,
      // A waiting delivery's file opens as its row in "Anexos" opens it.
      ...(this.host.files ? { file: { mac: this.host.files.mac === true, open: (name: string, how: LinkHow) => { void this.attach?.open(name, how) } } } : {}),
      // The workflow and the attachments go under "Suas tarefas": its column on a wide tab, after it on a narrow one.
      side: () => [this.wf?.element, this.attach?.element],
      ...(this.blocks ? { showBlock: (id: string) => { this.showWhenSeen(id) } } : {}),
      onFoldable: () => { this.paintAllButton() },
    })
    // After the sections' own listeners: what they or the plan took is not walked again.
    this.subs.push(bindLineKeys(this.secs))
    acts.attach(this.sections)
    const paneId = p.api.id
    // The bar and its ⋯ read ONE list, the tab's menu (barRows): the core strips the pins of the rows it joins (bar-menu-rows.ts), and
    // the three default pins here (discuss, its caret, the link) live on the issue's own rows, so the list is the bar's own rows and the
    // tab rows join nothing.
    this.bar = this.host.bar({ label: 'Ações da issue', entries: () => this.barRows(paneId), tabRows: () => [], homes: { [DISCUSS_ROW]: this.links, [OTHER_PIN]: this.links, [LINK_ROW]: this.links }, groupRows: (id) => (id === OTHER_PIN ? this.acts?.otherRows() : undefined), openMenu: (x, y, opener, rows) => { // The ⋯ opens with the line over its rows; a pinned submenu (the caret) opens only its own rows.
      this.host.menu(x, y, [...(opener.classList?.contains('ab-more') ? this.menuHeading() : []), ...(rows ?? this.barRows(paneId))], opener) } })
    this.right.append(this.bar.element)
    const context = (e: MouseEvent): void => {
      if (!this.host.headMenu) return
      e.preventDefault()
      this.host.headMenu(e.clientX, e.clientY, [...this.menuHeading(), ...this.barRows(paneId)])
    }
    this.head.addEventListener('contextmenu', context)
    this.subs.push({ dispose: () => { this.head.removeEventListener('contextmenu', context) } })
    // One listener per kind for the whole header: the notice's "Tentar de novo", the description's sign, the ⋯ menu, the strip's
    // Reabrir, the header note's dismiss and the activity's buttons.
    const click = (e: Event): void => {
      const t = e.target as HTMLElement
      // The line that says a link's item is not here leaves with the person's next act on the tab.
      if (!this.miss.hidden && t.closest('[data-act], [data-fa]')) this.miss.hidden = true
      const sign = t.closest('.is-bs')
      if (sign) { const id = (sign.closest('[data-id]') as HTMLElement | null)?.dataset.id ?? (sign.closest('[data-key]') as HTMLElement | null)?.dataset.key; if (id) this.blocks?.toggle(id); return }
      // "Fechar" on a text whose item is gone (an attachment's is its list's).
      if (t.closest('.is-left') && t.closest('.is-blk-shut')) {
        const field = t.closest('.is-fl')
        if (field) field.remove()
        else this.blocks?.dismiss(t)
        if (this.goneBox && this.goneBox.firstElementChild === null) { this.goneBox.remove(); this.goneBox = undefined }
        this.element.focus({ preventScroll: true })
        return
      }
      if (t.closest('[data-retry]')) void this.ref?.reload()
      else if (t.closest('.is-dsc')) this.toggleDescription()
      else if (t.closest('[data-flip]')) this.flipTo((t.closest('[data-flip]') as HTMLElement).dataset.flip === 'channel' ? 'channel' : 'issue')
      else if (t.closest('.is-all') === this.allBtn) this.foldIssue()
      else if (t.closest('[data-reopen]')) void acts.reopen()
      else if (t.closest('[data-resume]')) void acts.resume()
      else if (t.closest('[data-mine]')) this.toMine((t.closest('[data-mine]') as HTMLElement).dataset.mine === 'hold')
      else if (t.closest('[data-turn-issue]')) this.host.openIssue?.((t.closest('[data-turn-issue]') as HTMLElement).dataset.turnIssue!)
      else if (t.closest('[data-anote-x]')) this.paintHeadNote(undefined)
      else if (t.closest('[data-activity]')) this.onActivityClick(t.closest('[data-activity]') as HTMLElement)
    }
    this.element.addEventListener('click', click)
    this.subs.push({ dispose: () => { this.element.removeEventListener('click', click) } })
    const newsHeard = this.host.news?.onDidChange((issue) => { if (issue === this.issueId) { this.paintFlip(); this.repaintNews() } })
    if (newsHeard) this.subs.push(newsHeard)
    const marksHeard = this.host.channelMarks?.onDidChange(() => { this.paintFlip() })
    if (marksHeard) this.subs.push(marksHeard)
    const heard = this.host.agentChanged?.((slot) => { this.onAgentChanged(slot) })
    if (heard) this.subs.push(heard)
    const vis = p.api.onDidVisibilityChange?.((e) => { this.setVisible(e.isVisible) })
    if (vis) this.subs.push(vis)
    this.title.textContent = paneTitle(this.api.title)
    this.subs.push(whenSeen(this.element, () => {
      if (this.disposed) return
      const ref = this.ref = this.host.client.open(this.issueId)
      this.subs.push(ref.onDidChange((c) => {
        const doc = ref.state().doc
        // Just read: what it says of the clock is of now.
        if (c.first && doc) this.markLook(doc)
        this.onChange(c)
      }))
      this.onChange({ id: this.issueId, ids: [], summary: true, status: true, first: ref.state().doc !== undefined })
    }))
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const s of this.subs) s.dispose()
    this.watching?.dispose()
    this.deskWatching?.dispose()
    this.backWatching?.dispose()
    this.awaiting?.dispose()
    this.deadline.dispose()
    this.strips.dispose()
    clearTimeout(this.copied)
    this.dropEmbed()
    this.ref?.dispose()
    this.blocksInSight?.dispose()
    this.blocks?.dispose()
    void this.descEdit?.finish().finally(() => { this.descEdit?.end() })
    this.folderWin?.close()
    this.attach?.dispose()
    this.wf?.dispose()
    this.sections?.dispose()
    this.acts?.dispose()
    this.bar?.dispose()
    this.propBar?.dispose()
    this.reader?.dispose()
    this.element.remove()
  }

  /**
   * A link named an item (a citation, an agent's quiet link, any link the core follows): open the way to it, scroll, flash. A link never
   * turns the tab: turned to the channel (or out of sight, or before the reading) it only marks the item, shown once the person turns
   * back to the issue. The tab's own pending item is shown again by `show`, never through here.
   */
  reveal(item: string | undefined): void {
    if (!item || this.disposed) return
    if (!this.visible || this.drawn === undefined) { this.asked = item; return }
    this.show(item)
  }

  /** The person herself pressed a citation card of this issue: a tab turned to the channel turns back to the issue. Nothing else turns it. */
  pressedCard(): void {
    if (this.want === 'channel' && this.flipRoom) this.flipTo('issue')
  }

  /** A field holds text the person wrote: the tab must not be closed by someone else (the content's `pending`). */
  hasDraft(): boolean {
    return (this.acts?.hasDraft() ?? false) || (this.wf?.hasDraft ?? false) || (this.vision?.hasDraft ?? false)
      // An editor waiting for her choice between her text and somebody else's.
      || (this.blocks?.paused ?? false) || (this.descEdit?.paused ?? false)
  }

  /** Something is open for writing: a field (even empty), an item in edit, a block, the description, the vision or the workflow's rules. */
  private editing(): boolean {
    return (this.acts?.editing() ?? false) || (this.wf?.editing ?? false) || (this.blocks?.editing !== undefined) || (this.descEdit !== undefined && !this.descEdit.done) || (this.vision?.element.querySelector('.is-ve') ?? null) !== null
  }

  /** Decides the form once for the header and the sections: the document's, unless something is open for writing. True: it changed. */
  private decideForm(doc: IssueDocument): boolean {
    const light = formOf(doc, this.drawn === undefined ? undefined : this.light, this.editing())
    this.formHeld = light !== isLight(doc)
    const changed = light !== this.light
    this.light = light
    return changed
  }

  /** An edit ended: if the form was held meanwhile, it is decided again (the content already came in; only the form was waiting). */
  private settleForm(): void {
    if (!this.formHeld || this.disposed || this.editing()) return
    this.redo = true
    if (this.painting) return
    this.pending.all = true
    if (!this.visible) { this.stale = true; this.paintHeadOver(); return }
    this.flush()
  }

  /** What the tests read of the workflow's section. */
  workflowState(): { made: boolean; shown: boolean; ids: string[]; editing: boolean } {
    return { made: this.wf !== undefined, shown: this.wf !== undefined && !this.wf.element.hidden, ids: this.wf?.ids ?? [], editing: this.wf?.editing ?? false }
  }

  /**
   * The issue's menu rows as the tab's menu takes them (the core gathers them: its rows and the groups, see menu-groups.ts): the line
   * of who runs it, Renomear…, Mover…, to discuss, what is set on it, "Novo ›", "Dormir ›", "Pasta e link ›", the close. `tab: false`
   * (the pad's row, the pane held with no tab) leaves out what needs a tab to act on (Mover…).
   */
  menuRows(o: { tab?: boolean } = {}): ActMenuEntry[] {
    const go = otherView(this.view)
    const move: ActMenuRow[] = o.tab === false || !this.host.move || !this.api ? [] : [{ id: 'issues.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => { this.host.move?.(this.api!.id) } }]
    const set: ActMenuRow[] = [
      ...(this.sign.hidden ? [] : [{ id: 'issues.description', icon: 'text-align-left', label: this.descWord(), run: () => { this.toggleDescription() } }]),
      ...(this.flipRoom ? [{ ...flipRow(this.view), run: () => { this.flipTo(go) } }] : []),
      ...(this.host.ownPads ? [putRows((k) => this.host.ownPads!.can(k), (k) => { this.host.ownPads!.put(k, this.issueId) }) as ActMenuRow] : []),
    ]
    return [...this.menuHeading(), ...(this.acts?.issueRows({ identity: move, set, ...(o.tab === false ? { noTab: true } : {}) }) ?? [])]
  }

  /** The line over the issue's menus (who runs it, for whom): the tab's right click, the header's ⋯ and right click, as the channel's own. Not a bar row: no pin. */
  private menuHeading(): ActMenuHead[] {
    const s = this.ref?.state().doc?.summary
    return s ? [{ heading: headingOf(s) }] : []
  }

  /**
   * The rows of the header's bar and of its ⋯ and right click: the tab's menu as the core gathers it (tabRows), or, with no tab (the
   * pad's held pane), the same rows gathered here. Their pins are the three default ones, as before: to discuss, its caret and the
   * link, whose buttons stand beside the title; every other pin is the person's.
   */
  private barRows(paneId: string): ActMenuRow[] {
    const tab = this.host.tabRows ? headTabRows(this.host.tabRows(paneId)) : []
    const rows = tab.length > 0 ? tab as ActMenuRow[] : gathered(this.menuRows({ tab: false }).filter((r): r is ActMenuRow => r === 'sep' || !('heading' in r)))
    return withDefaultPins(rows, this.copied !== undefined) as ActMenuRow[]
  }

  /** The link's sign says it was copied, for a moment. */
  private markCopied(): void {
    clearTimeout(this.copied)
    this.copied = setTimeout(() => { this.copied = undefined; this.bar?.changed?.() }, COPIED_MS)
    this.bar?.changed?.()
  }

  snapshot(): IssueSnapshot {
    return {
      issueId: this.issueId, title: this.title.textContent ?? '', notice: this.noticeSig === '' ? undefined : this.noticeSig.split('|')[0],
      light: this.light, rows: [...this.element.querySelectorAll('.is-it')].map((e) => (e as HTMLElement).dataset.id ?? ''),
      visible: this.visible, stale: this.stale, paints: this.paintCount, description: { open: this.descOpen, sign: !this.sign.hidden },
      props: { open: this.propBar?.open ?? false, rows: this.propBar?.drawn.rows ?? 0, values: this.propBar?.drawn.values ?? 0 },
      flip: { offered: this.flipRoom !== undefined, view: this.view, mounted: this.embedFor },
      blocks: this.blocks?.snapshot() ?? { open: [], editing: undefined, frames: 0, editors: 0 }, attachments: this.attach?.names ?? [],
      descriptionEditing: this.descEdit !== undefined && !this.descEdit.done,
    }
  }

  // ---- what changed ------------------------------------------------------------------------

  /** The folds moved: kept in the tab's params and in the memory of the issue, once per gesture. */
  private keep(): void {
    if (this.holdingFolds) { this.foldsOwed = true; return }
    this.keepParams()
    this.foldMemory.write(this.issueId, { folds: { ...this.folds }, plan: { ...this.planFolds } })
  }

  private keepParams(): void {
    // `view` is written only once the tab has ever wanted the channel (a merge of params needs the explicit "issue" to take it back).
    this.api?.updateParameters({ ...issueParams(this.issueId), folds: { ...this.folds }, plan: { ...this.planFolds }, ...(this.savedView ? { view: this.want } : {}) })
    this.host.saved()
  }

  // ---- folding -----------------------------------------------------------------------------

  /** What the attachments and the workflow read and write of the folds. */
  private readonly itemFolds: ItemFolds = { of: (key) => this.folds[key], set: (changes) => { Object.assign(this.folds, changes); this.keep() } }

  private sectionShut(section: 'files' | 'workflow'): boolean { return this.folds[sectionKey(section)] ?? false }

  private foldSection(section: 'files' | 'workflow', shut: boolean): void {
    this.folds[sectionKey(section)] = shut
    this.keep()
  }

  /** The sections beside the list's own that are there to be seen. */
  private sideSections(): { key: 'files' | 'workflow'; part: AttachSection | WorkflowSection }[] {
    const { attach, wf } = this
    return [...(attach && !attach.element.hidden ? [{ key: 'files' as const, part: attach }] : []), ...(wf && !wf.element.hidden ? [{ key: 'workflow' as const, part: wf }] : [])]
  }

  /** An open section, whatever is open in it: what is inside a folded one is not seen. */
  private anyOpen(): boolean { return (this.sections?.anyOpen() ?? false) || this.sideSections().some((s) => !this.sectionShut(s.key)) }

  /** The button of the whole issue: there while the issue is the view in front and something in it folds. */
  private paintAllButton(): void {
    const has = this.view === 'issue' && ((this.sections?.hasFolds() ?? false) || this.sideSections().length > 0)
    this.allBtn.hidden = !has
    if (has) paintAll(this.allBtn, this.anyOpen())
  }

  /** Something open: every section and every item folds; nothing open: all of them open. What is being written is hidden, never closed without being saved. */
  private foldIssue(): void {
    const { sections } = this
    if (!sections || this.disposed) return
    const open = !this.anyOpen()
    this.holdingFolds = true
    try {
      sections.steady('all', () => {
        const side = this.sideSections()
        for (const s of side) this.foldSection(s.key, !open)
        sections.foldAll(open)
        for (const s of side) { s.part.foldAll(open); s.part.refold() }
      }, this.allBtn)
    } finally {
      this.holdingFolds = false
      if (this.foldsOwed) { this.foldsOwed = false; this.keep() }
    }
    this.paintAllButton()
    if (open) this.seeShown()
  }

  private showWhenSeen(id: string): void {
    const row = this.sections?.rowEl(id)
    if (!row) return
    this.blocksInSight ??= new BlocksInSight((seen) => { if (this.sections?.rowEl(seen)?.classList.contains('open')) this.blocks?.show(seen) })
    this.blocksInSight.want(id, row)
  }

  /** The block of an item of the sections opened or closed, whoever asked: its line follows. The plan, the workflow and the attachments follow theirs. */
  private blockFolded(id: string, open: boolean): void {
    const { sections } = this
    if (!sections || this.disposed || !/^[qdy]\d/.test(id)) return
    const key = itemKey(id)
    if (this.arriving) {
      // Come with the document: it opens a line she left alone, never one she folded, and the drawing under way shows it.
      if (open) this.folds[key] ??= false
      return
    }
    if (!open) { sections.blockClosed(id); return }
    if (sections.unfold(id) || sections.rowEl(id)?.classList.contains('open')) return
    // Its first block, still being written: the line will fold once the issue has it, and is born open.
    this.folds[key] = false
    this.keep()
  }

  private onChange(c: DocChange): void {
    if (this.disposed) return
    const doc = this.ref?.state().doc
    // The title costs nothing and the tab shows it even when the content is not in sight.
    if (doc && (c.summary || c.first)) this.api?.setTitle?.(paneTitle(doc.summary.title, doc.summary.number))
    if (c.first || this.drawn === undefined) this.pending.all = true
    for (const id of c.ids) this.pending.ids.add(id)
    // In sight or not: an editor whose text somebody else changed stops saving by itself at once.
    this.checkDescription()
    // One drawing: the text whose item is gone goes to its box, then the rows; what she sees, and the editor she types in, stay where they are.
    let born: string[] = []
    const draw = (): void => {
      this.arriving = true
      try { if (doc) born = this.blocks?.changed(c.ids, doc) ?? [] } finally { this.arriving = false }
      if (!this.visible) this.stale = true
      else this.flush()
    }
    const steady = (): void => { if (this.sections) this.sections.steady(this.pending.all ? 'all' : this.pending.ids, draw); else draw() }
    if (this.blocks) this.blocks.hold(steady)
    else steady()
    // After the drawing that holds the page where it is: the block that opened by itself is brought in then, the least it can.
    if (born.length > 0) this.bringBorn(born[0]!)
    if (c.summary || c.first) this.syncFlip()
    this.paintHeadOver()
  }

  /** A block that opened by itself comes into view, the least it can, only when that takes the person from nowhere she reads or writes. */
  private bringBorn(id: string): void {
    const active = document.activeElement as HTMLElement | null
    const inField = active !== null && this.element.contains(active) && isField(active)
    if (!scrollsBorn({ inSight: this.visible, writing: this.editing(), inField })) return
    this.blocks?.elementOf(id)?.scrollIntoView({ block: 'nearest' })
  }

  /** The tab itself came into or went out of sight; the issue's paints follow only when the issue is the view in force. */
  setVisible(visible: boolean): void {
    if (this.disposed) return
    this.tabVisible = visible
    // The visit is over; the rings go when the tab is drawn again (nothing is painted out of sight).
    if (!visible) { this.lingering.clear(); this.visitEnded = true }
    if (visible) this.syncFlip()
    if (visible && this.holdAged()) { this.headDirty = true; this.redo = true; this.stale = true }
    this.applyVisible(visible && this.view === 'issue')
    this.paintHeadOver()
    this.aimDeadline()
  }

  /** The issue's own view comes into or goes out of sight: what was pending is paid once on show. */
  private applyVisible(visible: boolean): void {
    if (visible === this.visible || this.disposed) return
    this.visible = visible
    if (visible && this.stale) this.flush()
    // After the flush, so what arrived meanwhile and is already seen keeps its ring.
    if (visible && this.visitEnded) { this.visitEnded = false; this.repaintNews() }
    this.sections?.setVisible(visible)
    this.blocks?.setVisible(visible)
    // After the plan drew what it owed: its new rows are on show too.
    if (visible) this.ackPause(this.drawn)
    if (visible) { this.acts?.setVisible(true); this.strips.shown() }
    if (visible && this.asked !== undefined && this.drawn !== undefined) { const item = this.asked; this.show(item) }
    this.aimDeadline()
  }

  private show(item: string): void {
    this.asked = undefined
    const file = attachmentName(item)
    const ok = (file !== undefined ? this.attach?.reveal(file) : this.sections?.reveal(item)) ?? false
    this.miss.hidden = ok
    if (!ok) this.miss.textContent = `O ${file !== undefined ? `anexo ${file}` : `item ${item}`} não está nesta issue: pode ter sido removido, ou o link é de outra.`
  }

  /** Pays what is pending, once; then once more if a field closed during the drawing and the form it held can settle. */
  private flush(): void {
    this.painting = true
    try { this.flushOnce() } finally { this.painting = false }
    if (this.redo && !this.disposed) { this.pending.all = true; this.flush() }
  }

  private flushOnce(): void {
    // From afar the document waits to be seen (whenSeen): its opening draws everything.
    if (!this.ref) return
    const pending = this.pending
    this.pending = { all: false, ids: new Set() }
    this.stale = false
    this.paintCount++
    // The header, the description and the sections are one drawing: what she sees stays where it is through all of it.
    const paint = (): void => { this.paint(pending) }
    if (this.sections) this.sections.steady(pending.all ? 'all' : pending.ids, paint)
    else paint()
    const { doc } = this.ref.state()
    this.aimDeadline()
    if (!doc || this.secs.hidden) return
    this.ackPause(doc)
    if (this.asked !== undefined && this.visible) this.show(this.asked)
  }

  private paint(pending: { all: boolean; ids: Set<string> }): void {
    const redo = this.redo
    this.redo = false
    const state = this.ref!.state()
    this.paintNotice(state)
    const doc = state.doc
    const blocked = noticeOf(this.issueId, state)?.blocks ?? false
    this.head.hidden = this.secs.hidden = doc === undefined || blocked
    if (!doc || blocked) { this.paintStrip(undefined); return }
    // One decision of the form for the header and the sections both.
    if (doc !== this.drawn || redo) this.acts?.settle(doc)
    if (this.decideForm(doc)) this.headDirty = true
    if (this.headDirty) { this.headDirty = false; this.paintHead(doc); this.drawnSummary = doc.summary }
    if (doc !== this.drawn || redo) {
      if (doc.summary !== this.drawnSummary) this.paintHead(doc)
      this.paintDescription(doc)
      if (this.walk?.plan !== doc.plan) this.walk = { plan: doc.plan, view: derivePlan(doc.plan) }
      const layout = this.layout(doc, this.walk.view)
      const { news, again } = this.newsToDraw(doc)
      this.sections?.update(doc, layout, this.walk.view, pending.all || this.drawn === undefined ? 'all' : pending.ids, news, again)
      this.drawn = doc
      this.drawnSummary = doc.summary
      const attachNews = this.attach?.setNews(news, again) ?? false
      if (doc.attachments !== this.attachDrawn) { this.attachDrawn = doc.attachments; this.attach?.update(doc.attachments) }
      else if (attachNews) this.attach?.refold()
      this.folderWin?.update(doc.summary.title, doc.attachments)
      this.paintWorkflow(doc)
      this.sections?.side()
      this.paintAllButton()
      this.acts?.sync(doc)
    }
  }

  // ---- the state of the reading ------------------------------------------------------------

  private paintNotice(state: DocState): void {
    const n: Notice | undefined = noticeOf(this.issueId, state)
    const sig = n ? `${n.kind}|${n.text}|${n.next}|${n.retry}` : ''
    if (sig === this.noticeSig) return
    this.noticeSig = sig
    this.notice.hidden = n === undefined
    this.notice.dataset.kind = n?.kind ?? ''
    if (!n) { this.notice.replaceChildren(); return }
    const out: HTMLElement[] = [make('p', 'is-nt', n.text)]
    if (n.next) out.push(make('p', 'is-nx', n.next))
    if (n.retry) {
      const b = make('button', 'is-retry', 'Tentar de novo')
      b.type = 'button'
      b.dataset.retry = '1'
      out.push(b)
    }
    this.notice.replaceChildren(...out)
  }

  // ---- the header --------------------------------------------------------------------------

  /** Over the channel the issue's sections rest, and the header is still in sight: it alone follows the summary. */
  private paintHeadOver(): void {
    if (this.disposed || !this.tabVisible || this.view !== 'channel') return
    const state = this.ref?.state()
    if (!state?.doc || (noticeOf(this.issueId, state)?.blocks ?? false) || (!this.headDirty && state.doc.summary === this.drawnSummary)) return
    this.decideForm(state.doc)
    this.headDirty = false
    this.head.hidden = false
    this.paintHead(state.doc)
    this.drawnSummary = state.doc.summary
    this.paintDescription(state.doc)
  }

  private paintHead(doc: IssueDocument): void {
    const now = this.host.now()
    const head = headerOf(doc, now, this.light)
    const s = doc.summary
    this.title.textContent = head.title
    this.no.textContent = issueNo(s.number)
    const spoken = issueSpoken(s)
    this.title.title = spoken
    this.title.setAttribute('aria-label', spoken)
    this.sign.hidden = !head.hasDescription
    if (!head.hasDescription && this.descOpen) { this.descOpen = false; this.desc.hidden = true; this.paintSign(); this.paintOver() }
    const flow = workflowProp(doc) === undefined ? undefined : headCount(doc)
    const props = propsOf(s, (id) => this.host.channels.list().find((c) => c.id === id), (id) => this.host.desks.nameOf(id), flow)
    const desk = props.find((x) => x.key === 'desk')
    if (desk?.value.kind === 'desk') this.deskWord = desk.value.word
    this.propBar?.set(props, s.pause ? pauseView(s.pause, now) : undefined)
    this.paintPauseNote(s)
    // The light form has no line: the properties bar takes its place beside the flip and the ⋯ (the drawing's light header). Impeded, it has one.
    if (this.propBar) {
      const inLine = head.light && !head.turn
      const into = inLine ? this.nl : this.head
      const before = inLine ? this.right : this.view === 'channel' ? this.pnote : this.propBar.table
      if (this.propBar.bar.parentElement !== into || this.propBar.bar.nextSibling !== before) into.insertBefore(this.propBar.bar, before)
    }
    const sig = JSON.stringify([head.turn, head.parts.map((p) => [p, 'whoId' in p && p.whoId !== undefined ? this.host.chipKey?.(p.whoId, p.who ?? '') : ''])])
    if (sig !== this.lineSig) {
      this.lineSig = sig
      // The turn is redone when its time passes, with nobody touching the tab: the keyboard on it stays on it.
      const held = this.line.contains(document.activeElement)
      this.line.replaceChildren(...(head.turn ? this.turnEls(head.turn) : []), ...head.parts.map((p) => this.partEl(p)))
      if (held) (this.line.querySelector<HTMLElement>('button') ?? this.element).focus({ preventScroll: true })
    }
    this.line.hidden = head.parts.length === 0 && !head.turn
    this.paintStrip(head.strip)
    this.head.classList.toggle('light', head.light)
    this.head.classList.toggle('turned', head.turn !== undefined)
    // The rows the ⋯ holds follow the state: a bar with one of them pinned is redone only when that moved.
    const rows = [s.closedAt !== undefined, s.started === true && s.stage !== 'planning' && s.counts.doing === 0, s.pause?.kind, s.channel, s.channel && this.host.channels.list().find((c) => c.id === s.channel)?.name, s.desk !== undefined, head.hasDescription, this.descOpen].join('|')
    if (rows !== this.barSig) { this.barSig = rows; this.bar?.changed?.() }
    this.watchChannel(s.channel)
    this.watchDesk(s.desk)
    this.watchBack(s.pause?.canReturn === true ? undefined : s.pause?.back?.issue)
  }

  /** "volta quando <issue> fechar; a partir de …; <frase>": the issue as a link (its title), the rest as words. Nothing when the pause says nothing of it. */
  private paintPauseNote(s: Summary): void {
    const back = s.pause?.back
    if (!back || (back.issue === undefined && back.date === undefined && back.phrase === undefined)) { this.pnote.hidden = true; this.pnote.replaceChildren(); return }
    const out: (Node | string)[] = ['volta ']
    const sep = (): void => { if (out.length > 1) out.push('; ') }
    if (back.issue !== undefined) { out.push('quando ', this.host.linkify(issueUrl(back.issue)), ' fechar') }
    if (back.date !== undefined) { sep(); out.push(`a partir de ${back.date.slice(0, 10)}`) }
    if (back.phrase !== undefined) { sep(); out.push(back.phrase) }
    this.pnote.replaceChildren(...out)
    this.pnote.hidden = false
  }

  /** What is drawn with a ring (the memory's news and what lingers), and which of those rows changed since they were drawn with it. */
  private newsToDraw(doc: IssueDocument): { news: Set<string>; again: Set<string> } {
    const items = newsItemsOf(doc)
    const news = itemsWithNews(items, this.host.news?.of(this.issueId), USER)
    const byId = new Map(items.map((it) => [it.id, it]))
    for (const id of this.lingering) {
      const it = byId.get(id)
      // Gone, or her own change (she answered, she ticked): no news left in it.
      if (!it || (it.updatedBy ?? it.by) === USER) this.lingering.delete(id)
      else news.add(id)
    }
    const again = new Set<string>()
    const ringed = new Map<string, string>()
    for (const id of news) {
      const { updated } = byId.get(id)!
      const was = this.ringed.get(id)
      if (was !== undefined && was < updated) again.add(id)
      ringed.set(id, updated)
    }
    this.ringed = ringed
    return { news, again }
  }

  /** Items on show (open sections and milestones) are seen now, their rings lingering; the others with news keep it past the summary's advance. */
  private markSeen(doc: IssueDocument): void {
    if (!this.visible || this.disposed || !this.host.news) return
    const items = newsItemsOf(doc)
    const shown = new Set([...(this.sections?.shown() ?? []), ...(this.attach?.shown() ?? [])])
    const seen = this.host.news.of(this.issueId)
    // Kept before writing: the memory's notice draws the marks again at once.
    for (const id of itemsWithNews(items, seen, USER)) if (shown.has(id)) this.lingering.add(id)
    const entries = itemsToSee(items, shown, seen)
    this.host.news.seeItems(this.issueId, entries, doc.summary.updated)
    this.host.news.see(this.issueId, doc.summary.updated)
  }

  /** She unfolded a section or a milestone: the rows now on show are seen, and the marks are drawn again. */
  private seeShown(): void {
    if (this.drawn) this.markSeen(this.drawn)
  }

  /** The memory moved or the visit ended: the dots and rings are drawn again. */
  private repaintNews(): void {
    const doc = this.drawn
    if (!doc || !this.walk || this.disposed || !this.sections) return
    const { news, again } = this.newsToDraw(doc)
    this.sections.update(doc, this.layout(doc, this.walk.view), this.walk.view, new Set(), news, again)
    if (this.attach?.setNews(news, again)) this.attach.refold()
  }

  // ---- what impedes the issue --------------------------------------------------------------------

  /** What the list draws, with "O que impede" first when something impedes the issue. */
  private layout(doc: IssueDocument, walk: PlanView): LayoutView {
    const now = this.host.now()
    this.hold = holdViewOf(this.withLooks(doc), walk, now, (id) => this.host.client.summary(id) ?? this.awaited.get(id))
    this.holdDay = new Date(now).toDateString()
    this.watchAwaited()
    return withHolds(layoutOf(doc, walk, this.light), doc, this.hold)
  }

  /** The timer goes to the nearest of the deadline still to come and the next reading of the clock; out of sight there is none. */
  private aimDeadline(): void {
    const now = this.host.now()
    const next = this.hold?.next === this.passed ? undefined : this.hold?.next
    const times = this.tabVisible && !this.disposed ? [next, this.lookAt(now)].filter((t): t is number => t !== undefined) : []
    this.deadline.aim(times.length > 0 ? Math.min(...times) : undefined, now)
  }

  private timePassed(): void {
    const now = this.host.now()
    const look = this.lookAt(now), next = this.hold?.next
    if (look !== undefined && look <= now) this.readLooks()
    if (next !== undefined && next <= now) { this.passed = next; this.redrawHold() }
    this.aimDeadline()
  }

  /**
   * When to read what the clock of the impediments says: a little after the check a block waits for is due, and at once when the items
   * moved to a stop whose question has no hour here. A check that did not come is asked for again only an interval later.
   */
  private lookAt(now: number): number | undefined {
    const { hold, drawn } = this
    if (!hold || !drawn || !this.visible || this.disposed) return undefined
    if (hold.unasked && this.lookedFor !== lookKey(drawn)) return now
    if (hold.look === undefined) return undefined
    return hold.look > this.lookedAt ? hold.look : this.lookedAt + CHECK_MINUTES * 60_000
  }

  private markLook(doc: IssueDocument): void {
    this.lookedAt = this.host.now()
    this.lookedFor = lookKey(doc)
  }

  /** Reads the issue for what no event tells, and redraws only the words that say it: the document on the screen stays the same, so nothing else is redone. With no answer they stay as they are. */
  private readLooks(): void {
    this.markLook(this.drawn!)
    this.host.client.readOnce(this.issueId).then(({ checks, ask }) => {
      if (this.disposed) return
      this.looks = { checks, ask }
      if (this.visible) this.repaintNews()
      else { this.redo = true; this.stale = true }
      this.aimDeadline()
    }).catch(() => {})
  }

  /** The document with the newest that is known of the clock. */
  private withLooks(doc: IssueDocument): IssueDocument {
    if (!this.looks) return doc
    const { checks = [], ask } = this.looks
    const newest = new Map((doc.checks ?? []).map((c) => [c.resource, c]))
    for (const c of checks) { const have = newest.get(c.resource); if (!have || c.at >= have.at) newest.set(c.resource, c) }
    return { ...doc, checks: [...newest.values()], ...(ask?.rev === doc.rev ? { ask } : {}) }
  }

  /** The hour changed what the blocks and the header say: both again, now or when next in sight. */
  private redrawHold(): void {
    if (this.disposed || this.drawn === undefined) return
    this.headDirty = true
    this.redo = true
    if (this.visible) this.flush()
    else { this.stale = true; this.paintHeadOver() }
  }

  /** Back in sight: a deadline that passed meanwhile, or another day ("hoje" is now "ontem"). */
  private holdAged(): boolean {
    const now = this.host.now()
    return this.hold !== undefined && ((this.hold.next !== undefined && this.hold.next <= now) || this.holdDay !== new Date(now).toDateString())
  }

  /** How the awaited issues go: the client's copy, else one reading of each; then the events tell, heard only while something waits for one. */
  private watchAwaited(): void {
    const ids = new Set(awaitedIn(this.hold).map((x) => x.id))
    for (const id of [...this.awaitAsked, ...this.awaited.keys()]) if (!ids.has(id)) { this.awaitAsked.delete(id); this.awaited.delete(id) }
    if (ids.size === 0) { this.awaiting?.dispose(); this.awaiting = undefined; return }
    const { client } = this.host
    this.awaiting ??= client.onSeen((id, s) => { if (s && awaitedIn(this.hold).some((x) => x.id === id)) this.awaitedMoved(id, s) })
    for (const { id, number } of awaitedIn(this.hold)) {
      if (client.summary(id) || this.awaited.has(id) || this.awaitAsked.has(id)) continue
      this.awaitAsked.add(id)
      // With no answer the block goes on without that line.
      client.readNumber(number).then((s) => { if (s?.id === id) this.awaitedMoved(id, s) }).catch(() => {})
    }
  }

  private awaitedMoved(id: string, s: Summary): void {
    if (this.disposed) return
    this.awaited.set(id, s)
    if (this.visible) this.repaintNews()
    else { this.redo = true; this.stale = true }
  }

  /** The person has the issue open and an agent's pause waits for her: she is told it is seen, once per pause. */
  private ackPause(doc: IssueDocument | undefined): void {
    const s = doc?.summary
    if (s) this.markSeen(doc!)
    if (!s || !this.visible || this.disposed || waitingPause(s) === undefined || this.seenAt === s.pause!.at) return
    const at = s.pause!.at
    this.seenAt = at
    this.host.client.seePause(this.issueId).catch((e: unknown) => {
      if (this.seenAt === at) this.seenAt = undefined
      if (!this.disposed) this.paintHeadNote(e instanceof Error ? e.message : String(e))
    })
  }

  /** The issue a pause waits for closed: the daemon says again whether the pause may return (a reading, once). */
  private watchBack(id: string | undefined): void {
    if (id === this.backWatched) return
    this.backWatching?.dispose()
    this.backWatching = undefined
    this.backWatched = id
    if (id === undefined || this.disposed) return
    this.backWatching = this.host.onClosed(id, () => { if (!this.disposed) void this.ref?.reload() })
  }

  /** Hears the desks only while the issue is in one: a rename or a removal changes the bar's word, and only then is the header redone. */
  private watchDesk(id: string | undefined): void {
    if (id === this.deskWatched) return
    this.deskWatching?.dispose()
    this.deskWatching = undefined
    this.deskWatched = id
    if (id === undefined || this.disposed) return
    this.deskWatching = this.host.desks.onDidChange(() => {
      if (this.disposed || deskWord(id, this.host.desks.nameOf(id)) === this.deskWord) return
      this.headDirty = true
      if (!this.visible) { this.stale = true; this.paintHeadOver(); return }
      this.flush()
    })
  }

  /** Hears the issue's channel only while the issue is tied to one (its name and closing are in the bar). */
  private watchChannel(id: string | undefined): void {
    if (id === this.watched) return
    this.watching?.dispose()
    this.watching = undefined
    this.watched = id
    if (id === undefined || this.disposed) return
    this.watching = this.host.onChannel(id, () => { this.onChannelChanged() })
  }

  /** An agent whose badge is on this screen changed: the header and the sections that draw it are redone (when next in sight if hidden). */
  private onAgentChanged(slot: string): void {
    if (this.disposed || !this.badged.has(slot)) return
    this.headDirty = true
    this.pending.all = true
    if (!this.visible) this.stale = true
    else this.flush()
    // The blocks name who must act.
    if (this.hold && this.visible) this.repaintNews()
  }

  private onChannelChanged(): void {
    if (this.disposed) return
    this.headDirty = true
    if (!this.visible) this.stale = true
    else this.flush()
    this.syncFlip()
    this.paintHeadOver()
  }

  // ---- the flip between the issue and its channel -----------------------------------------------

  private flipEnd(view: PaneView, glyph: Parameters<typeof icon>[0]): { button: HTMLButtonElement; word: HTMLElement } {
    const button = make('button', 'is-flip-b')
    button.type = 'button'
    button.dataset.flip = view
    const word = make('span', 'is-flip-w')
    button.append(icon(glyph), word)
    this.flip.append(button)
    return { button, word }
  }

  /** The person's flip (the switch or the ⋯ row). */
  private flipTo(view: PaneView): void {
    if (this.disposed || this.flipRoom === undefined) return
    this.want = view
    this.savedView = true
    this.keepParams()
    this.syncFlip()
  }

  /** Reads what the flip depends on (the issue's channel and the directory) and brings the switch, the mount and the view up to it. Cheap: no paint of the issue. */
  private syncFlip(): void {
    if (this.disposed) return
    const s = this.ref?.state().doc?.summary
    if (!s) return
    const wish = wishAfter(this.want, this.tiedKnown, this.tied, s.channel)
    this.tiedKnown = true
    this.tied = s.channel
    const room = this.host.mountChannel ? flipChannel(s.channel, this.host.channels.list()) : undefined
    this.flipRoom = room
    if (this.embed && (room === undefined || this.embedFor !== s.channel)) this.dropEmbed()
    const changed = wish !== this.want
    this.want = wish
    this.setView(effectiveView(this.want, room !== undefined))
    this.paintFlip()
    if (changed && this.savedView) this.keepParams()
    // The chip reads the saved view, so it is told after the save.
    const chip = effectiveView(this.want, room !== undefined)
    if (chip !== this.chipTold) { this.chipTold = chip; if (this.api) this.host.chipChanged?.(this.api.id) }
    this.goOnTalking()
  }

  private setView(next: PaneView): void {
    // The channel's view is mounted only when the person can see it: a restored tab out of sight keeps its wish and mounts on show.
    if (next === 'channel' && !this.embed && !this.tabVisible) next = 'issue'
    // The scroller loses its position while the issue's content is hidden (it clamps to 0): one number is kept on the way out and
    // put back once the content is shown again, before the next paint reads positions. Read first, before this flip writes anything.
    const leaving = this.view === 'issue' && next === 'channel' ?this.element.scrollTop : undefined
    if (next === 'channel' && !this.ensureEmbed()) next = 'issue'
    if (next === this.view) return
    if (leaving !== undefined) this.scrollKept = leaving
    this.view = next
    if (this.chost) this.chost.hidden = next !== 'channel'
    this.element.classList.toggle('is-flipped', next === 'channel')
    this.propBar?.setOpen(this.memory.isOpen(propKey(this.issueId, next === 'channel')))
    if (this.propBar) {
      if (next === 'channel') this.overBox.insertBefore(this.propBar.table, this.desc)
      else this.head.insertBefore(this.propBar.table, this.pnote)
    }
    // Each view has its own choice of the description, as of the table.
    this.descOpen = !this.sign.hidden && this.memory.isOpen(descKey(this.issueId, next === 'channel'))
    this.desc.hidden = !this.descOpen
    this.paintSign()
    this.paintOver()
    this.paintAllButton()
    const doc = this.ref?.state().doc
    if (this.descOpen && doc) this.paintDescription(doc)
    this.applyVisible(this.tabVisible && next === 'issue')
    if (next === 'issue' && this.scrollKept !== undefined) { this.element.scrollTop = this.scrollKept; this.scrollKept = undefined }
    if (next === 'channel') this.embed?.focus()
    else if (this.tabVisible) this.element.focus({ preventScroll: true })
  }

  /** The channel's view in this tab: made the first time, then only shown and hidden. */
  private ensureEmbed(): boolean {
    if (this.embed) return true
    const channel = this.tied
    if (channel === undefined || !this.host.mountChannel) return false
    const host = make('div', 'is-chost')
    // On the way down: the channel's composer keeps every Esc it sees, and on an empty field it interrupts the agents.
    host.addEventListener('keydown', (e) => { this.onChannelKey(e, host) }, true)
    this.element.append(host)
    const embed = this.host.mountChannel(host, channel, this.issueId)
    if (!embed) {
      host.remove()
      this.host.say(`Não consegui abrir o canal ${channel} nesta guia: os canais estão desligados. Ligue-os nos ajustes ou use "Discutir".`)
      return false
    }
    this.chost = host
    this.embed = embed
    this.embedFor = channel
    return true
  }

  private dropEmbed(): void {
    const e = this.embed
    this.embed = undefined
    this.embedFor = undefined
    e?.dispose()
    this.chost?.remove()
    this.chost = undefined
  }

  /** The two ends of the switch: shown only while the flip is offered; the words and the pressed end are written only when they change. */
  private paintFlip(): void {
    const room = this.flipRoom
    this.flip.hidden = room === undefined
    if (!room) { this.flipSig = ''; return }
    const summary = this.ref?.state().doc?.summary ?? this.drawnSummary
    const news = hasNews(summary, this.host.news?.of(this.issueId), USER)
    const marks = flipMarks(news, summary?.withYou ?? 0, this.view, this.host.channelMarks?.marksOf(room.id))
    const sig = `${room.name}|${this.view}|${flipMarksSig(marks)}`
    if (sig === this.flipSig) return
    this.flipSig = sig
    const tips = flipTips(room.name)
    for (const v of ['issue', 'channel'] as const) {
      const b = this.flipBtn[v].button
      this.flipBtn[v].word.textContent = FLIP_WORD[v]
      b.title = tips[v]
      b.classList.toggle('on', v === this.view)
      b.setAttribute('aria-pressed', String(v === this.view))
      this.paintFlipMark(v, marks)
    }
    this.bar?.changed?.()
  }

  /** The mark of one end of the flip: the filled dot or the ring. The button's title stays its tip; its name says the reason. */
  private paintFlipMark(v: PaneView, m: ReturnType<typeof flipMarks>): void {
    const b = this.flipBtn[v].button
    b.querySelector('.is-flip-d')?.remove()
    b.querySelector('.is-ring')?.remove()
    const kind = v === 'issue' ? m.issue : m.channel
    if (kind === undefined) { b.removeAttribute('aria-label'); return }
    const { dot, said } = FLIP_MARK[kind]
    const mark = dot ? make('span', 'is-flip-d') : newsRing(said)
    if (dot && kind === 'toMe') mark.title = said
    mark.setAttribute('aria-hidden', 'true')
    b.setAttribute('aria-label', `${FLIP_WORD[v]}, ${said}`)
    b.append(mark)
  }

  // ---- to discuss ------------------------------------------------------------------------------

  /** The text in the answer field of a question of this tab, when it is open with one. */
  answerDraft(item: string): string | undefined { return this.acts?.answerDraft(item) }

  /** "Discutir esse assunto", of the issue (no item) or of an item: the same act as the signs'. */
  discuss(item?: string, at?: HTMLElement): Promise<void> { return this.acts?.discuss(item, at ? { at } : undefined) ?? Promise.resolve() }

  /** Asks the owner for a draft of the vision: the request goes written to the issue's conversation, for the person to send. `at`: where the menu that gives the issue a channel hangs. */
  async askDraft(at: HTMLElement = this.talkAnchor(undefined)): Promise<void> {
    const s = this.ref?.state().doc?.summary
    if (s) await this.acts?.discuss(undefined, { draft: askDraftText(s.to, nameOf(s.to, s.toName)), at })
  }

  /** Whether this pane is turned to this channel now. */
  shows(channel: string): boolean { return this.view === 'channel' && this.embedFor === channel }

  /** The quote in the box of the channel's view this pane has, with the keyboard there. False: it has no such view, or the box cannot take it (the view says why). */
  quoteHere(quote: OutsideQuote): boolean { return this.embed?.quote(quote) ?? false }

  /**
   * Where the issue's channel can take the quote without opening anything: a place in sight that already has it, else this very pane,
   * turned to the channel, its box taking the quote with the keyboard (a view still loading takes it when it draws the box). Out of sight (the menu of a row in the pad's list) this pane is no place, and the quick view is the way.
   */
  private converse(channel: string, quote: OutsideQuote): boolean | undefined {
    this.talk = undefined
    const there = this.host.channelInSight?.(channel, quote, this.api?.id ?? '')
    // It came forward: whether its box took the quote or not, the person is looking at it, and it says so.
    if (there !== undefined) return true
    if (!this.tabVisible || this.flipRoom?.id !== channel) return undefined
    this.flipTo('channel')
    if (!this.shows(channel)) return undefined
    // The box refusing it (the view says why) leaves the quick view as the way.
    return this.quoteHere(quote) ? true : undefined
  }

  /**
   * The same, for a channel the issue was just tied to: the tie and a channel made a moment ago reach this pane by events, so the quote
   * waits here for both. Nothing is on a timer: every reading of the flip looks at it (goOnTalking).
   */
  private converseSoon(channel: string, quote: OutsideQuote): boolean | undefined {
    if (!this.tabVisible || !this.host.mountChannel || this.flipRoom?.id === channel) return this.converse(channel, quote)
    this.talk = { channel, quote }
    return true
  }

  private goOnTalking(): void {
    const t = this.talk
    if (!t) return
    // Tied to another one meanwhile: there is no box for it any more.
    if (this.tied !== undefined && this.tied !== t.channel) { this.talk = undefined; return }
    if (this.flipRoom?.id !== t.channel || !this.tabVisible) return
    this.talk = undefined
    if (!this.converse(t.channel, t.quote)) this.acts?.quickView(t.channel, t.quote)
  }

  /** The sign "Discutir esse assunto" of an item, or the title's; where a finger has the ⋯ in its place (issues.css), the ⋯; folded away, the tab itself. */
  private talkAnchor(item: string | undefined): HTMLElement {
    const strip = item === undefined ? this.links : [...this.element.querySelectorAll<HTMLElement>('.is-ia')].find((s) => s.dataset.item === item)
    const sign = strip?.querySelector<HTMLElement>(item === undefined ? '[data-id="issues.discuss"]' : '[data-do="issues.discuss"]')
    // A sign with no box measures 0,0: a menu hung on it would open at the corner of the window.
    if (sign && sign.getClientRects?.().length !== 0) return sign
    return (item === undefined ? this.right.querySelector<HTMLElement>('.ab-more') : strip?.querySelector<HTMLElement>('.is-dots')) ?? this.element
  }

  // ---- the blocks, the attachments and the description's editor ---------------------------------

  /** The box of the texts whose item is gone, right under the header: made for the first one, gone with the last ("Fechar"). */
  private boxOfGone(): HTMLElement {
    if (!this.goneBox) {
      this.goneBox = make('div', 'is-left')
      this.head.after(this.goneBox)
    }
    return this.goneBox
  }

  /** The blocks under the rows and the attachments, only when the app gave the pieces (the editor, the picker). */
  private makeBlocks(): void {
    const h = this.host
    if (h.editors) {
      this.blocks = new Blocks({
        issue: this.issueId, root: this.element, doc: () => this.ref?.state().doc, client: h.client,
        reader: (onPress) => h.markdown(onPress), slot: h.editors.slot, editor: h.editors.factory,
        say: (text) => { this.paintHeadNote(text) }, visible: () => this.visible, ended: () => { this.settleForm() },
        boxOfGone: () => this.boxOfGone(),
        attachImages: (files) => this.attach?.attachImages(files) ?? Promise.resolve([]),
        changedBy: async (id) => blockTakerOf(await h.client.activity(this.issueId, { limit: ACTIVITY_PAGE }), id),
        opensBorn: () => opensBorn({ tied: this.tied, turned: this.tied !== undefined && this.shows(this.tied), beside: this.tied !== undefined && h.channelBeside?.(this.tied) === true }),
      })
    }
    if (this.blocks) this.subs.push(this.blocks.onDidFold((id, open) => { this.blockFolded(id, open) }))
    const f = h.files
    if (!f) return
    this.attach = new AttachSection({
      issue: this.issueId, client: h.client, pickFile: () => f.pickFile(), pathOf: (file) => f.pathOf(file), open: (path, how) => { f.open(path, how) }, mac: f.mac === true,
      mark: (id, name) => (id === USER ? personMark(name) : this.chip(id, name)), markKey: (id, name) => (id === USER ? '' : this.host.chipKey?.(id, name) ?? name),
      openFolder: (path) => f.openFolder(path), strips: this.strips, ...(this.blocks ? { blocks: this.blocks } : {}), onMenu: (item, at) => { this.acts?.itemMenu(item, at) }, say: (text) => { this.paintHeadNote(text) }, now: () => h.now(),
      folded: () => this.sectionShut('files'), folds: this.itemFolds,
      toggle: () => { this.foldSection('files', !this.sectionShut('files')); this.attach?.refold(); this.paintAllButton(); this.seeShown() },
    })
    // Files dragged over the tab show "Solte para anexar à issue"; dropped, they are attached.
    const untrack = trackFileDrag(this.element, 'is-dropping', (files) => { void this.attach?.take(files) })
    this.subs.push({ dispose: untrack })
  }

  // ---- the vision ----------------------------------------------------------------------------

  private makeVision(): VisionSection {
    const { client } = this.host
    // Refused or done, what the issue says now is read before the strip answers.
    const andRead = async (act: Promise<unknown>): Promise<void> => { try { await act } finally { await this.ref?.reload() } }
    return new VisionSection({
      linkify: (t) => this.host.linkify(t), strips: this.strips,
      who: (id, name) => (id === USER ? { key: '', build: () => personMark(name) } : { key: this.host.chipKey?.(id, name) ?? name, build: () => this.chip(id, name) }),
      // The answer may come before the event: what was written is read before its fields go, so the old words are never on the screen again.
      save: async (vision) => { await client.set(this.issueId, { vision }); await this.ref?.reload() },
      changedBy: async () => takerOf(await client.activity(this.issueId, { limit: ACTIVITY_PAGE })),
      seen: (at) => andRead(client.seeVisionChange(this.issueId, at)),
      restore: (at) => andRead(client.restoreVision(this.issueId, at)),
      now: () => this.host.now(),
      redraw: (run) => { this.sections?.redrawVision(run); this.settleForm() },
      visible: () => this.visible,
      alive: (id) => this.host.agents().some((a) => a.id === id && a.alive !== false),
      askDraft: (at) => { void this.askDraft(at) },
    })
  }

  // ---- the workflow --------------------------------------------------------------------------

  /** Nothing is made while the issue has no rules or deviations; the section is made the first time it has, or is wanted. */
  private paintWorkflow(doc: IssueDocument): void {
    if (!this.wf && (doc.workflow?.length ?? 0) + (doc.dev?.length ?? 0) === 0) return
    const wf = this.wf ?? this.makeWorkflow()
    wf.update(doc)
  }

  private makeWorkflow(): WorkflowSection {
    const h = this.host
    const wf = new WorkflowSection({
      linkify: (t) => h.linkify(t),
      strips: this.strips,
      onMenu: (id, at) => { this.acts?.itemMenu(id, at) },
      onRow: (row) => { this.blocks?.decorate(row) },
      who: (id, name) => ({ key: h.chipKey?.(id, name) ?? name, build: () => this.chip(id, name) }),
      bar: () => h.bar({ label: 'Ações do workflow', entries: () => this.wfActs?.sectionRows() ?? [], openMenu: (x, y, opener, rows) => { h.menu(x, y, rows ?? this.wfActs?.sectionRows() ?? [], opener) } }),
      now: () => h.now(),
      folded: () => this.sectionShut('workflow'), folds: this.itemFolds, ...(this.blocks ? { blocks: this.blocks } : {}),
      toggle: () => { this.foldSection('workflow', !this.sectionShut('workflow')); this.wf?.refold(); this.paintAllButton() },
      ended: () => { this.sections?.side(); this.paintAllButton(); this.settleForm() },
      save: (text) => this.wfActs!.write(text),
      changedBy: async () => wfTakerOf(await h.client.activity(this.issueId, { limit: ACTIVITY_PAGE })),
      say: (text) => { this.paintHeadNote(text) },
      openModel: (id) => { h.workflows?.open(id) },
    })
    this.wf = wf
    return wf
  }

  /** The field for the rules: the section is made if it is not there yet, and opened if it was folded. */
  private writeWorkflow(): void {
    const doc = this.drawn ?? this.ref?.state().doc
    if (!doc || this.disposed) return
    if (this.sectionShut('workflow')) this.foldSection('workflow', false)
    const wf = this.wf ?? this.makeWorkflow()
    wf.update(doc)
    // In its place before the field takes the focus; the column is looked at again once it shows.
    this.sections?.side()
    wf.write()
    this.sections?.side()
    this.paintAllButton()
  }

  /** Files of this machine by path (what the picker answers): the tests use it as the person's pick. */
  /** "Abrir a pasta da issue": the window of `issue.md` and the attachments (one at a time; a file chosen does what a click on its name does). */
  private openFolderWindow(): void {
    const f = this.host.files
    const doc = this.ref?.state().doc
    const attach = this.attach
    if (!f || !doc || !attach || this.folderWin?.isOpen) return
    this.folderWin = openIssueFolder({
      freeze: () => this.host.freeze?.() ?? { dispose: () => {} },
      mark: (id, name) => (id === USER ? personMark(name) : this.chip(id, name)),
      now: () => this.host.now(), mac: f.mac === true,
      backToIssue: () => { this.element.focus({ preventScroll: true }) },
      openFile: (name) => { void attach.open(name, 'peek') },
      openFolder: () => { void attach.folder() },
    }, doc.summary.title, doc.attachments, () => { this.folderWin = undefined })
  }

  attachPaths(paths: readonly string[]): Promise<void> { return this.attach?.attachPaths(paths) ?? Promise.resolve() }

  /** The description in the editor: it takes the one live editor of the window, and saves as the blocks do. */
  private editDescription(): void {
    const h = this.host
    const reader = this.reader
    const doc = this.drawn
    if (!h.editors || !reader || !doc || (this.descEdit && !this.descEdit.done)) return
    const box = make('div', 'is-desc-ed')
    this.desc.append(box)
    reader.element.hidden = true
    this.descSeen = descriptionOf(doc)
    this.descMine = undefined
    this.descEdit = new Edit({
      key: editorKey(this.issueId, DESCRIPTION_KEY), slot: h.editors.slot, factory: h.editors.factory, container: box, host: this.desc, text: this.descSeen,
      save: async (text) => { this.descMine = (await h.client.setDescription(this.issueId, text)).summary.updated },
      say: (text) => { this.paintHeadNote(text) },
      paste: (files) => this.attach?.attachImages(files) ?? Promise.resolve([]),
      what: 'description',
      changedBy: async () => descTakerOf(await h.client.activity(this.issueId, { limit: ACTIVITY_PAGE })),
      onEnd: () => {
        this.descEdit = undefined
        box.remove()
        reader.element.hidden = false
        this.descShown = undefined
        if (this.drawn) this.paintDescription(this.drawn)
        this.settleForm()
      },
    })
  }

  /**
   * The description the issue has now, while she writes it: a new text that her own save did not leave (its stamp) goes to the editor,
   * which decides whether somebody else changed it. Her save on its way is waited for first: its answer says which stamp is hers.
   */
  private checkDescription(): void {
    const e = this.descEdit
    const doc = this.ref?.state().doc
    if (!e || e.done || !doc || this.disposed) return
    const now = descriptionOf(doc)
    if (now === this.descSeen) return
    if (e.busy) {
      if (!this.descWait) { this.descWait = true; void e.idle().then(() => { this.descWait = false; this.checkDescription() }) }
      return
    }
    this.descSeen = now
    if (doc.summary.updated === this.descMine) return
    e.arrived(now)
  }

  /** The blocks of the tab (for the tests and the shell). */
  blockState(): ReturnType<Blocks['snapshot']> | undefined { return this.blocks?.snapshot() }

  /** Writes the block of an item as the person's menu does (the gesture's own door, used by the tests). */
  writeBlock(id: string): void { this.blocks?.write(id) }
  toggleBlock(id: string): void { this.blocks?.toggle(id) }

  // ---- the description ---------------------------------------------------------------------

  private openDescription(): void {
    if (this.descOpen) return
    this.descOpen = true
    this.memory.set(descKey(this.issueId, this.view === 'channel'), true)
    this.sign.hidden = false
    this.paintSign()
    this.desc.hidden = false
    this.paintOver()
  }

  private descWord(): string { return this.descOpen ? 'Recolher a descrição' : 'Abrir a descrição' }

  private paintSign(): void {
    const word = this.descWord()
    this.sign.title = word
    this.sign.setAttribute('aria-label', word)
    this.sign.setAttribute('aria-expanded', String(this.descOpen))
  }

  private toggleDescription(): void {
    this.descOpen = !this.descOpen
    this.memory.set(descKey(this.issueId, this.view === 'channel'), this.descOpen)
    this.paintSign()
    this.desc.hidden = !this.descOpen
    this.paintOver()
    const doc = this.view === 'channel' ? this.ref?.state().doc : this.drawn
    if (this.descOpen && doc) this.paintDescription(doc)
  }

  /** Over the channel, the box on top of the speeches is there only while the table or the description is open. */
  private paintOver(): void {
    this.overBox.hidden = this.view === 'channel' && !this.descOpen && !(this.propBar?.open ?? false)
  }

  /** Esc over the channel closes the table and the description on top of the speeches; a field that took the key first keeps it. */
  private onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || !this.somethingOver()) return
    if ((e.target as HTMLElement | null)?.closest?.('.is-desc-ed')) return
    e.preventDefault()
    this.closeOver()
  }

  /**
   * Esc pressed inside the channel, before the channel sees it: while the table or the description is over the speeches it closes them
   * and goes no further; the next one is the channel's. What is open above them keeps its Esc: the composer's list (its field points
   * at the active row only while the list is open) and a dialog or menu of the channel that has the focus.
   */
  private onChannelKey(e: KeyboardEvent, channel: HTMLElement): void {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
    const held = e.repeat && this.escTook
    this.escTook = held
    if (!held) {
      if (!this.somethingOver()) return
      const at = e.target as HTMLElement
      const above = at.closest('[role="dialog"], [role="menu"]')
      if (at.hasAttribute('aria-activedescendant') || (above && channel.contains(above))) return
      this.escTook = true
      this.closeOver()
    }
    e.preventDefault()
    e.stopPropagation()
  }

  private somethingOver(): boolean { return !this.disposed && this.view === 'channel' && (this.descOpen || (this.propBar?.open ?? false)) }

  private closeOver(): void {
    const inside = this.overBox.contains(document.activeElement)
    if (this.descOpen) this.toggleDescription()
    if (this.propBar?.open) { this.propBar.setOpen(false); this.memory.set(propKey(this.issueId, true), false) }
    this.paintOver()
    if (inside) this.embed?.focus()
  }

  /** Asks for the reading piece; a failure says its cause in the description's place and lets the next opening try again. */
  private async loadReader(): Promise<void> {
    try {
      const r = await this.host.markdown(() => { this.editDescription() })
      if (this.disposed) { r.dispose(); return }
      this.reader = r
      this.desc.append(r.element)
      if (this.drawn) this.paintDescription(this.drawn)
    } catch (e) {
      this.readerAsked = false
      if (this.disposed) return
      const cause = e instanceof Error && e.message ? e.message : String(e)
      this.descNote?.remove()
      this.descNote = make('p', 'is-miss', `Não consegui abrir o leitor de markdown da descrição: ${cause}. Feche e abra a descrição para tentar de novo; se persistir, recarregue o tether.`)
      this.descNote.setAttribute('role', 'status')
      this.desc.append(this.descNote)
    }
  }

  // ---- the issue's own acts ----------------------------------------------------------------

  /** The header's line for what the issue's own acts said (a refusal); undefined takes it away. */
  private paintHeadNote(text: string | undefined): void {
    if (this.disposed) return
    if (this.host.unseen) { if (text) this.host.say(text); return }
    if (text === undefined) { this.anote.hidden = true; this.anote.replaceChildren(); return }
    const x = make('button', 'is-ne-x', '×')
    x.type = 'button'
    x.dataset.anoteX = '1'
    x.title = 'Dispensar o aviso'
    x.setAttribute('aria-label', 'Dispensar o aviso')
    this.anote.replaceChildren(make('span', 'is-ne-t', text), x)
    this.anote.hidden = false
  }

  /** The look of what is running: the ⋯ and the strip's button say so and take no second click. */
  private paintBusy(): void {
    if (this.disposed) return
    const b = this.strip.querySelector('button') as HTMLButtonElement | null
    if (b) b.disabled = this.acts?.running(b.dataset.resume ? 'pause' : 'reopen') ?? false
    const any = ['rename', 'owner', 'to', 'tags', 'channel', 'close', 'reopen'].some((n) => this.acts?.running(n))
    this.bar?.element.setAttribute('aria-busy', String(any))
  }

  /** The strip of an issue that is closed or rests: its words and the button that brings it back; built only then. */
  private paintStrip(strip: StripView | undefined): void {
    const sig = strip ? JSON.stringify(strip) : ''
    if (sig === this.stripSig) return
    this.stripSig = sig
    this.strip.hidden = strip === undefined
    if (!strip) { this.strip.replaceChildren(); return }
    const b = make('button', 'is-ac', strip.act.label)
    b.type = 'button'
    b.dataset[strip.act.id] = '1'
    const text = make('p', 'is-strip-t', strip.text)
    if (strip.more) text.append(' ', make('span', 'is-strip-m', strip.more))
    this.strip.replaceChildren(icon(strip.icon), text, b)
    this.paintBusy()
  }

  // ---- the activity (read only) --------------------------------------------------------------

  private toggleActivity(open: boolean): void {
    this.activityOpen = open
    this.actv.hidden = !open
    if (!open) { this.actv.replaceChildren(); return }
    void this.loadActivity(undefined, [])
  }

  /** One page of the activity, newest first; "Mais antigas" asks the next one. Built only while the person has it open. */
  private async loadActivity(before: number | undefined, shown: ActivityLine[]): Promise<void> {
    const run = ++this.activityRun
    const head = (): HTMLElement => {
      const x = make('button', 'is-ne-x', '×')
      x.type = 'button'
      x.dataset.activity = 'close'
      x.setAttribute('aria-label', 'Fechar a atividade')
      x.title = 'Fechar a atividade'
      const h = make('div', 'is-av-h', 'Atividade')
      h.append(x)
      return h
    }
    if (shown.length === 0) this.actv.replaceChildren(head(), make('p', 'is-miss', 'Lendo a atividade…'))
    let page: ActivityLine[]
    try {
      page = await this.host.client.activity(this.issueId, { limit: ACTIVITY_PAGE, ...(before !== undefined ? { before } : {}) })
    } catch (e) {
      if (this.disposed || run !== this.activityRun || !this.activityOpen) return
      const retry = make('button', 'is-ac', 'Tentar de novo')
      retry.type = 'button'
      retry.dataset.activity = 'retry'
      this.actv.replaceChildren(head(), make('p', 'is-miss', e instanceof Error ? e.message : String(e)), retry)
      return
    }
    if (this.disposed || run !== this.activityRun || !this.activityOpen) return
    const all = [...shown, ...page]
    const now = this.host.now()
    const lines = all.map((l) => {
      const row = make('div', 'is-al')
      const by = make('b', 'is-al-b', nameOf(l.by, l.byName))
      if (l.by && this.host.agentLinks) linkAgent(by, l.by, nameOf(l.by, l.byName), this.host.agentLinks)
      row.append(make('time', 'is-al-w', whenText(l.at, now)), by, make('span', 'is-al-t', l.text))
      return row
    })
    const out: HTMLElement[] = [head(), ...(lines.length > 0 ? lines : [make('p', 'is-miss', 'Nada foi feito nesta issue ainda.')])]
    if (page.length === ACTIVITY_PAGE) {
      const more = make('button', 'is-ac', 'Mais antigas')
      more.type = 'button'
      more.dataset.activity = 'more'
      more.dataset.before = String(all[all.length - 1]!.n)
      out.push(more)
    }
    this.actv.replaceChildren(...out)
    this.shownActivity = all
  }

  private onActivityClick(b: HTMLElement): void {
    if (b.dataset.activity === 'close') this.toggleActivity(false)
    else if (b.dataset.activity === 'retry') void this.loadActivity(undefined, [])
    else if (b.dataset.activity === 'more') void this.loadActivity(Number(b.dataset.before), this.shownActivity)
  }

  /** The text is given to the reader only while the person has it open: closed, a new body is only noted. */
  private paintDescription(doc: IssueDocument): void {
    if (!this.descOpen) { this.descShown = undefined; return }
    if (!this.reader) {
      if (this.readerAsked) return
      this.readerAsked = true
      this.descNote?.remove()
      this.descNote = undefined
      void this.loadReader()
      return
    }
    const text = descriptionOf(doc)
    if (this.descShown !== text) { this.descShown = text; this.reader.set(text) }
  }

  // ---- the line under the title ---------------------------------------------------------------

  /** "impedida" and whose turn it is: the person's leads to what waits for her, the awaited issue's number to that issue. */
  private turnEls(t: TurnView): HTMLElement[] {
    const state = make('span', 'is-pr is-state is-imp', STAGE_NAME.impeded)
    state.dataset.stage = 'impeded'
    if (t.icon === 'you') {
      const b = make('button', 'is-part is-wy is-turn', t.words)
      b.type = 'button'
      b.dataset.mine = t.silent ? 'hold' : '1'
      b.title = `${t.tip}\nClique: ir até lá`
      return [state, b]
    }
    const e = make('span', 'is-part is-turn')
    e.dataset.turn = t.icon
    e.title = t.tip
    const words = make('span', 'is-tx', t.words)
    if (t.issue && this.host.openIssue) {
      const no = issueNo(t.issue.number)
      words.textContent = t.words.slice(0, -no.length)
      const go = make('button', 'is-go', no)
      go.type = 'button'
      go.dataset.turnIssue = t.issue.id
      go.title = `Abrir a ${no}`
      go.setAttribute('aria-label', `abrir a issue ${t.issue.number}`)
      words.append(go)
    }
    e.append(TURN_MARK[t.icon](), words)
    return [state, e]
  }

  /** One part of the line: "com você" (a button that goes to what waits), what the owner does, who checks, or the closing. */
  private partEl(p: HeaderPart): HTMLElement {
    switch (p.kind) {
      case 'with-you': {
        const b = make('button', 'is-part is-wy')
        b.type = 'button'
        b.dataset.mine = '1'
        b.title = `${p.text[0]!.toUpperCase()}${p.text.slice(1)}. Clique: ir até lá`
        // The long words on a wide tab, the count on a narrow one and in the pad (issues.css picks one).
        b.append(make('span', 'is-wide', p.text), make('span', 'is-short', `com você: ${p.count}`))
        return b
      }
      case 'doing': {
        const e = make('span', 'is-part is-doing')
        e.title = p.title
        if (p.whoId) { const c = this.chip(p.whoId, p.who); c.classList.add('is-tight'); e.append(c) }
        const tx = make('span', 'is-tx')
        tx.append(make('span', 'is-wide', 'faz: '), p.text)
        // Beside the text, not in it: the ellipsis never takes the "+N".
        e.append(tx, ...(p.more > 0 ? [make('span', 'is-dim is-mr', `+${p.more}`)] : []))
        return e
      }
      case 'checking': {
        const e = make('span', 'is-part is-checking')
        e.title = p.text
        e.append(this.chip(p.whoId, p.who), make('span', 'is-tx', p.text.slice(p.who.length).trim()))
        return e
      }
      case 'idle': return make('span', 'is-part is-dim', p.text)
      case 'paused': return make('span', 'is-part is-dim', p.text)
      case 'closed': {
        const e = make('span', 'is-part is-dim is-closed')
        e.append(icon('check-circle'), make('span', 'is-tx', closedLead(p.who)), ...(p.whoId !== undefined ? [this.chip(p.whoId, p.who ?? p.whoId)] : []), make('span', 'is-wide', p.aval))
        return e
      }
    }
  }

  /** The identity badge the app draws for an agent (the host's), or the name alone. */
  private chip(id: string, name: string): HTMLElement {
    this.badged.add(id)
    const c = this.host.chip?.(id, name)
    if (c) return c
    return agentMark(id, name)
  }

  private identity(id: string, name: string): HTMLElement {
    this.badged.add(id)
    return this.host.identity?.(id, name) ?? this.chip(id, name)
  }

  /** "com você": the issue's view at the first thing that waits for the person, opened and flashed; `hold`: at what impedes the issue, whose owner does not answer. */
  private toMine(hold: boolean): void {
    if (this.view === 'channel') this.flipTo('issue')
    if (hold) { this.sections?.revealSection('hold'); return }
    const doc = this.ref?.state().doc
    const id = doc && firstWaiting(doc)
    if (id !== undefined) this.reveal(id)
  }

  /** The state goes to the plan, the workflow's count to its rules: the issue's view at that section, opened. */
  private goSection(section: 'plan' | 'workflow'): void {
    if (this.view === 'channel') this.flipTo('issue')
    if (section === 'plan') { this.sections?.revealSection('plan'); return }
    if (!this.wf) return
    if (this.sectionShut('workflow')) { this.foldSection('workflow', false); this.wf.refold(); this.paintAllButton() }
    this.wf.reveal()
  }
}
