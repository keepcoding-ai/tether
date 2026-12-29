// The reach of the `remote` client on the pipe (rule 3; RR3 gate B-8): the ONE source both sides read. The portal
// (src/remoted/gate.ts re-exports it, src/remoted/reads.ts sends by it) and tetherd (src/daemon/server.ts refuses by it)
// take the same tables, so what the portal may send and what tetherd lets through cannot drift apart. Type imports, and one
// pure rule (./recipe.ts, the recipe a `remote` client may send): tetherd loads nothing else of the portal with it.
//
// Every message type a client may send tetherd is classified here, and the type is a mapped type over the pipe's union,
// so a new message type of src/daemon/protocol.ts does not compile until it is classified. `op`: some line of the table
// may emit it; `ext-read`: only `ext-request`, and only as one of the pairs (extension, request) of the remote's reach
// (EXT_READS, EXT_WRITES); `observe`: `attach` only as an observer, its `detach`, and `input` only into a slot the same
// connection observes (REMOTE_OBSERVE_ARGS); `portal`: only the portal's own client sends it, to keep its views, never on a
// device's behalf; `never`: no remote path reaches it, and tetherd refuses it to a `remote` client.
import { AFAR_ARGS, AFAR_PIPE, AFAR_READS, AFAR_WRITES } from '../remote/afar/index.ts'
import type { OP_TABLE } from '../remote/scopes.ts'
import type { ClientMessage } from '../daemon/protocol.ts'
import type { OpName } from '../remote/index.ts'
import { remoteRecipeOk } from './recipe.ts'
import { LAST_ANSWER_REQUEST, PEEK_PROC_NAME_RE } from '../remote/peek.ts'
import { SHOT_REQUEST } from '../remote/peek-browser.ts'
import { DIRECT_REQUEST } from '../remote/direct.ts'
import { ITEMS_EXT, ITEMS_REQUEST } from '../remote/items.ts'

export type PipeType = ClientMessage['t']
export type PipeReach = 'op' | 'ext-read' | 'observe' | 'portal' | 'never'

