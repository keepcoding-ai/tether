// What the channel's view (channel-pane.ts) asks of where it runs. The view is DOM over this host and nothing else: it knows
// neither the app's `TetherUi` nor the dockview. Two hosts exist: the app's (local-panes.ts, which wraps `TetherUi`, the
// extension's ipc and the marks) and the remote web client's (remote/web/src/host.ts: the same view over the relay, reading
// only). The names of the members follow the app's own (`ui.links.follow`, `ui.panes.peek`...), so the app's host is a
// pass-through and the view behaves as it always did.
import type { ContextMenuEntry, ContextMenuRow, ContextMenuSurface, PaneEmblem } from '../../../app/renderer/ext-api.ts'
import type { DialogAnswer, DialogSpec } from '../../../app/shared/dialog.ts'
import type { LinkTarget } from '../../../app/shared/links.ts'
import type { LinkElementOptions } from '../../../app/renderer/link-element.ts'
import type { LinkHow } from '../../../app/renderer/link-gesture-rules.ts'
import type { ExtRequestOptions, OfflineRetry } from '../../../app/renderer/door/ext-requests.ts'
export type { OfflineRetry }
import type { ChannelSummary } from '../daemon/requests.ts'
import type { FileLook, FileView } from '../ipc.ts'
import type { ChannelMarks, PollOwed } from '../mark-board.ts'
import type { Ask } from '../rules.ts'
import type { AttachDeps } from './attach-box.ts'
import type { ChannelStrip } from './embed.ts'
import type { NotifyLevel } from './notify-rules.ts'
import type { ViewerTexts } from './viewer.ts'
import type { BroadcastAgent } from './broadcast-rules.ts'
import type { UserCards } from './user-card.ts'
import type { PairAnswer, PairCard, PairControls, PairKeys, PairPlaces } from './pair.ts'

export interface HostDisposable { dispose(): void }

/** How a followed link opens (the app's LinkOrigin, the part the view uses). */
/**
 * `navigation`: the view's own control, not a link in a speech (the app keeps today's placement, never the default desk).
 * `how`: the way the gesture asked for (link-gesture-rules.ts); `over`: the pane area a quick view docks on.
 */
export interface FollowOptions { side?: boolean; peek?: boolean; navigation?: boolean; how?: LinkHow; over?: HTMLElement }

/** The marks of the channels, the part the view reads and tells (marks.ts `Marks` satisfies it). */
export interface ChannelHostMarks {
  of(channelId: string): ChannelMarks
  asksOf(channelId: string): Ask[]
  owedOf(channelId: string): PollOwed[]
  /** The view shows the end of the conversation to the person: up to `seq` is seen. */
  viewed(channelId: string, seq: number): void
  /** The view has the speech an ask is on in view: it asks no more. */
  attended(channelId: string, seq: number): void
  /** The view is on screen and reads its newest page (marks.ts `opened`). Absent: the marks come by another road. */
  opened?(channelId: string): void
  /** A channel's view appeared or went. */
  paneChanged(channelId: string): void
  onDidChange(listener: () => void): HostDisposable
}

/** The files of the speeches and of the speaking box (the app's main process looks at the disk; the remote has none). */
export interface ChannelHostFiles extends AttachDeps {
  look(paths: string[]): Promise<FileLook[]>
  view(path: string): Promise<FileView>
  /** The image viewer in the host's words (the remote's "open" downloads, and it has no file menu). Absent: the app's. */
  readonly viewer?: ViewerTexts
}

/** The key table, the part the view reads (the label of the key a command is bound to). */
export interface HostKeyTable {
  bindingsOf(command: string): readonly unknown[]
  hint(command: string): string
}

/** The strips of other extensions in the header (embed.ts): the app's host only; a remote host draws none. */
export interface ChannelHostStrips {
  /** `within`: the record whose own tab the view is in (embed.ts `EmbedOptions`), left out of the strip. */
  of(channelId: string, within?: string): ChannelStrip | undefined
  /** Told when this channel's strip may have changed. */
  onDidChange(channelId: string, listener: () => void): HostDisposable
}

