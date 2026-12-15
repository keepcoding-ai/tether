// Feed C: what another extension (the Regency) reads of the channels and how it embeds a channel's view outside the dockview.
// Pure: no DOM at runtime, no import of the renderer host; it knows nothing of its readers. The channels extension publishes
// its directory, its marks and the mount of the channel's view here in `activate`; with channels off the feed is inactive:
// `list()` is empty, `marksOf` says zero and `mount` gives `undefined`. The same pattern as for-agents/desk-owners.ts.
import type { PaneWork } from '../../../app/renderer/pane-work.ts'
import type { ChannelSummary } from '../daemon/requests.ts'
import type { MemberRow } from './view-model.ts'
import type { OutsideQuote, QuoteCard } from './speech-refs.ts'
import type { PairSource } from './pair.ts'
import type { MountedPair } from './pair-mount.ts'

export type { OutsideQuote, QuoteCard }

/** The marks of one channel, as counts: unseen lines, the ones to the person, reactions that ask her, polls owing her vote. */
export interface EmbedMarks {
  unread: number
  toMe: number
  asks: number
  owed: number
  /** The oldest call not yet answered, in one line ("conferente: Posso seguir?"), and which of the three it is. */
  first?: { why: 'to-you' | 'reaction-asks' | 'poll-owed'; text: string }
}

export interface EmbedOptions {
  /** Where the members' column goes (the Regency's "Neste canal"). Given, the narrow composition no longer folds it. */
  membersHost?: HTMLElement
  /** The record (a strip's `others` id) whose own tab mounts the view: that tab's header already shows it, so the strip leaves it out. */
  within?: string
}

/** A channel's view mounted outside the dockview. Changing channel is `dispose()` and a new `mount`. */
export interface EmbeddedChannel {
  readonly element: HTMLElement
  readonly channelId: string
  /** The members as the column draws them (empty until the first `members` answer). */
  members(): readonly MemberRow[]
  onDidChangeMembers(listener: () => void): { dispose(): void }
  /** Puts the keyboard in the conversation. */
  focus(): void
  /**
   * Puts `quote` in this view's speaking box and the keyboard in it, the person's draft kept; a view still loading takes it and gives
   * the box the keyboard when it draws it. False (and the view says why) when the box cannot take it.
   */
  quote(quote: OutsideQuote): boolean
  /** What this very view would lose: who embeds it adds it to its own (pane-work.ts `sumWork`, with the channel's id in the key). */
  readonly work: PaneWork
  /** Takes the view (and the members' column) out of the page; its reading place is kept like a closed tab's. */
  dispose(): void
}

/** An act of the feed: done, or refused in plain words (pt-BR, ready to show). */
export type EmbedAct<T = object> = ({ ok: true } & T) | { refusal: string }

/** The acts the Regency's "+ Novo" asks of the channels; the same rules and requests as the channel commands. */
export interface ChannelEmbedActs {
  /** Creates a channel with this name (the rule of names is the daemon's); the id, or the refusal (name taken, invalid...). */
  create(name: string): Promise<EmbedAct<{ id: string }>>
  /** Joins an agent (slot id) to a channel. */
  join(channelId: string, agent: string): Promise<EmbedAct>
  /** Puts the person's star on a channel (`on`) or takes it off; the list is up to date when it answers. Idempotent. */
  star(channelId: string, on: boolean): Promise<EmbedAct>
  /** Opens the channel as a tab on a desk, without taking the person there; refused when the desk is unknown or the channel already has a tab. */
  openOn(channelId: string, deskId: string): EmbedAct
}

/** What the channels extension gives the feed while it is on. */
export interface ChannelEmbedSource extends ChannelEmbedActs {
  list(): readonly ChannelSummary[]
  marksOf(channelId: string): EmbedMarks
  /** The directory or the marks changed. */
  onDidChange(listener: () => void): { dispose(): void }
  mount(host: HTMLElement, channelId: string, opts?: EmbedOptions): EmbeddedChannel | undefined
  /** Mounts the channel's view over a conversation of two (pair.ts), the Direto's. */
  mountPair?(host: HTMLElement, source: PairSource): MountedPair
  openSpeech?(channel: string, seq: number): boolean
  openWithQuote?(channel: string, quote: OutsideQuote): boolean
  peek?(channel: string, quote?: OutsideQuote): boolean
}