/** The classes of the types before the screen afar, whose families open theirs in src/remote/afar/ (PIPE_REACH below). */
const BASE_REACH = {
  // The portal's own client: its handshake and the list that feeds the attention view.
  'auth': 'portal', 'hello': 'portal', 'list': 'portal',
  'probe': 'never', 'perf': 'never', 'sessions-summary': 'never', 'sessions-query': 'never', 'context': 'never', 'debug-block': 'never', 'agent-names': 'never',
  // The management acts (RR5 5.2, class `op`): sent only as REMOTE_ACT_ARGS (below) lets each one be built.
  'start': 'op', 'stop': 'op', 'forget': 'op', 'rename-slot': 'op', 'restart': 'op',
  'create': 'never', 'read-screen': 'never', 'resize': 'never',
  // Peeking at a terminal (RR6 6.1, class `observe`): attach only with `observe` (REMOTE_OBSERVE_ARGS below), so a device
  // reads the pane and never sets its size; `resize` stays `never`. Typing from afar (RR6 6.2) is `input` below.
  'attach': 'observe', 'detach': 'observe',
  'set-want': 'never', 'set-slot-identity': 'never', 'set-slot-labels': 'never', 'shutdown': 'never', 'handoff': 'never',
  'agents-reload': 'never', 'profiles-list': 'never', 'profile-save': 'never', 'profile-delete': 'never', 'set-profile': 'never',
  'seen': 'never', 'unseen': 'never', 'desk-map': 'never', 'desks-get': 'never', 'place-for-agent': 'never', 'habits': 'never', 'habit': 'never', 'habits-apply': 'never', 'agent-opened': 'never',
  'decision-hold': 'never', 'decision-release': 'never', // the app's own screen
  'functions-offer': 'never', 'function-result': 'never', // the app's own functions
  'being-list': 'never', 'being-add': 'never', 'being-remove': 'never', 'being-renew': 'never', 'being-reach': 'never', 'being-home': 'never', // who may touch this machine's tether is decided on it
  'user-card': 'op', 'user-card-set': 'never', // a card is read from afar (op `users.card`) and written only on the machine
  // Tunnels (rule 4): a remote op never carries another type inside its body. An extension request that is exposed gets its
  // own op, and `ext-request` reaches tetherd only as one pair of the reach (below): every other one stays without a path.
  'ext-request': 'ext-read',
  'verb-list': 'never', 'verb': 'never', 'object-get': 'never', 'object-set': 'never',
  'pause-start': 'never', 'pause-get': 'never', 'pause-remove': 'never', 'pause-cancel': 'never', 'pause-resume': 'never', 'pause-more-answer': 'never',
  'ronda-set': 'op', 'ronda-get': 'op', 'ronda-off': 'op',
  'proc-list': 'op', 'proc-info': 'op', 'proc-start': 'op', 'proc-stop': 'op', 'proc-restart': 'op',
  'proc-forget': 'op', 'proc-use': 'op', 'proc-release': 'op', 'proc-lease': 'never',
  'proc-adopt': 'never', 'proc-ports': 'never', 'proc-memory': 'never', 'proc-note': 'never', 'proc-wait': 'never', 'proc-unwait': 'never',
  'proc-seen': 'never', 'proc-host': 'never', 'proc-host-stop': 'never',
  // The person's reserve of deleted processes is the app's alone (server.ts appOnly): no remote path.
  'proc-resources': 'never', 'proc-problems': 'never', 'proc-problem': 'never', 'proc-reserved': 'never', 'proc-restore': 'never', 'proc-empty': 'never',
  // A process's record, read only (RR6 6.4): `proc-attach` gives the run's scrollback and then its output, `proc-detach`
  // lets go. There is no message that writes to a process, so the class holds only what reads (REMOTE_OBSERVE_ARGS: the name, nothing else).
  'proc-attach': 'observe', 'proc-detach': 'observe',
  // The person types from afar (RR6 6.2): `input` only into a slot this same connection observes (tetherd checks its own
  // list of who observes what, src/daemon/server.ts), with nothing in the message but the slot and the keys. `typed` is of a
  // `direct` client that already wrote to the pane's host: the portal is never one.
  'input': 'observe', 'typed': 'never',
} as const satisfies { readonly [T in PipeType]: PipeReach }
/** Every message type of the pipe, classified. Total: a type of the pipe without a key here does not compile. */
export const PIPE_REACH = { ...BASE_REACH, ...AFAR_PIPE } as const satisfies { readonly [T in PipeType]: PipeReach }

/** Every pipe type a line of the table may emit is a type of the pipe (a misspelt or removed type does not compile). */
type EmittedByOps = (typeof OP_TABLE)[OpName]['pipe'][number]
const emittedArePipeTypes: [EmittedByOps] extends [PipeType] ? true : false = true
void emittedArePipeTypes

// ---- the class `ext-read`: the extension requests a device may reach, listed by name ------------------------------

type Lines = { readonly [name: string]: { readonly mutates: boolean; readonly gesture: boolean; readonly pipe: readonly string[] } }
/** The lines of a table that emit `ext-request`. */
export type ExtRequestLinesOf<T extends Lines> = { [K in keyof T]: 'ext-request' extends T[K]['pipe'][number] ? K : never }[keyof T]
/** The lines of a table that may hold a pair: they emit `ext-request`, change no state and are no gesture. */
export type ExtReadLinesOf<T extends Lines> = {
  [K in keyof T]: T[K] extends { readonly mutates: false; readonly gesture: false } ? (K extends ExtRequestLinesOf<T> ? K : never) : never
}[keyof T]
export type ExtReadOp = ExtReadLinesOf<typeof OP_TABLE>

type WriteLines = { readonly [name: string]: { readonly mutates: boolean; readonly gesture: boolean; readonly scope: string; readonly presence: string; readonly pipe: readonly string[] } }
/**
 * The lines of a table that may hold a write pair: they emit `ext-request`, change state, are of a scope family (never the
 * session's, which is what stays when a session is locked) and need the session unlocked at least.
 */
