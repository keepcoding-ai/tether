// What the portal may tell a device, message by message (plano §2 "Segredos", fio-spec 7.2 rule 6). Every body that leaves
// the portal in a RES or an EVT is built here, by the projector of its op or event: an ALLOW list that copies field by
// field from what the portal holds and never spreads an object of the pipe, so a field the pipe adds later (an env, the
// args, the text an agent asks) cannot reach a device. The table is total over the ops and the events (`satisfies` a
// mapped type): an op without a projector does not compile, and an op without a handler has a projector that cannot be
// called (its source is `never`), so it can only answer an error body.
//
// Processes go out with at most what `toEmbedProc` lets through (extensions/processes/embed.ts), and profiles likewise:
// the env by the NAMES of its variables only. The args of either do not go out at all: their mask (src/core/redact-args.ts)
// lives outside this pure module, and a device has no use for them yet. Text is hostile: names are sanitized and capped.
// Pure: no node:*, no DOM; the PWA imports the types of what it receives from here.
import { appActAnswer, APP_ACT_ERROR_CODES, type AppActAnswer } from './app-acts.ts'
import { ENV_MAX, PROC_NEW_ERROR_CODES } from './procs-new.ts'
import { CREATE_ERROR_CODES, createOptionsView, createSlotAnswer, type CreateOptions, type CreateSlotAnswer } from './create.ts'
import { b64url, utf8, type Bytes } from './bytes.ts'
import { IMAGE_TYPES, OTHER_TYPE } from './files.ts'
import { ISSUE_STAGES, NOTE_BASE_RE, NOTE_FILE_MAX, NOTE_PANE_RE, NOTE_PANE_TYPES } from './items.ts'
import { PRESENCE, type Presence } from './constants.ts'
import { sanitizeDeclaredName } from './content.ts'
import { DIRECT_ASK_RE } from './direct.ts'
import { knownScopes, type EvtName, type OpName, type ScopeFamily } from './scopes.ts'
import { noticeTag, PUSH_BODIES, PUSH_TITLE, type PushKind, type PushNotice } from './webpush.ts'
import { LAST_ANSWER_MAX_CHARS, PEEK_CLOSED_WHY, PEEK_SEQ_MAX, type PeekClosedWhy } from './peek.ts'

/** Poll ceilings of the wire; the core may not import an extension, so they mirror extensions/channels/rules.ts POLL_*. */
export const POLL_QUESTION_MAX = 2000
export const POLL_OPTION_MAX = 300
export const POLL_REASON_MAX = 1000

// ---- shapes a device receives ------------------------------------------------------------------------------------

export interface SessionInfo {
  house: string
  name: string
  deviceId: string
  ver: number
  presence: Presence
  scopes: ScopeFamily[]
}

export interface AdmitRenewed { ticket: string }

/**
 * The answer of `uv.challenge`: the counter of the one pending challenge of the session and, for an unlock or an
 * elevation, the 32 bytes to sign (base64url). For an act the device computes the challenge itself from the request it
 * is about to send (`assertionChallenge`), because the portal recomputes it from the request it receives.
 */
export interface UvChallenged { uvCtr: number; challenge?: string }

/** The presence of the device after `uv.assert`, `uv.register` or `session.lock`: the HS_DONE byte and the window end (Unix s, 0 = none). */
export interface PresenceState { presence: Presence; elevUntil: number }

export interface AttentionItem {
  /** The slot's id (only ids of the shape `^[\w.:-]{1,64}$` are shown). */
  id: string
  /** The slot's own name, else its kind. Sanitized, at most 64 characters. */
  name: string
  /** The kind of pane: `claude`, `soul`, `codex`, `shell`… */
  kind: string
  /** Since when it waits (ISO), as far as the portal knows. */
  since: string
}

export interface AttentionList { items: AttentionItem[]; more: number }

/** Who registered or started a process, as a device may see it: the kind and the panel's name, never the OS user or session. */
export interface RemoteAuthor { kind: string; name?: string; agent?: string }

/** A process as a device may see it: a subset of `toEmbedProc`'s, without env values and without args. */
export interface RemoteProc {
  name: string
  status: string
  run?: number
  pid?: number
  startedAt?: string
  startedBy?: RemoteAuthor
  exit?: { code?: number; at: string; cause: string }
  reason?: string
  attention?: boolean
  error?: string
  ports?: { port: number; listening: boolean }[]
  memoryMB?: number
  external?: boolean
  card: { command: string; cwd: string; ports: number[]; description?: string; registeredBy?: RemoteAuthor; createdAt: string }
  /** The names of the card's variables; their values never leave the machine. */
  envNames: string[]
  /** The uses declared on it (RR5 5.2): who, until when, what for. */
  uses?: RemoteUse[]
}

/** A declared use of a process, as the app's "in use" board shows it: who, until when, what for. */
export interface RemoteUse { by: RemoteAuthor; until: string; purpose: string }

/** A profile as a device may see it: no args, no per-extension options, the env by names only. */
export interface RemoteProfile {
  id: string
  name: string
  agent: string
  envNames: string[]
  cwd?: string
  shell?: { command: string }
  default?: boolean
}

/**
 * The refusals of a channel's write (step 4.2a), by the codes tetherd's rules use (src/remote/talk.ts TALK_REFUSALS gives
 * each its status), and the portal's own: `timeout` (tetherd did not answer in time: the act may or may not have happened;
 * the same actId later gets the real answer), `busy` (the writes in flight are at their ceiling: nothing was sent).
 */
export const TALK_ERROR_CODES = [
  'unknown-channel', 'unknown-line', 'unknown-poll', 'slow-down', 'bad-reaction', 'bad-option', 'too-long', 'closed', 'too-old',
  'not-a-message', 'poll-closed', 'not-called', 'vote-first', 'limit', 'nobody-called', 'timeout', 'busy',
  // The files of a speech (step 4.3): a secret's name, more files than a speech carries, the files of a speech that are not
  // whole at the portal, a copy into the channel's folder that failed.
  'secret-file', 'too-many', 'unknown-file', 'copy-failed',
  // Managing a channel (RR5, fio-spec 18; src/remote/talk.ts TALK_REFUSALS).
  'unknown-agent', 'name-taken', 'bad-name', 'exists', 'desk', 'not-closed', 'not-member',
  // The owner of the channel muted or removed the person.
  'muted', 'removed',
] as const
/**
 * The refusals of a management act (RR5 5.2), by tetherd's own error codes (src/daemon/protocol.ts ErrorCode): an id that
 * names nothing (`unknown-slot`, `unknown-proc`, status 0x06), and what tetherd refused to do and why, by its code alone
 * (src/remote/manage.ts ACT_REFUSALS gives each its status). Never tetherd's message: it carries agents' text and paths.
 */
/** The refusals of peeking at a terminal that no other family already names (`unknown-slot`, `too-many`, `slow-down`, `timeout` are shared). */
export const PEEK_ERROR_CODES = ['not-running', 'unknown-stream', 'out-of-order', 'read-only'] as const
const MANAGE_ERROR_CODES_LIST = [
  'unknown-slot', 'unknown-proc', 'proc-in-use', 'proc-running', 'proc-not-stopped', 'port-busy', 'proc-host', 'unconfirmed',
  'ronda-unavailable', 'session-missing', 'cwd-missing', 'already-open', 'spawn-failed', 'agent-unavailable',
] as const
export const MANAGE_ERROR_CODES = MANAGE_ERROR_CODES_LIST
/** The error codes a body may carry; nothing else of a failure goes out. `too-large`: a read whose body passes READ_BODY_MAX. */
/**
 * The refusals of the issues, boards and efforts from afar (src/remote/items.ts), by the extensions' own codes: what is not
 * there (status 0x06) and what the extension refused to do and why. Never the extension's message: it carries text and paths.
 */
export const ITEMS_NOT_FOUND_CODES = ['no-issue', 'no-item', 'no-board', 'no-effort', 'no-decision', 'no-pane', 'no-file'] as const
export const ITEMS_ERROR_CODES = [
  ...ITEMS_NOT_FOUND_CODES, 'bad-state', 'settled', 'already-answered', 'not-answered', 'decision-changed', 'bad-answer', 'empty-text', 'long-text', 'not-to',
  // A note from afar (extensions/note/daemon.ts): the file changed since the `base` the device read; the pane is no note nor
  // preview. A preview written to is `read-only` and a file over the ceiling `too-large`, codes of the list already.
  'conflict', 'wrong-type',
] as const
export const ERROR_CODES = [
  'unknown-op', 'bad-request', 'not-implemented', 'failed', 'refused', 'too-large',
  // The extension that answers the read is off at tetherd (no handler for its pair): the device says which gesture needs it.
  'extension-off', ...TALK_ERROR_CODES,
  // Issues, boards and efforts from afar (tether de bolso, item 5).
  ...ITEMS_ERROR_CODES,
  // Web Push (step 4.4): the subscription's endpoint is not of a push service the portal posts to (M-11).
  'push-service',
  ...MANAGE_ERROR_CODES_LIST,
  // The gestures the app does (RR5 5.1, src/remote/app-acts.ts APP_ACT_REFUSALS gives each its status).
  ...APP_ACT_ERROR_CODES,
  // "+ Novo" from afar (RR5 5.3, src/remote/create.ts).
  ...CREATE_ERROR_CODES,
  // "Novo processo" from afar (RR5 5.5, src/remote/procs-new.ts).
  ...PROC_NEW_ERROR_CODES,
  // Peeking at a terminal (RR6 6.2, fio-spec 19): the pane has no process to watch, the stream is not one of this session,
  // the keys came with a number that is not the next one.
  ...PEEK_ERROR_CODES,
  // A photo of a browser tab (RR6, fio-spec 21; src/remote/peek-browser.ts SHOT_CODES, the rest already named above): the tab
  // is not live on the machine, the photo of a chunk is gone, the person's own tab to a device without peek:browser:person.
  'not-shown', 'unknown-shot', 'no-scope',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

// ---- sources (what the portal holds; structural, so the pipe's types fit without being imported) -----------------

export interface SessionInfoSource {
  house: string
  name: string
  deviceId: string
  ver: number
  presence: number
  scopes: readonly unknown[]
}

/** The fields of a slot the attention projection reads; a SlotState of the pipe fits. */
export interface SlotSource { slotId: string; attention?: string; kind?: string; name?: string }

export interface AuthorSource { kind: string; name?: string; agent?: string }

/** The fields of a process the projection reads; a ProcState of the pipe fits. */
export interface ProcSource {
  name: string
  status: string
  run?: number
  pid?: number
  startedAt?: string
  startedBy?: AuthorSource
  exit?: { code?: number; at: string; cause: string }
  reason?: string
  attention?: boolean
  error?: string
  ports?: readonly { port: number; listening: boolean }[]
  memoryMB?: number
  external?: boolean
  uses?: readonly { by: AuthorSource; until: string; purpose: string }[]
  card: {
    command: string
    cwd: string
    env?: Readonly<Record<string, string>>
    ports: readonly number[]
    description?: string
    registeredBy?: AuthorSource
    createdAt: string
  }
}

/** The fields of a profile the projection reads; a Profile of the pipe fits. */
export interface ProfileSource {
  id: string
  name: string
  agent: string
  env?: Readonly<Record<string, string>>
  cwd?: string
  shell?: { command: string }
  default?: boolean
}

// ---- field rules ---------------------------------------------------------------------------------------------------

const ID_RE = /^[\w.:-]{1,64}$/
const KIND_RE = /^[a-z][a-z0-9-]{0,31}$/
const HEX32_RE = /^[0-9a-f]{32}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/
const B64URL_RE = /^[A-Za-z0-9_-]{1,4096}$/
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/
/** At most this many items in one attention list: the rest is counted, not sent. */
export const ATTENTION_MAX = 64
const TEXT_MAX = 512
const LIST_MAX = 64

const name64 = (v: unknown): string => (typeof v === 'string' ? sanitizeDeclaredName(v).slice(0, 64) : '')
const text = (v: unknown, max = TEXT_MAX): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined)
const int = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined
const iso = (v: unknown): string | undefined => (typeof v === 'string' && ISO_RE.test(v) ? v : undefined)
const presenceOf = (v: number): Presence =>
  v === PRESENCE.unlocked || v === PRESENCE.noCredential || v === PRESENCE.locked ? v : PRESENCE.locked
/** Only the names of the variables; a name with an odd shape is left out rather than sent. */
const envNames = (env: Readonly<Record<string, string>> | undefined): string[] =>
  env && typeof env === 'object' ? Object.keys(env).filter(k => ENV_NAME_RE.test(k)).slice(0, 256) : []

/** Copies the optional fields that are present, so absent stays absent in the JSON. */
function opt<T extends object>(out: T, extra: { [K in keyof T]?: T[K] | undefined }): T {
  for (const k of Object.keys(extra) as (keyof T)[]) if (extra[k] !== undefined) out[k] = extra[k] as T[keyof T]
  return out
}

// ---- projectors ----------------------------------------------------------------------------------------------------

export function sessionInfo(s: SessionInfoSource): SessionInfo {
  return {
    house: text(s.house, 64) ?? '',
    name: name64(s.name),
    deviceId: typeof s.deviceId === 'string' && HEX32_RE.test(s.deviceId) ? s.deviceId : '',
    ver: int(s.ver, 0, 255) ?? 0,
    presence: presenceOf(s.presence),
    scopes: knownScopes(Array.isArray(s.scopes) ? s.scopes : []),
  }
}

export function admitRenewed(s: AdmitRenewed): AdmitRenewed {
  return { ticket: typeof s.ticket === 'string' && B64URL_RE.test(s.ticket) ? s.ticket : '' }
}

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/

export function uvChallenged(s: UvChallenged): UvChallenged {
  return opt<UvChallenged>({ uvCtr: int(s.uvCtr, 0, 0xffffffff) ?? 0 }, { challenge: typeof s.challenge === 'string' && CHALLENGE_RE.test(s.challenge) ? s.challenge : undefined })
}

export function presenceState(s: { presence: number; elevUntil: number }): PresenceState {
  return { presence: presenceOf(s.presence), elevUntil: int(s.elevUntil) ?? 0 }
}

/** A slot waiting for the person, as an attention item; undefined for a slot that does not wait or has an odd id. */
export function attentionItem(slot: SlotSource, since: string): AttentionItem | undefined {
  if (slot.attention !== 'waiting' || typeof slot.slotId !== 'string' || !ID_RE.test(slot.slotId)) return undefined
  const kind = typeof slot.kind === 'string' && KIND_RE.test(slot.kind) ? slot.kind : 'agent'
  return { id: slot.slotId, name: name64(slot.name) || kind, kind, since: iso(since) ?? '' }
}

export function attentionList(s: AttentionList): AttentionList {
  const items: AttentionItem[] = []
  for (const i of Array.isArray(s.items) ? s.items : []) {
    if (items.length >= ATTENTION_MAX) break
    if (typeof i?.id !== 'string' || !ID_RE.test(i.id)) continue
    const kind = typeof i.kind === 'string' && KIND_RE.test(i.kind) ? i.kind : 'agent'
    items.push({ id: i.id, name: name64(i.name) || kind, kind, since: iso(i.since) ?? '' })
  }
  return { items, more: int(s.more) ?? 0 }
}

function author(a: AuthorSource | undefined): RemoteAuthor | undefined {
  if (!a || typeof a.kind !== 'string' || !KIND_RE.test(a.kind)) return undefined
  return opt<RemoteAuthor>({ kind: a.kind }, { name: name64(a.name) || undefined, agent: typeof a.agent === 'string' && KIND_RE.test(a.agent) ? a.agent : undefined })
}