/** What another extension tells the channels: which channels belong to one of its records (an effort's). */
export interface LinkedChannels {
  has(channelId: string): boolean
  /** The set changed. Optional: a provider that never changes needs none. */
  onDidChange?(listener: () => void): { dispose(): void }
}

/**
 * One of the other records a channel holds, as the strip's "+N" lists it: its id (what `switchTo` gets back), its title, and
 * `hot` when it has something waiting for the person (a dot on the "+N").
 */
export interface ChannelStripOther { id: string; title: string; hot?: boolean }

/**
 * The strip another extension puts in a channel's header (the record of its own the channel is about now): a flag, the record's
 * title (`open` goes to it), one "now" line, the other records of the channel behind "+N" (`switchTo` makes one the current) and
 * "Discutir". Plain data plus acts: the channel draws it and knows nothing of what the record is.
 */
export interface ChannelStrip {
  /** The flag's word ("Issue"). */
  flag: string
  title: string
  open(): void
  /** The current step, in one line. */
  now?: string
  others?: readonly ChannelStripOther[]
  switchTo?(id: string): void
  discuss?(): void
}

/** What another extension tells the channels: the strip of a channel, when it has one. */
export interface ChannelStripProvider {
  /** The strip of the channel now, or `undefined` (nothing drawn), without the record `within` (EmbedOptions). Read when a view draws the header: keep it cheap (an index). */
  stripOf(channelId: string, within?: string): ChannelStrip | undefined
  /** The strips of these channels changed (none named: maybe all). Optional: a provider that never changes needs none. */
  onDidChange?(listener: (channelIds?: readonly string[]) => void): { dispose(): void }
}

/**
 * What another extension draws INSIDE a speech's text (a rich bit: a quote of its own record, in place of the bare token or link).
 * Plain data plus one draw: the channel knows nothing of what the bit is. The bit lives in the speech's element, so the provider
 * keeps what it must per slot and lets go of a slot that is no longer `isConnected` (a speech drawn again leaves its old slots behind).
 */
export interface SpeechBitProvider {
  /** The ranges of a speech's plain text this provider draws (a token like `issue#12`). Pure and cheap: called for every plain text. */
  find(text: string): ReadonlyArray<{ start: number; end: number }>
  /**
   * Draws what `token` is into `slot` (an empty span the channel places in the text): a token `find` gave, or the address of a link
   * in the speech. True when it is this provider's and `slot` is drawn; false leaves the text or the link as it was.
   */
  draw(token: string, slot: HTMLElement): boolean
}