export type ExtWriteLinesOf<T extends WriteLines> = {
  [K in keyof T]: T[K] extends { readonly mutates: true; readonly scope: Exclude<T[K]['scope'], 'session'>; readonly presence: 'unlocked' | 'window' | 'per-act' }
    ? (K extends ExtRequestLinesOf<T> ? K : never) : never
}[keyof T]
export type ExtWriteOp = ExtWriteLinesOf<typeof OP_TABLE>
/**
 * Every line that emits `ext-request` is a read (no state, no gesture) or a write (state, a scope family, unlocked or
 * stronger), never anything in between: a gesture that changes nothing, a write of the session family or a write a locked
 * session could send does not compile. (RR4 4.2a lifted the guard that allowed reads only; this one replaces it.)
 */
const extRequestReadsOrWrites: [ExtRequestLinesOf<typeof OP_TABLE>] extends [ExtReadOp | ExtWriteOp] ? true : false = true
void extRequestReadsOrWrites
/** No line is both: a pair is read-only or a write by its line, never by the pair's name. */
const readsAreNotWrites: [ExtReadOp & ExtWriteOp] extends [never] ? true : false = true
void readsAreNotWrites

/** One request of a daemon extension: the extension and the request's name, exactly as tetherd registers them. */
export interface ExtPair { readonly ext: string; readonly name: string }
/** The Regency's bridge of acts to the app (extensions/regency/daemon.ts; the name is src/remote/app-acts.ts APP_ACT_REQUEST). */
const REGENCY_ACT = { ext: 'regency', name: 'act' } as const
/** The Regency's creation of a slot in a desk (extensions/regency/daemon.ts; the name is src/remote/create.ts CREATE_REQUEST). */
const REGENCY_CREATE = { ext: 'regency', name: 'create' } as const
/** A pair on a line that only reads. */
export type ExtReadPair = ExtPair

/**
 * The closed list of the extension reads a device may reach, by the line of the table that reaches each one. Total both
 * ways by type: a line that emits `ext-request` without a pair, a pair without a line, and a pair on a line that changes
 * state do not compile. The device never names the extension nor the request: the portal takes them from here by the op
 * the gate already checked, and test/unit/remote.scopes.test.ts proves on the daemon halves that each pair only reads.
 */
export const EXT_READS = {
  'channels.marks': { ext: 'channels', name: 'marks' },
  'channels.page': { ext: 'channels', name: 'history' },
  // A file of a line (step 4.3): the line itself, one line of history, read to find the path the device never names.
  'channels.file': { ext: 'channels', name: 'history' },
  'regency.tree': { ext: 'regency', name: 'tree.read' },
  // "+ Novo" from afar (RR5 5.3): the choices (src/remote/create.ts CREATE_OPTIONS_REQUEST).
  'create.options': { ext: 'regency', name: 'create.options' },
  // An agent's last answer (RR6 6.4): one read of the `for-agents` extension, which clears no attention and writes nothing.
  'peek.agent.last-answer': { ext: 'for-agents', name: LAST_ANSWER_REQUEST },
  // A photo of a browser tab (RR6, fio-spec 21): the Regency hands it to the app over its bridge; only an image comes back.
  'peek.browser.shot': { ext: 'regency', name: SHOT_REQUEST },
  // The pocket app's chats (M2): the channels and broadcasts of the list are the marks' rows, the same shared read.
  'chats.list': { ext: 'channels', name: 'marks' },
  // The Direto from afar (tether de bolso): the for-agents extension's own requests, whose gate takes `app` and `remote`
  // (extensions/for-agents/daemon/direct.ts). Opening and closing move a reader of the feed at tetherd and nothing else: the
  // portal holds one per (device, slot) and lets it go itself (src/remoted/direct.ts).
  'direct.open': { ext: 'for-agents', name: DIRECT_REQUEST.open },
  'direct.close': { ext: 'for-agents', name: DIRECT_REQUEST.close },
  'direct.read': { ext: 'for-agents', name: DIRECT_REQUEST.read },
  'direct.card': { ext: 'for-agents', name: DIRECT_REQUEST.card },
  // Issues, boards and efforts from afar (tether de bolso, item 5): the screen's own reads of each extension, whose gate takes
  // `app` and `remote` (extensions/{issues,boards,efforts}/daemon/requests.ts). Never `path`, the attachments, the folders.
  'issues.list': { ext: ITEMS_EXT.issues, name: ITEMS_REQUEST['issues.list'] },
  'issues.read': { ext: ITEMS_EXT.issues, name: ITEMS_REQUEST['issues.read'] },
  'issues.activity': { ext: ITEMS_EXT.issues, name: ITEMS_REQUEST['issues.activity'] },
  'boards.list': { ext: ITEMS_EXT.boards, name: ITEMS_REQUEST['boards.list'] },
  'boards.read': { ext: ITEMS_EXT.boards, name: ITEMS_REQUEST['boards.read'] },
  'boards.issues': { ext: ITEMS_EXT.boards, name: ITEMS_REQUEST['boards.issues'] },
  'boards.more': { ext: ITEMS_EXT.boards, name: ITEMS_REQUEST['boards.more'] },
  'efforts.list': { ext: ITEMS_EXT.efforts, name: ITEMS_REQUEST['efforts.list'] },
  'efforts.read': { ext: ITEMS_EXT.efforts, name: ITEMS_REQUEST['efforts.read'] },
  'efforts.activity': { ext: ITEMS_EXT.efforts, name: ITEMS_REQUEST['efforts.activity'] },
  // The notes and previews open in a pane (tether de bolso, item 6): the note's daemon half, by the pane's id (never a path).
  'notes.list': { ext: ITEMS_EXT.notes, name: ITEMS_REQUEST['notes.list'] },
  'notes.read': { ext: ITEMS_EXT.notes, name: ITEMS_REQUEST['notes.read'] },
  ...AFAR_READS,
} as const satisfies { readonly [K in ExtReadOp]: ExtReadPair }