/** The bits other extensions draw inside speeches (the core's `ui.links.provideBits`, app/renderer/link-bits.ts): the app's host only; a remote host draws none. */
export interface ChannelHostBits {
  find(text: string): ReadonlyArray<{ start: number; end: number }>
  draw(token: string, slot: HTMLElement): boolean
}

/** The broadcast's screen (P8b), what only the app has: the agents' desks and states. */
export interface ChannelHostBroadcast {
  /** Every agent with its desk and state: one walk over the tree per call (a gesture, a paint), never per row. */
  agents(): BroadcastAgent[]
  /** An agent, its desk or its state changed: whom the target reaches may have changed. */
  onDidChange(listener: () => void): HostDisposable
}

/**
 * What a conversation has (the channel's, when absent: everything on). A host that is a narrower conversation (the Direto, a
 * conversation of two: pair-host.ts) turns off what it does not have, and the view leaves it out; the view never knows why.
 */
export interface ChatShape {
  /** The "para …" of a speech and the box's row of recipients: a conversation of two has no addressee to choose or to say. */
  addressing?: boolean
  /** The "#" before the name in the header (and the tab): off, the name alone. */
  channelMark?: boolean
  /** The members' column, count, fold, "@" list and "para" row. Off: the other one is still known (name, colour, "pensando"). */
  members?: boolean
  polls?: boolean
  pins?: boolean
  reactions?: boolean
  /** The avatars of "leu até aqui". */
  readers?: boolean
  /** "#" in the box and "Copiar link" of a speech (a speech with no address of its own). */
  channelRefs?: boolean
  /** "Responder" quotes the speech in the text itself (`say` carries `quote`, the words), never as a `reply` of the record. */
  quoteAsText?: boolean
  /**
   * The lines' `seq` are dense (1, 2, 3…): a line that skips one is a hole and the newest page is read again. Off (sparse keys): no
   * hole is possible, a line with a `seq` already held replaces it in place (it grew), and the older page starts at the first held.
   */
  denseSeq?: boolean
  /** A member that speaks is no longer waited for in this turn. Off: lines arrive mid-turn (activity), the host's busy alone says it. */
  waitEndsOnLine?: boolean
  /**
   * The most lines the view holds while it reads the end: past it the oldest go (a step at a time) and the older pages bring them
   * back. Reading above, it grows with what the person asks. Absent: no bound.
   */
  holdMax?: number
}

/** A conversation's own words where a channel's would be wrong (the Direto's): each one absent, the channel's own. */
export interface ChatWords {
  /** While the first page is read (a channel: "Lendo o canal…"). */
  loading?: string
  /** Above the first speech once the conversation's start is held (a channel: nothing). */
  start?: string
  /** Nothing said yet, in one line (a channel: "Ninguém falou ainda" and a line of help). */
  empty?: string
  /** The first page could not be read (a channel: "Não consegui ler o canal: …"). */
  failed?: (message: string) => string
  /** Each speech's tooltip, from its time (ISO): the date and time in full (a channel: the hour, on a continued speech only). */
  when?: (at: string) => string
}

/** A card the other side of a conversation of two raises (a permission, a question), answered by one of its options. */
export type PairCardView = PairCard