export interface ChannelEmbedFeed extends ChannelEmbedActs {
  /** channels is on and publishing in this process. */
  readonly active: boolean
  /** The channels the app knows, open and closed; copies marked `linked` where a provider says so (the directory is never mutated). */
  list(): readonly ChannelSummary[]
  /** The same list given, with the `linked` mark applied (copies for the marked ones, the others as they are). For readers of the directory. */
  markLinked<T extends ChannelSummary>(list: readonly T[]): readonly T[]
  /** Another extension says which channels are linked to its records. Works before or after the channels publish; the handle undoes it. */
  provideLinked(provider: LinkedChannels): { dispose(): void }
  /** Another extension draws a strip in the channels' headers. Works before or after the channels publish; the handle undoes it. */
  provideStrip(provider: ChannelStripProvider): { dispose(): void }
  /** Another extension draws bits inside speeches (see `SpeechBitProvider`). Works before or after the channels publish; the handle undoes it. */
  provideSpeechBits(provider: SpeechBitProvider): { dispose(): void }
  /** The ranges of a plain text some provider draws (the earlier provider wins an overlap); empty when none does. */
  findBits(text: string): ReadonlyArray<{ start: number; end: number }>
  /** Asks the providers, in order, to draw `token` into `slot`; true when one did. A provider that throws is logged and skipped. */
  drawBit(token: string, slot: HTMLElement): boolean
  /** The strip of a channel: the first provider that has one; `undefined` when none does. */
  stripOf(channelId: string, within?: string): ChannelStrip | undefined
  /** The strip of this channel (and only this one) may have changed: one listener per view, told only for its channel. */
  onDidChangeStrip(channelId: string, listener: () => void): { dispose(): void }
  marksOf(channelId: string): EmbedMarks
  /** The list or the marks changed, or the feed turned on or off. A listener lives across publications. */
  onDidChange(listener: () => void): { dispose(): void }
  /** Mounts the channel's view in `host`; `undefined` while the feed is inactive. */
  mount(host: HTMLElement, channelId: string, opts?: EmbedOptions): EmbeddedChannel | undefined
  /** Mounts the channel's view over a conversation of two (pair.ts: the Direto); `undefined` while the feed is inactive. */
  mountPair(host: HTMLElement, source: PairSource): MountedPair | undefined
  /** Goes to speech `seq` of a channel (id `c_…` or name); false when the feed is off or the channel is unknown. */
  openSpeech(channel: string, seq: number): boolean
  /**
   * Opens a channel (id `c_…` or name) with `quote` in its speaking box, as a reply is: by the door a channel link takes (the tab
   * where the channel is, on another desk too, or a new one), the keyboard in the box, the person's draft kept; the speech sent
   * carries the quote's link. False when the feed is off, the channel is unknown or its box cannot take it (nobody hears yet).
   */
  openWithQuote(channel: string, quote: OutsideQuote): boolean
  /**
   * Opens a channel (id `c_…` or name) with no tab in the quick view (no tab is made), with `quote` in its speaking box when given;
   * a channel that has a tab is gone to instead, as `openWithQuote` does. The person's draft is kept. False when the feed is off,
   * the channel is unknown, the card would not open or the box cannot take the quote.
   */
  peek(channel: string, quote?: OutsideQuote): boolean
}

export interface ChannelEmbedPublisher extends ChannelEmbedFeed {
  /** Turns the feed on with `source`, replacing any earlier one; the returned handle turns it off (if it is still the current one). */
  publish(source: ChannelEmbedSource): { dispose(): void }
}

const NO_MARKS: EmbedMarks = { unread: 0, toMe: 0, asks: 0, owed: 0 }
const OFF = { refusal: 'Os canais estão desligados.' } as const

