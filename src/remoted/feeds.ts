// What changed for the reads of step 3.4a, as the portal tells a device (EVT channels.changed, regency.changed): thin
// notices built from tetherd's own events (`ext-event` of `channels` and `regency`, and the slots' `state` / `removed`),
// with no content. The payload of a tetherd event never goes on: only a channel's id (checked by the projector) and the
// tree's signature, its time and whether the app publishes. Pure: time comes in as an argument.
//
// Pace: each notice at most once per its gap, always with the latest state (a change inside the gap waits for the next
// take, it is never lost). Reading again on every notice fits the device's 120 requests a minute: marks and the open page
// every 2 s are 60, the tree every 5 s is 12. What a member is doing (`doing`) goes at the same pace. Memory: at most CHANGED_IDS_MAX ids, then the flag `all`.
import { CHANGED_IDS_MAX, type ChannelsChangedSource, type ChatsChanged, type RegencyChanged } from '../remote/projection.ts'
import type { ItemsChanged } from '../remote/items.ts'

export const CHANNELS_NOTICE_GAP_MS = 2_000
export const REGENCY_NOTICE_GAP_MS = 5_000
/** The chats' notice (M2): the channels' pace, so a list on screen follows a conversation as its marks do. */
export const CHATS_NOTICE_GAP_MS = 2_000

/** The events of the `channels` extension that change what marks or a page show. */
const CHANNEL_EVENTS = new Set(['line', 'channel', 'poll', 'reaction', 'seen', 'doing'])
const ID_RE = /^[\w.:-]{1,64}$/
const SIG_RE = /^[0-9a-f]{16}$/

export class ReadFeeds {
  readonly #gaps: { channels: number; regency: number; chats: number }
  readonly #ids = new Set<string>()
  #all = false
  #channelsDirty = false
  #channelsAt = -Infinity
  #regencyDirty = false
  #regencyAt = -Infinity
  /** What the portal last learned of the kept tree (from `tree.changed` or a `tree.read` it served). */
  #tree: RegencyChanged | undefined
  /** The chats (M2): a channel's marks may have moved; a slot changed, so the directs may have. */
  #chatsRooms = false
  #chatsSlots = false
  #chatsAt = -Infinity
  /** The directs as a device last could see them (the key `takeChats` compares): a slot event that changes none of them says nothing. */
  #directsKey: string | undefined

  constructor(gaps: Partial<{ channels: number; regency: number; chats: number }> = {}) {
    this.#gaps = { channels: gaps.channels ?? CHANNELS_NOTICE_GAP_MS, regency: gaps.regency ?? REGENCY_NOTICE_GAP_MS, chats: gaps.chats ?? CHATS_NOTICE_GAP_MS }
  }

  /** One `ext-event` of tetherd. Only the two extensions' events count; their payloads are read for an id, a sig, a time. */
  extEvent(ext: string, name: string, payload: unknown): void {
    const p = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    if (ext === 'channels' && CHANNEL_EVENTS.has(name)) {
      // What a member is doing shows in the open page alone: no mark and no list of chats moves with it.
      if (name !== 'doing') this.#chatsRooms = true
      const ch = p.channel && typeof p.channel === 'object' ? (p.channel as Record<string, unknown>).id : undefined
      const id = typeof p.channelId === 'string' ? p.channelId : ch
      this.#channelsDirty = true
      if (typeof id === 'string' && ID_RE.test(id) && !this.#all) {
        this.#ids.add(id)
        if (this.#ids.size > CHANGED_IDS_MAX) { this.#all = true; this.#ids.clear() }
      } else this.#all = true
      return
    }
    if (ext === 'regency' && name === 'tree.changed') {
      const live = p.live === true
      this.#tree = {
        live,
        ...(typeof p.sig === 'string' && SIG_RE.test(p.sig) ? { sig: p.sig } : {}),
        ...(!live && typeof p.at === 'number' && Number.isInteger(p.at) && p.at >= 0 ? { asOf: p.at } : {}),
      }
      this.#regencyDirty = true
    }
  }

