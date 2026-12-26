// The issue the channel is about, in the channel's header (the channels' `provideStrip`): the channel asks `stripOf(channel)` when a
// view draws its header, and this answers from an index of that channel's issues. Cost follows what is seen:
//  - a channel is read (the open ones: `list {channel}`, and the hibernated, which that list leaves out) the first time a view asks about it, and kept until it ages out
//    (MOST_CHANNELS, least recently asked first); a channel nobody asked about costs nothing, and an event of its issues is dropped;
//  - the closed ones are read only for a channel with no open issue, to find the one closed last, and again only after a closed one
//    left it (CLOSED_PAGE a page);
//  - an event of the daemon changes the index in memory (the issue in, out, or replaced) and tells the views of THAT channel only;
//    there is no polling;
//  - when the issues open again after a while with none readable (`again`), the views are told and each channel one asks about is read
//    once more, with what was held on screen until the new reading is in;
//  - an issue that moved from a channel to another leaves the first (`home` says where each held issue is, so no collection is swept).
// Each channel has a focus that stays put while the person reads: it starts as the open issue tied to the channel last (with none,
// the one closed last) and changes only when the person picks another in "+N" (`switchTo`), when another open issue is tied to the
// channel or born in it after the channel was read, or when the focused one leaves (then the starting rule again). A change, a
// closing, a pause or a reopening of an issue never moves it.
import type { ChannelStrip, ChannelStripProvider } from '../../channels/renderer/embed.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Summary } from '../schema.ts'
import { issueTitled } from '../words.ts'
import { currentOf, isNewTie, isOpenIssue, startOf } from './channel-rules.ts'
import type { IssueListPage, ListArgs } from './client.ts'
import { closedLead, closedPartOf, openPartsOf, STAGE_NAME } from './view-rules.ts'

/** The most channels whose issues are kept (the one asked least recently goes first). */
export const MOST_CHANNELS = 64
/** The page of closed issues: the list is by last change, so it goes on only while an older page could hold a later closing. */
export const CLOSED_PAGE = 10

export interface StripClient {
  list(args: ListArgs, o?: { keep?: boolean }): Promise<Pick<IssueListPage, 'issues' | 'next'>>
  /** Every event of the daemon: the issue and its summary (undefined: gone). */
  onSeen(listener: (id: string, summary: Summary | undefined) => void): IDisposable
}

export interface StripHost {
  /** Brings the issue's tab. */
  open(issue: string): void
  /** "Discutir" of the strip: the issue quoted in the channel's box. */
  discuss(issue: Summary, channel: string): void
}

/** What the issue's header says, on one line: the parts of `openPartsOf` joined by " · " ("com você" first), or who closed it. */
export function nowText(s: Summary): string {
  if (s.closedAt !== undefined) {
    const { who, aval } = closedPartOf(s)
    return [closedLead(who), ...(who === undefined ? [] : [who]), aval].join(' ')
  }
  return openPartsOf(s).map((p) => (p.kind === 'doing' ? `${p.title}${p.more > 0 ? ` +${p.more}` : ''}` : p.text)).join(' · ')
}

export class ChannelStrips implements ChannelStripProvider {
  private readonly client: StripClient
  private readonly host: StripHost
  private readonly now: () => Date
  /** Channel → when the reading of what is held started (ISO): only a tie after it takes the focus. */
  private readonly since = new Map<string, string>()
  /** Channel → its issues by id, least recently asked first. */
  private readonly held = new Map<string, Map<string, Summary>>()
  /** Issue → the channel it is held in. */
  private readonly home = new Map<string, string>()
  /** Channel → the issue in focus. */
  private readonly focus = new Map<string, string>()
  /** The channels whose closed issues were read: the one closed last, if there is one, is held. */
  private readonly closedKnown = new Set<string>()
  private readonly reading = new Set<string>()
  /** The channels held, or being read, from before the issues opened again: read once more when asked about. */
  private readonly stale = new Set<string>()
  /** The events that came while some reading was out: the page may predate them. */
  private readonly meanwhile = new Map<string, Summary | undefined>()
  private readonly listeners = new Set<(ids?: readonly string[]) => void>()
  private readonly sub: IDisposable
  private disposed = false

  constructor(client: StripClient, host: StripHost, now: () => Date = () => new Date()) {
    this.client = client
    this.host = host
    this.now = now
    this.sub = client.onSeen((id, s) => { this.seen(id, s) })
  }