export function createChannelEmbeds(): ChannelEmbedPublisher {
  const listeners = new Set<() => void>()
  let source: ChannelEmbedSource | undefined
  let sub: { dispose(): void } | undefined
  const notify = (): void => {
    for (const l of [...listeners]) { try { l() } catch (e) { console.error('channel embeds listener', e) } }
  }
  const unpublish = (): void => {
    sub?.dispose()
    sub = undefined
    source = undefined
  }
  const providers = new Set<LinkedChannels>()
  const isLinked = (id: string): boolean => {
    for (const p of providers) { try { if (p.has(id)) return true } catch (e) { console.error('linked channels provider', e) } }
    return false
  }
  const markLinked = <T extends ChannelSummary>(list: readonly T[]): readonly T[] => {
    if (providers.size === 0) return list
    let out: T[] | undefined
    list.forEach((c, i) => {
      if (c.linked === true || !isLinked(c.id)) return
      out ??= [...list]
      out[i] = { ...c, linked: true }
    })
    return out ?? list
  }
  // The strips: providers in order of arrival, and the views' listeners by channel (a change names its channels, so it reaches
  // only their views; a change that names none, or a provider coming or going, reaches every view).
  const strips: ChannelStripProvider[] = []
  const bitProviders: SpeechBitProvider[] = []
  const stripListeners = new Map<string, Set<() => void>>()
  const stripTell = (l: () => void): void => { try { l() } catch (e) { console.error('channel strip listener', e) } }
  const stripChanged = (ids?: readonly string[]): void => {
    if (ids === undefined) { for (const set of [...stripListeners.values()]) for (const l of [...set]) stripTell(l); return }
    for (const id of new Set(ids)) for (const l of [...(stripListeners.get(id) ?? [])]) stripTell(l)
  }
  const stripOf = (channelId: string, within?: string): ChannelStrip | undefined => {
    for (const p of strips) {
      try { const s = p.stripOf(channelId, within); if (s) return s } catch (e) { console.error(`channel strip provider failed for channel ${channelId}; the next provider is asked`, e) }
    }
    return undefined
  }
  return {
    get active() { return source !== undefined },
    provideStrip(provider) {
      strips.push(provider)
      const sub = provider.onDidChange?.(stripChanged)
      stripChanged()
      let live = true
      return {
        dispose: () => {
          if (!live) return
          live = false
          sub?.dispose()
          const i = strips.indexOf(provider)
          if (i >= 0) strips.splice(i, 1)
          stripChanged()
        },
      }
    },
    provideSpeechBits(provider) {
      bitProviders.push(provider)
      return { dispose: () => { const i = bitProviders.indexOf(provider); if (i >= 0) bitProviders.splice(i, 1) } }
    },
    findBits(text) {
      if (bitProviders.length === 0) return []
      const found: Array<{ start: number; end: number }> = []
      for (const p of bitProviders) {
        try { for (const r of p.find(text)) if (!found.some(f => r.start < f.end && f.start < r.end)) found.push(r) } catch (e) { console.error('speech bit provider failed in find; the next provider is asked', e) }
      }
      return found.sort((a, b) => a.start - b.start)
    },
    drawBit(token, slot) {
      for (const p of bitProviders) {
        try { if (p.draw(token, slot)) return true } catch (e) { console.error(`speech bit provider failed drawing "${token}"; the next provider is asked`, e) }
      }
      return false
    },
    stripOf,
    onDidChangeStrip(channelId, listener) {
      let set = stripListeners.get(channelId)
      if (!set) { set = new Set(); stripListeners.set(channelId, set) }
      set.add(listener)
      return {
        dispose: () => {
          const now = stripListeners.get(channelId)
          if (!now) return
          now.delete(listener)
          if (now.size === 0) stripListeners.delete(channelId)
        },
      }
    },
    list: () => markLinked(source?.list() ?? []),
    markLinked,
    provideLinked(provider) {
      providers.add(provider)
      const sub = provider.onDidChange?.(notify)
      notify()
      let live = true
      return {
        dispose: () => {
          if (!live) return
          live = false
          sub?.dispose()
          providers.delete(provider)
          notify()
        },
      }
    },
    marksOf: (channelId) => source?.marksOf(channelId) ?? { ...NO_MARKS },
    onDidChange(listener) {
      listeners.add(listener)
      return { dispose: () => { listeners.delete(listener) } }
    },
    mount: (host, channelId, opts) => source?.mount(host, channelId, opts),
    mountPair: (host, pair) => source?.mountPair?.(host, pair),
    openSpeech: (channel, seq) => source?.openSpeech?.(channel, seq) ?? false,
    openWithQuote: (channel, quote) => source?.openWithQuote?.(channel, quote) ?? false,
    peek: (channel, quote) => source?.peek?.(channel, quote) ?? false,
    create: async name => source ? source.create(name) : OFF,
    join: async (channelId, agent) => source ? source.join(channelId, agent) : OFF,
    star: async (channelId, on) => source ? source.star(channelId, on) : OFF,
    openOn: (channelId, deskId) => source ? source.openOn(channelId, deskId) : OFF,
    publish(next) {
      unpublish()
      source = next
      sub = next.onDidChange(notify)
      notify()
      let live = true
      return {
        dispose: () => {
          if (!live) return
          live = false
          if (source !== next) return
          unpublish()
          notify()
        },
      }
    },
  }
}

/** The one of the process: channels feeds it, the Regency reads it. */
export const channelEmbeds: ChannelEmbedPublisher = createChannelEmbeds()