/**
 * The extension writes a device may reach, by the line that reaches each one: total by type over ExtWriteOp, as EXT_READS
 * is over ExtReadOp. One line per write. The channels' first five are the person's speech (requests.ts gate `person`), the
 * next eight her managing the channel (gate `manager`, RR5), and `star` her own preference; the gates take `app` and `remote`, and
 * test/unit/ext.channels-person.test.ts keeps these lists and those gates in step.
 */
export const EXT_WRITES = {
  'channels.say': { ext: 'channels', name: 'say' },
  'channels.react': { ext: 'channels', name: 'react' },
  'channels.vote': { ext: 'channels', name: 'vote' },
  'channels.poll': { ext: 'channels', name: 'poll' },
  'channels.seen': { ext: 'channels', name: 'seen' },
  'channels.create': { ext: 'channels', name: 'create' },
  'channels.join': { ext: 'channels', name: 'join' },
  'channels.remove': { ext: 'channels', name: 'remove' },
  'channels.mute': { ext: 'channels', name: 'mute' },
  'channels.unmute': { ext: 'channels', name: 'unmute' },
  'channels.close': { ext: 'channels', name: 'close' },
  'channels.reopen': { ext: 'channels', name: 'reopen' },
  'channels.rename': { ext: 'channels', name: 'rename' },
  'channels.give': { ext: 'channels', name: 'give' },
  'channels.poll-close': { ext: 'channels', name: 'poll-close' },
  'channels.star': { ext: 'channels', name: 'star' },
  // The gestures only the app knows (RR5 5.1): ONE request of the Regency, `act`, whose args are the act of the op, built
  // and taken by the closed list of src/remote/app-acts.ts (APP_ACT_FIELDS, field by field; tetherd refuses anything else
  // from `remote` in extensions/regency/daemon.ts). The op decides the act, never the device.
  'desks.hibernate': REGENCY_ACT, 'desks.wake': REGENCY_ACT, 'desks.create': REGENCY_ACT, 'desks.rename': REGENCY_ACT,
  'desks.color': REGENCY_ACT, 'desks.close': REGENCY_ACT,
  'panes.hibernate': REGENCY_ACT, 'panes.wake': REGENCY_ACT, 'panes.suspend': REGENCY_ACT, 'panes.move': REGENCY_ACT, 'panes.close': REGENCY_ACT, 'panes.label': REGENCY_ACT,
  'closed.reopen': REGENCY_ACT, 'closed.forget': REGENCY_ACT,
  'owners.give': REGENCY_ACT, 'owners.revoke': REGENCY_ACT, 'owners.take': REGENCY_ACT, 'owners.return': REGENCY_ACT,
  // "+ Novo" from afar (RR5 5.3): an agent or a terminal tetherd creates alone (src/remote/create.ts CREATE_REQUEST, the act
  // taken field by field by parseCreateSlot); a note or a tab the app makes, through the bridge of acts.
  'create.agent': REGENCY_CREATE, 'create.agent-unrestricted': REGENCY_CREATE, 'create.terminal': REGENCY_CREATE,
  'create.note': REGENCY_ACT, 'create.browser': REGENCY_ACT,
  // The Direto from afar: the person's text and her answer, typed by the engine's conductor as on the machine.
  'direct.send': { ext: 'for-agents', name: DIRECT_REQUEST.send },
  'direct.answer': { ext: 'for-agents', name: DIRECT_REQUEST.answer },
  // Issues and efforts from afar: the person's small set of acts, the same requests her screen sends.
  'issues.set': { ext: ITEMS_EXT.issues, name: ITEMS_REQUEST['issues.set'] },
  'issues.resolve': { ext: ITEMS_EXT.issues, name: ITEMS_REQUEST['issues.resolve'] },
  'issues.approve': { ext: ITEMS_EXT.issues, name: ITEMS_REQUEST['issues.approve'] },
  'issues.return': { ext: ITEMS_EXT.issues, name: ITEMS_REQUEST['issues.return'] },
  'issues.close': { ext: ITEMS_EXT.issues, name: ITEMS_REQUEST['issues.close'] },
  'issues.reopen': { ext: ITEMS_EXT.issues, name: ITEMS_REQUEST['issues.reopen'] },
  // A card moved on a board: the boards' `act`, whose `do` the daemon limits for `remote` (extensions/boards/daemon/requests.ts).
  'boards.act': { ext: ITEMS_EXT.boards, name: ITEMS_REQUEST['boards.act'] },
  'efforts.answer': { ext: ITEMS_EXT.efforts, name: ITEMS_REQUEST['efforts.answer'] },
  // A note's text from afar, only over the `base` the device read (extensions/note/daemon.ts refuses `conflict` otherwise).
  'notes.write': { ext: ITEMS_EXT.notes, name: ITEMS_REQUEST['notes.write'] },
  ...AFAR_WRITES,
} as const satisfies { readonly [K in ExtWriteOp]: ExtPair }