  dispose(): void {
    this.disposed = true
    this.sub.dispose()
    this.held.clear()
    this.home.clear()
    this.focus.clear()
    this.closedKnown.clear()
    this.since.clear()
    this.reading.clear()
    this.stale.clear()
    this.meanwhile.clear()
    this.listeners.clear()
  }

  /** The issues opened again: what was refused, or read before, is read when a view asks, and every view is told to ask. */
  again(): void {
    for (const id of [...this.held.keys(), ...this.reading]) this.stale.add(id)
    this.tell(undefined)
  }

  onDidChange(listener: (channelIds?: readonly string[]) => void): IDisposable {
    this.listeners.add(listener)
    return { dispose: () => { this.listeners.delete(listener) } }
  }

  /** How many channels are held (for tests). */
  get channels(): number { return this.held.size }

  stripOf(channelId: string, within?: string): ChannelStrip | undefined {
    const issues = this.held.get(channelId)
    if (!issues) { this.read(channelId); return undefined }
    if (this.stale.has(channelId)) this.read(channelId)
    this.held.delete(channelId)
    this.held.set(channelId, issues)
    if (this.settle(channelId)) { this.readClosed(channelId); return undefined }
    const pick = currentOf([...issues.values()], this.focus.get(channelId), within)
    if (!pick) return undefined
    const { current, others } = pick
    const now = nowText(current)
    return {
      flag: STAGE_NAME[current.stage],
      title: issueTitled(current),
      open: () => { this.host.open(current.id) },
      now,
      ...(others.length > 0 ? { others: others.map((o) => ({ id: o.id, title: issueTitled(o), ...(o.withYou > 0 ? { hot: true } : {}) })) } : {}),
      switchTo: (id) => {
        if (!others.some((o) => o.id === id)) return
        this.focus.set(channelId, id)
        this.tell([channelId])
      },
      discuss: () => { this.host.discuss(current, channelId) },
    }
  }

  /**
   * The issue in focus in the channel's strip, open or closed, or undefined (not read yet, or no issue). Reads nothing and leaves the
   * order of the held channels alone: a menu asks it, and a menu must not make a channel look recently used.
   */
  focusOf(channelId: string): Summary | undefined {
    const id = this.focus.get(channelId)
    return id === undefined ? undefined : this.held.get(channelId)?.get(id)
  }

  /** Whether the channel still holds the issue (by the index; reads nothing, keeps the order of the held channels). */
  holds(channelId: string, issueId: string): boolean {
    return this.held.get(channelId)?.has(issueId) === true && this.home.get(issueId) === channelId
  }

  // ---- the focus -------------------------------------------------------------------------------

  /** Gives a held channel without a focus the one the starting rule says. True: the closed ones have to be read first. */
  private settle(channel: string): boolean {
    const issues = this.held.get(channel)
    if (!issues) return false
    const focus = this.focus.get(channel)
    if (focus !== undefined && issues.has(focus)) return false
    this.focus.delete(channel)
    const all = [...issues.values()]
    if (!this.closedKnown.has(channel) && !all.some(isOpenIssue)) return true
    const start = startOf(all)
    if (start) this.focus.set(channel, start.id)
    return false
  }

  // ---- the reading -----------------------------------------------------------------------------

  /** The first reading of a channel: the open ones and, when it has none, the closed ones too. */
  private read(channel: string): void {
    this.reads(channel, async () => {
      const issues = new Map<string, Summary>()
      const since = this.now().toISOString()
      // A sleeping issue is still the channel's, and the list gives the hibernated only when asked by pause (`open_only`: no closed one read).
      const pages = await Promise.all([
        this.client.list({ channel, limit: 200 }),
        this.client.list({ channel, pause: 'hibernated', open_only: true, limit: 200 }),
      ])
      for (const page of pages) for (const s of page.issues) if (s.channel === channel) issues.set(s.id, s)
      this.overlay(channel, issues)
      const none = ![...issues.values()].some(isOpenIssue)
      if (none) {
        await this.closedInto(channel, issues)
        this.overlay(channel, issues)
      }
      if (this.disposed) return
      if (none) this.closedKnown.add(channel)
      else this.closedKnown.delete(channel)
      // Read once more, an issue that closed while in focus is still what the person reads.
      const at = this.focusOf(channel)
      if (at && !isOpenIssue(at) && this.home.get(at.id) === channel && !issues.has(at.id)) issues.set(at.id, at)
      this.since.set(channel, since)
      this.keep(channel, issues)
    })
  }