export function remoteProc(p: ProcSource): RemoteProc {
  const c = p.card
  const card = opt<RemoteProc['card']>(
    {
      command: text(c?.command) ?? '',
      cwd: text(c?.cwd) ?? '',
      ports: (Array.isArray(c?.ports) ? c.ports : []).map(n => int(n, 1, 65_535)).filter((n): n is number => n !== undefined).slice(0, LIST_MAX),
      createdAt: iso(c?.createdAt) ?? '',
    },
    { description: text(c?.description), registeredBy: author(c?.registeredBy) },
  )
  const exit = p.exit && typeof p.exit === 'object'
    ? opt<NonNullable<RemoteProc['exit']>>({ at: iso(p.exit.at) ?? '', cause: text(p.exit.cause, 32) ?? '' }, { code: int(p.exit.code, -0x8000_0000, 0xffff_ffff) })
    : undefined
  const ports = Array.isArray(p.ports)
    ? p.ports.slice(0, LIST_MAX).flatMap(x => { const port = int(x?.port, 1, 65_535); return port === undefined ? [] : [{ port, listening: x.listening === true }] })
    : undefined
  return opt<RemoteProc>(
    { name: name64(p.name), status: text(p.status, 32) ?? '', card, envNames: envNames(c?.env) },
    {
      run: int(p.run), pid: int(p.pid), startedAt: iso(p.startedAt), startedBy: author(p.startedBy), exit, reason: text(p.reason),
      attention: p.attention === true ? true : undefined, error: text(p.error), ports,
      memoryMB: typeof p.memoryMB === 'number' && Number.isFinite(p.memoryMB) && p.memoryMB >= 0 ? p.memoryMB : undefined,
      external: p.external === true ? true : undefined,
      uses: Array.isArray(p.uses) ? remoteUses(p.uses) : undefined,
    },
  )
}

/** Uses of a process, each one line: who (an author), until when (ISO), what for (folded, at most 200 as tetherd keeps it). */
export function remoteUses(uses: readonly unknown[]): RemoteUse[] {
  return uses.slice(0, LIST_MAX).flatMap((u0): RemoteUse[] => {
    const u = (u0 && typeof u0 === 'object' ? u0 : {}) as { by?: AuthorSource; until?: unknown; purpose?: unknown }
    const by = author(u.by)
    const until = iso(u.until)
    return by && until ? [{ by, until, purpose: typeof u.purpose === 'string' ? sanitizeDeclaredName(u.purpose).slice(0, 200) : '' }] : []
  })
}

export function remoteProfile(p: ProfileSource): RemoteProfile {
  return opt<RemoteProfile>(
    { id: text(p.id, 64) ?? '', name: name64(p.name), agent: typeof p.agent === 'string' && KIND_RE.test(p.agent) ? p.agent : '', envNames: envNames(p.env) },
    {
      cwd: text(p.cwd),
      shell: p.shell && typeof p.shell.command === 'string' ? { command: text(p.shell.command) ?? '' } : undefined,
      default: p.default === true ? true : undefined,
    },
  )
}

// ---- the reads of an extension (step 3.4a): channels.marks, channels.page, regency.tree ---------------------------
// Their sources are the answers of tetherd's own requests (src/remoted/gate.ts EXT_READS), unknown JSON as far as the
// portal can tell: every projector below reads them defensively and copies field by field. A field the daemon adds later
// does not go. Hostile text: one-line fields are sanitized like a declared name, a line's body keeps its line breaks and
// loses the other controls, everything is capped.

/** The most bytes of any read's body (the record carries MAX_RECORD_CONTENT, 255 KiB; this leaves room). Over it: `too-large`. */
export const READ_BODY_MAX = 224 * 1024
/** Rows of channels.marks; the rest is counted in `more`. */
export const MARKS_MAX = 256
/** Bytes of one channels.marks' JSON, under READ_BODY_MAX: past it the rows that do not call the person go to `more` first. */
export const MARKS_BYTES_MAX = 192 * 1024
/** Lines of one channels.page (the default and the ceiling of `limit`). */
export const PAGE_LINES_MAX = 50
/** Bytes of one channels.page's JSON: over it, the oldest lines go and the cursor follows the oldest one kept. */
export const PAGE_BYTES_MAX = 128 * 1024
/** Characters of a line's body; longer, it is cut and says so (`cut`). */
export const LINE_BODY_MAX = 4000
/** Channel ids in one channels.changed; more, and the notice says `all`. */
export const CHANGED_IDS_MAX = 32
/** Member ids of one row of channels.marks; the rest is counted in the row's `membersMore`. */
export const MARK_MEMBERS_MAX = 32
/** Member ids of all the rows of one channels.marks together (its bytes stay well under READ_BODY_MAX); past it, rows count only. */
export const MARKS_MEMBER_IDS_MAX = 1024
/** Members of one channels.page; the rest is counted in `membersMore`. */
export const PAGE_MEMBERS_MAX = 64
/** What the members of one channels.page are doing: how many of them, and the characters of each (extensions/channels/daemon/doing.ts DOING_MAX). */
export const PAGE_DOING_MAX = 16
export const PAGE_DOING_TEXT_MAX = 120
/** Seal lines of one pane of the tree, and the characters of each (extensions/regency/publish-rules.ts keeps the same). */
export const SEAL_LINES_MAX = 3
export const SEAL_LINE_MAX = 160

const SIG_RE = /^[0-9a-f]{16}$/
const MIME_RE = /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/
const CTRL_RE = /[\p{Cc}\p{Cf}\s]/u
const BODY_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
/** Bidi marks, embeddings, overrides and isolates, and the zero-width characters (RR3 gate O-3, Trojan Source). */
const FORMAT_RE = /[؜​‌‎‏‪-‮⁠-⁤⁦-⁩﻿]/g
/** A zero-width joiner that does not join two emoji: an emoji sequence (👩‍💻) keeps its joiner, a word loses it. */
const LONE_ZWJ_RE = /(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}️])‍|‍(?!\p{Extended_Pictographic})/gu
/** Text of many lines (a line's body, an emoji): no controls but the line breaks, no bidi, no zero-width but an emoji's joiner. */
export const multiline = (s: string): string => s.replace(BODY_CTRL_RE, '').replace(FORMAT_RE, '').replace(LONE_ZWJ_RE, '')
const ROLES = ['owner', 'member', 'moderator', 'system'] as const
const LINE_EVENTS = ['create', 'join', 'leave', 'remove', 'mute', 'unmute', 'close', 'reopen', 'owner-ended', 'owner-changed', 'poll-close'] as const
const FIRST_WHY = ['to-you', 'reaction-asks', 'poll-owed'] as const
const POLL_BY = ['all-voted', 'timeout', 'author', 'channel-closed'] as const
const MISSING_WHY = ['no-answer', 'stopped', 'asleep', 'with-user', 'left'] as const

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])
const oneOf = <T extends string>(v: unknown, set: readonly T[]): T | undefined => ((set as readonly unknown[]).includes(v) ? (v as T) : undefined)
/** One line of hostile text (a name, a title): controls and format characters out, whitespace folded, capped. */
const line = (v: unknown, max: number): string => (typeof v === 'string' ? sanitizeDeclaredName(v).slice(0, max) : '')
/** An id of the tree or of a channel: as given, when it is a short string without controls or spaces; else ''. */
const idOf = (v: unknown, max = 128): string => (typeof v === 'string' && v.length <= max && !CTRL_RE.test(v) ? v : '')
/** Who spoke or voted: the person, the tether, or an agent's id. */
const whoOf = (v: unknown): string => (v === 'user' || v === 'tether' ? v : typeof v === 'string' && ID_RE.test(v) ? v : '')
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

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

/** A title or a name of the tree: one line of hostile text, without the machine's paths, capped. */
const label = (v: unknown, max: number, home: string | undefined): string =>
  typeof v === 'string' ? pathsOut(sanitizeDeclaredName(v), home).slice(0, max) : ''
const byteLength = (v: unknown): number => utf8(JSON.stringify(v)).length

// ---- channels.marks

export interface MarkRow {
  channel: string
  name: string
  unread: number
  toMe: number
  seen: number
  asks: number
  owed: number
  firstToMe?: number
  firstCall?: { why: (typeof FIRST_WHY)[number]; text: string }
  /** The ids of the agents in the channel now (never `user`: the person is in every one), at most MARK_MEMBERS_MAX. */
  members: string[]
  /** How many member ids were left out of `members` (the row's cap, or the answer's MARKS_MEMBER_IDS_MAX). */
  membersMore?: number
}
/** `moderator.name`: the person's name in the channels, the one the lines' `to` name her by. */
export interface ChannelsMarks { channels: MarkRow[]; more: number; moderator: { name: string } }

/** The `marks` answer of tetherd (extensions/channels/daemon/marks.ts RemoteMarks); a RemoteMarks fits. */
export interface MarkRowSource {
  channel: string; name: string; unread: number; toMe: number; seen: number; asks: number; owed: number
  firstToMe?: number; firstCall?: { why: string; text: string }; members?: readonly string[]
  /** `broadcast` on a broadcast (extensions/channels/daemon/marks.ts); read by the chats only. */
  kind?: string
}
export interface MarksSource { channels: readonly MarkRowSource[]; moderator?: { name: string } }

/** The agents' ids of a member list: an id of the shape of ID_RE, each once, the person left out. */
const memberIds = (v: unknown): string[] => [...new Set(arr(v, 4096).filter((id): id is string => typeof id === 'string' && id !== 'user' && ID_RE.test(id)))]

/** A row that calls the person (a call, a mention, a request or a poll owed): it is kept before the quiet ones when the answer is cut. */
const callsMe = (r0: unknown): boolean => {
  const r = rec(r0)
  return rec(r.firstCall).why !== undefined || (int(r.toMe) ?? 0) > 0 || (int(r.asks) ?? 0) > 0 || (int(r.owed) ?? 0) > 0
}

export function channelsMarks(s: MarksSource): ChannelsMarks {
  const rows: MarkRow[] = []
  const given = Array.isArray(rec(s).channels) ? (s.channels as readonly unknown[]) : []
  // Stable: the callers first, each group in tetherd's order, so the cut below is the same for the same answer.
  const all = [...given.filter(callsMe), ...given.filter((r) => !callsMe(r))]
  const moderator = { name: name64(rec(rec(s).moderator).name) }
  let room = MARKS_MEMBER_IDS_MAX
  let bytes = byteLength({ channels: [], more: all.length, moderator })
  for (const r0 of all) {
    if (rows.length >= MARKS_MAX) break
    const r = rec(r0)
    const channel = typeof r.channel === 'string' && ID_RE.test(r.channel) ? r.channel : ''
    if (!channel) continue
    const f = rec(r.firstCall)
    const why = oneOf(f.why, FIRST_WHY)
    const ids = memberIds(r.members)
    const members = ids.slice(0, Math.min(MARK_MEMBERS_MAX, room))
    const row = opt<MarkRow>(
      { channel, name: name64(r.name), unread: int(r.unread) ?? 0, toMe: int(r.toMe) ?? 0, seen: int(r.seen) ?? 0, asks: int(r.asks) ?? 0, owed: int(r.owed) ?? 0, members },
      { firstToMe: int(r.firstToMe, 1), firstCall: why ? { why, text: line(f.text, 240) } : undefined, membersMore: ids.length > members.length ? ids.length - members.length : undefined },
    )
    const size = byteLength(row) + 1
    if (bytes + size > MARKS_BYTES_MAX) break
    bytes += size
    room -= members.length
    rows.push(row)
  }
  return { channels: rows, more: Math.max(0, all.length - rows.length), moderator }
}

// ---- channels.page

export interface Person { id: string; name: string }
export interface PageFile { name: string; size: number; type: string }
export interface PagePoll { type: 'ok' | 'choice'; question: string; options: string[]; to: Person[]; closesAt: string }
export interface PageLine {
  seq: number
  at: string
  kind: 'message' | 'notice' | 'poll'
  /** `id`: the internal address of who spoke (the line's `seat`), what the screen compares and colours by; `userId`: who it is. */
  from: { id: string; name: string; role: (typeof ROLES)[number] } & Partial<UserRef>
  body: string
  cut?: true
  to?: string[]
  replyTo?: number
  event?: { type: (typeof LINE_EVENTS)[number]; who?: string; by?: string }
  poll?: PagePoll
  files?: PageFile[]
  /** The person said it from afar (a device of the remote): the screens label it "de longe". */
  afar?: true
}
export interface PageReactions { seq: number; tallies: { emoji: string; name?: string; by: Person[] }[] }
export interface PollOpen extends PagePoll { author: Person; votes: (Person & { option: number; reason?: string })[] }
export interface PollOutcome {
  poll: number
  by: (typeof POLL_BY)[number]
  closer?: Person
  away?: true
  tally: { option: number; text: string; voters: (Person & { reason?: string })[] }[]
  missing: (Person & { why: (typeof MISSING_WHY)[number] })[]
}
export interface PagePollState { seq: number; open?: PollOpen; result?: PollOutcome; closedAt?: string }
export interface ChannelPage {
  /**
   * `person`: where she stands there (extensions/channels/daemon/requests.ts PersonState); absent, a member with her voice.
   * Who owns it goes as in the tree (all of RemoteOwnership), or not at all (an older tetherd): the device does not know.
   */
  channel: { id: string; name: string; title: string; closed?: true; person?: RemotePersonState } & Partial<RemoteOwnership>
  lines: PageLine[]
  reactions: PageReactions[]
  polls: PagePollState[]
  last: number
  /** The cursor of the page before this one (`{ channel, before }`); absent at the start of the channel. */
  before?: number
  /** Who is in the channel now, in tetherd's order: at most PAGE_MEMBERS_MAX agents, and the person (`user`), who counts in neither. */
  members: PageMember[]
  /** How many agents were left out of `members`. */
  membersMore?: number
  /** The person's name in the channels: a line whose `to` holds it is for her. */
  moderator: { name: string }
  /** Who says it is at something now, and what (never a line): on the newest page only, empty when nobody is; absent, an older tetherd. */
  doing?: PageDoing[]
}
export interface PageDoing { member: string; name: string; text: string }
export interface PageMember extends Partial<UserRef> { id: string; name: string; muted?: true }
/** Who somebody of a room is, by its identity: both, or none (a tetherd that does not say it). */
export interface UserRef { type: (typeof USER_TYPES)[number]; userId: string }

/** The `history` answer of tetherd (extensions/channels/daemon/requests.ts), with what the portal asked: unknown JSON. */
export interface PageSource {
  answer: unknown
  before?: number
  limit: number
  /** The person's home folder: it becomes `~` in the channel's title (regencyTree's rule). */
  home?: string
}

/** Characters of the id of a user (extensions and beings declare at most this). */
export const USER_ID_MAX = 80
const USER_TYPES = ['human', 'soul', 'agent'] as const
const PERSON_STATES = ['out', 'muted', 'removed'] as const
export interface RemotePersonState { state: (typeof PERSON_STATES)[number]; by?: string }
/** Where the person stands in a channel, cleaned: a known state and who did it; else nothing (a member with her voice). */
function personState(v: unknown): RemotePersonState | undefined {
  const her = rec(v)
  const state = oneOf(her.state, PERSON_STATES)
  const by = whoOf(her.by)
  return state ? { state, ...(by ? { by } : {}) } : undefined
}
function userRef(type: unknown, id: unknown): Partial<UserRef> {
  const t = oneOf(type, USER_TYPES)
  const userId = line(id, USER_ID_MAX)
  return t && userId ? { type: t, userId } : {}
}

const person = (v: unknown): Person => { const p = rec(v); return { id: whoOf(p.id), name: name64(p.name) } }
const persons = (v: unknown, max = 64): Person[] => arr(v, max).map(person)
const reason = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? line(v, POLL_REASON_MAX) : undefined)

function pagePoll(v: unknown): PagePoll | undefined {
  const p = rec(v)
  const type = oneOf(p.type, ['ok', 'choice'] as const)
  if (!type) return undefined
  return { type, question: line(p.question, POLL_QUESTION_MAX), options: arr(p.options, 6).map(o => line(o, POLL_OPTION_MAX)), to: persons(p.to), closesAt: iso(p.closesAt) ?? '' }
}

