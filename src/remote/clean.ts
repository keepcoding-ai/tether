// How a value of the house becomes one that may leave it: ids, times, one line of hostile text, and a label without the machine's
// paths. Shared by every projection (./projection.ts and the families of ./afar/). Pure: no node:*, no DOM.
import { sanitizeDeclaredName } from './content.ts'

export const ID_RE = /^[\w.:-]{1,64}$/
export const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
export const TEXT_MAX = 512

const BODY_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
/** Bidi marks, embeddings, overrides and isolates, and the zero-width characters (RR3 gate O-3, Trojan Source). */
const FORMAT_RE = /[؜​‌‎‏‪-‮⁠-⁤⁦-⁩﻿]/g
/** A zero-width joiner that does not join two emoji: an emoji sequence (👩‍💻) keeps its joiner, a word loses it. */
const LONE_ZWJ_RE = /(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}️])‍|‍(?!\p{Extended_Pictographic})/gu
/** Text of many lines (a line's body, an emoji): no controls but the line breaks, no bidi, no zero-width but an emoji's joiner. */
export const multiline = (s: string): string => s.replace(BODY_CTRL_RE, '').replace(FORMAT_RE, '').replace(LONE_ZWJ_RE, '')

export const name64 = (v: unknown): string => (typeof v === 'string' ? sanitizeDeclaredName(v).slice(0, 64) : '')
export const text = (v: unknown, max = TEXT_MAX): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined)
export const int = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined
export const iso = (v: unknown): string | undefined => (typeof v === 'string' && ISO_RE.test(v) ? v : undefined)

/** Copies the optional fields that are present, so absent stays absent in the JSON. */
export function opt<T extends object>(out: T, extra: { [K in keyof T]?: T[K] | undefined }): T {
  for (const k of Object.keys(extra) as (keyof T)[]) if (extra[k] !== undefined) out[k] = extra[k] as T[keyof T]
  return out
}

export const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
export const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])
export const oneOf = <T extends string>(v: unknown, set: readonly T[]): T | undefined => ((set as readonly unknown[]).includes(v) ? (v as T) : undefined)

// ---- who somebody of a room is: its seat (the internal address) and its identity (what is shown)

/** Who spoke or voted: the person, the tether, or an agent's id. */
export const whoOf = (v: unknown): string => (v === 'user' || v === 'tether' ? v : typeof v === 'string' && ID_RE.test(v) ? v : '')

/** Characters of the id of a user (extensions and beings declare at most this). */
export const USER_ID_MAX = 80
export const USER_TYPES = ['human', 'soul', 'agent'] as const
/** Who somebody of a room is, by its identity: both, or none (a tetherd that does not say it). */
export interface UserRef { type: (typeof USER_TYPES)[number]; userId: string }
export function userRef(type: unknown, id: unknown): Partial<UserRef> {
  const t = oneOf(type, USER_TYPES)
  const userId = typeof id === 'string' ? sanitizeDeclaredName(id).slice(0, USER_ID_MAX) : ''
  return t && userId ? { type: t, userId } : {}
}
/** What the house declares an owner or a being to be; nothing when it says nothing or something else (the screen then has its own rule). */
export function declaredType(v: unknown): { type?: UserRef['type'] } {
  const type = oneOf(v, USER_TYPES)
  return type ? { type } : {}
}

const PERSON_STATES = ['out', 'muted', 'removed'] as const
export interface RemotePersonState { state: (typeof PERSON_STATES)[number]; by?: string }
/** Where the person stands in a channel, cleaned: a known state and who did it; else nothing (a member with her voice). */
export function personState(v: unknown): RemotePersonState | undefined {
  const her = rec(v)
  const state = oneOf(her.state, PERSON_STATES)
  const by = whoOf(her.by)
  return state ? { state, ...(by ? { by } : {}) } : undefined
}

