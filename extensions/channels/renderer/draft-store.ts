// The draft of a channel's speaking box (what is typed and the speech it answers), kept in the window's localStorage so it survives a
// restart. Pure rules only: the key, what is worth keeping, the validated read and the debounced saver. Files on the speech are not
// kept, and the draft never leaves this window (no daemon, no agent).
import { isOutsideQuote, type OutsideQuote, type ReplyDraft } from './speech-refs.ts'

/** What the box keeps: the text, and the speech it answers or the outside quote it carries, when any. */
export interface BoxDraft { text: string; reply?: ReplyDraft; quote?: OutsideQuote }

/** The most text a draft keeps (a runaway paste does not fill the storage). */
export const DRAFT_MAX_TEXT = 20000
/** How long after the last change the draft is written. */
export const DRAFT_DELAY_MS = 400

const PREFIX = 'tether.channels.draft.'

/** The storage key of a channel's draft (one per channel). */
export const draftKey = (channelId: string): string => `${PREFIX}${channelId}`

/** Whether the draft holds nothing worth keeping: no text beyond blanks, no speech answered and no quote. */
export const draftIsEmpty = (d: BoxDraft): boolean => d.text.trim() === '' && d.reply === undefined && d.quote === undefined

/** The text to store, or undefined when the stored draft must be cleared. */
export function serializeDraft(d: BoxDraft): string | undefined {
  if (draftIsEmpty(d)) return undefined
  const out: BoxDraft = { text: d.text.slice(0, DRAFT_MAX_TEXT) }
  if (d.reply) out.reply = { seq: d.reply.seq, who: d.reply.who, snippet: d.reply.snippet }
  if (d.quote) out.quote = { label: d.quote.label, link: d.quote.link, text: d.quote.text }
  return JSON.stringify(out)
}

/** Reads what was stored; anything that is not a well-formed draft (or is empty) is no draft. */
export function parseDraft(raw: string | null | undefined): BoxDraft | undefined {
  if (typeof raw !== 'string' || raw === '') return undefined
  let v: unknown
  try { v = JSON.parse(raw) } catch { return undefined }
  if (typeof v !== 'object' || v === null) return undefined
  const o = v as Record<string, unknown>
  if (typeof o.text !== 'string') return undefined
  const draft: BoxDraft = { text: o.text.slice(0, DRAFT_MAX_TEXT) }
  const r = o.reply
  if (r !== undefined && r !== null) {
    if (typeof r !== 'object') return undefined
    const x = r as Record<string, unknown>
    if (typeof x.seq !== 'number' || !Number.isInteger(x.seq) || x.seq < 0 || typeof x.who !== 'string' || typeof x.snippet !== 'string') return undefined
    draft.reply = { seq: x.seq, who: x.who, snippet: x.snippet }
  }
  // A quote that is not well formed is dropped alone: the text and the answer are still the person's.
  if (isOutsideQuote(o.quote)) draft.quote = { label: o.quote.label, link: o.quote.link, text: o.quote.text }
  return draftIsEmpty(draft) ? undefined : draft
}

