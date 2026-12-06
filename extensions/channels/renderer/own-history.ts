// The person's own sent speeches of one channel, walked with ↑/↓ in the speaking box (shell-like). Pure rules only: the small ring kept
// in the window's localStorage (cap 50, per channel) and the walker. The ring is the source (not the loaded timeline) because the
// timeline is paged and may not hold the person's lines; it is filled when a speech is sent.

/** How many sent speeches a channel's ring keeps. */
export const HISTORY_CAP = 50
/** The most text one remembered speech keeps. */
export const HISTORY_MAX_TEXT = 20000

const PREFIX = 'tether.channels.sent.'

/** The storage key of a channel's ring. */
export const historyKey = (channelId: string): string => `${PREFIX}${channelId}`

/** Reads the stored ring (oldest first); anything malformed is an empty ring. */
export function parseHistory(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string' || raw === '') return []
  let v: unknown
  try { v = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(v)) return []
  return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.slice(0, HISTORY_MAX_TEXT)).slice(-HISTORY_CAP)
}

/** The ring after a speech was sent: blank text changes nothing, a repeat of the newest is not added, the oldest fall off the cap. */
export function pushHistory(ring: readonly string[], text: string): string[] {
  const t = text.trim() === '' ? '' : text.slice(0, HISTORY_MAX_TEXT)
  if (t === '' || ring[ring.length - 1] === t) return [...ring]
  return [...ring, t].slice(-HISTORY_CAP)
}

export interface HistoryStorage { getItem(k: string): string | null; setItem(k: string, v: string): void }

/** Reads a channel's ring from storage; a storage that fails is an empty ring. */
export function readHistory(storage: HistoryStorage | undefined, channelId: string): string[] {
  try { return parseHistory(storage?.getItem(historyKey(channelId))) } catch { return [] }
}

/** Remembers a sent speech in the channel's ring; a storage that fails only means it is not remembered. */
export function rememberSent(storage: HistoryStorage | undefined, channelId: string, text: string): void {
  try { storage?.setItem(historyKey(channelId), JSON.stringify(pushHistory(readHistory(storage, channelId), text))) } catch { /* storage unavailable or full */ }
}

/** Whether the caret sits on the first line of the text (no selection, no line break before it). */
export const caretOnFirstLine = (text: string, start: number, end: number): boolean => start === end && !text.slice(0, start).includes('\n')
/** Whether the caret sits on the last line of the text (no selection, no line break after it). */
export const caretOnLastLine = (text: string, start: number, end: number): boolean => start === end && !text.slice(end).includes('\n')

export interface HistoryWalker {
  /** Whether a walk is going on (a recalled speech is in the field). */
  readonly walking: boolean
  /** ↑: the previous own speech to put in the field, or undefined when the key is not the walker's (not at the first line, nothing sent) or it is at the oldest. */
  up(entries: readonly string[], current: string, caretStart: number, caretEnd: number): string | undefined
  /** ↓: the next newer speech, or the text the field held before the walk past the newest; undefined when no walk goes on or the caret is not on the last line. */
  down(current: string, caretStart: number, caretEnd: number): string | undefined
  /** The field's text changed by the person's hand: when it is no longer the recalled speech, the walk ends (it is a draft now). */
  edited(current: string): void
  /** Ends the walk (a send, a restored draft). */
  reset(): void
}

export function createHistoryWalker(): HistoryWalker {
  let list: readonly string[] = []
  let at = -1
  let stash = ''
  let walking = false
  let shown = ''
  const show = (i: number): string => { at = i; shown = list[i] as string; return shown }
  return {
    get walking() { return walking },
    up(entries, current, start, end) {
      if (walking) {
        if (!caretOnFirstLine(current, start, end)) return undefined
        return at > 0 ? show(at - 1) : undefined
      }
      if (entries.length === 0) return undefined
      if (current !== '' && !caretOnFirstLine(current, start, end)) return undefined
      list = entries
      stash = current
      walking = true
      return show(list.length - 1)
    },
    down(current, start, end) {
      if (!walking || !caretOnLastLine(current, start, end)) return undefined
      if (at < list.length - 1) return show(at + 1)
      walking = false
      at = -1
      return stash
    },
    edited(current) { if (walking && current !== shown) { walking = false; at = -1 } },
    reset() { walking = false; at = -1; list = [] },
  }
}
