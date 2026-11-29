// When the installed shell offers a new version and when the page reloads onto it, pure (no DOM, no worker globals, so a test
// runs it). The worker never takes over by itself (sw.ts has no skipWaiting at install): a version that waited used to be
// invisible. Now the page says so, and only a tap of the person starts the swap: the page asks the waiting worker to take
// over and reloads ONCE when the browser reports the new controller. It never reloads by itself, and never while the person
// types.

/** The one message the page sends to a waiting worker; the worker answers to nothing else. */
export const SKIP_WAITING = 'tether:skip-waiting'

/** The worker side: is this message the request to take over? (exact shape; anything else is ignored) */
export function isSkipWaiting(data: unknown): boolean {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return false
  const d = data as Record<string, unknown>
  return Object.keys(d).length === 1 && d.type === SKIP_WAITING
}

/** The worker side: only a window of the app's own scope may ask (a page of another scope or origin is not ours). */
export function mayAskUpdate(clientUrl: unknown, scope: string): boolean {
  return typeof clientUrl === 'string' && clientUrl.startsWith(scope)
}

/**
 * Whether the page offers "Há uma versão nova". A worker waiting counts as an update only when the page already has a
 * controller: with none, this is the first install, and the worker that finishes installing is the first version, not a new one.
 */
export function offerUpdate(s: { waiting: boolean; controlled: boolean }): boolean {
  return s.waiting && s.controlled
}

/** The state of the swap, as the page keeps it. */
export interface Swap {
  /** The page had a controller when it loaded: only then is a controller change an update (the first claim is not). */
  wasControlled: boolean
  /** The person tapped "Recarregar". */
  asked: boolean
  /** The page already reloaded for this swap (it reloads once). */
  reloaded: boolean
}

/**
 * What the page does when the browser reports a new controller: 'reload' now; 'wait' (the person is typing: the page asks
 * again when the field loses the keyboard); 'ignore' (the person did not ask, the first claim, or it already reloaded).
 */
export function onControllerChange(s: Swap, typing: boolean): 'reload' | 'wait' | 'ignore' {
  if (!s.wasControlled || !s.asked || s.reloaded) return 'ignore'
  return typing ? 'wait' : 'reload'
}

/** Whether an element holds the keyboard for text (a field, or an editable region). */
export function isTyping(e: { tagName?: string; isContentEditable?: boolean; type?: string } | null | undefined): boolean {
  if (!e) return false
  if (e.isContentEditable === true) return true
  const tag = (e.tagName ?? '').toUpperCase()
  if (tag === 'TEXTAREA') return true
  if (tag !== 'INPUT') return false
  return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes((e.type ?? 'text').toLowerCase())
}

/** The browser rereads sw.js on a visit; a page left open for days asks too, when it comes back to the screen, at most this often. */
export const UPDATE_CHECK_MS = 30 * 60_000

/** Whether a page that just became visible asks the browser for a new sw.js. */
export function updateCheckDue(lastMs: number | undefined, nowMs: number): boolean {
  return lastMs === undefined || nowMs < lastMs || nowMs - lastMs >= UPDATE_CHECK_MS
}