/** The pair of a read line, or undefined for a name that has none (every request outside the list stays `never`). */
export const extReadOf = (op: string): ExtReadPair | undefined =>
  Object.hasOwn(EXT_READS, op) ? EXT_READS[op as ExtReadOp] : undefined

/** The pair of a write line, or undefined for a name that has none. */
export const extWriteOf = (op: string): ExtPair | undefined =>
  Object.hasOwn(EXT_WRITES, op) ? EXT_WRITES[op as ExtWriteOp] : undefined

// ---- what tetherd lets a `remote` client send ----------------------------------------------------------------------

/** Every pair a `remote` client may send as `ext-request`: the reads and the writes of the reach, nothing else. */
export const REMOTE_EXT_PAIRS: readonly ExtPair[] = Object.freeze([...Object.values(EXT_READS), ...Object.values(EXT_WRITES as Record<string, ExtPair>)])

const pairKey = (ext: string, name: string): string => `${ext}\u0000${name}`
const REMOTE_EXT_KEYS: ReadonlySet<string> = new Set(REMOTE_EXT_PAIRS.map((p) => pairKey(p.ext, p.name)))

/** Whether a `remote` client may send a message of type `t` at all (a type PIPE_REACH does not list is refused). */
export const remoteMaySend = (t: unknown): boolean =>
  typeof t === 'string' && Object.hasOwn(PIPE_REACH, t) && PIPE_REACH[t as PipeType] !== 'never'

// ---- the class `op`: the management acts (RR5 5.2), each type with the only fields a `remote` client may put in it ----

/** The pipe types of the class `op`. */
export type OpPipeType = { [T in PipeType]: (typeof PIPE_REACH)[T] extends 'op' ? T : never }[PipeType]
/**
 * What a field of an `op` message may hold from a `remote` client: `string` any text (tetherd checks and folds it itself),
 * a span of time (`ms`), or the closed list of its values. A field absent from the type's rule is refused, so a `remote` never sends `by` (it
 * would speak as an agent's panel), a recipe outside the form of "Novo processo" (`recipe`), a wait, a `force` on start, or a
 * `why` other than `end`.
 */
