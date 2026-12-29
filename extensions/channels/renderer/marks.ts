// The marks of the channels (slice U3): what the person has not read, and what is said to her.
//   - A line from an agent is "unread" until the person sees the end of the conversation: it counts on the channel's tab (a quiet
//     ring, no colour; drawn by the tab itself) and in the top bar's popover. It never activates a pane, switches a desk, takes focus or throws a toast.
//   - A line whose `to` includes the moderator also lights the attention seal on the channel's pane (when it is open) and the
//     top bar icon's state (open or not). The seal is sticky: seeing the pane does not clear it, reaching the end does (P1).
//   - Nothing is ever marked on the pane of whoever spoke: only the channel's own pane gets a mark.
// `MarkBoard` is pure and lives in ../mark-board.ts (tetherd holds the same rule for remote devices, daemon/marks.ts);
// `createMarks` wires it to the daemon's `line` events and to the app's seal and emblem.
// Memory: one small map per channel, at most MAX_HELD entries; reconciled once from the newest page of each open channel that may
// hold something unseen, a pass of RECONCILE_MAX at a time, one channel after the other, until none is left. From afar no channel
// is read for its marks: the house counts them all in one answer (`marks`), and only a channel on screen (`opened`) is read.
import type { AttentionHandle, Disposable, TetherUi } from '../../../app/renderer/ext-api.ts'
import { isAfar } from '../../../app/renderer/afar.ts'
import type { LineEvent, PollEvent, ReactionEvent } from '../daemon/fanout.ts'
import type { ChannelSummary } from '../daemon/requests.ts'
import { ASK_EMOJIS, reactionKey, type Ask } from '../rules.ts'
import { channelPaneId } from '../manifest.ts'
import { MarkBoard, type ChannelMarks, type Counted, type FirstCall, type PollOwed } from '../mark-board.ts'
import { personNameOf } from './person-name.ts'
import type { HistoryPage } from './view-model.ts'

export { MAX_HELD, MarkBoard, SAID_MAX, classify, firstLineOf } from '../mark-board.ts'
export type { ChannelMarks, FirstCall, Heard, Said } from '../mark-board.ts'

/** Channels read in one pass to know what came while the app was closed; the rest goes in the next passes. */
export const RECONCILE_MAX = 30
/** Between two passes: the app's other requests go in between. */
const PASS_GAP_MS = 250
const RECONCILE_PAGE = 50
const SYNC_DELAY_MS = 250
/** From afar, between two of the house's counts asked by what was heard (a poll, a reaction): a busy house does not make a read of each. */
const RECOUNT_MS = 10_000
const START_RETRIES = 10
const START_RETRY_MS = 500

/** Nothing in it waits for the person, by the list alone: every line was seen and no poll asks her vote. (`lastAt` cannot say it: a reaction that asks her does not move it.) */
export const nothingUnseen = (c: ChannelSummary): boolean => c.lastSeq !== undefined && c.lastSeq <= c.seenByUser && !c.owed

/** The order they are read in: the ones that wait for her vote, the ones known to have something unseen, then the rest; the newest message first in each. */
export function readOrder(list: readonly ChannelSummary[]): ChannelSummary[] {
  const rank = (c: ChannelSummary): number => (c.owed ? 0 : c.lastSeq !== undefined && c.lastSeq > c.seenByUser ? 1 : 2)
  const last = (c: ChannelSummary): string => c.lastAt ?? ''
  return [...list].sort((a, b) => rank(a) - rank(b) || (last(a) < last(b) ? 1 : last(a) > last(b) ? -1 : 0))
}

// ---------- the effects ----------

export interface Totals { unread: number; toMe: number }

export interface Marks {
  disposables: Disposable[]
  of(channelId: string): ChannelMarks
  /** The ❓/❌ reactions of agents on her speeches that she has not seen: they light the same seal as a line for her. */
  asksOf(channelId: string): Ask[]
  /** The open polls that call her and wait for her vote: they light the same seal (orange) and go when she votes or the poll closes. */
  owedOf(channelId: string): PollOwed[]
  /** The oldest call she has not answered, in one line (MarkBoard.firstCall). */
  firstCall(channelId: string): FirstCall | undefined
  /** How many of each wait for her in the channel (also where only the house's count is known). */
  sums(channelId: string): { unread: number; toMe: number; asks: number; owed: number }
  /** The channel is on screen and its newest page is being read: from afar, its marks are read with it (the same page). */
  opened(channelId: string): void
  /** From afar: the house's count of every channel came, once at least. Before it a channel with no marks says nothing. */
  readonly counted: boolean
  /** Open channels with something unseen, and the sums (what the popover and the icon say). */
  totals(): Totals
  /** The pane shows the end of the conversation to the person (active, visible, window in front): up to `seq` is seen. */
  viewed(channelId: string, seq: number): void
  /** The pane has the speech an ask is on in view (reaction `seq`): it asks no more; the "seen" mark follows when nothing unseen lies below it. */
  attended(channelId: string, seq: number): void
  /** A channel's pane appeared or went: its tab and seal are drawn (or taken down) again. */
  paneChanged(channelId: string): void
  onDidChange(listener: () => void): Disposable
  /** Reactions that ask her which were not there before (a new ❓ or ❌ on a speech of hers): the desktop notification hears them. */
  onNewAsks(listener: (channelId: string, asks: readonly Ask[]) => void): Disposable
}