  /** A `tree.read` the portal served: it says whether the app publishes now. */
  sawTree(view: RegencyChanged): void { this.#tree = view }

  /** A slot changed. With the app closed (or not known to publish) the slots go over the kept tree, so the tree a device sees changed too. */
  slotsChanged(): void {
    if (this.#tree?.live !== true) this.#regencyDirty = true
    this.#chatsSlots = true
  }

  /** A `chats.list` the portal served: the directs it carried are what a device now holds. */
  sawDirects(key: string): void { this.#directsKey = key }

  /**
   * The chats notice due now, or undefined. `directsKey` is asked only when a slot changed since the last take, at most once
   * per gap (the caller computes it from the slots it keeps, one pass): a busy/idle flip of a slot that is no direct, or a
   * memory sample, makes no notice.
   */
  takeChats(nowMs: number, directsKey: () => string): ChatsChanged | undefined {
    if ((!this.#chatsRooms && !this.#chatsSlots) || nowMs - this.#chatsAt < this.#gaps.chats) return undefined
    let directs = false
    if (this.#chatsSlots) {
      const key = directsKey()
      directs = key !== this.#directsKey
      this.#directsKey = key
      this.#chatsSlots = false
    }
    const rooms = this.#chatsRooms
    this.#chatsRooms = false
    if (!directs && !rooms) return undefined
    this.#chatsAt = nowMs
    return { directs, rooms }
  }

  /** The channels notice due now, or undefined (nothing changed, or inside the gap). */
  takeChannels(nowMs: number): ChannelsChangedSource | undefined {
    if (!this.#channelsDirty || nowMs - this.#channelsAt < this.#gaps.channels) return undefined
    const out: ChannelsChangedSource = this.#all ? { channels: [], all: true } : { channels: [...this.#ids] }
    this.#channelsDirty = false
    this.#all = false
    this.#ids.clear()
    this.#channelsAt = nowMs
    return out
  }

  /** The Regency notice due now, or undefined. */
  takeRegency(nowMs: number): RegencyChanged | undefined {
    if (!this.#regencyDirty || nowMs - this.#regencyAt < this.#gaps.regency) return undefined
    this.#regencyDirty = false
    this.#regencyAt = nowMs
    return this.#tree ?? { live: false }
  }
}

// ---- issues, boards and efforts from afar: `items.changed` ------------------------------------------------------------

/** At most one `items.changed` per (kind, id) per this gap: a burst of acts on one issue is one notice now and one after. */
export const ITEMS_NOTICE_GAP_MS = 250

/**
 * The pace of `items.changed`. The first change of an item goes at once (`note` gives it back); another change of the same
 * item inside the gap is held, and goes, once, at the first `take` after the gap (always the latest: the notice carries no
 * content, only the kind and the id). A change while the relay is congested is held the same way (`hold`). Memory: the items
 * that changed within the last gap, and those held.
 */
export class ItemsFeed {
  readonly #gap: number
  /** When the last notice of each item went. */
  readonly #sent = new Map<string, number>()
  /** The items held for their next notice. */
  readonly #held = new Map<string, ItemsChanged>()

  constructor(gapMs = ITEMS_NOTICE_GAP_MS) { this.#gap = gapMs }

  /** A change of one item: the notice to send now, or undefined when one went within the gap (it is held for later). */
  note(n: ItemsChanged, nowMs: number): ItemsChanged | undefined {
    const key = `${n.kind}:${n.id}`
    const last = this.#sent.get(key)
    if (this.#held.has(key) || (last !== undefined && nowMs - last < this.#gap)) { this.#held.set(key, n); return undefined }
    this.#sent.set(key, nowMs)
    return n
  }

  /** A change that may not go now (the relay is congested): held for the next `take`. */
  hold(n: ItemsChanged): void { this.#held.set(`${n.kind}:${n.id}`, n) }

  /** The held notices whose gap has passed, each once; the rest stay held. Forgets the items whose gap is over. */
  take(nowMs: number): ItemsChanged[] {
    const out: ItemsChanged[] = []
    for (const [key, n] of this.#held) {
      const last = this.#sent.get(key)
      if (last !== undefined && nowMs - last < this.#gap) continue
      this.#held.delete(key)
      this.#sent.set(key, nowMs)
      out.push(n)
    }
    for (const [key, at] of this.#sent) if (nowMs - at >= this.#gap && !this.#held.has(key)) this.#sent.delete(key)
    return out
  }

  /** How many items it remembers (a test reads it). */
  get size(): number { return this.#sent.size + this.#held.size }
}