function pageLine(v: unknown): PageLine | undefined {
  const l = rec(v)
  const kind = oneOf(l.kind, ['message', 'notice', 'poll'] as const)
  const seq = int(l.seq, 1)
  if (!kind || seq === undefined) return undefined
  const from = rec(l.from)
  const raw = typeof l.body === 'string' ? multiline(l.body) : ''
  const ev = rec(l.event)
  const evType = kind === 'notice' ? oneOf(ev.type, LINE_EVENTS) : undefined
  const event = evType ? opt<NonNullable<PageLine['event']>>({ type: evType }, { who: whoOf(ev.who) || undefined, by: whoOf(ev.by) || undefined }) : undefined
  const to = Array.isArray(l.to) ? arr(l.to, 32).map(n => name64(n)).filter(n => n !== '') : undefined
  // Attachments: the name shown, the size and the type. The path in the channel's folder never leaves the machine.
  const files = kind === 'message' && Array.isArray(l.files)
    ? arr(l.files, 32).map((f0): PageFile => { const f = rec(f0); return { name: line(f.name, 128), size: int(f.size) ?? 0, type: typeof f.type === 'string' && MIME_RE.test(f.type) ? f.type : '' } })
    : undefined
  return opt<PageLine>(
    { seq, at: iso(l.at) ?? '', kind, from: { id: whoOf(from.seat), name: name64(from.name), role: oneOf(from.role, ROLES) ?? 'member', ...userRef(from.type, from.id) }, body: raw.slice(0, LINE_BODY_MAX) },
    {
      cut: raw.length > LINE_BODY_MAX ? true : undefined, to: to?.length ? to : undefined, replyTo: int(l.replyTo, 1), event,
      poll: kind === 'poll' ? pagePoll(l.poll) : undefined, files: files?.length ? files : undefined,
      afar: l.afar === true ? true : undefined,
    },
  )
}

function pageReactions(v: unknown): PageReactions | undefined {
  const r = rec(v)
  const seq = int(r.seq, 1)
  if (seq === undefined) return undefined
  const tallies = arr(r.tallies, 32).map((t0) => {
    const t = rec(t0)
    const emoji = typeof t.emoji === 'string' ? multiline(t.emoji).slice(0, 32) : ''
    return opt<PageReactions['tallies'][number]>({ emoji, by: persons(t.by) }, { name: typeof t.name === 'string' && KIND_RE.test(t.name) ? t.name : undefined })
  }).filter(t => t.emoji !== '')
  return { seq, tallies }
}

function pollOpen(v: unknown): PollOpen | undefined {
  const spec = pagePoll(v)
  if (!spec) return undefined
  const p = rec(v)
  const votes = Object.entries(rec(p.votes)).slice(0, 64).map(([id, v0]) => {
    const x = rec(v0)
    return opt<PollOpen['votes'][number]>({ id: whoOf(id), name: name64(x.name), option: int(x.option, 1, 6) ?? 0 }, { reason: reason(x.reason) })
  })
  return { ...spec, author: person(p.author), votes }
}

function pollOutcome(v: unknown): PollOutcome | undefined {
  const r = rec(v)
  const poll = int(r.poll, 1)
  const by = oneOf(r.by, POLL_BY)
  if (poll === undefined || !by) return undefined
  const tally = arr(r.tally, 6).map((t0) => {
    const t = rec(t0)
    return { option: int(t.option, 1, 6) ?? 0, text: line(t.text, POLL_OPTION_MAX), voters: arr(t.voters, 64).map(x => opt<Person & { reason?: string }>(person(x), { reason: reason(rec(x).reason) })) }
  })
  const missing = arr(r.missing, 64).flatMap((m0) => { const why = oneOf(rec(m0).why, MISSING_WHY); return why ? [{ ...person(m0), why }] : [] })
  return opt<PollOutcome>({ poll, by, tally, missing }, { closer: r.closer ? person(r.closer) : undefined, away: r.away === true ? true : undefined })
}

function pagePollState(v: unknown): PagePollState | undefined {
  const p = rec(v)
  const seq = int(p.seq, 1)
  if (seq === undefined) return undefined
  return opt<PagePollState>({ seq }, { open: p.open ? pollOpen(p.open) : undefined, result: p.result ? pollOutcome(p.result) : undefined, closedAt: iso(p.closedAt) })
}

/**
 * One page of a channel. The cursor is the store's arithmetic (seqs are contiguous: the page asked with `before` and
 * `limit` starts at max(1, min(before − 1, last) − limit + 1)), so it holds even when every line of the page is a reaction
 * or a vote. Over PAGE_BYTES_MAX the oldest lines go, with their reactions and polls, and the cursor is the oldest kept.
 */
export function channelsPage(s: PageSource): ChannelPage {
  const a = rec(s.answer)
  const ch = rec(a.channel)
  const owned = oneOf(rec(ch.owner).kind, ['user', 'agent'] as const) ? remoteOwnership(ch, s.home) : {}
  const channel = opt<ChannelPage['channel']>(
    { id: typeof ch.id === 'string' && ID_RE.test(ch.id) ? ch.id : '', name: name64(ch.name), title: label(ch.title, 256, s.home), ...owned },
    { closed: ch.closed ? true : undefined, person: personState(ch.person) },
  )
  const seenIds = new Set<string>()
  const allMembers = arr(a.members, 4096).flatMap((m0): PageMember[] => {
    const m = rec(m0)
    const id = typeof m.id === 'string' && ID_RE.test(m.id) ? m.id : ''
    if (!id || seenIds.has(id)) return []
    seenIds.add(id)
    return [opt<PageMember>({ id, name: label(m.name, 64, s.home), ...userRef(m.type, m.userId) }, { muted: m.muted === true ? true : undefined })]
  })
  let agents = 0
  const members = allMembers.filter(m => m.id === 'user' || ++agents <= PAGE_MEMBERS_MAX)
  const head = opt<Pick<ChannelPage, 'members' | 'membersMore' | 'moderator'>>(
    { members, moderator: { name: label(rec(a.moderator).name, 64, s.home) } },
    { membersMore: allMembers.length > members.length ? allMembers.length - members.length : undefined },
  )
  const limit = int(s.limit, 1, PAGE_LINES_MAX) ?? PAGE_LINES_MAX
  const lines = arr(a.lines, limit).map(pageLine).filter((l): l is PageLine => l !== undefined).sort((x, y) => x.seq - y.seq)
  const reactions = arr(a.reactions, limit).map(pageReactions).filter((r): r is PageReactions => r !== undefined)
  const polls = arr(a.polls, limit).map(pagePollState).filter((p): p is PagePollState => p !== undefined)
  const last = int(a.last) ?? 0
  const before = int(s.before, 1)
  const doing = before === undefined && Array.isArray(a.doing) ? arr(a.doing, PAGE_DOING_MAX).flatMap((d0): PageDoing[] => {
    const d = rec(d0)
    const said = label(d.text, PAGE_DOING_TEXT_MAX, s.home)
    return typeof d.member === 'string' && ID_RE.test(d.member) && said !== '' ? [{ member: d.member, name: label(d.name, 64, s.home), text: said }] : []
  }) : undefined
  const hi = before === undefined ? last : Math.min(before - 1, last)
  let from = Math.max(1, hi - limit + 1)

  const sizeOf = new Map<number, number>()
  for (const x of [...lines, ...reactions, ...polls]) sizeOf.set(x.seq, (sizeOf.get(x.seq) ?? 0) + byteLength(x) + 1)
  let total = byteLength({ channel, lines: [], reactions: [], polls: [], last, before: 0, doing, ...head }) + [...sizeOf.values()].reduce((n, b) => n + b, 0)
  let cut = 0
  while (total > PAGE_BYTES_MAX && cut < lines.length - 1) total -= sizeOf.get(lines[cut++]!.seq) ?? 0
  const kept = lines.slice(cut)
  if (cut > 0) from = kept[0]!.seq
  const keep = new Set(kept.map(l => l.seq))
  return opt<ChannelPage>(
    { channel, lines: kept, reactions: reactions.filter(r => cut === 0 || keep.has(r.seq)), polls: polls.filter(p => cut === 0 || keep.has(p.seq)), last, members: head.members, moderator: head.moderator },
    { before: from > 1 ? from : undefined, membersMore: head.membersMore, doing },
  )
}

// ---- users.card: what a user says about itself (src/daemon/users/card.ts), read only

/** The ceilings of a card, the daemon's own (this module may not import it). */
export const CARD_AVATAR_TEXT_MAX = 16
export const CARD_AVATAR_URL_MAX = 500
export const CARD_AVATAR_IMAGE_MAX = 48 * 1024
export const CARD_BIO_MAX = 1000
export const CARD_BYTES_MAX = 4096
const CARD_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/
const CARD_FIELD_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/

export interface UserCard {
  user: { type: (typeof USER_TYPES)[number]; id: string; name: string; owner?: string }
  card: { avatar?: string; bio?: string } & { [field: string]: string | number | boolean }
}

/** A text or an emoji, an https address (as text: the screen never asks for it) or an embedded image, whole; else none. */
function cardAvatar(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  if (/^data:/i.test(v)) return v.length <= CARD_AVATAR_IMAGE_MAX && CARD_IMAGE_RE.test(v) ? v : undefined
  if (/^https?:/i.test(v)) return v.startsWith('https://') && v.length <= CARD_AVATAR_URL_MAX && !CTRL_RE.test(v) ? v : undefined
  return multiline(v).replace(/\s+/g, ' ').trim().slice(0, CARD_AVATAR_TEXT_MAX) || undefined
}

/** The card of a user: who it is, never its seat, and what it wrote, within the daemon's own ceilings. */
export function userCard(s: { answer: unknown }): UserCard {
  const a = rec(s.answer)
  const u = rec(a.user)
  const { avatar, bio, ...fields } = rec(a.card)
  const card: UserCard['card'] = {}
  const face = cardAvatar(avatar)
  if (face !== undefined) card.avatar = face
  const about = typeof bio === 'string' ? multiline(bio).slice(0, CARD_BIO_MAX) : ''
  if (about) card.bio = about
  let bytes = byteLength({ bio: about })
  for (const [name, v] of Object.entries(fields)) {
    const value = typeof v === 'string' ? multiline(v) : typeof v === 'boolean' ? v : num(v)
    if (value === undefined || !CARD_FIELD_RE.test(name)) continue
    bytes += byteLength({ [name]: value })
    if (bytes > CARD_BYTES_MAX) break
    card[name] = value
  }
  return {
    user: opt<UserCard['user']>({ type: oneOf(u.type, USER_TYPES) ?? 'agent', id: line(u.id, USER_ID_MAX), name: name64(u.name) }, { owner: line(u.owner, USER_ID_MAX) || undefined }),
    card,
  }
}

// ---- the person's writes (step 4.2a): channels.say, react, vote, poll, seen
// Their sources are tetherd's answers to the person's requests (extensions/channels/daemon/requests.ts), unknown JSON:
// each projector keeps what the screen needs and nothing of the line written (its body, the receipts of the delivery).

/** A speech: where it landed. */
export interface Said { seq: number }
/** A reaction: whether it changed anything (a repeat does not), and the emoji as the channel keeps it. */
export interface Reacted { changed: boolean; emoji: string; name?: string }
/**
 * A vote: whether it changed anything, the option counted, and the poll's card as channels.page draws it (`open` with the
 * votes now, or `result` when this vote was the last one and closed it).
 */
export interface Voted { changed: boolean; option: number; state: PagePollState }
/** Why a called agent does not hear the poll now (it gets it when it is back, if the poll is still open). */
export const DEAF_WHY = ['asleep', 'stopped', 'with-user'] as const
/** A poll opened: its line, its card (`open`), and the called agents that do not hear it now. */
export interface PollOpened { seq: number; state: PagePollState; deaf: (Person & { why: (typeof DEAF_WHY)[number] })[] }
/** The person's mark of the channel after a "seen" (it only goes up). */
export interface SeenMark { seenByUser: number }
/** What tetherd answered to the write. */
export interface WriteSource { answer: unknown }

function said(s: WriteSource): Said {
  return { seq: int(rec(rec(s.answer).line).seq, 1) ?? 0 }
}

function reacted(s: WriteSource): Reacted {
  const a = rec(s.answer)
  return opt<Reacted>(
    { changed: a.changed === true, emoji: typeof a.emoji === 'string' ? multiline(a.emoji).slice(0, 32) : '' },
    { name: typeof a.name === 'string' && KIND_RE.test(a.name) ? a.name : undefined },
  )
}

function voted(s: WriteSource): Voted {
  const a = rec(s.answer)
  const result = a.result ? pollOutcome(a.result) : undefined
  const seq = int(rec(a.poll).seq, 1) ?? result?.poll ?? 0
  const state = result
    ? opt<PagePollState>({ seq, result }, { closedAt: iso(a.closedAt) })
    : opt<PagePollState>({ seq }, { open: pollOpen(a.poll) })
  return { changed: a.changed === true, option: int(a.option, 1, 6) ?? 0, state }
}

function pollOpened(s: WriteSource): PollOpened {
  const a = rec(s.answer)
  const seq = int(a.seq, 1) ?? 0
  const deaf = arr(a.deaf, 64).flatMap((d0) => { const why = oneOf(rec(d0).why, DEAF_WHY); return why ? [{ ...person(d0), why }] : [] })
  return { seq, state: opt<PagePollState>({ seq }, { open: pollOpen(a.poll) }), deaf }
}

function seenMark(s: WriteSource): SeenMark {
  return { seenByUser: int(rec(s.answer).seenByUser) ?? 0 }
}

// ---- the person managing a channel from afar (RR5, fio-spec 18): what changed, never the channel's summary whole.

/** A channel made: its id and its room name (the screen reads its page next). */
export interface ChannelMade { channel: string; name: string }
/** A join, a mute or an unmute: whether it was so already (nothing changed, no line). */
export interface ChannelAlready { already: boolean }
/** The person's star on a channel, as it is after the act. */
export interface ChannelStarred { starred: boolean }
/** A poll closed by the person: its card as channels.page draws it, with the result. */
export interface PollClosedState { state: PagePollState }
const MADE_ID_RE = /^[\w.:-]{1,64}$/
const MADE_NAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/

function channelMade(s: WriteSource): ChannelMade {
  const c = rec(rec(s.answer).channel)
  return {
    channel: typeof c.id === 'string' && MADE_ID_RE.test(c.id) ? c.id : '',
    name: typeof c.name === 'string' && c.name.length <= 40 && MADE_NAME_RE.test(c.name) ? c.name : '',
  }
}
const channelAlready = (s: WriteSource): ChannelAlready => ({ already: rec(s.answer).already === true })
const channelStarred = (s: WriteSource): ChannelStarred => ({ starred: rec(s.answer).starred === true })
const channelActed = (_: WriteSource): Record<string, never> => ({})
/** A rename: whether the name changed (the same name changes nothing). The old name stays in the person's own list. */
const channelRenamed = (s: WriteSource): { changed: boolean } => ({ changed: rec(s.answer).changed !== false })
function pollClosedState(s: WriteSource): PollClosedState {
  const a = rec(s.answer)
  const result = a.result ? pollOutcome(a.result) : undefined
  return { state: result ? opt<PagePollState>({ seq: result.poll, result }, { closedAt: iso(a.closedAt) }) : { seq: 0 } }
}

// ---- the files of a speech from afar (step 4.3)

/**
 * One chunk of a file of a line: its whole size and type first (every chunk says them, so the first one announces them),
 * the offset of this chunk and its bytes in base64url. `type` is decided by the file's first bytes at the portal: one of
 * the four images, or `application/octet-stream` (an SVG or an HTML among them). Never the path nor the name.
 */