/** What only a conversation of two has, by its channel id (pair-host.ts): drawn by the view where a channel has nothing. */
export interface ChannelHostPair {
  /** The card waiting for the person now (drawn between the conversation and the box). */
  card(channelId: string): PairCardView | undefined
  /** Answers the card `id`, the one the person saw; the refusal in words, or undefined when it went. */
  answer(channelId: string, choice: string, id: string): Promise<string | undefined>
  /** Types a key or a short text for the card `id` (one with a `view`). Absent, or undefined for it: the view is only shown. */
  keys?(channelId: string): ((input: PairKeys, id: string) => Promise<string | undefined>) | undefined
  /** Answers every question of the card's `ask` at once; undefined: the card is drawn as the screen has it. */
  reply?(channelId: string): ((answers: PairAnswer[], askId: string) => Promise<string | undefined>) | undefined
  /** The person would rather talk about the questions than answer them. Absent, or undefined: not offered. */
  talk?(channelId: string): ((askId: string) => Promise<string | undefined>) | undefined
  /** The other one's own commands, for the "/" list. Absent, or none: no list. */
  commands?(channelId: string): ReadonlyArray<{ name: string; hint: string }>
  /** What the owner of the conversation draws around it. */
  places?(channelId: string): PairPlaces | undefined
  /** Whether the agent `id` is the other one of a conversation and has no pane (PairSource.other `apart`). */
  apart?(id: string): boolean
  /** A way out of the conversation (a button of the header, and of the degraded state). */
  back(channelId: string): { label: string; run(): void } | undefined
  /** The words of a conversation that cannot be read here (the box is off), or undefined. */
  degraded(channelId: string): string | undefined
  /** The card or the degraded state of a channel changed. */
  onDidChange(listener: (channelId: string) => void): HostDisposable
  /** The other one's settings by the box (model, effort, mode). Absent, or undefined for it: no strip. */
  controls?(channelId: string): PairControls | undefined
}