  /** A held channel was left with no open issue and no focus: its closed ones join what is held. */
  private readClosed(channel: string): void {
    this.reads(channel, async () => {
      const issues = new Map<string, Summary>()
      await this.closedInto(channel, issues)
      const held = this.held.get(channel)
      if (!held) return
      this.overlay(channel, issues)
      for (const [id, s] of issues) if (!held.has(id)) { held.set(id, s); this.home.set(id, channel) }
      this.closedKnown.add(channel)
      this.settle(channel)
    })
  }

  /** Pages the closed issues of the channel (by last change) until no later page can hold one closed after the last closed seen. */
  private async closedInto(channel: string, into: Map<string, Summary>): Promise<void> {
    let cursor: string | undefined
    let last = ''
    do {
      // Not kept in the client's cache, as the closed ones the pad lists.
      const page = await this.client.list({ channel, stage: ['closed'], limit: CLOSED_PAGE, ...(cursor ? { cursor } : {}) }, { keep: false })
      for (const s of page.issues) {
        if (s.channel !== channel) continue
        into.set(s.id, s)
        if (s.closedAt !== undefined && s.closedAt > last) last = s.closedAt
      }
      const tail = page.issues.at(-1)
      cursor = tail && tail.updated > last ? page.next : undefined
    } while (cursor && !this.disposed)
  }

  /** Lays over a page what the events said while it was out. */
  private overlay(channel: string, issues: Map<string, Summary>): void {
    for (const [id, s] of this.meanwhile) {
      if (s?.channel === channel) { const held = issues.get(id); if (!held || held.updated <= s.updated) issues.set(id, s) } else issues.delete(id)
    }
  }

  /** One reading of a channel at a time; its views are told when it is in. `meanwhile` holds what comes from the start of it on. */
  private reads(channel: string, reading: () => Promise<void>): void {
    if (this.reading.has(channel) || this.disposed) return
    this.stale.delete(channel)
    this.reading.add(channel)
    void reading().then(() => {
      if (!this.disposed) this.tell([channel])
    }, (e: unknown) => {
      // Not kept: the next view that asks reads again. The header simply has no strip meanwhile.
      console.warn(`issues: could not read the issues of channel ${channel} for its strip (${e instanceof Error ? e.message : String(e)}); the strip comes back when the channel's header is drawn again`)
    }).finally(() => {
      this.reading.delete(channel)
      if (this.reading.size === 0) this.meanwhile.clear()
      // The issues opened while it was out: it may have been refused, or be of before.
      if (this.stale.has(channel)) this.tell([channel])
    })
  }

  private keep(channel: string, issues: Map<string, Summary>): void {
    const old = this.held.get(channel)
    if (old) for (const id of old.keys()) if (this.home.get(id) === channel) this.home.delete(id)
    this.held.delete(channel)
    this.held.set(channel, issues)
    for (const id of issues.keys()) this.home.set(id, channel)
    this.settle(channel)
    while (this.held.size > MOST_CHANNELS) {
      const first = this.held.keys().next().value as string
      for (const id of this.held.get(first)!.keys()) if (this.home.get(id) === first) this.home.delete(id)
      this.held.delete(first)
      this.focus.delete(first)
      this.closedKnown.delete(first)
      this.since.delete(first)
      this.stale.delete(first)
    }
  }

  // ---- the events ------------------------------------------------------------------------------

  private seen(id: string, s: Summary | undefined): void {
    if (this.reading.size > 0) this.meanwhile.set(id, s)
    const was = this.home.get(id)
    const into = s?.channel !== undefined && this.held.has(s.channel) ? s.channel : undefined
    const changed: string[] = []
    if (was !== undefined && was !== into) {
      const left = this.held.get(was)?.get(id)
      this.held.get(was)?.delete(id)
      this.home.delete(id)
      // The closed one closed last may be another now, one that was never read.
      if (left && !isOpenIssue(left)) this.closedKnown.delete(was)
      this.settle(was)
      changed.push(was)
    }
    if (s && into !== undefined) {
      const issues = this.held.get(into)!
      const held = issues.get(id)
      if (!held || held.updated <= s.updated) {
        if (isNewTie(s, held, issues.values(), this.since.get(into)!)) this.focus.set(into, id)
        issues.set(id, s)
        this.home.set(id, into)
        this.settle(into)
        changed.push(into)
      }
    }
    if (changed.length > 0) this.tell(changed)
  }

  private tell(ids: readonly string[] | undefined): void {
    for (const l of [...this.listeners]) { try { l(ids) } catch (e) { console.error('issues: a strip listener failed', e) } }
  }
}