export interface FileChunk { size: number; type: string; offset: number; data: string }
/** The source the portal built from the disk; nothing of it is copied whole. */
export interface FileChunkSource { size: number; type: string; offset: number; data: string }
const FILE_TYPE_RE = /^(image\/(png|jpeg|webp|gif)|application\/octet-stream)$/
const B64URL_BODY_RE = /^[A-Za-z0-9_-]*$/

export function fileChunk(s: FileChunkSource): FileChunk {
  return {
    size: int(s.size) ?? 0,
    type: typeof s.type === 'string' && FILE_TYPE_RE.test(s.type) ? s.type : 'application/octet-stream',
    offset: int(s.offset) ?? 0,
    data: typeof s.data === 'string' && B64URL_BODY_RE.test(s.data) ? s.data : '',
  }
}

/** An upload's chunk: how many bytes of the file the portal holds now, and whether the file is whole and checked. */
export interface Uploaded { received: number; done: boolean }
export interface UploadedSource { received: number; done: boolean }

function uploaded(s: UploadedSource): Uploaded {
  return { received: int(s.received) ?? 0, done: s.done === true }
}

// ---- regency.tree

/**
 * `lines`: what the pane's seal says (the terminal's line, the extensions' messages; the app shows the first that is not
 * "Esperando você" as what the agent is doing). Only while the app publishes (`live`); each one line, as a title is.
 */
export interface RemotePane { id: string; type: string; icon: string; title: string; attention?: 'done' | 'waiting'; busy?: true; asleep?: true; exited?: true; lines?: string[]; labels?: string[] }
/** A label of the person's catalog; a pane names the ones it wears by id. */
export interface RemoteLabel { id: string; name: string; color: string; icon: string }
export interface RemoteDesk { id: string; name: string; color: string; kind: 'queue' | 'system' | 'drawer'; asleep: boolean; icon?: string; panes: RemotePane[] }
export interface RemoteOwner { id: string; name: string; type?: UserRef['type'] }
/** Who owns a channel, as the screen asks it (extensions/channels/renderer/ownership.ts), in the tree and in a page. */
export type RemoteOwnership = Pick<RemoteChannel, 'owner' | 'createdAt' | 'desk' | 'ownerEnded'>
export interface RemoteChannel {
  id: string
  name: string
  title: string
  desk?: string
  owner: { kind: 'user' } | { kind: 'agent'; id: string; name: string; type?: UserRef['type'] }
  ownerEnded?: { at: string; name: string; why: 'forgotten' | 'left' | 'removed' }
  closed?: { at: string; by: string }
  members: number
  seenByUser: number
  createdAt: string
  linked?: true
  starred?: true
  person?: RemotePersonState
}
export interface RemoteChannelMarks { unread: number; toMe: number; asks: number; owed: number; first?: { why: (typeof FIRST_WHY)[number]; text: string } }
export interface RemoteAgent { id: string; kind: string; name: string; emblem?: { name: string; color: string; icon: string }; hue?: number; folderLabel?: string }
export interface RemoteClosed { slotId: string; kind: string; name: string; title?: string; endedAt?: string }
/** The entry of the Regency's model as a device gets it: the shape of RegencyInput (extensions/regency/model.ts), field by field. */
export interface RemoteRegencyInput {
  desks: { desks: RemoteDesk[]; labels?: RemoteLabel[] }
  owners: { desk: Record<string, RemoteOwner>; pane: Record<string, RemoteOwner> }
  channels: RemoteChannel[]
  channelMarks: Record<string, RemoteChannelMarks>
  agents: RemoteAgent[]
  since: Record<string, number>
  collapsed: string[]
  selfDeskId?: string
  closed?: RemoteClosed[]
}
export interface RegencyTree { input: RemoteRegencyInput; live: boolean; asOf?: number; sig?: string }

/** The `tree.read` answer of tetherd (publish-rules.ts RegencyView), and whether the device holds `channels`. */
export interface RegencyTreeSource {
  view: unknown
  channels: boolean
  /** The person's home folder, as the portal's machine knows it: it becomes `~` in every title and name. */
  home?: string
}

const TREE_DESKS_MAX = 256
const TREE_LABELS_MAX = 128
const TREE_PANE_LABELS_MAX = 32
const TREE_PANES_MAX = 512
const TREE_CHANNELS_MAX = 512
const TREE_AGENTS_MAX = 1024
const TREE_KEYS_MAX = 2048
const TREE_CLOSED_MAX = 50

const short = (v: unknown, max = 32): string => idOf(v, max)

function remotePane(v: unknown, home: string | undefined, live: boolean): RemotePane {
  const p = rec(v)
  // Seal lines are text an agent writes: one line each, without controls, bidi, zero-width or the machine's paths (as a title).
  // A tree the app no longer publishes says what the agent WAS doing: no lines (tetherd drops them too).
  const lines = arr(live ? p.lines : [], SEAL_LINES_MAX).map(l => label(l, SEAL_LINE_MAX, home)).filter(l => l !== '')
  return opt<RemotePane>(
    { id: idOf(p.id), type: short(p.type), icon: short(p.icon), title: label(p.title, 256, home) },
    {
      attention: oneOf(p.attention, ['done', 'waiting'] as const), busy: p.busy === true ? true : undefined, asleep: p.asleep === true ? true : undefined, exited: p.exited === true ? true : undefined,
      lines: lines.length > 0 ? lines : undefined,
      labels: Array.isArray(p.labels) && p.labels.length > 0 ? arr(p.labels, TREE_PANE_LABELS_MAX).map(x => idOf(x)) : undefined,
    },
  )
}

function remoteLabel(v: unknown, home: string | undefined): RemoteLabel {
  const l = rec(v)
  return { id: idOf(l.id), name: label(l.name, 32, home), color: short(l.color), icon: short(l.icon) }
}

function remoteDesk(v: unknown, home: string | undefined, live: boolean): RemoteDesk {
  const d = rec(v)
  return opt<RemoteDesk>(
    { id: idOf(d.id), name: label(d.name, 128, home), color: short(d.color), kind: oneOf(d.kind, ['queue', 'system', 'drawer'] as const) ?? 'queue', asleep: d.asleep === true, panes: arr(d.panes, TREE_PANES_MAX).map(p => remotePane(p, home, live)) },
    { icon: typeof d.icon === 'string' ? short(d.icon) : undefined },
  )
}

/** A record by id, its keys sorted and capped, each value through `f`. */
function byId<T>(v: unknown, f: (x: unknown) => T): Record<string, T> {
  const src = rec(v)
  const out: Record<string, T> = {}
  for (const k of Object.keys(src).filter(k => idOf(k, 160) !== '').sort().slice(0, TREE_KEYS_MAX)) out[k] = f(src[k])
  return out
}

/** What the house declares an owner to be; nothing when it says nothing or something else (the screen then has its own rule). */
function declaredType(v: unknown): { type?: UserRef['type'] } {
  const type = oneOf(v, USER_TYPES)
  return type ? { type } : {}
}

/** The one cleaning of who owns a channel. */
function remoteOwnership(c: ReturnType<typeof rec>, home: string | undefined): RemoteOwnership {
  const o = rec(c.owner)
  const ended = rec(c.ownerEnded)
  return opt<RemoteOwnership>(
    {
      owner: o.kind === 'agent' ? { kind: 'agent', id: idOf(o.id), name: label(o.name, 64, home), ...declaredType(o.type) } : { kind: 'user' },
      createdAt: iso(c.createdAt) ?? '',
    },
    {
      desk: typeof c.desk === 'string' ? idOf(c.desk) : undefined,
      ownerEnded: c.ownerEnded ? { at: iso(ended.at) ?? '', name: label(ended.name, 64, home), why: oneOf(ended.why, ['forgotten', 'left', 'removed'] as const) ?? 'removed' } : undefined,
    },
  )
}

function remoteChannel(v: unknown, home: string | undefined): RemoteChannel {
  const c = rec(v)
  const closed = rec(c.closed)
  return opt<RemoteChannel>(
    {
      id: idOf(c.id), name: label(c.name, 64, home), title: label(c.title, 256, home),
      ...remoteOwnership(c, home),
      members: int(c.members) ?? 0, seenByUser: int(c.seenByUser) ?? 0,
    },
    {
      closed: c.closed ? { at: iso(closed.at) ?? '', by: whoOf(closed.by) } : undefined,
      linked: c.linked === true ? true : undefined,
      starred: c.starred === true ? true : undefined,
      person: personState(c.person),
    },
  )
}

function remoteMarks(v: unknown, withText: boolean): RemoteChannelMarks {
  const m = rec(v)
  const f = rec(m.first)
  const why = oneOf(f.why, FIRST_WHY)
  return opt<RemoteChannelMarks>(
    { unread: int(m.unread) ?? 0, toMe: int(m.toMe) ?? 0, asks: int(m.asks) ?? 0, owed: int(m.owed) ?? 0 },
    // The first call's text is a line of a channel: it goes only to a device that holds `channels`.
    { first: why && withText ? { why, text: line(f.text, 512) } : undefined },
  )
}

function remoteAgent(v: unknown, home: string | undefined): RemoteAgent {
  const a = rec(v)
  const e = rec(a.emblem)
  return opt<RemoteAgent>(
    { id: idOf(a.id), kind: short(a.kind), name: label(a.name, 64, home) },
    {
      emblem: a.emblem ? { name: label(e.name, 128, home), color: short(e.color), icon: short(e.icon) } : undefined,
      hue: int(a.hue, 0, 359),
      // Only the label: whatever arrives is cut to its last path segment, so no path leaves the machine.
      folderLabel: typeof a.folderLabel === 'string' ? (label(a.folderLabel.split(/[\\/]/).filter(Boolean).pop() ?? '', 64, home) || undefined) : undefined,
    },
  )
}

function remoteClosed(v: unknown, home: string | undefined): RemoteClosed {
  const c = rec(v)
  return opt<RemoteClosed>(
    { slotId: idOf(c.slotId), kind: short(c.kind), name: label(c.name, 64, home) },
    { title: typeof c.title === 'string' ? label(c.title, 256, home) : undefined, endedAt: typeof c.endedAt === 'string' ? (iso(c.endedAt) ?? '') : undefined },
  )
}

/** Titles and names of the tree go through `label`: without the machine's paths (`home`: the person's, when the portal knows it). */
export function regencyTree(s: RegencyTreeSource): RegencyTree {
  const view = rec(s.view)
  const i = rec(view.input)
  const owners = rec(i.owners)
  const home = s.home
  const live = view.live === true
  const since: Record<string, number> = {}
  for (const [k, at] of Object.entries(byId(i.since, num))) if (at !== undefined) since[k] = at
  const owner = (x: unknown): RemoteOwner => ({ id: idOf(rec(x).id), name: label(rec(x).name, 64, home), ...declaredType(rec(x).type) })
  const input = opt<RemoteRegencyInput>(
    {
      desks: opt<RemoteRegencyInput['desks']>(
        { desks: arr(rec(i.desks).desks, TREE_DESKS_MAX).map(d => remoteDesk(d, home, live)) },
        { labels: Array.isArray(rec(i.desks).labels) ? arr(rec(i.desks).labels, TREE_LABELS_MAX).map(l => remoteLabel(l, home)) : undefined },
      ),
      owners: { desk: byId(owners.desk, owner), pane: byId(owners.pane, owner) },
      channels: arr(i.channels, TREE_CHANNELS_MAX).map(c => remoteChannel(c, home)),
      channelMarks: byId(i.channelMarks, x => remoteMarks(x, s.channels === true)),
      agents: arr(i.agents, TREE_AGENTS_MAX).map(a => remoteAgent(a, home)),
      since,
      collapsed: [],
    },
    { selfDeskId: typeof i.selfDeskId === 'string' ? idOf(i.selfDeskId) : undefined, closed: Array.isArray(i.closed) ? arr(i.closed, TREE_CLOSED_MAX).map(c => remoteClosed(c, home)) : undefined },
  )
  return opt<RegencyTree>(
    { input, live },
    { asOf: live ? undefined : int(view.asOf), sig: typeof view.sig === 'string' && SIG_RE.test(view.sig) ? view.sig : undefined },
  )
}

// ---- the thin notices

export interface ChannelsChanged { channels: string[]; all?: true }
export interface ChannelsChangedSource { channels: readonly string[]; all?: boolean }

export function channelsChanged(s: ChannelsChangedSource): ChannelsChanged {
  const ids = (Array.isArray(s.channels) ? s.channels : []).filter((id): id is string => typeof id === 'string' && ID_RE.test(id))
  return s.all === true || ids.length > CHANGED_IDS_MAX ? { channels: [], all: true } : { channels: [...new Set(ids)] }
}

export interface RegencyChanged { live: boolean; sig?: string; asOf?: number }

export function regencyChanged(s: RegencyChanged): RegencyChanged {
  const live = s.live === true
  return opt<RegencyChanged>({ live }, { sig: typeof s.sig === 'string' && SIG_RE.test(s.sig) ? s.sig : undefined, asOf: live ? undefined : int(s.asOf) })
}

// ---- chats (M2, the pocket app)

/** How a contribution reaches a remote screen (extensions/types.ts RemoteUse); `pc-only` never leaves the house. */
export const CHAT_USES = ['direct', 'chat', 'item'] as const
export type ChatUse = (typeof CHAT_USES)[number]
/** One entry of the catalog (app/shared/remote-catalog.ts RemoteCatalogEntry), as a device may see it. */
export interface ChatsCatalogEntry { extension: string; kind: 'paneType' | 'feature'; id: string; use: ChatUse; title?: string; icon?: string }
export interface ChatsCatalog { entries: ChatsCatalogEntry[] }
/** The catalog the extension sent the portal at start (ipc.ts `init`); a RemoteCatalogEntry[] fits. */
export interface ChatsCatalogSource { entries: readonly { extension: string; kind: string; id: string; use: string; title?: string; icon?: string }[] }

export const CATALOG_MAX = 256
const ICON_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

/** The catalog's entries that reach a remote screen, field by field: an entry `pc-only` (or of an unknown use) is dropped. */
export function chatsCatalog(s: ChatsCatalogSource): ChatsCatalog {
  const entries: ChatsCatalogEntry[] = []
  for (const e0 of arr(rec(s).entries, 4 * CATALOG_MAX)) {
    if (entries.length >= CATALOG_MAX) break
    const e = rec(e0)
    const use = oneOf(e.use, CHAT_USES)
    const kind = oneOf(e.kind, ['paneType', 'feature'] as const)
    if (!use || !kind || typeof e.extension !== 'string' || !ID_RE.test(e.extension) || typeof e.id !== 'string' || !ID_RE.test(e.id)) continue
    entries.push(opt<ChatsCatalogEntry>({ extension: e.extension, kind, id: e.id, use }, {
      title: name64(e.title) || undefined, icon: typeof e.icon === 'string' && ICON_RE.test(e.icon) ? e.icon : undefined,
    }))
  }
  return { entries }
}

/** A live session of an engine the catalog marks `direct`. `asks`: it waits for the person; `busy`: a turn runs. */
export interface ChatDirect { id: string; name: string; engine: string; state: 'busy' | 'idle' | 'asks'; desk?: { id: string; name: string } }
/** A channel or a broadcast of the person's, with its counts as the marks give them. */
export interface ChatRoom { id: string; name: string; kind: 'channel' | 'broadcast'; unread: number; toMe: number }
/**
 * The list of chats. `rooms` only to a device that also holds `channels` (`channels: true`); otherwise empty and `false`.
 * `*More`: how many were left out by the caps.
 */
export interface ChatsList { directs: ChatDirect[]; directsMore: number; rooms: ChatRoom[]; roomsMore: number; channels: boolean
  /** Whether the device may open the Directs (scope `direct`): without it they are listed by name only, to say "sem permissão". */
  direct: boolean }

