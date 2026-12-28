// The desktop notification of a speech addressed to the person (channels): pure rules only. Which speech is "for her", when it
// may pop up (window out of focus or the channel's pane out of sight), the per-channel level kept in this window's localStorage
// (the style of draft-store.ts) and the coalescing (at most one notification per channel per COALESCE_MS). The wiring to the
// daemon's events, the Notification and the clock is notify.ts.
import type { Line } from '../rules.ts'

export const NOTIFY_LEVELS = ['all', 'mine', 'off'] as const
export type NotifyLevel = (typeof NOTIFY_LEVELS)[number]
export const DEFAULT_NOTIFY_LEVEL: NotifyLevel = 'mine'
export const NOTIFY_LABEL: Record<NotifyLevel, string> = { all: 'Notificar: tudo', mine: 'Notificar: só o que é para mim', off: 'Notificar: nada' }

/** At most one notification per channel in this window of time; what comes meanwhile rides on the next one. */
export const COALESCE_MS = 10_000
const SNIPPET_MAX = 140
const PREFIX = 'tether.channels.notify.'

/** The storage key of a channel's level (one per channel, in this window only). */
export const notifyKey = (channelId: string): string => `${PREFIX}${channelId}`

/** What was stored, or the default for anything that is not one of the levels. */
export function parseNotifyLevel(raw: unknown): NotifyLevel {
  return (NOTIFY_LEVELS as readonly unknown[]).includes(raw) ? raw as NotifyLevel : DEFAULT_NOTIFY_LEVEL
}

export interface NotifyStorage { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

export function readNotifyLevel(storage: NotifyStorage | undefined, channelId: string): NotifyLevel {
  try { return parseNotifyLevel(storage?.getItem(notifyKey(channelId))) } catch { return DEFAULT_NOTIFY_LEVEL }
}

/** The default is not stored (the key goes), so a changed default never finds a stale choice. */
export function writeNotifyLevel(storage: NotifyStorage | undefined, channelId: string, level: NotifyLevel): void {
  try {
    if (level === DEFAULT_NOTIFY_LEVEL) storage?.removeItem(notifyKey(channelId))
    else storage?.setItem(notifyKey(channelId), level)
  } catch { /* storage unavailable: the choice lasts until the window closes only if the caller keeps it */ }
}

const norm = (s: string): string => s.trim().toLowerCase()

/** A speech from someone else: a message or a poll, never her own, the moderator's, or a notice/reaction/vote. */
export function isSpeechOfOthers(line: Pick<Line, 'kind' | 'from'>): boolean {
  if (line.kind !== 'message' && line.kind !== 'poll') return false
  return line.from.seat !== 'user' && line.from.role !== 'moderator'
}

/** Whether the speech is addressed to her: her name in `to`, or the poll calls her to vote. */
export function isForPerson(line: Pick<Line, 'kind' | 'from' | 'to' | 'poll'>, moderator: string): boolean {
  if (!isSpeechOfOthers(line)) return false
  const me = norm(moderator)
  return (line.to ?? []).some(n => norm(n) === me) || (line.poll?.to ?? []).some(p => norm(p.name) === me)
}

export interface NotifyContext {
  level: NotifyLevel
  /** The speech is for her (a line to her, a poll that calls her, a ❓ on her speech). */
  forPerson: boolean
  /** The speech is from someone else (not hers, not a notice). */
  fromOthers: boolean
  windowFocused: boolean
  /** The channel's pane is in front, in view. */
  paneShown: boolean
}

/** Why a speech does not pop up (for the log), or undefined when it does. */
export function notifyRefusal(c: NotifyContext): string | undefined {
  if (!c.fromOthers) return 'not a speech of someone else'
  if (c.level === 'off') return 'channel level is off'
  if (c.windowFocused && c.paneShown) return 'window focused and the channel pane in front'
  if (c.level !== 'all' && !c.forPerson) return 'level "mine" and the speech is not addressed to her'
  return undefined
}

/** Whether a speech pops up: she is not already looking at that channel, and the channel's level lets it through. */
export function shouldNotify(c: NotifyContext): boolean {
  return notifyRefusal(c) === undefined
}

export interface Hit { channelId: string; who: string; seq: number; snippet: string }
export interface Toast { channelId: string; title: string; body: string; seq: number; count: number }

const clip = (s: string): string => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > SNIPPET_MAX ? `${t.slice(0, SNIPPET_MAX - 1)}…` : t }

