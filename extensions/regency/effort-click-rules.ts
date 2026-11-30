// A plain click on an effort opens its channel in the centre. A new effort's channel takes a moment: it is made after the
// effort is announced, and the channels' list takes a little longer to bring it. Meanwhile the click waits here: one at a time,
// for a short while, and dropped when the person goes elsewhere. Pure: no DOM; the one timer is injected. Nothing polls: the
// owner calls `check` on the changes it already hears of.

/** How long a click waits for the channel. */
export const EFFORT_CLICK_MS = 3_000

/**
 * The effort's channel as the screen knows it now: `known` (listed, open or closed: a closed one opens to be read), `waiting`
 * (being made, or made and not listed yet), `none` (the effort has none), `off` (channels is off), `gone` (no such effort).
 */
export type EffortChannel = { is: 'known'; id: string } | { is: 'waiting' } | { is: 'none' } | { is: 'off' } | { is: 'gone' }

export function effortChannelOf(
  effort: { channel?: string; channelPending?: true } | undefined,
  channelsOn: boolean,
  listed: (channelId: string) => boolean,
): EffortChannel {
  if (!effort) return { is: 'gone' }
  if (!channelsOn) return { is: 'off' }
  if (effort.channel) return listed(effort.channel) ? { is: 'known', id: effort.channel } : { is: 'waiting' }
  return effort.channelPending ? { is: 'waiting' } : { is: 'none' }
}

export interface EffortClickHost {
  channelOf(effortId: string): EffortChannel
  openChannel(channelId: string): void
  openTab(effortId: string): void
  /** The person still sees the place where the click was made: only then may anything open or be said on its own. */
  here(): boolean
  /** The wait ended with nothing open: the time ran out (`late`), or the effort was left with no channel (`none`). */
  failed(why: 'late' | 'none'): void
  /** The waiting effort changed. */
  changed(): void
  /** Runs `fn` after `ms`; returns the canceller. */
  after(ms: number, fn: () => void): () => void
}

/** The clicks on efforts, and the one that waits. */
export class EffortClicks {
  private readonly host: EffortClickHost
  private wait: { effort: string; stop: () => void } | undefined

  constructor(host: EffortClickHost) { this.host = host }

  /** The effort whose click waits for its channel, if any. */
  get waiting(): string | undefined { return this.wait?.effort }

  /** A plain click: it takes the place of the one that waits. */
  click(effort: string): void {
    this.cancel()
    const ch = this.host.channelOf(effort)
    if (ch.is === 'known') { this.host.openChannel(ch.id); return }
    if (ch.is !== 'waiting') { this.host.openTab(effort); return }
    this.wait = { effort, stop: this.host.after(EFFORT_CLICK_MS, () => { this.check(); if (this.wait) this.fail('late') }) }
    this.host.changed()
  }

  /** The efforts or the channels changed: the channel that came opens; a wait with nothing left to wait for ends. */
  check(): void {
    if (!this.wait) return
    if (!this.host.here()) { this.cancel(); return }
    const ch = this.host.channelOf(this.wait.effort)
    if (ch.is === 'waiting') return
    if (ch.is === 'gone') this.cancel()
    else if (ch.is === 'none') this.fail('none')
    else if (ch.is === 'off') this.fail('late')
    else { this.cancel(); this.host.openChannel(ch.id) }
  }

  /** The person went elsewhere (or the pane went): nothing opens and nothing is said. */
  cancel(): void {
    if (!this.wait) return
    this.wait.stop()
    this.wait = undefined
    this.host.changed()
  }

  private fail(why: 'late' | 'none'): void {
    this.cancel()
    this.host.failed(why)
  }
}