/** A slot as the portal keeps it (src/daemon/protocol.ts SlotState), only the fields the list reads. */
export interface ChatSlotSource {
  slotId: string; kind?: string; name?: string; title?: string; status?: string
  turn?: string; attention?: string; desk?: { id?: string; name?: string }
}
export interface ChatsListSource {
  slots: Iterable<ChatSlotSource>
  /** The engines the catalog marks `direct`. */
  direct: ReadonlySet<string>
  /** The marks, when the device may read the channels; absent otherwise. */
  marks?: MarksSource
  home?: string
  /** The device holds `direct` (absent: true). */
  canDirect?: boolean
}

export const CHATS_MAX = 256
/** The slot statuses of a live session (src/daemon/protocol.ts SlotStatus): a process runs or is about to. */
const LIVE_STATUS: ReadonlySet<string> = new Set(['running', 'starting', 'queued'])

/** A direct of a slot, or undefined for a slot that is not a live session of a `direct` engine (or has an odd id). */
export function chatDirect(slot: ChatSlotSource, direct: ReadonlySet<string>, home?: string): ChatDirect | undefined {
  const engine = typeof slot.kind === 'string' && KIND_RE.test(slot.kind) ? slot.kind : ''
  if (!engine || !direct.has(engine) || typeof slot.slotId !== 'string' || !ID_RE.test(slot.slotId)) return undefined
  if (typeof slot.status !== 'string' || !LIVE_STATUS.has(slot.status)) return undefined
  const state = slot.attention === 'waiting' ? 'asks' : slot.turn === 'busy' ? 'busy' : 'idle'
  const d = rec(slot.desk)
  const desk = typeof d.id === 'string' && ID_RE.test(d.id) ? { id: d.id, name: label(d.name, 64, home) } : undefined
  const name = label(slot.name, 64, home) || label(slot.title, 64, home) || engine
  return opt<ChatDirect>({ id: slot.slotId, name, engine, state }, { desk })
}

