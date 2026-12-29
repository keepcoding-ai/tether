// The channel's pane (slice U1a, reading only): the conversation, the members with the state of each, the header. One channel,
// one pane (`channel:<channelId>`, P3). It asks the daemon half (`history`, `members`) and hears `line` and `channel` (N1); what it
// shows is decided by view-model.ts, this file only paints and keeps the place.
//   - A new line never activates the pane, never switches the desk, never steals focus: the pane repaints itself where it is.
//     If the person reads above the end the view does not move (a bar says how many came); at the end it follows.
//   - Moving the pane to another desk rebuilds it; the place (lines held, scroll, "reading the end") is kept per channel in memory,
//     up to KEPT_MAX channels, and the newest page is asked again to fill the end.
//   - The speaking box (composer.ts, U1b) sits in `.ch-composer-slot`; a closed channel has none. Orange is the U3's.
//   - The view asks everything of a `ChannelHost` (host.ts) and of nothing else: the app's host and its tab are
//     local-panes.ts, the remote web client has its own.
import type { ContextMenuEntry, ContextMenuRow } from '../../../app/renderer/ext-api.ts'
import type { PaneWork, PendingItem } from '../../../app/renderer/pane-work.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { ChannelFrame, ChannelHost, ChannelTabApi, ChatShape, ChatWords, HostBar, HostBarOptions, HostDisposable, OfflineRetry } from './host.ts'
import { BATCH_ICON, PICK_TIP, batchActions, idleBatchActions, clickGesture, doneText, keyGesture, zoneOf, failureText, removeBatchDialog, selectedLabel, undoPlan, type BatchAct, type BatchFailure, type BatchMember } from './batch-rules.ts'
import { rowBarEntries, rowById } from '../../../app/renderer/row-bar-rules.ts'
import { isAfar, personIsHere } from '../../../app/renderer/afar.ts'
import { inSight, whenSeen } from '../../../app/renderer/when-seen.ts'
import { MemberBars, type MemberBarRow } from './member-bars.ts'
import { closeUserCard, openUserCard } from './user-card.ts'
import type { UserRef } from './user-rules.ts'
import { MEMBER_ACT_OF_ROW, MEMBER_SURFACE_ID, MEMBER_SURFACE_LABEL, memberSurface } from './member-menu.ts'
import { PANE_BAR_SURFACE, PANE_BAR_SURFACE_ID, PANE_BAR_SURFACE_LABEL } from './pane-bar-surface.ts'
import { composeSurface } from './compose-menu.ts'
import { SPEECH_SURFACE_ID, SPEECH_SURFACE_LABEL, speechRows, speechSurface, type SpeechMenuInput } from './speech-menu.ts'
import { detectUrlLinks, linkTargetOfUrl, type LinkTarget } from '../../../app/shared/links.ts'
import { cachedPathResolver, candidateOnDisk, MAX_PATHS_PER_SPEECH, pathCandidates, pathTarget } from './speech-paths.ts'
import { linkDisguise, linkTip, markdownNodes, markdownPlain } from './speech-markdown.ts'
import { channelUrl } from '../../../app/shared/tether-url.ts'
import type { DoingEvent } from '../daemon/doing.ts'
import type { ChannelEvent, LineEvent, PollEvent, ReactionEvent, ReadEvent, RoundEvent } from '../daemon/fanout.ts'
import { ROUND_PAGE_MAX, type Round, type RoundMember } from '../broadcast.ts'
import {
  agentsCount, channelLabel, dropAsleep, dropPlus, freshPacks, giveBack as giveBackAll, includeAsleep, packKey, packOn, PACK_TEXT, reachedAgents, resolvePacks, roundMembers, roundPack, BROADCAST_TEXT, ownerView, quickReplySeqs, quickRows, sealsOfSpec, specOfPacks,
  roundGroups, chaseMissing, togglePack, type BroadcastAgent, type Packs, type Reach, type RoundGroup, type RoundPack,
} from './broadcast-rules.ts'
import { openBroadcastBox, type BroadcastBox } from './broadcast-box.ts'
import { PressHold } from './press-hold.ts'
import { focusAct, focusedAct, ownerHeadEl, ownerRoundEl, targetRowEl, type BroadcastKind, type BroadcastMode, type GroupName, type OwnerHead, type QuickListParts } from './broadcast-view.ts'
import { amendOf, foldPins, pinOf, pinViewOf, PINS_MAX, reactionKey, spokeAfter, USER, type BroadcastTarget, type Line, type PinView, type PollMissingWhy } from '../rules.ts'
import {
  applyPoll, cardAria, cardOf, closePollDialog, isNoOption, POLL_REASON_MAX, pollRefusalText, countdown, voteAnnounce,
  type PollCard, type PollOpenView, type PollState,
} from './polls.ts'
import { AMEND_TEXT, amendWhy, FIND_TEXT, ICON, PIN_TEXT, READ_TEXT, RESERVE_TEXT, READERS_TEXT, SHARE_TEXT, STAR_TEXT, disguisedLinkDialog, refusedDialog, removeSpeechDialog, unpinAllDialog } from './texts.ts'
import {
  announceText, applyReaction, emojiKeyHint, FIVE, minesOf, msgAria, otherEmoji, pillAria, pillsOf, pillsSummary, pillTitle, pushRecent, readRecents, refusalText, seesNextText, splitPills, whoText,
  type Pending, type Pill, type Tallies,
} from './reactions.ts'
import { CMD, REACT_COMMAND, channelIdOfPane, channelPaneId } from '../manifest.ts'
import { readHistory, rememberSent } from './own-history.ts'
import { tellPersonName } from './person-name.ts'
import { lastOtherSpeech, type SlashId } from './composer-rules.ts'
import { createControlsStrip, type ControlsStrip } from './agent-controls.ts'
import { createPairCard, type PairCardEl } from './pair-card.ts'
import type { PairTool } from './pair.ts'
import { tickTools, toolBlock } from './pair-tools.ts'
import { fitChips, INTERRUPT_TEXT, interruptNote, interruptOffered, stillSpoke, THINKING_WORDS, thinkingMembers, type ChipWidths, type InterruptResult } from './thinking-rules.ts'
import { ChannelDraft, reasonChanged, WorkLog, type ReasonDraft, type TargetDraft } from './channel-work.ts'
import { createComposer, type ComposerSnapshot } from './composer.ts'
import type { PollArgs } from './poll-form-rules.ts'
import { createDraftRegistry, draftKey, parseDraft, serializeDraft, type DraftSeat } from './draft-store.ts'
import { createSendBoard, joinBack, progressOf, secondsLeft, SEND_DELAY_TEXT, type HeldSpeech, type PendingSpeech, type SendBoard } from './send-delay.ts'
import { createFileViews } from './files.ts'
import type { AttachDeps } from './attach-box.ts'
import { pairRoomNote, type FileSource } from '../attachments.ts'
import { createViewer, type ViewerSnapshot } from './viewer.ts'
import { DROP_CLOSED, DROP_NO_FILE, DROP_SUB, DROP_TITLE, dragHasFiles } from './viewer-rules.ts'
import { identityCells, type CellOptions, type DeclaredType } from './identity-cells.ts'
import { identityLabel, identityOf, whoIs, type Identity } from '../../../app/renderer/agent-identity-rules.ts'
import { glyph, NOTICE_ICON } from './glyphs.ts'
import { IS_MAC, isPeekModifier, paneAreaOf } from '../../../app/renderer/link-open.ts'
import { linkGesture, linkGestureTip } from '../../../app/renderer/link-gesture-rules.ts'
import { isBeingId } from '../../../src/being-id.ts'
import { PEEK_ID } from '../../../app/renderer/tab-menu-basics.ts'
import { hueOf } from '../../../app/renderer/agent-hue.ts'
import type { ChannelSummary } from '../daemon/requests.ts'
import { channelChoices, channelSpans, HASH_TEXT, mentionSpans } from './mentions.ts'
import { compareNamed, compareNames } from './names.ts'
import { canModerate, isHers, ownerIdNow, ownerNow } from './ownership.ts'
import { FILE_REF_FLASH_MS, FILE_REF_TIP, refSpans } from './file-refs.ts'
import { createFindBar } from './find-bar.ts'
import type { ExitPlan } from './find-rules.ts'
import { agentMembers } from './members-ask.ts'
import { countFits } from './head-rules.ts'
import { membersOnPaint, membersOnWidth } from './members-rules.ts'
import { filterPins, groupByDay, moveRow, timeLabel } from './pin-box-rules.ts'
import { firstUnreadSeq, isFarUp, isMine, jumpBehavior, jumpPill, speechAsMarkdown, unreadBadge } from './reading-rules.ts'
import { cleanQuote, COPIED_MS, mayExist, REF_FLASH_MS, REF_TEXT, replyDraft, snippetOf, speechRef, speechRefSpans, textWithDraft, type OutsideQuote, type Quote } from './speech-refs.ts'
import { CARD_TEXT, CHANNEL_MENU_ROW_ID, CHANNEL_MENU_SAME_AS, MEMBER_MENU_ROW_ID, MENTION_TEXT, PANE_TEXT, agentNameMenu, channelMenu, failedDialog, GIVE_SELF, memberMenu, takeDialog, type ChannelMenuEntry, type ChannelMenuId, type MemberMenuEntry, type MemberMenuInput } from './texts.ts'
import type { ChannelStrip, EmbeddedChannel, EmbedOptions } from './embed.ts'
import { STRIP_TEXT, stripKey, stripMore } from './strip-rules.ts'
import { FLIP_TEXT, flipKey, flipRequest, flipStrip, isDeaf } from './flip-rules.ts'
import {
  agentLinkOf, applyLine, applyPage, replaceLine, trimmedHead, membersCount, membersTotal, barredOf, barredText, BARRED_ROW, DEFAULT_MODERATOR_NAME, emptyTimeline, foldAria, foldedTimeline, foldOf, SEES_TEXT, forYouLabel, headerOf, type ViewLine, idByName, memberAria, memberRows, mergeNewest,
  HELD_TEXT, heldSpeech, MODERATOR_ARIA, hearWarn, muteBar, lineAt, viewFile, olderCursor, readerChips, readersBySpeech, readPlace, renamedTimeline, rowShown, rowsOf, seenProbes, seenUpTo, unreadLabel, waitsLabel, type HistoryPage, type MemberRow, type MembersAnswer, type Row, type Timeline, stickAfterScroll,
} from './view-model.ts'

/** This window's storage, or nothing when it is unavailable. */
const localStorageOrUndefined = (): Storage | undefined => { try { return globalThis.localStorage } catch { return undefined } }

/** Lines asked per page (the daemon's ceiling is 200). */
export const PAGE_SIZE = 50
/** Past the shape's bound of held lines (ChatShape.holdMax) this many more go at once: the list is drawn whole once per step, not per line. */
const HOLD_STEP = 50
/** How many channels keep their place in memory after their pane is gone (moved or closed). */
const KEPT_MAX = 16
/** How many of the last messages of a broadcast the box "Quem recebe" offers as packs: each one's round is read to be counted. */
const BOX_MESSAGES = 10
/** The members' state changes without a line (a guia ficou livre): asked again this long after a line, once per pane. */
const MEMBERS_REFRESH_MS = 1000
/** Scrolled within this of the top: the older page is asked for. */
const TOP_SLACK_PX = 40
/** Under this width the pane takes the narrow composition. */
const NARROW_PX = 560
/** Under this width the members' box goes on top of the conversation, with a height limit, and a pane first opened there starts with it closed (its rows need ~390px). */
const MEMBERS_TOP_PX = 720
/** Over this many members the box gets its own search. */
const MANY_MEMBERS = 12
/** How long after "Tirar" an emptied list still moves the focus (the dialog may take its time). */
const JOIN_FOCUS_MS = 60_000

/** How long the short notice of a refused reaction stays. */
const TOAST_MS = 6000
/** How long "Desfazer" stays after a member is taken out. */
const UNDO_MS = 5000
/** How long "Desfazer" stays after a batch on the members (and the notice of a batch that failed in part). */
const BATCH_UNDO_MS = 10_000
const BATCH_FAIL_MS = 14_000
/** The most older pages fetched to reach a speech named by an address or a quote (PAGE_SIZE lines each). */
const REVEAL_PAGES_MAX = 40
/** Reaction lines heard before the first page came (more than this are dropped: the page brings the sums). */
const EARLY_REACTIONS_MAX = 200

/** The recent emojis of the person live in this window's storage (a UI convenience, like the palette's recents). */
const RECENTS_KEY = 'tether.channels.recentReactions'
/** The key that opens the picker on the focused speech, until the person binds REACT_COMMAND to another. */
const REACT_DEFAULT_KEY = 'r'
/** What a view that only reads says where the speaking box would be. */
export const FOLLOW_ONLY_TEXT = 'Daqui você acompanha. Para responder, use o tether na máquina.'

interface Kept { timeline: Timeline; tallies: Tallies; polls: Map<number, PollState>; scrollTop: number; stick: boolean; floor: number | undefined; epoch?: string }

/** What the person is doing on one poll's card, apart from the poll itself (it survives a repaint). */
interface PollInput {
  /** The reason's field is open: for the option voted (1-based), or 0 while she still has to pick one. */
  reasonFor?: number
  text: string
  /** The text the field opened with. */
  base: string
  /** The vote not answered yet. */
  pending?: number
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/** The strip with the speech `l` pinned last (a speech already there keeps its place). */
const foldPinViews = (pins: readonly PinView[], l: Line): PinView[] => (pins.some(p => p.seq === l.seq) ? [...pins] : [...pins, pinViewOf(l)])
/** The rows without the separators that open them (a heading put over them governs their first row). */
const dropLeadingSeps = <E,>(rows: readonly E[]): E[] => { let i = 0; while (rows[i] === 'sep') i++; return rows.slice(i) }
const hueStyle = (e: HTMLElement, hue: number | undefined): void => { if (hue !== undefined) e.style.setProperty('--oh', String(hue)) }
/** One chat: the person speaks from the right, every agent from the left; in a broadcast the person's row is a full-width panel instead. The row
 *  only wears the class; channels.css places it. */
const sideOf = (mine: boolean, broadcast: boolean): string => (mine ? (broadcast ? ' bc-own' : ' ch-me') : '')

/** What the click on an identity opens (opensOf). */
type Opens = { tab: string } | { card: UserRef; mine: boolean }

/** A target of a round as the person's `round` request pages it. */
type RoundItem = { id: string } & RoundMember
/** The person's `round` answer (requests.ts). */
interface RoundAnswer { round: Omit<Round, 'members'>; open: boolean; items: RoundItem[]; total: number; next?: string }
/** What the pane holds of one owner's message's round. */
interface RoundInfo { head?: Omit<Round, 'members'> & { open: boolean }; members?: RoundItem[]; busy?: boolean; again?: boolean; stale?: boolean; failed?: boolean }

/** What a test reads of a pane: text and flags, never elements. */
export interface PaneSnapshot {
  /** Rows built by this view so far (a line must build its own rows, not the list). */
  built: number
  loaded: boolean
  error: string
  title: string
  sub: string
  closed: boolean
  rows: Array<{ kind: Row['kind']; text: string; name?: string; role?: string; crown?: boolean; mine?: boolean; to?: string[]; glyph?: string; continued?: boolean }>
  /** `emblem`: the name on the member's chip as drawn, empty when none. */
  /** The cards of the polls held, as the pane builds them now. `pollInput`: the reason's field of each card (open for which option, the text). */
  polls: PollCard[]
  pollInput: Array<{ seq: number; reasonFor?: number; text: string }>
  /** What a screen reader gets of each card: the row's role and accessible name, as they are on the page now. `focus`: the card that holds the focus (0 = none). */
  pollNames: Array<{ seq: number; role: string; label: string }>
  pollFocus: number
  /** How many polls wait for her vote (from the marks). */
  owed: number
  members: Array<{ name: string; role: string; muted: boolean; state: string; tone: string; emblem: string; hint: string; acts: string[] }>
  muteBar: string
  scroll: { top: number; client: number; height: number; stick: boolean }
  unread: number
  more: boolean
  last: number
  membersOpen: boolean
  hasComposerSlot: boolean
  /** The image viewer over the pane (A3); absent while it is closed. */
  viewer?: ViewerSnapshot
  /** The drop zone (A3): shown while files of the system are dragged over the pane; `refuse` while the channel is closed. */
  drop: { shown: boolean; title: string; sub: string; refuse: boolean }
  /** What was last said aloud (the polite live region) about a reaction change. */
  announce: string
  /** The reaction picker: open, for which speech, its recents, the hint of its field and the field's notice. */
  picker: { open: boolean; seq: number; recents: string[]; hint: string; error: string }
  /** The speech that holds the keyboard focus (0 = none). */
  focusSeq: number
  /** The speaking box; absent while the channel is closed. */
  composer?: ComposerSnapshot
  /** The bar over the conversation ("N novas para você" or "N falas novas"); '' while hidden. `barMe`: the one for her. */
  bar: string
  barMe: boolean
  /** Unseen lines addressed to the person, as the marks hold them. */
  toMe: number
  /** Unseen ❓/❌ reactions of agents on her speeches. */
  asks: number
  /**
   * The header's bar (the plan's `bar`, renamed: `bar` above is the "novas" bar). `primary`: the accent gesture shown (join in an open
   * channel, reopen in a closed common one, none in a closed desk channel or before the first answer); `labeled`: it carries its text;
   * `more`: the "⋯" is there; `toEnd`: "Ir para o fim" is in the bar (not in the narrow one).
   */
  actions: { primary: 'join' | 'reopen' | 'none'; labeled: boolean; more: boolean; toEnd: boolean }
  /** Whether nobody is in the (open) channel: the empty state shows, the column and the "Membros" button are away, the box is off. */
  empty: boolean
  /** What is drawn of the members: the column, and the "Membros" button of the bar (both away while the channel is empty). */
  column: { shown: boolean; button: boolean }
  /**
   * The narrow composition's strip of members (G7): `count` members, `muted` of them muted, `open` while its list is down over the conversation.
   * `foldBar`: whether the strip is drawn (narrow, somebody in the channel) and how many members do not hear now (`warn`, the strip's warning).
   */
  fold: { count: number; muted: number; open: boolean }
  foldBar: { shown: boolean; warn: number }
  /**
   * What the pane says to a screen reader and the keyboard (G9), as attributes: the bar's toolbar, the "Membros" button (`pressed`,
   * `controls`), the strip's button, the list of members (its role, name and each row's whole sentence), the conversation's log, and
   * the order the Tab visits the regions in (`tabs`: toolbar, strip, members, log, composer; one entry per stop).
   */
  aria: {
    toolbar: { role: string; label: string }
    membersBtn: { pressed: string; controls: string; hidden: boolean }
    fold: { expanded: string; label: string; controls: string }
    list: { role: string; label: string; items: Array<{ role: string; label: string }> }
    log: { role: string; live: string; label: string; relevant: string; tabindex: string }
    moreMenu: string
    tabs: string[]
  }
}

/** The menu rows an embedded view leaves out: they act on a tab it does not have. */
const EMBED_OMITS: ReadonlySet<ChannelMenuId> = new Set<ChannelMenuId>(['link', 'move', 'closePane'])
const OPEN_AS_TAB = 'Abrir como guia'

/** The channel views of one host: the view's class (a tab's content, or embedded), the live ones and the place kept of each channel. */
export type ChannelViews = ReturnType<typeof createChannelViews>
export type ChannelView = InstanceType<ChannelViews['View']>

export function createChannelViews(host: ChannelHost) {
  const readOnly = host.readOnly === true
  /** What the conversation has (host.ts ChatShape): everything, for a channel. */
  const shape: ChatShape = host.shape ?? {}
  const has = (k: keyof ChatShape): boolean => shape[k] !== false
  /** A conversation's own words (host.ts ChatWords): none, for a channel. */
  const NO_WORDS: ChatWords = {}
  const wordsOf = (channelId: string): ChatWords => host.words?.(channelId) ?? NO_WORDS
  /** The lines' keys are sparse (a conversation of two): no hole, a held `seq` again replaces, no floor of pages. */
  const sparse = shape.denseSeq === false
  /** The most lines held while the view reads the end (ChatShape.holdMax), or none. */
  const holdMax = typeof shape.holdMax === 'number' && shape.holdMax > 0 ? shape.holdMax : undefined
  /** The view is the app's: it manages the channel and its members, goes to tabs and links (a host that converses does not). */
  const tabs = !readOnly && host.talkOnly !== true
  /** The view may manage the channel and its members: the app's, or a host that converses and manages from afar (`manageAfar`). */
  const manages = (): boolean => tabs || (!readOnly && host.manageAfar?.() !== undefined)
  /** The view attaches files: the app's, or a host that converses and brings its own files (`attachTalk`, the remote's). */
  const attaches = tabs || (!readOnly && host.attachTalk === true)
  /**
   * The view answers a speech ("Responder"): the app's, whose `say` carries `reply`. A remote host's speaking does not carry it yet,
   * so its view leaves the gesture out rather than send a reply that would arrive as a plain speech.
   */
  const replies = tabs || shape.quoteAsText === true
  /** A speech of another channel asked for (an address in a speech): the view of that channel shows it once it is there. */
  let wanted: { channelId: string; seq: number } | undefined
  /** An outside quote asked for a channel with no view yet: the view born for it puts it in its box, over the kept draft. */
  let wantedQuote: { channelId: string; quote: OutsideQuote } | undefined
  const marks = host.marks
  const channelList = (): readonly ChannelSummary[] => host.channels()
  /** The channels a "#" can name: the open ones (a closed channel is plain text). */
  /** A path of a speech waiting for the resolver: its placeholder span and the text it shows. */
  interface PendingPath { slot: HTMLElement; text: string }
  const pathOs = /Windows/.test(navigator.userAgent) ? 'windows' : 'posix'
  // One memory per host: a path asked about in one speech is not asked again by the next while its answer is fresh.
  const resolveSpeechPath = cachedPathResolver(c => host.resolvePath ? host.resolvePath(c) : Promise.resolve(null))
  const openChannels = (): ChannelSummary[] => channelList().filter(c => c.closed === undefined)
  const live = new Set<ChannelPane>()
  const kept = new Map<string, Kept>()

  const keep = (channelId: string, k: Kept): void => {
    kept.delete(channelId)
    kept.set(channelId, k)
    while (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value as string)
  }
  /** The view of a channel, the tab before an embedded one (the tests and the snapshot read the tab when there is one). */
  const paneOf = (channelId: string): ChannelPane | undefined => tabOf(channelId) ?? [...live].find(p => p.channelId === channelId)
  /** Only the tab: what the core asks about (`has`, the tab's menu, the active pane) is never an embedded view. */
  const tabOf = (channelId: string): ChannelPane | undefined => [...live].find(p => p.channelId === channelId && p.kind === 'pane')
  const paneHolding = (node: Node): ChannelPane | undefined => [...live].find(p => p.element.contains(node))
  const draftStorage = (): Storage | undefined => { try { return globalThis.localStorage } catch { return undefined } }
  /** One draft per channel id shared by every live view of it (draft-store.ts): a tab and an embedded view never overwrite each other. */
  const drafts = createDraftRegistry({ storage: draftStorage })
  /**
   * The person's delayed send (send-delay.ts): one queue and one clock per host, outside the views, so a held speech keeps its
   * counter when its view hides, moves or closes, and goes on time. A failed delivery, and everything still held when the window
   * closes, comes back into the channel's box (or its kept draft when no view is open): nothing goes out unseen, nothing is lost.
   */
  const board: SendBoard | undefined = host.sendDelay && !readOnly ? createSendBoard({
    delayMs: () => host.sendDelay!(),
    deliver: p => {
      const pane = paneOf(p.channelId)
      if (pane) return pane.deliverHeld(p)
      return host.request<unknown>('say', { channel: p.channelId, text: p.text, ...(p.to.length > 0 ? { to: p.to } : {}), ...(p.reply ? { reply: p.reply.seq } : {}) }).then(() => undefined)
    },
    failed: (p, err) => { giveBack([p], err.message) },
    changed: channelId => { for (const v of live) if (v.channelId === channelId) v.pendingChanged() },
    beat: now => { for (const v of live) v.pendingBeat(now) },
  }) : undefined
  /** Held speeches come back into their channel's box, oldest on top: the open view's, else the kept draft. */
  const giveBack = (list: readonly PendingSpeech[], why?: string): void => {
    const by = new Map<string, PendingSpeech[]>()
    for (const p of list) by.set(p.channelId, [...(by.get(p.channelId) ?? []), p])
    for (const [channelId, held] of by) {
      const pane = paneOf(channelId)
      if (pane) { pane.takeBack(held, why); continue }
      try {
        const st = draftStorage()
        if (!st) continue
        const key = draftKey(channelId)
        const d = parseDraft(st.getItem(key)) ?? { text: '' }
        let text = d.text
        for (let i = held.length - 1; i >= 0; i--) text = joinBack(held[i]!.text, text)
        const reply = held.find(p => p.reply !== undefined)?.reply ?? d.reply
        const out = serializeDraft({ text, ...(reply ? { reply } : {}) })
        if (out !== undefined) st.setItem(key, out)
      } catch { /* no storage: nothing to keep it in */ }
    }
  }
  // The window closing (or reloading): what is still held is not sent unseen; it goes back to the box, kept with the draft. This
  // listener is added before any view's, so the views' own draft flush that follows writes it.
  const onUnloadHeld = (): void => { if (board) giveBack(board.takeAll()) }
  if (board) window.addEventListener('beforeunload', onUnloadHeld)
  /** A live agent no pane shows (`placed: false`): its identity peeks instead of going to a tab. */
  const noDesk = (id: string): boolean => host.agent(id)?.placed === false
  /** Who an agent is as the lists draw it: its engine and, in the emblem's place, the emblem its tab wears or its letter (agent-identity.ts). */
  const identityOfAgent = (id: string, name: string): Identity => identityOf({ kind: host.agent(id)?.kind ?? '', name, seed: id, emblem: host.personEmblem(id) })
  /** The tip of an agent's identity: who it is and, where it goes to a tab, the gestures. */
  const tabTip = (id: string, label: string): string => {
    // A view that only reads (or only converses) has no tab to go to: its one gesture is the host's quick look at the agent.
    if (!tabs) return label
    return `${label}\n${noDesk(id) ? PANE_TEXT.nameTipNoDesk : linkGestureTip(IS_MAC, { plainOpens: true })}`
  }
  const moderatorName = (): string => host.moderatorName() ?? DEFAULT_MODERATOR_NAME
  // Attaching files (A1): the host looks at the files and stages a pasted print; the daemon copies them on `say`.
  // A conversation without members (ChatShape.members off) warns that the other one reads them.
  const attach: AttachDeps = has('members') ? host.files : {
    inspect: paths => host.files.inspect(paths), pick: () => host.files.pick(), stageImage: name => host.files.stageImage(name),
    discard: paths => host.files.discard(paths), pathOf: file => host.files.pathOf(file),
    ...(host.files.limits ? { limits: host.files.limits } : {}), room: pairRoomNote,
  }
  // The files of the speeches in the conversation (A2): a click opens like any file link, the right button is the file link's menu.
  const fileViews = createFileViews({
    look: paths => host.files.look(paths),
    open: path => host.follow({ kind: 'file', path }),
    // An image opens in the viewer of the pane that holds the thumbnail (A3).
    view: (path, from) => { paneHolding(from)?.showImage(path) },
    menu: (x, y, path) => { host.linkMenu(x, y, { kind: 'file', path }) },
    ...(host.files.viewer ? { action: host.files.viewer.openApp } : {}),
  })

  class ChannelPane implements PaneWork {
    readonly element = el('div', 'ch-pane')
    channelId = ''
    private frame: ChannelFrame | undefined
    /** The members' column lives here instead of beside the conversation (an embedded view's option). */
    private membersHost: HTMLElement | undefined
    private readonly memberListeners = new Set<() => void>()
    private timeline: Timeline = emptyTimeline()
    private answer: MembersAnswer | undefined
    private error = ''
    private loaded = false
    private stick = true
    /** The conversation's height the size observers last saw (stickAfterScroll). */
    private handledHeight: number | undefined
    private unread = 0
    /** Scrolled far above the end (reading-rules.ts isFarUp), as of the last scroll event. */
    private farUp = false
    /** The speech the reader is on (the first one in view) and how far under the view's top it sits: height changes above it are paid back (anchorBack). */
    private anchor: { el: HTMLElement; off: number } | undefined
    /** A smooth jump to the end is gliding: the pane counts as at the end all along (a line that comes keeps following). */
    private gliding = false
    /** The speech "Novas mensagens" is drawn before: set when the pane opens or returns into view, cleared when she speaks. */
    private dividerAt: number | undefined
    private membersOpen = true
    private membersTouched = false
    private membersSeen = false
    private membersFrame: number | undefined
    private loadingOlder = false
    /** A speech to bring into view as soon as the pane can (revealSeq asked before the first page or while hidden). */
    private wantSeq: number | undefined
    /** The `seq` the separator "novas para você" was last drawn before. */
    private separatorAt: number | undefined
    private wasVisible = false
    // ---------- the broadcast (P8b): the next message's target, and the rounds of the owner's messages ----------
    private bcPacks: Packs = freshPacks()
    /** The box "Quem recebe", while open: it edits its own copy of the packs. */
    private bcBox: BroadcastBox | undefined
    /** What the target row was last drawn with, to redraw it only when a change of the agents moves something in it. */
    private bcDrawn = ''
    private bcFrame = 0
    private bcKind: BroadcastKind = 'question'
    private bcMode: BroadcastMode = 'closed'
    /** Each owner's message's round as last read: its head (counters), its targets (in pages), and whether a read is due. */
    private readonly rounds = new Map<number, RoundInfo>()
    /** The groups of the owner's messages with their names open, by packKey. */
    private readonly namesOpen = new Set<string>()
    /** The owner's messages whose scoreboard is open, by seq. */
    private readonly boardOpen = new Set<number>()
    /** The quick lists' long replies opened whole ("ver inteira"), as `seq:agent`. */
    private readonly quickOpen = new Set<string>()
    /** The quick replies drawn since the last full paint, by line: a round's repaint moves them, never parses them again. */
    private quickSaid = new WeakMap<Line, HTMLElement>()
    /** The lines of the last paint by seq (a broadcast only): the owner's rows and the quick lists find theirs without a scan. */
    private bcLines = new Map<number, Line>()
    /** A press on a round or on the target row (a broadcast only): what would redraw them waits for its end, noted in `bcWaits`. */
    private press: PressHold | undefined
    private readonly bcWaits = { msgs: false, target: false, rounds: new Set<number>() }
    /** The agents with desk and state, read once per paint (a broadcast only). */
    private bcAgents = new Map<string, BroadcastAgent>()
    /** Lines heard before the first page came. */
    private early: Line[] = []
    /** The epoch of the pages read (a conversation of two): a page of another one replaces what is held. */
    private epoch: string | undefined
    /** How many rows this view built (the tests' proof that a line builds its own row, not the list). */
    private built = 0
    /** What the other one of a conversation of two asks (host.pair), between the conversation and the strip of who is at work. */
    private readonly pairCard: PairCardEl | undefined = host.pair && createPairCard({
      card: () => host.pair?.card(this.channelId),
      answer: async (choice, id) => host.pair?.answer(this.channelId, choice, id),
      keys: () => host.pair?.keys?.(this.channelId),
      reply: () => host.pair?.reply?.(this.channelId),
      talk: () => host.pair?.talk?.(this.channelId),
      markdown: text => this.speech(text),
      alert: text => this.composer.alert(text),
    })
    /** The tool blocks the person opened or closed by hand, by their line (a block built again stays as she left it). */
    private readonly toolOpen = new Map<number, boolean>()
    /** Writes how long the calls still running take, while there are any drawn. */
    private toolClock: ReturnType<typeof setInterval> | undefined
    /** The conversation was last drawn degraded (host.pair). */
    private drewDegraded = false
    /** The other one's settings by the box (host.pair `controls`), made with the box of a conversation that has them. */
    private ctlStrip: ControlsStrip | undefined
    /** The scroll the person left it at, as of the last scroll event seen while shown. */
    private lastTop = 0
    private pendingScroll: number | 'end' | undefined
    private membersTimer: ReturnType<typeof setTimeout> | undefined
    private disposed = false
    /** The first read's retry while tetherd is away (made at the first failure; nothing for a view that read fine). */
    private retry: OfflineRetry | undefined
    private ro: ResizeObserver | undefined
    private contentRo: ResizeObserver | undefined
    private readonly subs: IDisposable[] = []

    private readonly head = el('div', 'ch-head')
    private readonly titleBox = el('div', 'ch-title')
    /** The header's line of the count and the owner, when it names one: what fitHead measures. */
    private headLine: { sub: HTMLElement; count: HTMLElement; owner: HTMLElement } | undefined
    private headRo: ResizeObserver | undefined
    private readonly bar = el('div', 'ch-bar')
    private readonly body = el('div', 'ch-body')
    private readonly conv = el('div', 'ch-conv')
    private pins: PinView[] = []
    /** The header's "📌 N" button (away while there is no pin) and the floating box of the pinned speeches it opens (one at a time). */
    private pinsBtn: HTMLButtonElement | undefined
    /** The bar's "Conversa reservada": only in the app (the gesture is the app's), on an open channel with members and none lasting. */
    private reserveBtn: HTMLButtonElement | undefined
    /** The band of the reserved conversation in the header (hidden while none lasts); the box has its own (composer). */
    private readonly band = el('div', 'ch-reserve-band')
    /**
     * Another extension's strip (embed.ts `ChannelStrip`): in the header only while a provider has one for the channel, so a channel
     * with none has the header it always had. `stripDrawn` is the key of what is drawn (strip-rules.ts): an equal strip draws nothing.
     * A change while the view is hidden only marks `stripStale`, drawn when the view is shown again (onResize).
     */
    private readonly stripEl = el('div', 'ch-strip')
    /** The strip of the person's two gestures ("calado", "surdo"): drawn from the channel's summary, only when it changes. */
    private readonly flipEl = el('div', 'ch-flip-strip')
    private flipDrawn = ''
    private strip: ChannelStrip | undefined
    /** The record whose own tab this view is in: its header is over the view, so the strip shows only the others. */
    private within: string | undefined
    private stripDrawn = ''
    private stripStale = false
    /** The choice of who hears, while open: its box and how to let go of its listener. */
    private reserveBox: { box: HTMLElement; off: () => void } | undefined
    private pinsCount: HTMLElement | undefined
    private pinBox: { box: HTMLElement; list: HTMLElement; count: HTMLElement; field: HTMLElement; input: HTMLInputElement; foot: HTMLElement; all: HTMLElement; off: () => void } | undefined
    /** Who read up to where: each member's cursor, the speech each one sits on, and the members on each speech (the avatars). */
    private readonly cursors = new Map<string, number>()
    private readOf = new Map<string, number>()
    private readAt = new Map<number, string[]>()
    private readonly msgs = el('div', 'ch-msgs')
    private readonly newBar = el('button', 'ch-newbar')
    private readonly muteBox = el('div', 'ch-mutebar')
    private readonly foot = el('div', 'ch-foot')
    /** The strip between the conversation and the box: one chip per agent at work. Its height is fixed (css), empty or not. */
    private readonly thinkEl = el('div', 'ch-thinking')
    /** What each member says it is doing now, drawn at the end of the conversation as its next speech, still waiting for the text. */
    private doing = new Map<string, { name: string; text: string }>()
    /** What was heard of it while a newest page was being read (null: no longer): it goes over that page's (takeDoing). */
    private readonly heardDoing = new Map<string, { name: string; text: string } | null>()
    /** The waiting speeches drawn, by member: kept while they wait, so a repaint never takes an identity from under the mouse. */
    private readonly waits = new Map<string, { key: string; el: HTMLElement; words: HTMLElement }>()
    /** The day's line over the first of them, when the day turned since the last speech. */
    private waitDay: HTMLElement | undefined
    /** The catch-ups asked, the newest one whose page is in, and how many are being read. */
    private catchAsked = 0
    private catchTaken = 0
    private catching = 0
    /** The last newest page taken, by its rows (keyOfPage): when another one changes only what is being done, the rows are not drawn again. */
    private pageKey = ''
    private readonly thinkMore = el('span', 'ch-work-more')
    private readonly thinkAll = el('button', 'ch-stop all') as HTMLButtonElement
    /** The chips drawn, by agent: kept while the agent works, so a repaint never takes a button from under the mouse. */
    private readonly chips = new Map<string, { name: string; element: HTMLElement; stop?: HTMLButtonElement; widths?: ChipWidths }>()
    private thinkKey = ''
    private thinkRo: ResizeObserver | undefined
    /** The strip offers the stops now (someone at work, a view that may stop them); Esc with the box empty reads it too. */
    private thinkOffer = false
    /** The interrupts asked and not answered yet: each agent's own, and the one of everybody. */
    private readonly stopping = new Set<string>()
    private stoppingAll = false
    /** Members whose line came in their current turn: they stop being waited for until their next turn. */
    private spoke = new Set<string>()
    /** The sum of the reactions of each message held (apart from the timeline: a reaction is no line of the conversation). */
    private tallies: Tallies = new Map()
    /** The person's gestures the daemon has not answered yet, by message. */
    private readonly reacting = new Map<number, Map<string, 'add' | 'remove'>>()
    /** `seq`s of reactions heard live above the timeline's last line: they take a number and are no hole in the conversation. */
    private readonly quiet = new Set<number>()
    private earlyReactions: Line[] = []
    /** The state of each poll held (open, with its votes, or its result): apart from the timeline, like the reactions. */
    private pollStates = new Map<number, PollState>()
    private readonly pollInput = new Map<number, PollInput>()
    private earlyPolls: PollEvent[] = []
    /** The countdowns of the open polls: one timer for the pane, only while a poll is open. */
    private pollTimer: ReturnType<typeof setInterval> | undefined
    /** The hover bar's place: one for the pane, moved onto the message under the mouse. */
    private readonly hb = el('div', 'ch-hb')
    /** The app's action bar on the speech surface (in `hb`): one for the pane, drawn again when the speech under it changes. Absent in a host with no bar. */
    private speechBar: HostBar | undefined
    /**
     * The members' action bars (the member surface: Calar and Tirar pinned until the person says otherwise), one per member, kept across
     * redraws of the list: a bar is rebuilt only when what its rows depend on changed (`sig`), and the holder is what moves into each new row.
     */
    /** The selection mode of the members' list: who is ticked (ids), kept across redraws; a member that leaves drops out. */
    private batchMode = false
    /** The notice of the last batch, drawn in the members' column (see showBatchNote). */
    private batchNote: { el: HTMLElement; timer: ReturnType<typeof setTimeout>; seen: ResizeObserver; toToast: () => void } | undefined
    private readonly batchSel = new Set<string>()
    private batchBusy = false
    /** The words in the box's own search (a long list, the broadcast's): kept across the redraws of the list. */
    private memberQuery = ''
    private readonly memberBars = new MemberBars({ build: (row, refreshed) => this.buildMemberBar(row, refreshed), sign: m => JSON.stringify(this.menuInput(m)) })
    /** What the bar was last drawn for (the speech, what the person gave, the pin, the amend): the same again draws nothing. */
    private barSig = ''
    /** The lowest `seq` the pages asked cover: the cursor of the older page when a whole page is reactions (no line to read it from). */
    private floor: number | undefined
    /** The polite live region of reaction changes, apart from the conversation's log (which says only new speeches). */
    private readonly announceEl = el('div', 'ch-announce')
    private announced = ''
    /** The reaction picker (one at a time), and the speech that had the keyboard when it opened (the focus goes back there). */
    private picker: { box: HTMLElement; seq: number; input: HTMLInputElement; error: HTMLElement; off: () => void; closed: () => void } | undefined
    /** The agent's command the open poll form answers: its poll carries `call`; `done` settles the command. */
    private pollAsker: { call: string; done(): void } | undefined
    /** The last speech that held the focus: the palette's commands act on it when the focus is on the palette itself. */
    private lastFocusSeq = 0
    /** Where the focus returns to after a menu of a speech or of a pill closes (by the key table's hand or the mouse's). */
    private menuReturn: { seq: number; key?: string; until: number } | undefined
    /** What each speech's name is made of (its author, time and text): the name is rebuilt when its reactions change. */
    private readonly msgMeta = new WeakMap<HTMLElement, { who: string; time: string; to: string[]; body: string }>()
    private rxNarrow = false
    private recents: string[] = []
    private readonly composerSlot = el('div', 'ch-composer-slot')
    /** The search bar over the conversation (Ctrl+F in the pane): find-bar.ts. */
    private readonly find = createFindBar({
      host: this.conv,
      msgs: this.msgs,
      pinned: () => new Set(this.pins.map(p => p.seq)),
      more: () => this.timeline.more,
      firstSeq: () => this.timeline.lines[0]?.seq,
      loadOlder: () => this.loadOlder(),
      disposed: () => this.disposed,
      position: () => ({ scrollTop: this.visible() ? this.msgs.scrollTop : this.lastTop, stick: this.stick }),
      repaint: anchor => this.paintFound(anchor),
      leave: plan => this.leaveFind(plan),
      changed: open => { this.findBtn?.classList.toggle('on', open); this.findBtn?.setAttribute('aria-pressed', String(open)); this.refreshTabBar() },
      fallbackFocus: () => { if (!this.isClosed() && this.composerSlot.contains(this.composer.element)) this.composer.focus(); else this.msgs.focus({ preventScroll: true }) },
    })
    private readonly side = el('div', 'ch-members')
    /** The narrow composition's strip of members (one button): over the conversation, folded or with its list down. */
    private readonly fold = el('button', 'ch-fold')
    private membersBtn: HTMLButtonElement | undefined
    private joinBtn: HTMLButtonElement | undefined
    private reopenBtn: HTMLButtonElement | undefined
    /** Until when an emptied list moves the focus to the accent (set by "Tirar"; 0 = not waiting). */
    private joinFocusUntil = 0
    private endBtn: HTMLButtonElement | undefined
    /** The header's lupa: opens the search (and shows it open). */
    private findBtn: HTMLButtonElement | undefined
    /** The bar's "⋯": a view that manages from afar gets it when its host says so (`manageAfar`), at a paint of the bar. */
    private moreBtn: HTMLElement | undefined
    /** In a tab of the app, the action bar that holds the "⋯" and the tab menu's pins (`moreBtn` is its element). */
    private tabBar: HostBar | undefined
    /** What the tab bar's pins showed at its last refresh (refreshTabBar draws them again only when it changes). */
    private tabBarSig = ''
    /** Whether the empty state ("Ninguém no canal ainda.") was drawn last, to repaint the conversation when it flips. */
    private drewNoMembers = false
    /** Whether the pills were drawn as read only (a closed channel) last: the conversation is repainted when it flips. */
    private drewClosed = false
    /**
     * Where the focus goes back to after a gesture on a member (G9): the button it started from (`act`: mute/unmute share one stop), or a
     * neighbour row when the member is gone (`next`: the rows after it, then the ones before). The member's list is redrawn whole, so the
     * button the person pressed may not exist when the menu or dialog closes. Never takes a focus someone else holds; `until` bounds it.
     */
    private memberReturn: { id: string; act: string; next: string[]; until: number } | undefined
    private overlays: MutationObserver | undefined
    /** When the keyboard last opened a member's menu (the `contextmenu` event it may raise too is ignored for a moment). */
    private keyMenuAt = 0
    private readonly work = new WorkLog()
    /** The last draft given back to this view. */
    private taken: ChannelDraft | undefined
    /** What the channel's shared draft last put in the box (serialized: storage or another view), while the box may still hold just that. */
    private stored: string | undefined
    private readonly composer = createComposer({
      send: (text, to, files, reply) => this.say(text, to, files, reply),
      ...(attaches ? { attach } : {}),
      // Where the host has an action bar the box keeps its extras in its "+" menu: the menu's pins stand on the row of the box (beside "para" when the conversation has it).
      ...(!readOnly && host.actionBar ? { menu: { bar: (o: HostBarOptions) => host.actionBar!(o), open: (x: number, y: number, rows: ContextMenuRow[], opener: HTMLElement) => host.menu(x, y, rows as ContextMenuEntry[], opener, composeSurface(false)) } } : {}),
      ...(has('polls') ? {
        poll: {
          members: () => (this.answer?.members ?? []).map(m => ({ id: m.id, name: m.name, muted: m.muted, path: m.path })),
          open: async (args: PollArgs) => { await this.ask('poll', this.isBroadcast() ? { ...args, target: this.targetSpec(), mode: this.bcMode } : { ...args }, this.pollAsker?.call) },
        },
      } : {}),
      pollClosed: () => { this.endPollAsker(); if (this.isBroadcast()) this.paintTarget() },
      ...(has('channelRefs') ? { channels: () => channelChoices(openChannels(), this.channelId) } : {}),
      memberName: id => this.answer?.members.find(m => m.id === id)?.name,
      ownerName: () => { const o = this.answer?.channel.owner; return o?.kind === 'agent' ? this.answer?.members.find(m => m.id === o.id)?.name : undefined },
      changed: () => this.draftSeat?.changed(),
      textKept: () => this.draftSeat?.kept() === true,
      ...(board ? {
        pending: {
          // A broadcast's message carries the target of its packs when it goes: it is never held (the packs may change meanwhile).
          hold: (h: HeldSpeech) => { if (this.inert() || this.isBroadcast() || board.hold(this.channelId, h) === undefined) return false; this.toEnd(); return true },
          count: () => board.count(this.channelId),
          popLast: () => board.popLast(this.channelId),
          sendNow: () => board.sendNow(this.channelId),
        },
      } : {}),
      // Editing her own speech is the app's gesture alone (the daemon refuses it from any other client).
      ...(tabs ? { edit: { save: (seq: number, text: string) => this.saveEdit(seq, text), answered: (seq: number, text: string) => this.fixSpeech(seq, text, true) } } : {}),
      history: () => readHistory(localStorageOrUndefined(), this.channelId),
      sent: text => rememberSent(localStorageOrUndefined(), this.channelId, text),
      lastOther: () => {
        if (!replies || this.inert()) return undefined
        const l = lastOtherSpeech(this.timeline.lines)
        return l ? replyDraft(l) : undefined
      },
      slash: {
        ids: () => (this.inert() || !this.commands() ? new Set<SlashId>() : new Set<SlashId>([...(this.isBroadcast() ? [] : ['join' as const]), 'remove', 'mute', 'unmute', ...(tabs || host.manageAfar?.()?.close === true ? ['close' as const] : []), ...(tabs || host.manageAfar?.() ? ['rename' as const] : [])])),
        // The command acts on this channel; the argument is the agent (join, remove, mute, unmute). Confirmations are the commands' own.
        run: (id, arg) => { void host.run(CMD[id], { channel: this.channelId, ...(arg !== '' && id === 'rename' ? { name: arg } : arg !== '' && id !== 'close' ? { agent: arg } : {}) }) },
      },
      ...(host.pair ? { commands: () => host.pair!.commands?.(this.channelId) ?? [] } : {}),
      work: this.work,
      interrupt: { can: () => this.thinkOffer && this.mayStop(), run: () => { void this.interrupt() } },
    })
    /** Keeps the box's draft in this window's storage (draft-store.ts); made when the channel is known. */
    private draftSeat: DraftSeat | undefined
    private readonly onUnload = (): void => this.draftSeat?.flush()
    /** The image viewer over the pane (A3): its images are the thumbnails of the conversation, in order. */
    private readonly viewer = createViewer({
      host: this.element,
      items: () => [...this.msgs.querySelectorAll<HTMLElement>('.ch-shot')]
        .map(b => ({ path: b.dataset.path ?? '', name: b.dataset.name ?? '', label: b.dataset.label ?? '' })).filter(i => i.path !== ''),
      load: path => host.files.view(path),
      open: path => host.follow({ kind: 'file', path }, { navigation: true }),
      menu: (x, y, path) => { host.linkMenu(x, y, { kind: 'file', path }) },
      restore: path => { [...this.msgs.querySelectorAll<HTMLElement>('.ch-shot')].find(b => b.dataset.path === path)?.focus() },
      ...(host.files.viewer ? { texts: host.files.viewer } : {}),
    })
    /** The zone to drop files on (A3), over the whole pane: it takes no pointer, the drag events reach the pane under it. */
    private readonly dropZone = el('div', 'ch-drop')
    private dropTimer: ReturnType<typeof setTimeout> | undefined

    showImage(path: string): void { this.viewer.open(path) }

    // Files of the system dragged over the pane (A3): only a drag that carries `Files` counts, so a tab or a panel of the app that
    // is being moved (dockview's own drag) goes on as it was. The zone stays while dragover keeps coming, and goes when it stops.
    private onDrag(ev: DragEvent): void {
      if (!attaches || !dragHasFiles(ev.dataTransfer?.types)) return
      ev.preventDefault()
      ev.stopPropagation()
      const refuse = this.isClosed()
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = refuse ? 'none' : 'copy'
      this.paintDrop(true)
      if (this.dropTimer) clearTimeout(this.dropTimer)
      this.dropTimer = setTimeout(() => this.paintDrop(false), 400)
    }

    private onDragLeave(ev: DragEvent): void {
      if (!dragHasFiles(ev.dataTransfer?.types)) return
      const r = this.element.getBoundingClientRect()
      if (ev.clientX <= r.left || ev.clientX >= r.right || ev.clientY <= r.top || ev.clientY >= r.bottom) this.paintDrop(false)
    }

    private onDrop(ev: DragEvent): void {
      const dt = ev.dataTransfer
      if (!attaches || !dt || !dragHasFiles(dt.types)) return
      ev.preventDefault()
      ev.stopPropagation()
      this.paintDrop(false)
      if (this.isClosed()) { this.toast(DROP_CLOSED); return }
      if (!this.answer || !this.composerSlot.contains(this.composer.element)) { this.toast('O canal ainda está carregando. Solte de novo em instantes.'); return }
      const r = this.composer.drop(dt)
      if (r === 'off') this.toast('Ninguém ouve ainda: chame um agente ao canal para anexar arquivos.')
      else if (r === 'no-file') this.toast(DROP_NO_FILE)
    }

    private paintDrop(on: boolean): void {
      if (this.dropTimer && !on) { clearTimeout(this.dropTimer); this.dropTimer = undefined }
      if (!on) { this.dropZone.hidden = true; return }
      const refuse = this.isClosed()
      this.dropZone.classList.toggle('refuse', refuse)
      const [title, sub] = this.dropZone.querySelectorAll('p')
      title!.textContent = refuse ? 'Canal encerrado' : DROP_TITLE(this.answer?.channel.name ?? '')
      sub!.textContent = refuse ? DROP_CLOSED : DROP_SUB
      this.dropZone.hidden = false
    }

    get kind(): ChannelFrame['kind'] { return this.frame?.kind ?? 'pane' }

    /** The view as a tab's content (the shape of dockview's `init`: the tab's api and its parameters). */
    init(p: { api: ChannelTabApi; params?: unknown }): void {
      const api = p.api
      this.attach({
        kind: 'pane', id: api.id,
        title: () => api.title,
        setTitle: t => api.setTitle(t),
        showMenu: (x, y, opener) => host.tabMenu(api.id, x, y, opener),
      }, String((p.params as { channelId?: string } | undefined)?.channelId ?? channelIdOfPane(api.id)))
    }

    /** Builds the view for `channelId` on `frame`, a tab (`init`) or an embedded place (`mountEmbed`). */
    attach(frame: ChannelFrame, channelId: string, opts: EmbedOptions = {}): void {
      this.frame = frame
      this.membersHost = opts.membersHost
      this.within = opts.within
      this.channelId = channelId
      this.element.dataset.channel = this.channelId
      const k = kept.get(this.channelId)
      if (k) { this.timeline = k.timeline; this.tallies = new Map(k.tallies); this.pollStates = new Map(k.polls); this.floor = k.floor; this.stick = k.stick; this.lastTop = k.scrollTop; this.pendingScroll = k.stick ? 'end' : k.scrollTop; this.epoch = k.epoch }
      else this.pendingScroll = 'end'
      try { this.recents = readRecents(localStorage.getItem(RECENTS_KEY)) } catch { this.recents = [] }
      // The box's draft: what a restart left is put back, and what is typed from now on is kept (flushed when the window closes).
      this.draftSeat?.leave()
      this.draftSeat = drafts.join(channelId, { read: () => this.composer.draft(), paint: d => { this.composer.restore(d); this.stored = serializeDraft(this.composer.draft()) }, focused: () => this.composer.element.contains(document.activeElement) })
      const keptDraft = this.draftSeat.initial
      if (keptDraft) this.composer.restore(keptDraft)
      this.stored = keptDraft ? serializeDraft(this.composer.draft()) : undefined
      // An outside quote this view was born for: it joins the kept text (taking the place of a speech answered), and is kept.
      if (tabs && wantedQuote?.channelId === channelId) {
        this.composer.restore({ text: textWithDraft(keptDraft?.text ?? '', wantedQuote.quote), quote: cleanQuote(wantedQuote.quote) })
        wantedQuote = undefined
        this.draftSeat?.changed()
      }
      this.composer.pendingChanged()
      window.addEventListener('beforeunload', this.onUnload)
      live.add(this)
      syncBusy()
      if (wanted?.channelId === channelId) { this.wantSeq = wanted.seq; wanted = undefined }

      this.newBar.type = 'button'
      this.newBar.addEventListener('click', () => this.onBar())
      this.composerSlot.dataset.slot = 'composer'
      this.thinkAll.type = 'button'
      this.thinkAll.title = INTERRUPT_TEXT.all
      this.thinkAll.setAttribute('aria-label', INTERRUPT_TEXT.all)
      this.thinkAll.append(glyph('stop-fill'))
      this.thinkAll.addEventListener('click', () => { void this.interrupt() })
      this.foot.append(this.thinkEl, this.composerSlot)
      const places = host.pair?.places?.(channelId)
      if (places?.above) this.foot.prepend(places.above)
      if (places?.facts) this.composer.setFacts(places.facts)
      this.announceEl.setAttribute('role', 'status')
      this.announceEl.setAttribute('aria-live', 'polite')
      this.announceEl.setAttribute('aria-atomic', 'true')
      // The "novas" bar floats over the end of the conversation only (not over the speaking box under it): the two share a positioned box.
      const wrap = el('div', 'ch-msgs-wrap')
      wrap.append(this.msgs, this.newBar)
      this.conv.append(wrap, this.announceEl, this.muteBox, ...(this.pairCard ? [this.pairCard.element] : []), this.foot)
      this.buildHoverBar()
      this.msgs.addEventListener('mouseover', ev => {
        const m = ev.target instanceof Element ? ev.target.closest<HTMLElement>('.ch-msg') : null
        if (m) this.showBar(m)
      })
      this.msgs.addEventListener('mouseleave', () => { if (!this.hb.contains(document.activeElement)) this.hb.remove() })
      // A right click on a speech: the same reactions as the bar, and copy (the pills and the links have their own menus).
      this.msgs.addEventListener('contextmenu', ev => {
        // A view that only reads has no menu of its own: the browser's stays (copy).
        if (readOnly) return
        // A poll's card: its own menu (vote, close, copy). The reason's field keeps the browser's menu (paste).
        const pr = ev.target instanceof Element ? ev.target.closest<HTMLElement>('.ch-prow') : null
        if (pr) {
          if (ev.target instanceof HTMLInputElement) return
          ev.preventDefault()
          if (performance.now() - this.keyMenuAt < 400) return
          this.openPollMenu(Number(pr.dataset.seq), ev.clientX, ev.clientY)
          return
        }
        const m = ev.target instanceof Element ? ev.target.closest<HTMLElement>('.ch-msg') : null
        if (!m) return
        ev.preventDefault()
        // The menu key already opened the menu (onMsgKey): its `contextmenu` event is the same gesture.
        if (performance.now() - this.keyMenuAt < 400) return
        this.openMsgMenu(Number(m.dataset.seq), ev.clientX, ev.clientY)
      })
      // The keyboard: the arrows walk the speeches, R and 1-5 react, the menu key opens the speech's menu (see onMsgKey).
      this.msgs.addEventListener('keydown', ev => this.onMsgKey(ev))
      // Ctrl+F anywhere in the pane (the box included) opens the search of this conversation; the image viewer keeps its own keys.
      this.element.addEventListener('keydown', ev => {
        if (ev.defaultPrevented || this.viewer.isOpen() || !(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey || ev.key.toLowerCase() !== 'f') return
        ev.preventDefault()
        ev.stopPropagation()
        this.find.open()
      })
      this.msgs.addEventListener('focusin', ev => {
        const m = ev.target instanceof Element ? ev.target.closest<HTMLElement>('.ch-msg') : null
        if (!m) return
        this.lastFocusSeq = Number(m.dataset.seq)
        if (ev.target === m) this.showBar(m)
      })
      this.side.id = `ch-members-${this.channelId}`
      this.side.addEventListener('keydown', ev => { if (ev.key === 'Escape' && this.batchMode) { ev.preventDefault(); ev.stopPropagation(); this.setBatchMode(false) } })
      this.fold.type = 'button'
      this.fold.hidden = true
      this.fold.setAttribute('aria-controls', this.side.id)
      this.fold.addEventListener('click', () => this.toggleMembers())
      // The conversation is a log: the lines of system ("juntou", "calou", "tirou") are the spoken confirmation of each gesture. It takes the
      // focus (Tab) so the keys can scroll it.
      this.msgs.setAttribute('role', 'log')
      this.msgs.setAttribute('aria-live', 'polite')
      this.msgs.setAttribute('aria-relevant', 'additions')
      this.msgs.setAttribute('aria-label', 'Conversa do canal')
      this.msgs.tabIndex = 0
      // The Tab visits the strip or the column of members BEFORE the conversation (bar, members, conversation, box): the DOM has that
      // order, and the CSS puts the column on the right in the wide composition and the strip and list above the conversation in the narrow one.
      // Only an embedded view whose host holds the column, and a view from afar (no commands of the app), keep the column (and its own
      // refresh); the app's own pane lists its members in the core's rich box, over the conversation, so the conversation never moves.
      if (this.membersHost) {
        this.body.append(this.fold, this.conv)
        this.membersHost.append(this.side)
      } else if (this.columned()) this.body.append(this.fold, this.side, this.conv)
      else this.body.append(this.conv)
      if (places?.side) this.body.append(places.side)
      this.element.addEventListener('focusin', ev => { if (!this.side.contains(ev.target as Node)) this.memberReturn = undefined })
      this.overlays = new MutationObserver(recs => {
        // A layer of the tether came or went (a dialog, a menu, the peek card opened or closed): what it covered may be seen now.
        this.seenSoon()
        for (const r of recs) {
          if (r.type !== 'childList') continue
          for (const n of r.removedNodes) {
            if (!(n instanceof HTMLElement) || !(n.id === 'ctx-menu' || n.tagName === 'DIALOG')) continue
            for (const b of this.side.querySelectorAll('[aria-haspopup][aria-expanded="true"]')) b.setAttribute('aria-expanded', 'false')
            // After the closing code ran (the core gives the focus back to its opener itself when that is still on the page).
            // A dialog closing ends the gesture (a menu may still be followed by its dialog, so the mark stays after it).
            const ended = n.tagName === 'DIALOG'
            setTimeout(() => { this.returnFocus(); this.returnMsgFocus(); if (ended) this.memberReturn = undefined }, 0)
            return
          }
        }
      })
      this.overlays.observe(document.body, { childList: true })
      // The peek card's layer stays in the page: its opening and closing are attribute changes.
      const peekLayer = document.getElementById('peek')
      if (peekLayer) this.overlays.observe(peekLayer, { attributes: true, attributeFilter: ['data-open', 'data-mode', 'hidden'] })
      this.band.hidden = true
      this.band.setAttribute('role', 'status')
      this.flipEl.hidden = true
      this.flipEl.setAttribute('role', 'status')
      this.head.append(this.titleBox, this.bar, this.band, this.flipEl)
      if (host.strip) {
        this.subs.push(host.strip.onDidChange(channelId, () => {
          if (this.disposed) return
          if (this.wasVisible && !this.due) this.paintStrip()
          else this.stripStale = true
        }))
        if (isAfar()) this.stripStale = true
        else this.paintStrip()
      }
      // The pane's own bar: the quick view's card shows only the body, under its own header (peek.css [data-pane-bar]).
      this.head.dataset.paneBar = ''
      this.element.append(this.head, this.body)
      const dropBox = el('div', 'ch-drop-box')
      const dropIll = el('span', 'ch-drop-ill')
      dropIll.append(glyph('paperclip'))
      dropBox.append(dropIll, el('p', 'ch-drop-t'), el('p', 'ch-drop-s'))
      this.dropZone.append(dropBox)
      this.dropZone.hidden = true
      this.dropZone.setAttribute('aria-hidden', 'true')
      this.element.append(this.dropZone)
      this.element.addEventListener('dragenter', ev => this.onDrag(ev))
      this.element.addEventListener('dragover', ev => this.onDrag(ev))
      this.element.addEventListener('dragleave', ev => this.onDragLeave(ev))
      this.element.addEventListener('drop', ev => this.onDrop(ev))
      this.buildBar()

      this.msgs.addEventListener('scroll', () => this.onScroll())
      // The person takes the glide over (wheel, touch) or it arrives: the end is no longer taken for granted.
      const endGlide = (): void => { this.gliding = false }
      this.msgs.addEventListener('wheel', endGlide, { passive: true })
      this.msgs.addEventListener('touchstart', endGlide, { passive: true })
      this.msgs.addEventListener('scrollend', endGlide)
      this.ro = new ResizeObserver(() => this.onResize())
      this.ro.observe(this.element)
      // Its own width, not the pane's: the members' box beside the conversation takes room from it too.
      this.thinkRo = new ResizeObserver(() => this.fitThinking())
      this.thinkRo.observe(this.thinkEl)
      // The title's own width too: the bar beside it takes and gives back room with no change of the pane's.
      this.headRo = new ResizeObserver(() => this.fitHead())
      this.headRo.observe(this.titleBox)
      this.widthOfMembers()
      // The person may see the end of the conversation by the window coming back to the front, with no scroll or line.
      window.addEventListener('focus', this.onWatch)
      document.addEventListener('visibilitychange', this.onWatch)
      // A layer that only toggles `open` (a dialog kept in the page) gives the keyboard back as it closes: look again then.
      document.addEventListener('focusin', this.onFocusMove)
      if (host.broadcast) {
        this.subs.push(host.broadcast.onDidChange(() => this.onAgentsChanged()))
        this.subs.push(this.press = new PressHold(this.element, '.bc-to, .bc-head, .bc-round, .bc-target', () => this.pressEnded()))
      }
      this.subs.push(marks.onDidChange(() => {
        this.paintNewBar()
        // A reaction that asks her may arrive while its speech is in view: it is seen at once.
        if (marks.asksOf(this.channelId).length > 0) this.checkSeen()
        // The orange separator goes when the person sees the line (the same `seen` rule as the marks).
        const first = marks.of(this.channelId).firstToMe
        if (first !== this.separatorAt) this.paintMsgs()
      }))
      // The emblem the person put on a member's tab shows at the right of its row: redraw the list when one changes.
      this.subs.push(host.onDidChangeEmblems(paneId => {
        if (this.disposed || !this.answer) return
        if (paneId === undefined || this.answer.members.some(m => m.id === paneId)) { this.paintMembers(); this.membersChanged() }
        // The authors' marks in the conversation (and the owner's in the header) show it too, swapped in place: no redraw of the speeches.
        this.repaintMarks(paneId)
      }))
      this.paint()
      if (!this.waitsForEyes()) void this.load()
      marks.paneChanged(this.channelId)
    }

    // ---------- what would be lost with this view (pane-work.ts) ----------

    pending(): PendingItem[] {
      return [
        ...this.work.operations(),
        ...this.composer.pending(),
        ...[...this.pollInput].flatMap(([seq, i]) =>
          this.work.field(`reason:${seq}`, i.text, i.reasonFor !== undefined && reasonChanged(i) ? 'motivo do voto não enviado' : undefined)),
      ]
    }

    /**
     * The box holds only what the channel's shared draft gave it (draft-store.ts: the storage, or another live view), untouched:
     * that is the channel's draft, not something typed here, so a draft given back may take its place.
     */
    private onlyStored(): boolean {
      if (this.stored === undefined || this.work.operations().length > 0) return false
      const c = this.composer.capture()
      if (c.picked !== '' || this.targetDraft() || c.files.length > 0 || c.poll || c.edit || [...this.pollInput.values()].some(i => i.reasonFor !== undefined && reasonChanged(i))) return false
      return serializeDraft(this.composer.draft()) === this.stored
    }

    capture(): ChannelDraft | undefined {
      const reasons = [...this.pollInput].flatMap(([seq, { reasonFor, text, base }]): Array<[number, ReasonDraft]> =>
        reasonFor === undefined ? [] : [[seq, { reasonFor, text, base }]])
      const draft = new ChannelDraft(this.channelId, this.composer.capture(), reasons, this.targetDraft())
      return draft.empty ? undefined : draft
    }

    /** A broadcast's next-message target as the person set it (packs, type, mode); undefined while it is the one a view starts with. */
    private targetDraft(): TargetDraft | undefined {
      if (JSON.stringify(this.bcPacks) === JSON.stringify(freshPacks()) && this.bcKind === 'question' && this.bcMode === 'closed') return undefined
      return { packs: this.bcPacks, kind: this.bcKind, mode: this.bcMode }
    }

    /**
     * All or nothing, and at once, loaded or not: the box and the fields are the place of the draft, and the paintings only read
     * them. What the person has here is never covered: the draft then waits with who has it.
     */
    restore(draft: unknown): boolean {
      if (!(draft instanceof ChannelDraft) || this.disposed || draft.channelId !== this.channelId) return false
      if (draft === this.taken) return true
      if ((this.pending().length > 0 && !this.onlyStored()) || !this.composer.putBack(draft.composer)) return false
      this.taken = draft
      this.stored = undefined
      this.draftSeat?.changed()
      if (draft.target) {
        this.bcPacks = draft.target.packs
        this.bcKind = draft.target.kind
        this.bcMode = draft.target.mode
        this.paintRounds()
      }
      // The target row shows the packs and whether the poll is the type (a poll form may have come back).
      this.paintTarget()
      for (const [seq, reason] of draft.reasons) {
        Object.assign(this.inputOf(seq), reason)
        this.paintPoll(seq)
      }
      return true
    }

    private readonly onWatch = (): void => this.checkSeen()
    private readonly onFocusMove = (): void => this.seenSoon()

    private seenPending = false
    /** checkSeen once after the change settles (a timer, not a frame: a window in the background draws no frames). */
    private seenSoon(): void {
      if (this.seenPending || this.disposed) return
      this.seenPending = true
      setTimeout(() => { this.seenPending = false; this.checkSeen() }, 0)
    }

    dispose(): void {
      this.disposed = true
      this.handBatchNote(true)
      this.clearBatchNote()
      this.retry?.dispose()
      this.closeReserveBox(false)
      this.bcBox?.close()
      window.removeEventListener('focus', this.onWatch)
      window.removeEventListener('beforeunload', this.onUnload)
      this.draftSeat?.leave()
      document.removeEventListener('visibilitychange', this.onWatch)
      document.removeEventListener('focusin', this.onFocusMove)
      if (this.membersTimer) clearTimeout(this.membersTimer)
      if (this.membersFrame !== undefined) cancelAnimationFrame(this.membersFrame)
      if (this.dropTimer) clearTimeout(this.dropTimer)
      this.viewer.close(false)
      this.stopPollTimer()
      this.closePicker(false)
      this.closePinBox(false)
      this.ro?.disconnect()
      this.contentRo?.disconnect()
      this.thinkRo?.disconnect()
      this.headRo?.disconnect()
      this.ctlStrip?.dispose()
      this.pairCard?.dispose()
      clearInterval(this.toolClock)
      this.composer.dispose()
      this.endPollAsker()
      this.find.dispose()
      this.speechBar?.dispose()
      this.tabBar?.dispose()
      this.memberBars.dispose()
      this.overlays?.disconnect()
      for (const s of this.subs) s.dispose()
      this.memberListeners.clear()
      live.delete(this)
      syncBusy()
      // A pane that moved to another desk is rebuilt: its place is what the new one starts from.
      // (The scroll is read from the last scroll event: by now the element has left the page and says 0.)
      if (this.loaded) keep(this.channelId, { timeline: this.timeline, tallies: this.tallies, polls: this.pollStates, scrollTop: this.lastTop, stick: this.stick, floor: this.floor, ...(this.epoch !== undefined ? { epoch: this.epoch } : {}) })
      marks.paneChanged(this.channelId)
    }

    /**
     * The person sees the end of the conversation: the pane is shown (active tab of the visible desk), the window is in front and
     * the view is at the end. Then up to the newest line is seen: the marks go and the daemon is told (`seen`).
     */
    private checkSeen(): void {
      if (!this.loaded || this.disposed || !this.visible()) return
      // The filtered conversation is not the end: what is not drawn must not be taken as seen.
      if (this.find.isFiltering()) return
      if (!document.hasFocus() || document.visibilityState !== 'visible' || !personIsHere()) return
      const asks = marks.asksOf(this.channelId)
      if (this.stick) {
        // The end is seen only as far as nothing of the tether covers it (the docked quick view, a modal): view-model.ts seenUpTo.
        const seen = marks.of(this.channelId).seen
        const rows: { seq: number; shown: boolean }[] = []
        for (const row of this.msgs.querySelectorAll<HTMLElement>('.ch-msg[data-seq], .ch-gone[data-seq], .ch-sys[data-seq], .ch-tool[data-seq]')) {
          const seq = Number(row.dataset.seq)
          if (!(seq > seen)) continue
          const shown = this.rowShownAt(row)
          if (shown !== undefined) rows.push({ seq, shown })
        }
        // A reaction newer than the last speech is no hole in the conversation: it is seen with the end only when its speech is in view.
        let upTo = seenUpTo(this.timeline.last, seen, rows)
        if (upTo === this.timeline.last) for (const a of asks) if (a.seq > upTo && this.onScreen(a.on)) upTo = a.seq
        if (upTo > seen) { marks.viewed(this.channelId, upTo); this.moveReader(USER, upTo) }
      }
      // Reading above the end: an ask whose speech is in view is seen too.
      for (const a of marks.asksOf(this.channelId)) if (this.onScreen(a.on)) marks.attended(this.channelId, a.seq)
    }

    // ---------- data ----------

    private ask<T>(name: string, args: Record<string, unknown> = {}, call?: string): Promise<T> {
      const about = { channel: this.channelId, ...args }
      return call === undefined ? host.request<T>(name, about) : host.request<T>(name, about, { call })
    }

    /** From afar, what a pane that is not on screen would read waits until it is (when-seen.ts): a big house costs what is seen of it. */
    private due = false
    private waitsForEyes(): boolean {
      if (!isAfar() || inSight(this.element)) return false
      if (!this.due) {
        this.due = true
        this.subs.push(whenSeen(this.element, () => this.readDue()))
      }
      return true
    }

    /** The pane came on screen: what waited is read. Until it comes, what it had stays drawn. */
    private readDue(): void {
      this.due = false
      if (this.disposed) return
      if (this.stripStale) this.paintStrip()
      if (this.loaded) this.onStale()
      else void this.load()
    }

    private async load(): Promise<void> {
      marks.opened?.(this.channelId)
      try {
        const [page, members] = await Promise.all([
          this.ask<HistoryPage>('history', { limit: PAGE_SIZE }),
          this.ask<MembersAnswer>('members', agentMembers({ channel: this.channelId })),
        ])
        if (this.disposed) return
        tellPersonName(page)
        const heldFirst = this.timeline.lines[0]?.seq
        // A page of another epoch (the conversation started over while the view was away) replaces what was kept.
        const epoch = (page as { epoch?: string }).epoch
        if (epoch !== undefined && this.epoch !== undefined && epoch !== this.epoch) this.timeline = emptyTimeline()
        if (epoch !== undefined) this.epoch = epoch
        this.timeline = this.timeline.lines.length > 0 ? mergeNewest(this.timeline, page) : applyPage(this.timeline, page, false)
        this.noteFloor(heldFirst, page.last)
        if (this.stick) this.trimHead()
        this.absorb(page)
        this.absorbPolls(page)
        this.setPins(page.pins ?? [])
        this.absorbReaders(page)
        this.pageKey = this.keyOfPage(page)
        this.answer = members
        this.error = ''
        this.loaded = true
        this.retry?.succeeded()
        this.syncTitle()
        const early = this.early
        this.early = []
        for (const line of early) {
          const r = applyLine(this.timeline, line, undefined, sparse)
          if (r.added) this.timeline = r.timeline
          else if (sparse) this.timeline = replaceLine(this.timeline, line)
        }
        // An edit or a deletion heard meanwhile changes the speech the page brought (the page may predate it).
        this.timeline = foldedTimeline(this.timeline)
        // A pin heard meanwhile may be newer than the page's strip: ask again (one small read).
        if (early.some(l => pinOf(l) !== undefined)) void this.refreshPins()
        // The reactions heard meanwhile go over the page's sums (a repeat changes nothing).
        const earlyReactions = this.earlyReactions
        this.earlyReactions = []
        for (const l of earlyReactions) this.applyReactionLine(l, false)
        // The polls heard meanwhile: only what is newer than the page (its own states already hold the rest).
        const earlyPolls = this.earlyPolls
        this.earlyPolls = []
        for (const ev of earlyPolls) if (ev.line.seq > page.last) this.heardPoll(ev, false)
        this.takeDoing(page.doing ?? [])
        this.heardDoing.clear()
      } catch (e) {
        if (this.disposed) return
        // tetherd not connected yet (the app starting) or again: read again by itself, the error goes when it answers.
        if (!this.retry) this.retry = host.retrier?.(() => { if (!this.disposed && !this.loaded && !this.waitsForEyes()) void this.load() })
        this.retry?.failed(e)
        const code = (e as { code?: string }).code
        const words = wordsOf(this.channelId)
        this.error = code === 'unknown-channel' ? 'Este canal não existe mais.' : words.failed ? words.failed((e as Error).message) : `Não consegui ler o canal: ${(e as Error).message}`
      }
      if (this.loaded) this.armDivider()
      this.paint()
      if (this.loaded && this.stick && this.pendingScroll === undefined) this.scrollEnd()
      this.checkSeen()
      if (this.answer) this.membersChanged()
      this.flushReveal()
    }

    private async refreshMembers(): Promise<void> {
      if (this.waitsForEyes()) return
      try {
        const members = await this.ask<MembersAnswer>('members', agentMembers({ channel: this.channelId }))
        if (this.disposed) return
        // The pause's hold on the members changed (it began or let go): the person's speeches say "guardada" or no longer do.
        const heldKey = (a: MembersAnswer | undefined): string => (a?.members ?? []).map(m => m.pausedSince ?? '').join('|')
        const heldMoved = heldKey(this.answer) !== heldKey(members)
        // The channel changed hands: the crown of the speeches, and every gesture of who commands it, come or go at once.
        const ownerKey = (a: MembersAnswer | undefined): string => (a ? JSON.stringify([ownerNow(a.channel), ownerIdNow(a.channel) !== undefined, a.channel.person]) : '')
        const ownerMoved = ownerKey(this.answer) !== ownerKey(members)
        // Somebody says what it is only now (a being that connected as a soul): its speeches take its form.
        const typeKey = (a: MembersAnswer | undefined): string => (a?.members ?? []).map(m => `${m.id}:${m.type ?? ''}`).sort().join('|')
        const typesMoved = typeKey(this.answer) !== typeKey(members)
        this.answer = members
        // A member's tab renamed: the lines held from before take its name now (the conversation is repainted below).
        const renamed = renamedTimeline(this.timeline, members.members)
        const repaint = renamed !== this.timeline
        this.timeline = renamed
        if (this.isClosed()) this.closePicker(false)
        this.syncTitle()
        this.paintHead()
        this.paintMembers()
        this.paintSide()
        this.paintBar()
        this.paintMuteBar()
        this.paintFoot()
        if (ownerMoved) this.paintPinBox()
        if (repaint || heldMoved || ownerMoved || this.noMembers() !== this.drewNoMembers || this.isClosed() !== this.drewClosed) this.paintMsgs()
        else this.paintPolls()
        if (typesMoved) this.repaintMarks(undefined)
        this.focusJoinIfEmptied()
        this.membersChanged()
      } catch { /* the next event asks again */ }
    }

    /** The members as the column draws them, for an embedded view's host. */
    memberList(): MemberRow[] { return this.answer ? memberRows(this.answer, id => host.personEmblem(id), noDesk) : [] }

    onDidChangeMembers(listener: () => void): { dispose(): void } {
      this.memberListeners.add(listener)
      return { dispose: () => { this.memberListeners.delete(listener) } }
    }

    /** Who is in a seat, as the house says it: the member now, else as its last line held says. */
    private userOf(seat: string): UserRef | undefined {
      const m = this.answer?.members.find(x => x.id === seat)
      if (m?.type && m.userId !== undefined) return { type: m.type, id: m.userId, name: m.name }
      const from = this.timeline.lines.findLast(l => l.from.seat === seat && l.from.type !== undefined)?.from
      return from?.type ? { type: from.type, id: from.id, name: from.name } : undefined
    }

    private typeOf(seat: string): DeclaredType { return this.userOf(seat)?.type }

    /**
     * What an identity opens, the one place that says it: a soul's and a person's, the card; an agent's, its tab (agentLinkOf). Nothing
     * for an agent with no tab (a being), in a conversation of two and where the host has no cards.
     */
    private opensOf(id: string): Opens | undefined {
      if (host.pair?.apart?.(id)) return undefined
      if (host.users && id === USER) return { card: this.userOf(id) ?? { type: 'human', id: '', name: 'Você' }, mine: true }
      const user = this.userOf(id)
      if (host.users && user && user.type !== 'agent') return { card: user, mine: false }
      const tab = agentLinkOf(id)
      return tab === undefined ? undefined : { tab }
    }

    /** What leads this one's name in every place of the channel (identity-cells.ts). */
    private cellsOf(id: string, name: string, opts?: CellOptions): HTMLElement[] {
      return identityCells(id, this.typeOf(id), identityOfAgent(id, name), opts)
    }

    /** Only the square or the circle, silent: what holds it says who it is. */
    private faceOf(id: string, name: string): HTMLElement[] {
      const cells = this.cellsOf(id, name, { only: 'mark' })
      for (const c of cells) c.removeAttribute('title')
      return cells
    }

    /** Each identity of `id` (every one but the person's when undefined) in the conversation and the header, drawn anew. */
    private repaintMarks(id: string | undefined): void {
      const sel = id === undefined ? '.ch-who .ch-ident[data-agent]' : `.ch-who .ch-ident[data-agent="${CSS.escape(id)}"]`
      for (const box of this.msgs.querySelectorAll<HTMLElement>(sel)) {
        const agent = box.dataset.agent
        const name = box.querySelector<HTMLElement>('.ch-author')
        if (!name || agent === undefined) continue
        const next = this.identityEl(agent, 'ch-author', name.textContent ?? '', { crown: box.querySelector('.crown') !== null })
        const focused = document.activeElement === box
        box.replaceWith(next)
        if (focused) next.focus({ preventScroll: true })
      }
      if (id === undefined || this.answer?.channel.owner.kind === 'agent' && this.answer.channel.owner.id === id) this.paintHead()
    }

    private membersChanged(): void {
      this.memberBars.sync(id => this.memberNow(id))
      for (const l of [...this.memberListeners]) { try { l() } catch (e) { console.error('channel members listener', e) } }
    }

    /** The keyboard goes to the conversation. */
    focusView(): void { this.msgs.focus() }
    /** The keyboard in the speaking box (an outside quote just came in). */
    focusBox(o: { asked?: boolean } = {}): void {
      this.composer.focus()
      // Still loading: the box is not on the page yet, and takes the keyboard when it is drawn.
      this.boxWanted = !this.composerSlot.contains(this.composer.element)
      this.boxAsked = this.boxWanted && o.asked === true
    }
    private boxWanted = false
    /** The person opened this view to write in it (the Direto's face): the box takes the keyboard when drawn, unless a field has it. */
    private boxAsked = false
    /** Writes the box's draft now (another view of the channel is about to read it). */
    flushDraft(): void { this.draftSeat?.flush() }

    /** The box quotes something from outside the channel (composer `quote`); says why not when the box cannot. */
    quoteIn(q: OutsideQuote): boolean {
      if (!tabs || this.inert()) return false
      if (!this.answer) return this.composer.quote(q)
      if (!this.composerSlot.contains(this.composer.element) || !this.composer.quote(q)) { this.toast(REF_TEXT.replyOff); return false }
      return true
    }

    /** The members' column (taken out of a host it was given to when the embedded view goes). */
    sideElement(): HTMLElement { return this.side }

    private scheduleMembers(): void {
      // The members' states are asked again after a line only for the column a host holds; the box asks its pages when it opens.
      // The app's pane asks again only while its header warns that someone does not hear (so the warning goes when he hears).
      if (this.membersTimer || this.disposed || (!this.columned() && !this.hearWaiting)) return
      this.membersTimer = setTimeout(() => { this.membersTimer = undefined; void this.refreshMembers() }, MEMBERS_REFRESH_MS)
    }

    /**
     * The page of the newest lines (first load or a catch-up) fixes the floor when it REPLACED what was held (the held first line was
     * not kept); the bound `last - PAGE_SIZE + 1` is never below the page's true start, so no `seq` is skipped (a few are asked twice).
     */
    private noteFloor(heldFirst: number | undefined, last: number): void {
      if (sparse) return
      const first = this.timeline.lines[0]?.seq
      if (heldFirst === undefined || (first !== undefined && first > heldFirst)) this.floor = Math.max(1, last - PAGE_SIZE + 1)
    }

    /** The most pages of nothing but reactions skipped in one go (each reaction takes a number, so a long run is possible but bounded). */
    private static readonly OLDER_SKIP_MAX = 40

    private async loadOlder(): Promise<void> {
      if (olderCursor(this.timeline, this.floor) === undefined || this.loadingOlder || this.disposed) return
      this.loadingOlder = true
      const m = this.msgs
      try {
        // A page that is all reactions brings no line (they come apart, as sums): the next one is asked at once, from the floor.
        for (let i = 0; i < ChannelPane.OLDER_SKIP_MAX; i++) {
          const before = olderCursor(this.timeline, this.floor)
          if (before === undefined) break
          const page = await this.ask<HistoryPage>('history', { before, limit: PAGE_SIZE })
          if (this.disposed) return
          if (!sparse) this.floor = Math.max(1, before - PAGE_SIZE)
          this.timeline = applyPage(this.timeline, page, true)
          this.absorb(page)
          this.absorbPolls(page)
          if (page.lines.length > 0 || !page.more) break
        }
        // The lines go on top: what the person is reading stays where it is (measured now, not before the wait: she may have scrolled).
        const oldHeight = m.scrollHeight
        const oldTop = m.scrollTop
        this.paintMsgs()
        m.scrollTop = oldTop + (m.scrollHeight - oldHeight)
      } catch { /* the "Ver anteriores" button tries again */ }
      this.loadingOlder = false
    }

    onLine(ev: LineEvent): void {
      this.ctlStrip?.linesArrived()
      // The person's line: the members are read again, so a pause that holds them (their `pausedSince`) marks it "guardada".
      if (this.loaded && ev.line.from.seat === USER) void this.refreshMembers()
      // A member that speaks is no longer waited for in this turn.
      if (host.busy && has('waitEndsOnLine') && ev.line.from.seat !== USER && this.answer?.members.some(m => m.id === ev.line.from.seat)) { this.spoke.add(ev.line.from.seat); this.paintThinking() }
      // Before the first answer the line may or may not be in it: keep it, and apply it when the page is in (a repeat is ignored).
      // Waiting to be seen it asked for no page: the one it will ask brings the line.
      if (!this.loaded && this.due) return
      if (!this.loaded) { this.endWait(ev.line); if (this.early.length < PAGE_SIZE * 4) this.early.push(ev.line); return }
      const r = applyLine(this.timeline, ev.line, this.quiet, sparse)
      if (!r.added) {
        // Sparse keys: a held line again is the same speech grown; only it is drawn again.
        if (sparse) this.heardGrown(ev.line)
        return
      }
      this.timeline = r.timeline
      this.endWait(ev.line)
      // A broadcast's message that reached new agents changes the header's count.
      if (ev.line.target && this.isBroadcast()) this.paintHead()
      for (const q of this.quiet) if (q <= this.timeline.last) this.quiet.delete(q)
      if (r.gap) { void this.catchUp(); return }
      // The person's edit or deletion of a speech: that speech changes where it is (and the replies that quote it); no news, no repaint.
      const amended = amendOf(ev.line)
      if (amended) { this.heardAmend(amended.seq); return }
      // The person's pin or unpin: only the strip and that speech change; it is no news either.
      const pin = pinOf(ev.line)
      if (pin) { this.heardPin(pin.seq, pin.type === 'pin'); return }
      // Her own speech always takes her to the end and clears the count.
      if ((ev.line.kind === 'message' || ev.line.kind === 'poll') && isMine(ev.line) && !this.find.isFiltering()) { this.stick = true; this.unread = 0; this.farUp = false; this.gliding = false }
      if (!this.stick && !(ev.line as ViewLine).covered) this.unread++
      // Reading the end past the bound: the oldest go, and the list is drawn whole (once per HOLD_STEP lines).
      const trimmed = this.stick && !this.find.isFiltering() && this.trimHead()
      if (trimmed || !this.appendNewest()) this.paintMsgs()
      if (this.stick && !this.find.isFiltering()) this.scrollEnd()
      this.paintNewBar()
      this.scheduleMembers()
      this.checkSeen()
    }

    /**
     * More lines held than the shape's bound (ChatShape.holdMax): the oldest go, down to HOLD_STEP under it, and `more` brings them
     * back by the older pages. Only while the person reads the end (the caller's). True when some went.
     */
    private trimHead(): boolean {
      if (holdMax === undefined) return false
      const next = trimmedHead(this.timeline, holdMax, holdMax - HOLD_STEP)
      if (next === this.timeline) return false
      this.timeline = next
      // Dense keys: the pages asked cover from the first line held now (the floor was below what went).
      if (!sparse) this.floor = next.lines[0]?.seq
      return true
    }

    // ---------- a conversation of two (host.pair, sparse keys) ----------

    /** A held line came again with other content (it grew): only its row is built again, in place. */
    private heardGrown(line: Line): void {
      // A line that was covered has no row to build again: the list is drawn with it in its place.
      const uncovered = (this.timeline.lines.find(l => l.seq === line.seq) as ViewLine | undefined)?.covered === true
      const next = replaceLine(this.timeline, line)
      if (next === this.timeline) return
      this.timeline = next
      const seq = String(line.seq)
      const old = [...this.msgs.querySelectorAll<HTMLElement>('[data-seq]')].find(e => e.dataset.seq === seq && !e.classList.contains('ch-day'))
      const row = old ? this.rows().find(r => (r.kind === 'say' || r.kind === 'notice') && r.seq === line.seq) : undefined
      if (!old || !row || this.find.isFiltering()) { if (!old && !uncovered) return; this.paintMsgs() } else {
        const fresh = this.rowEl(row)
        old.replaceWith(fresh)
        this.contentRo?.observe(fresh)
      }
      if (this.stick) this.scrollEnd()
    }

    /**
     * New lines only at the end (sparse keys): their rows go after the last one drawn, the rest of the list stays. False when the
     * list must be drawn whole (a search, nothing drawn yet, an empty state).
     */
    private appendNewest(): boolean {
      if (!sparse || this.find.isFiltering() || this.error || this.isBroadcast()) return false
      const m = this.msgs
      const drawn = [...m.querySelectorAll<HTMLElement>(':scope > .ch-msg[data-seq], :scope > .ch-sys[data-seq], :scope > .ch-gone[data-seq], :scope > .ch-tool[data-seq]')].at(-1)
      if (!drawn || m.querySelector(':scope > .ch-empty')) return false
      const rows = this.rows()
      const at = rows.findIndex(r => (r.kind === 'say' || r.kind === 'notice' || r.kind === 'poll') && String(r.seq) === drawn.dataset.seq)
      if (at < 0) return false
      let after: Element = drawn
      for (const r of rows.slice(at + 1)) {
        const e = this.rowEl(r)
        after.after(e)
        this.contentRo?.observe(e)
        after = e
      }
      this.paintWaits()
      this.find.painted()
      return true
    }

    /** The conversation started over (another session, /clear): what is held and kept goes, and the newest page is read again. */
    onReset(): void {
      if (this.disposed) return
      kept.delete(this.channelId)
      this.timeline = emptyTimeline()
      this.toolOpen.clear()
      this.epoch = undefined
      this.early = []
      this.heardDoing.clear()
      this.loaded = false
      this.unread = 0
      this.stick = true
      this.paintMsgs()
      this.paintNewBar()
      void this.load()
    }

    /** The card or the degraded state changed (host.pair). */
    onPair(): void {
      if (this.disposed) return
      this.paintFoot()
      this.composer.commandsChanged(!this.isNarrow())
      this.settleTools()
      // What the owner says after the name, and the conversation while it has no line (PairPlaces).
      const places = host.pair?.places?.(this.channelId)
      if (places?.sub && (places.sub() ?? '') !== (this.titleBox.querySelector('.ch-sub')?.textContent ?? '')) this.paintHead()
      const blank = places?.blank !== undefined && this.timeline.lines.length === 0
      // Only the degraded state changes the conversation itself (a card is the foot's alone).
      const degraded = host.pair?.degraded(this.channelId) !== undefined
      if (degraded === this.drewDegraded && !blank) return
      if (degraded !== this.drewDegraded) this.paintHead()
      this.paintMsgs()
    }

    // ---------- the tools of a conversation of two (pair-tools.ts) ----------

    /** A block of the turn in course stays open, so what is being done is seen; the person's own choice wins. */
    private toolIsOpen(seq: number, running: boolean): boolean {
      const chosen = this.toolOpen.get(seq)
      if (chosen !== undefined) return chosen
      if (running) return true
      const other = this.answer?.members[0]?.id
      const working = other !== undefined && (host.busy?.is(other) === true || host.pair?.card(this.channelId) !== undefined)
      if (!working) return false
      for (let i = this.timeline.lines.length - 1; i >= 0; i--) {
        const l = this.timeline.lines[i]!
        if (l.kind === 'message' && isMine(l)) return seq > l.seq
      }
      return true
    }

    /** The turn went on or ended: the blocks the person did not touch follow it, in place. */
    private settleTools(): void {
      if (!host.pair) return
      for (const e of this.msgs.querySelectorAll<HTMLDetailsElement>('.ch-tool')) {
        const open = this.toolIsOpen(Number(e.dataset.seq), e.dataset.state === 'running')
        if (e.open !== open) e.open = open
      }
    }

    private toolEl(r: Extract<Row, { kind: 'notice' }>, tool: PairTool): HTMLElement {
      const running = tool.state === 'running'
      if (running) {
        this.toolClock ??= setInterval(() => {
          if (tickTools(this.msgs) > 0) return
          clearInterval(this.toolClock)
          this.toolClock = undefined
        }, 1000)
      }
      return toolBlock({ seq: r.seq, text: r.text, at: r.at, tool, open: this.toolIsOpen(r.seq, running) }, open => { this.toolOpen.set(r.seq, open) })
    }

    /** The pill of the other one's settings by the box, once, when the conversation has them (the Direto). */
    private mountControls(): void {
      if (this.ctlStrip || this.disposed) return
      const controls = host.pair?.controls?.(this.channelId)
      if (!controls) return
      this.ctlStrip = createControlsStrip({
        controls,
        alert: text => this.composer.alert(text),
        visible: () => this.visible(),
        asking: () => host.pair?.card(this.channelId) !== undefined,
      })
      this.composer.setSettings(this.ctlStrip.element)
      void this.ctlStrip.read()
    }

    /** The way out of a conversation of two, as a button (the header's, and the degraded state's). */
    private backBtn(className: string): HTMLButtonElement | undefined {
      const back = host.pair?.back(this.channelId)
      if (!back) return undefined
      const b = el('button', className, back.label)
      b.type = 'button'
      b.addEventListener('click', ev => { ev.stopPropagation(); back.run() })
      return b
    }

    // ---------- who read up to where ----------

    /** The cursors a page of the history brings (the app only): they only grow, so an older page changes nothing. The person's is what her pane has seen. */
    private absorbReaders(page: Pick<HistoryPage, 'readers' | 'channel'>): void {
      for (const r of page.readers ?? []) if (r.seq > (this.cursors.get(r.id) ?? 0)) this.cursors.set(r.id, r.seq)
      const mine = Math.max(page.channel.seenByUser, marks.of(this.channelId).seen)
      if (mine > (this.cursors.get(USER) ?? 0)) this.cursors.set(USER, mine)
    }

    /** The event `read`: only the members whose cursor rose are heard, and only the speeches they left and reached are drawn again. */
    onRead(ev: ReadEvent): void {
      for (const r of ev.reads) this.moveReader(r.member, r.seq)
    }

    /** A member's cursor rose: its avatar leaves the speech it was on and lands on the one it reached (two rows, and none when it stays). */
    private moveReader(member: string, cursor: number): void {
      if (this.disposed || !(cursor > (this.cursors.get(member) ?? 0))) return
      this.cursors.set(member, cursor)
      const to = readPlace(this.timeline.lines, cursor)
      const from = this.readOf.get(member)
      if (to === from) return
      if (from !== undefined) {
        const rest = (this.readAt.get(from) ?? []).filter(id => id !== member)
        if (rest.length > 0) this.readAt.set(from, rest)
        else this.readAt.delete(from)
      }
      if (to !== undefined) {
        this.readAt.set(to, [...(this.readAt.get(to) ?? []), member])
        this.readOf.set(member, to)
      } else this.readOf.delete(member)
      if (from !== undefined) this.paintReaders(from)
      if (to !== undefined) this.paintReaders(to)
    }

    /** Where every cursor sits among the held lines (a full repaint draws from this). */
    private placeReaders(): void {
      this.readAt = readersBySpeech(this.cursors, this.timeline.lines)
      this.readOf = new Map()
      for (const [seq, ids] of this.readAt) for (const id of ids) this.readOf.set(id, seq)
    }

    private readerName(id: string): string {
      return id === USER ? READERS_TEXT.you : this.answer?.members.find(m => m.id === id)?.name ?? id
    }

    /** The row of tiny avatars under a speech (at most five and "+N"), or nothing: a speech nobody else reached takes no room. */
    private readersEl(seq: number, authorId: string): HTMLElement | undefined {
      if (!has('readers')) return undefined
      const chips = readerChips(this.readAt.get(seq) ?? [], authorId, id => this.readerName(id))
      if (!chips) return undefined
      const box = el('div', 'ch-readers')
      box.title = chips.title
      box.setAttribute('role', 'img')
      box.setAttribute('aria-label', chips.title)
      for (const id of chips.shown) {
        const cell = el('span', 'ch-rd')
        cell.append(...this.faceOf(id, this.readerName(id)))
        box.append(cell)
      }
      if (chips.more > 0) box.append(el('span', 'ch-rd-more', `+${chips.more}`))
      return box
    }

    /** Draws again the avatars of one speech in place: no other row is touched. */
    private paintReaders(seq: number): void {
      const e = this.msgs.querySelector<HTMLElement>(`:scope > .ch-msg[data-seq="${seq}"]`)
      if (!e) return
      const foot = e.querySelector<HTMLElement>(':scope > .ch-mfoot')
      if (!foot) return
      const old = foot.querySelector<HTMLElement>(':scope > .ch-readers')
      const line = lineAt(this.timeline.lines, seq)
      const next = line ? this.readersEl(seq, line.from.seat) : undefined
      if (old && next) old.replaceWith(next)
      else if (old) old.remove()
      else if (next) foot.append(next)
    }

    // ---------- pinned speeches ----------

    /** The strip as the daemon says it (a page, or the answer of a pin): the speeches that changed their mark are drawn again, only them. */
    private setPins(pins: PinView[]): void {
      const was = new Set(this.pins.map(p => p.seq))
      this.pins = pins
      const now = new Set(pins.map(p => p.seq))
      const changed = new Set<number>()
      for (const s of was) if (!now.has(s)) changed.add(s)
      for (const s of now) if (!was.has(s)) changed.add(s)
      this.paintPins()
      if (changed.size > 0 && this.loaded) this.patchSpeeches(changed)
      this.syncBar()
    }

    private async refreshPins(): Promise<void> {
      try {
        const r = await this.ask<{ pins: PinView[] }>('pins')
        if (!this.disposed) this.setPins(r.pins)
      } catch { /* the strip keeps what it had; the next page brings it */ }
    }

    /** A pin or unpin notice was heard: the speech is held (its row is in the strip at once) or asked for; nothing else is drawn. */
    private heardPin(seq: number, on: boolean): void {
      const has = this.pins.some(p => p.seq === seq)
      if (has === on) return
      if (!on) { this.setPins(this.pins.filter(p => p.seq !== seq)); return }
      const held = this.timeline.lines.find(l => l.seq === seq && l.kind === 'message' && l.deletedAt === undefined)
      if (held) this.setPins(foldPinViews(this.pins, held))
      else void this.refreshPins()
    }

    /** The header's button follows the set (hidden with none, the badge says how many); an open box is redrawn, the conversation is not. */
    private paintPins(): void {
      const n = this.pins.length
      if (this.pinsBtn) {
        this.pinsBtn.hidden = n === 0 || !has('pins')
        this.pinsBtn.setAttribute('aria-label', PIN_TEXT.btnAria(n))
        this.pinsBtn.title = PIN_TEXT.btnAria(n)
      }
      if (this.pinsCount) this.pinsCount.textContent = String(n)
      this.refreshTabBar()
      if (n === 0) { this.closePinBox(true); return }
      if (this.pinBox) this.paintPinBox()
    }

    /**
     * The bar's button of a row: in the app's tab, the action bar's pin with the row's id (none when the person unpinned it);
     * elsewhere the view's own button.
     */
    private barPin(id: ChannelMenuId): HTMLElement | undefined {
      if (!this.tabBar) return undefined
      const b = this.bar.querySelector<HTMLElement>(`[data-id="${CHANNEL_MENU_ROW_ID[id]}"]`)
      return b && !b.hidden ? b : undefined
    }

    /** Where the pinned speeches' box hangs: their button, else the "⋯" whose row opened it. */
    private pinsAnchor(): HTMLElement | undefined {
      return this.tabBar ? this.barPin('pins') ?? this.moreBtn : this.pinsBtn
    }

    private togglePinBox(): void {
      if (this.pinBox) this.closePinBox(true)
      else this.openPinBox()
    }

    /** Opens the box under the header's button: floating over the conversation (it keeps its height), closed by Esc, a press outside or its x. */
    private openPinBox(): void {
      const anchor = this.pinsAnchor()
      if (this.pinBox || this.disposed || this.pins.length === 0 || !anchor) return
      this.closePicker(false)
      const box = el('div', 'ch-pinbox')
      box.setAttribute('role', 'dialog')
      box.setAttribute('aria-label', PIN_TEXT.boxTitle)
      // Open, it freezes the native pages (app/renderer/overlay-freeze.ts FREEZES_ATTR): over the docked card it would sit under one.
      box.dataset.freezes = ''
      const head = el('div', 'ch-pb-head')
      const count = el('small', '', '')
      const search = el('button', 'ch-pb-ib')
      search.type = 'button'
      search.title = PIN_TEXT.search
      search.setAttribute('aria-label', PIN_TEXT.search)
      search.append(glyph('magnifying-glass'))
      const close = el('button', 'ch-pb-ib')
      close.type = 'button'
      close.title = PIN_TEXT.close
      close.setAttribute('aria-label', PIN_TEXT.close)
      close.append(glyph('x'))
      head.append(el('span', 'ch-pb-title', PIN_TEXT.boxTitle), count, el('span', 'ch-pb-sp'), search, close)
      const field = el('div', 'ch-pb-field')
      field.hidden = true
      const input = el('input', 'ch-pb-in')
      input.type = 'text'
      input.autocomplete = 'off'
      input.spellcheck = false
      input.placeholder = PIN_TEXT.searchHint
      input.setAttribute('aria-label', PIN_TEXT.search)
      field.append(input)
      const list = el('div', 'ch-pb-list')
      const foot = el('div', 'ch-pb-foot')
      const all = el('button', 'ch-pb-all', PIN_TEXT.unpinAll)
      all.type = 'button'
      foot.append(el('span', '', PIN_TEXT.hint))
      box.append(head, field, list, foot)

      const showField = (): void => { field.hidden = false; search.setAttribute('aria-expanded', 'true'); input.focus() }
      search.addEventListener('click', () => { if (field.hidden) showField(); else this.hidePinField() })
      close.addEventListener('click', () => this.closePinBox(true))
      all.addEventListener('click', () => { void this.unpinAll() })
      input.addEventListener('input', () => this.paintPinBox())
      box.addEventListener('keydown', ev => {
        const k = ev.key
        if (k === 'Escape') {
          ev.preventDefault(); ev.stopPropagation()
          if (!field.hidden) this.hidePinField(); else this.closePinBox(true)
          return
        }
        if (ev.ctrlKey || ev.altKey || ev.metaKey) return
        const rows = [...list.querySelectorAll<HTMLElement>('.ch-pb-go')]
        if (k === 'ArrowDown' || k === 'ArrowUp') {
          ev.preventDefault()
          const at = rows.indexOf(ev.target as HTMLElement)
          rows[moveRow(at, rows.length, k === 'ArrowDown' ? 1 : -1)]?.focus()
          return
        }
        // Typing with the box focused opens the filter field (the character lands in it).
        if (field.hidden && k.length === 1 && k !== ' ' && !(ev.target instanceof HTMLInputElement)) showField()
      })
      const onDown = (ev: Event): void => {
        if (!(ev.target instanceof Node) || box.contains(ev.target) || this.pinsAnchor()?.contains(ev.target)) return
        this.closePinBox(false)
      }
      document.addEventListener('pointerdown', onDown, true)
      // Where it sits is read once, before it is drawn: under the button, right-aligned with it, never taller than what is left of the pane.
      const pr = this.element.getBoundingClientRect()
      const br = anchor.getBoundingClientRect()
      const top = Math.max(0, br.bottom - pr.top + 4)
      box.style.top = `${top}px`
      box.style.right = `${Math.max(6, pr.right - br.right - 4)}px`
      box.style.maxHeight = `${Math.max(120, pr.height - top - 10)}px`
      this.element.append(box)
      anchor.setAttribute('aria-expanded', 'true')
      anchor.classList.add('on')
      this.pinBox = { box, list, count, field, input, foot, all, off: () => document.removeEventListener('pointerdown', onDown, true) }
      this.paintPinBox()
      list.querySelector<HTMLElement>('.ch-pb-go')?.focus()
    }

    /** Closes the filter field (and clears it); the focus goes to the list. */
    private hidePinField(): void {
      const p = this.pinBox
      if (!p) return
      p.input.value = ''
      p.field.hidden = true
      p.box.querySelector('.ch-pb-head [aria-expanded]')?.setAttribute('aria-expanded', 'false')
      this.paintPinBox()
      p.list.querySelector<HTMLElement>('.ch-pb-go')?.focus()
    }

    /** Closes the box; `back`: the focus returns to the header's button. */
    private closePinBox(back: boolean): void {
      const p = this.pinBox
      if (!p) return
      this.pinBox = undefined
      p.off()
      const had = p.box.contains(document.activeElement)
      p.box.remove()
      const anchor = this.pinsAnchor()
      anchor?.setAttribute('aria-expanded', 'false')
      anchor?.classList.remove('on')
      if ((back || had) && anchor && !anchor.hidden) anchor.focus({ preventScroll: true })
    }

    /** The box's count and list as the set and the filter say now; the row that held the focus keeps it. */
    private paintPinBox(): void {
      const p = this.pinBox
      if (!p) return
      p.count.textContent = PIN_TEXT.count(this.pins.length, PINS_MAX)
      if (this.commands() && !this.still()) p.foot.append(p.all); else p.all.remove()
      const heldSeq = (document.activeElement as HTMLElement | null)?.closest?.('.ch-pb-item')?.getAttribute('data-seq') ?? undefined
      const shown = filterPins(this.pins, p.input.value)
      p.list.replaceChildren()
      if (shown.length === 0) p.list.append(el('div', 'ch-pb-empty', PIN_TEXT.none))
      for (const day of groupByDay(shown, new Date())) {
        if (day.heading !== '') p.list.append(el('div', 'ch-pb-sec', day.heading))
        for (const pin of day.pins) p.list.append(this.pinRow(pin, day.heading))
      }
      if (heldSeq !== undefined) {
        const again = p.list.querySelector<HTMLElement>(`.ch-pb-item[data-seq="${heldSeq}"] .ch-pb-go`)
        if (again) again.focus({ preventScroll: true })
        else if (p.box.contains(document.activeElement) === false) p.list.querySelector<HTMLElement>('.ch-pb-go')?.focus({ preventScroll: true })
      }
    }

    private pinRow(pin: PinView, day: string): HTMLElement {
      const row = el('div', 'ch-pb-item')
      row.dataset.seq = String(pin.seq)
      const go = el('button', 'ch-pb-go')
      go.type = 'button'
      go.title = PIN_TEXT.goTo(pin.author)
      const av = el('span', 'ch-pb-av')
      av.append(...this.faceOf(pin.authorId, pin.author))
      const tx = el('span', 'ch-pb-tx')
      const l1 = el('span', 'ch-pb-l1')
      const time = timeLabel(pin.at)
      l1.append(el('b', '', pin.author), el('i', '', day === 'Ontem' || day === 'Hoje' || day === '' ? time : `${day} ${time}`))
      tx.append(l1, el('span', 'ch-pb-l2', pin.text === '' ? PIN_TEXT.noText : pin.text))
      go.append(av, tx)
      go.addEventListener('click', () => { this.closePinBox(false); void this.revealSeq(pin.seq) })
      row.append(go)
      if (!this.commands() || this.still()) return row
      const x = el('button', 'ch-pb-x')
      x.type = 'button'
      x.title = PIN_TEXT.unpin
      x.setAttribute('aria-label', `${PIN_TEXT.unpin}: ${pin.author}`)
      x.append(glyph('x'))
      x.addEventListener('click', ev => { ev.stopPropagation(); void this.pinSpeech(pin.seq, false) })
      row.append(x)
      return row
    }

    /** "Desafixar todas…": after the confirmation, every pin is taken off (each one is the usual unpin; the box follows the answers). */
    private async unpinAll(): Promise<void> {
      const n = this.pins.length
      if (n === 0 || this.still()) return
      const a = await host.ask(unpinAllDialog(n)).catch(() => undefined)
      if (a?.choice !== 'unpin-all' || this.disposed) return
      for (const seq of this.pins.map(p => p.seq)) {
        if (this.disposed) return
        await this.pinSpeech(seq, false)
      }
    }

    /** The person pins or unpins a speech (her gesture of the app): the answer is the strip as it is now. */
    private async pinSpeech(seq: number, on: boolean): Promise<void> {
      try {
        const r = await this.ask<{ pins: PinView[] }>(on ? 'pin' : 'unpin', { seq })
        if (!this.disposed) this.setPins(r.pins)
      } catch (e) {
        this.toast(PIN_TEXT.failed(PIN_TEXT.why((e as { code?: string }).code, (e as Error).message)))
      }
    }

    /** An edit or deletion notice was heard (and held as a line): the speeches it is about, and their replies, are drawn again, only them. */
    private heardAmend(seq: number): void {
      const before = this.timeline
      this.timeline = foldedTimeline(before)
      if (this.timeline !== before) {
        const hit = new Set<number>([seq])
        for (const l of this.timeline.lines) if (l.replyTo === seq) hit.add(l.seq)
        this.patchSpeeches(hit)
      }
      this.checkSeen()
    }

    /** Draws again just these speeches where they are (the rest of the conversation, its scroll and its focus stay as they were). */
    private patchSpeeches(seqs: ReadonlySet<number>): void {
      if (this.press?.held) { this.bcWaits.msgs = true; return }
      let touched = false
      for (const r of this.rows()) {
        if (r.kind !== 'say' || !seqs.has(r.seq)) continue
        const old = this.msgs.querySelector<HTMLElement>(`:scope > .ch-msg[data-seq="${r.seq}"], :scope > .ch-gone[data-seq="${r.seq}"]`)
        if (!old) continue
        const had = old === document.activeElement || old.contains(document.activeElement)
        // In the filtered conversation every speech wears its author, as the filter drew it.
        const fresh = this.rowEl(this.find.isFiltering() && r.continued ? { ...r, continued: false } : r)
        old.replaceWith(fresh)
        this.contentRo?.observe(fresh)
        if (had) fresh.focus({ preventScroll: true })
        touched = true
      }
      if (touched) this.find.painted()
    }

    onChannel(): void { if (this.loaded) void this.refreshMembers() }

    /**
     * A host whose notices are thin (the remote says only "this channel changed", with no line): the newest page and the
     * members are read again, and what is held is merged with them as after a gap.
     */
    onStale(): void {
      if (!this.loaded || this.waitsForEyes()) return
      marks.opened?.(this.channelId)
      void this.catchUp()
      void this.refreshMembers()
    }

    /** A reaction heard live: it only changes the pills of its message (never a repaint of the conversation, never an unread). */
    onReaction(ev: ReactionEvent): void {
      if (!this.loaded && this.due) return
      if (!this.loaded) { if (this.earlyReactions.length < EARLY_REACTIONS_MAX) this.earlyReactions.push(ev.line); return }
      this.applyReactionLine(ev.line, true)
    }

    private applyReactionLine(l: Line, live: boolean): void {
      const seq = l.react?.seq
      if (seq === undefined || l.kind !== 'reaction') return
      if (live && l.seq > this.timeline.last && this.quiet.size < 1000) this.quiet.add(l.seq)
      // A message the pane does not hold gets its sum with the older page that brings it.
      const first = this.timeline.lines[0]?.seq
      if (first === undefined || seq < first) return
      const before = this.tallies.get(seq)
      const next = applyReaction(before, l)
      if (next.length > 0) this.tallies.set(seq, next)
      else this.tallies.delete(seq)
      this.paintRx(seq)
      // Said aloud in one short sentence when somebody else changed it live (the person's own gesture was said by `react`).
      if (live && l.from.seat !== USER && JSON.stringify(before ?? []) !== JSON.stringify(next) && l.react) {
        const sense = FIVE.find(f => reactionKey(f.emoji) === reactionKey(l.react!.emoji))
        this.announce(announceText({ who: l.from.name, emoji: l.react.emoji, ...(sense ? { name: sense.name } : {}), op: l.react.op, author: this.authorOf(seq) }))
      }
    }

    /** "Guga" / "claude · nic" / "você": whose speech it is, as the reaction's sentence names it. */
    private authorOf(seq: number): string {
      const line = this.timeline.lines.find(l => l.seq === seq)
      if (!line) return 'outra pessoa'
      return line.from.seat === USER || line.from.role === 'moderator' ? 'você' : line.from.name
    }

    /** One polite sentence in the live region (cleared first so the same sentence twice is heard twice). */
    private announce(text: string): void {
      this.announced = text
      this.announceEl.textContent = ''
      setTimeout(() => { if (!this.disposed && this.announced === text) this.announceEl.textContent = text }, 30)
    }

    private rememberRecent(emoji: string): void {
      const next = pushRecent(this.recents, emoji)
      if (next.join() === this.recents.join()) return
      this.recents = next
      try { localStorage.setItem(RECENTS_KEY, JSON.stringify(next)) } catch { /* storage unavailable: the recents stay for this pane */ }
    }

    // ---------- polls ----------

    /**
     * A `poll` event. The opening is a new line of the conversation (counted as news, like a speech); a vote and the close take a
     * number and are no line (like a reaction): they only change their card, never the "novas" count or a repaint of the rest.
     */
    onPoll(ev: PollEvent): void {
      if (!this.loaded && this.due) return
      if (!this.loaded) { this.endWait(ev.line); if (this.earlyPolls.length < EARLY_REACTIONS_MAX) this.earlyPolls.push(ev); return }
      this.heardPoll(ev, true)
    }

    private heardPoll(ev: PollEvent, live: boolean): void {
      const l = ev.line
      const hit = applyPoll(this.pollStates, ev)
      if (l.kind === 'poll') {
        this.onLine({ channelId: ev.channelId, room: ev.room, line: l })
        this.syncPollTimer()
        return
      }
      if (l.seq > this.timeline.last && this.quiet.size < 1000) this.quiet.add(l.seq)
      if (!hit) return
      this.paintPoll(hit.seq)
      this.syncPollTimer()
      // Said aloud in one sentence: who voted in what, and when it closes (not each minute). Her own vote was said by `votePoll`.
      if (!live) return
      if (hit.what === 'close') {
        const c = this.cardFor(hit.seq)
        if (c) this.announce(`Enquete de ${c.author} fechou: ${c.clock}. ${c.progressText}.`)
      } else if (hit.what === 'vote' && l.kind === 'vote' && l.vote && l.from.seat !== USER) {
        const text = this.cardFor(hit.seq)?.options.find(o => o.n === l.vote!.option)?.text
        if (text !== undefined) this.announce(voteAnnounce(l.from.name, text))
      }
    }

    /** The states a page brings replace the held ones of its poll lines. */
    private absorbPolls(page: Pick<HistoryPage, 'lines' | 'polls'>): void {
      const by = new Map((page.polls ?? []).map(p => [p.seq, p] as const))
      for (const l of page.lines) {
        if (l.kind !== 'poll') continue
        const s = by.get(l.seq)
        if (s) this.pollStates.set(l.seq, s)
        else this.pollStates.delete(l.seq)
      }
      this.syncPollTimer()
    }

    private cardFor(seq: number): PollCard | undefined {
      const line = this.timeline.lines.find(l => l.seq === seq)
      if (!line) return undefined
      const pending = this.pollInput.get(seq)?.pending
      const card = cardOf(line, this.pollStates.get(seq), {
        now: Date.now(), readOnly: this.inert(),
        // A broadcast has no fixed members: its poll's voters are its target, nobody is taken for gone.
        ...(this.answer && !this.isBroadcast() ? { members: new Set(this.answer.members.map(m => m.id)) } : {}),
        ...(pending !== undefined ? { pending } : {}),
        whyOf: id => this.deafWhy(id),
      })
      // Closing a poll early is hers where she commands (also removed, when she does not vote), or when she opened it; a view that only
      // converses votes, and nothing more.
      return card && { ...card, canClose: card.state === 'open' && !this.still() && manages() && (card.mineAuthor || this.commands()) }
    }

    /** Why a member does not hear now, as far as `members` says (a sleeping desk, a stopped process, the guia with the person). */
    private deafWhy(id: string): PollMissingWhy | undefined {
      const m = this.answer?.members.find(x => x.id === id)
      if (!m) return undefined
      return m.path === 'away' ? (m.asleep ? 'asleep' : 'stopped') : m.path === 'wait' ? 'with-user' : undefined
    }

    /** The card's row is a group named by the whole card (the card inside it carries no name of its own: nothing is read twice). */
    private nameRow(row: HTMLElement, card: PollCard): void {
      row.setAttribute('role', 'group')
      row.setAttribute('aria-label', cardAria(card))
    }

    private hasOpenPoll(): boolean {
      for (const s of this.pollStates.values()) if (s.open !== undefined && s.result === undefined) return true
      return false
    }

    /** One timer for the pane, only while a poll is open; it changes the text of the clocks, never repaints a card. */
    private syncPollTimer(): void {
      if (this.disposed || !this.hasOpenPoll()) { this.stopPollTimer(); return }
      this.pollTimer ??= setInterval(() => this.tickPolls(), 1000)
    }

    private stopPollTimer(): void {
      if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = undefined }
    }

    private tickPolls(): void {
      const now = Date.now()
      for (const clock of this.msgs.querySelectorAll<HTMLElement>('.ch-poll[data-state="open"] .ch-pclock')) {
        const cd = countdown(Number(clock.dataset.closes), now)
        const t = clock.querySelector('.t')
        if (t && t.textContent !== cd.text) {
          t.textContent = cd.text
          // The name read when the card takes the focus follows the clock (it changes once a minute, a second a time in the last one).
          const row = clock.closest<HTMLElement>('.ch-prow')
          const card = row ? this.cardFor(Number(row.dataset.seq)) : undefined
          if (row && card) this.nameRow(row, card)
        }
        clock.classList.toggle('soon', cd.soon)
      }
    }

    /** Repaints one card in place: no other row is touched; the field being typed in and its caret are kept. */
    private paintPoll(seq: number): void {
      const row = this.msgs.querySelector<HTMLElement>(`.ch-prow[data-seq="${seq}"]`)
      const old = row?.querySelector<HTMLElement>(':scope > .ch-poll')
      const card = this.cardFor(seq)
      if (!row || !old || !card) return
      const a = document.activeElement
      const held = a instanceof HTMLElement && old.contains(a) ? a : undefined
      const back = held && this.pollFocusOf(held)
      const next = this.pollCardEl(card)
      old.replaceWith(next)
      this.nameRow(row, card)
      back?.(row)
    }

    /** The keyboard's place in a poll's row, read before it is drawn again: gives it (and the caret) to the same place of the new row. */
    private pollFocusOf(held: HTMLElement): (row: HTMLElement) => void {
      const key = held.dataset.key
      const caret = held instanceof HTMLInputElement ? [held.selectionStart, held.selectionEnd] as const : undefined
      return row => {
        const again = key !== undefined ? row.querySelector<HTMLElement>(`.ch-poll [data-key="${CSS.escape(key)}"]`) : null
        // What held the focus is gone (the reason's field after sending or Esc, an option of a card that closed): the card takes it.
        if (!again) { row.focus({ preventScroll: true }); return }
        again.focus({ preventScroll: true })
        if (again instanceof HTMLInputElement && caret?.[0] != null) again.setSelectionRange(caret[0], caret[1] ?? caret[0])
      }
    }

    private paintPolls(): void {
      for (const row of this.msgs.querySelectorAll<HTMLElement>('.ch-prow')) this.paintPoll(Number(row.dataset.seq))
    }

    private inputOf(seq: number): PollInput {
      let i = this.pollInput.get(seq)
      if (!i) this.pollInput.set(seq, (i = { text: '', base: '' }))
      return i
    }

    /** Opens the reason's field, with the text it starts from (absent: shuts it). */
    private setReason(input: PollInput, reasonFor?: number, text = ''): void {
      if (reasonFor === undefined) delete input.reasonFor
      else input.reasonFor = reasonFor
      input.text = input.base = text
    }

    /** What the field has, to put back if the vote that takes it fails; none when it is shut or empty. */
    private reasonOf({ reasonFor, text, base }: PollInput): ReasonDraft | undefined {
      return reasonFor !== undefined && text.trim() !== '' ? { reasonFor, text, base } : undefined
    }

    /** The person picks an option: it votes at once; the "não ok" asks its reason (highlighted, optional); a reason typed goes with it. */
    private chooseOption(seq: number, n: number): void {
      const c = this.cardFor(seq)
      if (!c?.canVote) return
      const input = this.inputOf(seq)
      const reason = this.reasonOf(input)
      if (c.mineOption === n && !reason && !isNoOption(c.kind, n)) return
      void this.votePoll(seq, n, reason)
      this.setReason(input, isNoOption(c.kind, n) && !reason ? n : undefined)
      this.paintPoll(seq)
      if (input.reasonFor !== undefined) this.msgs.querySelector<HTMLInputElement>(`.ch-prow[data-seq="${seq}"] .ch-pr-in`)?.focus({ preventScroll: true })
    }

    /** Opens the reason's field (menu "Votar com motivo…"): on her vote, or waiting for her to pick an option. */
    private openReason(seq: number): void {
      const c = this.cardFor(seq)
      if (!c?.canVote) return
      const input = this.inputOf(seq)
      // A reason already being written stays.
      if (input.reasonFor === undefined || !reasonChanged(input)) this.setReason(input, c.mineOption ?? 0, c.mineReason)
      this.paintPoll(seq)
      this.msgs.querySelector<HTMLInputElement>(`.ch-prow[data-seq="${seq}"] .ch-pr-in`)?.focus({ preventScroll: true })
    }

    /** Votes, with the reason taken out of its field; it goes back there when the vote fails. */
    private async votePoll(seq: number, option: number, reason?: ReasonDraft): Promise<void> {
      if (this.inert() || this.disposed) return
      const input = this.inputOf(seq)
      const done = this.work.begin('vote', 'voto em andamento')
      input.pending = option
      this.paintPoll(seq)
      try {
        const r = await this.ask<{ poll: PollOpenView; result?: PollState['result']; closedAt?: string }>('vote', { poll: seq, vote: option, ...(reason ? { reason: reason.text.trim() } : {}) })
        if (this.disposed) return
        // The answer may come before the event: the card already shows it (the event repeats it, which changes nothing).
        const held = this.pollStates.get(seq)
        if (!held?.result) this.pollStates.set(seq, r.result ? { seq, result: r.result, ...(r.closedAt ? { closedAt: r.closedAt } : {}) } : { seq, open: r.poll })
        const c = this.cardFor(seq)
        const text = c?.options.find(o => o.n === option)?.text
        if (text !== undefined) this.announce(`Você votou em ${text}.`)
      } catch (e) {
        if (this.disposed) return
        // Another one typed meanwhile joins it: neither is lost.
        if (reason) Object.assign(input, reason, input.reasonFor !== undefined && reasonChanged(input) ? { text: `${reason.text} ${input.text}` } : {})
        this.toast(pollRefusalText((e as { code?: string }).code))
      } finally {
        done()
        delete input.pending
        if (!this.disposed) { this.paintPoll(seq); this.syncPollTimer() }
      }
    }

    /** Sends the reason typed on the vote she already has (or on the option the field waits for). */
    private sendReason(seq: number): void {
      const c = this.cardFor(seq)
      const input = this.inputOf(seq)
      const n = input.reasonFor || c?.mineOption
      if (!c?.canVote || n === undefined || n === 0) { this.toast('Escolha uma opção para votar com o motivo.'); return }
      const reason = this.reasonOf(input)
      this.setReason(input)
      void this.votePoll(seq, n, reason)
    }

    private closeReason(seq: number): void {
      this.setReason(this.inputOf(seq))
      this.paintPoll(seq)
    }

    /** Closes a poll before its time (its author, or the person): she is asked first. */
    private async closePoll(seq: number): Promise<void> {
      const c = this.cardFor(seq)
      if (!c?.canClose) return
      const a = await host.ask(closePollDialog(c)).catch(() => undefined)
      // The dialog gave the focus back to nothing (or to the page): the card takes it, unless the person went somewhere else.
      const back = (): void => {
        setTimeout(() => {
          const f = document.activeElement
          if (!this.disposed && (f === null || f === document.body)) this.focusPoll(seq)
        }, 60)
      }
      if (a?.choice !== 'close' || this.disposed) { back(); return }
      try {
        const r = await this.ask<{ result: PollState['result']; closedAt: string }>('poll-close', { poll: seq })
        if (r.result && !this.pollStates.get(seq)?.result) { this.pollStates.set(seq, { seq, result: r.result, closedAt: r.closedAt }); this.paintPoll(seq); this.syncPollTimer() }
      } catch (e) {
        this.toast(pollRefusalText((e as { code?: string }).code))
      }
      back()
    }

    /** The card's row takes the keyboard focus (nothing scrolls unless it is out of view). */
    private focusPoll(seq: number): void {
      const row = this.msgs.querySelector<HTMLElement>(`.ch-prow[data-seq="${seq}"]`)
      row?.focus({ preventScroll: true })
      row?.scrollIntoView({ block: 'nearest' })
    }

    /** The menu of a card (right click, "⋯"): the votes with their numbers, the reason, close, and copy. Read only keeps copy. */
    private openPollMenu(seq: number, x: number, y: number): void {
      const c = this.cardFor(seq)
      const line = this.timeline.lines.find(l => l.seq === seq)
      if (!c || !line) return
      const ref = `${this.answer?.channel.name ?? this.channelId}#${seq}`
      // After the menu closes the focus goes back to the card it was opened from (like a speech's menu).
      this.menuReturn = { seq, until: Date.now() + JOIN_FOCUS_MS }
      const rows: ContextMenuRow[] = [{ heading: `Enquete de ${c.author} · ${c.clock}` }]
      if (c.canVote) {
        for (const o of c.options) rows.push({ id: `channels.vote:${o.n}`, icon: '', label: `Votar "${o.text}"`, hint: String(o.n), checked: c.mineOption === o.n, run: () => this.chooseOption(seq, o.n) })
        rows.push({ id: 'channels.vote-reason', icon: '', label: 'Votar com motivo…', hint: 'M', run: () => this.openReason(seq) })
      }
      if (c.canClose) {
        rows.push('sep')
        rows.push({ id: 'channels.close-poll', icon: ICON.close, label: 'Encerrar agora…', hint: c.mineAuthor ? 'autora ou você' : 'você', danger: true, run: () => { void this.closePoll(seq) } })
      }
      rows.push('sep')
      rows.push({ id: 'channels.copy-question', icon: 'clipboard-text', label: 'Copiar pergunta', run: () => this.copy(c.question) })
      rows.push({ id: 'channels.copy-ref', icon: 'clipboard-text', label: 'Copiar referência', hint: ref, run: () => this.copy(ref) })
      host.menu(x, y, rows as ContextMenuEntry[])
    }

    /** The card: question, options with bar and count, who voted for what, who is missing, the clock; read only when it cannot be voted. */
    private pollCardEl(c: PollCard): HTMLElement {
      const closed = c.state === 'closed'
      const box = el('div', `ch-poll${closed ? ' done' : ''}`)
      box.dataset.seq = String(c.seq)
      box.dataset.state = c.state
      const ph = el('div', 'ch-ph')
      const tag = el('span', `ch-ptag${closed ? ' done' : ''}`)
      tag.append(glyph(closed ? 'check' : 'checks'), closed ? 'fechada' : 'enquete')
      ph.append(tag, el('span', 'ch-pkind', c.kindLabel))
      if (c.waitsYou) ph.append(el('span', 'ch-pwaits', 'espera seu voto'))
      const clock = el('span', `ch-pclock${c.soon ? ' soon' : ''}`)
      clock.dataset.closes = String(c.closesAt)
      clock.append(glyph(closed ? 'lock' : 'clock'), el('span', 't', c.clock))
      const more = this.actionBtn('ch-pmore', 'Mais ações da enquete', 'dots-three', () => {
        const b = more.getBoundingClientRect()
        this.openPollMenu(c.seq, b.left, b.bottom)
      })
      more.setAttribute('aria-haspopup', 'menu')
      more.dataset.key = 'more'
      ph.append(clock, more)
      box.append(ph, el('p', 'q', c.question))
      const input = this.pollInput.get(c.seq)
      const unsent = !c.canVote && input?.reasonFor !== undefined && reasonChanged(input) ? [this.unsentReasonEl(c, input)] : []
      if (c.unknown) { box.append(el('div', 'ch-pmiss', 'Esta enquete fechou há muito tempo: o resultado não está mais à mão.'), ...unsent); return box }
      const list = el('div', 'ch-popts')
      list.setAttribute('role', 'group')
      list.setAttribute('aria-label', c.canVote ? 'Opções: teclas 1 a ' + c.options.length + ' votam' : 'Opções')
      for (const o of c.options) {
        const row = c.canVote ? el('button', 'ch-opt') : el('div', 'ch-opt ro')
        if (row instanceof HTMLButtonElement) {
          row.type = 'button'
          row.setAttribute('aria-pressed', String(o.mine))
          row.addEventListener('click', ev => { ev.stopPropagation(); this.chooseOption(c.seq, o.n) })
        }
        if (o.mine) row.classList.add('mine')
        if (o.winner) row.classList.add('win')
        row.dataset.n = String(o.n)
        row.dataset.key = `opt${o.n}`
        const bar = el('span', 'bar')
        bar.style.width = `${o.pct}%`
        const faces = el('span', 'faces')
        for (const v of o.voters) {
          const f = el('span', 'ch-face')
          f.append(...this.faceOf(v.mine ? USER : v.id, v.name))
          f.title = v.reason ? `${v.name}: "${v.reason}"` : v.name
          faces.append(f)
        }
        row.append(bar, el('kbd', 'k', String(o.n)), el('span', 'lab', o.text), faces, el('span', 'n', String(o.count)))
        row.setAttribute('aria-label', `${o.text}: ${o.count} ${o.count === 1 ? 'voto' : 'votos'}${o.voters.length ? ` (${o.voters.map(v => v.name).join(', ')})` : ''}${o.mine ? '. Seu voto.' : ''}`)
        list.append(row)
      }
      box.append(list)
      // Open voting: who voted for what and why, in words (the faces are only the count's company; narrow hides them).
      const whys = c.options.flatMap(o => o.voters.filter(v => v.reason).map(v => ({ o, v })))
      for (const { o, v } of whys) box.append(el('div', 'ch-why', `${v.name} (${o.text}): "${v.reason}"`))
      if (c.canVote && input?.reasonFor !== undefined) box.append(this.reasonEl(c, input))
      box.append(...unsent)
      const prog = el('div', 'ch-prog')
      const track = el('span', 'track')
      const fill = el('i', '')
      fill.style.width = `${c.progress}%`
      if (closed) fill.classList.add(c.tie ? 'tie' : 'full')
      track.append(fill)
      prog.append(el('span', 'ch-ptext', c.progressText), track)
      box.append(prog)
      if (c.missing.length > 0) {
        const miss = el('div', 'ch-pmiss')
        miss.append(closed ? 'Sem resposta: ' : 'Faltam: ')
        c.missing.forEach((m, i) => {
          if (i > 0) miss.append(' · ')
          miss.append(el('b', '', m.you ? 'Você' : m.name))
          if (m.why) miss.append(` (${m.you ? 'não respondeu' : m.why})`)
        })
        box.append(miss)
      }
      return box
    }

    /** The reason's field: one line, up to 140 characters; under the "não ok" it asks with emphasis and may stay empty. */
    private reasonEl(c: PollCard, input: PollInput): HTMLElement {
      const no = input.reasonFor !== undefined && isNoOption(c.kind, input.reasonFor)
      const box = el('div', `ch-reason${no ? ' ask' : ''}`)
      const field = el('input', 'ch-pr-in')
      field.type = 'text'
      field.maxLength = POLL_REASON_MAX
      field.value = input.text
      field.dataset.key = 'reason'
      field.placeholder = no ? 'Por que não? (opcional, mas ajuda quem perguntou)' : input.reasonFor === 0 ? 'Escreva o motivo e escolha uma opção' : 'Motivo (opcional)'
      field.setAttribute('aria-label', 'Motivo do voto, opcional, até 1000 caracteres')
      const count = el('small', 'ch-pr-n', `${input.text.length} / ${POLL_REASON_MAX}`)
      field.addEventListener('input', () => { input.text = field.value; count.textContent = `${field.value.length} / ${POLL_REASON_MAX}` })
      field.addEventListener('keydown', ev => {
        ev.stopPropagation()
        if (ev.key === 'Enter') { ev.preventDefault(); this.sendReason(c.seq) }
        else if (ev.key === 'Escape') { ev.preventDefault(); this.closeReason(c.seq) }
      })
      const send = el('button', 'ch-btn primary', 'Enviar')
      send.type = 'button'
      send.dataset.key = 'send'
      send.addEventListener('click', ev => { ev.stopPropagation(); this.sendReason(c.seq) })
      box.append(field, count, send)
      return box
    }

    /** A reason that can no longer go (the poll or the channel closed): the person still reads it, copies it or lets it go. */
    private unsentReasonEl(c: PollCard, input: PollInput): HTMLElement {
      const box = el('div', 'ch-reason')
      const field = el('input', 'ch-pr-in')
      field.type = 'text'
      field.readOnly = true
      field.value = input.text
      field.dataset.key = 'reason'
      field.title = 'Este motivo não foi enviado'
      field.setAttribute('aria-label', 'Motivo do voto que não foi enviado')
      field.addEventListener('keydown', ev => ev.stopPropagation()) // the card's own keys
      const drop = el('button', 'ch-btn', 'Descartar')
      drop.type = 'button'
      drop.dataset.key = 'drop'
      drop.addEventListener('click', ev => { ev.stopPropagation(); this.closeReason(c.seq) })
      box.append(field, el('small', '', 'não enviado'), drop)
      return box
    }

    /** The sums a page of the history brings replace the held ones of its messages. */
    private absorb(page: Pick<HistoryPage, 'lines' | 'reactions'>): void {
      const sums = new Map((page.reactions ?? []).map(r => [r.seq, r.tallies] as const))
      for (const l of page.lines) {
        if (l.kind !== 'message') continue
        const t = sums.get(l.seq)
        if (t) this.tallies.set(l.seq, t)
        else this.tallies.delete(l.seq)
      }
    }

    /** What the newest page shows in the conversation, to tell whether another one changes it. */
    private keyOfPage({ channel: _, doing: __, ...rows }: HistoryPage): string { return JSON.stringify(rows) }

    /** The page says who is at something now, all of them; what was heard since it was asked is newer. */
    private takeDoing(told: NonNullable<HistoryPage['doing']>): void {
      this.doing = new Map(told.map(({ member, name, text }) => [member, { name, text }]))
      for (const [member, now] of this.heardDoing) if (now) this.doing.set(member, now); else this.doing.delete(member)
    }

    private async catchUp(): Promise<void> {
      if (this.waitsForEyes()) return
      const asked = ++this.catchAsked
      this.catching++
      try {
        const page = await this.ask<HistoryPage>('history', { limit: PAGE_SIZE })
        if (this.disposed || !this.loaded) return
        // In the same drawing as the page's lines: one that brings a speech no longer has its wait. An older house says nothing of it.
        const wasDoing = JSON.stringify([...this.doing])
        if (asked > this.catchTaken) {
          this.catchTaken = asked
          if (page.doing) this.takeDoing(page.doing)
        }
        const key = this.keyOfPage(page)
        const onlyDoing = key === this.pageKey && page.last === this.timeline.last && JSON.stringify([...this.doing]) !== wasDoing
        this.pageKey = key
        // Counted in lines held, not in `seq`s: a reaction takes a number and is not news.
        const before = this.timeline.last
        const heldFirst = this.timeline.lines[0]?.seq
        this.timeline = mergeNewest(this.timeline, page)
        this.noteFloor(heldFirst, page.last)
        this.absorb(page)
        this.absorbPolls(page)
        this.setPins(page.pins ?? [])
        this.absorbReaders(page)
        this.quiet.clear()
        if (!this.stick) this.unread += this.timeline.lines.filter(l => l.seq > before).length
        // A page from afar often brings only another thought: the waiting speeches alone are touched.
        if (onlyDoing) this.paintWaits(); else this.paintMsgs()
        if (this.stick && !(onlyDoing && this.find.isFiltering())) this.scrollEnd()
        this.paintNewBar()
        this.checkSeen()
      } catch { /* the next line asks again */ } finally {
        if (--this.catching === 0 && this.loaded) this.heardDoing.clear()
      }
    }

    // ---------- scroll ----------

    private visible(): boolean { return this.msgs.clientHeight > 0 }

    private scrollEnd(): void {
      if (this.visible()) this.msgs.scrollTop = this.msgs.scrollHeight
      else this.pendingScroll = 'end'
    }

    private toEnd(): void {
      this.stick = true
      this.unread = 0
      this.farUp = false
      this.scrollEnd()
      this.paintNewBar()
      this.checkSeen()
    }

    /**
     * The bar's click: with lines for her unseen, first to the first of them (centred); once it is on screen, or when it is not held,
     * to the end (which is where they are seen).
     */
    private onBar(): void {
      if (this.barText().ask) {
        // A poll that waits for her vote comes first: its card is brought into view, marked for a moment and takes the focus; the
        // bar stays until she votes (or it closes). Otherwise to the speech the oldest ask is on; once it is on screen the ask is seen.
        const owed = marks.owedOf(this.channelId)[0]
        const card = owed ? this.msgs.querySelector<HTMLElement>(`.ch-prow[data-seq="${owed.seq}"]`) : null
        if (card) {
          card.scrollIntoView({ block: 'center' })
          card.classList.add('ch-flash')
          setTimeout(() => card.classList.remove('ch-flash'), 1800)
          card.focus({ preventScroll: true })
          this.onScroll()
          return
        }
        const ask = marks.asksOf(this.channelId)[0]
        const row = ask ? this.msgs.querySelector<HTMLElement>(`.ch-msg[data-seq="${ask.on}"]`) : null
        if (row) {
          row.scrollIntoView({ block: 'center' })
          row.classList.add('ch-flash')
          setTimeout(() => row.classList.remove('ch-flash'), 1800)
          this.onScroll()
        }
        return
      }
      const first = marks.of(this.channelId).firstToMe
      const row = first === undefined ? null : this.msgs.querySelector<HTMLElement>(`.ch-msg[data-seq="${first}"]`)
      if (row) {
        const r = row.getBoundingClientRect()
        const v = this.msgs.getBoundingClientRect()
        if (r.top < v.top || r.bottom > v.bottom) { row.scrollIntoView({ block: 'center' }); return }
      }
      this.jumpEnd()
    }

    /** The jump to the end: glides when less than two screens lie below, goes straight when more do; the count goes and it follows again. */
    private jumpEnd(): void {
      const m = this.msgs
      const smooth = this.visible() && jumpBehavior(m.scrollTop, m.clientHeight, m.scrollHeight) === 'smooth'
      this.stick = true
      this.unread = 0
      this.farUp = false
      this.gliding = smooth
      if (smooth) m.scrollTo({ top: m.scrollHeight, behavior: 'smooth' }); else this.scrollEnd()
      this.paintNewBar()
      this.checkSeen()
    }


    private isRow(e: Element): e is HTMLElement {
      return e instanceof HTMLElement && e.dataset.seq !== undefined && (e.classList.contains('ch-msg') || e.classList.contains('ch-gone') || e.classList.contains('ch-prow'))
    }

    private anchorRow(seq: string): HTMLElement | undefined {
      for (const k of Array.from(this.msgs.children)) if (this.isRow(k) && k.dataset.seq === seq) return k
      return undefined
    }

    /** Index of the first child whose bottom is under the view's top (binary search: the rows are one column, in order). Reads only. */
    private firstInView(viewTop: number): number {
      const kids = this.msgs.children
      let lo = 0
      let hi = kids.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (kids[mid]!.getBoundingClientRect().bottom > viewTop) hi = mid; else lo = mid + 1
      }
      return lo
    }

    /** The first speech in view and its distance under the view's top; nothing at the end (it follows the end instead). */
    private takeAnchor(): { el: HTMLElement; off: number } | undefined {
      if (this.stick || !this.visible()) return undefined
      const top = this.msgs.getBoundingClientRect().top
      const kids = this.msgs.children
      for (let i = this.firstInView(top); i < kids.length; i++) {
        const k = kids[i]!
        if (this.isRow(k)) return { el: k, off: k.getBoundingClientRect().top - top }
      }
      return undefined
    }

    /** Puts the view back so the anchor sits at the distance it had: what grew or shrank above it does not move what she reads. */
    private anchorBack(a: { el: HTMLElement; off: number } | undefined): void {
      if (!a || !a.el.isConnected || !this.visible()) return
      const d = a.el.getBoundingClientRect().top - this.msgs.getBoundingClientRect().top - a.off
      if (Math.abs(d) >= 0.5) this.msgs.scrollTop += d
    }

    private onScroll(): void {
      if (!this.visible()) return
      const m = this.msgs
      // The filtered conversation is the search's own view: it keeps neither the pane's scroll memory nor its seen marks.
      if (this.find.isFiltering()) { if (m.scrollTop <= TOP_SLACK_PX) void this.loadOlder(); return }
      this.lastTop = m.scrollTop
      this.stick = stickAfterScroll(this.stick, this.handledHeight, m.scrollTop, m.clientHeight, m.scrollHeight)
      // A glide to the end is under way: the pane is at the end until it arrives (or the person takes over).
      if (this.gliding) { if (m.scrollHeight - m.scrollTop - m.clientHeight <= 1) this.gliding = false; else this.stick = true }
      this.farUp = !this.stick && isFarUp(m.scrollTop, m.clientHeight, m.scrollHeight)
      this.anchor = this.takeAnchor()
      if (this.stick && this.unread > 0) this.unread = 0
      this.paintNewBar()
      this.checkSeen()
      if (m.scrollTop <= TOP_SLACK_PX) void this.loadOlder()
    }

    /** Opens the members' box or keeps it as the pane's width says (members-rules.ts). */
    private widthOfMembers(rule = membersOnWidth): void {
      const next = rule({ open: this.membersOpen, touched: this.membersTouched, seen: this.membersSeen }, this.element.clientWidth, MEMBERS_TOP_PX)
      this.membersOpen = next.open
      this.membersSeen = next.seen
    }

    /**
     * Marks the pane as seen once it was painted with a size that fits the window (a hidden window draws no frames). A stale one
     * is left unseen: the dock's relayout resizes the pane and asks again.
     */
    private seeMembers(): void {
      if (this.membersSeen || this.membersFrame !== undefined || this.element.clientWidth <= 0) return
      this.membersFrame = requestAnimationFrame(() => {
        this.membersFrame = requestAnimationFrame(() => {
          this.membersFrame = undefined
          const was = this.membersOpen
          const right = (this.element.closest('.dv-dockview') ?? this.element).getBoundingClientRect().right
          this.widthOfMembers((s, width, topPx) => membersOnPaint(s, width, topPx, right, window.innerWidth))
          if (this.membersOpen !== was) this.paintSide()
        })
      })
    }

    private onResize(): void {
      const narrow = this.element.clientWidth > 0 && this.element.clientWidth < NARROW_PX
      this.element.classList.toggle('narrow', narrow)
      // The pills fold behind "+N" sooner in the narrow composition: the speeches are drawn again when it flips (the focus is kept).
      if (narrow !== this.rxNarrow) { this.rxNarrow = narrow; if (host.pair) this.composer.commandsChanged(!narrow); if (this.loaded) this.paintMsgs() }
      this.paintBar()
      this.fitHead()
      const top = this.element.clientWidth > 0 && this.element.clientWidth < MEMBERS_TOP_PX
      this.element.classList.toggle('ch-mtop', top)
      this.widthOfMembers()
      this.seeMembers()
      this.paintSide()
      this.handledHeight = this.msgs.clientHeight
      const vis = this.visible()
      const shown = vis && !this.wasVisible
      this.wasVisible = vis
      if (vis && this.stripStale && !this.due) this.paintStrip()
      if (!vis) return
      if (shown && this.loaded && this.armDivider()) this.paintMsgs()
      if (shown) { this.readStaleRounds(); this.onAgentsChanged() }
      // First time it has a size (the tab was hidden, or the pane was just rebuilt): put it where the person left it.
      if (this.pendingScroll !== undefined) {
        // Not before there is something to scroll: a fresh pane waits for its first page.
        if (!this.loaded && this.timeline.lines.length === 0) return
        const to = this.pendingScroll
        this.pendingScroll = undefined
        this.msgs.scrollTop = to === 'end' ? this.msgs.scrollHeight : to
      } else if (shown) {
        // A hidden pane loses its scroll (and a repaint while hidden resets it): what it was reading is `lastTop`, the end is `stick`.
        this.msgs.scrollTop = this.stick ? this.msgs.scrollHeight : this.lastTop
      } else if (this.stick) this.msgs.scrollTop = this.msgs.scrollHeight
      this.checkSeen()
      this.flushReveal()
    }

    // ---------- the strip of another extension ----------

    /** Draws the strip as its provider has it now; nothing when what it shows is the same. */
    private paintStrip(): void {
      this.stripStale = false
      let s: ChannelStrip | undefined
      try { s = host.strip?.of(this.channelId, this.within) } catch (e) { console.error(`channel strip of ${this.channelId}: the provider failed; the header goes on without a strip`, e) }
      this.strip = s
      const key = stripKey(s)
      if (key === this.stripDrawn) return
      this.stripDrawn = key
      if (!s) {
        this.stripEl.replaceChildren()
        this.stripEl.remove()
        this.head.classList.remove('with-strip')
        return
      }
      const act = (what: string, run: () => void): void => {
        try { run() } catch (e) { console.error(`channel strip of ${this.channelId}: "${what}" failed in its provider`, e) }
      }
      const top = el('div', 'ch-strip-1')
      const flag = el('span', 'ch-strip-flag')
      flag.append(glyph('flag'), el('span', 'ch-strip-flag-t', s.flag))
      const title = el('button', 'ch-strip-t', s.title)
      title.type = 'button'
      title.title = STRIP_TEXT.open(s.title)
      title.addEventListener('click', () => { if (this.strip) act('open', this.strip.open) })
      top.append(flag, title)
      if (s.discuss) {
        const d = el('button', 'ch-strip-discuss')
        d.type = 'button'
        d.title = STRIP_TEXT.discussTitle
        d.append(glyph('chat-circle-dots'), el('span', '', STRIP_TEXT.discuss))
        d.addEventListener('click', () => { const run = this.strip?.discuss; if (run) act('discuss', run) })
        top.append(d)
      }
      const parts: HTMLElement[] = [top]
      const more = stripMore(s)
      if (s.now !== undefined || more) {
        const line = el('div', 'ch-strip-now')
        line.append(el('span', 'ch-strip-now-t', s.now ?? ''))
        if (more) {
          const plus = el('button', 'ch-strip-more', `+${more.count}`)
          plus.type = 'button'
          plus.title = STRIP_TEXT.others(more.count)
          plus.setAttribute('aria-haspopup', 'menu')
          if (more.hot) { const dot = el('span', 'ch-strip-hot'); dot.title = STRIP_TEXT.othersHot; plus.append(dot) }
          plus.addEventListener('click', () => {
            const cur = this.strip
            if (!cur?.switchTo) return
            const r = plus.getBoundingClientRect()
            const to = cur.switchTo
            host.menu(r.left, r.bottom, (cur.others ?? []).map(o => ({
              id: 'channels.strip-switch', icon: 'flag', label: o.title, run: () => act('switchTo', () => to(o.id)),
            })), plus)
          })
          line.append(plus)
        }
        parts.push(line)
      }
      this.stripEl.replaceChildren(...parts)
      if (this.stripEl.parentElement !== this.head) this.head.append(this.stripEl)
      this.head.classList.add('with-strip')
    }

    // ---------- paint ----------

    private paint(): void {
      this.paintHead()
      this.paintMsgs()
      this.paintMembers()
      this.paintSide()
      this.paintMuteBar()
      this.paintNewBar()
      this.paintFoot()
      if (this.loaded && this.pendingScroll !== undefined && this.visible()) this.onResize()
    }

    private syncTitle(): void {
      if (!this.answer) return
      const title = has('channelMark') ? channelLabel(this.answer.channel) : this.answer.channel.name
      if (this.frame && this.frame.title() !== title) this.frame.setTitle(title)
    }

    /** Asks the commands to join an agent to this channel: they open straight on the agent picker. */
    private joinAgent(): void { void host.run(CMD.join, { channel: this.channelId }) }

    private isClosed(): boolean { return this.answer?.channel.closed !== undefined }

    /** The person commands this channel from this view, whoever owns it: the one answer every gesture on it and its members is drawn by (ownership.ts). */
    private commands(): boolean { return manages() && this.answer !== undefined && !this.ownerUnknown() && canModerate(this.answer.channel) }

    /** The channel is of another and this view manages: it offers to take it. Where the owner is not known, only to one who was muted or removed. */
    private mayTake(): boolean { return manages() && this.answer !== undefined && !this.hers() && (!this.ownerUnknown() || barredOf(this.answer.channel) !== undefined) }

    /** A channel of members whose owner nobody said (from afar, an old house): it is not taken for hers, nor for another's. */
    private ownerUnknown(): boolean { return has('members') && this.answer !== undefined && ownerIdNow(this.answer.channel) === undefined }

    /** The channel is the person's: her role, and giving it. She may be muted or removed there too. */
    private hers(): boolean { return this.answer !== undefined && !this.ownerUnknown() && isHers(this.answer.channel) }

    /** "Tornar-me dono deste canal": asked first, then the give of the channel to herself. */
    private async takeChannel(): Promise<void> {
      if (!this.answer || !this.mayTake()) return
      const c = this.answer.channel, owner = ownerNow(c)
      const a = await host.ask(takeDialog({ channel: c.name, owner: owner.kind === 'agent' ? owner.name : 'Quem era dono', closed: c.closed !== undefined })).catch(() => undefined)
      if (a?.choice === 'take') void host.run(CMD.give, { channel: this.channelId, agent: GIVE_SELF })
    }

    /** Nothing changes here: the channel is closed, or the view only reads (the host's `readOnly`). */
    private still(): boolean { return readOnly || this.isClosed() }

    /** She takes no part in the conversation: nothing changes here, or she was removed from it (she still commands it: `commands`). */
    private inert(): boolean { return this.still() || barredOf(this.answer?.channel) === 'removed' }

    /** Where the box would be: why she does not speak, her way back, and beside it the way to own the channel where it is of another. The box waits outside the page, with what she typed. */
    private barredNote(state: 'muted' | 'removed'): HTMLElement {
      const { channel, members } = this.answer!
      const by = channel.person?.by, owner = ownerNow(channel)
      const name = by === undefined ? undefined : owner.kind === 'agent' && owner.id === by ? owner.name : members.find(m => m.id === by)?.name
      const text = barredText(state, name)
      const held = this.composerSlot.querySelector<HTMLElement>('.ch-barred')
      const key = `${state}|${text}|${this.mayTake()}`
      if (held?.dataset.key === key) return held
      const note = el('div', 'ch-barred')
      note.dataset.key = key
      note.setAttribute('role', 'status')
      note.append(glyph(state === 'muted' ? 'speaker-slash' : 'eye'), el('span', 'ch-barred-t', text))
      if (manages()) {
        const back = el('button', 'ch-btn ch-barred-back', state === 'muted' ? PANE_TEXT.unmuteMe : PANE_TEXT.comeBack)
        back.type = 'button'
        back.addEventListener('click', () => { void host.run(state === 'muted' ? CMD.unmute : CMD.join, { channel: this.channelId, agent: USER }) })
        note.append(back)
      }
      if (this.mayTake()) {
        const take = el('button', 'ch-btn ch-barred-take', PANE_TEXT.take)
        take.type = 'button'
        take.prepend(glyph('crown-simple'))
        take.setAttribute('aria-haspopup', 'dialog')
        take.addEventListener('click', () => { void this.takeChannel() })
        note.append(take)
      }
      return note
    }

    /**
     * An open channel that is known to have nobody in it. A view that only reads never says so: its empty state is the way to
     * bring someone in, a gesture it does not have. Nor does a broadcast: it has no fixed members (noMessages is its empty state).
     */
    private noMembers(): boolean { return manages() && !this.isBroadcast() && this.answer !== undefined && !this.isClosed() && this.answer.members.length === 0 }

    /** A broadcast where nothing was said yet: at most system lines. */
    private noMessages(): boolean { return this.isBroadcast() && !this.timeline.more && !this.timeline.lines.some(l => l.kind === 'message' || l.kind === 'poll') }

    private actionBtn(className: string, label: string, icon: Parameters<typeof glyph>[0], run: () => void): HTMLButtonElement {
      const b = el('button', className)
      b.type = 'button'
      b.title = label
      b.setAttribute('aria-label', label)
      b.append(glyph(icon))
      b.addEventListener('click', ev => { ev.stopPropagation(); run() })
      return b
    }

    /** An accent button of the bar: icon always, its text only while `labeled` (see paintBar). */
    private primaryBtn(className: string, label: string, icon: Parameters<typeof glyph>[0], run: () => void): HTMLButtonElement {
      const b = this.actionBtn(`ch-act ch-primary ${className}`, label, icon, run)
      b.append(el('span', 'ch-lbl', label))
      return b
    }

    /** The accent "Chamar agente…" of the bar: the view's own button, or the tab bar's pin. */
    private joinAnchor(): HTMLElement | undefined { return this.tabBar ? this.barPin('join') : this.joinBtn }

    /** The rows of the channel's menu the tab's bar shows pinned while the person wrote no pins (channelMenu's `pin`). */
    private barRows(paneId: string): ContextMenuRow[] {
      return this.menuRows(paneId).filter(r => r !== 'sep' && !('heading' in r) && r.pin !== undefined)
    }

    /**
     * The tab bar's "⋯": the tab menu (`tabRows`) whole, its rows keeping the pin only where the bar has it by default (the
     * channel's pinned rows and Espiar; the core's link and close are rows here, not pins).
     */
    private barMenu(paneId: string): ContextMenuEntry[] {
      const own = new Set(this.barRows(paneId).flatMap(r => (r !== 'sep' && !('heading' in r) && r.id !== undefined ? [r.id] : [])))
      const keep = (rows: readonly ContextMenuEntry[]): ContextMenuEntry[] => rows.map((r): ContextMenuEntry => {
        if (r === 'sep') return r
        const { pin, ...rest } = r
        const children = Array.isArray(r.children) ? { children: keep(r.children as ContextMenuEntry[]) } : {}
        return { ...rest, ...(pin !== undefined && r.id !== undefined && (own.has(r.id) || r.id === PEEK_ID) ? { pin } : {}), ...children } as ContextMenuEntry
      })
      return keep(host.tabRows?.(paneId) ?? [])
    }

    /** What the tab bar's pins show changed (a count, a disabled lock, the search open, join or reopen): draw them again, once per change. */
    private refreshTabBar(): void {
      const bar = this.tabBar
      const paneId = this.frame?.kind === 'pane' ? this.frame.id : undefined
      if (!bar || paneId === undefined) return
      const sig = JSON.stringify(this.barRows(paneId).map(r => r !== 'sep' && !('heading' in r) ? [r.id, r.label, r.disabled, r.checked, r.tip] : r))
      if (sig === this.tabBarSig) return
      this.tabBarSig = sig
      const held = document.activeElement instanceof HTMLElement && this.bar.contains(document.activeElement) ? document.activeElement.dataset.id : undefined
      bar.refresh()
      // The accent changes face when the channel closes or reopens: the focus follows it (the pin that held it just went away).
      if (held === CHANNEL_MENU_ROW_ID.join && !this.barPin('join')) this.barPin('reopen')?.focus()
      else if (held === CHANNEL_MENU_ROW_ID.reopen && !this.barPin('reopen')) this.barPin('join')?.focus()
    }

    /** After the tab bar drew its pins: the pinned speeches' count on their pin, and the open boxes' state on theirs. */
    private decorateTabBar(): void {
      const pins = this.barPin('pins')
      if (pins) {
        pins.setAttribute('aria-haspopup', 'dialog')
        pins.setAttribute('aria-expanded', String(this.pinBox !== undefined))
        pins.classList.toggle('on', this.pinBox !== undefined)
        pins.append(el('span', 'ch-pins-badge', String(this.pins.length)))
      }
      const lock = this.barPin('reserve')
      if (lock) { lock.setAttribute('aria-haspopup', 'dialog'); lock.setAttribute('aria-expanded', String(this.reserveBox !== undefined)) }
    }

    private buildBar(): void {
      this.bar.setAttribute('role', 'toolbar')
      this.bar.setAttribute('aria-label', 'Ações do canal')
      // The same menu as the tab's (right click): the bar shows what is frequent, the "⋯" opens the whole list. In a tab of the
      // app the bar is the app's action bar: every icon of it is a row of the channel's menu pinned there (channelMenu's `pin`,
      // CHANNEL_BAR_PINS), the person may unpin any, and the "⋯" holds them all with the tab menu (`tabRows`; Espiar pinned by the core).
      const paneId = this.frame?.kind === 'pane' ? this.frame.id : undefined
      const tabBar = paneId !== undefined && host.actionBar && host.tabRows ? host.actionBar({
        surface: { id: PANE_BAR_SURFACE_ID, label: PANE_BAR_SURFACE_LABEL },
        label: 'Ações da guia do canal',
        moreLabel: PANE_TEXT.more,
        moreClass: 'ch-act ch-more',
        entries: () => this.barRows(paneId) as ContextMenuEntry[],
        tabRows: () => host.tabRows?.(paneId) ?? [],
        // The core's bar rows leave the headings out; the channel's own lines (owner, count, kind) head its "⋯" as they head the tab's menu.
        // The "⋯" lists the tab menu in its own order and groups, as the tab's right click does; the pins it marks are the bar's
        // (the channel's pinned rows and Espiar), so it lights no pin the bar does not draw. A pinned group opens its own rows.
        openMenu: (x, y, opener, rows) => host.menu(x, y, [...this.menuHeadings(paneId), ...dropLeadingSeps(opener.classList.contains('ch-more') ? this.barMenu(paneId) : rows ?? [])] as ContextMenuEntry[], opener, PANE_BAR_SURFACE),
        onRefresh: () => this.decorateTabBar(),
      }) : undefined
      this.tabBar = tabBar
      if (tabBar) {
        this.moreBtn = tabBar.element
        this.bar.append(tabBar.element)
        this.paintBar()
        return
      }
      // Embedded, or where the app is not (the remote web client): the view's own buttons and the plain "⋯" of the frame's menu,
      // which lists the same channelMenu rows.
      this.joinBtn = this.primaryBtn('ch-join', PANE_TEXT.joinMenu, 'user-plus', () => this.joinAgent())
      this.reopenBtn = this.primaryBtn('ch-reopen', PANE_TEXT.reopen, 'arrow-counter-clockwise', () => { void host.run(CMD.reopen, { channel: this.channelId }) })
      const members = el('button', 'ch-act on')
      members.type = 'button'
      members.title = PANE_TEXT.members
      members.setAttribute('aria-label', PANE_TEXT.members)
      members.setAttribute('aria-pressed', 'true')
      members.setAttribute('aria-controls', this.side.id)
      members.append(glyph('users'))
      members.addEventListener('click', () => this.toggleMembers())
      this.membersBtn = members
      const pins = el('button', 'ch-act ch-pins-btn')
      pins.type = 'button'
      pins.hidden = this.pins.length === 0
      pins.setAttribute('aria-haspopup', 'dialog')
      pins.setAttribute('aria-expanded', 'false')
      pins.setAttribute('aria-label', PIN_TEXT.btnAria(this.pins.length))
      pins.title = PIN_TEXT.btnAria(this.pins.length)
      const pinsCount = el('span', 'ch-pins-badge', String(this.pins.length))
      pins.append(glyph('push-pin'), pinsCount)
      pins.addEventListener('click', ev => { ev.stopPropagation(); this.togglePinBox() })
      this.pinsBtn = pins
      this.pinsCount = pinsCount
      const find = this.actionBtn('ch-act ch-find-btn', FIND_TEXT.headBtn, 'magnifying-glass', () => this.toggleFind())
      find.setAttribute('aria-pressed', String(this.find.isOpen()))
      find.classList.toggle('on', this.find.isOpen())
      this.findBtn = find
      const end = this.actionBtn('ch-act ch-end', PANE_TEXT.toEnd, 'arrow-line-down', () => this.toEnd())
      this.endBtn = end
      const more = this.actionBtn('ch-act ch-more', PANE_TEXT.more, 'dots-three', () => this.openMenu(more))
      more.setAttribute('aria-haspopup', 'menu')
      // A view that only reads, or only converses, has no menu of the channel (its rows are gestures of managing it).
      more.hidden = !manages()
      this.moreBtn = more
      this.reserveBtn = this.actionBtn('ch-act ch-reserve-btn', RESERVE_TEXT.btn, 'lock-key', () => this.toggleReserveBox())
      this.reserveBtn.title = RESERVE_TEXT.btnTip
      this.reserveBtn.setAttribute('aria-haspopup', 'dialog')
      this.reserveBtn.setAttribute('aria-expanded', 'false')
      // Fixed places, left to right: the dynamic one (pins) first, then the lock, the add (join and reopen share one place: never both
      // drawn), the members, the others, the menu. The bar is right-anchored: what appears or goes at the left never moves what is right of it.
      // The members' toggle only where the view keeps a column.
      const own = host.pair?.places?.(this.channelId)?.actions
      if (own) this.bar.append(own)
      this.bar.append(pins, this.reserveBtn, this.joinBtn, this.reopenBtn, ...(this.columned() ? [members] : []), end, find, more)
      this.paintBar()
    }

    private toggleFind(): void { if (this.find.isOpen()) this.find.close(); else this.find.open() }

    private openMenu(opener: HTMLElement): void {
      if (!this.frame) return
      const r = opener.getBoundingClientRect()
      this.frame.showMenu(r.left, r.bottom, opener)
    }

    /** After "Tirar" emptied the list the row that held the focus is gone: the focus goes to the accent "Juntar agente…". */
    private focusJoinIfEmptied(): void {
      if (this.joinFocusUntil === 0) return
      if (Date.now() > this.joinFocusUntil) { this.joinFocusUntil = 0; return }
      if (!this.noMembers()) return
      this.joinFocusUntil = 0
      const a = document.activeElement
      // Only when the focus is lost or still in this pane: never take it from something the person went to.
      if (a === null || a === document.body || this.element.contains(a)) this.joinAnchor()?.focus()
    }

    private isNarrow(): boolean { return this.element.classList.contains('narrow') }

    /** What the bar shows now: the accent gesture and whether it carries text (not in the narrow composition, not in the empty state). */
    private barState(): PaneSnapshot['actions'] {
      const known = this.answer !== undefined
      const primary: PaneSnapshot['actions']['primary'] = !known || !this.commands() ? 'none'
        : !this.isClosed() ? (this.isBroadcast() ? 'none' : 'join')
        : this.answer!.channel.desk === undefined ? 'reopen' : 'none'
      // The add's place has one width per mode (CSS), the same for join and reopen, so the lock beside it never moves when the channel closes.
      // In the app's tab the accent is the bar's highlight pin: it carries its text in the wide composition with somebody in the
      // channel (channels.css), until the bar, short of room, gives it up.
      const pin = this.tabBar && primary !== 'none' ? this.barPin(primary) : undefined
      const labeled = this.tabBar ? pin !== undefined && pin.dataset.text === 'true' && !pin.classList.contains('ab-compact') && !this.noMembers() && !this.isNarrow()
        : !this.isNarrow() && (primary === 'reopen' || (primary === 'join' && !this.noMembers()))
      return { primary, labeled, more: true, toEnd: true }
    }

    private paintBar(): void {
      const s = this.barState()
      const held = document.activeElement
      if (this.joinBtn) { this.joinBtn.hidden = s.primary !== 'join'; this.joinBtn.classList.toggle('labeled', s.labeled) }
      if (this.reopenBtn) { this.reopenBtn.hidden = s.primary !== 'reopen'; this.reopenBtn.classList.toggle('labeled', s.labeled) }
      if (this.endBtn) this.endBtn.hidden = !s.toEnd
      if (this.moreBtn) this.moreBtn.hidden = !manages()
      // The empty state says "Chamar agente" once, in the body: the bar's accent keeps its place but shows only its icon (channels.css).
      this.element.classList.toggle('empty-channel', this.noMembers())
      if (this.reserveBtn) this.paintReserveBtn()
      else if (this.reserveBox && !this.mayReserve()) this.closeReserveBox(false)
      this.refreshTabBar()
      // The accent changes face when the channel closes or reopens: the focus follows it (the button that held it just went away).
      if (held && held === this.joinBtn && this.joinBtn.hidden && this.reopenBtn && !this.reopenBtn.hidden) this.reopenBtn.focus()
      else if (held && held === this.reopenBtn && this.reopenBtn.hidden && this.joinBtn && !this.joinBtn.hidden) this.joinBtn.focus()
    }

    /** The lock is always in the bar where the bar has actions; when she cannot start one it is disabled and its title says why and what to do. */
    private paintReserveBtn(): void {
      const b = this.reserveBtn
      if (!b) return
      b.hidden = !(this.commands() && host.actionBar !== undefined)
      const why = this.reserveWhy()
      b.disabled = why !== undefined
      b.title = why === undefined ? RESERVE_TEXT.btnTip : RESERVE_TEXT.why[why]
      if (this.reserveBox && !this.mayReserve()) this.closeReserveBox(false)
    }

    /** Why the lock is disabled (one cause, the first that holds), or undefined when she may start a reserved conversation. */
    private reserveWhy(): keyof typeof RESERVE_TEXT.why | undefined {
      const a = this.answer
      if (a === undefined) return 'loading'
      if (a.channel.closed !== undefined) return 'closed'
      if (a.channel.reserved !== undefined) return 'reserved'
      if (a.members.length === 0) return 'noMembers'
      return undefined
    }

    /** The person may start a reserved conversation here: the app's view (it can deafen), an open channel with members, none lasting. */
    private mayReserve(): boolean {
      const a = this.answer
      return a !== undefined && this.commands() && host.actionBar !== undefined && a.channel.closed === undefined && a.channel.reserved === undefined && a.members.length > 0
    }

    /** The names of who hears the reserved conversation (besides her), in the members' order. */
    private heardNames(): string[] {
      const heard = this.answer?.channel.reserved?.heard ?? []
      return (this.answer?.members ?? []).filter(m => heard.includes(m.id)).map(m => m.name).sort(compareNames)
    }

    /**
     * Decision 6: among `heard`, who has its desk commanded by an agent that does not hear: that agent may read its screen.
     * The members' answer carries each one's commander (one map read per member in the daemon): nothing is asked here.
     */
    private screenReaders(heard: readonly string[]): Array<{ commander: string; member: string }> {
      return (this.answer?.members ?? []).flatMap(m => (heard.includes(m.id) && m.commander && !heard.includes(m.commander.id) ? [{ commander: m.commander.name, member: m.name }] : []))
    }

    /** The header's band while a reserved conversation lasts: who hears, the alert of decision 6, and "Encerrar". */
    private paintBand(): void {
      const r = this.answer?.channel.reserved
      const on = r !== undefined && this.answer?.channel.closed === undefined
      // A reserve nobody hears is the "surdo" strip's (paintFlip); the band is for the one with agents who hear.
      this.paintFlip()
      const band = on && r.heard.length > 0
      this.band.hidden = !band
      this.element.classList.toggle('reserved', on)
      if (!band) { this.band.replaceChildren(); return }
      const readers = this.screenReaders(r.heard)
      const kids: Array<Node | string> = [glyph('lock-key'), el('span', 'ch-reserve-band-t', RESERVE_TEXT.band(this.heardNames()))]
      if (readers.length) {
        const warn = el('span', 'ch-reserve-alert')
        warn.title = RESERVE_TEXT.alert(readers)
        warn.setAttribute('aria-label', RESERVE_TEXT.alert(readers))
        warn.append(glyph('warning'))
        kids.push(warn)
      }
      const end = el('button', 'ch-reserve-end', RESERVE_TEXT.end)
      end.type = 'button'
      end.title = RESERVE_TEXT.endTip
      end.addEventListener('click', () => this.endReserve())
      kids.push(end)
      this.band.replaceChildren(...kids)
    }

    /** The strip under the header while the channel is calado or surdo: one click undoes each. Drawn again only when what it shows changed. */
    private paintFlip(): void {
      const c = this.answer?.channel
      const items = c ? flipStrip(c) : []
      const key = flipKey(items)
      if (key === this.flipDrawn) return
      this.flipDrawn = key
      this.flipEl.hidden = items.length === 0
      this.flipEl.replaceChildren(...items.map(i => {
        const row = el('div', 'ch-flip-row')
        const undo = el('button', 'ch-flip-undo', i.undo)
        undo.type = 'button'
        undo.addEventListener('click', () => this.flip(i.id))
        row.append(glyph(i.id === 'quiet' ? 'speaker-slash' : 'ear-slash'), el('span', 'ch-flip-t', i.text), undo)
        return row
      }))
    }

    /** "Calar" / "Ensurdecer" and their undo: the request each state asks for; a refusal shows the daemon's own sentence. */
    private flip(id: 'quiet' | 'deafen'): void {
      const c = this.answer?.channel
      if (!c) return
      const req = flipRequest(id, id === 'quiet' ? c.quiet !== undefined : isDeaf(c))
      const failed = id === 'quiet' ? FLIP_TEXT.quietFailed : FLIP_TEXT.deafenFailed
      void this.ask(req.name, req.args).then(() => this.refreshMembers(), (e: unknown) => this.toast((e as { message?: string }).message || failed))
    }

    private endReserve(): void {
      void this.ask('unreserve').then(() => this.refreshMembers(), () => this.toast(RESERVE_TEXT.endFailed))
    }

    private toggleReserveBox(): void {
      if (this.reserveBox) this.closeReserveBox(true)
      else this.openReserveBox()
    }

    /**
     * The choice of who hears: a box under the header (like the pins'), each member a checkbox, none ticked (she alone by default),
     * the alert of decision 6 as the ticks change, and "Iniciar". Esc, a press outside or "Cancelar" close it.
     */
    private openReserveBox(): void {
      if (this.reserveBox || this.disposed || !this.answer || !this.mayReserve()) return
      const box = el('div', 'ch-reservebox')
      box.setAttribute('role', 'dialog')
      box.setAttribute('aria-label', RESERVE_TEXT.title)
      box.dataset.freezes = ''
      const list = el('div', 'ch-rb-list')
      list.setAttribute('role', 'group')
      list.setAttribute('aria-label', RESERVE_TEXT.pick)
      for (const m of this.answer.members) {
        const row = el('label', 'ch-rb-row')
        const tick = el('input', 'ch-rb-tick')
        tick.type = 'checkbox'
        tick.value = m.id
        // One the person deafened does not hear even if ticked (it stays deafened): the row says so and cannot be ticked.
        tick.disabled = m.deafened === true
        row.append(tick, el('span', 'ch-rb-name', m.name), ...(m.deafened ? [el('span', 'ch-role mute', RESERVE_TEXT.deafened)] : []))
        list.append(row)
      }
      const alert = el('div', 'ch-rb-alert')
      alert.setAttribute('role', 'alert')
      alert.hidden = true
      const ticked = (): string[] => [...list.querySelectorAll<HTMLInputElement>('input.ch-rb-tick:checked')].map(t => t.value)
      const paintAlert = (): void => {
        const readers = this.screenReaders(ticked())
        alert.hidden = readers.length === 0
        alert.textContent = readers.length ? RESERVE_TEXT.alert(readers) : ''
      }
      list.addEventListener('change', paintAlert)
      const start = el('button', 'ch-rb-start', RESERVE_TEXT.start)
      start.type = 'button'
      const cancel = el('button', 'ch-rb-cancel', RESERVE_TEXT.cancel)
      cancel.type = 'button'
      const foot = el('div', 'ch-rb-foot')
      foot.append(cancel, start)
      box.append(el('div', 'ch-rb-title', RESERVE_TEXT.title), el('p', 'ch-rb-lead', RESERVE_TEXT.lead), el('div', 'ch-rb-pick', RESERVE_TEXT.pick), list, alert, foot)
      cancel.addEventListener('click', () => this.closeReserveBox(true))
      start.addEventListener('click', () => {
        const heard = ticked()
        this.closeReserveBox(false)
        void this.ask('reserve', { heard }).then(() => this.refreshMembers(), () => this.toast(RESERVE_TEXT.failed))
      })
      box.addEventListener('keydown', ev => {
        if (ev.key !== 'Escape') return
        ev.preventDefault(); ev.stopPropagation()
        this.closeReserveBox(true)
      })
      const onDown = (ev: Event): void => {
        if (!(ev.target instanceof Node) || box.contains(ev.target) || this.reserveAnchor()?.contains(ev.target)) return
        this.closeReserveBox(false)
      }
      document.addEventListener('pointerdown', onDown, true)
      this.reserveBox = { box, off: () => document.removeEventListener('pointerdown', onDown, true) }
      this.reserveAnchor()?.setAttribute('aria-expanded', 'true')
      this.body.append(box)
      ;(list.querySelector<HTMLInputElement>('input.ch-rb-tick:not(:disabled)') ?? start).focus()
    }

    /** Closes the choice; `back`: the focus returns to the bar's button. */
    private closeReserveBox(back: boolean): void {
      const r = this.reserveBox
      if (!r) return
      this.reserveBox = undefined
      r.off()
      r.box.remove()
      const anchor = this.reserveAnchor()
      anchor?.setAttribute('aria-expanded', 'false')
      if (back) anchor?.focus()
    }

    /** The lock the reserve box belongs to: the bar's pin in the app's tab (else its "⋯"), the view's own button elsewhere. */
    private reserveAnchor(): HTMLElement | undefined {
      return this.tabBar ? this.barPin('reserve') ?? this.moreBtn : this.reserveBtn
    }

    private paintHead(): void {
      this.paintBar()
      this.paintBand()
      // The header is drawn anew: a stop of it that had the focus (the count, the owner) gets it back, or the keyboard falls to the body.
      const active = document.activeElement
      const focused = active instanceof HTMLElement && this.titleBox.contains(active) ? (active.classList.contains('ch-count') ? '.ch-count' : '.ch-ident-link') : undefined
      this.paintTitle()
      if (focused) this.titleBox.querySelector<HTMLElement>(focused)?.focus({ preventScroll: true })
      this.fitHead()
    }

    /**
     * Fits "3 membros · dono: Fulano" in the narrow header's one line: when it is short the count goes whole (countFits), and then only
     * the owner's name is cut (channels.css, `.no-count`). All in one go, before anything is painted.
     */
    private fitHead(): void {
      const line = this.headLine
      if (!line || this.disposed) return
      const { sub, count, owner } = line
      sub.classList.remove('no-count')
      if (!this.isNarrow() || !(sub.clientWidth > 0)) return
      const css = getComputedStyle(owner)
      const before = parseFloat(css.marginLeft) || 0, after = parseFloat(css.marginRight) || 0
      const room = sub.getBoundingClientRect()
      if (countFits(owner.getBoundingClientRect().right + after - room.left, room.width)) return
      sub.classList.add('no-count')
      // What "dono: " takes: the owner has the rest of the line.
      sub.style.setProperty('--ch-lead', `${owner.getBoundingClientRect().left - before - room.left}px`)
      // A count that opened the members' box and had the keyboard hands it to what is still there.
      if (!count.contains(document.activeElement)) return
      const next = owner.classList.contains('ch-ident-link') ? owner : this.membersBtn ?? this.barPin('members') ?? this.moreBtn
      next?.focus({ preventScroll: true })
    }

    private paintTitle(): void {
      this.titleBox.replaceChildren()
      this.headLine = undefined
      if (!this.answer) { this.titleBox.append(glyph('chats-circle'), el('span', 'ch-name-title', this.frame?.title() ?? '')); return }
      const h = headerOf(this.answer)
      if (!has('members')) {
        // A conversation of two: the other one's name, and the way out when there is one (no count, no owner).
        this.titleBox.append(glyph('chats-circle'), el('span', 'ch-name-title', has('channelMark') ? h.title : this.answer.channel.name))
        const after = host.pair?.places?.(this.channelId)?.sub?.()
        if (after) { const s = el('span', 'ch-sub', after); s.title = after; this.titleBox.append(s) }
        const back = this.backBtn('ch-btn ch-pair-back')
        if (back) this.titleBox.append(back)
        return
      }
      const sub = el('span', 'ch-sub')
      // A broadcast has no members: it counts the agents its messages reached.
      const count = this.isBroadcast() ? agentsCount(reachedAgents(this.timeline.lines)) : membersCount(this.answer.members.length, this.answer.channel)
      const unknown = this.ownerUnknown()
      // The count and its " · " are one piece, which the narrow header hides whole (fitHead).
      const counted = el('span', 'ch-sub-count')
      if (this.columned()) {
        if (unknown) sub.append(count)
        else { counted.append(`${count} · `); sub.append(counted, 'dono: ') }
      } else {
        // The count opens the members' box over the conversation ("Membros de #canal"), from which agents are also called.
        const b = el('button', 'ch-count', count)
        b.type = 'button'
        b.title = PANE_TEXT.membersBox
        b.setAttribute('aria-haspopup', 'dialog')
        // Its name says what the narrow strip said: how many, how many calados, how many do not hear now.
        b.setAttribute('aria-label', foldAria({ ...foldOf(this.answer), label: count }, false))
        b.addEventListener('click', ev => { ev.stopPropagation(); this.openMembers() })
        counted.append(b)
        // Who does not hear now stays in sight beside the count (the box lists them; the count's name already says it to a reader).
        const warn = hearWarn(this.answer)
        this.hearWaiting = warn !== undefined
        if (warn) {
          const w = el('span', 'ch-role warn ch-count-warn')
          w.title = warn.title
          w.setAttribute('aria-hidden', 'true')
          w.append(glyph('warning'), warn.label)
          counted.append(' ', w)
        }
        counted.append(' · ')
        sub.append(counted, 'dono: ')
      }
      if (!unknown) {
        const owner = this.identityEl(h.ownerId ?? USER, 'ch-oname', h.ownerName)
        hueStyle(owner, h.ownerHue)
        sub.classList.add('owned')
        sub.append(owner)
        this.headLine = { sub, count: counted, owner }
      }
      if (h.closed) sub.append(el('span', 'ch-sub-closed', ' · encerrado'))
      this.titleBox.append(glyph(h.closed ? 'lock' : 'chats-circle'), el('span', 'ch-name-title', h.title), sub)
      if (h.closed) {
        // The narrow header keeps the subtitle as a second line; the state also rides beside the name as a chip (the wide one says it in the subtitle).
        const chip = el('span', 'ch-role ch-closed-chip')
        chip.append(glyph('lock'), 'encerrado')
        this.titleBox.append(chip)
      }
    }

    /** The column is drawn when the person has it open and somebody is in the channel (a lone "Você" says nothing). */
    private sideShown(): boolean { return has('members') && this.columned() && (this.membersHost !== undefined || this.membersOpen) && !this.nobodyListed() }

    /**
     * The view draws the members' box: the same box in every size, fixed to the right of the conversation with its height when there is
     * room, on top of it with a height limit when there is not (the core's rich box stays behind "Filtrar" of a long list).
     */
    private columned(): boolean { return true }

    /** Whether the person sees the "Membros" button: in the bar (the app's pane has none), not hidden and not holding its place. */
    private membersBtnShown(): boolean {
      if (this.tabBar) return this.barPin('members') !== undefined
      const b = this.membersBtn
      return b !== undefined && this.bar.contains(b) && !b.hidden && !b.classList.contains('ch-held')
    }

    /** Nobody is in the channel, open or closed: the column and the "Membros" button have nothing to say. */
    private nobodyListed(): boolean { return this.answer !== undefined && this.answer.members.length === 0 }

    private paintSide(): void {
      const shown = this.sideShown()
      this.side.hidden = !shown
      // A column in another host leaves the conversation the whole width; showing it is that host's (no "Membros" button here).
      this.element.classList.toggle('members-off', !shown || this.membersHost !== undefined)
      if (this.membersBtn) {
        // Nobody listed: the place is held, invisible and out of reach (focus, reader), so the icons at its left do not jump when somebody joins.
        const held = this.nobodyListed() && this.membersHost === undefined
        this.membersBtn.hidden = this.membersHost !== undefined || !has('members')
        this.membersBtn.classList.toggle('ch-held', held)
        this.membersBtn.inert = held
        this.membersBtn.setAttribute('aria-hidden', String(held))
        if (held) this.membersBtn.tabIndex = -1; else this.membersBtn.removeAttribute('tabindex')
        this.membersBtn.classList.toggle('on', shown)
        this.membersBtn.setAttribute('aria-pressed', String(shown))
      }
      this.paintFold()
      this.handBatchNote()
    }

    /** The strip is drawn only in the narrow composition, with somebody in an open channel. */
    private foldShown(): boolean { return false }

    private paintFold(): void {
      const show = this.foldShown()
      this.fold.hidden = !show
      if (!show || !this.answer) return
      const f = foldOf(this.answer)
      const open = this.sideShown()
      this.fold.setAttribute('aria-expanded', String(open))
      this.fold.setAttribute('aria-label', foldAria(f, open))
      this.fold.classList.toggle('open', open)
      const kids: Array<Node | string> = []
      if (open) {
        kids.push(glyph('caret-down'), el('span', 'ch-fold-count', f.label), el('span', 'ch-fold-sp'), el('span', 'ch-fold-hint', 'recolher'))
      } else {
        const stack = el('span', 'ch-fold-stack')
        for (const k of f.marks) {
          const cells = this.cellsOf(k.id, k.name, { crown: k.crown, only: 'engine' })
          for (const x of cells) hueStyle(x, k.hue)
          stack.append(...cells)
        }
        kids.push(stack, el('span', 'ch-fold-count', f.label))
        if (f.muted > 0) {
          const mute = el('span', 'ch-role mute ch-fold-muted')
          mute.title = f.muted === 1 ? '1 calado' : `${f.muted} calados`
          mute.append(glyph('speaker-slash'), String(f.muted))
          kids.push(mute)
        }
        if (f.waiting > 0) {
          // A member that does not hear now stays visible while folded: a warning on the count.
          const warn = el('span', 'ch-role warn ch-fold-warn')
          warn.title = f.waiting === 1 ? '1 não ouve agora' : `${f.waiting} não ouvem agora`
          warn.append(glyph('warning'), String(f.waiting))
          kids.push(warn)
        }
        kids.push(el('span', 'ch-fold-sp'), glyph('caret-right'))
      }
      this.fold.replaceChildren(...kids)
    }

    /** "N novas para você" (the lines addressed to her, unseen) beats "N falas novas"; neither shows while reading the end. */
    private barText(): { text: string; me: boolean; ask?: true; far?: true; count?: number } {
      const m = marks.of(this.channelId)
      if (!this.stick && m.toMe > 0) return { text: forYouLabel(m.toMe), me: true }
      // A ❓/❌ of an agent on her speech asks her even at the end of the conversation (the speech may be far above).
      // A poll that waits for her vote asks her too, and says so in the same bar ("1 reação pede você · 1 enquete espera o seu voto").
      const asks = marks.asksOf(this.channelId).length
      const owed = marks.owedOf(this.channelId).length
      if (asks + owed > 0) return { text: waitsLabel(asks, owed), me: true, ask: true }
      if (this.stick) return { text: '', me: false }
      const jump = jumpPill(this.stick, this.unread, this.farUp)
      return { text: jump.count > 0 ? unreadLabel(jump.count) : '', me: false, count: jump.count, ...(jump.show && jump.count === 0 ? { far: true as const } : {}) }
    }

    /** Whether the speech `seq` is held and at least partly in view of the conversation. */
    /** A speech is on screen: in the conversation's view and not covered by anything of the tether (rowShownAt). */
    private onScreen(seq: number): boolean {
      const row = this.msgs.querySelector<HTMLElement>(`.ch-msg[data-seq="${seq}"]`)
      return !!row && this.rowShownAt(row) === true
    }

    /**
     * Whether the person sees a row: undefined when it is out of the conversation's view; else whether most of its probes
     * (view-model.ts seenProbes) find the conversation on top, not the docked card, a modal or another layer of the tether.
     */
    private rowShownAt(row: HTMLElement): boolean | undefined {
      const r = row.getBoundingClientRect()
      const v = this.msgs.getBoundingClientRect()
      const probes = seenProbes({ left: r.left, top: r.top, width: r.width, height: r.height }, { left: v.left, top: v.top, width: v.width, height: v.height })
      if (probes.length === 0) return undefined
      return rowShown(probes.map(p => { const hit = document.elementFromPoint(p.x, p.y); return hit !== null && this.msgs.contains(hit) }))
    }

    private paintNewBar(): void {
      const { text, me, far, count } = this.barText()
      this.newBar.hidden = text === '' && !far
      this.newBar.classList.toggle('me', me)
      // The plain jump (unread speeches, or far above the end with none) is a pill at the bottom right; the calls to her stay centred.
      this.newBar.classList.toggle('jump', !me)
      // The plain jump is a round grey button with an arrow; what came is the number on its corner ("99+" from a hundred).
      if (!me) this.newBar.setAttribute('aria-label', count ? `${text}. ${READ_TEXT.jumpEnd}` : READ_TEXT.jumpEnd); else this.newBar.removeAttribute('aria-label')
      const note = !me && count ? [el('span', 'ch-newbar-n', unreadBadge(count))] : []
      this.newBar.replaceChildren(glyph('arrow-line-down'), ...(me && text !== '' ? [document.createTextNode(text)] : note))
    }

    private paintMuteBar(): void {
      const text = this.answer ? muteBar(this.answer) : ''
      this.muteBox.hidden = text === ''
      this.muteBox.replaceChildren(...(text === '' ? [] : [glyph('speaker-slash'), el('span', '', text)]))
    }

    /** The busy state of an agent changed (told once per burst): who waits is read again, nothing else repaints. */
    onBusy(): void {
      if (this.disposed) return
      if (this.spoke.size > 0) this.spoke = stillSpoke(this.spoke, id => host.busy?.is(id) === true)
      this.paintThinking()
      this.settleTools()
    }

    private paintThinking(): void {
      const busy = host.busy
      const working = busy && this.answer && this.answer.channel.closed === undefined
        ? thinkingMembers(this.answer.members, id => busy.is(id), this.spoke)
        : []
      const offer = interruptOffered(working.length, this.canInterrupt())
      const doing = (id: string): string => { const w = busy?.words?.(id); return w === undefined ? THINKING_WORDS : ` ${w}` }
      const key = JSON.stringify([offer, ...working.map(m => [m.id, m.name, doing(m.id)])])
      if (key === this.thinkKey) return
      this.thinkKey = key
      this.thinkOffer = offer
      this.thinkEl.classList.toggle('on', working.length > 0)
      const ids = new Set(working.map(m => m.id))
      for (const [id, c] of this.chips) if (!ids.has(id)) { c.element.remove(); this.chips.delete(id) }
      const want: HTMLElement[] = working.map(m => this.chipOf(m.id, m.name, offer, doing(m.id)))
      if (working.length > 1) want.push(this.thinkMore)
      else this.thinkMore.remove()
      if (offer && working.length > 1) want.push(this.thinkAll)
      else this.thinkAll.remove()
      // Only what is out of place moves.
      want.forEach((e, i) => { if (this.thinkEl.children[i] !== e) this.thinkEl.insertBefore(e, this.thinkEl.children[i] ?? null) })
      this.paintStops()
      this.fitThinking()
    }

    /** The chip of an agent at work: its name in its hue, the words, and its own stop in a view that may interrupt. */
    private chipOf(id: string, name: string, offer: boolean, doing: string): HTMLElement {
      const had = this.chips.get(id)
      if (had && had.name === name && had.element.dataset.doing !== doing) {
        // Only the words change: the stop under the pointer stays the same button.
        had.element.dataset.doing = doing
        had.element.querySelector('.ch-work-words')?.replaceChildren(doing, el('span', 'ch-thinking-dots', '…'))
        had.widths = undefined
      }
      if (had && had.name === name && (had.stop !== undefined) === offer) return had.element
      had?.element.remove()
      const chip = el('span', 'ch-work')
      chip.dataset.agent = id
      // The words are seen, not read aloud (they change with every turn); the stop is a control like any other.
      const label = el('span', 'ch-work-label')
      label.setAttribute('aria-hidden', 'true')
      const who = el('span', 'ch-oname', name)
      hueStyle(who, hueOf(id))
      chip.dataset.doing = doing
      const words = el('span', 'ch-work-words', doing)
      words.append(el('span', 'ch-thinking-dots', '…'))
      label.append(who, words)
      chip.append(label)
      let stop: HTMLButtonElement | undefined
      if (offer) {
        stop = el('button', 'ch-stop') as HTMLButtonElement
        stop.type = 'button'
        stop.title = host.pair ? INTERRUPT_TEXT.pair : INTERRUPT_TEXT.one(name)
        stop.setAttribute('aria-label', INTERRUPT_TEXT.one(name))
        stop.append(glyph('stop-fill'))
        // The conversation of two has only this one to stop.
        stop.addEventListener('click', () => { void this.interrupt(id) })
        chip.append(stop)
      }
      this.chips.set(id, { name, element: chip, ...(stop ? { stop } : {}) })
      return chip
    }

    /** Fits the chips in the strip's one line (fitChips); each chip is measured once, when the strip has a size. */
    private fitThinking(): void {
      const strip = this.thinkEl
      if (this.disposed || this.chips.size === 0 || !(strip.clientWidth > 0)) return
      const chips = [...strip.children].flatMap(e => { const c = this.chips.get((e as HTMLElement).dataset.agent ?? ''); return c ? [c] : [] })
      const css = getComputedStyle(strip)
      const room = strip.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
      strip.classList.add('measure')
      for (const c of chips) c.element.hidden = false
      this.thinkMore.hidden = false
      this.thinkMore.textContent = `+${chips.length}`
      const fresh = chips.filter(c => c.widths === undefined)
      const width = (e: HTMLElement): number => e.getBoundingClientRect().width
      strip.classList.remove('bare')
      const full = fresh.map(c => width(c.element))
      strip.classList.add('bare')
      fresh.forEach((c, i) => { c.widths = { full: full[i]!, bare: width(c.element) } })
      const all = this.thinkAll.isConnected ? width(this.thinkAll) : 0
      const fit = fitChips(chips.map(c => c.widths!), room, { gap: parseFloat(css.columnGap) || 0, more: this.thinkMore.isConnected ? width(this.thinkMore) : 0, all })
      strip.classList.remove('measure')
      strip.classList.toggle('bare', !fit.words)
      chips.forEach((c, i) => { c.element.hidden = i >= fit.shown })
      const out = chips.slice(fit.shown).map(c => c.name)
      this.thinkMore.hidden = out.length === 0
      this.thinkMore.textContent = out.length > 0 ? `+${out.length}` : ''
      this.thinkMore.title = out.join(', ')
    }

    /** Whether a stop may be asked now: an agent's waits for its own and for everybody's; everybody's waits for any (a second key while the first is being answered would reach the agent twice). */
    private mayStop(agent?: string): boolean {
      return !this.stoppingAll && (agent === undefined ? this.stopping.size === 0 : !this.stopping.has(agent))
    }

    private paintStops(): void {
      for (const [id, c] of this.chips) if (c.stop) c.stop.disabled = !this.mayStop(id)
      this.thinkAll.disabled = !this.mayStop()
    }

    /** The view may stop the turns in this channel: the host says so (the app's, the Direto on the PC) and the channel is open. */
    private canInterrupt(): boolean {
      return !readOnly && this.answer !== undefined && this.answer.channel.closed === undefined && host.interrupts?.(this.channelId) === true
    }

    /**
     * Stops the turns of the members at work (or of `agent` alone, from its chip or its menu): the daemon's `interrupt`, the engine's own key.
     * The line it writes in the channel tells everyone; a passing notice says only what the line does not (who was left as they were).
     */
    private async interrupt(agent?: string): Promise<void> {
      if (!this.canInterrupt() || !this.mayStop(agent)) return
      if (agent === undefined) this.stoppingAll = true; else this.stopping.add(agent)
      this.paintStops()
      try {
        const note = interruptNote(await this.ask<InterruptResult>('interrupt', agent !== undefined ? { agent } : {}))
        if (note) this.toast(note)
      } catch (e) {
        this.toast(`${INTERRUPT_TEXT.failed}${e instanceof Error && e.message ? ` ${e.message}` : ''}`)
      } finally {
        if (agent === undefined) this.stoppingAll = false; else this.stopping.delete(agent)
        this.paintStops()
      }
    }

    private paintFoot(): void {
      this.paintThinking()
      // A closed channel says so and has no box; an open one has the box in `.ch-composer-slot` (the draft lives in the box, not here).
      const closed = this.answer?.channel.closed !== undefined
      this.foot.querySelector('.ch-closed')?.remove()
      if (closed) {
        this.thinkEl.after(el('div', 'ch-closed', 'Canal encerrado. A conversa fica guardada para leitura.'))
        this.composerSlot.replaceChildren()
        return
      }
      if (readOnly) {
        // Not a box turned off (it would look broken): a calm line where the box would be, saying where to answer.
        if (!this.composerSlot.querySelector('.ch-follow')) {
          const note = el('div', 'ch-follow')
          note.append(glyph('eye'), el('span', '', FOLLOW_ONLY_TEXT))
          this.composerSlot.replaceChildren(note)
        }
        return
      }
      if (host.pair) {
        this.pairCard?.paint()
        if (host.pair.card(this.channelId)) this.ctlStrip?.closeCard()
        // A conversation that cannot be read here has no box (the conversation says why and shows the way out).
        if (host.pair.degraded(this.channelId) !== undefined) { this.composerSlot.replaceChildren(); return }
        this.mountControls()
      }
      if (!this.answer) return
      const barred = barredOf(this.answer.channel)
      if (barred) {
        const note = this.barredNote(barred)
        if (this.composerSlot.firstChild !== note) this.composerSlot.replaceChildren(note)
        return
      }
      // While a reserved conversation lasts the box addresses only who hears it (the others get nothing anyway).
      const reserved = this.answer.channel.reserved
      const talkable = reserved ? this.answer.members.filter(m => reserved.heard.includes(m.id)) : this.answer.members
      this.composer.setReserved(reserved && this.answer.channel.closed === undefined ? { text: RESERVE_TEXT.band(this.heardNames()), end: () => this.endReserve() } : undefined)
      this.composer.setMembers(has('members') ? talkable.map(m => m.name) : [])
      this.composer.setAddressing(has('addressing'))
      // A conversation of two speaks to the other one by name.
      this.composer.setPartner(has('addressing') ? undefined : this.answer.members[0]?.name)
      this.composer.setMarks(new Map(memberRows(this.answer, undefined, noDesk).flatMap((m): Array<[string, string]> =>
        m.muted ? [[m.name, MENTION_TEXT.muted]] : m.tone === 'wait' ? [[m.name, MENTION_TEXT.deaf]] : [])))
      // The "@" list draws who every member is (also homonyms: it is what tells them apart).
      this.composer.setIdentities(talkable.map(m => ({ id: m.id, type: this.typeOf(m.id), ident: identityOfAgent(m.id, m.name) })))
      // A broadcast has no fixed members: its box speaks to the target of the packs (only where the host draws them).
      this.composer.setAudience(this.isBroadcast() ? (host.broadcast ? 1 : 0) : this.answer.members.length)
      this.paintTarget()
      if (this.composerSlot.firstChild !== this.composer.element) this.composerSlot.replaceChildren(this.composer.element)
      if (!this.boxWanted) return
      this.boxWanted = false
      const asked = this.boxAsked
      this.boxAsked = false
      // Only while the person is still here: the keyboard is never taken from another place (from a button she pressed to open
      // this view, it is: she asked for the box).
      const at = document.activeElement
      const typing = at instanceof HTMLElement && (at.tagName === 'INPUT' || at.tagName === 'TEXTAREA' || at.isContentEditable)
      if (at === null || at === document.body || this.element.contains(at) || (asked && !typing)) this.composer.focus()
    }

    private async say(text: string, to: string[], files?: FileSource[], reply?: number): Promise<void> {
      // In a reserved conversation the speech carries the audience the screen shows: the daemon refuses it when that changed.
      const c = this.answer?.channel
      if (c?.kind === 'broadcast') {
        // The target is the packs' (resolved by the daemon now); the type and the mode go with it. "para" has no place here.
        await this.ask('say', { text, target: this.targetSpec(), ...(this.bcKind === 'quick' ? { quick: true } : {}), mode: this.bcMode, ...(files?.length ? { files } : {}), ...(reply !== undefined ? { reply } : {}) })
        this.toEnd()
        return
      }
      const audRev = c?.reserved ? c.audRev ?? 0 : undefined
      try {
        // A conversation that quotes in the text (ChatShape.quoteAsText) carries the quoted words, not the record's reply.
        const answering = reply === undefined ? {} : shape.quoteAsText ? { quote: this.timeline.lines.find(l => l.seq === reply)?.body ?? '' } : { reply }
        await this.ask('say', { text, ...(audRev !== undefined ? { audRev } : {}), ...(to.length > 0 ? { to } : {}), ...(files?.length ? { files } : {}), ...answering })
      } catch (e) {
        if ((e as { code?: string }).code !== 'audience-changed') throw e
        void this.refreshMembers()
        throw new Error(RESERVE_TEXT.audienceChanged)
      }
      // She spoke: what was new is read.
      if (this.disposed) return
      if (this.dividerAt !== undefined) { this.dividerAt = undefined; this.paintMsgs() }
      this.toEnd()
    }

    /** `coming`: lines not said yet, taken as if they were the next ones (waitRows). */
    private rows(coming: readonly Line[] = []): Row[] {
      // A quick question's replies are its list under the owner's message, not speeches of the timeline.
      const hidden = this.isBroadcast() ? quickReplySeqs(this.timeline.lines) : undefined
      const lines = hidden?.size ? this.timeline.lines.filter(l => !hidden.has(l.seq)) : this.timeline.lines
      const ownerId = this.answer ? ownerIdNow(this.answer.channel) : undefined
      return rowsOf(coming.length > 0 ? [...lines, ...coming] : lines, {
        moderatorName: moderatorName(),
        ...(this.dividerAt !== undefined ? { newFrom: this.dividerAt } : {}),
        ...(marks.of(this.channelId).firstToMe !== undefined ? { firstToMe: marks.of(this.channelId).firstToMe! } : {}),
        ...(this.answer ? { idByName: idByName(this.answer) } : {}),
        ...(ownerId !== undefined ? { ownerId } : {}),
      })
    }

    rowsView(): Row[] { return this.rows() }
    /** The headings of the channel's menu (owner and count, the kind): the lines over its first row. */
    private menuHeadings(paneId: string): ContextMenuRow[] {
      const out: ContextMenuRow[] = []
      for (const e of this.menuRows(paneId)) { if (e === 'sep' || !('heading' in e)) break; out.push(e) }
      return out
    }
    /** The channel's one menu (the tab's and the bar's "⋯"): `channelMenu` is the only place that says which rows there are. */
    menuRows(paneId: string): ContextMenuRow[] {
      const answer = this.answer
      // Not loaded yet: the core's floor (link, close) is all the menu has.
      if (!answer) return []
      const channel = this.channelId
      const ask = (id: string) => (): void => { void host.run(id, { channel }) }
      // The star's state is the host's current list (the answer's channel may be older); no row where the host cannot star.
      const star = host.star ? { on: (host.channels().find(c => c.id === channel) ?? answer.channel).starred === true } : undefined
      const run: Record<ChannelMenuId, () => void> = {
        join: () => this.joinAgent(),
        members: () => (this.columned() ? this.toggleMembers() : this.openMembers()),
        toEnd: () => this.toEnd(),
        find: () => this.toggleFind(),
        pins: () => this.togglePinBox(),
        reserve: () => this.toggleReserveBox(),
        star: () => { if (star) void this.starChannel(!star.on) },
        notifyAll: () => host.notify?.set(channel, 'all'), notifyMine: () => host.notify?.set(channel, 'mine'), notifyOff: () => host.notify?.set(channel, 'off'),
        poll: () => this.openPollForm(),
        quiet: () => this.flip('quiet'), deafen: () => this.flip('deafen'),
        mute: ask(CMD.mute), unmute: ask(CMD.unmute), remove: ask(CMD.remove), close: ask(CMD.close), reopen: ask(CMD.reopen), rename: ask(CMD.rename), give: ask(CMD.give),
        take: () => { void this.takeChannel() },
        link: () => host.copyLink(paneId),
        channelLink: () => host.writeClipboard(channelUrl(channel)),
        move: () => host.movePane(paneId),
        closePane: () => host.closePane(paneId),
      }
      const rowOf = (e: ChannelMenuEntry): ContextMenuRow =>
        e === 'sep' || 'heading' in e ? e
          : { id: CHANNEL_MENU_ROW_ID[e.id], ...(CHANNEL_MENU_SAME_AS[e.id] ? { sameAs: CHANNEL_MENU_SAME_AS[e.id]! } : {}), ...(e.group ? { group: e.group } : {}), icon: e.icon, label: e.label, run: run[e.id], ...(e.danger ? { danger: true } : {}), ...(e.checked !== undefined ? { checked: e.checked } : {}), ...(e.disabled ? { disabled: true } : {}),
            ...(e.pin ? { pin: e.pin } : {}), ...(e.pinAt !== undefined ? { pinAt: e.pinAt } : {}), ...(e.tip ? { tip: e.tip } : {}), ...(e.hint ? { hint: e.hint } : {}) }
      // A broadcast's poll goes to the target: the same rule that turns the send button off.
      const reachesNobody = this.isBroadcast() ? !host.broadcast || this.reachOf(this.targetAgents())?.ids.length === 0 : undefined
      const entries = channelMenu(answer.channel, answer, {
        ...(reachesNobody !== undefined ? { reachesNobody } : {}), ...(this.ownerUnknown() ? { ownerUnknown: true as const } : {}),
        flip: this.commands() && host.actionBar !== undefined, ...(this.columned() ? { membersOpen: this.sideShown() } : {}), ...(star ? { star } : {}), ...(host.notify ? { notify: host.notify.get(channel) } : {}),
        pins: this.pins.length, findOpen: this.find.isOpen(),
        // The lock is where the bar has actions (the app's view), disabled with its cause while she cannot start one.
        ...(this.commands() && host.actionBar !== undefined ? { reserve: (() => { const why = this.reserveWhy(); return why === undefined ? {} : { why } })() } : {}),
      })
      if (this.kind === 'pane') return entries.map(rowOf)
      // Embedded: no tab to link, move or close (and no members' toggle when the column lives in the host); "Abrir como guia"
      // opens the channel's tab, or brings the one that exists forward (P3).
      // From afar there is no tab (no channel link to open one) and closing the channel is there only when the host says so.
      const omit = (id: ChannelMenuId): boolean => EMBED_OMITS.has(id) || (id === 'members' && this.membersHost !== undefined)
        || (!tabs && id === 'channelLink') || (!tabs && id === 'close' && host.manageAfar?.()?.close !== true)
        || (!tabs && (id === 'rename' || id === 'give') && !host.manageAfar?.())
      return entries.flatMap((e): ContextMenuRow[] => {
        if (e === 'sep' || 'heading' in e) return [rowOf(e)]
        if (omit(e.id)) return []
        return e.id === 'channelLink' ? [{ id: 'channels.open-as-tab', icon: 'arrow-square-out', label: OPEN_AS_TAB, run: () => host.follow({ kind: 'channel', id: channel }, { navigation: true }) }, rowOf(e)] : [rowOf(e)]
      })
    }

    /** Puts the star on this channel or takes it off (the menu's row); a refusal is told to the person. */
    private async starChannel(on: boolean): Promise<void> {
      const r = await host.star?.(this.channelId, on)
      if (r && 'refusal' in r) await host.ask(refusedDialog(STAR_TEXT.failed, r.refusal)).catch(() => undefined)
    }

    /** Opens the poll form above the speaking box (the box's button, `/enquete`, the palette and the "⋯" menu land here). */
    openPollForm(call?: string): Promise<void> {
      const before = this.composer.pollOpen()
      this.composer.openPoll()
      // A form that was open already is the person's own.
      if (call === undefined || before || !this.composer.pollOpen()) return Promise.resolve()
      return new Promise(done => { this.pollAsker = { call, done } })
    }

    private endPollAsker(): void {
      const asker = this.pollAsker
      this.pollAsker = undefined
      asker?.done()
    }

    private toggleMembers(): void { this.membersTouched = true; this.membersOpen = !this.membersOpen; this.paintSide() }

    /** The members' box of this channel (the command's, so the palette and this pane open the same one). */
    private openMembers(): void { void host.run(CMD.members, { channel: this.channelId }) }

    private paintMsgs(): void {
      if (this.press?.held) { this.bcWaits.msgs = true; return }
      this.bcWaits.msgs = false
      this.bcWaits.rounds.clear()
      const m = this.msgs
      // Emptying the box resets its scroll: while shown, what the person was reading is put back (the end is the caller's).
      const keepTop = this.visible() ? m.scrollTop : undefined
      // Reading above: the speech she is on and its distance from the top, read now (before anything is written).
      const reading = keepTop !== undefined && !this.stick ? this.takeAnchor() : undefined
      // A speech (or one of its pills) that holds the keyboard keeps it through the redraw: a new line must not throw the focus away.
      const held = document.activeElement instanceof HTMLElement && m.contains(document.activeElement) ? document.activeElement : undefined
      const heldSeq = held?.closest<HTMLElement>('.ch-msg')?.dataset.seq
      const heldWait = held?.closest<HTMLElement>('.ch-wait')?.dataset.agent
      const heldKey = held?.classList.contains('ch-pill') ? held.dataset.key : undefined
      // A poll's card too: the reason being typed (from afar every notice of the house draws the conversation again).
      const heldPoll = held?.closest<HTMLElement>('.ch-prow')?.dataset.seq
      const pollBack = held && heldPoll !== undefined ? this.pollFocusOf(held) : undefined
      // And a control of a broadcast's round, on either row.
      const heldAct = held?.closest('.bc-to, .bc-head, .bc-round') ? held.dataset.act : undefined
      m.replaceChildren()
      try { this.fillMsgs(m); this.paintWaits() } finally {
        if (keepTop !== undefined && this.visible()) {
          m.scrollTop = keepTop
          if (reading) {
            const again = this.anchorRow(reading.el.dataset.seq ?? '')
            if (again) { this.anchor = { el: again, off: reading.off }; this.anchorBack(this.anchor) }
          }
        }
      }
      if (heldSeq !== undefined) {
        const msg = m.querySelector<HTMLElement>(`.ch-msg[data-seq="${heldSeq}"]`)
        const again = heldKey !== undefined ? msg?.querySelector<HTMLElement>(`.ch-pill[data-key="${CSS.escape(heldKey)}"]`) : undefined
        ;(again ?? msg)?.focus({ preventScroll: true })
      }
      if (heldWait !== undefined) this.focusWaited(heldWait)
      const pollRow = pollBack && m.querySelector<HTMLElement>(`.ch-prow[data-seq="${heldPoll}"]`)
      if (pollRow) pollBack(pollRow)
      const round = heldAct !== undefined && m.querySelector<HTMLElement>(`[data-seq="${heldSeq ?? heldPoll}"]`)
      if (round) focusAct(round, heldAct, 'board')
      this.watchContent()
      this.find.painted()
    }

    /** The search changed what the conversation shows: only the matching speeches are drawn again, and 'end' reads them from the newest. */
    private paintFound(anchor: 'end' | 'keep'): void {
      this.paintMsgs()
      if (anchor === 'end' && this.visible()) this.msgs.scrollTop = this.msgs.scrollHeight
    }

    /** The search ended: the whole conversation is drawn and lands where the plan says (the selected speech in view, or where it was). */
    private leaveFind(plan: ExitPlan): void {
      if (this.disposed || plan.kind === 'stay') return
      this.paintMsgs()
      if (plan.kind === 'reveal') { void this.revealSeq(plan.seq); return }
      this.stick = plan.stick
      if (plan.stick) this.scrollEnd()
      else if (this.visible()) this.msgs.scrollTop = plan.scrollTop
      else this.pendingScroll = plan.scrollTop
      this.onScroll()
    }

    /**
     * While `stick` holds the pane stays at the end whenever the HEIGHT OF THE CONTENT changes (a repaint while hidden, fonts, a row
     * that grows), not only when the pane itself is resized or shown. Reading above (`stick` false) the speech she is on keeps its place.
     */
    private watchContent(): void {
      if (this.disposed) return
      this.contentRo ??= new ResizeObserver(() => {
        this.handledHeight = this.msgs.clientHeight
        if (this.disposed || this.pendingScroll !== undefined || !this.visible() || this.find.isFiltering()) return
        // Reading above: whatever changed height over the speech she is on is paid back, so the speech stays where it was.
        if (!this.stick) { this.anchorBack(this.anchor); return }
        const m = this.msgs
        if (m.scrollHeight - (m.scrollTop + m.clientHeight) > 1) m.scrollTop = m.scrollHeight
      })
      this.contentRo.disconnect()
      for (const child of Array.from(this.msgs.children)) this.contentRo.observe(child)
      // The conversation's own height too: the poll form (or a long draft) grows above the box and takes room from it.
      this.contentRo.observe(this.msgs)
    }

    onDoing(ev: DoingEvent): void {
      if (this.disposed) return
      const now = ev.text === null ? null : { name: ev.name, text: ev.text }
      // The page being read may predate it: it goes over the page's (takeDoing).
      if (!this.loaded || this.catching > 0) this.heardDoing.set(ev.member, now)
      if (!this.loaded) return
      const had = this.doing.get(ev.member)
      if (now) this.doing.set(ev.member, now); else this.doing.delete(ev.member)
      // Only the words changed: nothing else of the waiting speech is touched (a click or the focus on its identity goes on).
      const drawn = this.waits.get(ev.member)
      if (now && drawn && had?.name === now.name) { drawn.words.textContent = now.text; return }
      this.paintWaits()
      if (this.stick && this.pendingScroll === undefined && !this.find.isFiltering()) this.scrollEnd()
    }

    /** Who spoke is no longer waited for: called before the speech is drawn, so the two are never on the screen together. */
    private endWait(l: Line): void {
      if (l.kind !== 'message' && l.kind !== 'poll') return
      if (!this.loaded || this.catching > 0) this.heardDoing.set(l.from.seat, null)
      if (this.loaded) this.doing.delete(l.from.seat)
    }

    /** The speeches being waited for, as `rowsOf` would draw them if they came now, in this order: with no header where they would have none, and the day's line when it turned. */
    private waitRows(): Row[] {
      if (this.doing.size === 0 || !this.loaded || this.find.isFiltering()) return []
      const at = new Date().toISOString()
      const last = this.timeline.lines.at(-1)
      const rows = this.rows([...this.doing].map(([member, { name }], i): Line => ({
        seq: -1 - i, at, kind: 'message', from: { id: member, name, role: 'member', seat: member }, body: '',
        // To whom it will speak is not known yet: to the same as its speech right before, when there is one.
        ...(last?.from.seat === member && last.to ? { to: last.to } : {}),
      })))
      const first = rows.findIndex(r => r.kind === 'say' && r.seq < 0)
      return rows.slice(rows[first - 1]?.kind === 'day' ? first - 1 : first)
    }

    /**
     * The speeches being waited for, after the conversation and before the person's held ones. They are no speeches yet: no
     * `.ch-msg` and no `data-seq` (what reacts, answers, searches, counts and walks goes by those), and not read aloud. One that is
     * drawn already is not moved nor built again.
     */
    private paintWaits(): void {
      const rows = this.waitRows()
      if (rows.length === 0 && this.waits.size === 0) return
      const m = this.msgs
      const held = document.activeElement instanceof HTMLElement && m.contains(document.activeElement) ? document.activeElement.closest<HTMLElement>('.ch-wait')?.dataset.agent : undefined
      const had = new Map(this.waits)
      this.waits.clear()
      this.waitDay?.remove()
      this.waitDay = undefined
      const want: HTMLElement[] = []
      for (const r of rows) {
        if (r.kind === 'day') {
          this.waitDay = this.rowEl(r)
          this.waitDay.setAttribute('aria-live', 'off')
          want.push(this.waitDay)
        } else if (r.kind === 'say') {
          const text = this.doing.get(r.authorId)?.text ?? ''
          const key = JSON.stringify([r.name, r.continued, r.crown])
          const old = had.get(r.authorId)
          const w = old?.key === key ? old : { key, ...this.waitEl(r) }
          if (w.words.textContent !== text) w.words.textContent = text
          this.waits.set(r.authorId, w)
          want.push(w.el)
        }
      }
      for (const [id, w] of had) if (this.waits.get(id) !== w) w.el.remove()
      let next = m.querySelector<HTMLElement>(':scope > .ch-pend')
      for (const e of want.reverse()) {
        if (e.parentElement !== m || e.nextElementSibling !== next) m.insertBefore(e, next)
        this.contentRo?.observe(e)
        next = e
      }
      if (held !== undefined) this.focusWaited(held)
    }

    /** The keyboard was on the identity of a waiting speech that was drawn again: it goes to that identity, or to the one of the speech that came in its place, or to the conversation. */
    private focusWaited(id: string): void {
      const place = this.waits.get(id)?.el ?? this.walkLines().at(-1)
      const ident = place?.querySelector<HTMLElement>(`:scope > .ch-who > .ch-ident-link[data-agent="${CSS.escape(id)}"]`) ?? this.msgs
      if (ident !== document.activeElement) ident.focus({ preventScroll: true })
    }

    /** A waiting speech: the shell of a speech (rowEl) with what its author is doing where the text will be, and the room of the foot. */
    private waitEl(r: Extract<Row, { kind: 'say' }>): { el: HTMLElement; words: HTMLElement } {
      const e = el('div', `ch-wait${r.continued ? ' continued' : ''}`)
      e.dataset.agent = r.authorId
      e.setAttribute('aria-live', 'off')
      hueStyle(e, r.hue)
      if (!r.continued) {
        const who = el('div', 'ch-who')
        who.append(this.authorEl(r))
        e.append(who)
      }
      const words = el('span', '')
      const body = el('div', 'ch-wait-text')
      body.append(words, el('span', 'ch-thinking-dots', '…'))
      e.append(body, el('div', 'ch-mfoot'))
      return { el: e, words }
    }

    private fillMsgs(m: HTMLElement): void {
      const degraded = host.pair?.degraded(this.channelId)
      this.drewDegraded = degraded !== undefined
      const blank = degraded === undefined && this.timeline.lines.length === 0 ? host.pair?.places?.(this.channelId)?.blank?.() : undefined
      if (blank) {
        const box = el('div', 'ch-empty ch-blank')
        box.append(blank)
        m.append(box)
        return
      }
      if (degraded !== undefined) {
        const box = el('div', 'ch-empty ch-degraded')
        box.append(el('p', 't', degraded))
        const back = this.backBtn('ch-btn primary ch-pair-back')
        if (back) box.append(back)
        m.append(box)
        return
      }
      if (this.error) {
        const box = el('div', 'ch-empty')
        box.append(el('p', 't', this.error))
        const retry = el('button', 'ch-btn', 'Tentar de novo')
        retry.type = 'button'
        retry.addEventListener('click', () => { this.error = ''; this.paintMsgs(); void this.load() })
        box.append(retry)
        m.append(box)
        return
      }
      if (!this.loaded && this.timeline.lines.length === 0) { m.append(el('div', 'ch-empty', wordsOf(this.channelId).loading ?? 'Lendo o canal…')); return }
      const filtering = this.find.isFiltering()
      if (this.timeline.more && !filtering) {
        const older = el('button', 'ch-btn ch-older', 'Ver anteriores')
        older.type = 'button'
        older.addEventListener('click', () => void this.loadOlder())
        m.append(older)
      }
      this.placeReaders()
      if (this.isBroadcast()) {
        this.bcLines = new Map(this.timeline.lines.map(l => [l.seq, l] as const))
        this.bcAgents = new Map((host.broadcast?.agents() ?? []).map(a => [a.id, a] as const))
        this.quickSaid = new WeakMap()
      }
      const all = this.rows()
      // While the search holds something to look for, only the speeches that match are drawn (each under its day).
      const rows = filtering ? this.find.filter(all) : all
      const words = wordsOf(this.channelId)
      // A conversation that says where it starts (ChatWords.start): above its first speech, once the start is held.
      if (words.start !== undefined && !filtering && !this.timeline.more && rows.length > 0) m.append(el('div', 'ch-start', words.start))
      this.separatorAt = marks.of(this.channelId).firstToMe
      this.drewNoMembers = this.noMembers()
      this.drewClosed = this.isClosed()
      for (const r of rows) m.append(this.rowEl(r))
      // The person's held speeches, after the conversation (not while searching): kept by id, so a repaint moves them, never rebuilds them.
      if (!filtering) this.appendPending(m)
      if (filtering) {
        if (rows.length === 0) m.append(el('div', 'ch-empty', FIND_TEXT.nothingHere))
      } else if (this.drewNoMembers) {
        // Nobody is here: under the system lines, the empty state and the way to bring someone in (it goes when a member comes).
        const box = el('div', 'ch-empty ch-nobody')
        const ill = el('span', 'ch-ill')
        ill.append(glyph('chats-circle'))
        box.append(ill, el('p', 't', PANE_TEXT.noMembers), el('p', 'help', PANE_TEXT.noMembersHelp))
        const join = this.actionBtn('ch-btn primary ch-join-empty', PANE_TEXT.joinMenu, 'user-plus', () => this.joinAgent())
        join.append(PANE_TEXT.joinMenu)
        box.append(join)
        m.append(box)
      } else if (this.noMessages()) {
        const box = el('div', 'ch-empty ch-nobody')
        const ill = el('span', 'ch-ill')
        ill.append(glyph('chats-circle'))
        box.append(ill, el('p', 't', BROADCAST_TEXT.empty))
        // The help points at the target row, which only a view that writes has.
        if (host.broadcast && !this.inert()) box.append(el('p', 'help', BROADCAST_TEXT.emptyHelp))
        m.append(box)
      } else if (rows.length === 0) {
        const box = el('div', 'ch-empty')
        if (words.empty !== undefined) box.append(el('p', 't', words.empty))
        else box.append(el('p', 't', 'Ninguém falou ainda'), el('p', '', 'O que for dito neste canal aparece aqui.'))
        m.append(box)
      }
    }

    // ---------- the delayed send (send-delay.ts) ----------

    /** The pending lines drawn, by the held speech's id, with what the beat writes. */
    private readonly pendRows = new Map<number, { el: HTMLElement; left: HTMLElement; ring: HTMLElement; secs: number; p: PendingSpeech }>()

    private appendPending(m: HTMLElement): void {
      const held = board?.of(this.channelId) ?? []
      const ids = new Set(held.map(p => p.id))
      for (const id of [...this.pendRows.keys()]) if (!ids.has(id)) this.pendRows.delete(id)
      const now = Date.now()
      for (const p of held) {
        let r = this.pendRows.get(p.id)
        if (!r) { r = this.pendRowEl(p, now); this.pendRows.set(p.id, r) }
        m.append(r.el)
      }
    }

    private pendRowEl(p: PendingSpeech, now: number): { el: HTMLElement; left: HTMLElement; ring: HTMLElement; secs: number; p: PendingSpeech } {
      const e = el('div', `ch-pend${sideOf(true, this.isBroadcast())}`)
      e.dataset.pend = String(p.id)
      const who = el('div', 'ch-who')
      who.append(el('span', 'ch-author', moderatorName()), el('time', '', SEND_DELAY_TEXT.when))
      const stat = el('div', 'ch-pstat')
      const ring = el('span', 'ch-pring')
      ring.setAttribute('aria-hidden', 'true')
      const secs = secondsLeft(p, now)
      ring.style.setProperty('--p', String(progressOf(p, now)))
      const left = el('span', 'ch-pleft', SEND_DELAY_TEXT.left(secs))
      const cancel = el('button', 'ch-plnk', SEND_DELAY_TEXT.cancel)
      cancel.type = 'button'
      cancel.title = SEND_DELAY_TEXT.cancelTip
      cancel.addEventListener('click', () => { const back = board?.cancel(p.id); if (back) this.composer.takeBack(back) })
      const now2 = el('button', 'ch-plnk mut', SEND_DELAY_TEXT.now)
      now2.type = 'button'
      now2.title = SEND_DELAY_TEXT.nowTip
      now2.addEventListener('click', () => board?.sendNow(p.channelId, p.id))
      stat.append(ring, left, cancel, now2)
      e.append(who, el('p', '', p.text), stat)
      return { el: e, left, ring, secs, p }
    }

    /** The channel's held speeches changed: the pending lines are drawn again and the box's hint follows. */
    pendingChanged(): void {
      if (this.disposed) return
      this.composer.pendingChanged()
      if (!this.loaded) return
      this.paintMsgs()
      if (this.stick && !this.find.isFiltering()) this.scrollEnd()
    }

    /** A beat of the board: each pending line writes its ring, and its seconds only when they changed. */
    pendingBeat(now: number): void {
      for (const r of this.pendRows.values()) {
        r.ring.style.setProperty('--p', String(progressOf(r.p, now)))
        const secs = secondsLeft(r.p, now)
        if (secs !== r.secs) { r.secs = secs; r.left.textContent = SEND_DELAY_TEXT.left(secs) }
      }
    }

    /** Delivers a held speech through this view's `say` (the reserved audience it shows goes with it). */
    deliverHeld(p: PendingSpeech): Promise<void> { return this.say(p.text, p.to, undefined, p.reply?.seq) }

    /** Held speeches come back into the box (oldest on top); `why` says a delivery failed. */
    takeBack(held: readonly PendingSpeech[], why?: string): void {
      for (let i = held.length - 1; i >= 0; i--) this.composer.takeBack(held[i]!)
      if (why !== undefined) this.toast(SEND_DELAY_TEXT.failed(why))
      this.draftSeat?.flush()
    }

    // ---------- the broadcast (P8b): the target row, the owner's message, the quick list ----------

    private isBroadcast(): boolean { return this.answer?.channel.kind === 'broadcast' }

    /** The owner's message (or poll) of a broadcast with this seq: it carries a target. */
    private ownerLine(seq: number): Line | undefined {
      if (!this.isBroadcast()) return undefined
      const l = this.bcLines.get(seq)
      return l?.target && (l.kind === 'message' || l.kind === 'poll') ? l : undefined
    }

    private agentOwner(): string | undefined { const o = this.answer?.channel.owner; return o?.kind === 'agent' ? o.id : undefined }

    /** The agents of a group of an earlier message, or undefined while its round's targets are not read yet (the read starts, once). */
    private roundIds(p: RoundPack): ReadonlySet<string> | undefined {
      if (p.what === 'option') {
        const o = this.cardFor(p.seq)?.options.find(x => x.n === p.n)
        return new Set(o?.voters.map(v => v.id) ?? [])
      }
      const r = this.rounds.get(p.seq)
      if (r?.members) return roundMembers(p.what, r.members)
      // A read that failed is not repeated here: its end paints the row again.
      if (!r?.failed) this.readRound(p.seq)
      return undefined
    }

    /** The agents the target may reach: every one but the broadcast's owner (the daemon never reaches it). */
    private targetAgents(): BroadcastAgent[] {
      const owner = this.agentOwner()
      return (host.broadcast?.agents() ?? []).filter(a => a.id !== owner)
    }

    private reachOf(agents: readonly BroadcastAgent[]): Reach | undefined {
      return resolvePacks(this.bcPacks, agents, p => this.roundIds(p))
    }

    /** The target that goes with the message; packs that bring nobody are said here, in the box, before asking the daemon. */
    private targetSpec(): BroadcastTarget {
      const spec = specOfPacks(this.bcPacks)
      if (!spec) throw new Error(PACK_TEXT.nobody)
      return spec
    }

    /** A gesture on the target: the row and the marks under the owner's messages follow it. */
    private setPacks(packs: Packs): void {
      this.bcPacks = packs
      this.paintTarget()
      this.paintRounds()
    }

    /** What the row shows of a reach: its numbers. */
    private drawnOf(r: Reach | undefined): string {
      return r ? JSON.stringify([r.ids.length, r.minus.length, r.plus.length, r.asleep.length, r.leftOut, r.states]) : ''
    }

    /** The agents changed: at most one look per frame, and the row is redrawn only when a number moved. */
    private onAgentsChanged(): void {
      if (this.bcFrame || !this.isBroadcast() || (!this.visible() && !this.bcBox)) return
      this.bcFrame = requestAnimationFrame(() => {
        this.bcFrame = 0
        if (this.disposed) return
        if (this.drawnOf(this.reachOf(this.targetAgents())) !== this.bcDrawn) this.paintTarget()
        this.bcBox?.refresh()
      })
    }

    /** The target row over the box: drawn again on every change of the packs, the type, the mode or a pack's round. */
    private paintTarget(): void {
      if (this.press?.held) { this.bcWaits.target = true; return }
      this.bcWaits.target = false
      if (!this.isBroadcast() || !host.broadcast || this.inert()) { this.composer.setTarget(undefined); return }
      const agents = this.targetAgents()
      const reach = this.reachOf(agents)
      this.bcDrawn = this.drawnOf(reach)
      const act = focusedAct(this.composer.element.querySelector('.bc-target'))
      const row = targetRowEl({ packs: this.bcPacks, reach, kind: this.bcKind, mode: this.bcMode, pollOpen: this.composer.pollOpen() }, {
        box: at => this.openBox(at === undefined ? undefined : at === 'desks' ? 'desk:' : packKey(at)),
        toggle: pack => this.setPacks(togglePack(this.bcPacks, pack)),
        warned: act => { if (reach) this.setPacks(act === 'dropAsleep' ? dropAsleep(this.bcPacks, reach) : includeAsleep(this.bcPacks)) },
        giveBack: () => this.setPacks(giveBackAll(this.bcPacks)),
        dropPlus: () => this.setPacks(dropPlus(this.bcPacks)),
        kind: k => {
          if (k === 'poll') { this.composer.openPoll(); this.paintTarget(); return }
          this.bcKind = k
          this.paintTarget()
        },
        mode: m => { this.bcMode = m; this.paintTarget() },
      })
      this.composer.setTarget(row, reach?.ids.length === 0)
      if (act !== undefined) focusAct(row, act, 'sum')
    }

    /** The groups the box offers: those of the last messages with a target, of `from`, and the ones already chosen; the newest message first. */
    private boxGroups(from?: Line): RoundPack[] {
      const lines = [...this.bcLines.values()].filter(l => this.ownerLine(l.seq)).sort((a, b) => b.seq - a.seq).slice(0, BOX_MESSAGES)
      if (from && !lines.some(l => l.seq === from.seq)) lines.push(from)
      const out = new Map<string, RoundPack>()
      for (const round of [...lines.flatMap(l => this.groupsOf(l)), ...this.bcPacks.rounds]) {
        const key = packKey({ kind: 'round', round })
        if (!out.has(key)) out.set(key, round)
      }
      return [...out.values()].sort((a, b) => b.seq - a.seq)
    }

    /** Opens the box "Quem recebe": on a pack (`at`, its key or the start of one) or, with none, on the list of who receives. */
    private openBox(at?: string, from?: Line): void {
      if (this.bcBox || !host.broadcast || !this.answer) return
      const act = focusedAct(this.composer.element.querySelector('.bc-target'))
      this.bcBox = openBroadcastBox({
        packs: this.bcPacks, column: at === undefined ? 'list' : 'packs', ...(at !== undefined ? { at } : {}),
        agents: () => this.targetAgents(),
        groups: () => this.boxGroups(from),
        roundIds: p => this.roundIds(p),
        cells: a => this.cellsOf(a.id, a.name),
        done: packs => {
          this.bcBox = undefined
          if (this.disposed) return
          if (packs) { this.setPacks(packs); this.readStaleRounds() }
          // The browser gave the keyboard back to what opened the box, unless a redraw took it away meanwhile.
          const now = document.activeElement
          if (now instanceof HTMLElement && now !== document.body && now.isConnected) return
          const row = this.composer.element.querySelector<HTMLElement>('.bc-target')
          if (act !== undefined && row) focusAct(row, act, 'sum')
          else this.composer.focus()
        },
      })
    }

    /** "para N agentes" on the owner's message: opens and closes the names of who it was for, under it. */
    private targetButton(l: Line): HTMLElement {
      const b = el('button', 'ch-oname bc-to', BROADCAST_TEXT.agents(l.target?.ids.length ?? 0))
      b.setAttribute('type', 'button')
      b.title = BROADCAST_TEXT.targetTitle
      b.dataset.act = 'target'
      const key = `target:${l.seq}`
      const say = (): void => { b.setAttribute('aria-expanded', String(this.namesOpen.has(key))) }
      say()
      b.addEventListener('click', ev => {
        ev.stopPropagation()
        if (!this.namesOpen.delete(key)) this.namesOpen.add(key)
        say()
        this.paintRound(l.seq)
      })
      return b
    }

    private groupsOf(l: Line): RoundGroup[] {
      const poll = l.kind === 'poll' ? (this.cardFor(l.seq)?.options ?? []).map(o => ({ n: o.n, text: o.text, voters: o.voters.map(v => v.id) })) : undefined
      return roundGroups({ seq: l.seq, ...(poll ? { poll } : {}), counts: this.rounds.get(l.seq)?.head?.counts })
    }

    /** The agents of message `seq` by name; one that is gone keeps the name the round has. */
    private namesOf(seq: number, ids: Iterable<string>): GroupName[] {
      const was = new Map((this.rounds.get(seq)?.members ?? []).map(m => [m.id, m.name] as const))
      return [...ids].map((id): GroupName => {
        const a = this.bcAgents.get(id)
        return { name: a?.name ?? was.get(id) ?? id, ...(a?.desk ? { desk: a.desk.name } : {}), ...(a?.state ? { state: a.state } : {}) }
      }).sort((a, b) => compareNames(a.name, b.name))
    }

    /** "Falar só com quem falta": the target becomes that group, and the keyboard goes to the box. */
    private chase(seq: number): void {
      const ids = this.roundIds(roundPack(seq, 'notReplied'))
      if (!ids) return
      this.setPacks(chaseMissing(seq, ids, this.targetAgents()).packs)
      this.composer.focus()
    }

    /** The owner's message gets, after its words, its round: the scoreboard and, for a quick question, the answers. */
    private decorateOwner(e: HTMLElement, seq: number): void {
      const l = this.ownerLine(seq)
      if (!l) return
      if (l.quick) e.append(el('div', 'bc-ask', BROADCAST_TEXT.quickAsk))
      e.append(this.roundEl(l))
      const r = this.rounds.get(seq)
      if (!r || (r.stale && !r.failed)) this.readRound(seq)
    }

    private ownerKind(l: Line): Pick<OwnerHead, 'seq' | 'kind' | 'mode'> {
      return { seq: l.seq, kind: l.kind === 'poll' ? 'poll' : l.quick ? 'quick' : 'message', mode: l.mode === 'open' ? 'open' : 'closed' }
    }

    /** On the author's line of the owner's message: the target's seals, the kind and the mode. */
    private headEl(l: Line): HTMLElement {
      const deskName = (id: string): string | undefined => { for (const a of this.bcAgents.values()) if (a.desk?.id === id) return a.desk.name; return undefined }
      const groupWords = (seq: number, what: RoundPack['what'], n?: number): string | undefined => {
        const card = this.cardFor(seq)
        if (!card) return undefined
        return what === 'option' ? card.options.find(o => o.n === n)?.text : what === 'replied' ? BROADCAST_TEXT.voted : undefined
      }
      return ownerHeadEl({ ...this.ownerKind(l), seals: sealsOfSpec(l.target?.spec, deskName, groupWords) },
        () => this.openBox(packKey({ kind: 'round', round: roundPack(l.seq, 'received') }), l))
    }

    private roundEl(l: Line): HTMLElement {
      const r = this.rounds.get(l.seq)
      return ownerRoundEl({
        ...this.ownerKind(l), view: ownerView(l.target?.ids.length ?? 0, r?.head?.counts, r?.members), open: this.boardOpen.has(l.seq),
        groups: this.groupsOf(l), marked: g => packOn(this.bcPacks, { kind: 'round', round: g }),
        names: g => {
          const ids = this.namesOpen.has(packKey({ kind: 'round', round: g })) ? this.roundIds(g) : undefined
          return ids && this.namesOf(l.seq, ids)
        },
        target: this.namesOpen.has(`target:${l.seq}`) ? this.namesOf(l.seq, l.target?.ids ?? []) : undefined,
        canChase: r?.members !== undefined,
        round: r?.head ? (r.head.closed ? 'closed' : 'open') : undefined,
        ...(l.quick ? { quick: this.quickParts(l, r?.members ?? []) } : {}),
      }, {
        board: () => { if (!this.boardOpen.delete(l.seq)) this.boardOpen.add(l.seq); this.paintRound(l.seq) },
        mark: ({ count: _, ...round }) => this.setPacks(togglePack(this.bcPacks, { kind: 'round', round })),
        names: g => {
          const k = packKey({ kind: 'round', round: g })
          if (!this.namesOpen.delete(k)) this.namesOpen.add(k)
          this.paintRound(l.seq)
        },
        chase: () => this.chase(l.seq),
        close: () => { void this.ask('round', { seq: l.seq, close: true }).catch(() => undefined) },
      })
    }

    private quickParts(l: Line, members: readonly RoundItem[]): QuickListParts {
      return {
        rows: quickRows(members, this.bcAgents, seq => this.bcLines.get(seq)),
        cells: (id, name) => this.cellsOf(id, name),
        reply: seq => {
          const reply = this.bcLines.get(seq)
          if (!reply) return undefined
          let box = this.quickSaid.get(reply)
          if (box) return box
          box = el('div', 'bc-said')
          if (reply.body.trim() !== '' || !reply.files?.length) box.append(this.speech(reply.body, reply.files?.length ?? 0))
          if (reply.files?.length) box.append(fileViews.block(reply.files.map((f, i) => viewFile(f, i + 1))))
          this.quickSaid.set(reply, box)
          return box
        },
        isOpen: id => this.quickOpen.has(`${l.seq}:${id}`),
        toggle: id => { const k = `${l.seq}:${id}`; if (!this.quickOpen.delete(k)) this.quickOpen.add(k); this.paintRound(l.seq) },
      }
    }

    /** Paints one owner's message's additions in place: no other row is touched, and what has the keyboard keeps it (a control by its act, a link of a reply by itself). */
    private paintRound(seq: number): void {
      if (this.press?.held) { this.bcWaits.rounds.add(seq); return }
      this.bcWaits.rounds.delete(seq)
      const l = this.ownerLine(seq)
      if (!l) return
      const redraw = (old: HTMLElement | null, make: () => HTMLElement): void => {
        if (!old) return
        const act = focusedAct(old)
        const held = old.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined
        const next = make()
        old.replaceWith(next)
        if (act !== undefined) focusAct(next, act)
        else if (held && next.contains(held)) held.focus({ preventScroll: true })
      }
      redraw(this.msgs.querySelector<HTMLElement>(`.bc-head[data-seq="${seq}"]`), () => this.headEl(l))
      redraw(this.msgs.querySelector<HTMLElement>(`.bc-round[data-seq="${seq}"]`), () => this.roundEl(l))
    }

    /** The press ended and its click ran: what waited is painted, but for what the click itself painted already. */
    private pressEnded(): void {
      const { msgs, target, rounds } = this.bcWaits
      if (msgs) {
        this.paintMsgs()
        if (this.stick && !this.find.isFiltering()) this.scrollEnd()
      } else for (const seq of [...rounds]) this.paintRound(seq)
      if (target) this.paintTarget()
    }

    /** The boxes' marks follow the packs: every owner's row on screen is painted again (a gesture, never per line). */
    private paintRounds(): void {
      for (const x of this.msgs.querySelectorAll<HTMLElement>('.bc-round')) this.paintRound(Number(x.dataset.seq))
    }

    /** A group of this message is one of the target's packs (or of the open box's): its round is read even with the message off screen. */
    private inTarget(seq: number): boolean { return [this.bcPacks, this.bcBox?.packs].some(p => p?.rounds.some(r => r.seq === seq)) }

    /** The daemon's `round` (counters only): painted at once; the targets are read again only while the pane is seen. */
    onRound(ev: RoundEvent): void {
      if (this.disposed) return
      const r = this.rounds.get(ev.seq)
      if (r?.head) r.head = { ...r.head, counts: ev.counts, ...(ev.closed ? { closed: ev.closed } : {}) }
      const info = r ?? {}
      info.stale = true
      this.rounds.set(ev.seq, info)
      if (!this.visible()) return
      this.paintRound(ev.seq)
      if (this.inTarget(ev.seq) || this.msgs.querySelector(`.bc-round[data-seq="${ev.seq}"]`)) this.readRound(ev.seq)
    }

    /** The pane came into view: the rounds that moved while it was hidden and are on screen are read again. */
    private readStaleRounds(): void {
      for (const [seq, r] of this.rounds) if (r.stale && !r.failed && (this.inTarget(seq) || this.msgs.querySelector(`.bc-round[data-seq="${seq}"]`))) this.readRound(seq)
    }

    /** Reads a round's head and its targets (pages of ROUND_PAGE_MAX); one read at a time per round, a later ask runs once after it. */
    private readRound(seq: number): void {
      const r = this.rounds.get(seq) ?? {}
      this.rounds.set(seq, r)
      if (r.busy) { r.again = true; return }
      r.busy = true
      r.stale = false
      void (async () => {
        try {
          const items: RoundItem[] = []
          let cursor: string | undefined
          let head: RoundInfo['head']
          do {
            const a = await this.ask<RoundAnswer>('round', { seq, limit: ROUND_PAGE_MAX, ...(cursor !== undefined ? { cursor } : {}) })
            head = { ...a.round, open: a.open }
            items.push(...a.items)
            cursor = a.next
          } while (cursor !== undefined && !this.disposed)
          r.head = head
          r.members = items
          r.failed = false
        } catch { r.failed = true }
        r.busy = false
        if (this.disposed) return
        if (r.again) { r.again = false; this.readRound(seq); return }
        this.paintRound(seq)
        if (this.inTarget(seq)) this.paintTarget()
        this.bcBox?.refresh()
      })()
    }

    private rowEl(r: Row): HTMLElement {
      this.built++
      if (r.kind === 'day') return el('div', 'ch-day', r.label)
      if (r.kind === 'new') {
        const e = el('div', 'ch-day ch-newline', READ_TEXT.newDivider)
        e.dataset.seq = String(r.seq)
        return e
      }
      if (r.kind === 'unseen') {
        const e = el('div', 'ch-day ch-unseen', r.label)
        e.dataset.seq = String(r.seq)
        return e
      }
      if (r.kind === 'notice') {
        if (r.tool) return this.toolEl(r, r.tool)
        const e = el('div', 'ch-sys')
        e.dataset.seq = String(r.seq)
        e.dataset.glyph = r.glyph
        e.append(glyph(NOTICE_ICON[r.glyph]), el('span', 'ch-sys-text', r.text), el('time', '', r.time))
        if (r.detail) e.title = r.detail
        return e
      }
      if (r.kind === 'poll') return this.pollRowEl(r)
      // A speech she deleted is a tombstone: no menu, no bar, no reactions (it is not a `.ch-msg`), only who and when, and the words.
      const e = el('div', `${r.deleted ? 'ch-gone' : 'ch-msg'}${r.mine ? ' mod' : ''}${sideOf(r.mine, this.isBroadcast())}${r.continued ? ' continued' : ''}${r.to.some(t => t.you) && !r.deleted ? ' to-me' : ''}${r.reserved ? ' reserved' : ''}`)
      e.dataset.seq = String(r.seq)
      hueStyle(e, r.hue)
      if (!r.continued) {
        const who = el('div', 'ch-who')
        const role = r.role ? el('span', `ch-role${r.mine ? ' mod' : ''}`, r.role) : undefined
        const dest = el('span', 'ch-dest')
        dest.append(glyph('arrow-bend-down-right'))
        if (r.to.length === 0) dest.append('para todos')
        else {
          dest.append('para ')
          r.to.forEach((t, i) => {
            if (i > 0) dest.append(', ')
            const n = el('span', 'ch-oname', t.name)
            hueStyle(n, t.hue)
            dest.append(n)
          })
        }
        const cast = this.ownerLine(r.seq)
        if (cast) dest.replaceChildren(glyph('arrow-bend-down-right'), 'para ', this.targetButton(cast))
        const mark = r.reserved ? el('span', 'ch-role mute ch-reserved-mark') : undefined
        if (mark) { mark.title = RESERVE_TEXT.markTip; mark.append(glyph('lock-key'), RESERVE_TEXT.mark) }
        who.append(this.authorEl(r), ...(role ? [role] : []), ...(r.afar ? [el('span', 'ch-role mute ch-afar', 'de longe')] : []), ...(mark ? [mark] : []), ...(has('addressing') ? [dest] : []), ...(cast ? [this.headEl(cast)] : []), el('time', '', r.time))
        e.append(who)
      } else e.title = r.time
      const when = wordsOf(this.channelId).when
      if (when && r.at !== '') e.title = when(r.at)
      if (!r.deleted && this.pins.some(p => p.seq === r.seq)) {
        const m = el('span', 'ch-pinmark')
        m.append(glyph('push-pin'))
        m.title = PIN_TEXT.mark
        m.setAttribute('role', 'img')
        m.setAttribute('aria-label', PIN_TEXT.mark)
        e.append(m)
      }
      if (r.deleted) {
        e.append(el('div', 'ch-gone-text', AMEND_TEXT.gone))
        e.tabIndex = -1
        e.setAttribute('aria-label', `${r.name}, ${r.time}: ${AMEND_TEXT.gone}`)
        return e
      }
      if (r.quote) e.append(this.quoteEl(r.quote))
      const mark = r.edited ? el('span', 'ch-edited', AMEND_TEXT.edited) : undefined
      // Said while the tether's pause holds whom it is for: kept, it reaches them when the person resumes (#46).
      const held = this.answer && heldSpeech(r, this.answer.members) ? el('span', 'ch-held', HELD_TEXT.mark) : undefined
      if (held) held.title = HELD_TEXT.tip
      if (r.body.trim() !== '' || !r.files?.length) {
        const sp = this.speech(r.body, r.files?.length ?? 0)
        if (mark) sp.append(mark)
        if (held) sp.append(held)
        e.append(sp)
      } else {
        if (mark) e.append(mark)
        if (held) e.append(held)
      }
      // The speech's files: thumbnails for the images, cards for the rest (A2).
      if (r.files?.length) e.append(fileViews.block(r.files))
      this.decorateOwner(e, r.seq)
      // The speech is a stop of its own for the arrows (the log stays the one Tab stop) and reads as a whole: author, time, text, reactions.
      e.tabIndex = -1
      e.setAttribute('role', 'article')
      this.msgMeta.set(e, { who: r.name, time: r.time, to: r.to.map(t => t.name), body: markdownPlain(r.body) })
      // The narrow composition has no hover bar: this "⋯" is always there and opens the same menu (the menu key does too).
      const more = this.actionBtn('ch-msg-more', 'Reagir e mais ações da fala', 'dots-three', () => {
        const b = more.getBoundingClientRect()
        this.openMsgMenu(r.seq, b.left, b.bottom, { opener: more })
      })
      more.tabIndex = -1
      more.setAttribute('aria-haspopup', 'menu')
      e.append(more)
      const rx = this.rxEl(r.seq)
      if (rx) e.append(rx)
      // The foot is the speech's last line, always there (its room is reserved): the hover bar sits in its slot, the readers at its right.
      const foot = el('div', 'ch-mfoot')
      foot.append(el('span', 'ch-hbslot'))
      const rd = this.readersEl(r.seq, r.authorId)
      if (rd) foot.append(rd)
      e.append(foot)
      this.nameMsg(e, r.seq)
      return e
    }

    /**
     * The short line over a reply: the author (in their colour) and the first words of the speech it answers, or only its number
     * when the pane does not hold it. A click goes to that speech (fetching older pages when it must).
     */
    private quoteEl(q: Quote & { hue?: number }): HTMLElement {
      const b = el('button', 'ch-quote')
      b.type = 'button'
      b.dataset.replyTo = String(q.seq)
      b.title = REF_TEXT.goTo(q.seq)
      b.append(glyph('arrow-u-up-left'))
      if (q.held) {
        const who = el('span', `ch-quote-who${q.mine ? ' mod' : ''}`, q.who)
        hueStyle(who, q.hue)
        b.append(who)
        if (q.snippet !== '') b.append(el('span', 'ch-quote-snip', q.snippet))
        b.setAttribute('aria-label', `${REF_TEXT.quoteAria(q.who, q.snippet)}. ${REF_TEXT.goTo(q.seq)}`)
      } else {
        b.append(el('span', 'ch-quote-snip', REF_TEXT.earlier(q.seq)))
        b.setAttribute('aria-label', REF_TEXT.goTo(q.seq))
      }
      b.addEventListener('click', ev => { ev.stopPropagation(); void this.revealSeq(q.seq) })
      return b
    }

    /**
     * Goes to speech `seq` of a channel: this one's is brought into view; another's opens (or comes forward) and shows it there.
     */
    private goToSpeech(channelId: string, seq: number): void {
      if (channelId === this.channelId) { void this.revealSeq(seq); return }
      wanted = { channelId, seq }
      host.follow({ kind: 'channel', id: channelId })
      const there = paneOf(channelId)
      if (there) { wanted = undefined; void there.revealSeq(seq) }
    }

    /** The author of a speech or a poll. */
    private authorEl(r: { crown: boolean; authorId: string; name: string }): HTMLElement {
      return this.identityEl(r.authorId, 'ch-author', r.name, { crown: r.crown })
    }

    /** A poll's row: the author's header like a speech's (no "para"), then the card. It takes no reaction (only a speech does). */
    private pollRowEl(r: Extract<Row, { kind: 'poll' }>): HTMLElement {
      const e = el('div', `ch-prow${sideOf(r.mine, this.isBroadcast())}`)
      e.dataset.seq = String(r.seq)
      hueStyle(e, r.hue)
      e.tabIndex = -1
      const who = el('div', 'ch-who')
      const cast = this.ownerLine(r.seq)
      who.append(this.authorEl(r), ...(r.role ? [el('span', `ch-role${r.mine ? ' mod' : ''}`, r.role)] : []), ...(r.afar ? [el('span', 'ch-role mute ch-afar', 'de longe')] : []), ...(cast ? [this.headEl(cast)] : []), el('time', '', r.time))
      e.append(who)
      const card = this.cardFor(r.seq)
      if (card) { e.append(this.pollCardEl(card)); this.nameRow(e, card) }
      this.decorateOwner(e, r.seq)
      return e
    }

    /** The speech's accessible name, with the sum of its reactions as they are now. */
    private nameMsg(e: HTMLElement, seq: number): void {
      const meta = this.msgMeta.get(e)
      if (!meta) return
      e.setAttribute('aria-label', msgAria(meta, pillsOf(this.tallies.get(seq), this.pendingOf(seq))))
    }

    // ---------- reactions ----------

    /** The pills of a message, or nothing: a speech with no reaction takes no room. A closed channel's are plain text (read only). */
    private rxEl(seq: number): HTMLElement | undefined {
      if (!has('reactions')) return undefined
      const pills = pillsOf(this.tallies.get(seq), this.reacting.get(seq))
      if (pills.length === 0) return undefined
      const box = el('div', 'ch-rx')
      box.setAttribute('role', 'group')
      box.setAttribute('aria-label', 'Reações')
      // A change of the pills is told by the pane's own live region (one short sentence), not by the log re-reading the whole group.
      box.setAttribute('aria-live', 'off')
      const readOnly = this.inert()
      const { shown, hidden } = splitPills(pills, this.isNarrow())
      for (const p of shown) {
        const b = readOnly ? el('span', 'ch-pill ro') : el('button', 'ch-pill')
        if (p.mine) b.classList.add('mine')
        if (p.pending) b.classList.add('pend')
        b.dataset.emoji = p.emoji
        b.dataset.key = reactionKey(p.emoji)
        b.dataset.count = String(p.count)
        const sees = seesNextText(p, this.timeline.lines.find(l => l.seq === seq)?.from)
        b.title = sees ? `${pillTitle(p)}\n${sees}` : pillTitle(p)
        b.append(el('span', 'e', p.emoji), el('span', 'n', String(p.count)))
        b.setAttribute('aria-label', pillAria(p, readOnly))
        if (b instanceof HTMLButtonElement) {
          b.type = 'button'
          b.setAttribute('aria-pressed', String(p.mine))
          b.addEventListener('click', ev => { ev.stopPropagation(); this.reactTo(seq, p.emoji) })
          b.addEventListener('contextmenu', ev => {
            ev.preventDefault(); ev.stopPropagation()
            if (performance.now() - this.keyMenuAt < 400) return
            this.openPillMenu(seq, p, ev.clientX, ev.clientY)
          })
        } else b.setAttribute('role', 'img')
        box.append(b)
      }
      if (hidden.length > 0) {
        // The pills that do not fit: one button lists them all (and lets the person put or take hers from the list).
        const n = hidden.length
        const b = el('button', 'ch-pill ch-pill-more', `+${n}`)
        b.type = 'button'
        b.dataset.key = '+n'
        b.title = n === 1 ? 'Mais 1 reação' : `Mais ${n} reações`
        b.setAttribute('aria-haspopup', 'menu')
        b.setAttribute('aria-label', `${b.title}: ${pillsSummary(hidden)}. Abre a lista.`)
        b.addEventListener('click', ev => { ev.stopPropagation(); const r = b.getBoundingClientRect(); this.openHiddenMenu(seq, hidden, r.left, r.bottom) })
        box.append(b)
      }
      if (!readOnly) {
        const add = el('button', 'ch-pill ch-pill-add')
        add.type = 'button'
        add.dataset.key = '+'
        add.title = 'Reagir com outro emoji'
        add.setAttribute('aria-label', 'Reagir com outro emoji')
        add.setAttribute('aria-haspopup', 'dialog')
        add.append(glyph('plus'))
        add.addEventListener('click', ev => { ev.stopPropagation(); this.openPicker(seq) })
        box.append(add)
      }
      return box
    }

    /** Repaints the pills of one message in place: no other row is touched, so nothing moves for the person reading. */
    private paintRx(seq: number): void {
      const e = this.msgs.querySelector<HTMLElement>(`.ch-msg[data-seq="${seq}"]`)
      if (!e) return
      const old = e.querySelector<HTMLElement>(':scope > .ch-rx')
      const heldKey = old && old.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined
      const next = this.rxEl(seq)
      if (old && next) old.replaceWith(next)
      else if (old) old.remove()
      else if (next) e.insertBefore(next, e.querySelector(':scope > .ch-mfoot'))
      if (heldKey !== undefined) (next?.querySelector<HTMLElement>(`.ch-pill[data-key="${CSS.escape(heldKey)}"]`) ?? e).focus({ preventScroll: true })
      this.nameMsg(e, seq)
      this.syncBar()
    }

    private pendingOf(seq: number): Pending | undefined { return this.reacting.get(seq) }

    /** Puts the person's reaction on a message or takes it back, whichever the pill, the bar or the menu is for. */
    private reactTo(seq: number, emoji: string, call?: string): Promise<void> {
      if (call !== undefined) return this.reactFor(call, seq, emoji)
      const mine = minesOf(this.tallies.get(seq), this.pendingOf(seq)).has(reactionKey(emoji))
      return this.react(seq, emoji, mine)
    }

    /** The reaction of an agent, by a command it ran: always put on, and drawn when the daemon tells it, for it is not the person's. */
    private async reactFor(call: string, seq: number, emoji: string): Promise<void> {
      if (this.inert() || this.disposed) return
      try { await this.ask('react', { seq, reaction: emoji }, call) } catch (e) {
        this.toast(refusalText((e as { code?: string }).code, this.reactLimit(seq)))
      }
    }

    private reactLimit(seq: number): { mine: number; kinds: number } {
      const held = this.tallies.get(seq) ?? []
      return { mine: held.filter(t => t.by.some(b => b.id === USER)).length, kinds: held.length }
    }

    /** The gesture shows at once (pending) and is undone with a short notice if the daemon refuses. */
    private async react(seq: number, emoji: string, remove: boolean): Promise<void> {
      if (this.inert() || this.disposed) return
      const key = reactionKey(emoji)
      const limit = this.reactLimit(seq)
      let per = this.reacting.get(seq)
      if (!per) this.reacting.set(seq, (per = new Map()))
      per.set(key, remove ? 'remove' : 'add')
      this.paintRx(seq)
      try {
        const r = await this.ask<{ changed: boolean }>('react', { seq, reaction: emoji, ...(remove ? { remove: true } : {}) })
        // The answer may come before the `reaction` event: the sum already shows it (the event repeats it, which changes nothing).
        if (r.changed) {
          const line = { seq: 0, at: '', kind: 'reaction', from: { seat: USER, id: USER, name: moderatorName(), role: 'moderator' }, body: '', react: { seq, emoji, op: remove ? 'remove' : 'add' } } satisfies Line
          const next = applyReaction(this.tallies.get(seq), line)
          if (next.length > 0) this.tallies.set(seq, next)
          else this.tallies.delete(seq)
          const sense = FIVE.find(f => reactionKey(f.emoji) === key)
          this.announce(announceText({ who: 'Você', emoji, ...(sense ? { name: sense.name } : {}), op: remove ? 'remove' : 'add', author: this.authorOf(seq) }))
        }
        if (!remove) this.rememberRecent(emoji)
      } catch (e) {
        this.toast(refusalText((e as { code?: string }).code, limit))
      } finally {
        per.delete(key)
        if (per.size === 0) this.reacting.delete(seq)
        if (!this.disposed) this.paintRx(seq)
      }
    }

    /** The pane's short notice: a refusal by default; `ok` is a calm confirmation (a copy) that goes sooner. */
    private toast(text: string, kind?: 'ok'): void {
      host.toast?.({ text, ms: kind === 'ok' ? COPIED_MS : TOAST_MS })
    }

    // The hover bar: the app's action bar on the speech surface (its pins are the five reactions, "Responder" and "Copiar link" until the
    // person pins others), with the "⋯" that opens the speech's menu. One bar moves onto the message under the mouse and is drawn
    // again only when what it shows changed, so no speech carries a bar of its own.
    private buildHoverBar(): void {
      this.speechBar = host.actionBar?.({
        surface: { id: SPEECH_SURFACE_ID, label: SPEECH_SURFACE_LABEL },
        label: 'Reagir a esta fala',
        moreLabel: 'Mais ações da fala',
        entries: () => this.speechEntries(Number(this.hb.dataset.seq)),
        openMenu: (x, y, opener, rows) => this.openMsgMenu(Number(this.hb.dataset.seq), x, y, { opener, rows }),
        // The keys do all of this from the speech itself (1-5, R, the menu key): the bar's buttons are for the pointer, not Tab stops.
        onRefresh: () => { if (this.speechBar) for (const b of this.speechBar.element.querySelectorAll<HTMLElement>('button')) b.tabIndex = -1 },
      })
      if (this.speechBar) this.hb.append(this.speechBar.element)
    }

    private showBar(msg: HTMLElement): void {
      if (this.inert() || !this.speechBar) { this.hb.remove(); return }
      this.hb.dataset.seq = msg.dataset.seq ?? ''
      // Drawn for the speech before it moves there: the bar is still in place, so what it measures is not dirty.
      this.syncBar(true)
      const slot = msg.querySelector<HTMLElement>(':scope > .ch-mfoot')?.querySelector<HTMLElement>(':scope > .ch-hbslot')
      if (!slot) { this.hb.remove(); return }
      if (this.hb.parentElement !== slot) slot.append(this.hb)
    }

    /** The bar is drawn again when the speech under it, or what the person gave on it, or its pin or its amend, is not what it was drawn for. */
    private syncBar(entering = false): void {
      // A bar nobody sees is drawn when it comes back (showBar), against what it was last drawn for.
      if (!this.speechBar || (!entering && !this.hb.isConnected)) return
      const seq = Number(this.hb.dataset.seq)
      const input = this.speechInput(seq)
      const sig = input ? `${seq}|${[...input.mine].join(',')}|${input.pinned}|${input.answered}|${input.own}|${input.canPin}|${input.shareWith !== undefined}` : ''
      if (sig === this.barSig) return
      this.barSig = sig
      this.speechBar.refresh()
    }

    private copy(text: string): void { void navigator.clipboard?.writeText(text).catch(() => {}) }

    /** The speech as markdown (author, time, body) on the clipboard, and a notice of it. */
    private copyMarkdown(line: Line): void {
      host.writeClipboard(speechAsMarkdown(line, line.from.seat === USER || line.from.role === 'moderator' ? 'Você' : line.from.name))
      this.toast(READ_TEXT.copiedMarkdown, 'ok')
    }

    /**
     * Where "Novas mensagens" goes: before the first speech she had not seen when the pane opened or came back into view. Asked once
     * per return (never per message); with nothing unread the line goes. Answers whether the line moved (the pane then repaints).
     */
    private armDivider(): boolean {
      const at = firstUnreadSeq(this.timeline.lines, marks.of(this.channelId).seen)
      if (at === this.dividerAt) return false
      this.dividerAt = at
      return true
    }

    /** The address of a speech of this channel (`<name>#<seq>`). */
    private refOf(seq: number): string { return speechRef(this.answer?.channel.name ?? this.channelId, seq) }

    /** Copies a speech's address and says so for a moment (the pane's notice, read by a screen reader too). */
    private copyRef(seq: number): void {
      if (!Number.isSafeInteger(seq) || seq <= 0) return
      const ref = this.refOf(seq)
      host.writeClipboard(ref)
      this.toast(REF_TEXT.copied(ref), 'ok')
    }

    /** The box edits her own speech `seq` ("editando #12"): Enter saves, Esc gives up. */
    private editSpeech(seq: number): void {
      const line = this.timeline.lines.find(l => l.seq === seq)
      if (!line || !tabs || this.inert()) return
      if (!this.composerSlot.contains(this.composer.element) || !this.composer.edit(seq, line.body)) this.toast(AMEND_TEXT.editOff)
    }

    /** The box's Enter while it edits: the daemon's `edit`; its refusal travels up (the box says it, or turns into "Corrigir" on `answered`). */
    private async saveEdit(seq: number, text: string): Promise<void> {
      await this.ask('edit', { seq, text })
    }

    /**
     * "Corrigir": somebody spoke after her speech, so it is not edited; the box takes its text as a new speech that answers it.
     * `told`: the refusal came from the daemon (the pane's menu did not know yet), so it says why.
     */
    private fixSpeech(seq: number, text: string, told: boolean): void {
      const line = this.timeline.lines.find(l => l.seq === seq)
      if (!line || !tabs || this.inert()) return
      if (!this.composerSlot.contains(this.composer.element) || !this.composer.reply(replyDraft(line), text)) { this.toast(REF_TEXT.replyOff); return }
      if (told) this.toast(AMEND_TEXT.answered)
    }

    /** Deletes her own speech after asking: only a tombstone stays, and the agents of the channel are told. */
    private async removeSpeech(seq: number): Promise<void> {
      const line = this.timeline.lines.find(l => l.seq === seq)
      if (!line || !tabs || this.inert()) return
      const a = await host.ask(removeSpeechDialog(seq, snippetOf(line.body, line.files?.length ?? 0))).catch(() => undefined)
      if (a?.choice !== 'remove' || this.disposed) return
      try {
        await this.ask('delete', { seq })
      } catch (e) {
        this.toast(AMEND_TEXT.failed(amendWhy((e as { code?: string }).code, (e as Error).message)))
      }
    }

    /** The box answers speech `seq`: "respondendo a" over the field, the focus in it; the next speech goes as its reply. */
    replyTo(seq: number): void {
      const line = this.timeline.lines.find(l => l.seq === seq)
      if (!line || !replies || this.inert()) return
      if (!this.composerSlot.contains(this.composer.element) || !this.composer.reply(replyDraft(line))) this.toast(REF_TEXT.replyOff)
    }

    /**
     * Brings speech `seq` of this channel into view, marks it for a moment and gives it the focus. A speech older than what is held
     * is fetched by the older pages (at most REVEAL_PAGES_MAX of them); one the channel does not have says so. Before the first page,
     * or while the pane is hidden, it waits and is done when the pane can (flushReveal).
     */
    async revealSeq(seq: number): Promise<void> {
      this.wantSeq = seq
      if (!this.loaded || !this.visible()) return
      this.wantSeq = undefined
      const holds = (): boolean => this.timeline.lines.some(l => l.seq === seq)
      for (let i = 0; i < REVEAL_PAGES_MAX && !holds() && seq < (this.timeline.lines[0]?.seq ?? Infinity); i++) {
        const before = olderCursor(this.timeline, this.floor)
        if (before === undefined || this.loadingOlder) break
        await this.loadOlder()
        if (this.disposed) return
        if (olderCursor(this.timeline, this.floor) === before) break
      }
      const row = this.msgs.querySelector<HTMLElement>(`.ch-msg[data-seq="${seq}"], .ch-prow[data-seq="${seq}"], .ch-gone[data-seq="${seq}"]`)
      if (!row) { this.toast(REF_TEXT.notFound(seq)); return }
      row.scrollIntoView({ block: 'center' })
      row.classList.add('ch-flash')
      setTimeout(() => row.classList.remove('ch-flash'), REF_FLASH_MS)
      row.focus({ preventScroll: true })
      this.onScroll()
    }

    /** A speech asked for before the pane could show it: shown now, once the page is in and the pane has a size. */
    private flushReveal(): void {
      if (this.wantSeq !== undefined && this.loaded && this.visible()) void this.revealSeq(this.wantSeq)
    }

    /** What the speech's menu needs to know of the speech, or nothing when the pane does not hold it. */
    private speechInput(seq: number): SpeechMenuInput | undefined {
      const line = this.timeline.lines.find(l => l.seq === seq)
      if (!line) return undefined
      const live = line.kind === 'message' && line.deletedAt === undefined
      const pinned = this.pins.some(p => p.seq === seq)
      const own = tabs && live && line.from.seat === USER
      // Where she does not command she pins her own speech and unpins none.
      const may = this.commands()
      return {
        who: line.from.seat === USER || line.from.role === 'moderator' ? 'você' : line.from.name,
        mine: minesOf(this.tallies.get(seq), this.pendingOf(seq)),
        reactKey: this.reactKeyLabel(),
        ref: this.refOf(seq),
        canReact: !this.inert(),
        reactions: has('reactions'),
        canLink: has('channelRefs'),
        canReply: replies,
        canPin: tabs && live && !this.still() && (may || (own && !pinned)),
        pinned,
        own,
        answered: spokeAfter(this.timeline.lines, seq),
        nested: host.actionBar !== undefined,
        ...(tabs && live && !this.still() && may ? { shareWith: (this.answer?.members ?? []).map(m => ({ id: m.id, name: m.name })).sort(compareNamed) } : {}),
      }
    }

    /** The rows of a speech's menu (the surface of the bar and of the right button): what `speechRows` says, with what each does here. */
    private speechEntries(seq: number): ContextMenuEntry[] {
      const input = this.speechInput(seq)
      const line = this.timeline.lines.find(l => l.seq === seq)
      if (!input || !line) return []
      return speechRows(input, {
        react: emoji => this.reactTo(seq, emoji),
        reactOther: () => this.openPicker(seq),
        reply: () => this.replyTo(seq),
        copyLink: () => this.copyRef(seq),
        pin: on => { void this.pinSpeech(seq, on) },
        copyText: () => this.copy(line.body),
        copyMarkdown: () => this.copyMarkdown(line),
        edit: () => this.editSpeech(seq),
        fix: () => this.fixSpeech(seq, line.body, false),
        remove: () => { void this.removeSpeech(seq) },
        share: agent => { void this.ask('share', { agent, from: seq, to: seq }).catch(() => this.toast(SHARE_TEXT.failed)) },
      }) as ContextMenuEntry[]
    }

    /**
     * The menu of a speech (right click, the menu key, or the bar's "⋯"): the speech surface of the app's menu system. The right
     * button and the key keep the strip of pins on top; the "⋯" of the bar (`opener`) opens it without, the bar being the strip,
     * and a pinned group of the bar opens its own `rows`. A closed channel keeps only the copies.
     */
    private openMsgMenu(seq: number, x: number, y: number, from?: { opener: HTMLElement; rows?: ContextMenuRow[] }): void {
      const rows = from?.rows ?? this.speechEntries(seq)
      if (rows.length === 0) return
      this.menuReturn = { seq, until: Date.now() + JOIN_FOCUS_MS }
      host.menu(x, y, rows as ContextMenuEntry[], from?.opener, speechSurface(from === undefined))
    }

    /** The menu of a pill: put or take back the person's own, and who reacted. */
    private openPillMenu(seq: number, p: Pill, x: number, y: number): void {
      this.menuReturn = { seq, key: reactionKey(p.emoji), until: Date.now() + JOIN_FOCUS_MS }
      const sense = p.name ? FIVE.find(f => f.name === p.name)?.sense : undefined
      const rows: ContextMenuRow[] = [
        { heading: `${p.emoji} ${sense ? `${sense} · ` : ''}${p.count}` },
        { id: `channels.react:${reactionKey(p.emoji)}`, icon: '', label: p.mine ? 'Tirar minha reação' : `Reagir com ${p.emoji} também`, run: () => this.reactTo(seq, p.emoji) },
        'sep',
        { heading: 'Quem reagiu' },
        // Rows, not headings: the menu's tree keeps a heading only over the row that follows it, so a heading list at the end would vanish.
        ...p.by.map((b, i): ContextMenuRow => ({ id: `channels.reacted-by:${i}`, icon: '', label: b.id === USER ? 'Você' : b.name, disabled: true, dynamic: true, run: () => {} })),
      ]
      host.menu(x, y, rows as ContextMenuEntry[])
    }

    /** The list behind "+N": every pill that did not fit, each a row that puts or takes the person's reaction, with who gave it. */
    private openHiddenMenu(seq: number, hidden: readonly Pill[], x: number, y: number): void {
      this.menuReturn = { seq, key: '+n', until: Date.now() + JOIN_FOCUS_MS }
      const readOnly = this.inert()
      const rows: ContextMenuRow[] = [{ heading: 'Outras reações' }]
      for (const p of hidden) {
        const sense = p.name ? FIVE.find(f => f.name === p.name)?.sense : undefined
        rows.push({
          id: `channels.react:${reactionKey(p.emoji)}`, icon: '', label: `${p.emoji}  ${p.count} · ${whoText(p.by)}${sense ? ` · ${sense}` : ''}`,
          ...(readOnly ? { disabled: true } : { checked: p.mine }), run: () => this.reactTo(seq, p.emoji),
        })
      }
      host.menu(x, y, rows as ContextMenuEntry[])
    }

    /** After a menu closes the focus returns to the speech (or the pill) it was opened from, unless the person went somewhere else. */
    private returnMsgFocus(): void {
      const r = this.menuReturn
      if (!r || this.disposed) return
      this.menuReturn = undefined
      if (Date.now() > r.until) return
      const a = document.activeElement
      if (a !== null && a !== document.body && !a.closest('#ctx-menu')) return
      const msg = this.msgs.querySelector<HTMLElement>(`.ch-msg[data-seq="${r.seq}"], .ch-prow[data-seq="${r.seq}"]`)
      const pill = r.key !== undefined ? msg?.querySelector<HTMLElement>(`.ch-pill[data-key="${CSS.escape(r.key)}"]`) : undefined
      ;(pill ?? msg)?.focus({ preventScroll: true })
    }

    // ---------- the keyboard on the speeches ----------

    /** The label of the picker's key beside the menu row: the key of the person's own binding when she moved it, `R` otherwise. */
    private reactKeyLabel(): string {
      const own = this.boundKeys()
      return own.length > 0 ? own[0]! : REACT_DEFAULT_KEY.toUpperCase()
    }

    /** The labels of the keys the person bound to the picker's command (empty = she did not: the pane's own `R` holds). */
    private boundKeys(): string[] {
      try {
        const table = host.keyTable()
        return table.bindingsOf(REACT_COMMAND).length > 0 ? [table.hint(REACT_COMMAND)] : []
      } catch { return [] }
    }

    /** The speeches only (what a reaction may go on). */
    private sayLines(): HTMLElement[] { return [...this.msgs.querySelectorAll<HTMLElement>(':scope > .ch-msg')] }

    /** The stops of the arrows: the speeches and the polls' cards, in the order of the conversation. */
    private walkLines(): HTMLElement[] { return [...this.msgs.querySelectorAll<HTMLElement>(':scope > .ch-msg, :scope > .ch-prow')] }

    /** Moves the focus to the neighbour speech or card (or, from the log itself, to the one at the foot of what is seen). */
    private walk(from: HTMLElement | null, dir: 1 | -1): void {
      const all = this.walkLines()
      if (all.length === 0) return
      let to: HTMLElement | undefined
      if (from) {
        const at = all.indexOf(from)
        to = all[at + dir]
        // Above the first held speech there may be older ones: they are asked for, and the focus stays where it is.
        if (!to && dir === -1 && this.timeline.more) void this.loadOlder()
        if (!to) return
      } else {
        const bottom = this.msgs.getBoundingClientRect().bottom
        to = [...all].reverse().find(m => m.getBoundingClientRect().top < bottom) ?? all[all.length - 1]
      }
      if (!to) return
      to.focus({ preventScroll: true })
      to.scrollIntoView({ block: 'nearest' })
    }

    private onMsgKey(ev: KeyboardEvent): void {
      if (ev.defaultPrevented || this.picker) return
      const t = ev.target instanceof HTMLElement ? ev.target : null
      if (!t) return
      // A view that only reads has no menu of its own.
      if (readOnly && (ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey))) return
      const prow = t.closest<HTMLElement>('.ch-prow')
      if (prow && !(t instanceof HTMLInputElement) && (ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey))) {
        ev.preventDefault()
        this.keyMenuAt = performance.now()
        const r = prow.getBoundingClientRect()
        this.openPollMenu(Number(prow.dataset.seq), r.left + 16, r.top + 28)
        return
      }
      if (prow) { this.onPollKey(ev, t, prow); return }
      const msg = t.closest<HTMLElement>('.ch-msg')
      const onMsg = t === msg
      // The menu key and Shift+F10: the menu of the speech, or of the pill that holds the focus. Its own `contextmenu` event is ignored (keyMenuAt).
      if (msg && (ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey))) {
        ev.preventDefault()
        this.keyMenuAt = performance.now()
        const seq = Number(msg.dataset.seq)
        const pill = t.classList.contains('ch-pill') && t.dataset.emoji !== undefined ? pillsOf(this.tallies.get(seq), this.pendingOf(seq)).find(p => reactionKey(p.emoji) === t.dataset.key) : undefined
        const r = (pill ? t : msg).getBoundingClientRect()
        const x = Math.max(0, r.left + 16), y = Math.min(r.bottom, r.top + 28)
        if (pill && !this.inert()) this.openPillMenu(seq, pill, x, r.bottom)
        else this.openMsgMenu(seq, x, y)
        return
      }
      // Esc on something inside a speech (a pill, its "⋯") gives the focus back to the speech.
      if (ev.key === 'Escape' && msg && !onMsg && !ev.ctrlKey && !ev.altKey && !ev.metaKey) { msg.focus({ preventScroll: true }); return }
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return
      if ((ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && !ev.shiftKey && (t === this.msgs || onMsg)) {
        ev.preventDefault()
        this.walk(onMsg ? msg : null, ev.key === 'ArrowDown' ? 1 : -1)
        return
      }
      if (!onMsg || !msg || this.inert()) return
      const seq = Number(msg.dataset.seq)
      const n = Number(ev.key)
      if (ev.key.length === 1 && n >= 1 && n <= FIVE.length) { ev.preventDefault(); this.reactTo(seq, FIVE[n - 1]!.emoji); return }
      // `R` is the pane's own until the person binds the picker's command to a key of hers (then the key table's dispatcher runs it).
      if (ev.key.toLowerCase() === REACT_DEFAULT_KEY && this.boundKeys().length === 0) { ev.preventDefault(); this.openPicker(seq) }
    }

    /**
     * The keys of a poll's card. On the card: Up/Down walk to the neighbour, `1` to `n` vote (the same option again keeps the vote;
     * the "não ok" opens its reason), `M` opens the reason's field, the menu key opens the card's menu (onMsgKey). From anything inside
     * the card (an option, "⋯", the reason's field) Esc gives the focus back to the card.
     */
    private onPollKey(ev: KeyboardEvent, t: HTMLElement, prow: HTMLElement): void {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return
      const seq = Number(prow.dataset.seq)
      if (t !== prow) {
        if (ev.key === 'Escape') { ev.preventDefault(); prow.focus({ preventScroll: true }) }
        return
      }
      if ((ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && !ev.shiftKey) { ev.preventDefault(); this.walk(prow, ev.key === 'ArrowDown' ? 1 : -1); return }
      const c = this.cardFor(seq)
      if (!c?.canVote || ev.key.length !== 1) return
      const n = Number(ev.key)
      if (n >= 1 && n <= c.options.length) { ev.preventDefault(); this.chooseOption(seq, n); return }
      if (ev.key.toLowerCase() === 'm') { ev.preventDefault(); this.openReason(seq) }
    }

    /** The speech the palette's commands mean: the one that holds the focus (or held it last); the newest speech when none did. */
    private focusedMsg(): HTMLElement | undefined {
      const all = this.sayLines()
      return all.find(m => Number(m.dataset.seq) === this.lastFocusSeq) ?? all[all.length - 1]
    }

    /** A palette command: react to the focused speech with `emoji`, or open the picker on it (`undefined`). `last`: the newest speech. Answers when it was done, or the picker closed with nothing chosen. */
    async reactFocused(emoji: string | undefined, last = false, call?: string): Promise<void> {
      if (this.inert()) return
      const all = this.sayLines()
      const msg = last ? all[all.length - 1] : this.focusedMsg()
      if (!msg) return
      const seq = Number(msg.dataset.seq)
      if (emoji === undefined) return this.openPicker(seq, call)
      const reacted = this.reactTo(seq, emoji, call)
      // The palette closes after the row runs: the keyboard goes back to the speech it acted on unless the person already went elsewhere.
      setTimeout(() => {
        const a = document.activeElement
        if (!this.disposed && (a === null || a === document.body || a.closest('#palette'))) this.msgs.querySelector<HTMLElement>(`.ch-msg[data-seq="${seq}"]`)?.focus({ preventScroll: true })
      }, 80)
      return reacted
    }

    // ---------- the picker ----------

    /** Opens the reaction picker on a speech: the five with their meaning, the recent ones and the field for any other emoji. */
    openPicker(seq: number, call?: string): Promise<void> {
      if (this.inert() || this.disposed || !has('reactions')) return Promise.resolve()
      this.closePicker(false)
      let chosen: string | undefined
      let settle: (acted?: Promise<void>) => void = () => {}
      const ended = new Promise<void>(resolve => { settle = resolve })
      try { this.recents = readRecents(localStorage.getItem(RECENTS_KEY)) } catch { /* keep the held ones */ }
      this.menuReturn = undefined
      const mine = minesOf(this.tallies.get(seq), this.pendingOf(seq))
      const box = el('div', 'ch-pick')
      box.setAttribute('role', 'dialog')
      box.setAttribute('aria-label', `Reagir à fala de ${this.authorOf(seq)}`)
      // Open, it freezes the native pages (app/renderer/overlay-freeze.ts FREEZES_ATTR): over the docked card it would sit under one.
      box.dataset.freezes = ''
      box.dataset.seq = String(seq)
      const choose = (emoji: string): void => { chosen = emoji; this.closePicker(true) }

      box.append(el('h4', '', 'Com sentido combinado'))
      const five = el('div', 'ch-pk-five')
      FIVE.forEach((f, i) => {
        const b = el('button', 'ch-pk-b')
        b.type = 'button'
        b.dataset.key = reactionKey(f.emoji)
        b.append(el('span', 'e', f.emoji), el('span', 's', f.sense), el('kbd', '', String(i + 1)))
        b.setAttribute('aria-label', `${f.label}: ${f.sense}. Tecla ${i + 1}.`)
        b.setAttribute('aria-pressed', String(mine.has(reactionKey(f.emoji))))
        b.classList.toggle('on', mine.has(reactionKey(f.emoji)))
        b.addEventListener('click', () => choose(f.emoji))
        five.append(b)
      })
      box.append(five)
      if (this.recents.length > 0) {
        box.append(el('h4', '', 'Usados há pouco'))
        const rec = el('div', 'ch-pk-rec')
        for (const e of this.recents) {
          const b = el('button', 'ch-pk-b ch-pk-recent', e)
          b.type = 'button'
          b.dataset.key = reactionKey(e)
          b.setAttribute('aria-label', `Reagir com ${e}`)
          b.setAttribute('aria-pressed', String(mine.has(reactionKey(e))))
          b.classList.toggle('on', mine.has(reactionKey(e)))
          b.addEventListener('click', () => choose(e))
          rec.append(b)
        }
        box.append(rec)
      }
      box.append(el('h4', '', 'Outro emoji'))
      const other = el('div', 'ch-pk-other')
      const input = el('input', 'ch-pk-in')
      input.type = 'text'
      input.autocomplete = 'off'
      input.spellcheck = false
      input.placeholder = emojiKeyHint(navigator.platform ?? '')
      input.setAttribute('aria-label', 'Outro emoji')
      const error = el('div', 'ch-pk-err')
      error.setAttribute('role', 'alert')
      const go = el('button', 'ch-pk-go', 'Reagir')
      go.type = 'button'
      const submit = (): void => {
        const r = otherEmoji(input.value)
        if ('error' in r) { error.textContent = r.error; input.setAttribute('aria-invalid', 'true'); return }
        choose(r.emoji)
      }
      go.addEventListener('click', submit)
      input.addEventListener('input', () => { error.textContent = ''; input.removeAttribute('aria-invalid') })
      other.append(input, go)
      box.append(other, error)
      const foot = el('div', 'ch-pk-foot')
      foot.append(el('span', '', '1–5 reage'), el('span', '', 'Esc fecha'))
      box.append(foot)

      box.addEventListener('keydown', ev => {
        const k = ev.key
        if (k === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.closePicker(true); return }
        const inField = ev.target === input
        if (k === 'Enter' && inField) { ev.preventDefault(); ev.stopPropagation(); submit(); return }
        if (ev.ctrlKey || ev.altKey || ev.metaKey) return
        const n = Number(k)
        if (!inField && k.length === 1 && n >= 1 && n <= FIVE.length) { ev.preventDefault(); ev.stopPropagation(); choose(FIVE[n - 1]!.emoji); return }
        const stops = [...box.querySelectorAll<HTMLElement>('button, input')]
        const at = stops.indexOf(ev.target as HTMLElement)
        if (k === 'Tab') {
          // Tab stays inside the picker (it is a dialog over the conversation).
          if (at < 0) return
          const to = stops[ev.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at >= stops.length - 1 ? 0 : at + 1)]
          ev.preventDefault(); to?.focus()
          return
        }
        if (!inField && (k === 'ArrowRight' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowUp') && at >= 0) {
          const fwd = k === 'ArrowRight' || k === 'ArrowDown'
          const btns = stops.filter(s => s !== input && !s.classList.contains('ch-pk-go'))
          const i = btns.indexOf(ev.target as HTMLElement)
          if (i < 0) return
          ev.preventDefault()
          btns[(i + (fwd ? 1 : -1) + btns.length) % btns.length]?.focus()
        }
      })
      // A press outside closes it; the focus stays where the person went.
      const onDown = (ev: Event): void => { if (ev.target instanceof Node && !box.contains(ev.target)) this.closePicker(false) }
      document.addEventListener('pointerdown', onDown, true)
      this.msgs.parentElement?.append(box)
      this.picker = { box, seq, input, error, off: () => document.removeEventListener('pointerdown', onDown, true), closed: () => settle(chosen === undefined ? undefined : this.reactTo(seq, chosen, call)) }
      // A menu that opened the picker gives the focus back to its own opener as it closes: the picker takes it again.
      const first = box.querySelector<HTMLElement>('.ch-pk-b')
      first?.focus()
      for (const ms of [0, 80]) setTimeout(() => { if (this.picker?.box === box && !box.contains(document.activeElement)) first?.focus() }, ms)
      return ended
    }

    /** Closes the picker; `back`: the focus goes to the speech it was opened on. */
    private closePicker(back: boolean): void {
      const p = this.picker
      if (!p) return
      this.picker = undefined
      p.off()
      const had = p.box.contains(document.activeElement)
      p.box.remove()
      if (back || had) this.msgs.querySelector<HTMLElement>(`.ch-msg[data-seq="${p.seq}"]`)?.focus({ preventScroll: true })
      p.closed()
    }

    /**
     * The text of a speech as nodes (never innerHTML): the http(s) and tether:// links in it are links of the app (targetAnchor),
     * with every gesture of a link and a plain click that opens too. `files`: how many files the
     * speech carries, the numbers its `[imagem N]` / `[anexo N]` may point at.
     */
    private speech(body: string, files = 0): HTMLElement {
      const box = el('div', 'ch-speech')
      const paths: PendingPath[] = []
      box.append(markdownNodes(body, {
        leaf: (text, parent) => {
          // markdown-it's linkify does not know tether://, and a text already inside a link must not nest another (nor a reference's button).
          if (parent.closest('a')) { this.plainSpeech(parent, text); return }
          let at = 0
          for (const l of detectUrlLinks(text)) {
            if (l.start > at) this.pathSpeech(parent, text.slice(at, l.start), paths, t => this.plainSpeech(parent, t, files))
            parent.append(this.bitOr(l.url, () => this.linkAnchor(l.url, l.url)))
            at = l.end
          }
          if (at < text.length) this.pathSpeech(parent, text.slice(at), paths, t => this.plainSpeech(parent, t, files))
        },
        // Code stays literal text; only the path in it may become a link (a URL in code stays text, and wins over a path inside it).
        code: (text, parent) => this.pathSpeech(parent, text, paths, t => { parent.append(t) }, detectUrlLinks(text)),
        link: (href, parent, text) => {
          const a = this.linkAnchor(href, undefined, text)
          parent.append(a)
          return a
        },
      }))
      this.resolvePaths(paths)
      return box
    }

    /**
     * `text` into `parent`: each absolute path in it that the app may confirm is a placeholder (a span with the very same text)
     * queued in `paths`; the rest goes through `emit`. Where the host cannot resolve (the web, no disk) everything is `emit`.
     */
    private pathSpeech(parent: HTMLElement, text: string, paths: PendingPath[], emit: (text: string) => void, skip: ReadonlyArray<{ start: number; end: number }> = []): void {
      if (!host.resolvePath) { emit(text); return }
      const found = pathCandidates(text, pathOs, skip).slice(0, Math.max(0, MAX_PATHS_PER_SPEECH - paths.length))
      let at = 0
      for (const c of found) {
        if (c.start > at) emit(text.slice(at, c.start))
        const slot = el('span', 'ch-speech-path', c.text)
        parent.append(slot)
        paths.push({ slot, text: c.text })
        at = c.end
      }
      if (at < text.length) emit(text.slice(at))
    }

    /** Asks about the queued paths (cached per path) and turns each existing one into its link, in place: no re-render. */
    private resolvePaths(paths: PendingPath[]): void {
      for (const p of paths) {
        void resolveSpeechPath(candidateOnDisk(p.text)).then(hit => {
          if (!hit || this.disposed || !p.slot.parentNode) return
          p.slot.replaceWith(this.targetAnchor(pathTarget(p.text, hit), p.text))
        })
      }
    }

    /**
     * The app link for a URL (targetAnchor). `shows`: the text a
     * markdown link shows; when it is not the address itself the tip tells the real one, and when it spells ANOTHER address
     * (linkDisguise) the click asks first.
     */
    private linkAnchor(url: string, text?: string, shows?: string): HTMLAnchorElement {
      return this.targetAnchor(linkTargetOfUrl(url), text, url, shows)
    }

    /**
     * The anchor of a ready target (a file found in a speech, or the target of a URL). In the app it is the app's link element
     * (every gesture of a link; a plain click opens too, the speech being text to read), with the disguise asked before it opens.
     * The remote web client has no such element: there a plain click follows and the right button asks the host's link menu.
     */
    private targetAnchor(target: LinkTarget, text?: string, url?: string, shows?: string): HTMLAnchorElement {
      const tip = shows === undefined || url === undefined ? undefined : linkTip(shows, url)
      const disguise = shows === undefined || url === undefined ? undefined : linkDisguise(shows, url)
      const confirm = async (): Promise<boolean> =>
        !disguise || (await host.ask(disguisedLinkDialog(disguise)).catch(() => undefined))?.choice === 'follow'
      let a: HTMLAnchorElement
      if (host.linkElement) {
        // No text: a markdown link's own nodes go inside it afterwards (speech-markdown.ts), never the address on top.
        a = host.linkElement(target, { text: text ?? '', plainOpens: true, className: 'ch-link', ...(tip ? { title: tip } : {}), ...(disguise ? { before: confirm } : {}) })
      } else {
        a = el('a', 'ch-link', text)
        a.href = '#'
        if (tip) a.title = tip
        a.addEventListener('click', ev => { ev.preventDefault(); void confirm().then(ok => { if (ok) host.follow(target) }) })
        a.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); host.linkMenu(ev.clientX, ev.clientY, target) })
      }
      if (disguise) a.dataset.disguised = ''
      return a
    }

    /**
     * Plain text into `p`, with each `@name` of a known member lightly highlighted and each `#name` of an open channel a button that
     * brings that channel's pane forward (text nodes, spans and buttons only, never innerHTML). A closed or unknown channel stays text.
     * Each `[imagem N]` / `[anexo N]` with N among the speech's `files` is a button that brings the file's card N into view; a
     * number the speech does not carry stays text.
     */
    private plainSpeech(p: HTMLElement, text: string, files = 0): void {
      const members = this.answer?.members ?? []
      const channels = openChannels()
      // A speech's address (`<name>#<seq>`) names any known channel, open or closed (a closed one opens to be read). Another
      // channel's only where the host can open it (the app); this one's only up to its last line.
      const known = channelList().filter(c => c.id === this.channelId || tabs)
      const spans: Array<{ start: number; end: number; name: string; channel?: ChannelSummary; file?: number; speech?: { channel: ChannelSummary; seq: number }; bit?: true }> = [
        // Another extension's bits come first: on a tie of place they win (app/renderer/link-bits.ts).
        ...(p.closest('a') ? [] : host.bits?.find(text) ?? []).map(r => ({ start: r.start, end: r.end, name: '', bit: true as const })),
        ...(members.length === 0 ? [] : mentionSpans(text, members.map(m => m.name))),
        ...channelSpans(text, channels.map(c => c.name)).map(s => ({ ...s, channel: channels.find(c => c.name === s.name)! })),
        ...refSpans(text, files).map(s => ({ start: s.start, end: s.end, name: '', file: s.n })),
        ...speechRefSpans(text, known.map(c => c.name), (name, seq) => name !== this.answer?.channel.name || mayExist(seq, this.timeline.last))
          .map(s => ({ start: s.start, end: s.end, name: '', speech: { channel: known.find(c => c.name === s.name)!, seq: s.seq } })),
      ].sort((x, y) => x.start - y.start)
      let at = 0
      for (const s of spans) {
        if (s.start < at) continue
        if (s.start > at) p.append(text.slice(at, s.start))
        if (s.bit) {
          const token = text.slice(s.start, s.end)
          p.append(this.bitOr(token, () => document.createTextNode(token)))
          at = s.end
          continue
        }
        if (s.file !== undefined) {
          p.append(this.fileRefButton(text.slice(s.start, s.end), s.file))
          at = s.end
          continue
        }
        if (s.speech) {
          p.append(this.speechRefButton(text.slice(s.start, s.end), s.speech.channel, s.speech.seq))
          at = s.end
          continue
        }
        if (s.channel) {
          const ch = s.channel
          const b = el('button', 'ch-mention ch-chanref', text.slice(s.start, s.end))
          b.type = 'button'
          b.title = HASH_TEXT.open(ch.name)
          b.dataset.channelRef = ch.id
          b.addEventListener('click', () => host.follow({ kind: 'channel', id: ch.id }))
          p.append(b)
          at = s.end
          continue
        }
        const m = el('span', 'ch-mention', text.slice(s.start, s.end))
        const id = members.find(x => x.name === s.name)?.id
        if (id !== undefined) hueStyle(m, hueOf(id))
        m.dataset.member = s.name
        p.append(m)
        at = s.end
      }
      if (at < text.length) p.append(text.slice(at))
    }

    /** `token` drawn by another extension's bit (a span the provider fills), or what `plain` makes when none claims it. */
    private bitOr(token: string, plain: () => Node): Node {
      const slot = el('span', 'ch-bit')
      return host.bits?.draw(token, slot) ? slot : plain()
    }

    /** A speech's address in a text (`tether-dev#285`): a click goes to that speech, here or in its channel. */
    private speechRefButton(text: string, ch: ChannelSummary, seq: number): HTMLButtonElement {
      const b = el('button', 'ch-mention ch-speechref', text)
      b.type = 'button'
      b.title = ch.id === this.channelId ? REF_TEXT.goTo(seq) : REF_TEXT.goToIn(ch.name, seq)
      b.dataset.speechRef = `${ch.id}#${seq}`
      b.addEventListener('click', ev => { ev.stopPropagation(); this.goToSpeech(ch.id, seq) })
      return b
    }

    /** A reference to the speech's n-th file: a click brings that file's card into view, focuses it and marks it for a moment. */
    private fileRefButton(text: string, n: number): HTMLButtonElement {
      const b = el('button', 'ch-mention ch-fileref', text)
      b.type = 'button'
      b.title = FILE_REF_TIP(n)
      b.dataset.fileRef = String(n)
      b.addEventListener('click', ev => {
        ev.stopPropagation()
        const card = b.closest('.ch-msg')?.querySelector<HTMLElement>(`.ch-msg-files [data-n="${n}"]`)
        if (!card) return
        card.scrollIntoView?.({ block: 'nearest' })
        card.focus({ preventScroll: true })
        card.classList.add('ch-flash')
        setTimeout(() => card.classList.remove('ch-flash'), FILE_REF_FLASH_MS)
      })
      return b
    }

    /**
     * Who someone is, as one target, wherever the channel shows it: what leads the name (identity-cells.ts) and the name (`cls`), with
     * one hover, one tip and one Tab stop. Who opens something (opensOf) is a button: an agent's, with the gestures of a link
     * (link-gesture-rules.ts); a soul's and the person's, to the card. The rest is plain. All but the person's keep the menu of the name.
     * `rowMenu`: a right-click on it reaches the member row's own menu by bubbling, so it does not open one itself.
     */
    private identityEl(id: string, cls: string, name: string, { crown = false, rowMenu = false }: { crown?: boolean; rowMenu?: boolean } = {}): HTMLElement {
      const apart = host.pair?.apart?.(id) === true
      const opens = this.opensOf(id)
      const box: HTMLElement = el(opens ? 'button' : 'span', !opens ? 'ch-ident' : 'tab' in opens ? 'ch-ident ch-ident-link ch-agent' : 'ch-ident ch-ident-link')
      const type = this.typeOf(id)
      const ident = identityOfAgent(id, name)
      const cells = identityCells(id, type, ident, apart ? { only: 'engine' } : { crown })
      // The cells' own tips would each cut the one of the whole: it says the engine and the emblem itself.
      for (const c of cells) c.removeAttribute('title')
      box.append(...cells, el('span', cls, name))
      if (!opens && !isBeingId(id)) return box
      if (id !== USER) box.dataset.agent = id
      const label = ident.kind === '' || whoIs(id, type) !== 'agent' ? name : identityLabel(ident)
      box.title = !opens ? label : 'tab' in opens ? tabTip(id, label) : CARD_TEXT.open(name, opens.mine)
      if (opens) {
        box.setAttribute('type', 'button')
        box.setAttribute('aria-label', label)
        box.addEventListener('click', ev => { if ('tab' in opens) this.openIdentity(id, opens.tab, box, ev); else this.openCard(id, opens, box, ev) })
        // An identity has no "outside": the middle button does nothing, the system's autoscroll included.
        box.addEventListener('mousedown', ev => { if (ev.button === 1) ev.preventDefault() })
      }
      if (id !== USER && !rowMenu && !apart && manages()) box.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); this.openNameMenu(id, name, ev.clientX, ev.clientY) })
      return box
    }

    /** A click on a soul's or the person's identity: the card, by the plain click (or Enter) alone. */
    private openCard(id: string, { card, mine }: Extract<Opens, { card: UserRef }>, from: HTMLElement, ev: MouseEvent): void {
      ev.stopPropagation()
      if (!host.users || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return
      const inRow = from.closest('.ch-mrow') !== null, inHead = this.titleBox.contains(from)
      openUserCard(host.users, card, {
        mine, hue: hueOf(id),
        // The identity was drawn again under the card: the keyboard goes to the new one.
        lost: () => {
          if (this.disposed || (inRow && this.focusMember(id, 'name'))) return
          const owner = inHead ? this.titleBox.querySelector<HTMLElement>('.ch-ident-link') : null
          if (owner) owner.focus({ preventScroll: true }); else this.focusView()
        },
      })
    }

    /** A click on an agent's identity: what the table of link gestures says, a plain click opening; Alt+click peeks too. */
    private openIdentity(id: string, url: string, from: HTMLElement, ev: MouseEvent): void {
      if (!tabs || isPeekModifier(ev)) { host.peek(id); return }
      const act = linkGesture(ev, { mac: IS_MAC, plainOpens: true })
      if (act === 'open') {
        // An agent with no pane has no tab to go to (the link would ask to reopen a closed tab): opening it is the peek card.
        if (noDesk(id)) host.peek(id); else host.follow(linkTargetOfUrl(url))
      } else if (act === 'peek' || act === 'view') {
        const over = paneAreaOf(from)
        host.follow(linkTargetOfUrl(url), { how: act, ...(over ? { over } : {}) })
      }
    }

    /** A gesture on a member (the commands ask the consequence in their dialog). Taking someone out may leave the list empty: the focus then goes to the accent. */
    /** The person's gesture on one agent: deafen and undeafen go straight to the daemon (the app's own requests, no dialog). */
    private deafenAct(act: 'deafen' | 'undeafen', agent: string): void {
      void this.ask(act, { agent }).catch(() => this.toast(PANE_TEXT.deafenFailed))
    }

    /** What the member's menu and bar need to know of a row; the remote has no bar and cannot deafen. */
    private menuInput(m: MemberRow): MemberMenuInput {
      return { name: m.name, owner: m.crown, ...(this.commands() ? {} : { powerless: true }), ...(barredOf(this.answer?.channel) ? { voiceless: true } : {}), muted: m.muted, fromDesk: m.fromDesk, noDesk: m.noDesk, deafened: m.deafened, canDeafen: host.actionBar !== undefined, give: this.mayGive(), interrupt: this.canInterrupt() && host.busy?.is(m.id) === true }
    }

    private memberAct(act: 'mute' | 'unmute' | 'remove', agent: string): void {
      if (act === 'remove') this.joinFocusUntil = Date.now() + JOIN_FOCUS_MS
      const owner = this.answer?.channel.owner.kind === 'agent' && this.answer.channel.owner.id === agent
      // Taking the owner out keeps the command's dialog (it tells that he gives up the channel); every other gesture acts at once.
      if (act === 'remove' && owner) { void host.run(CMD.remove, { channel: this.channelId, agent }); return }
      if (act === 'remove') { void this.removeMember(agent); return }
      void host.run(CMD[act], { channel: this.channelId, agent, confirmed: true })
    }

    /** Takes a member out at once and offers to put it back ("Desfazer" calls it again, as the daemon's own `join`). */
    private async removeMember(agent: string): Promise<void> {
      const name = this.answer?.members.find(x => x.id === agent)?.name ?? agent
      try {
        await this.ask('remove', { agent })
      } catch (e) {
        void host.ask(failedDialog('Tirar agente', (e as { code?: string }).code ?? 'unknown', e instanceof Error ? e.message : undefined)).catch(() => undefined)
        return
      }
      if (this.disposed) return
      host.toast?.({
        text: `${name} saiu de #${this.answer?.channel.name ?? this.channelId}`, ms: UNDO_MS,
        action: { label: 'Desfazer', run: () => { void this.ask('join', { agent }).catch(() => this.toast(PANE_TEXT.undoFailed(name))) } },
      })
    }

    // ---------- the focus around a member's gestures (G9) ----------

    /** The stop of a button of a member's row: its `data-act`, or "name" for the identity. */
    private actOf(node: Element | null): string {
      if (!(node instanceof HTMLElement)) return 'more'
      return node.dataset.act ?? (node.classList.contains('ch-ident-link') ? 'name' : 'more')
    }

    /** Remembers where the focus returns to for a gesture on this member: its `act` button, and the neighbours for when the row goes away. */
    private markReturn(id: string, act: string): void {
      const ids = [...this.side.querySelectorAll<HTMLElement>('.ch-mrow[data-member]')].map(r => r.dataset.member!)
      const at = ids.indexOf(id)
      const next = at < 0 ? [] : [...ids.slice(at + 1), ...ids.slice(0, at).reverse()]
      this.memberReturn = { id, act, next, until: Date.now() + JOIN_FOCUS_MS }
    }

    /** Puts the focus on a button of a member's row, or of hers (USER): that one (or, when that one cannot take it, on the row's "⋯" or name); false when the row is not there. */
    private focusMember(id: string, act: string): boolean {
      const row = this.side.querySelector<HTMLElement>(id === USER ? '.ch-mrow.ch-me' : `.ch-mrow[data-member="${CSS.escape(id)}"]`)
      if (!row) return false
      if (act === 'select') { row.focus(); return document.activeElement === row }
      const own = act === 'mute' || act === 'unmute' ? '[data-act="mute"], [data-act="unmute"]' : act === 'name' ? '.ch-ident-link' : `[data-act="${act}"]`
      for (const sel of [own, '.ch-mmore', '.ch-ident-link']) {
        const b = row.querySelector<HTMLElement>(sel)
        if (!b) continue
        b.focus()
        if (document.activeElement === b) return true
      }
      return false
    }

    /**
     * After a menu or a dialog closes (or the list is redrawn under the focus): the focus goes back to the button the person pressed, to the
     * next row when the member is gone, to the accent "Juntar agente…" when nobody is left. Only when the focus is lost: never taken from a
     * place the person went to.
     */
    private returnFocus(): void {
      const r = this.memberReturn
      if (!r || this.disposed) return
      if (Date.now() > r.until) { this.memberReturn = undefined; return }
      const a = document.activeElement
      if (a !== null && a !== document.body) return
      if (!this.sideShown()) { (this.isNarrow() ? this.fold : this.membersBtn ?? this.barPin('members'))?.focus(); return }
      if (this.focusMember(r.id, r.act)) return
      for (const id of r.next) if (this.focusMember(id, 'more')) return
      if (this.noMembers()) this.joinAnchor()?.focus()
    }

    /** The channel can be given: hers, open and not a desk's (the desk's owner is the desk's). */
    private mayGive(): boolean {
      return this.hers() && !this.isClosed() && this.answer?.channel.desk === undefined
    }

    /**
     * The member's menu (plan 2.6) at page coordinates; `act` is the stop it was opened from (where the focus comes back to).
     * Whole by default; the bar's "⋯" opens it without the strip (the bar is the strip), as the `opener`.
     */
    private openMemberMenu(m: MemberRow, x: number, y: number, o: { act?: string; strip?: boolean; opener?: HTMLElement } = {}): void {
      this.markReturn(m.id, o.act ?? 'more')
      // A host with no bar draws its own "⋯", lit here; the bar's is lit by the menu it opens.
      if (!host.actionBar) this.side.querySelector(`.ch-mrow[data-member="${CSS.escape(m.id)}"] .ch-mmore`)?.setAttribute('aria-expanded', 'true')
      this.showAgentMenu(m.id, memberMenu(this.menuInput(m)), x, y, m, o.strip ?? true, o.opener)
    }

    /**
     * The menu of an agent's name wherever the name shows (the member's row, the author of a speech, the owner in the header): the way
     * to its pane on top, then the member's rows. Who is no longer a member (or any name of a closed channel) has only the way and the link.
     */
    private openNameMenu(id: string, name: string, x: number, y: number): void {
      const m = this.isClosed() || !this.answer ? undefined : memberRows(this.answer, undefined, noDesk).find(r => r.id === id)
      this.showAgentMenu(id, m ? memberMenu(this.menuInput(m)) : agentNameMenu(name, noDesk(id)), x, y, m)
    }

    private showAgentMenu(id: string, entries: MemberMenuEntry[], x: number, y: number, m?: MemberRow, strip = true, opener?: HTMLElement): void {
      const rows = this.agentMenuRows(id, entries, x, y, m)
      // Nothing to run (a soul that left the channel, seen from afar): no menu.
      if (!rows.some(r => r !== 'sep' && !('heading' in r))) return
      // The menu takes headings (the core's `fromExtMenu`); only its declared parameter type leaves them out.
      // A member's menu is the member surface (its pins are the bar's); the name of someone who left has no marks.
      host.menu(x, y, rows as ContextMenuEntry[], opener, m && host.actionBar ? memberSurface(strip) : undefined)
    }

    /**
     * The menu of a member's row in the members' box (the core's `rowMenu`): the same rows as the member's menu here, with the same
     * ids; undefined when the agent is not a member now (or the channel is closed), so the box draws no bar for it.
     */
    memberMenuRows(id: string, at?: { x: number; y: number }): ContextMenuRow[] | undefined {
      if (!this.answer || this.still()) return undefined
      // Asked per row in view (no `at`): from the index. At a gesture (`at`) the row is made fresh: its way (go or peek) reads where the agent is now.
      const m = at === undefined ? this.memberNow(id) : memberRows(this.answer, undefined, noDesk).find(r => r.id === id)
      if (!m) return undefined
      return this.agentMenuRows(id, memberMenu(this.menuInput(m)), at?.x ?? 0, at?.y ?? 0, m)
    }

    /** The member a row stands for, while its menu holds (an open channel the person manages); the rows by id are made once per answer (checked by identity). */
    private memberNow(id: string): MemberRow | undefined {
      if (!this.answer || this.still() || !manages()) return undefined
      if (this.menuIndex?.answer !== this.answer) this.menuIndex = { answer: this.answer, rows: new Map(memberRows(this.answer, undefined, noDesk).map(r => [r.id, r])) }
      return this.menuIndex.rows.get(id)
    }

    private menuIndex: { answer: MembersAnswer; rows: Map<string, MemberRow> } | undefined
    /** The header warns that a member does not hear now (hearWarn): the members are asked again after a line meanwhile. */
    private hearWaiting = false

    /** The rows of an agent's menu (the member's, or only the way to it), each with what it runs. */
    private agentMenuRows(id: string, entries: MemberMenuEntry[], x: number, y: number, m?: MemberRow): ContextMenuRow[] {
      const run: Record<string, () => void> = {
        go: () => (noDesk(id) ? host.peek(id) : host.follow(linkTargetOfUrl(agentLinkOf(id) ?? ''))),
        peek: () => host.peek(id),
        copy: () => host.copyLink(id),
        ...(m ? {
          mute: () => this.memberAct('mute', id),
          unmute: () => this.memberAct('unmute', id),
          deafen: () => this.deafenAct('deafen', id),
          undeafen: () => this.deafenAct('undeafen', id),
          remove: () => this.memberAct('remove', id),
          give: () => { void host.run(CMD.give, { channel: this.channelId, agent: id }) },
          talk: () => this.composer.address(m.name),
          interrupt: () => { void this.interrupt(id) },
        } : {}),
      }
      // From afar there is no tab: its ways (go, the identity block, the link) are left out, and a separator left last goes too.
      const AFAR_OMITS = new Set(['go', 'identity', 'copy'])
      // Who has nothing to open (a soul) has no way to it either, nor a link that leads there.
      const WAYS = new Set(['go', 'peek', 'copy'])
      const opens = agentLinkOf(id) !== undefined
      const kept = entries.filter(e => e === 'sep' || 'heading' in e || ((tabs || !AFAR_OMITS.has(e.id)) && (opens || !WAYS.has(e.id))))
      while (kept.length > 0 && kept[kept.length - 1] === 'sep') kept.pop()
      // "Identidade" (Renomear…, Emblema…, Cor…) is the core's block: its rows take the place of this one, popovers opening at the click.
      const identity = (): ContextMenuRow[] => host.identityMenu?.(id, { x, y }) ?? []
      const rows: ContextMenuRow[] = kept.flatMap((e): ContextMenuRow[] =>
        e === 'sep' || 'heading' in e ? [e]
          : e.id === 'identity' ? identity()
            : [{ id: MEMBER_MENU_ROW_ID[e.id], icon: e.icon, label: e.label, run: run[e.id]!, ...(e.hint ? { hint: e.hint } : {}), ...(e.danger ? { danger: true } : {}), ...(e.pin ? { pin: e.pin } : {}) }])
      // With the ways left out, a separator may come right under the heading: it parts nothing.
      return rows.filter((r, i) => { const before = rows[i - 1]; return !(r === 'sep' && before !== undefined && before !== 'sep' && 'heading' in before) })
    }

    /**
     * The action bar of a member's row in the column (member-bars.ts): its pins are drawn from the rows of the member's own
     * menu, the list its "⋯" opens, so anything pinned there is a button here. A pin runs the row as it is at the click.
     */
    private buildMemberBar(rec: MemberBarRow & { m: MemberRow }, refreshed: () => void): HostBar | undefined {
      const rows = (at?: { x: number; y: number }): ContextMenuRow[] => (rec.m ? this.agentMenuRows(rec.id, memberMenu(this.menuInput(rec.m)), at?.x ?? 0, at?.y ?? 0, rec.m) : [])
      /** The name of the member on each button (an icon has no text), once. */
      const named = (label: string): string => (label.includes(rec.m.name) ? label : PANE_TEXT.on(label, rec.m.name))
      const button = (id: string): HTMLElement | undefined => [...rec.holder.querySelectorAll<HTMLElement>('button.ab-act')].find(b => b.dataset.id === id && !b.hidden)
      const act = (id: string): void => {
        const r = (button(id) ?? rec.holder).getBoundingClientRect()
        const gesture = MEMBER_ACT_OF_ROW[id]
        if (gesture !== undefined && gesture !== 'talk') this.markReturn(rec.id, gesture)
        rowById(rows({ x: r.left, y: r.bottom }), id)?.run()
      }
      // The stops the pane and its tests know a member's buttons by: `data-act`.
      const stamp = (el: HTMLElement): void => {
        for (const b of el.querySelectorAll<HTMLElement>('button.ab-act')) {
          if (b.classList.contains('ab-more')) { b.dataset.act = 'more'; continue }
          const gesture = MEMBER_ACT_OF_ROW[b.dataset.id ?? '']
          if (gesture !== undefined) b.dataset.act = gesture === 'mute' && rec.m.muted ? 'unmute' : gesture === 'deafen' && rec.m.deafened ? 'undeafen' : gesture
          b.setAttribute('aria-label', named(b.dataset.label ?? ''))
        }
      }
      let bar: HostBar | undefined
      bar = host.actionBar?.({
        surface: { id: MEMBER_SURFACE_ID, label: MEMBER_SURFACE_LABEL },
        label: PANE_TEXT.memberBar(rec.m.name),
        moreLabel: PANE_TEXT.memberMore(rec.m.name),
        moreClass: 'ch-mmore',
        entries: () => rowBarEntries(rows(), act).map(e => (e === 'sep' ? e : { ...e, tip: named(e.label) })),
        openMenu: (x, y, opener, sub) => {
          if (sub) host.menu(x, y, sub as ContextMenuEntry[], opener, memberSurface(false))
          else this.openMemberMenu(rec.m, x, y, { strip: false, opener })
        },
        onRefresh: () => { if (bar) stamp(bar.element); refreshed() },
      })
      if (bar) stamp(bar.element)
      return bar
    }

    /** The whole menu of a member's row, with the strip: the right button, and the menu key or Shift+F10 on anything in it. */
    private wireMemberMenu(row: HTMLElement, m: MemberRow, more?: HTMLElement): void {
      row.addEventListener('contextmenu', ev => {
        ev.preventDefault()
        // The keyboard's own menu key already opened it (below): its `contextmenu` event is the same gesture.
        if (performance.now() - this.keyMenuAt < 400) return
        this.openMemberMenu(m, ev.clientX, ev.clientY)
      })
      row.addEventListener('keydown', ev => {
        if (!(ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey))) return
        ev.preventDefault()
        this.keyMenuAt = performance.now()
        const fallback = more ?? row.querySelector<HTMLElement>('.ch-mmore') ?? row
        const at = ev.target instanceof HTMLElement && ev.target.getClientRects().length > 0 ? ev.target : fallback
        const r = at.getBoundingClientRect()
        this.openMemberMenu(m, r.left, r.bottom, { act: this.actOf(at) })
      })
    }

    // ---------- batch actions on the members (selection mode) ----------

    private batchMembers(): BatchMember[] {
      if (!this.answer) return []
      return memberRows(this.answer, undefined, noDesk).filter(r => this.batchSel.has(r.id)).map(r => ({ id: r.id, name: r.name, owner: r.crown, muted: r.muted, deafened: r.deafened }))
    }

    private setBatchMode(on: boolean): void {
      if (this.batchMode === on && (on || this.batchSel.size === 0)) return
      this.batchMode = on
      if (!on) this.batchSel.clear()
      this.paintMembers()
    }

    private toggleBatch(id: string): void {
      if (this.batchSel.has(id)) this.batchSel.delete(id); else this.batchSel.add(id)
      // A tick turns the mode on; only "Desmarcar", Esc or closing the box turn it off (the last one unticked keeps the boxes).
      this.batchMode = true
      this.markReturn(id, 'select')
      this.paintMembers()
    }

    /** One request per member, in order, each the per-member ask the menu uses (no new protocol); the failures are told one by one. */
    private async runEach(act: BatchAct | 'join', ids: readonly string[], nameOf: (id: string) => string): Promise<{ ok: string[]; failed: BatchFailure[] }> {
      const ok: string[] = []
      const failed: BatchFailure[] = []
      for (const agent of ids) {
        try { await this.ask(act, { agent }); ok.push(agent) } catch (e) {
          const err = e as { code?: string; message?: string }
          failed.push({ name: nameOf(agent), code: err.code ?? 'unknown', ...(err.message ? { reason: err.message } : {}) })
        }
      }
      return { ok, failed }
    }

    private async runBatch(act: BatchAct): Promise<void> {
      if (this.batchBusy || this.disposed) return
      const action = batchActions(this.batchMembers(), host.actionBar !== undefined).find(a => a.act === act)
      if (!action || action.disabled) return
      const names = new Map((this.answer?.members ?? []).map(m => [m.id, m.name]))
      const nameOf = (id: string): string => names.get(id) ?? id
      const channel = this.answer?.channel.name ?? this.channelId
      if (act === 'remove') {
        const a = await host.ask(removeBatchDialog(action.ids.map(nameOf), channel)).catch(() => undefined)
        if (a?.choice !== 'remove') return
        this.joinFocusUntil = Date.now() + JOIN_FOCUS_MS
      }
      this.batchBusy = true
      let res: { ok: string[]; failed: BatchFailure[] }
      try { res = await this.runEach(act, action.ids, nameOf) } finally { this.batchBusy = false }
      if (!this.disposed) {
        this.batchSel.clear()
        this.batchMode = false
        this.paintMembers()
      }
      const undo = res.ok.length > 0 ? undoPlan(act, res.ok) : undefined
      const text = res.failed.length > 0 ? failureText(act, res.failed, res.ok.length) : doneText(act, res.ok.map(nameOf))
      const ms = res.failed.length > 0 ? BATCH_FAIL_MS : BATCH_UNDO_MS
      const run = undo ? (): void => { void this.undoBatch(act, undo, nameOf) } : undefined
      this.showBatchNote(text, ms, run)
    }

    /**
     * The one notice of a batch: drawn at the foot of the members' column (it survives the list's redraws until it goes or is
     * dismissed). Where the column cannot be seen, the core's corner notice takes its place (handBatchNote).
     */
    private showBatchNote(text: string, ms: number, undo?: () => void): void {
      this.clearBatchNote()
      const toast = (left: number): void => { host.toast?.({ text, ms: left, ...(undo ? { action: { label: 'Desfazer', run: undo } } : {}) }) }
      if (this.disposed) { toast(ms); return }
      const until = Date.now() + ms
      const note = el('div', 'ch-batch-note')
      note.setAttribute('role', 'status')
      note.append(el('span', 'ch-batch-note-t', text))
      if (undo) {
        const b = el('button', 'ch-batch-note-act', 'Desfazer')
        b.type = 'button'
        b.addEventListener('click', () => { this.clearBatchNote(); undo() })
        note.append(b)
      }
      const x = el('button', 'ch-batch-note-x', '×')
      x.type = 'button'
      x.title = 'Dispensar'
      x.setAttribute('aria-label', 'Dispensar')
      x.addEventListener('click', () => this.clearBatchNote())
      note.append(x)
      // The observer hears the column hidden by whoever holds it (another host's sheet), which no paint of this pane tells.
      const seen = new ResizeObserver(() => this.handBatchNote())
      this.batchNote = { el: note, timer: setTimeout(() => this.clearBatchNote(), ms), seen, toToast: () => toast(Math.max(0, until - Date.now())) }
      this.side.append(note)
      seen.observe(note)
      this.handBatchNote()
    }

    /** Moves the notice to the corner once the person cannot see it here (box closed, pane hidden or gone): one of the two, never both. */
    private handBatchNote(gone = false): void {
      const note = this.batchNote
      if (!note || !host.toast || (!gone && note.el.getClientRects().length > 0)) return
      this.clearBatchNote()
      note.toToast()
    }

    private clearBatchNote(): void {
      if (!this.batchNote) return
      clearTimeout(this.batchNote.timer)
      this.batchNote.seen.disconnect()
      this.batchNote.el.remove()
      this.batchNote = undefined
    }

    private async undoBatch(act: BatchAct, plan: ReturnType<typeof undoPlan>, nameOf: (id: string) => string): Promise<void> {
      // Also after the pane closed: the corner notice still offers it.
      const back = await this.runEach(plan.kind === 'join' ? 'join' : plan.act, plan.ids, nameOf)
      if (back.failed.length > 0) host.toast?.({ text: failureText(act, back.failed, back.ok.length, 'desfazer'), ms: BATCH_FAIL_MS })
    }

    /**
     * The box's head. Out of the selection mode: "Membros N", "Selecionar" (quiet, icon only), "Adicionar" (the accent) and the ✕ that
     * closes the box. In the mode: how many are marked, "Todos", "Desmarcar" and the batch actions, icon only, out of reach with none marked.
     */
    private membersHead(shown: readonly string[], selectable: boolean, total: number): HTMLElement {
      const head = el('div', 'ch-sec ch-mhead')
      const btn = (cls: string, label: string, icon: Parameters<typeof glyph>[0] | undefined, run: () => void): HTMLButtonElement => {
        const b = icon ? this.actionBtn(cls, label, icon, run) : el('button', cls, label)
        b.type = 'button'
        if (!icon) b.addEventListener('click', ev => { ev.stopPropagation(); run() })
        return b
      }
      if (this.batchMode) {
        head.classList.add('marked')
        head.setAttribute('role', 'toolbar')
        head.setAttribute('aria-label', 'Ações em lote')
        const sel = this.batchMembers()
        const n = el('span', 'ch-mhead-t', selectedLabel(sel.length))
        n.setAttribute('aria-live', 'polite')
        head.append(n)
        head.append(btn('ch-mtxt', 'Todos', undefined, () => { for (const id of shown) this.batchSel.add(id); this.paintMembers() }))
        head.append(btn('ch-mtxt', 'Desmarcar', undefined, () => this.setBatchMode(false)))
        head.append(el('span', 'ch-mhead-sp'))
        const canDeafen = host.actionBar !== undefined
        for (const a of sel.length > 0 ? batchActions(sel, canDeafen) : idleBatchActions(canDeafen)) {
          const label = a.count !== null ? `${a.label} (${a.count})` : a.label
          const b = btn(`ch-act ch-batch-act${a.danger ? ' danger' : ''}`, label, BATCH_ICON[a.act], () => { if (!a.disabled) void this.runBatch(a.act) })
          b.dataset.batch = a.act
          if (a.count !== null) b.append(el('em', '', String(a.count)))
          if (a.disabled) { b.setAttribute('aria-disabled', 'true'); b.title = a.why ?? label }
          head.append(b)
        }
        return head
      }
      const title = el('h2', 'ch-mhead-t', 'Membros')
      title.append(el('span', 'ch-mhead-n', String(total)))
      head.append(title, el('span', 'ch-mhead-sp'))
      if (selectable) {
        head.append(btn('ch-act ch-mpick-btn', 'Selecionar: marcar membros para agir sobre vários', 'list-checks', () => {
          this.batchMode = true
          this.paintMembers()
          this.side.querySelector<HTMLElement>('.ch-mrow.ch-mpick')?.focus()
        }))
      }
      if (!this.still() && this.commands() && !this.isBroadcast()) {
        const add = btn('ch-mtxt ch-madd', 'Adicionar', undefined, () => this.joinAgent())
        add.prepend(glyph('user-plus'))
        add.title = PANE_TEXT.joinMenu
        add.setAttribute('aria-haspopup', 'dialog')
        head.append(add)
      }
      // A host that holds the box shows it always (no ✕ there).
      if (!this.membersHost) head.append(btn('ch-act ch-mclose', 'Fechar membros', 'x', () => { this.setBatchMode(false); this.toggleMembers() }))
      return head
    }

    /** A long list (the broadcast's) gets its own search: the words hide the rows that do not match, and "Filtrar" opens the rich box. */
    private membersFind(): HTMLElement {
      const box = el('div', 'ch-mfind')
      const input = el('input', 'ch-mfind-q')
      input.type = 'search'
      input.placeholder = 'Buscar membro'
      input.setAttribute('aria-label', 'Buscar membro')
      input.value = this.memberQuery
      input.addEventListener('input', () => { this.memberQuery = input.value; this.filterMembers() })
      const filter = el('button', 'ch-mtxt ch-mfilter', 'Filtrar')
      filter.type = 'button'
      filter.prepend(glyph('funnel'))
      filter.title = PANE_TEXT.membersBox
      filter.setAttribute('aria-haspopup', 'dialog')
      filter.addEventListener('click', ev => { ev.stopPropagation(); this.openMembers() })
      // The rich box is the one that calls agents: a gesture of who commands the channel.
      box.append(input, ...(this.ownerUnknown() ? [] : [filter]))
      return box
    }

    /** Hides the rows whose name does not hold the search's words (case and accents ignored). */
    private filterMembers(): void {
      const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
      const q = fold(this.memberQuery.trim())
      for (const row of this.side.querySelectorAll<HTMLElement>('.ch-mrow[data-member]')) {
        row.hidden = q !== '' && !fold(row.dataset.name ?? '').includes(q)
      }
    }

    private paintMembers(): void {
      // The column exists only where the view keeps one (columned); the app's pane lists its members in the box.
      if (!this.columned()) return
      const side = this.side
      // The list is redrawn whole: a focus on one of its buttons is put back on the same one (or the next row if the member went away).
      const held = document.activeElement instanceof HTMLElement && side.contains(document.activeElement) ? document.activeElement : undefined
      const heldRow = held?.closest<HTMLElement>('.ch-mrow')
      const heldId = heldRow?.classList.contains('ch-me') ? USER : heldRow?.dataset.member
      if (held && heldId) this.markReturn(heldId, this.actOf(held))
      side.replaceChildren()
      if (!this.answer) return
      // The emblems are read at each redraw (no observer): a change shows when the list is drawn again.
      const rows = memberRows(this.answer, id => host.personEmblem(id), noDesk)
      for (const id of this.batchSel) if (!rows.some(r => r.id === id)) this.batchSel.delete(id)
      // The mode is a class the code puts (the styles read it from the column, not by a :has() of the document): in it every row shows
      // its checkbox; out of it, the row under the pointer or with the keyboard's focus. The checkbox's column keeps its place always.
      const selectable = !this.still() && this.commands() && rows.length > 0
      if (!selectable) { this.batchMode = false; this.batchSel.clear() }
      side.classList.toggle('ch-selmode', this.batchMode)
      const findFocused = held?.classList.contains('ch-mfind-q') === true
      const caret = findFocused ? (held as HTMLInputElement).selectionStart : null
      side.append(this.membersHead(rows.map(r => r.id), selectable, membersTotal(rows.length, this.answer.channel)))
      const find = rows.length > MANY_MEMBERS ? this.membersFind() : undefined
      if (find) side.append(find); else this.memberQuery = ''
      // The list proper: the heading above it is not one of its items. "Você" comes first, as in the tab's order of the people.
      const list = el('div', 'ch-mlist')
      list.setAttribute('role', 'list')
      list.setAttribute('aria-label', 'Membros')
      side.append(list)
      const me = el('div', 'ch-mrow ch-me')
      me.setAttribute('role', 'listitem')
      const hers = this.hers()
      const barred = barredOf(this.answer.channel)
      me.setAttribute('aria-label', `${barred ? BARRED_ROW[barred].aria : MODERATOR_ARIA}${hers ? ', dono' : ''}`)
      const meL1 = el('div', 'ch-l1')
      const meIdn = this.identityEl(USER, 'ch-author', 'Você')
      if (meIdn.title === '') meIdn.title = barred ? `lê tudo, ${BARRED_ROW[barred].chip}` : 'lê tudo, fala em qualquer canal'
      // She is not ticked: the column is there, empty, so her identity stands in line with the others.
      if (selectable) { const gap = el('span', 'ch-cli-gap'); gap.setAttribute('aria-hidden', 'true'); meL1.append(gap) }
      meL1.append(meIdn)
      if (hers) { const nrole = el('span', 'ch-nrole'); nrole.append(el('span', 'ch-role', 'dono')); meL1.append(nrole) }
      if (barred) {
        const nrole = el('span', 'ch-nrole'), chip = el('span', 'ch-role mute ch-muted-chip')
        chip.append(glyph(barred === 'muted' ? 'speaker-slash' : 'eye'), BARRED_ROW[barred].chip)
        nrole.append(chip)
        meL1.append(nrole)
      }
      const sees = el('span', 'ch-dot')
      sees.dataset.tone = 'on'
      sees.title = SEES_TEXT
      sees.setAttribute('role', 'img')
      sees.setAttribute('aria-label', SEES_TEXT)
      meL1.append(sees)
      me.append(meL1)
      if (this.mayTake()) {
        const take = el('button', 'ch-mtxt ch-madd ch-take', PANE_TEXT.take)
        take.type = 'button'
        take.prepend(glyph('crown-simple'))
        take.setAttribute('aria-haspopup', 'dialog')
        take.addEventListener('click', ev => { ev.stopPropagation(); void this.takeChannel() })
        me.append(take)
      }
      list.append(me)
      for (const m of rows) {
        const row = el('div', 'ch-mrow')
        row.dataset.member = m.id
        row.dataset.name = m.name
        row.setAttribute('role', 'listitem')
        row.setAttribute('aria-label', memberAria(m))
        hueStyle(row, m.hue)
        const l1 = el('div', 'ch-l1')
        if (selectable) {
          // Areas: the checkbox ticks, the identity opens, the bar acts alone; the blank does nothing.
          row.classList.toggle('sel', this.batchSel.has(m.id))
          row.classList.add('ch-mpick')
          row.tabIndex = 0
          row.dataset.act = 'select'
          const zoneAt = (ev: Event) => {
            const t = ev.target instanceof Element ? ev.target : undefined
            return zoneOf({ cli: t?.closest('.ch-cli') != null, identity: t?.closest('.ch-ident') != null, bar: t?.closest('.ch-mbar, .ch-macts, .ch-mmore') != null })
          }
          // In the selection mode the whole row ticks: caught on the way down, so the name does not open the agent.
          row.addEventListener('click', ev => {
            if (!this.batchMode || clickGesture(zoneAt(ev), false, true) !== 'toggle') return
            ev.stopPropagation()
            ev.preventDefault()
            this.toggleBatch(m.id)
          }, { capture: true })
          row.addEventListener('click', ev => { if (clickGesture(zoneAt(ev), false) === 'toggle') this.toggleBatch(m.id) })
          row.addEventListener('keydown', ev => {
            if (ev.target !== row || ev.ctrlKey || ev.metaKey || ev.altKey) return
            const g = keyGesture(ev.key, false)
            if (g === 'none') return
            ev.preventDefault()
            if (g === 'toggle') this.toggleBatch(m.id)
            else row.querySelector<HTMLElement>('.ch-ident-link')?.click()
          })
        }
        if (selectable) {
          const cli = el('span', 'ch-cli')
          cli.setAttribute('role', 'checkbox')
          cli.setAttribute('aria-checked', String(this.batchSel.has(m.id)))
          cli.setAttribute('aria-label', `Marcar ${m.name}`)
          cli.dataset.tip = PICK_TIP
          const ck = el('span', 'ch-ck')
          ck.setAttribute('aria-hidden', 'true')
          ck.append(glyph('check'))
          cli.append(ck)
          l1.append(cli)
        }
        // The row's own right-click menu (open channel) is the identity's menu too: it bubbles up.
        l1.append(this.identityEl(m.id, 'ch-oname', m.name, { crown: m.crown, rowMenu: !this.isClosed() }))
        // The narrow row is one line: the role, the muted mark and the state as a dot ride on it (the second line is away there).
        const nrole = el('span', 'ch-nrole')
        if (m.role) nrole.append(el('span', 'ch-role', m.role))
        if (m.deafened || m.outside) {
          const deaf = el('span', 'ch-role mute ch-muted-chip ch-deaf-chip')
          if (m.outside && !m.deafened) deaf.title = PANE_TEXT.outsideTip
          deaf.append(glyph('ear-slash'), 'surdo')
          nrole.append(deaf)
        } else if (m.muted) {
          const mute = el('span', 'ch-role mute ch-muted-chip')
          mute.append(glyph('speaker-slash'), 'calado')
          nrole.append(mute)
        }
        const dot = el('span', 'ch-dot')
        dot.dataset.tone = m.tone
        dot.title = m.hint ?? m.state
        dot.setAttribute('role', 'img')
        dot.setAttribute('aria-label', m.state)
        l1.append(nrole, dot)
        if (m.tone === 'wait') {
          // The narrow row has no second line for the state: a member that does not hear now says so in words, beside the dot (the dot's own
          // name already says it to a screen reader, so the words are hidden from it).
          const warn = el('span', 'ch-warnlbl', 'não ouve')
          warn.setAttribute('aria-hidden', 'true')
          l1.append(warn)
        } else if (m.offline) {
          const away = el('span', 'ch-warnlbl', m.state)
          away.dataset.tone = m.tone
          away.setAttribute('aria-hidden', 'true')
          l1.append(away)
        }
        if (!this.still() && manages()) {
          // The member's action bar (the app's, on the member surface): Calar and Tirar are pinned until the person pins or unpins others
          // (global: the marks are the person's, not the room's), and its "⋯" opens the rest. Both gestures act at once; Tirar offers "Desfazer".
          // A host with no bar (the remote) keeps the two icons and the "⋯" of its own.
          const bar = host.actionBar ? this.memberBars.holder(m) : undefined
          if (bar) l1.append(bar)
          if (!bar && !m.crown && this.commands()) {
            const acts = el('span', 'ch-macts')
            const toggle = m.muted
              ? this.actionBtn('ch-act ch-mact', PANE_TEXT.on(PANE_TEXT.unmute, m.name), 'speaker-high', () => { this.markReturn(m.id, 'unmute'); this.memberAct('unmute', m.id) })
              : this.actionBtn('ch-act ch-mact', PANE_TEXT.on(PANE_TEXT.mute, m.name), 'speaker-slash', () => { this.markReturn(m.id, 'mute'); this.memberAct('mute', m.id) })
            toggle.dataset.act = m.muted ? 'unmute' : 'mute'
            const out = this.actionBtn('ch-act ch-mact', PANE_TEXT.on(PANE_TEXT.remove, m.name), 'user-minus', () => { this.markReturn(m.id, 'remove'); this.memberAct('remove', m.id) })
            out.dataset.act = 'remove'
            acts.append(toggle, out)
            l1.append(acts)
          }
          const more = bar ? undefined : this.actionBtn('ch-act ch-mact ch-mmore', PANE_TEXT.memberMore(m.name), 'dots-three', () => {
            const r = more!.getBoundingClientRect()
            this.openMemberMenu(m, r.left, r.bottom)
          })
          if (more) {
            more.dataset.act = 'more'
            more.setAttribute('aria-haspopup', 'menu')
            more.setAttribute('aria-expanded', 'false')
            l1.append(more)
          }
          this.wireMemberMenu(row, m, more)
        }
        const l2 = el('div', 'ch-l2')
        if (m.role) l2.append(el('span', 'ch-role', m.role))
        if (m.deafened || m.outside) {
          const deaf = el('span', 'ch-role mute ch-muted-chip ch-deaf-chip')
          if (m.outside && !m.deafened) deaf.title = PANE_TEXT.outsideTip
          deaf.append(glyph('ear-slash'), 'surdo')
          l2.append(deaf)
        } else if (m.muted) {
          const mute = el('span', 'ch-role mute ch-muted-chip')
          mute.append(glyph('speaker-slash'), 'calado')
          l2.append(mute)
        }
        const state = el('span', 'ch-state', m.state)
        state.dataset.tone = m.tone
        if (m.hint !== undefined) state.title = m.hint
        l2.append(state)
        row.append(l1, l2)
        list.append(row)
      }
      this.memberBars.prune(side)
      if (find) {
        this.filterMembers()
        if (findFocused) { const q = find.querySelector('input')!; q.focus(); if (caret !== null) q.setSelectionRange(caret, caret) }
      }
      if (this.batchNote) side.append(this.batchNote.el)
      if (held) this.returnFocus()
    }

    // ---------- test ----------

    /** The attributes of G9 as they are on the page now, and the regions the Tab visits in order (consecutive stops of one region count once). */
    private ariaSnapshot(): PaneSnapshot['aria'] {
      const at = (e: Element | null | undefined, n: string): string => e?.getAttribute(n) ?? ''
      const region = (e: HTMLElement): string =>
        this.bar.contains(e) ? 'toolbar' : this.titleBox.contains(e) ? 'header' : this.fold.contains(e) ? 'strip' : this.side.contains(e) ? 'members'
          : this.msgs.contains(e) ? 'log' : this.newBar.contains(e) ? 'newbar' : this.composerSlot.contains(e) ? 'composer' : 'other'
      const stops = [...this.element.querySelectorAll<HTMLElement>('button, select, textarea, input, [tabindex="0"]')]
        .filter(e => !(e as HTMLButtonElement).disabled && e.tabIndex >= 0 && e.getClientRects().length > 0)
        .map(region)
      const list = this.side.querySelector('[role="list"]')
      return {
        toolbar: { role: at(this.bar, 'role'), label: at(this.bar, 'aria-label') },
        membersBtn: { pressed: at(this.membersBtn ?? this.barPin('members'), 'aria-pressed'), controls: at(this.membersBtn ?? this.barPin('members'), 'aria-controls'), hidden: !this.membersBtnShown() },
        fold: { expanded: at(this.fold, 'aria-expanded'), label: at(this.fold, 'aria-label'), controls: at(this.fold, 'aria-controls') },
        list: {
          role: at(list, 'role'), label: at(list, 'aria-label'),
          items: [...(list?.querySelectorAll('[role="listitem"]') ?? [])].map(i => ({ role: at(i, 'role'), label: at(i, 'aria-label') })),
        },
        log: { role: at(this.msgs, 'role'), live: at(this.msgs, 'aria-live'), label: at(this.msgs, 'aria-label'), relevant: at(this.msgs, 'aria-relevant'), tabindex: at(this.msgs, 'tabindex') },
        moreMenu: at(this.bar.querySelector('.ch-more'), 'aria-haspopup'),
        tabs: stops.filter((r, i) => i === 0 || stops[i - 1] !== r),
      }
    }

    snapshot(): PaneSnapshot {
      const m = this.msgs
      const h = this.answer ? headerOf(this.answer) : undefined
      return {
        loaded: this.loaded, error: this.error, title: h?.title ?? '', sub: h?.sub ?? '', closed: h?.closed ?? false,
        rows: this.rows().map(r => r.kind === 'day' ? { kind: r.kind, text: r.label }
          : r.kind === 'unseen' ? { kind: r.kind, text: r.label }
          : r.kind === 'new' ? { kind: r.kind, text: READ_TEXT.newDivider }
          : r.kind === 'notice' ? { kind: r.kind, text: r.text, glyph: r.glyph }
          : r.kind === 'poll' ? { kind: r.kind, text: r.question, name: r.name, role: r.role, crown: r.crown, mine: r.mine }
          : { kind: r.kind, text: r.body, name: r.name, role: r.role, crown: r.crown, mine: r.mine, to: r.to.map(t => t.name), continued: r.continued }),
        polls: this.timeline.lines.filter(l => l.kind === 'poll').flatMap(l => { const c = this.cardFor(l.seq); return c ? [c] : [] }),
        pollInput: [...this.pollInput].map(([seq, i]) => ({ seq, ...(i.reasonFor !== undefined ? { reasonFor: i.reasonFor } : {}), text: i.text })),
        pollNames: [...this.msgs.querySelectorAll<HTMLElement>(':scope > .ch-prow')].map(r => ({ seq: Number(r.dataset.seq), role: r.getAttribute('role') ?? '', label: r.getAttribute('aria-label') ?? '' })),
        pollFocus: document.activeElement instanceof HTMLElement && this.msgs.contains(document.activeElement) ? Number(document.activeElement.closest<HTMLElement>('.ch-prow')?.dataset.seq ?? 0) : 0,
        owed: marks.owedOf(this.channelId).length,
        members: this.answer ? memberRows(this.answer).map(x => ({
          name: x.name, role: x.role, muted: x.muted, state: x.state, tone: x.tone, emblem: this.side.querySelector(`.ch-mrow[data-member="${x.id}"] .ch-emblem`)?.getAttribute('aria-label') ?? '',
          hint: this.side.querySelector(`.ch-mrow[data-member="${x.id}"] .ch-state`)?.getAttribute('title') ?? '',
          acts: [...this.side.querySelectorAll(`.ch-mrow[data-member="${x.id}"] [data-act]`)].map(b => (b as HTMLElement).dataset.act ?? ''),
        })) : [],
        muteBar: this.answer ? muteBar(this.answer) : '',
        scroll: { top: m.scrollTop, client: m.clientHeight, height: m.scrollHeight, stick: this.stick },
        built: this.built,
        unread: this.unread, more: this.timeline.more, last: this.timeline.last, membersOpen: this.membersOpen,
        hasComposerSlot: this.element.querySelector('.ch-composer-slot') !== null,
        ...(this.viewer.snapshot() ? { viewer: this.viewer.snapshot()! } : {}),
        drop: { shown: !this.dropZone.hidden, title: this.dropZone.querySelector('.ch-drop-t')?.textContent ?? '', sub: this.dropZone.querySelector('.ch-drop-s')?.textContent ?? '', refuse: this.dropZone.classList.contains('refuse') },
        announce: this.announceEl.textContent ?? '',
        picker: {
          open: this.picker !== undefined, seq: this.picker?.seq ?? 0, recents: [...this.recents],
          hint: this.picker?.input.placeholder ?? '', error: this.picker?.error.textContent ?? '',
        },
        focusSeq: document.activeElement instanceof HTMLElement && this.msgs.contains(document.activeElement) ? Number(document.activeElement.closest<HTMLElement>('.ch-msg')?.dataset.seq ?? 0) : 0,
        ...(this.composerSlot.contains(this.composer.element) ? { composer: this.composer.snapshot() } : {}),
        bar: this.newBar.hidden ? '' : (this.newBar.textContent ?? ''), barMe: this.newBar.classList.contains('me'), toMe: marks.of(this.channelId).toMe, asks: marks.asksOf(this.channelId).length,
        actions: this.barState(),
        empty: this.noMembers(),
        column: { shown: !this.side.hidden, button: this.membersBtnShown() },
        fold: this.answer
          ? { count: this.answer.members.length, muted: this.answer.members.filter(x => x.muted).length, open: this.isNarrow() && this.sideShown() }
          : { count: 0, muted: 0, open: false },
        foldBar: { shown: !this.fold.hidden, warn: this.answer ? foldOf(this.answer).waiting : 0 },
        aria: this.ariaSnapshot(),
      }
    }
    scrollTo(top: number): void { this.msgs.scrollTop = top; this.onScroll() }
    olderNow(): Promise<void> { return this.loadOlder() }
  }

  /** The channel's view outside a tab (the Regency's centre): the same view, with no tab of its own. */
  const mountEmbed = (place: HTMLElement, channelId: string, opts: EmbedOptions = {}): EmbeddedChannel => {
    const view = new ChannelPane()
    const name = (): string | undefined => { const c = channelList().find(x => x.id === channelId); return c ? `#${c.name}` : undefined }
    place.append(view.element)
    view.attach({
      kind: 'embed', id: channelPaneId(channelId),
      title: name,
      setTitle: () => {},
      showMenu: (x, y) => host.menu(x, y, view.menuRows(channelPaneId(channelId)) as ContextMenuEntry[]),
    }, channelId, opts)
    let gone = false
    return {
      element: view.element,
      channelId,
      members: () => view.memberList(),
      onDidChangeMembers: listener => view.onDidChangeMembers(listener),
      focus: () => view.focusView(),
      quote: quote => {
        const ok = view.quoteIn(quote)
        if (ok) view.focusBox()
        return ok
      },
      work: view,
      dispose: () => {
        if (gone) return
        gone = true
        view.dispose()
        view.element.remove()
        if (opts.membersHost) view.sideElement().remove()
      },
    }
  }
  // The busy state of the agents is heard only while a view lives: one listener for all of them.
  let busySub: HostDisposable | undefined
  function syncBusy(): void {
    if (live.size > 0 && !busySub && host.busy) busySub = host.busy.onDidChange(() => { for (const p of live) p.onBusy() })
    else if (live.size === 0 && busySub) { busySub.dispose(); busySub = undefined }
  }
  // The daemon half's events go to the views of their channel.
  const disposables: HostDisposable[] = [
    { dispose: () => { busySub?.dispose(); busySub = undefined } },
    ...(host.users ? [{ dispose: closeUserCard }] : []),
    // The views go (the extension stops): what is still held comes back to the boxes' drafts, and the clock stops.
    { dispose: () => { if (!board) return; window.removeEventListener('beforeunload', onUnloadHeld); giveBack(board.takeAll()); board.dispose() } },
    host.onEvent<LineEvent>('line', ev => { for (const p of live) if (p.channelId === ev.channelId) p.onLine(ev) }),
    // A conversation that started over (only a host of conversations of two sends it).
    host.onEvent<{ channelId: string }>('reset', ev => { for (const p of live) if (p.channelId === ev.channelId) p.onReset() }),
    ...(host.pair ? [host.pair.onDidChange(channelId => { for (const p of live) if (p.channelId === channelId) p.onPair() })] : []),
    host.onEvent<ChannelEvent>('channel', ev => { for (const p of live) if (p.channelId === ev.channel.id) p.onChannel() }),
    host.onEvent<ReactionEvent>('reaction', ev => { for (const p of live) if (p.channelId === ev.channelId) p.onReaction(ev) }),
    host.onEvent<PollEvent>('poll', ev => { for (const p of live) if (p.channelId === ev.channelId) p.onPoll(ev) }),
    host.onEvent<RoundEvent>('round', ev => { for (const p of live) if (p.channelId === ev.channelId) p.onRound(ev) }),
    // The read cursors that rose (the app's daemon half only: a device never gets this one).
    host.onEvent<ReadEvent>('read', ev => { for (const p of live) if (p.channelId === ev.channelId) p.onRead(ev) }),
    host.onEvent<DoingEvent>('doing', ev => { for (const p of live) if (p.channelId === ev.channelId) p.onDoing(ev) }),
    // Only a host with thin notices sends this one (the app's daemon half never does: it sends the four above).
    host.onEvent<{ channelId: string }>('stale', ev => { for (const p of live) if (p.channelId === ev.channelId) p.onStale() }),
  ]

  const channelByRef = (channel: string): ChannelSummary | undefined => {
    const lower = channel.toLowerCase()
    return channelList().find(x => x.id === channel) ?? channelList().find(x => x.name.toLowerCase() === lower)
  }

  /**
   * Opens a channel (id or name) with an outside quote in its box, by the door a channel link takes (`follow`: the tab where the
   * channel is, on another desk too, or a new one), and gives the box the keyboard. The person's draft stays: the views of the
   * channel write theirs first, a view born for it puts the quote over the kept draft, and a live one keeps its text. False when
   * the channel is unknown, the host is not the app's, or the box cannot take it (nobody hears).
   */
  const openWithQuote = (channel: string, quote: OutsideQuote): boolean => {
    if (!tabs) return false
    const c = channelByRef(channel)
    if (!c) return false
    for (const v of live) if (v.channelId === c.id) v.flushDraft()
    wantedQuote = { channelId: c.id, quote }
    host.follow({ kind: 'channel', id: c.id }, { navigation: true })
    const born = wantedQuote === undefined
    wantedQuote = undefined
    const there = paneOf(c.id)
    if (!there) return false
    const ok = born || there.quoteIn(quote)
    if (ok) there.focusBox()
    return ok
  }

  return {
    disposables,
    /** The view's class: `new View()` then `init` (a tab's content) or `attach`; `mountEmbed` does both for an embedded one. */
    View: ChannelPane,
    /** The view of a channel, the tab before an embedded one. */
    paneOf,
    /** Only the tab's view. */
    tabOf,
    /** Only the embedded view. */
    embedOf: (channelId: string): ChannelPane | undefined => [...live].find(p => p.channelId === channelId && p.kind === 'embed'),
    /** Whether the channel's place is kept in memory (its view went). */
    isKept: (channelId: string): boolean => kept.has(channelId),
    mountEmbed,
    /** Goes to speech `seq` of a channel (id or name) from outside any view: opens or fronts the channel and shows it there. False when unknown. */
    openSpeech: (channel: string, seq: number): boolean => {
      const lower = channel.toLowerCase()
      const c = channelList().find(x => x.id === channel) ?? channelList().find(x => x.name.toLowerCase() === lower)
      if (!c) return false
      wanted = { channelId: c.id, seq }
      host.follow({ kind: 'channel', id: c.id }, { navigation: true })
      const there = paneOf(c.id)
      if (there) { wanted = undefined; void there.revealSeq(seq) }
      return true
    },
    openWithQuote,
    /**
     * Opens a channel (id or name) that has no tab in the quick view, with `quote` in its box when given; a channel with a tab goes
     * to it as a channel link does (openWithQuote). `hasTab` tells whether the channel has a tab of its own (a view lent to or built
     * for the card is none); `show` builds the card's view or finds the one the card already has. The person's draft stays as in
     * openWithQuote. False when the channel is unknown, the host is not the app's, the card would not open or the box cannot take the quote.
     */
    peek: (channel: string, quote: OutsideQuote | undefined, hasTab: (channelId: string) => boolean, show: (c: ChannelSummary) => boolean): boolean => {
      if (!tabs) return false
      const c = channelByRef(channel)
      if (!c) return false
      if (hasTab(c.id)) {
        if (quote) return openWithQuote(c.id, quote)
        host.follow({ kind: 'channel', id: c.id })
        return true
      }
      // The card's view reads the kept draft: the views of the channel (the Regency's) write theirs first.
      for (const v of live) if (v.channelId === c.id) v.flushDraft()
      wantedQuote = quote ? { channelId: c.id, quote } : undefined
      const shown = show(c)
      const born = quote !== undefined && wantedQuote === undefined
      wantedQuote = undefined
      if (!shown) return false
      if (!quote) return true
      const there = paneOf(c.id)
      if (!there) return false
      const ok = born || there.quoteIn(quote)
      if (ok) there.focusBox()
      return ok
    },
    /**
     * The same, in the quick view: `show` builds the card's view of the channel (it is born with the speech wanted), or finds the one
     * the card already has; no tab is made. False when the channel is unknown or the card would not open.
     */
    peekSpeech: (channel: string, seq: number, show: (c: ChannelSummary) => boolean): boolean => {
      const lower = channel.toLowerCase()
      const c = channelList().find(x => x.id === channel) ?? channelList().find(x => x.name.toLowerCase() === lower)
      if (!c) return false
      wanted = { channelId: c.id, seq }
      const shown = show(c)
      const there = paneOf(c.id)
      if (shown && there) void there.revealSeq(seq)
      wanted = undefined
      return shown
    },
  }
}