export interface ChannelHost {
  /** What the conversation has (ChatShape). Absent: a channel, everything on. */
  readonly shape?: ChatShape
  /** A conversation's own words (ChatWords), by its channel id. Absent, or undefined for it: a channel's. */
  words?(channelId: string): ChatWords | undefined
  /**
   * Who the users are: the type and the id beside each name, the person's own among them, and their cards. Absent (a
   * conversation of two): the names alone.
   */
  readonly users?: UserCards
  /** What only a conversation of two has (the card, the way back, the degraded state). Absent: none. */
  readonly pair?: ChannelHostPair
  /** The broadcast's screen (P8b). Absent (the remote): a broadcast is read only there. */
  broadcast?: ChannelHostBroadcast
  /** Bits of other extensions inside speeches' text and links. Absent: the text and links as they are. */
  bits?: ChannelHostBits
  /** The strip of another extension in the header (embed.ts `provideStrip`). Absent: no strip. */
  strip?: ChannelHostStrips
  /**
   * The delayed send of the person's box (send-delay.ts), in ms; 0 is off. Read at each send. Absent (a remote host): the box
   * sends at once, as always.
   */
  sendDelay?(): number
  /**
   * The view only reads (the remote, while it has no speaking): no speaking box (a calm line says where to answer), no
   * reaction, vote, menu or gesture on a member, and nothing is told as seen.
   */
  readonly readOnly?: boolean
  /**
   * The view converses and manages nothing (the remote of a device that may speak): the speaking box (no files), reactions,
   * votes, opening a poll and "seen" are on; joining, muting, taking out, closing or reopening the channel, closing a poll
   * early, the channel's menu and the menus of a member are away, and an agent's identity only peeks. Ignored with `readOnly`.
   */
  readonly talkOnly?: boolean
  /**
   * With `talkOnly`: the view also attaches files, by the host's own `files` (the remote's picker and uploads, within the
   * `limits` its `files` gives). Absent: a view that only converses has no clip.
   */
  readonly attachTalk?: boolean
  /**
   * With `talkOnly`: the view also manages the channel from afar, by `run` (the commands' ids and arguments), `ask` and
   * `request('poll-close')`: calling, muting and giving the voice back, taking out, reopening, closing a poll early, the
   * channel's menu and the menus of a member, and closing the channel while `close` says so. What goes to a tab stays away
   * (an agent's identity still peeks; no "Ir até a guia", emblem, link, "Abrir como guia"). Read at every paint: undefined, the
   * view only converses. Ignored without `talkOnly` (the app manages it all).
   */
  manageAfar?(): { close: boolean } | undefined
  /** A passing notice (the core's `ui.toast`). Absent in the remote, which has no such surface: the notice is silent there. */
  toast?(spec: { text: string; ms?: number; action?: { label: string; run(): void } }): void
  /** A request to the channels' daemon half (`history`, `members`, `say`...). */
  request<T>(name: string, args?: Record<string, unknown>, opts?: ExtRequestOptions): Promise<T>
  /**
   * The core's retry while tetherd is away (`TetherUi.daemon.retrier`): the view's first read may come before tetherd answers
   * (the app starting) and is tried again by itself. Absent (the remote): a failed read waits for the person's "Tentar de novo".
   */
  retrier?(again: () => void): OfflineRetry
  /** The daemon half's events (`line`, `channel`, `reaction`, `poll`). */
  onEvent<T>(name: string, listener: (ev: T) => void): HostDisposable
  readonly marks: ChannelHostMarks
  /** The channels known, open and closed. */
  channels(): readonly ChannelSummary[]
  /**
   * Puts the person's star on a channel (`on`) or takes it off; the list `channels()` is read again before it answers. Idempotent.
   * A refusal comes in plain words, ready to show. Optional: a host without it (a device that may not) has no star row in the menu.
   */
  /** The desktop notification level of a channel, kept in this window (notify-rules.ts). Optional: a host that cannot notify has no rows for it. */
  notify?: { get(channelId: string): NotifyLevel; set(channelId: string, level: NotifyLevel): void }
  star?(channelId: string, on: boolean): Promise<{ ok: true } | { refusal: string }>
  /** An agent by its slot id: its engine, and whether a pane shows it (`placed: false`: its identity peeks instead of going to a tab). */
  agent(id: string): { kind: string; placed?: boolean } | undefined
  /**
   * Whether the agent's pane is mid-turn (the tether's own state: the agent sends nothing), and a change of that for any agent,
   * told once per burst. Optional: a host that cannot know (the remote) has no "pensando" line.
   */
  readonly busy?: { is(id: string): boolean; onDidChange(listener: () => void): HostDisposable; /** What it does, when the host knows it. */ words?(id: string): string | undefined }
  /**
   * The view may stop the turns of the members at work in this channel (the stops of the "pensando" strip, Esc with the
   * box empty, a member's "Interromper"), by `request('interrupt', { channel, agent? })`. Absent or false: none of the three.
   */
  interrupts?(channelId: string): boolean
  /** The emblem the person put on the agent's tab. */
  personEmblem(id: string): PaneEmblem | undefined
  /** An emblem changed (undefined: the library did). */
  onDidChangeEmblems(listener: (paneId: string | undefined) => void): HostDisposable
  /** The person's name in the channels (the setting `moderatorName`; undefined: the default). */
  moderatorName(): string | undefined
  readonly files: ChannelHostFiles
  /** Follows a link the way the app does. */
  follow(target: LinkTarget, opts?: FollowOptions): void
  /** Whether an absolute path written in a speech exists (its real path, or null). Absent where there is no disk (the web): the path stays text. */
  resolvePath?(candidate: string): Promise<{ path: string; isDirectory: boolean } | null>
  /** The right-click menu of a link at page coordinates. */
  linkMenu(x: number, y: number, target: LinkTarget): void
  /**
   * The app's link element (`ui.links.element`): every gesture of a link, the common opener and menu. Absent where the app is
   * not (the remote web client): the view then draws its own anchor, with `follow` and `linkMenu`.
   */
  linkElement?(target: LinkTarget, opts: LinkElementOptions): HTMLAnchorElement
  /**
   * A floating context menu at page coordinates. `opener` is the button that opened it (it gets the focus back); `surface` is the
   * menu's own surface in the app's menu system (its marks, its strip of pins, submenus): a host with none (the remote web client's
   * flat menu) ignores both and draws the rows in the line.
   */
  menu(x: number, y: number, entries: ContextMenuEntry[], opener?: HTMLElement, surface?: ContextMenuSurface): void
  /**
   * The app's action bar (app/renderer/action-bar.ts) for a surface of the view's own: the strip of pins of a menu taken to a
   * header, with the "⋯" that opens the same menu. Absent where the app is not (the remote web client has no hover bar): the
   * view then draws none, and its menu is flat.
   */
  actionBar?(o: HostBarOptions): HostBar
  ask(spec: DialogSpec): Promise<DialogAnswer>
  /** Runs a command of the app by its id. */
  run(command: string, args?: unknown): Promise<unknown>
  /** The quick view of a pane. */
  peek(paneId: string): void
  copyLink(paneId: string): void
  /**
   * The "Identidade" rows of an agent (Renomear…, Emblema…, Cor…), the core's own (`ui.panes.identityMenu`), opening their popovers at
   * (x, y). Absent where the app is not (the remote web client): the menu then has no identity rows.
   */
  identityMenu?(paneId: string, at: { x: number; y: number }): ContextMenuEntry[]
  movePane(paneId: string): void
  closePane(paneId: string): void
  /** The menu of the channel's tab (a view that is a tab of the app). */
  tabMenu(paneId: string, x: number, y: number, opener?: HTMLElement): void
  /** The rows of the channel's tab menu (`ui.panes.tabMenuEntries`): the tab's bar and its "⋯" list them. Absent where the app is not. */
  tabRows?(paneId: string): ContextMenuEntry[]
  writeClipboard(text: string): void
  keyTable(): HostKeyTable
}