/** The words of a toast for the hits of one channel (the oldest leads; the click goes to its speech). */
export function toastOf(name: string, hits: readonly Hit[]): Toast {
  const first = hits[0]!
  const rest = hits.length - 1
  const title = rest > 0 ? `${first.who} e mais ${rest} em #${name}` : `${first.who} em #${name}`
  return { channelId: first.channelId, title, body: clip(hits[hits.length - 1]!.snippet), seq: first.seq, count: hits.length }
}

export interface Coalescer {
  /** A hit: the toast to show now (the channel has been quiet for COALESCE_MS), or undefined (it rides on the next one). */
  offer(hit: Hit, now: number): Toast | undefined
  /** The toasts whose window has passed, one per channel with something waiting. */
  due(now: number): Toast[]
  /** Milliseconds until something waiting is due; undefined when nothing waits (then no timer is needed). */
  nextIn(now: number): number | undefined
  forget(channelId: string): void
}

export function createCoalescer(nameOf: (channelId: string) => string): Coalescer {
  const shown = new Map<string, number>()
  const waiting = new Map<string, Hit[]>()
  const open = (id: string, now: number): boolean => { const at = shown.get(id); return at === undefined || now - at >= COALESCE_MS }
  return {
    offer(hit, now) {
      const q = waiting.get(hit.channelId)
      if (!q && open(hit.channelId, now)) { shown.set(hit.channelId, now); return toastOf(nameOf(hit.channelId), [hit]) }
      if (q) q.push(hit); else waiting.set(hit.channelId, [hit])
      return undefined
    },
    due(now) {
      const out: Toast[] = []
      for (const [id, hits] of [...waiting]) {
        if (!open(id, now)) continue
        waiting.delete(id)
        shown.set(id, now)
        out.push(toastOf(nameOf(id), hits))
      }
      // A channel quiet for a whole window needs no memory.
      for (const [id, at] of [...shown]) if (now - at >= COALESCE_MS && !waiting.has(id)) shown.delete(id)
      return out
    },
    nextIn(now) {
      let min: number | undefined
      for (const id of waiting.keys()) {
        const left = Math.max(0, (shown.get(id) ?? now) + COALESCE_MS - now)
        if (min === undefined || left < min) min = left
      }
      return min
    },
    forget(channelId) { shown.delete(channelId); waiting.delete(channelId) },
  }
}

/** Where a click on a channel's notification goes: a channel with a tab brings the tab forward; one without opens in the quick view (no tab is made). */
export function noticeOpening(hasTab: boolean): 'tab' | 'peek' {
  return hasTab ? 'tab' : 'peek'
}

export interface NoticeOpener {
  /** Whether the channel has a tab (any desk). */
  hasTab(channelId: string): boolean
  /** Shows the speech in the quick view; false when it could not (unknown channel, no card). */
  peekSpeech(channelId: string, seq: number): boolean
  /** Brings the tab forward on the speech (opens one when none: the fallback). */
  openSpeech(channelId: string, seq: number): boolean
}

/** The click on a channel's notification: tab when it has one, else the quick view; a quick view that cannot open falls back to the tab. */
export function openNotice(o: NoticeOpener, channelId: string, seq: number): boolean {
  if (noticeOpening(o.hasTab(channelId)) === 'peek' && o.peekSpeech(channelId, seq)) return true
  return o.openSpeech(channelId, seq)
}