export interface MarksDeps {
  /** The channels the app knows (U2's directory); marks only reads it and asks it to refresh. */
  list(): readonly ChannelSummary[]
  refresh(): Promise<readonly ChannelSummary[]>
}

/** One channel of the house's count (src/remote/projection.ts, the line `channels.marks`). */
type CountedRow = Omit<Counted, 'first'> & { channel: string; firstCall?: FirstCall }

export function createMarks(ui: TetherUi, deps: MarksDeps): Marks {
  const board = new MarkBoard()
  const listeners = new Set<() => void>()
  const askListeners = new Set<(channelId: string, asks: readonly Ask[]) => void>()
  const dirty = new Set<string>()
  const seals = new Map<string, AttentionHandle>()
  /** Channels whose newest page was read. */
  const known = new Set<string>()
  const sent = new Map<string, number>()
  /** Channels whose asks were read at least once: the first read is the state of the world, not news. */
  const askSeen = new Set<string>()
  /** Channels read, or tried, since the list was last asked: one that failed waits for the next sync, not for the next pass. */
  const tried = new Set<string>()
  let syncTimer: ReturnType<typeof setTimeout> | undefined
  let passTimer: ReturnType<typeof setTimeout> | undefined
  let recountTimer: ReturnType<typeof setTimeout> | undefined
  let syncing = false
  let again = false
  let disposed = false
  let flushing = false
  let startTries = 0
  const startRetry = ui.daemon.retrier(() => { if (!disposed) void sync() })

  const moderator = (): string => personNameOf(ui)
  const summaryOf = (channelId: string): ChannelSummary | undefined => deps.list().find(c => c.id === channelId)
  const nameOf = (channelId: string): string => summaryOf(channelId)?.name ?? channelId

  /** Drawn in one microtask however many lines came together: a line seen the moment it arrives never flickers. */
  const schedule = (channelId?: string): void => {
    if (channelId !== undefined) dirty.add(channelId)
    if (flushing) return
    flushing = true
    queueMicrotask(() => {
      flushing = false
      const ids = [...dirty]
      dirty.clear()
      if (disposed) return
      for (const id of ids) apply(id)
      for (const l of [...listeners]) { try { l() } catch (e) { console.error('channels marks listener', e) } }
    })
  }

  const apply = (channelId: string): void => {
    const paneId = channelPaneId(channelId)
    // Where it is, before the pane itself: from afar asking for a pane mounts its desk (desk-set.ts).
    const open = ui.panes.deskOf(paneId) !== undefined || ui.panes.find(paneId) !== undefined
    const { toMe, asks, owed } = board.sums(channelId)
    // The quiet ring and the counter on the tab are the core's marks, read from the numbers (channel-tab-rules.ts); the seal is raised below.
    const handle = seals.get(channelId)
    if (open && toMe + asks + owed > 0) {
      const parts = [
        ...(toMe > 0 ? [toMe === 1 ? 'uma fala para você' : `${toMe} falas para você`] : []),
        ...(asks > 0 ? [asks === 1 ? '1 reação pede você' : `${asks} reações pedem você`] : []),
        ...(owed > 0 ? [owed === 1 ? '1 enquete espera o seu voto' : `${owed} enquetes esperam o seu voto`] : []),
      ]
      const message = `#${nameOf(channelId)}: ${parts.join(' e ')}`
      if (handle) handle.update({ message })
      else {
        try { seals.set(channelId, ui.attention.raise({ paneId, message, sticky: true })) } catch (e) { console.error('channels seal', e) }
      }
    } else if (handle) {
      handle.resolve()
      seals.delete(channelId)
    }
  }

  // ---------- what the daemon says ----------

  /** The reactions that ask her, as the daemon counts them (one read of the channel's tail); it also answers what was seen. */
  const refreshAsks = async (channelId: string): Promise<void> => {
    try {
      const r = await ui.daemon.request<{ asks: Ask[]; polls?: PollOwed[] }>('asks', { channel: channelId })
      if (disposed) return
      const before = new Set(board.asksOf(channelId).map(a => a.seq))
      // Both sets are replaced (no short circuit).
      const asksChanged = board.setAsks(channelId, r.asks)
      const owedChanged = board.setOwed(channelId, r.polls ?? [])
      if (asksChanged || owedChanged) schedule(channelId)
      // Only what came after the first read of the channel is news (the reconcile at start is not).
      const fresh = asksChanged && known.has(channelId) && askSeen.has(channelId) ? board.asksOf(channelId).filter(a => !before.has(a.seq)) : []
      askSeen.add(channelId)
      if (fresh.length > 0) for (const l of [...askListeners]) { try { l(channelId, fresh) } catch (e) { console.error('channels asks listener', e) } }
    } catch { /* the next reaction or sync asks again */ }
  }

  /** The house counted what waits since this connection came. */
  let counted = false
  let everCounted = false
  /** From afar: what waits in every channel, in one answer. A channel read since is not covered; a failure leaves the marks as they were. */
  const count = async (): Promise<void> => {
    if (counted) return
    try {
      const { channels } = await ui.daemon.request<{ channels: CountedRow[] }>('marks')
      if (disposed) return
      counted = everCounted = true
      for (const { channel, firstCall, ...c } of channels) {
        if (known.has(channel)) continue
        board.count(channel, { ...c, ...(firstCall ? { first: firstCall } : {}) })
        schedule(channel)
      }
    } catch { /* the next sync asks again */ }
  }

  const reconcile = async (c: ChannelSummary): Promise<void> => {
    try {
      const page = await ui.daemon.request<HistoryPage>('history', { channel: c.id, limit: RECONCILE_PAGE })
      known.add(c.id)
      sent.set(c.id, Math.max(sent.get(c.id) ?? 0, c.seenByUser))
      if (board.load(c.id, page.lines, c.seenByUser, moderator())) schedule(c.id)
      await refreshAsks(c.id)
    } catch { /* the next sync tries again */ }
  }

  /** The list again, then a pass over the channels it says may hold something unseen; what is left goes in passes of its own (`nextPass`). */
  const sync = async (): Promise<void> => {
    if (syncing) { again = true; return }
    syncing = true
    try {
      do {
        again = false
        let list: readonly ChannelSummary[] = []
        try { list = await deps.refresh(); startTries = 0; startRetry.succeeded() } catch (e) {
          // tetherd not connected yet (or again): tried again by itself until it answers. Connected but not answering extension
          // requests yet at start: tried again a few times.
          if (!startRetry.failed(e) && startTries++ < START_RETRIES) setTimeout(() => { if (!disposed) void sync() }, START_RETRY_MS)
          break
        }
        if (disposed) return
        const open = list.filter(c => !c.closed)
        // A channel that was closed or is gone has nothing to mark.
        for (const c of list) if (c.closed) { known.delete(c.id); board.forget(c.id); schedule(c.id) }
        tried.clear()
        for (const c of open) {
          if (!known.has(c.id)) {
            if (!nothingUnseen(c)) continue
            known.add(c.id)
            askSeen.add(c.id)
            sent.set(c.id, Math.max(sent.get(c.id) ?? 0, c.seenByUser))
          }
          if (board.baseline(c.id, c.seenByUser)) schedule(c.id)
        }
        await (isAfar() ? count() : pass(open))
        if (disposed) return
        schedule() // the directory changed: the popover draws again
      } while (again)
    } finally { syncing = false }
  }

  /** One pass over the channels still to be read, one at a time; the rest is left to `nextPass`. */
  const pass = async (open: readonly ChannelSummary[]): Promise<void> => {
    const due = readOrder(open.filter(c => !known.has(c.id) && !tried.has(c.id)))
    for (const c of due.slice(0, RECONCILE_MAX)) {
      tried.add(c.id)
      await reconcile(c)
      if (disposed) return
    }
    if (due.length > RECONCILE_MAX) passTimer ??= setTimeout(() => { passTimer = undefined; void nextPass() }, PASS_GAP_MS)
  }

  /** The list is the one already held: nothing is asked again. A sync at work now ends with a pass of its own, which goes on from here. */
  const nextPass = async (): Promise<void> => {
    if (syncing || disposed) return
    syncing = true
    try { await pass(deps.list().filter(c => !c.closed)) } finally { syncing = false }
    if (again && !disposed) void sync()
  }

  const syncSoon = (): void => {
    if (syncTimer || disposed) return
    syncTimer = setTimeout(() => { syncTimer = undefined; void sync() }, SYNC_DELAY_MS)
  }

  /** Something changed in a channel this screen did not read: on the PC the channel is read, from afar the house counts again. */
  const recount = (): void => {
    if (!isAfar()) { syncSoon(); return }
    recountTimer ??= setTimeout(() => { recountTimer = undefined; counted = false; void sync() }, RECOUNT_MS)
  }

  const onLine = (ev: LineEvent): void => {
    if (board.hear(ev.channelId, ev.line, moderator())) schedule(ev.channelId)
    if (!known.has(ev.channelId)) syncSoon()
  }

  /**
   * A poll opened: it is a new speech like any other. Any poll event (the opening, a vote, the close) may change whether a poll
   * waits for her vote, so the daemon is asked again (one small read of the channel's index and tail).
   */
  const onPoll = (ev: PollEvent): void => {
    if (ev.line.kind === 'poll' && board.hear(ev.channelId, ev.line, moderator())) schedule(ev.channelId)
    if (known.has(ev.channelId)) void refreshAsks(ev.channelId)
    else recount()
  }

  /** A ❓ or ❌ put or taken back by an agent: the daemon says whether it is on a speech of hers (every other reaction asks nothing). */
  const onReaction = (ev: ReactionEvent): void => {
    const r = ev.line.react
    if (ev.line.from.seat === 'user' || !r || !ASK_EMOJIS.includes(reactionKey(r.emoji))) return
    if (isAfar() && !known.has(ev.channelId)) { recount(); return }
    void refreshAsks(ev.channelId)
  }

  const disposables: Disposable[] = [
    ui.daemon.onEvent<LineEvent>('line', onLine),
    ui.daemon.onEvent<ReactionEvent>('reaction', onReaction),
    ui.daemon.onEvent<PollEvent>('poll', onPoll),
    ui.daemon.onEvent('channel', syncSoon),
    // A device loses its connection all the time, and what was said meanwhile with it: every channel is looked at again.
    ...(isAfar() && ui.daemon.onConnected ? [ui.daemon.onConnected(() => { known.clear(); counted = false; syncSoon() })] : []),
    { dispose: () => { disposed = true; startRetry.dispose(); if (syncTimer) clearTimeout(syncTimer); if (passTimer) clearTimeout(passTimer); if (recountTimer) clearTimeout(recountTimer); for (const h of seals.values()) h.resolve(); seals.clear(); listeners.clear(); askListeners.clear() } },
  ]
  void sync()

  const totals = (): Totals => {
    let unread = 0
    let toMe = 0
    for (const c of deps.list()) {
      if (c.closed) continue
      const m = board.sums(c.id)
      unread += m.unread
      toMe += m.toMe + m.asks + m.owed
    }
    return { unread, toMe }
  }

  ui.test.expose('marks', (channelId: string): ChannelMarks & { seal: boolean; asks: Ask[]; owed: PollOwed[] } => ({ ...board.of(channelId), asks: board.asksOf(channelId), owed: board.owedOf(channelId), seal: seals.has(channelId) }))

  return {
    disposables,
    get counted() { return everCounted },
    of: channelId => board.of(channelId),
    asksOf: channelId => board.asksOf(channelId),
    owedOf: channelId => board.owedOf(channelId),
    sums: channelId => board.sums(channelId),
    opened: channelId => {
      const c = isAfar() ? summaryOf(channelId) : undefined
      if (c && !c.closed) void reconcile(c)
    },
    firstCall: channelId => board.firstCall(channelId),
    totals,
    viewed: (channelId, seq) => {
      if (seq <= 0) return
      if (board.viewed(channelId, seq)) schedule(channelId)
      if (seq > (sent.get(channelId) ?? 0)) {
        sent.set(channelId, seq)
        // The daemon holds the number and writes it once after a delay; a refusal is not the person's concern.
        void ui.daemon.request('seen', { channel: channelId, seq }).catch(() => {})
      }
    },
    attended: (channelId, seq) => {
      const r = board.attended(channelId, seq)
      if (!r.changed) return
      schedule(channelId)
      if (r.persist && seq > (sent.get(channelId) ?? 0)) {
        sent.set(channelId, seq)
        void ui.daemon.request('seen', { channel: channelId, seq }).catch(() => {})
      }
    },
    paneChanged: channelId => schedule(channelId),
    onDidChange: listener => { listeners.add(listener); return { dispose: () => { listeners.delete(listener) } } },
    onNewAsks: listener => { askListeners.add(listener); return { dispose: () => { askListeners.delete(listener) } } },
  }
}