type ArgRule = 'string' | 'recipe' | 'keys' | 'ms' | readonly (string | boolean)[]
/**
 * The most one `input` of a `remote` client may carry (rule `keys`), in UTF-16 units: the portal takes at most
 * PEEK_INPUT_MAX_BYTES of UTF-8 from a device in one message (src/remote/peek.ts), which never has more units than bytes.
 */
export const REMOTE_INPUT_MAX = 4096
/** A span a `remote` client may ask for (rule `ms`): whole milliseconds, a second to an hour. */
export const REMOTE_MS_MIN = 1_000
export const REMOTE_MS_MAX = 3_600_000
export const remoteMsOk = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= REMOTE_MS_MIN && v <= REMOTE_MS_MAX
/**
 * Total by type over the class: a type marked `op` without its rule, or a rule for a type outside the class, does not
 * compile. The portal builds its messages by src/remote/manage.ts and checks them here before sending (the same function
 * tetherd refuses by), so the two cannot drift; test/unit/daemon.remote-reach.test.ts proves the parity on a real pipe.
 */
export const REMOTE_ACT_ARGS = {
  'stop': { slotId: 'string', why: ['end'] },
  'start': { slotId: 'string', choice: ['resume', 'new'] },
  'restart': { slotId: 'string' },
  'rename-slot': { slotId: 'string', name: 'string' },
  'forget': { slotId: 'string' },
  'ronda-get': { slotId: 'string' },
  'ronda-set': { slotId: 'string', interval: 'string', nudge: 'string', criterion: 'string' },
  'ronda-off': { slotId: 'string', force: [true] },
  // The card of a user, read only (op `users.card`); absent, the person's.
  'user-card': { user: 'string' },
  'proc-list': {},
  'proc-info': { name: 'string' },
  // A recipe only of the form "Novo processo" from afar builds (RR5 5.5, ./recipe.ts remoteRecipeOk): the
  // portal sends it for a name no process has; never `force` over a busy port, never `info` nor a grace. With a recipe
  // the portal names the device that asks (`device`), and tetherd counts what each device creates (RR5 M-2).
  'proc-start': { name: 'string', recipe: 'recipe', device: 'string' },
  'proc-stop': { name: 'string', reason: 'string', force: 'string' },
  'proc-restart': { name: 'string', reason: 'string', force: 'string' },
  'proc-use': { name: 'string', duration: 'string', purpose: 'string' },
  'proc-release': { name: 'string' },
  'proc-forget': { name: 'string', force: 'string' },
  ...AFAR_ARGS,
} as const satisfies { readonly [T in OpPipeType]: Readonly<Record<string, ArgRule>> }

/**
 * Every type the management lines emit is of the class `op` (a line emitting a `never` type does not compile). The class
 * `observe` is the peek lines' (below), checked apart.
 */
type EmittedActs = Exclude<EmittedByOps, 'ext-request' | ObservePipeType>
const actsAreOps: [EmittedActs] extends [OpPipeType] ? ([OpPipeType] extends [EmittedActs] ? true : false) : false = true
void actsAreOps

/**
 * Whether a `remote` client may send this `op` message as it is: its type is of the class, and every field but `t` and `id`
 * is one its rule lists, with a value the rule allows. Checked by tetherd (src/daemon/server.ts) and by the portal before
 * the pipe (src/remoted/acts.ts).
 */
export function remoteMayAct(msg: Readonly<Record<string, unknown>>): boolean {
  const t = msg.t
  if (typeof t !== 'string' || !Object.hasOwn(REMOTE_ACT_ARGS, t)) return false
  return fieldsWithin(msg, REMOTE_ACT_ARGS[t as OpPipeType] as Readonly<Record<string, ArgRule>>)
}

/** Every field of `msg` but `t` and `id` is one the rule lists, with a value the rule allows. */
function fieldsWithin(msg: Readonly<Record<string, unknown>>, rule: Readonly<Record<string, ArgRule>>): boolean {
  for (const [k, v] of Object.entries(msg)) {
    if (k === 't' || k === 'id') continue
    if (!Object.hasOwn(rule, k)) return false
    const r = rule[k]!
    if (r === 'keys') { if (typeof v !== 'string' || v.length < 1 || v.length > REMOTE_INPUT_MAX) return false }
    else if (r === 'ms') { if (!remoteMsOk(v)) return false }
    else if (r === 'recipe' ? !remoteRecipeOk(v) : r === 'string' ? typeof v !== 'string' : !r.includes(v as string | boolean)) return false
  }
  return true
}