export interface DraftStorage { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

export interface DraftSaver {
  /** The draft changed: it is written after the quiet delay (the latest wins). */
  schedule(): void
  /** Writes now what is pending (pane dispose, window closing); nothing when nothing is pending. */
  flush(): void
  /** Drops what is pending without writing (the pane that owned it is gone for good). */
  cancel(): void
}

/**
 * Debounced writer of one channel's draft. `read` gives the box's draft when the write happens; `storage` is read per call so a
 * storage that fails is only a draft that is not kept. Timers are injectable for tests.
 */
export function createDraftSaver(opts: {
  key(): string
  read(): BoxDraft
  storage(): DraftStorage | undefined
  delay?: number
  setTimer?(fn: () => void, ms: number): unknown
  clearTimer?(t: unknown): void
}): DraftSaver {
  const set = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clear = opts.clearTimer ?? (t => clearTimeout(t as ReturnType<typeof setTimeout>))
  let timer: unknown
  let pending = false
  const write = (): void => {
    pending = false
    timer = undefined
    try {
      const s = opts.storage()
      if (!s) return
      const text = serializeDraft(opts.read())
      if (text === undefined) s.removeItem(opts.key())
      else s.setItem(opts.key(), text)
    } catch { /* storage unavailable or full: the draft is only not kept */ }
  }
  return {
    schedule() {
      pending = true
      if (timer !== undefined) clear(timer)
      timer = set(write, opts.delay ?? DRAFT_DELAY_MS)
    },
    flush() {
      if (!pending) return
      if (timer !== undefined) clear(timer)
      write()
    },
    cancel() {
      if (timer !== undefined) clear(timer)
      timer = undefined
      pending = false
    },
  }
}

/** One live view of a channel's box, as the registry sees it. */
export interface DraftView {
  /** What the view's box holds now. */
  read(): BoxDraft
  /** Puts a draft the view did not type into its box (another view of the channel changed it). */
  paint(d: BoxDraft): void
  /** Whether the view's box has the keyboard: a focused box is never repainted under the person's hands. */
  focused(): boolean
}

/** A view's seat in the registry. */
export interface DraftSeat {
  /** What the channel's draft is as the view joins: the shared one when another view holds it, else the stored one. */
  readonly initial: BoxDraft | undefined
  /** The view's box changed: it becomes the shared draft, the unfocused views repaint and the one saver is scheduled. */
  changed(): void
  /** Writes now what is pending (the shared saver, so any view may ask). */
  flush(): void
  /**
   * The view's box holds the channel's draft and it survives the view: another live view of the channel holds it, or the storage
   * has it (what is pending is written first). Read at a leave gesture, not per keystroke.
   */
  kept(): boolean
  /** The view is gone: the draft is written; the last view out frees the channel's entry. Idempotent. */
  leave(): void
}

export interface DraftRegistry {
  /** Joins `view` to the channel's single draft. */
  join(channelId: string, view: DraftView): DraftSeat
  /** How many channels hold an entry (the tests; zero when no view is live). */
  size(): number
}

/**
 * One in-memory draft per channel id, shared by every live view of it (a tab, an embedded channel): one saver per channel, the
 * same storage key and format as a channel open in one view only. Timers are injectable for tests.
 */
export function createDraftRegistry(opts: {
  storage(): DraftStorage | undefined
  delay?: number
  setTimer?(fn: () => void, ms: number): unknown
  clearTimer?(t: unknown): void
}): DraftRegistry {
  interface Entry { draft: BoxDraft; views: Set<DraftView>; saver: DraftSaver }
  const entries = new Map<string, Entry>()
  return {
    size: () => entries.size,
    join(channelId, view) {
      let e = entries.get(channelId)
      if (!e) {
        let kept: BoxDraft | undefined
        try { kept = parseDraft(opts.storage()?.getItem(draftKey(channelId))) } catch { /* no storage: no draft to put back */ }
        const entry: Entry = { draft: kept ?? { text: '' }, views: new Set(), saver: undefined as unknown as DraftSaver }
        entry.saver = createDraftSaver({
          key: () => draftKey(channelId), read: () => entry.draft, storage: opts.storage,
          ...(opts.delay !== undefined ? { delay: opts.delay } : {}),
          ...(opts.setTimer ? { setTimer: opts.setTimer } : {}), ...(opts.clearTimer ? { clearTimer: opts.clearTimer } : {}),
        })
        entries.set(channelId, entry)
        e = entry
      }
      const entry = e
      const initial = draftIsEmpty(entry.draft) ? undefined : entry.draft
      entry.views.add(view)
      let left = false
      return {
        initial,
        changed() {
          if (left) return
          entry.draft = view.read()
          for (const v of entry.views) if (v !== view && !v.focused()) v.paint(entry.draft)
          entry.saver.schedule()
        },
        flush() { entry.saver.flush() },
        kept() {
          if (left) return false
          const mine = serializeDraft(view.read())
          if (mine !== serializeDraft(entry.draft)) return false
          if (mine === undefined) return true
          for (const v of entry.views) if (v !== view) return true
          entry.saver.flush()
          try { return opts.storage()?.getItem(draftKey(channelId)) === mine } catch { return false }
        },
        leave() {
          if (left) return
          left = true
          entry.views.delete(view)
          entry.saver.flush()
          if (entry.views.size === 0 && entries.get(channelId) === entry) entries.delete(channelId)
        },
      }
    },
  }
}