const byName = (a: { name: string; id: string }, b: { name: string; id: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0

/** The directs alone, ordered by name then id: the list's first half, and what the thin notice compares. */
export function chatDirects(slots: Iterable<ChatSlotSource>, direct: ReadonlySet<string>, home?: string): ChatDirect[] {
  const out: ChatDirect[] = []
  for (const s of slots) { const d = chatDirect(s, direct, home); if (d) out.push(d) }
  return out.sort(byName)
}

/** The directs as one string: what `chats.changed` compares (a direct came, went, or changed its name, desk or state). */
export function chatDirectsKey(slots: Iterable<ChatSlotSource>, direct: ReadonlySet<string>, home?: string): string {
  return JSON.stringify(chatDirects(slots, direct, home))
}

export function chatsList(s: ChatsListSource): ChatsList {
  const all = chatDirects(s.slots, s.direct, s.home)
  const directs = all.slice(0, CHATS_MAX)
  const rooms: ChatRoom[] = []
  let roomsMore = 0
  if (s.marks) {
    const given = arr(rec(s.marks).channels, 4 * CHATS_MAX)
    for (const r0 of given) {
      const r = rec(r0)
      if (typeof r.channel !== 'string' || !ID_RE.test(r.channel)) continue
      if (rooms.length >= CHATS_MAX) { roomsMore++; continue }
      rooms.push({ id: r.channel, name: name64(r.name), kind: r.kind === 'broadcast' ? 'broadcast' : 'channel', unread: int(r.unread) ?? 0, toMe: int(r.toMe) ?? 0 })
    }
  }
  return { directs, directsMore: all.length - directs.length, rooms, roomsMore, channels: s.marks !== undefined, direct: s.canDirect !== false }
}

/** `chats.changed`: which half of the list changed; nothing of either. */
export interface ChatsChanged { directs: boolean; rooms: boolean }

export function chatsChanged(s: ChatsChanged): ChatsChanged {
  return { directs: s.directs === true, rooms: s.rooms === true }
}

// ---- the Direto from afar (tether de bolso)

/** One event of an agent's conversation (src/agents/direct-log-parse.ts DirectEvent), as a device may see it. */
export interface DirectEventBody {
  id: string; kind: 'me' | 'agent' | 'activity' | 'ask'; text: string; at?: string; detail?: string; turn?: 'start' | 'end'; cut?: true
  /** The event's stable place in the file of the page's `epoch` (direct-log-parse.ts DirectEvent.pos). */
  pos?: number
}
/** The card on the screen (extensions/for-agents/conductor-api.ts Detected). */
export interface DirectCardBody {
  state: 'busy' | 'idle' | 'unknown' | 'permission' | 'question' | 'dialog'
  /** The question's name: what `direct.answer` gives back. */
  id?: string
  /** `said`: the same question in the person's language. The rows of a question answered with keys do not go (the app only). */
  card?: { title: string; text: string; options: DirectOptionBody[]; said?: { title: string; text?: string; options: DirectOptionBody[] } }
}
export interface DirectOptionBody { id: string; label: string }
export interface DirectAnswerSource { answer: unknown; home?: string }

/** The most of one event's text a device gets (an agent's answer as the last answer gives it); `cut` says the rest stayed. */
export const DIRECT_EVENT_TEXT_MAX = LAST_ANSWER_MAX_CHARS
export const DIRECT_DETAIL_MAX = 2000
export const DIRECT_EVENTS_MAX = 200
const DIRECT_KINDS = ['me', 'agent', 'activity', 'ask'] as const
const CARD_STATES = ['busy', 'idle', 'unknown', 'permission', 'question', 'dialog'] as const
const EVENT_ID_RE = /^[\w.:#-]{1,160}$/
const DIRECT_CURSOR_BODY_RE = /^\d{1,15}$/
/** A file's epoch as the reader gives it (src/agents/direct-log.ts epochOf: a hash, never a path). */
const DIRECT_EPOCH_RE = /^[0-9a-f]{16}$/
const posOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined)
const OPTION_ID_RE = /^[\w-]{1,16}$/
/** A refusal of the extension (`with-user`, `busy`, `no-request`, ...): its code passes as it came, by shape alone. */
const REASON_RE = /^[a-z][a-z0-9-]{0,31}$/

/** Hostile multi-line text of the conversation: the machine's paths out, the controls out, capped (a cut pair dropped). */
function convText(v: unknown, max: number, home: string | undefined): { text: string; cut: boolean } {
  const clean = typeof v === 'string' ? multiline(pathsOut(v, home)) : ''
  if (clean.length <= max) return { text: clean, cut: false }
  let text = clean.slice(0, max)
  if (/[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1)
  return { text, cut: true }
}

function directEvent(v: unknown, home: string | undefined): DirectEventBody | undefined {
  const e = rec(v)
  const kind = oneOf(e.kind, DIRECT_KINDS)
  if (!kind || typeof e.id !== 'string' || !EVENT_ID_RE.test(e.id)) return undefined
  const t = convText(e.text, DIRECT_EVENT_TEXT_MAX, home)
  const detail = e.detail === undefined ? undefined : convText(e.detail, DIRECT_DETAIL_MAX, home).text || undefined
  return opt<DirectEventBody>({ id: e.id, kind, text: t.text }, { at: iso(e.at), detail, turn: oneOf(e.turn, ['start', 'end'] as const), cut: t.cut ? true : undefined, pos: posOf(e.pos) })
}

const directEvents = (v: unknown, home: string | undefined): DirectEventBody[] =>
  arr(v, DIRECT_EVENTS_MAX).map((e) => directEvent(e, home)).filter((e): e is DirectEventBody => e !== undefined)

function directCardOf(v: unknown, home: string | undefined): DirectCardBody {
  const d = rec(v)
  const state = oneOf(d.state, CARD_STATES) ?? 'unknown'
  if (state !== 'permission' && state !== 'question' && state !== 'dialog') return { state: state === 'busy' || state === 'idle' ? state : 'unknown' }
  const c = rec(d.card)
  const optionsOf = (v: unknown): DirectOptionBody[] => arr(v, 16).map(rec).filter((o) => typeof o.id === 'string' && OPTION_ID_RE.test(o.id)).map((o) => ({ id: o.id as string, label: label(o.label, 200, home) }))
  const s = c.said === undefined ? undefined : rec(c.said)
  const said = s && { title: label(s.title, 200, home), ...(s.text !== undefined ? { text: convText(s.text, DIRECT_DETAIL_MAX, home).text } : {}), options: optionsOf(s.options) }
  const card = { title: label(c.title, 200, home), text: convText(c.text, DIRECT_DETAIL_MAX, home).text, options: optionsOf(c.options), ...(said ? { said } : {}) }
  return { state, ...(typeof d.id === 'string' && DIRECT_ASK_RE.test(d.id) ? { id: d.id } : {}), card }
}

const directRefusal = (a: Record<string, unknown>): { ok: false; reason: string } =>
  ({ ok: false, reason: typeof a.reason === 'string' && REASON_RE.test(a.reason) ? a.reason : 'failed' })

/** `direct.open`: whether the engine's transcript has a reader (`degraded`: none) and was found. Never who else reads. */
function directOpened(s: DirectAnswerSource): { degraded: boolean; found: boolean } {
  const a = rec(s.answer)
  return { degraded: a.degraded === true, found: a.found === true }
}
/** `direct.read`: a page, chronological; `cursor` walks back, null at the start; `epoch` names the file the `pos` belong to. */
function directPage(s: DirectAnswerSource): { events: DirectEventBody[]; cursor: string | null; degraded: boolean; epoch?: string } {
  const a = rec(s.answer)
  const page = { events: directEvents(a.events, s.home), cursor: typeof a.cursor === 'string' && DIRECT_CURSOR_BODY_RE.test(a.cursor) ? a.cursor : null, degraded: a.degraded === true }
  return typeof a.epoch === 'string' && DIRECT_EPOCH_RE.test(a.epoch) ? { ...page, epoch: a.epoch } : page
}
const directCard = (s: DirectAnswerSource): DirectCardBody => directCardOf(s.answer, s.home)
/** `direct.send`: typed (and whether a probe proved it), or the extension's refusal as it came. */
function directSent(s: DirectAnswerSource): { ok: true; proven: boolean } | { ok: false; reason: string } {
  const a = rec(s.answer)
  return a.ok === true ? { ok: true, proven: a.proven === true } : directRefusal(a)
}
/** `direct.answer`: the option chosen (its label), or the refusal as it came (`no-request` with no card). */
function directAnswered(s: DirectAnswerSource): { ok: true; card: string; proven: boolean } | { ok: false; reason: string } {
  const a = rec(s.answer)
  return a.ok === true ? { ok: true, card: label(a.card, 200, s.home), proven: a.proven === true } : directRefusal(a)
}

/** The feed's events, as the extension emits them (`{ slot, ... }`), with the house's home to take out. */
export interface DirectFeedSource { payload: unknown; home?: string }
const feedSlot = (p: Record<string, unknown>): string => (typeof p.slot === 'string' && ID_RE.test(p.slot) ? p.slot : '')
function directEventsEvt(s: DirectFeedSource): { slot: string; events: DirectEventBody[] } {
  const p = rec(s.payload)
  return { slot: feedSlot(p), events: directEvents(p.events, s.home) }
}
function directCardEvt(s: DirectFeedSource): { slot: string; card: DirectCardBody } {
  const p = rec(s.payload)
  return { slot: feedSlot(p), card: directCardOf(p.card, s.home) }
}
function directResetEvt(s: DirectFeedSource): { slot: string; degraded: boolean } {
  const p = rec(s.payload)
  return { slot: feedSlot(p), degraded: p.degraded === true }
}

// ---- issues, boards and efforts from afar (tether de bolso, item 5)
// The sources are the answers of the extensions' own requests (src/remoted/reach.ts EXT_READS / EXT_WRITES), unknown JSON as
// far as the portal can tell: each field is copied by its rule, the machine's paths out of every text (`~`), the text capped
// (a long one says `cut`). What the extensions add later does not go. Attachments go by name and size, never by path; an
// effort's repositories (`code`) and a board's deliveries to agents (`hands`) do not go at all.

/** `opt` for a shape built here: copies the optional fields that are present, so absent stays absent in the JSON. */
const optx = <T extends object>(out: T, extra: Record<string, unknown>): T => opt(out as Record<string, unknown>, extra) as T

export interface ItemsAnswerSource { answer: unknown; home?: string }

/** The most of an issue's description or an effort's body one read carries; past it the text is cut and says so. */
export const ITEMS_DOC_MAX = 64 * 1024
/** The most of one item's text (a question, a plan step, an answer, a note, an activity line). */
export const ITEMS_ITEM_TEXT_MAX = 4000
/** The most items of one list of an issue (questions, plan, yours, deliverables) one read carries. */
export const ITEMS_LIST_MAX = 400
/** The most rows of one list (issues, boards, efforts) or activity page one answer carries. */
export const ITEMS_ROWS_MAX = 200
const ITEM_TITLE_MAX = 400
const NAME_MAX = 64
const ITEMS_ID_RE = /^[\w.:#-]{1,200}$/
/** An ISO date and time with any offset (the extensions keep `datetime({ offset: true })`). */
const WHEN_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

const when = (v: unknown): string | undefined => (typeof v === 'string' && WHEN_RE.test(v) ? v : undefined)
const itemId = (v: unknown): string | undefined => (typeof v === 'string' && ITEMS_ID_RE.test(v) ? v : undefined)
const bool = (v: unknown): true | undefined => (v === true ? true : undefined)
/** A one-line text of an item (a title, a name, a tag), the machine's paths out, capped; absent when empty. */
const tline = (v: unknown, max: number, home: string | undefined): string | undefined => { const t = label(v, max, home); return t === '' ? undefined : t }
/** A many-line text (a description, an answer), the paths out, capped; `cut` when it was longer. */
function ttext(v: unknown, max: number, home: string | undefined): { text: string; cut: boolean } {
  const clean = typeof v === 'string' ? multiline(pathsOut(v, home)) : ''
  if (clean.length <= max) return { text: clean, cut: false }
  let text = clean.slice(0, max)
  if (/[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1)
  return { text, cut: true }
}
const tmulti = (v: unknown, max: number, home: string | undefined): string | undefined => { const t = ttext(v, max, home).text; return t === '' ? undefined : t }
const names = (v: unknown, max: number, home: string | undefined): string[] =>
  arr(v, max).map((x) => tline(x, NAME_MAX, home)).filter((x): x is string => x !== undefined)
const counted = (v: unknown, keys: readonly string[]): Record<string, number> => {
  const r = rec(v)
  return Object.fromEntries(keys.map((k) => [k, int(r[k]) ?? 0]))
}

// -- issues

// The phone's app is released apart from tetherd and nothing is negotiated: one answer carries both readings, since every
// parser picks fields one by one. The stage `impeded` goes out as `doing` (which every phone knows) plus what a newer phone
// reads: `moment` on the row (and on an act's answer), an `impeded` key in the counts, an `impeded` object on a board's
// doing page. An older phone loses no issue from the lists and counts. What it cannot reach: the impeded cards of a board
// past their first page (the joined page keeps the doing page's cursor).

type AfarStage = Exclude<(typeof ISSUE_STAGES)[number], 'impeded'>
/** A stage as it goes out; undefined for a name that is no stage. */
function afarStage(v: unknown): { stage: AfarStage; moment?: 'impeded' } | undefined {
  const stage = oneOf(v, ISSUE_STAGES)
  return stage === undefined ? undefined : stage === 'impeded' ? { stage: 'doing', moment: 'impeded' } : { stage }
}
/** The counts by stage: `doing` holds the impeded ones too, and `impeded` says how many of them they are. */
function stageCounts(v: unknown): Record<string, number> {
  const c = counted(v, ISSUE_STAGES)
  return { ...c, doing: c.doing! + c.impeded! }
}

const PLAN_STATE_NAMES = ['planned', 'doing', 'blocked', 'done', 'parked'] as const
const DELIVERABLE_STATE_NAMES = ['planned', 'delivered', 'approved', 'returned', 'parked'] as const
const PAUSE_NAMES = ['suspended', 'hibernated'] as const

export interface IssueSummaryBody {
  id: string; number: number; title: string; stage: AfarStage; moment?: 'impeded'
  rest?: (typeof PAUSE_NAMES)[number]; pause?: { kind: (typeof PAUSE_NAMES)[number]; reason?: string; byName?: string; at?: string; canReturn?: true }
  owner?: string; ownerName?: string; to?: string; toName?: string; openedByName?: string
  tags: string[]; channel?: string; desk?: string; created?: string; updated?: string; closedAt?: string
  withYou: number; questions: number; delivered: number; approved: number; deliverables: number
  counts: Record<(typeof PLAN_STATE_NAMES)[number], number>
  now?: string; question?: string; askSince?: string; outcome?: string
}

function issueSummary(v: unknown, home: string | undefined): IssueSummaryBody | undefined {
  const s = rec(v)
  const id = itemId(s.id)
  const number = int(s.number, 1)
  const at = afarStage(s.stage)
  if (!id || number === undefined || !at) return undefined
  const p = rec(s.pause)
  const kind = oneOf(p.kind, PAUSE_NAMES)
  const pause = kind ? opt<NonNullable<IssueSummaryBody['pause']>>({ kind }, { reason: tline(p.reason, ITEM_TITLE_MAX, home), byName: tline(p.byName, NAME_MAX, home), at: when(p.at), canReturn: bool(p.canReturn) }) : undefined
  return opt<IssueSummaryBody>({
    id, number, title: label(s.title, ITEM_TITLE_MAX, home), stage: at.stage, tags: names(s.tags, 40, home),
    withYou: int(s.withYou) ?? 0, questions: int(s.questions) ?? 0, delivered: int(s.delivered) ?? 0, approved: int(s.approved) ?? 0, deliverables: int(s.deliverables) ?? 0,
    counts: counted(s.counts, PLAN_STATE_NAMES) as IssueSummaryBody['counts'],
  }, {
    moment: at.moment, rest: oneOf(s.rest, PAUSE_NAMES), pause,
    owner: itemId(s.owner), ownerName: tline(s.ownerName, NAME_MAX, home), to: itemId(s.to), toName: tline(s.toName, NAME_MAX, home), openedByName: tline(s.openedByName, NAME_MAX, home),
    channel: itemId(s.channel), desk: itemId(s.desk), created: when(s.created), updated: when(s.updated), closedAt: when(s.closedAt),
    now: tline(s.now, ITEM_TITLE_MAX, home), question: tline(s.question, ITEM_TITLE_MAX, home), askSince: when(s.askSince), outcome: tline(s.outcome, ITEM_TITLE_MAX, home),
  })
}
const issueSummaries = (v: unknown, max: number, home: string | undefined): IssueSummaryBody[] =>
  arr(v, max).map((x) => issueSummary(x, home)).filter((x): x is IssueSummaryBody => x !== undefined)

/** `issues.list`: a page of summaries, how many match, how many in each stage, the next page's cursor. */
function issuesList(s: ItemsAnswerSource): { issues: IssueSummaryBody[]; total: number; counts: Record<string, number>; next?: string; hibernated?: number } {
  const a = rec(s.answer)
  return optx({ issues: issueSummaries(a.issues, ITEMS_ROWS_MAX, s.home), total: int(a.total) ?? 0, counts: stageCounts(a.counts) }, { next: itemsCursor(a.next), hibernated: int(a.hibernated) || undefined })
}
const itemsCursor = (v: unknown): string | undefined => (typeof v === 'string' && v.length <= 200 && !/[\u0000-\u001f\u007f]/.test(v) ? v : undefined)

/** What every item of an issue carries: its id, its text, why, who wrote it and when. */
function itemBase(v: Record<string, unknown>, home: string | undefined): { id: string; text: string; why?: string; byName?: string; at?: string; block?: true } | undefined {
  const id = itemId(v.id)
  if (!id) return undefined
  return optx({ id, text: ttext(v.text, ITEMS_ITEM_TEXT_MAX, home).text }, { why: tmulti(v.why, ITEMS_ITEM_TEXT_MAX, home), byName: tline(v.byName, NAME_MAX, home), at: when(v.at), block: bool(v.block) })
}
function list<T>(v: unknown, f: (x: Record<string, unknown>) => T | undefined): T[] {
  return arr(v, ITEMS_LIST_MAX).map((x) => f(rec(x))).filter((x): x is T => x !== undefined)
}

/** A check of a deliverable's passlist: its words and whether it passed; who passed it and when do not go. */
function checkOf(v: Record<string, unknown>, home: string | undefined): { id: string; text: string; passed: boolean } | undefined {
  const id = itemId(v.id)
  return id ? { id, text: ttext(v.text, ITEMS_ITEM_TEXT_MAX, home).text, passed: typeof v.passed === 'object' && v.passed !== null } : undefined
}

export interface IssueDocBody {
  summary: IssueSummaryBody; description: string; cut?: true; rev: number
  questions: Record<string, unknown>[]; plan: Record<string, unknown>[]; yours: Record<string, unknown>[]; deliverables: Record<string, unknown>[]
  workflow?: Record<string, unknown>[]; attachments?: { name: string; size: number; at?: string; byName?: string }[]
  item?: string; block?: string
}

/** `issues.read`: the whole document, item by item; the attachments by name and size; an item's block when it was asked. */
function issueDoc(s: ItemsAnswerSource): IssueDocBody | Record<string, never> {
  const a = rec(s.answer)
  const h = s.home
  const summary = issueSummary(a.summary, h)
  if (!summary) return {}
  const d = ttext(a.description, ITEMS_DOC_MAX, h)
  const out: IssueDocBody = {
    summary, description: d.text, rev: int(a.rev) ?? 0,
    questions: list(a.questions, (q) => { const b = itemBase(q, h); return b && optx({ ...b, state: oneOf(q.state, ['open', 'resolved'] as const) ?? 'open' }, { detail: tmulti(q.detail, ITEMS_ITEM_TEXT_MAX, h), suggestion: tmulti(q.suggestion, ITEMS_ITEM_TEXT_MAX, h), options: q.options === undefined ? undefined : arr(q.options, 32).map((o) => label(o, ITEM_TITLE_MAX, h)), answer: tmulti(q.answer, ITEMS_ITEM_TEXT_MAX, h), resolvedAt: when(q.resolvedAt), resolvedByName: tline(q.resolvedByName, NAME_MAX, h) }) }),
    plan: list(a.plan, (p) => { const b = itemBase(p, h); return b && optx({ ...b, state: oneOf(p.state, PLAN_STATE_NAMES) ?? 'planned' }, { parent: itemId(p.parent), redo: itemId(p.redo) }) }),
    yours: list(a.yours, (y) => { const b = itemBase(y, h); return b && { ...b, done: y.done === true } }),
    deliverables: list(a.deliverables, (x) => { const b = itemBase(x, h); return b && optx({ ...b, state: oneOf(x.state, DELIVERABLE_STATE_NAMES) ?? 'planned', round: int(x.round, 1) ?? 1, passlist: list(x.passlist, (c) => checkOf(c, h)) }, { description: tmulti(x.description, ITEMS_ITEM_TEXT_MAX, h), milestone: itemId(x.milestone), note: tmulti(x.note, ITEMS_ITEM_TEXT_MAX, h), deliveredAt: when(x.deliveredAt), deliveredByName: tline(x.deliveredByName, NAME_MAX, h), decidedAt: when(x.decidedAt), decidedByName: tline(x.decidedByName, NAME_MAX, h) }) }),
  }
  if (d.cut) out.cut = true
  if (Array.isArray(a.workflow) && a.workflow.length > 0) out.workflow = list(a.workflow, (r) => itemBase(r, h))
  if (Array.isArray(a.attachments)) out.attachments = arr(a.attachments, ITEMS_LIST_MAX).map(rec).map((f) => optx({ name: label(f.name, 200, h), size: int(f.size) ?? 0 }, { at: when(f.at), byName: tline(f.byName, NAME_MAX, h) })).filter((f) => f.name !== '')
  const item = itemId(a.item)
  if (item) out.item = item
  if (typeof a.block === 'string') out.block = ttext(a.block, ITEMS_DOC_MAX, h).text
  return out
}

/** `issues.activity`: lines newest first; `n` is the line's number, the cursor of `before`. */
function issueActivity(s: ItemsAnswerSource): { entries: { n: number; at?: string; byName?: string; act: string; item?: string; text: string; forPerson?: true }[] } {
  return {
    entries: arr(s.answer, ITEMS_ROWS_MAX).map(rec).flatMap((e) => {
      const n = int(e.n, 1)
      const act = typeof e.act === 'string' && /^[\w.-]{1,40}$/.test(e.act) ? e.act : undefined
      return n === undefined || !act ? [] : [optx({ n, act, text: ttext(e.text, ITEMS_ITEM_TEXT_MAX, s.home).text }, { at: when(e.at), byName: tline(e.byName, NAME_MAX, s.home), item: itemId(e.item), forPerson: bool(e.forPerson) })]
    }),
  }
}

/** An act on an issue: whether it changed anything, the new revision and the summary after it. The device reads the rest again. */
function issueActed(s: ItemsAnswerSource): { acted: boolean; rev: number; summary?: IssueSummaryBody } {
  const a = rec(s.answer)
  return optx({ acted: a.acted === true, rev: int(a.rev) ?? 0 }, { summary: issueSummary(a.summary, s.home) })
}

// -- boards

const BOARD_VIEWS = ['kanban', 'list', 'panel'] as const
const BOARD_GROUPS = ['none', 'agent', 'tag', 'desk', 'tidy'] as const

export interface BoardBody { id: string; name: string; view: (typeof BOARD_VIEWS)[number]; filter: Record<string, unknown>; grp?: string; order?: string[]; pinDesk?: string; created?: string; updated?: string; rev: number }

/** A board's filter, field by field (the folders of `dir` are the machine's paths: they go with the home as `~`). */
function boardFilter(v: unknown, home: string | undefined): Record<string, unknown> {
  const f = rec(v)
  const out: Record<string, unknown> = {}
  const me = oneOf(f.me, ['any', 'q', 'd'] as const)
  if (me) out.me = me
  const ag = rec(f.agent)
  const role = oneOf(ag.role, ['any', 'owner', 'to', 'opened'] as const)
  if (role) out.agent = { role, not: ag.not === true, v: arr(ag.v, 64).map(itemId).filter((x): x is string => x !== undefined) }
  const tg = rec(f.tags)
  const how = oneOf(tg.how, ['any', 'all', 'none'] as const)
  if (how) out.tags = { how, v: names(tg.v, 64, home) }
  if (Array.isArray(f.mom)) out.mom = arr(f.mom, 8).filter((m): m is string => typeof m === 'string' && /^[a-z]{1,16}$/.test(m))
  const dt = rec(f.date)
  const by = oneOf(dt.by, ['changed', 'opened'] as const)
  const k = oneOf(dt.k, ['0', '7', '30', '>7', '>30', 'range'] as const)
  if (by && k) out.date = opt<Record<string, string>>({ by, k }, { a: typeof dt.a === 'string' && DAY_RE.test(dt.a) ? dt.a : undefined, b: typeof dt.b === 'string' && DAY_RE.test(dt.b) ? dt.b : undefined })
  const t = tline(f.text, 200, home)
  if (t) out.text = t
  if (Array.isArray(f.desk)) out.desk = arr(f.desk, 64).map(itemId).filter((x): x is string => x !== undefined)
  if (Array.isArray(f.dir)) out.dir = arr(f.dir, 64).map((d) => label(d, 200, home)).filter((d) => d !== '')
  return out
}

function boardOf(v: unknown, home: string | undefined): BoardBody | undefined {
  const b = rec(v)
  const id = itemId(b.id)
  if (!id) return undefined
  return opt<BoardBody>({ id, name: label(b.name, 120, home), view: oneOf(b.view, BOARD_VIEWS) ?? 'kanban', filter: boardFilter(b.filter, home), rev: int(b.rev, 1) ?? 1 }, {
    grp: oneOf(b.grp, BOARD_GROUPS), order: Array.isArray(b.order) ? arr(b.order, 2000).map(itemId).filter((x): x is string => x !== undefined) : undefined,
    pinDesk: itemId(b.pinDesk), created: when(b.created), updated: when(b.updated),
  })
}

/** `boards.list`: the boards; one whose file does not read is counted (`broken`), never named by its reason. */
function boardsList(s: ItemsAnswerSource): { boards: BoardBody[]; broken: number } {
  const a = rec(s.answer)
  return { boards: arr(a.boards, ITEMS_ROWS_MAX).map((b) => boardOf(b, s.home)).filter((b): b is BoardBody => b !== undefined), broken: Array.isArray(a.broken) ? a.broken.length : 0 }
}
function boardRead(s: ItemsAnswerSource): { board?: BoardBody } {
  const b = boardOf(rec(s.answer).board, s.home)
  return b ? { board: b } : {}
}
interface StagePageBody { stage: (typeof ISSUE_STAGES)[number]; issues: IssueSummaryBody[]; total: number; next?: string; impeded?: { total: number; next?: string } }
/**
 * `boards.issues`: the first page of each stage of the board (as its filter lets in), with the board's revision. The impeded
 * page goes inside the doing one (its rows after, the totals summed, its own total and cursor in `impeded`); a board with no
 * doing page has it go out as the doing one.
 */
function boardIssues(s: ItemsAnswerSource): { id: string; rev: number; stages: StagePageBody[] } {
  const a = rec(s.answer)
  const stages = arr(a.stages, ISSUE_STAGES.length).map(rec).flatMap((p): StagePageBody[] => {
    const stage = oneOf(p.stage, ISSUE_STAGES)
    return stage ? [opt<StagePageBody>({ stage, issues: issueSummaries(p.issues, ITEMS_ROWS_MAX, s.home), total: int(p.total) ?? 0 }, { next: itemsCursor(p.next) })] : []
  })
  const at = stages.findIndex((p) => p.stage === 'impeded')
  if (at >= 0) {
    const [held] = stages.splice(at, 1) as [StagePageBody]
    let doing = stages.find((p) => p.stage === 'doing')
    if (!doing) stages.splice(at, 0, (doing = { stage: 'doing', issues: [], total: 0 }))
    doing.issues = [...doing.issues, ...held.issues]
    doing.total += held.total
    doing.impeded = opt<NonNullable<StagePageBody['impeded']>>({ total: held.total }, { next: held.next })
  }
  return { id: itemId(a.id) ?? '', rev: int(a.rev) ?? 0, stages }
}
/** `boards.more`: the next page of one stage; `stage` is the one asked, `impeded` included (only a phone that knows it asks). */
function boardMore(s: ItemsAnswerSource): { id: string; stage?: string; issues: IssueSummaryBody[]; next?: string } {
  const a = rec(s.answer)
  return optx({ id: itemId(a.id) ?? '', issues: issueSummaries(a.issues, ITEMS_ROWS_MAX, s.home) } as { id: string; stage?: string; issues: IssueSummaryBody[]; next?: string }, { stage: oneOf(a.stage, ISSUE_STAGES), next: itemsCursor(a.next) })
}

/** `boards.act`: the issue's stage after the act and what waits for the person in it. */
function boardActed(s: ItemsAnswerSource): { stage?: string; moment?: 'impeded'; withYou: number } {
  const a = rec(s.answer)
  return { withYou: int(a.withYou) ?? 0, ...afarStage(a.stage) }
}

// -- efforts

const EFFORT_STATUS_NAMES = ['queued', 'doing', 'stalled', 'review', 'done'] as const

export interface EffortSummaryBody {
  id: string; title: string; status: (typeof EFFORT_STATUS_NAMES)[number]; owner?: string; ownerName?: string; desk?: string; deskName?: string
  labels: string[]; now?: string; next?: string; link?: string; channel?: string; openDecisions: number
  question?: { id: string; text: string; askedByName?: string }; attachments: number
  checklist?: { agent: { done: number; total: number }; user: { done: number; total: number } }; updated?: string; closedAt?: string
}

const checkCount = (v: unknown): EffortSummaryBody['checklist'] | undefined => {
  const c = rec(v)
  if (c.agent === undefined && c.user === undefined) return undefined
  return { agent: counted(c.agent, ['done', 'total']) as { done: number; total: number }, user: counted(c.user, ['done', 'total']) as { done: number; total: number } }
}

function effortSummary(v: unknown, home: string | undefined): EffortSummaryBody | undefined {
  const e = rec(v)
  const id = itemId(e.id)
  const status = oneOf(e.status, EFFORT_STATUS_NAMES)
  if (!id || !status) return undefined
  const q = rec(e.question)
  const qid = itemId(q.id)
  return opt<EffortSummaryBody>({ id, title: label(e.title, ITEM_TITLE_MAX, home), status, labels: arr(e.labels, 40).map(itemId).filter((x): x is string => x !== undefined), openDecisions: int(e.openDecisions) ?? 0, attachments: typeof e.attachments === 'number' ? int(e.attachments) ?? 0 : Array.isArray(e.attachments) ? e.attachments.length : 0 }, {
    owner: itemId(e.owner), ownerName: tline(e.ownerName, NAME_MAX, home), desk: itemId(e.desk), deskName: tline(e.deskName, NAME_MAX, home),
    now: tline(e.now, ITEM_TITLE_MAX, home), next: tline(e.next, ITEM_TITLE_MAX, home), link: tline(e.link, ITEM_TITLE_MAX, home), channel: itemId(e.channel),
    question: qid ? optx({ id: qid, text: label(q.text, ITEM_TITLE_MAX, home) }, { askedByName: tline(q.askedByName, NAME_MAX, home) }) : undefined,
    checklist: checkCount(e.checklist), updated: when(e.updated), closedAt: when(e.closedAt),
  })
}

/** `efforts.list`: a page of summaries and the next page's cursor. */
function effortsList(s: ItemsAnswerSource): { efforts: EffortSummaryBody[]; next?: string } {
  const a = rec(s.answer)
  return optx({ efforts: arr(a.efforts, ITEMS_ROWS_MAX).map((e) => effortSummary(e, s.home)).filter((e): e is EffortSummaryBody => e !== undefined) } as { efforts: EffortSummaryBody[]; next?: string }, { next: itemsCursor(a.next) })
}

export interface DecisionBody { id: string; question: string; options?: string[]; askedByName?: string; askedAt?: string; answer?: string; choice?: number; answeredByName?: string; answeredAt?: string; rev: number }
function decisionOf(v: unknown, home: string | undefined): DecisionBody | undefined {
  const d = rec(v)
  const id = itemId(d.id)
  if (!id) return undefined
  return opt<DecisionBody>({ id, question: ttext(d.question, ITEMS_ITEM_TEXT_MAX, home).text, rev: int(d.rev) ?? 0 }, {
    options: d.options === undefined ? undefined : arr(d.options, 32).map((o) => label(o, ITEM_TITLE_MAX, home)),
    askedByName: tline(d.askedByName, NAME_MAX, home), askedAt: when(d.askedAt), answer: tmulti(d.answer, ITEMS_ITEM_TEXT_MAX, home), choice: int(d.choice, 0, 63),
    answeredByName: tline(d.answeredByName, NAME_MAX, home), answeredAt: when(d.answeredAt),
  })
}

interface CheckItemBody { id: string; text: string; state: 'queued' | 'doing' | 'done'; items?: CheckItemBody[] }
function checkItems(v: unknown, home: string | undefined, depth: number): CheckItemBody[] {
  return arr(v, ITEMS_LIST_MAX).map(rec).flatMap((c): CheckItemBody[] => {
    const id = itemId(c.id)
    if (!id) return []
    const items = depth < 4 && Array.isArray(c.items) ? checkItems(c.items, home, depth + 1) : undefined
    return [opt<CheckItemBody>({ id, text: label(c.text, ITEM_TITLE_MAX, home), state: oneOf(c.state, ['queued', 'doing', 'done'] as const) ?? 'queued' }, { items })]
  })
}

interface EffortActivityBody { n: number; at?: string; byName?: string; kind: 'change' | 'note'; field?: string; from?: string; to?: string; text?: string }
const effortEntries = (v: unknown, home: string | undefined): EffortActivityBody[] =>
  arr(v, ITEMS_ROWS_MAX).map(rec).flatMap((e) => {
    const n = int(e.n, 1)
    const kind = oneOf(e.kind, ['change', 'note'] as const)
    return n === undefined || !kind ? [] : [opt<EffortActivityBody>({ n, kind }, {
      at: when(e.at), byName: tline(e.byName, NAME_MAX, home), field: typeof e.field === 'string' && /^[\w-]{1,32}$/.test(e.field) ? e.field : undefined,
      from: tline(e.from, ITEM_TITLE_MAX, home), to: tline(e.to, ITEM_TITLE_MAX, home), text: tmulti(e.text, ITEMS_ITEM_TEXT_MAX, home),
    })]
  })

/** `efforts.read`: the effort (its summary's fields and who made it), its body, the decisions, the attachments by name, the checklist and the latest activity. */
function effortRead(s: ItemsAnswerSource): Record<string, unknown> {
  const a = rec(s.answer)
  const h = s.home
  const e = rec(a.effort)
  const summary = effortSummary({ ...pickEffort(e), openDecisions: arr(a.decisions, ITEMS_LIST_MAX).filter((d) => rec(d).answeredAt === undefined).length, attachments: Array.isArray(a.attachments) ? a.attachments.length : 0, checklist: a.checklistCount }, h)
  if (!summary) return {}
  const body = ttext(a.body, ITEMS_DOC_MAX, h)
  const cl = rec(a.checklist)
  return opt<Record<string, unknown>>({
    effort: opt<Record<string, unknown>>({ ...summary }, { created: when(e.created), createdByName: tline(e.createdByName, NAME_MAX, h), updatedByName: tline(e.updatedByName, NAME_MAX, h), request: tmulti(e.request, ITEMS_ITEM_TEXT_MAX, h), requestFrom: itemId(e.requestFrom) }),
    body: body.text,
    decisions: arr(a.decisions, ITEMS_LIST_MAX).map((d) => decisionOf(d, h)).filter((d) => d !== undefined),
    attachments: arr(a.attachments, ITEMS_LIST_MAX).map(rec).map((f) => optx({ name: label(f.name, 200, h), size: int(f.size) ?? 0 }, { at: when(f.modified) })).filter((f) => f.name !== ''),
    checklist: { agent: checkItems(cl.agent, h, 0), user: checkItems(cl.user, h, 0) },
    activity: effortEntries(a.activity, h),
  }, { cut: body.cut ? true : undefined, room: tline(a.room, NAME_MAX, h) })
}
/** The effort's own fields a summary reads (never `code`, `extra`, or the rest of the record). */
const pickEffort = (e: Record<string, unknown>): Record<string, unknown> =>
  ({ id: e.id, title: e.title, status: e.status, owner: e.owner, ownerName: e.ownerName, desk: e.desk, deskName: e.deskName, labels: e.labels, now: e.now, next: e.next, link: e.link, channel: e.channel, updated: e.updated, closedAt: e.closedAt })

const effortActivity = (s: ItemsAnswerSource): { entries: EffortActivityBody[] } => ({ entries: effortEntries(s.answer, s.home) })
/** `efforts.answer`: the decision as it is now. */
function effortAnswered(s: ItemsAnswerSource): { decision?: DecisionBody } {
  const d = decisionOf(s.answer, s.home)
  return d ? { decision: d } : {}
}

// -- the notes and previews open in a pane (tether de bolso, item 6)
// The source is the note extension's daemon half (extensions/note/daemon.ts), which never puts the file's path in an answer;
// even so each field is copied by its rule, so a path added there later would not go. The text of a note is the person's
// own and goes as it is (a device writes it back): no path is taken out of it, nothing is cut (the daemon refuses a file
// over NOTE_FILE_MAX). The title is a label, its paths out.

const NOTE_TYPE_NAMES = NOTE_PANE_TYPES
const NOTE_MIME_NAMES = [...IMAGE_TYPES, OTHER_TYPE] as const
const NOTE_DATA_RE = /^[A-Za-z0-9_-]*$/
/** The base64url of NOTE_FILE_MAX bytes, unpadded (the same as a file's chunk). */
const NOTE_DATA_MAX = Math.ceil((NOTE_FILE_MAX * 4) / 3)
const notePane = (v: unknown): string | undefined => (typeof v === 'string' && NOTE_PANE_RE.test(v) ? v : undefined)
const noteBase = (v: unknown): string | undefined => (typeof v === 'string' && NOTE_BASE_RE.test(v) ? v : undefined)

export interface NoteRowBody { paneId: string; type: (typeof NOTE_TYPE_NAMES)[number]; title: string; desk?: { id: string; name: string } }
/** `notes.list`: the note and preview panes open in the app (no path), and how many there were. */
function notesList(s: ItemsAnswerSource): { notes: NoteRowBody[]; total: number } {
  const a = rec(s.answer)
  const notes = arr(a.notes, ITEMS_ROWS_MAX).map(rec).flatMap((n): NoteRowBody[] => {
    const paneId = notePane(n.paneId)
    const type = oneOf(n.type, NOTE_TYPE_NAMES)
    if (!paneId || !type) return []
    const d = rec(n.desk)
    const deskId = itemId(d.id)
    return [opt<NoteRowBody>({ paneId, type, title: label(n.title, ITEM_TITLE_MAX, s.home) }, { desk: deskId ? { id: deskId, name: label(d.name, NAME_MAX, s.home) } : undefined })]
  })
  return { notes, total: int(a.total) ?? notes.length }
}

export type NoteReadBody =
  | { paneId: string; type: (typeof NOTE_TYPE_NAMES)[number]; title: string; kind: 'text'; text: string; base: string; size: number }
  | { paneId: string; type: (typeof NOTE_TYPE_NAMES)[number]; title: string; kind: 'image'; mime: (typeof NOTE_MIME_NAMES)[number]; data: string; base: string; size: number }
/** `notes.read`: the pane's text (or an image's bytes in base64url), with the `base` a write must name. Never the path. */
function noteRead(s: ItemsAnswerSource): NoteReadBody | Record<string, never> {
  const a = rec(s.answer)
  const paneId = notePane(a.paneId)
  const type = oneOf(a.type, NOTE_TYPE_NAMES)
  const base = noteBase(a.base)
  if (!paneId || !type || !base) return {}
  const head = { paneId, type, title: label(a.title, ITEM_TITLE_MAX, s.home), base, size: int(a.size) ?? 0 }
  if (a.kind === 'image') {
    const mime = oneOf(a.mime, NOTE_MIME_NAMES) ?? 'application/octet-stream'
    const data = typeof a.data === 'string' && a.data.length <= NOTE_DATA_MAX && NOTE_DATA_RE.test(a.data) ? a.data : ''
    return { ...head, kind: 'image', mime, data }
  }
  return { ...head, kind: 'text', text: typeof a.text === 'string' ? a.text : '' }
}
/** `notes.write`: the file's new `base` (the next write names it) and its size. */
function noteWritten(s: ItemsAnswerSource): { paneId?: string; base?: string; size?: number } {
  const a = rec(s.answer)
  return opt<{ paneId?: string; base?: string; size?: number }>({}, { paneId: notePane(a.paneId), base: noteBase(a.base), size: int(a.size) })
}

/** `items.changed`: which kind, which id. Nothing else. */
export interface ItemsChangedBody { kind: 'issue' | 'board' | 'effort' | 'note'; id: string }
export function itemsChanged(s: ItemsChangedBody): ItemsChangedBody {
  return { kind: oneOf(s.kind, ['issue', 'board', 'effort', 'note'] as const) ?? 'issue', id: itemId(s.id) ?? '' }
}

// ---- Web Push (step 4.4)

/** The house's VAPID public key (base64url, the browser's `applicationServerKey`) and whether this device is subscribed. */
export interface PushKey { key: string; on: boolean }
export function pushKey(s: { key: Uint8Array; on: boolean }): PushKey {
  return { key: b64url(s.key), on: s.on === true }
}
/**
 * The one notice a push carries (src/remote/webpush.ts PushNotice), built here like every other body that leaves for a
 * device. It goes to a locked screen, so it holds only the house's own words (RR4 gate B-6; R-9 / M-11: a notice is an
 * easy screen to forge): the fixed title, the fixed phrase of its kind, an opaque tag per agent or channel, and the query
 * of the place to open. No agent's name, no channel's name, no text. Undefined when the id does not have the shape of one.
 */
export function pushNotice(s: { kind: PushKind; slotId?: string; channelId?: string }): PushNotice | undefined {
  const base = { kind: s.kind, title: PUSH_TITLE, body: PUSH_BODIES[s.kind] }
  if (s.kind === 'waiting') {
    if (typeof s.slotId !== 'string' || !ID_RE.test(s.slotId)) return undefined
    return { ...base, tag: noticeTag('a', s.slotId), url: '?tab=waiting' }
  }
  if (typeof s.channelId !== 'string' || !ID_RE.test(s.channelId)) return undefined
  return { ...base, tag: noticeTag('c', s.channelId), url: `?c=${s.channelId}` }
}

/** Whether this device is subscribed, after push-on / push-off. */
export function pushState(s: { on: boolean }): { on: boolean } { return { on: s.on === true } }

// ---- management from afar (RR5 5.2): the answers of tetherd's own requests, field by field ----------------------

/** A slot's ronda as a device may see it. `nudge` and `criterion` are an agent's text: one line each, capped. */
export interface RemoteRonda { intervalMs: number; nextAt: string; nudge?: string; criterion?: string; lastAt?: string; due?: true; channel?: 'listening' | 'none' }
/** A slot after an act on it: what it is and how it stands, never its folder, args, env or binding. */
export interface RemoteSlot {
  slotId: string
  kind: string
  name?: string
  status: string
  want?: string
  turn?: 'busy'
  attention?: 'done' | 'waiting'
  canRestart?: true
  stopping?: true
  ronda?: RemoteRonda
}
/** One event of a process's history: what happened, when, by whom; the reason and the purpose as one line each. */
export interface RemoteProcEvent { kind: string; ts: string; by?: RemoteAuthor; run?: number; code?: number; cause?: string; action?: string; reason?: string; until?: string; purpose?: string }
export interface SlotActed { slot: RemoteSlot }
export interface RondaView { ronda: RemoteRonda | null; outcome?: 'created' | 'updated' | 'unchanged' | 'off' | 'was-off' }
export interface ProcsList { procs: RemoteProc[]; more: number }
export interface ProcInfo { proc: RemoteProc; events: RemoteProcEvent[] }
export interface ProcActed { proc: RemoteProc }
export interface ProcReleased { proc: RemoteProc; released: boolean }
/** A refusal "in use by another" (proc-in-use): the uses that refused it, as the app's board shows them. */
export interface InUseRefused { error: 'proc-in-use'; uses: RemoteUse[] }

/** Processes in one procs.list; past them `more` counts (READ_BODY_MAX holds this many cards with room). */
export const PROCS_LIST_MAX = 128
const PROC_EVENTS_MAX = 20
const PROC_EVENT_KINDS = [
  'registered', 'recipe-changed', 'adopted', 'started', 'start-failed', 'stop-requested', 'restart-requested', 'ended', 'forgotten', 'restored',
  'use-declared', 'use-released', 'use-expired', 'refused-in-use', 'forced',
] as const
const SLOT_STATUS = ['running', 'queued', 'starting', 'exited', 'unconfirmed', 'error'] as const
const SLOT_WANT = ['run', 'ended', 'asleep', 'suspended'] as const
const RONDA_OUTCOME = ['created', 'updated', 'unchanged', 'off', 'was-off'] as const
const GUARDED = ['stop', 'restart', 'forget'] as const

function remoteRonda(v: unknown): RemoteRonda | undefined {
  const r = rec(v)
  const intervalMs = int(r.intervalMs, 1)
  const nextAt = iso(r.nextAt)
  if (intervalMs === undefined || nextAt === undefined) return undefined
  return opt<RemoteRonda>({ intervalMs, nextAt }, {
    nudge: typeof r.nudge === 'string' && r.nudge !== '' ? line(r.nudge, 500) : undefined,
    criterion: typeof r.criterion === 'string' && r.criterion !== '' ? line(r.criterion, 500) : undefined,
    lastAt: iso(r.lastAt), due: r.due === true ? true : undefined, channel: oneOf(r.channel, ['listening', 'none'] as const),
  })
}

export function remoteSlot(v: unknown): RemoteSlot {
  const s = rec(v)
  return opt<RemoteSlot>(
    { slotId: idOf(s.slotId, 64), kind: typeof s.kind === 'string' && KIND_RE.test(s.kind) ? s.kind : '', status: oneOf(s.status, SLOT_STATUS) ?? '' },
    {
      name: typeof s.name === 'string' && s.name !== '' ? name64(s.name) : undefined, want: oneOf(s.want, SLOT_WANT),
      turn: s.turn === 'busy' ? 'busy' : undefined, attention: oneOf(s.attention, ['done', 'waiting'] as const),
      canRestart: s.canRestart === true ? true : undefined, stopping: s.stopping === true ? true : undefined, ronda: remoteRonda(s.ronda),
    },
  )
}

function remoteProcEvent(v: unknown): RemoteProcEvent | undefined {
  const e = rec(v)
  const kind = oneOf(e.kind, PROC_EVENT_KINDS)
  const ts = iso(e.ts)
  if (!kind || !ts) return undefined
  // Never `before`/`after` (a recipe's change carries env values), `message`, `pid` or a path.
  return opt<RemoteProcEvent>({ kind, ts }, {
    by: author(e.by as AuthorSource | undefined), run: int(e.run), code: int(e.code, -0x8000_0000, 0xffff_ffff), cause: text(e.cause, 32),
    action: oneOf(e.action, GUARDED), reason: typeof e.reason === 'string' && e.reason !== '' ? line(e.reason, 200) : undefined,
    until: iso(e.until), purpose: typeof e.purpose === 'string' && e.purpose !== '' ? line(e.purpose, 200) : undefined,
  })
}

const procOf = (v: unknown): RemoteProc => remoteProc(rec(v) as unknown as ProcSource)

function slotActed(s: WriteSource): SlotActed { return { slot: remoteSlot(rec(s.answer).slot) } }
function rondaView(s: WriteSource): RondaView {
  const a = rec(s.answer)
  return opt<RondaView>({ ronda: remoteRonda(a.ronda) ?? null }, { outcome: oneOf(a.rondaOutcome, RONDA_OUTCOME) })
}
function procsList(s: WriteSource): ProcsList {
  const all = Array.isArray(rec(s.answer).procs) ? (rec(s.answer).procs as unknown[]) : []
  return { procs: all.slice(0, PROCS_LIST_MAX).map(procOf), more: Math.max(0, all.length - PROCS_LIST_MAX) }
}
function procInfo(s: WriteSource): ProcInfo {
  const a = rec(s.answer)
  const events = arr(Array.isArray(a.events) ? (a.events as unknown[]).slice(-PROC_EVENTS_MAX) : [], PROC_EVENTS_MAX)
  return { proc: procOf(a.proc), events: events.map(remoteProcEvent).filter((e): e is RemoteProcEvent => e !== undefined) }
}
function procActed(s: WriteSource): ProcActed { return { proc: procOf(rec(s.answer).proc) } }
function procReleased(s: WriteSource): ProcReleased { return { proc: procOf(rec(s.answer).proc), released: rec(s.answer).released === true } }
const forgot = (_: WriteSource): Record<string, never> => ({})
/** An act the app did (RR5 5.1): done or already so, and a new desk's id; nothing else of the app's answer. */
const appActed = (s: WriteSource): AppActAnswer => appActAnswer(s.answer)
/** "+ Novo" (RR5 5.3): the choices without a path, and a new slot by its id alone. */
const createOptions = (s: WriteSource): CreateOptions => createOptionsView(s.answer)
const slotCreated = (s: WriteSource): CreateSlotAnswer => createSlotAnswer(s.answer)

/**
 * The body of a new process refused for its variables (RR5 5.5): the names that look like a secret, so the screen says
 * which ones go in the command itself (`dotenvx run -- …`). Names only, of the form a name takes; never a value.
 */
export function secretEnvBody(names: readonly string[]): Bytes {
  return encode({ error: 'secret-env', names: names.filter((n) => ENV_NAME_RE.test(n)).slice(0, ENV_MAX) })
}

/** The body of a refusal "in use by another": the uses of others the board shows (the person's own never refuses her). */
export function inUseBody(uses: readonly unknown[]): Bytes {
  const body: InUseRefused = { error: 'proc-in-use', uses: remoteUses(uses) }
  return encode(body)
}

// ---- peeking at a terminal (RR6 6.2, fio-spec 19) ------------------------------------------------------------------
// Only numbers and a closed word leave here: the pane's bytes go as BIN frames on the stream, sealed for the device, and
// never through a projector, a log or the audit.

/** A terminal's size as a device may draw it (a PTY is never larger than this in either direction). */
const PEEK_SIZE_MAX = 2000
const sizeOf = (v: unknown, fallback: number): number => int(v, 1, PEEK_SIZE_MAX) ?? fallback
const streamOf = (v: unknown): number => int(v, 1, 0xffff_ffff) ?? 0

/** The answer of `peek.terminal.open`: the stream, the pane's size now, and the number of the last keys this terminal session had taken (0: none). */
export interface PeekOpened { stream: number; cols: number; rows: number; seq: number }
export interface PeekInputTaken { seq: number }
/** `peek.terminal.screen`: the size; `reset` when a new screen follows on the stream. */
export interface PeekScreen { stream: number; cols: number; rows: number; reset?: true }
export interface PeekClosed { stream: number; why: PeekClosedWhy }

function peekOpened(s: { stream: number; cols: number; rows: number; seq: number }): PeekOpened {
  return { stream: streamOf(s.stream), cols: sizeOf(s.cols, 80), rows: sizeOf(s.rows, 24), seq: int(s.seq, 0, PEEK_SEQ_MAX) ?? 0 }
}
const peekInputTaken = (s: { seq: number }): PeekInputTaken => ({ seq: int(s.seq, 0, PEEK_SEQ_MAX) ?? 0 })
function peekScreen(s: { stream: number; cols: number; rows: number; reset?: boolean }): PeekScreen {
  return opt<PeekScreen>({ stream: streamOf(s.stream), cols: sizeOf(s.cols, 80), rows: sizeOf(s.rows, 24) }, { reset: s.reset === true ? true : undefined })
}
const peekClosed = (s: { stream: number; why: PeekClosedWhy }): PeekClosed => ({ stream: streamOf(s.stream), why: oneOf(s.why, PEEK_CLOSED_WHY) ?? 'gone' })

/** The body of keys refused for their number: the one the house expects next, so the device sends from there. */
export function outOfOrderBody(expect: number): Bytes {
  return encode({ error: 'out-of-order', expect: int(expect, 1, PEEK_SEQ_MAX) ?? 1 })
}

/**
 * The answer of `peek.agent.last-answer` (RR6 6.4): the text of the agent's last answer as PLAIN text (the device draws it
 * with `textContent`, never as markup). It goes through the floor of every text of the house: no controls but the line
 * breaks, no bidi marks nor zero-width characters (`multiline`), the machine's home folder as `~` (`pathsOut`), and a ceiling
 * (`cut` says it was cut). `none`: the agent has no answer yet (or none that can be read).
 */
export interface LastAnswerBody { none?: true; text?: string; at?: string; source?: string; stale?: true; cut?: true }
export interface LastAnswerSource { answer: unknown; home?: string }
function lastAnswer(s: LastAnswerSource): LastAnswerBody {
  const a = rec(s.answer)
  const clean = typeof a.text === 'string' ? multiline(pathsOut(a.text, s.home)).replace(/\s+$/, '') : ''
  if (a.none === true || clean.trim() === '') return { none: true }
  const cut = clean.length > LAST_ANSWER_MAX_CHARS
  let text = cut ? clean.slice(0, LAST_ANSWER_MAX_CHARS) : clean
  // A cut in the middle of a pair would leave half of it, which has no UTF-8 of its own.
  if (cut && /[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1)
  return opt<LastAnswerBody>({ text }, { at: iso(a.at), source: line(a.source, 24) || undefined, stale: a.stale === true ? true : undefined, cut: cut ? true : undefined })
}

/**
 * A photo of a browser tab (RR6, fio-spec 21): its id at the portal, the size its own JPEG header says, its bytes, and the
 * first chunk (base64url); `more` when the rest comes by `peek.browser.part`. Nothing of the page but the image.
 */
export interface BrowserShotBody { shot: string; width: number; height: number; size: number; data: string; more?: true }
export interface BrowserShotSource { shot: string; width: number; height: number; size: number; data: string; more: boolean }
const SHOT_ID_BODY_RE = /^[0-9a-f]{16}$/
function browserShot(s: BrowserShotSource): BrowserShotBody {
  return opt<BrowserShotBody>(
    { shot: SHOT_ID_BODY_RE.test(s.shot) ? s.shot : '', width: int(s.width) ?? 0, height: int(s.height) ?? 0, size: int(s.size) ?? 0, data: B64URL_BODY_RE.test(s.data) ? s.data : '' },
    { more: s.more ? true : undefined },
  )
}
/** One more chunk of a photo, from `offset`. */
export interface BrowserPartBody { offset: number; data: string }
function browserPart(s: BrowserPartBody): BrowserPartBody {
  return { offset: int(s.offset) ?? 0, data: B64URL_BODY_RE.test(s.data) ? s.data : '' }
}

const empty = (_: Record<string, never>): Record<string, never> => ({})
/** The projector of an op that has no handler yet: its source is `never`, so no result of it can be built. */
const unbuilt = (src: never): never => src

/** The body of each op's result. Total over the ops: a new op without a projector does not compile. */
export const RESULTS = {
  'session.info': sessionInfo,
  'admit.renew': admitRenewed,
  'uv.challenge': uvChallenged,
  'uv.assert': presenceState,
  'uv.register': presenceState,
  'device.revoke-self': empty,
  'session.lock': presenceState,
  'house.key-rotate.ack': unbuilt,
  'session.visible': empty,
  'attention.list': attentionList,
  'attention.watch': attentionList,
  'attention.push-key': pushKey,
  'attention.push-on': pushState,
  'attention.push-off': pushState,
  'channels.marks': channelsMarks,
  'channels.page': channelsPage,
  'channels.say': said,
  'channels.react': reacted,
  'channels.vote': voted,
  'channels.poll': pollOpened,
  'channels.seen': seenMark,
  'channels.file': fileChunk,
  'channels.upload': uploaded,
  'channels.upload-cancel': empty,
  'channels.create': channelMade,
  'channels.join': channelAlready,
  'channels.remove': channelActed,
  'channels.mute': channelAlready,
  'channels.unmute': channelAlready,
  'channels.close': channelActed,
  'channels.reopen': channelActed,
  'channels.rename': channelRenamed,
  'channels.give': channelRenamed,
  'users.card': userCard,
  'channels.poll-close': pollClosedState,
  'channels.star': channelStarred,
  'regency.tree': regencyTree,
  'agents.stop': slotActed,
  'agents.start': slotActed,
  'agents.restart': slotActed,
  'agents.rename': slotActed,
  'agents.forget': forgot,
  'ronda.get': rondaView,
  'ronda.set': rondaView,
  'ronda.off': rondaView,
  'procs.list': procsList,
  'procs.info': procInfo,
  'procs.start': procActed,
  'procs.stop': procActed,
  'procs.stop-force': procActed,
  'procs.restart': procActed,
  'procs.restart-force': procActed,
  'procs.use': procActed,
  'procs.release': procReleased,
  'procs.forget': forgot,
  'procs.forget-force': forgot,
  'procs.new': procActed,
  'desks.hibernate': appActed,
  'desks.wake': appActed,
  'desks.create': appActed,
  'desks.rename': appActed,
  'desks.color': appActed,
  'desks.close': appActed,
  'panes.hibernate': appActed,
  'panes.wake': appActed,
  'panes.suspend': appActed,
  'panes.move': appActed,
  'panes.close': appActed,
  'panes.label': appActed,
  'closed.reopen': appActed,
  'closed.forget': appActed,
  'owners.give': appActed,
  'owners.revoke': appActed,
  'owners.take': appActed,
  'owners.return': appActed,
  'create.options': createOptions,
  'create.agent': slotCreated,
  'create.agent-unrestricted': slotCreated,
  'create.terminal': slotCreated,
  'create.note': appActed,
  'create.browser': appActed,
  'peek.terminal.open': peekOpened,
  'peek.terminal.close': empty,
  'peek.terminal.input': peekInputTaken,
  'peek.proc.open': peekOpened,
  'peek.proc.close': empty,
  'peek.agent.last-answer': lastAnswer,
  'peek.browser.shot': browserShot,
  'peek.browser.part': browserPart,
  'device.list': unbuilt,
  'device.revoke': empty,
  'chats.catalog': chatsCatalog,
  'chats.list': chatsList,
  'direct.open': directOpened,
  'direct.close': empty,
  'direct.read': directPage,
  'direct.card': directCard,
  'direct.send': directSent,
  'direct.answer': directAnswered,
  'issues.list': issuesList,
  'issues.read': issueDoc,
  'issues.activity': issueActivity,
  'issues.set': issueActed,
  'issues.resolve': issueActed,
  'issues.approve': issueActed,
  'issues.return': issueActed,
  'issues.close': issueActed,
  'issues.reopen': issueActed,
  'boards.list': boardsList,
  'boards.read': boardRead,
  'boards.issues': boardIssues,
  'boards.more': boardMore,
  'boards.act': boardActed,
  'efforts.list': effortsList,
  'efforts.read': effortRead,
  'efforts.activity': effortActivity,
  'efforts.answer': effortAnswered,
  'notes.list': notesList,
  'notes.read': noteRead,
  'notes.write': noteWritten,
} as const satisfies { readonly [K in OpName]: (src: never) => unknown }

/** The body of each event. Total over the events. */
export const EVENTS = {
  'attention.changed': attentionList,
  'channels.changed': channelsChanged,
  'regency.changed': regencyChanged,
  'peek.terminal.screen': peekScreen,
  'peek.terminal.closed': peekClosed,
  'chats.changed': chatsChanged,
  'direct.events': directEventsEvt,
  'direct.card': directCardEvt,
  'direct.reset': directResetEvt,
  'items.changed': itemsChanged,
} as const satisfies { readonly [K in EvtName]: (src: never) => unknown }

export type ResultSource<K extends OpName> = Parameters<(typeof RESULTS)[K]>[0]
export type EventSource<K extends EvtName> = Parameters<(typeof EVENTS)[K]>[0]

const encode = (v: unknown): Bytes => utf8(JSON.stringify(v))

/** The plaintext body of a successful RES for `op`, through its projector. */
export function resultBody<K extends OpName>(op: K, src: ResultSource<K>): Bytes {
  return encode((RESULTS[op] as (s: ResultSource<K>) => unknown)(src))
}

/** The plaintext body of an EVT, through its projector. */
export function eventBody<K extends EvtName>(evt: K, src: EventSource<K>): Bytes {
  return encode((EVENTS[evt] as (s: EventSource<K>) => unknown)(src))
}

/** The body of a refusal or failure: only a known code, else `failed`. */
export function errorBody(code: ErrorCode): Bytes {
  return encode({ error: (ERROR_CODES as readonly string[]).includes(code) ? code : 'failed' })
}

/** The body of an answer that carries nothing (a refusal by status alone). */
export const emptyBody = (): Bytes => encode({})