// ---- the class `observe`: peeking at a terminal (RR6 6.1) ----------------------------------------------------------

/** The pipe types of the class `observe`. */
export type ObservePipeType = { [T in PipeType]: (typeof PIPE_REACH)[T] extends 'observe' ? T : never }[PipeType]
/**
 * What a `remote` client may put in an `observe` message. `attach` carries `observe: true` and nothing else but the slot: no
 * `cols`/`rows` (a device never sets the PTY's size), and without `observe` it is refused. `input` carries the slot and the
 * keys (1 to REMOTE_INPUT_MAX units), never a `probe`; that the connection observes that slot is tetherd's own check, on the
 * list it keeps. Total by type over the class.
 */
export const REMOTE_OBSERVE_ARGS = {
  'attach': { slotId: 'string', observe: [true] },
  'detach': { slotId: 'string' },
  'input': { slotId: 'string', data: 'keys' },
  'proc-attach': { name: 'string' },
  'proc-detach': { name: 'string' },
} as const satisfies { readonly [T in ObservePipeType]: Readonly<Record<string, ArgRule>> }

/** The lines of the table of the terminal's scopes, and what they and the other lines emit. */
type PeekLine = { [K in OpName]: (typeof OP_TABLE)[K]['scope'] extends `peek:terminal:${string}` ? K : never }[OpName]
/** The terminal's lines emit the class `observe` and, for the one read of an answer, `ext-request` (a pair of EXT_READS). */
type EmittedByPeek = Exclude<(typeof OP_TABLE)[PeekLine]['pipe'][number], 'ext-request'>
type EmittedByOthers = (typeof OP_TABLE)[Exclude<OpName, PeekLine>]['pipe'][number]
/**
 * The class `observe` is exactly what the terminal's lines emit, and no line of another scope emits a type of it: a line
 * of management that attached or typed, or a peek line that reached an act, does not compile.
 */
const observeIsPeek: [EmittedByPeek] extends [ObservePipeType]
  ? ([ObservePipeType] extends [EmittedByPeek] ? ([Extract<EmittedByOthers, ObservePipeType>] extends [never] ? true : false) : false)
  : false = true
void observeIsPeek
/** Typing reaches the pipe only from a line of the write scope, under the elevation window, with an actId (fio-spec 7.3). */
type InputLine = { [K in OpName]: 'input' extends (typeof OP_TABLE)[K]['pipe'][number] ? K : never }[OpName]
const typingNeedsTheWindow: (typeof OP_TABLE)[InputLine] extends { readonly scope: 'peek:terminal:write'; readonly presence: 'window'; readonly mutates: true } ? true : false = true
void typingNeedsTheWindow

/**
 * Whether a `remote` client may send this `observe` message as it is: its fields by the rule, an `attach` always as an
 * observer, an `input` always with its slot and its keys.
 */
export function remoteMayObserve(msg: Readonly<Record<string, unknown>>): boolean {
  const t = msg.t
  if (typeof t !== 'string' || !Object.hasOwn(REMOTE_OBSERVE_ARGS, t)) return false
  if (t === 'attach' && msg.observe !== true) return false
  if (t === 'input' && (typeof msg.slotId !== 'string' || typeof msg.data !== 'string')) return false
  // A process's record: its name, in the form tetherd makes them (never a path, never another slot's key).
  if ((t === 'proc-attach' || t === 'proc-detach') && !(typeof msg.name === 'string' && PEEK_PROC_NAME_RE.test(msg.name))) return false
  return fieldsWithin(msg, REMOTE_OBSERVE_ARGS[t as ObservePipeType] as Readonly<Record<string, ArgRule>>)
}

/** Whether a `remote` client may send `ext-request` for this extension and request name. */
export const remoteMayRequest = (ext: unknown, name: unknown): boolean =>
  typeof ext === 'string' && typeof name === 'string' && REMOTE_EXT_KEYS.has(pairKey(ext, name))