/**
 * Where a channel's view lives: a tab (`pane`: its title is the tab's) or embedded in another surface (`embed`: no tab title
 * to set, its menu has no "Fechar painel", "Mover" nor the pane's link).
 */
export interface ChannelFrame {
  readonly kind: 'pane' | 'embed'
  /** The pane id the core knows the channel by (`channel:<id>`), for both kinds. */
  readonly id: string
  title(): string | undefined
  setTitle(title: string): void
  showMenu(x: number, y: number, opener?: HTMLElement): void
}

/** What the view asks of a bar of the host (the app's `createActionBar`, in the words the view needs). */
export interface HostBarOptions {
  /** The surface the person's marks are kept under, and the plain name the quick-actions screen lists it by. */
  surface: { id: string; label: string }
  /** The aria-label of the toolbar, and the title of its "⋯". */
  label: string
  moreLabel: string
  /** Extra class of the bar's "⋯" (the member row keeps `ch-mmore`, the stop its focus returns to). */
  moreClass?: string
  /** The menu's rows (the bar shows their pins); read again on every `refresh()`. */
  entries(): ContextMenuEntry[]
  /** The guide's tab menu, when the bar is the tab's bar (ActionBarOptions.tabRows): its rows come after `entries`, and the "⋯" opens them. */
  tabRows?(): readonly ContextMenuEntry[]
  /** Opens a menu under `opener`: the whole menu (the "⋯"), or the `rows` of a pinned group. */
  openMenu(x: number, y: number, opener: HTMLElement, rows?: ContextMenuRow[]): void
  /** The bar was drawn again (its buttons are new). */
  onRefresh?(): void
  /** The menu button the view already has (the box's "+"): the bar builds no "⋯" and leaves it where it is, with its own handlers. */
  moreButton?: HTMLElement
  /** The `data-action` of a pin, by its row id (the hook the view's styles and tests know it by). */
  actions?: Readonly<Record<string, string>>
}

export interface HostBar {
  readonly element: HTMLElement
  /** The rows changed: draws the bar again from `entries()`. */
  refresh(): void
  dispose(): void
}

/** The tab the view is the content of, as much as the view uses of it (dockview's panel api satisfies it). */
export interface ChannelTabApi {
  readonly id: string
  readonly title: string | undefined
  setTitle(title: string): void
}