// ---- the machine's paths in a label (RR3 gate B-4)
// A pane's title is often its session's folder, a browser tab's a `file:` address: the user's home (with the login) is
// `~`, a `file:` address its last segment. Without the person's home, any shape of a home folder counts as one: a
// drive's `Users\<login>` (any slash, any case) and a `/Users/<login>` or `/home/<login>` that begins a path. Losing a
// label's word next to a path is the price; the login never goes.
const FILE_URL_RE = /\bfile:\/\/[^\s"'<>]*/gi
const WIN_HOME_RE = /\b[A-Za-z]:[\\/]+users[\\/]+[^\\/]+/gi
// The drive reached from a POSIX shell: Git Bash/MSYS `/c/Users/<login>`, WSL `/mnt/c/Users/<login>`; macOS ignores case.
const POSIX_HOME_RE = /(^|[\s"'(=:,;[])(?:\/mnt)?(?:\/[a-z])?\/(?:users|home)\/[^/]+/gi
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** `home` (when known) and every shape of a home folder in `s` become `~`. */
function homesOut(s: string, home: string | undefined): string {
  let out = s
  const h = home?.trim().replace(/[\\/]+$/, '')
  if (h && h.length > 1) {
    const parts = h.split(/[\\/]+/)
    out = out.replace(new RegExp(parts.map(escapeRe).join('[\\\\/]+'), 'gi'), '~')
    // The same folder as a POSIX shell names it: `C:\Users\x` is also `/c/Users/x` and `/mnt/c/Users/x`.
    const drive = /^([A-Za-z]):$/.exec(parts[0]!)
    if (drive && parts.length > 1) {
      const rest = parts.slice(1).map(escapeRe).join('/+')
      out = out.replace(new RegExp(`(^|[\\s"'(=:,;[])(?:/mnt)?/${drive[1]}/+${rest}`, 'gi'), '$1~')
    }
  }
  return out.replace(WIN_HOME_RE, '~').replace(POSIX_HOME_RE, '$1~')
}

/** A label of the house without the machine's paths: `file:` addresses reduced to `~/…/<last segment>`, homes to `~`. */
export function pathsOut(s: string, home?: string): string {
  const files = s.replace(FILE_URL_RE, (u) => {
    let path = u.replace(/^file:\/\//i, '').replace(/[?#].*$/, '')
    try { path = decodeURIComponent(path) } catch { /* kept as it came */ }
    const segs = homesOut(path, home).split(/[\\/]+/).filter(Boolean)
    const last = segs[segs.length - 1]
    return !last || last === '~' || segs.length === 1 ? '~' : `~/…/${last}`
  })
  return homesOut(files, home)
}

/** A text of many lines that is only shown: the same, a line at a time (a path never takes the next line with it). */
export const shownText = (s: string, home?: string): string => s.split('\n').map((l) => pathsOut(l, home)).join('\n')

/** A title or a name of the tree: one line of hostile text, without the machine's paths, capped. */
export const label = (v: unknown, max: number, home: string | undefined): string =>
  typeof v === 'string' ? pathsOut(sanitizeDeclaredName(v), home).slice(0, max) : ''

// ---- no path at all (afar): a label of a screen that is away from the machine names a file or a folder, never where it is

/** A text that is nothing but a path: a drive's, a share's, the home's, or a POSIX one of two levels or more. */
const WHOLE_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/[^/\s]+\/)[^<>|"*?]*$/
/** A path inside a text, up to a space: a drive's, the home's, a POSIX one of two levels or more, or any word with a backslash. */
const PATH_IN_TEXT_RE = /(?:\b[A-Za-z]:[\\/]|~[\\/])[^\s"'<>|]*|(?<=^|[\s"'(=:,;[])\/[^\s/"'<>|]+\/[^\s"'<>|]*|[^\s"'<>|\\]*\\[^\s"'<>|]*/g

/** The last name of a path ('' for a bare root). */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter((p) => p !== '' && p !== '~' && !/^[A-Za-z]:$/.test(p))
  return parts[parts.length - 1] ?? ''
}

/**
 * One line of hostile text with no path in it: a text that is a path becomes its last name, and so does each path written
 * inside a text. What is lost is where the thing is, never what it is called.
 */
export function said(v: unknown, max: number, home: string | undefined): string {
  if (typeof v !== 'string') return ''
  const s = pathsOut(sanitizeDeclaredName(v), home)
  const out = WHOLE_PATH_RE.test(s) ? baseName(s) : s.replace(PATH_IN_TEXT_RE, (p) => baseName(p)).replace(/ +/g, ' ').trim()
  return out.slice(0, max)
}

/** A folder as a screen afar may know it: its name alone. */
export const folderLabel = (v: unknown, home: string | undefined): string => (typeof v === 'string' ? said(baseName(pathsOut(v, home)), 64, home) : '')
