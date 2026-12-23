// The issue the channel is about, in the channel's header (the channels' `provideStrip`): the channel asks `stripOf(channel)` when a
// view draws its header, and this answers from an index of that channel's open issues. Cost follows what is seen:
//  - a channel is read (`list {channel}`) the first time a view asks about it, and kept until it ages out (MOST_CHANNELS, least
//    recently asked first); a channel nobody asked about costs nothing, and an event of its issues is dropped;
//  - an event of the daemon changes the index in memory (the issue in, out, or replaced) and tells the views of THAT channel only;
//    there is no polling and no second reading;
//  - an issue that moved from a channel to another leaves the first (`home` says where each held issue is, so no collection is swept).
// The current issue is the open one changed most recently, unless the person chose another with "+N" (`switchTo`).
import type { ChannelStrip, ChannelStripProvider } from '../../channels/renderer/embed.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Summary } from '../schema.ts'
import { issueTitled } from '../words.ts'
import { currentOf } from './channel-rules.ts'
import type { IssueListPage, ListArgs } from './client.ts'
import { openPartsOf, STAGE_NAME } from './view-rules.ts'

/** The most channels whose issues are kept (the one asked least recently goes first). */
export const MOST_CHANNELS = 64

export interface StripClient {
  list(args: ListArgs): Promise<Pick<IssueListPage, 'issues'>>
  /** Every event of the daemon: the issue and its summary (undefined: gone). */
  onSeen(listener: (id: string, summary: Summary | undefined) => void): IDisposable
}

export interface StripHost {
  /** Brings the issue's tab. */
  open(issue: string): void
  /** "Discutir" of the strip: the issue quoted in the channel's box. */
  discuss(issue: Summary, channel: string): void
}

/** What the issue's header says, on one line: the parts of `openPartsOf` joined by " · " ("com você" first). */
export function nowText(s: Summary): string {
  return openPartsOf(s).map((p) => (p.kind === 'doing' ? `${p.title}${p.more > 0 ? ` +${p.more}` : ''}` : p.text)).join(' · ')
}

export class ChannelStrips implements ChannelStripProvider {
  private readonly client: StripClient
  private readonly host: StripHost
  /** Channel → its issues by id, least recently asked first. */
  private readonly held = new Map<string, Map<string, Summary>>()
  /** Issue → the channel it is held in. */
  private readonly home = new Map<string, string>()
  private readonly chosen = new Map<string, string>()
  private readonly reading = new Set<string>()
  /** The events that came while some reading was out: the page may predate them. */
  private readonly meanwhile = new Map<string, Summary | undefined>()
  private readonly listeners = new Set<(ids?: readonly string[]) => void>()
  private readonly sub: IDisposable
  private disposed = false

  constructor(client: StripClient, host: StripHost) {
    this.client = client
    this.host = host
    this.sub = client.onSeen((id, s) => { this.seen(id, s) })
  }

  dispose(): void {
    this.disposed = true
    this.sub.dispose()
    this.held.clear()
    this.home.clear()
    this.chosen.clear()
    this.reading.clear()
    this.meanwhile.clear()
    this.listeners.clear()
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
    this.held.delete(channelId)
    this.held.set(channelId, issues)
    const pick = currentOf([...issues.values()].filter((s) => s.id !== within), this.chosen.get(channelId))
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
        this.chosen.set(channelId, id)
        this.tell([channelId])
      },
      discuss: () => { this.host.discuss(current, channelId) },
    }
  }

  /**
   * The issue the channel's strip shows now, or undefined (not read yet, or nothing open). Reads nothing and leaves the order of the
   * held channels alone: a menu asks it, and a menu must not make a channel look recently used.
   */
  focusOf(channelId: string): Summary | undefined {
    const issues = this.held.get(channelId)
    return issues ? currentOf([...issues.values()], this.chosen.get(channelId))?.current : undefined
  }

  /** Whether the channel still holds the issue (by the index; reads nothing, keeps the order of the held channels). */
  holds(channelId: string, issueId: string): boolean {
    return this.held.get(channelId)?.has(issueId) === true && this.home.get(issueId) === channelId
  }

  // ---- the reading -----------------------------------------------------------------------------

  private read(channel: string): void {
    if (this.reading.has(channel) || this.disposed) return
    this.reading.add(channel)
    void this.client.list({ channel, limit: 200 }).then((page) => {
      if (this.disposed) return
      const issues = new Map<string, Summary>()
      for (const s of page.issues) if (s.channel === channel) issues.set(s.id, s)
      for (const [id, s] of this.meanwhile) {
        if (s?.channel === channel) { const held = issues.get(id); if (!held || held.updated <= s.updated) issues.set(id, s) } else issues.delete(id)
      }
      this.keep(channel, issues)
      this.tell([channel])
    }, (e: unknown) => {
      // Not kept: the next view that asks reads again. The header simply has no strip meanwhile.
      console.warn(`issues: could not read the issues of channel ${channel} for its strip (${e instanceof Error ? e.message : String(e)}); the strip comes back when the channel's header is drawn again`)
    }).finally(() => {
      this.reading.delete(channel)
      if (this.reading.size === 0) this.meanwhile.clear()
    })
    // `meanwhile` is read when the answer arrives, so it must hold what comes from now on.
  }

  private keep(channel: string, issues: Map<string, Summary>): void {
    const old = this.held.get(channel)
    if (old) for (const id of old.keys()) if (this.home.get(id) === channel) this.home.delete(id)
    this.held.delete(channel)
    this.held.set(channel, issues)
    for (const id of issues.keys()) this.home.set(id, channel)
    while (this.held.size > MOST_CHANNELS) {
      const first = this.held.keys().next().value as string
      for (const id of this.held.get(first)!.keys()) if (this.home.get(id) === first) this.home.delete(id)
      this.held.delete(first)
      this.chosen.delete(first)
    }
  }

  // ---- the events ------------------------------------------------------------------------------

  private seen(id: string, s: Summary | undefined): void {
    if (this.reading.size > 0) this.meanwhile.set(id, s)
    const was = this.home.get(id)
    const into = s?.channel !== undefined && this.held.has(s.channel) ? s.channel : undefined
    const changed: string[] = []
    if (was !== undefined && was !== into) {
      this.held.get(was)?.delete(id)
      this.home.delete(id)
      if (this.chosen.get(was) === id) this.chosen.delete(was)
      changed.push(was)
    }
    if (s && into !== undefined) {
      const issues = this.held.get(into)!
      const held = issues.get(id)
      if (!held || held.updated <= s.updated) {
        issues.set(id, s)
        this.home.set(id, into)
        changed.push(into)
      }
    }
    if (changed.length > 0) this.tell(changed)
  }

  private tell(ids: readonly string[]): void {
    for (const l of [...this.listeners]) { try { l(ids) } catch (e) { console.error('issues: a strip listener failed', e) } }
  }
}
