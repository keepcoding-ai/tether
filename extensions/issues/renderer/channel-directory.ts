// The channels the issues' screen asks about (the bar's `#name (fechado)`, the chooser): read from the channels' feed, and a change of
// ONE channel's name or state is told to the tabs that show THAT channel, not to every tab. The feed's own notice also comes with every
// mark that moves (a line read, a reaction), so this keeps what each held channel looked like (`sig`) and tells only when it changed.
// It listens to the feed only while some tab listens to it.
import type { ChannelSummary } from '../../channels/daemon/requests.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { ChannelInfo } from './channel-rules.ts'

/** The part of the channels' feed this reads. */
export interface DirectoryFeed {
  list(): readonly Pick<ChannelSummary, 'id' | 'name' | 'closed'>[]
  onDidChange(listener: () => void): IDisposable
}

const sigOf = (c: ChannelInfo | undefined): string => (c ? `${c.name}|${c.closed ? 'closed' : 'open'}` : '')

export class ChannelDirectory {
  private readonly feed: DirectoryFeed
  private readonly listeners = new Map<string, Set<() => void>>()
  /** What each channel somebody listens to looked like when last told. */
  private readonly seen = new Map<string, string>()
  private sub: IDisposable | undefined

  constructor(feed: DirectoryFeed) { this.feed = feed }

  /** The channel with this id, or undefined (unknown, or the channels are off). */
  get(id: string): ChannelInfo | undefined { return this.feed.list().find((c) => c.id === id) }

  /** Told when the name or the closed state of this channel changes (or it appears or goes). */
  onDidChange(id: string, listener: () => void): IDisposable {
    let set = this.listeners.get(id)
    if (!set) { set = new Set(); this.listeners.set(id, set); this.seen.set(id, sigOf(this.get(id))) }
    set.add(listener)
    this.sub ??= this.feed.onDidChange(() => { this.check() })
    return {
      dispose: () => {
        const now = this.listeners.get(id)
        if (!now) return
        now.delete(listener)
        if (now.size === 0) { this.listeners.delete(id); this.seen.delete(id) }
        if (this.listeners.size === 0) { this.sub?.dispose(); this.sub = undefined }
      },
    }
  }

  dispose(): void {
    this.sub?.dispose()
    this.sub = undefined
    this.listeners.clear()
    this.seen.clear()
  }

  private check(): void {
    const now = new Map<string, ChannelInfo>()
    for (const c of this.feed.list()) if (this.listeners.has(c.id)) now.set(c.id, c)
    for (const [id, set] of [...this.listeners]) {
      const sig = sigOf(now.get(id))
      if (this.seen.get(id) === sig) continue
      this.seen.set(id, sig)
      for (const l of [...set]) { try { l() } catch (e) { console.error(`issues: a listener of channel ${id} failed`, e) } }
    }
  }
}
