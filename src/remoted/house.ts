// The house side of the remote wire inside the portal (fio-spec 3, 4, 5, 7): the routes the relay opens on the house's
// socket, the session handshakes of paired devices (HouseHandshake), the one pairing ticket (HousePairing), the sessions
// per device, and the gate of each request by the operations table. Transport-agnostic: frames in (`onFrame`), frames out
// (`deps.send`), time by `tick(nowMs)`; the relay socket, the pipe and the registry's writer are the caller's.
//
// What a device can get in this milestone: the session family (session.info, admit.renew, device.revoke-self,
// session.lock), the presence ceremonies (uv.register in the pairing session, uv.challenge and uv.assert), attention.list
// / attention.watch, and device.revoke with its per-act proof. Every other line of the table answers `failed` with
// `not-implemented`, after the gate: nothing is ever forwarded to the pipe, and no pipe object leaves whole (every body of
// a RES or EVT is built by src/remote/projection.ts).
//
// A device that proved who it is is never refused nor cut for asking too much: its requests wait their turn (./queue.ts), and
// the gate decides again as each one starts.
//
// Presence (fio-spec 7.3, 7.4): the class of a device comes from the registry (a credential registered, and the origin of
// the PWA configured) and its state from the portal's memory (src/remoted/uv.ts), never from what the PWA says. Every
// proof is checked here against a challenge the portal computes, and one device verifies one proof at a time.
import { isAfarOp, type AfarOp } from '../remote/afar/index.ts'
import { afarFamilies, type AfarAnswer, type AfarEvtName, type AfarFamily, type AfarNews } from './afar/index.ts'
import {
  ActCache, ADMIT_TTL_S, CLOCK_SKEW_S, CLOSE, DENY_MAX, NOTICE, decodeOuter, decodeReq, encodeEvt, encodeOuter, encodeRes, fromB64url, fromHex,
  HousePairing, HouseHandshake, houseFingerprint, houseIdOf, issueAdmitTicket, keyIdOf, PairLockout, parseAdmitTicket,
  opByCode, opByName, parseJsonObject, parseKeyCert, PRESENCE, qrFragment, RES_STATUS, ROUTE_KIND,
  admitRenewKeyAllowed, b64url, paddedSize, randomBytes, sanitizeDeclaredName, toHex, WireError, PAIR_STATE, HB_INTERVAL_MS, SESSIONS_PER_DEVICE, EVT, SCOPE_FAMILIES, PERSON_TAB_SCOPE, TAB_PHOTO_SCOPES,
  assertionChallenge, registrationChallenge, verifyAssertion, verifyRegistration, WEBAUTHN_LIMITS,
  type Bytes, type CloseCode, type DeviceRecord, type EvtLine, type EvtName, type HouseHsEffect, type HousePairEffect, type OpLine, type OuterFrame, type Req,
  type PresenceContext, type Presence, type RelyingParty, type ResStatus, type RoleKey, type Session, type SessionEffect,
} from '../remote/index.ts'
import {
  emptyBody, errorBody, eventBody, PAGE_LINES_MAX, pushNotice, READ_BODY_MAX, regencyChanged, resultBody, USER_ID_MAX, type EventSource, type MarksSource, type RegencyChanged,
} from '../remote/projection.ts'
import type { PushKind } from '../remote/webpush.ts'
import type { PortalPush } from './push.ts'
import type { AttentionView } from './attention.ts'
import { isTalkRefusal, TALK_REFUSALS, talkArgs, type TalkOp } from '../remote/talk.ts'
import { EXT_READS, FRESH_PAIR_REGISTER_MS, gate, gateEvent, type GateVerdict, type ExtReadOp, type ExtWriteOp } from './gate.ts'
import { ItemsFeed, ReadFeeds } from './feeds.ts'
import { LIMITS, type Limits } from './limits.ts'
import { RequestQueue, type Outcome } from './queue.ts'
import { ReadError, SharedRead, type PipeReads } from './reads.ts'
import { PIPE_WRITE_TIMEOUT_MS, WriteError, type PipeWrites, type WriteFlight, type WriteOutcome } from './writes.ts'
import { ActError, PIPE_ACT_TIMEOUT_MS, type ActOutcome, type PipeActs } from './acts.ts'
import { ACT_REFUSALS, isActRefusal, isManageOp, manageArgs, type ManageOp } from '../remote/manage.ts'
import { APP_ACT_PORTAL_MS, APP_ACT_REFUSALS, appActArgs, isAppActOp, isAppActRefusal, type AppActOp } from '../remote/app-acts.ts'
import { CREATE_REFUSALS, createSlotAnswer, createSlotArgs, isCreateRefusal, isCreateSlotOp, type CreateSlotOp } from '../remote/create.ts'
import { chatDirectsKey, inUseBody, secretEnvBody, type ChatsCatalogSource } from '../remote/projection.ts'
import { procNewArgs } from './recipe.ts'
import { folderPathOf } from '../remote/create.ts'
import { linePathOf, type PortalFiles } from './files.ts'
import { cancelArgs, fileReadArgs, uploadArgs } from '../remote/files.ts'
import { issueTicket, revokedTickets, supersededAfterRenewal, ticketAlive, ticketIssuedAt, usableCredential, useTicket, type CredentialRow, type DenyRow, type LiveDevice, type PairBegun, type PairView, type PortalAsk, type PortalDevice, type PortalNote, type PortalStatus, type SessionEnded, type TicketRow } from './ipc.ts'
import { HouseCodes, waysView, type CodeKey } from './codes.ts'
import { defaultWays, isCodeProof, waysOf, type Way } from '../remote/index.ts'
import { challengeLive, DevicePresence, presenceClock, type PendingChallenge, type PresenceClock, type UvPurposeName } from './uv.ts'
import { decodeBin, encodeBin } from '../remote/index.ts'
import { outOfOrderBody } from '../remote/projection.ts'
import { decodePeekAck, peekCloseArgs, peekInputArgs, peekLastAnswerArgs, peekOpenArgs, peekProcOpenArgs, procKey, type PeekClosedWhy } from '../remote/peek.ts'
import { TerminalPeek, type PeekOpenRefusal, type PeekPipe, type PeekTimers } from './terminal.ts'
import { isShotCode, peekPartArgs, peekShotArgs, shotOf, type ShotCode, type ShotRequest } from '../remote/peek-browser.ts'
import { ShotKeeper } from './shots.ts'
import { DirectHolds, type DirectRequestFn } from './direct.ts'
import { DIRECT_EVENT, directArgs, type DirectOp } from '../remote/direct.ts'
import { itemsArgs, itemsChangedOf, itemsTarget, type ItemsChanged, type ItemsOp, type ItemsReadOp, type ItemsWriteOp } from '../remote/items.ts'
import { ITEMS_ERROR_CODES, ITEMS_NOT_FOUND_CODES, type ErrorCode } from '../remote/projection.ts'

/** The body of uv.register (two base64url strings within the caps of WEBAUTHN_LIMITS) fits in this, JSON included. */
export const UV_REGISTER_BODY_MAX = 8 * 1024
const b64Max = (bytes: number): number => Math.ceil((bytes * 4) / 3)
const HEX32 = /^[0-9a-f]{32}$/
/** A channel's id as the store makes them (`c_…`, `desk_…`): the only argument a page sends tetherd besides two numbers. */
const CHANNEL_ID = /^[\w.:-]{1,64}$/

/**
 * What one handler answers: the status, the body, and the audit's result when it says more than the status. `final: false`:
 * an answer the act cache must not keep for its actId (nothing was sent, or the outcome is not known yet; a write keeps
 * its real outcome itself, #extWrite).
 */
/** `late`: the device was answered by the deadline, and this is the act's real outcome when it comes (an audit `late:<result>`). */
/** `after`: what runs right after the answer was written to the device (a stream's first screen follows its open's answer). */
interface Served { status: ResStatus; bytes: Bytes; audit?: string; target?: string; final?: false; late?: Promise<string>; after?: () => void
  /** An accepted act of a gesture line that is not a new gesture of the person (a reopen), so the idle clock is not reset. */
  noGesture?: boolean }
/** The audit's target of an act, when it has one. */
type Aim = { target?: string }
/** The act left and what came of it cannot be told: it may or may not have happened. */
const unsure = (aim: Aim): Served => ({ status: RES_STATUS.failed, bytes: errorBody('unsure'), audit: 'unsure', ...aim })
/** An act done, as the act cache keeps it: its op too, so its actId never answers for another op. */
interface DoneAct { op: number; status: ResStatus; body: Bytes }
/**
 * What a request that started gives the queue. `pending`: the act's real outcome is still to come; the request that ran it is
 * answered now, one that joined it (every one, with `repeat`) waits for it.
 */
interface Answer { status: ResStatus; body: Bytes; after?: () => void; pending?: Promise<DoneAct>; repeat?: true }
/** What the gate looks at of a read is its line: it is asked again without the body. */
const NO_BODY: Bytes = new Uint8Array(0)
/** When a request arrived, how many times its device had been locked by then, and the challenge its proof answers (taken from the session then). */
interface Asked { atMs: number; locks: number; challenge?: PendingChallenge | undefined }
type ProofVerdict = { ok: true; purpose: UvPurposeName; by: Way } | { ok: false; status: ResStatus; audit: string; error?: ErrorCode }

/** A superseded ticket is denied at the relay this long after a newer one was used, at the soonest (spec 5.5). The limits are all in ./limits.ts. */
export const RENEW_DENY_AFTER_MS = 60_000
/** The expired entries of the deny list leave at most this often from the tick. */
const DENY_PRUNE_EVERY_MS = 60_000
/** An R_NOTICE answers the H_DENY it refuses within a round trip: the frames sent in this long are the ones it may be about. */
const DENY_IN_FLIGHT_MS = 10_000
/** Entries per H_DENY frame. */
const DENY_FRAME_ENTRIES = 256
const TEN_MIN_MS = 600_000
const PAIR_STATE_WAIT_MS = 5_000
const PAIR_REDRAWS = 3
/** What a record adds to the body of an answer: inside the padding, its own head and the RES's (5 + 5); outside, the frame's head and the tag. */
const RES_OVERHEAD = 10
const REC_OVERHEAD = 25

export interface HouseKeys {
  kH: RoleKey
  kT: RoleKey
  /** The certificate of kT (the newest ticket key): every ticket this portal issues is signed with it. */
  certT: Bytes
}

export interface HouseDeps {
  /** The birth of this portal, 8 bytes (a test gives it). Absent: random. In memory only: another portal has another. */
  born?: Bytes
  keys: HouseKeys
  /** The relay's identity as this house configured it (host[:port], lowercase). */
  aud: string
  houseName: string
  attention: AttentionView
  /** One outer frame to the relay. A no-op while the link is down. */
  send(frame: Bytes): void
  /** Bytes the socket to the relay holds not yet sent (its `bufferedAmount`): the house's backpressure (#congestedNow). Absent: 0. */
  buffered?(): number
  /** Asks the registry's writer (the extension); resolves when it wrote, rejects when it refused. */
  ask(a: PortalAsk): Promise<void>
  note(n: PortalNote): void
  /** A native notice on the machine (spec 3.2 (d), 3.4): independent of the app's screen. */
  notice(text: string): void
  log(msg: string): void
  now(): number
  /** Bench knob (only set under TETHER_TEST_REMOTE=1 by main.ts). */
  renewDenyAfterMs?: number
  /** Bench: lower limits to reach them in a test. Absent, the values of ./limits.ts. */
  limits?: Partial<Limits>
  /** The relying party of WebAuthn: the origin of the PWA (the remote's `webUrl`). Absent: no device holds a usable credential. */
  rp?: RelyingParty
  /** Bench: a shorter idle lock (`idleMs` alone: of every way) or absolute ceiling of the presence. */
  presenceClock?: Partial<PresenceClock>
  /** The reads of tetherd's extensions (./reads.ts). Absent: the three read lines answer `not-implemented`. */
  reads?: PipeReads
  /** The writes to tetherd's extensions (./writes.ts): the person's speech. Absent: the five write lines answer `not-implemented`. */
  writes?: PipeWrites
  /** How long a repeat of a write still in flight waits for its outcome (the write path's deadline; a bench lowers both). */
  writeTimeoutMs?: number
  /** Bench: shorter gaps between the thin notices (./feeds.ts). */
  noticeGapsMs?: Partial<{ channels: number; regency: number; chats: number; items: number }>
  /**
   * The catalog of what reaches a remote screen (app/shared/remote-catalog.ts, over the manifests tetherd activated), as the
   * extension sent it at start (ipc.ts `init`). Absent: an empty catalog, so no engine is `direct` and the list has no directs.
   */
  catalog?: ChatsCatalogSource['entries']
  /**
   * The path of the Direto's open and close to tetherd (./direct.ts): a pipe request of the two pairs, outside the reads'
   * shared ceiling. Absent: `direct.open` answers `not-implemented` (the reads and the writes still go by their own paths).
   */
  directRequest?: DirectRequestFn
  /** The person's home folder (os.homedir()): it becomes `~` in the titles and names the reads carry (projection.ts pathsOut). */
  userHome?: string
  /** The files of a speech from afar (./files.ts). Absent: the three file lines answer `not-implemented`, and a speech's `files` too. */
  files?: PortalFiles
  /** Bench: a shorter idle time before an abandoned upload goes. */
  uploadIdleMs?: number
  /** Web Push (./push.ts, step 4.4). Absent: the push lines answer `not-implemented` and no notice is sent. */
  push?: PortalPush
  /** The management acts on tetherd (./acts.ts, RR5 5.2). Absent: the management lines answer `not-implemented`. */
  acts?: PipeActs
  /** How long a repeat of an act still in flight waits for its outcome (the act path's deadline; a bench lowers both). */
  actTimeoutMs?: number
  /**
   * The gestures the app does (RR5 5.1): a write path of their own (./writes.ts, never the speech's slots) to the ONE pair
   * `regency/act`. Absent: the lines answer `not-implemented`.
   */
  appActs?: PipeWrites
  /** How long a repeat of an app's act still in flight waits for its outcome (that path's deadline; a bench lowers both). */
  appActTimeoutMs?: number
  /**
   * Peeking at a terminal (RR6 6.2, ./terminal.ts): the observer's attach, its detach and the keys, on the pipe. Absent: the
   * terminal lines answer `not-implemented`, and a BIN from a device is a protocol error as before.
   */
  peek?: PeekPipe
  /** A test's clock for the terminal's timers (with `now`). */
  peekTimers?: PeekTimers
}

/** The scope a device needs to be told anything (the push lines'), and the one a channel's notice also needs (it says a channel calls her and opens one). */
const PUSH_SCOPE = opByName('attention.push-on')!.scope
const CHANNELS_SCOPE = opByName('channels.page')!.scope
/** How long the person's name in the channels (what a line's `to` names her by) is kept before it is read again. */
const MODERATOR_TTL_MS = 5 * 60_000
const norm = (s: string): string => s.trim().toLowerCase()
const recOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

/** The status of each refusal of a photo of a browser tab (src/remote/peek-browser.ts SHOT_CODES). */
const SHOT_STATUS: Readonly<Record<ShotCode, ResStatus>> = {
  'no-app': RES_STATUS.noApp, 'unknown-desk': RES_STATUS.notFound, 'unknown-pane': RES_STATUS.notFound, 'unknown-shot': RES_STATUS.notFound,
  'busy': RES_STATUS.limit, 'slow-down': RES_STATUS.limit, 'no-scope': RES_STATUS.noScope,
  'extension-off': RES_STATUS.failed, 'not-shown': RES_STATUS.failed, 'cannot': RES_STATUS.failed, 'too-large': RES_STATUS.failed, 'no-answer': RES_STATUS.failed, 'refused': RES_STATUS.failed,
}
/**
 * Writes the screen sends by itself, idempotent by the state they leave (`seen` only goes up; a chunk answers where the file
 * is; a cancel lets go of what is there): their answers stay out of the actId cache (RR4 B-2), so they never push out the
 * act of a speech within the device's resend window.
 */
const UNCACHED_ACT_OPS: ReadonlySet<number> = new Set([
  'channels.seen', 'channels.upload', 'channels.upload-cancel',
  // The terminal's lines (RR6 6.2, fio-spec 19) are idempotent by what they leave too: an open's actId names the terminal
  // session and opening it again replaces its stream; closing twice is nothing; keys are numbered in the session, and a
  // number already taken types nothing. A person typing sends hundreds a minute: they must not push a speech's act out.
  'peek.terminal.open', 'peek.terminal.close', 'peek.terminal.input', 'peek.proc.open', 'peek.proc.close',
  // The screen afar says an agent was seen as its pane is looked at: seeing it twice is seeing it.
  'house.seen', 'house.unseen',
].map((n) => opByName(n)!.code))
/**
 * Reads that also do something, for the session or at each call: equal ones each run. The session family never shares either
 * (#shareKey); a read that only makes the session follow its events does, since only requests of one session are joined.
 */
const NOT_SHARED: ReadonlySet<string> = new Set(['attention.watch', 'direct.open', 'direct.close', 'items.board.watch', 'items.board.unwatch'])
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
/** The status of each refusal of an open. */
const PEEK_OPEN_STATUS: Readonly<Record<PeekOpenRefusal, ResStatus>> = {
  'unknown-slot': RES_STATUS.notFound, 'not-running': RES_STATUS.failed, 'too-many': RES_STATUS.limit,
  'timeout': RES_STATUS.failed, 'bad-request': RES_STATUS.badRequest, 'failed': RES_STATUS.failed,
}

interface DeviceMem {
  acts: ActCache<DoneAct>
  /**
   * The writes of this device still waiting for tetherd, by actId (hex): a repeat of one waits for its outcome instead of
   * speaking again. At most the writes the pipe holds (PIPE_WRITES_MAX + PIPE_WRITES_LATE_MAX, every device together).
   */
  pending: Map<string, Promise<DoneAct>>
  sessions: Set<SessionRoute>
  /** A revocation started: nothing more is issued to this device. */
  revoking: boolean
  /** How many times the device was locked: the proof of an act that waited through a lock does not serve. */
  locks: number
  /** Unlocked, the window, the invalid proofs and the lane that verifies one proof of this device at a time. */
  presence: DevicePresence
  /** A renewal waits for the registry: its ticket is not in the device yet, so another one is within the gap. */
  renewing?: true
}

interface SessionRoute {
  kind: 'session'
  route: number
  session: Session
  deviceId: string
  /** The hint of the route that admitted it: a ticket of the device only when it is among the device's. Absent: the pairing's session. */
  ticketId?: string
  freshPair: boolean
  openedMs: number
  lastReqMs: number
  /** The last frame that arrived on its route, a heartbeat included. */
  lastFrameMs: number
  /** Its place was given to a newer session: it is closing, and no longer counts. */
  yielded?: true
  watching: boolean
  /** The page is on the person's screen (session.visible; true until it says otherwise): no push goes to its device. Hidden, its reads go last. */
  visible: boolean
  /** Subscribed to channels.changed / regency.changed / chats.changed: set by the first read of that family this session served. */
  follows: { channels: boolean; regency: boolean; chats: boolean }
  /** The events of the screen afar this session gets (./afar/), each since the read that gave it the whole. */
  afar: Set<AfarEvtName>
  /** The counter of the last presence challenge of this session, and the one pending (spec 7.4 point 6). */
  uvCtr: number
  uvPending?: PendingChallenge
  /** BINs of this session for a stream that is not open, in the current second: the bucket of ./terminal.ts `ack`, for what it drops. */
  strayWindowMs: number
  strays: number
}
interface PairingEntry { p: HousePairing; view: PairView; waitState?: (code: number) => void }

type Route =
  | { kind: 'admit'; route: number; hs: HouseHandshake; hint: string }
  | { kind: 'pair'; route: number }
  | SessionRoute

export class House {
  readonly #d: HouseDeps
  readonly #lim: Limits
  /** The birth of this portal, in hex (`session.info`). Its memory of the acts goes with it, so an act that names another birth never runs here. */
  readonly #born: string
  readonly #routes = new Map<number, Route>()
  /** The frames of each route waiting their turn (see #routeData); gone when the route goes. */
  readonly #queues = new Map<number, { tail: Promise<void>; pending: number; bytes: number }>()
  /** Bytes of every frame waiting in #queues (limits.ts `houseQueueBytesMax`). */
  #queuedBytes = 0
  readonly #devices = new Map<string, PortalDevice>()
  readonly #mem = new Map<string, DeviceMem>()
  /** ticketId → exp (Unix s): what the relay must refuse; resent whole at each link up (spec 6.1). */
  readonly #deny = new Map<string, number>()
  /** The entries of #deny that the handshake rate put there (bounded by `rateDenyMax`). */
  readonly #rateDeny = new Map<string, number>()
  /** Superseded tickets not denied at the relay yet (ticketId → when due): the denial would cut the sessions still on them. */
  readonly #denyDue = new Map<string, { deviceId: string; exp: number; dueMs: number }>()
  #denyPrunedMs = 0
  /** Entries waiting for an H_DENY (ticketId → exp, the largest exp of each), joined into frames by #flushDeny. */
  readonly #denyQueue = new Map<string, number>()
  /** The house's bucket of H_DENY frames (limits.ts `denyFramesPerMin`, `denyFramesBurst`): kept across links, as the relay's is. */
  #denyTokens: number | undefined
  #denyTokensAtMs = 0
  /** No H_DENY before this instant: the relay refused one by rate (#relayNotice). */
  #denyHoldUntilMs = 0
  /** The instants of the rate refusals within the last ten minutes (at most four, see limits.ts `denyRateHoldS`). */
  #denyRateRefusals: number[] = []
  /** The frames sent within DENY_IN_FLIGHT_MS: what a refusal by rate may have been about (bounded by the bucket). */
  #denyInFlight: { atMs: number; ids: Map<string, number> }[] = []
  /** What this link asked the relay to hold (ticketId → exp), pruned as the relay prunes: the house's own count of its list. */
  readonly #atRelay = new Map<string, number>()
  /** The relay said its list is full (by the house's own count): no H_DENY more on this link; the next link sends the whole list. */
  #relayFull = false
  /** ticketId hint → arrival instants within the last minute (spec 5.8). */
  readonly #hsRate = new Map<string, number[]>()
  readonly #lockout = new PairLockout()
  #pairing: PairingEntry | undefined
  #linkUp = false
  #fingerprint = ''
  #rp: RelyingParty | undefined
  readonly #clock: PresenceClock
  /** What changed for the reads (channels.changed, regency.changed), from tetherd's events. */
  readonly #feeds: ReadFeeds
  /** The relay's socket was over `relaySoftBytes` at the last tick: when it drains, the held streams are resumed at once. */
  #congested = false
  /** The engines the catalog marks `direct` (M2): a live slot of one of them is a chat. Fixed for the portal's life, as the catalog. */
  readonly #direct: ReadonlySet<string>
  /** The Diretos held open at tetherd for the devices, one per (device, slot) (./direct.ts). Absent without `directRequest`. */
  readonly #diretos: DirectHolds | undefined
  /** The pace of `items.changed` (./feeds.ts ItemsFeed): at most one per (kind, id) per gap. */
  readonly #items: ItemsFeed
  /** The app's own screen, afar: its families (./afar/). */
  readonly #afar: AfarFamily
  /** The codes of the authenticator app (./codes.ts). */
  readonly #codes: HouseCodes
  /** What the paired devices asked and has not run yet, and what of it runs (./queue.ts). An answer undefined: none is sent. */
  readonly #queue: RequestQueue<Answer | undefined>
  /** Reads that left the queue with no answer since the last tick, for one line of the log. */
  #droppedReads = 0

  constructor(deps: HouseDeps) {
    this.#d = deps
    this.#lim = { ...LIMITS, ...deps.limits }
    this.#born = toHex(deps.born ?? randomBytes(8))
    this.#rp = deps.rp
    this.#clock = presenceClock(deps.presenceClock)
    this.#feeds = new ReadFeeds(deps.noticeGapsMs)
    this.#items = new ItemsFeed(deps.noticeGapsMs?.items)
    this.#afar = afarFamilies({
      acts: deps.acts, reads: deps.reads, writes: deps.writes, slots: () => deps.attention.slots(),
      extensions: (deps.catalog ?? []).map((e) => e.extension), home: deps.userHome, queues: true, now: () => deps.now(), log: (m) => deps.log(m),
    })
    this.#codes = new HouseCodes({
      ask: (a) => this.#d.ask(a), now: () => this.#d.now(), log: (m) => this.#d.log(m), limits: this.#lim,
      blocked: (deviceId) => { this.#audit('uv.code-lockout', 'locked', deviceId) },
    })
    this.#queue = new RequestQueue({
      now: () => deps.now(),
      // A path past its ceiling of late acts takes no more: the next one waits instead of being refused.
      room: (lane) => (lane === 'write' ? deps.writes : lane === 'act' ? deps.acts : lane === 'app' ? deps.appActs : undefined)?.room !== false,
      congested: () => this.#congestedNow(),
      maxBytes: this.#lim.houseQueueBytesMax,
    })
    this.#direct = new Set((deps.catalog ?? []).filter((e) => e.kind === 'feature' && e.use === 'direct').map((e) => e.id))
    this.#diretos = deps.directRequest ? new DirectHolds({ request: deps.directRequest, log: (m) => this.#d.log(m) }) : undefined
    const reads = deps.reads
    this.#marks = reads ? new SharedRead(() => reads.read('channels.marks', {}), { now: () => this.#d.now() }) : undefined
    this.#peek = deps.peek
      ? new TerminalPeek<SessionRoute>({
        pipe: deps.peek, now: () => this.#d.now(), log: (m) => this.#d.log(m), limits: this.#lim,
        ...(deps.peekTimers ? { timers: deps.peekTimers } : {}),
        deviceOf: (s) => s.deviceId,
        barred: (s) => this.#peekBarred(s),
        congested: () => this.#congestedNow(),
        bin: (s, stream, bytes) => this.#peekWrite(s, 'BIN', encodeBin({ stream, data: bytes as Bytes })),
        screen: (s, e) => this.#peekEvent(s, EVT.peekScreen, e),
        closed: (s, e) => this.#peekEvent(s, EVT.peekClosed, e),
        audit: (act, result, deviceId, slotId) => this.#audit(act, result, deviceId, slotId),
      })
      : undefined
  }

  // ---- a photo of a browser tab (RR6, fio-spec 21; ./shots.ts) --------------------------------------------------------

  readonly #shots: ShotKeeper = new ShotKeeper({ now: () => this.#d.now() })
  /** Photos kept for their chunks now (a test reads it: memory only, one per device at most). */
  get shotsKept(): number { return this.#shots.keptCount }

  /**
   * `peek.browser.shot`: the device's pace, one photo on its way per tab, then the ONE pair `regency/shot` with the two ids
   * of the strict body. What tetherd answers is checked again on its bytes (a JPEG within the ceiling, its size read from its
   * own header) and kept in memory for its chunks; the first chunk goes with the answer. The audit says who, which tab and how
   * many bytes, never the image; a refusal says its code.
   */
  async #browserShot(s: SessionRoute, body: Record<string, unknown>): Promise<Served> {
    const reads = this.#d.reads
    if (!reads) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented') }
    const a = peekShotArgs(body)
    if (typeof a === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    const no = (code: ShotCode, why: string = code): Served => {
      this.#audit('peek.browser.shot', `refused:${why}`, s.deviceId, a.paneId)
      return { status: SHOT_STATUS[code], bytes: errorBody(code) }
    }
    if (!this.#shots.pace(s.deviceId)) return no('slow-down')
    const full = this.#shots.admit(a.paneId, s.deviceId)
    if (full) return no(full)
    let answer: unknown
    try {
      // `person` comes from the device's scopes, never from its body: the app refuses the person's own tab without it.
      const person = (this.#devices.get(s.deviceId)?.scopes ?? []).includes(PERSON_TAB_SCOPE)
      answer = await reads.read('peek.browser.shot', { deskId: a.deskId, paneId: a.paneId, person } satisfies ShotRequest)
    } catch (e) {
      if (!(e instanceof ReadError)) throw e
      if (e.why === 'limit') return no('busy')
      if (e.why === 'refused' && isShotCode(e.code)) return no(e.code)
      if (e.why === 'refused' && e.code === 'door-denied') return no('refused')
      return no('no-answer', e.why === 'timeout' ? 'timeout' : 'no-answer')
    } finally { this.#shots.land(a.paneId, s.deviceId) }
    const shot = shotOf(answer)
    if (typeof shot === 'string') return no(shot)
    const kept = this.#shots.keep(s.deviceId, shot.jpeg)
    this.#audit('peek.browser.shot', `ok:${shot.jpeg.length}`, s.deviceId, a.paneId)
    const bytes = resultBody('peek.browser.shot', { shot: kept.id, width: shot.width, height: shot.height, size: shot.jpeg.length, data: kept.first, more: kept.more })
    return bytes.length > READ_BODY_MAX ? { status: RES_STATUS.failed, bytes: errorBody('too-large') } : { status: RES_STATUS.ok, bytes }
  }

  /** `peek.browser.part`: one more chunk of the device's last photo, from the portal's memory (nothing reaches the pipe). */
  #browserPart(s: SessionRoute, body: Record<string, unknown>): Served {
    const a = peekPartArgs(body)
    if (typeof a === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    const data = this.#shots.part(s.deviceId, a.shot, a.offset)
    if (data === undefined) return { status: RES_STATUS.notFound, bytes: errorBody('unknown-shot') }
    return { status: RES_STATUS.ok, bytes: resultBody('peek.browser.part', { offset: a.offset, data }) }
  }

  // ---- peeking at a terminal (RR6 6.2, fio-spec 19; ./terminal.ts) ---------------------------------------------------

  readonly #peek: TerminalPeek<SessionRoute> | undefined

  /** Tetherd wrote output of a pane the portal observes, said its new size, or the pane has no process any more. */
  slotOutput(slotId: string, data: string): void { this.#peek?.output(slotId, data) }
  slotResized(slotId: string, cols: number, rows: number): void { this.#peek?.resized(slotId, cols, rows) }
  slotEnded(slotId: string): void { this.#peek?.slotEnded(slotId) }
  /** Tetherd forgot a background process (`proc-removed`): the streams of its record end. */
  procRemoved(name: string): void { this.#peek?.procRemoved(name) }
  /** Streams open and bytes waiting at the house for them (a test and the status read them). */
  peekLoad(): { streams: number; pendingBytes: number; watching: string[] } {
    return { streams: this.#peek?.streams ?? 0, pendingBytes: this.#peek?.pendingBytes ?? 0, watching: this.#peek?.watching ?? [] }
  }

  /**
   * Why a session may not be shown a pane now, by the line of the screen's event (rule 6: asked at every write, not only at
   * the open): the session ended or its device is shut, the device lost the scope, or the session is not unlocked.
   */
  #peekBarred(s: SessionRoute): PeekClosedWhy | undefined {
    if (this.#closedTo(s) || s.session.state !== 'open') return 'gone'
    const scopes = new Set(this.#devices.get(s.deviceId)?.scopes ?? [])
    if (!scopes.has(EVT.peekScreen.scope)) return 'scope'
    return gateEvent(EVT.peekScreen, { scopes, presence: this.#sessionPresence(s, this.#d.now()).presence }) ? undefined : 'locked'
  }

  /** One record of a stream to its session, in the order asked (the session seals one at a time). Never logged. */
  #peekWrite(s: SessionRoute, ctype: 'BIN' | 'EVT', content: Bytes): void {
    if (s.session.state !== 'open') return
    void s.session.send(ctype, content, this.#d.now()).then(
      (fx) => this.#sessionEffects(s, fx),
      (e: unknown) => { if (!(e instanceof WireError)) this.#d.log(`peek: a record could not be written (${(e as Error).name})`) },
    )
  }

  #peekEvent<K extends 'peek.terminal.screen' | 'peek.terminal.closed'>(s: SessionRoute, line: EvtLine & { name: K }, src: EventSource<K>): void {
    const scopes = new Set(this.#devices.get(s.deviceId)?.scopes ?? [])
    if (!gateEvent(line, { scopes, presence: this.#sessionPresence(s, this.#d.now()).presence })) return
    this.#peekWrite(s, 'EVT', this.#evt(line, src))
  }

  /** A device's BIN: the acknowledgement of a stream (the only BIN a device writes). Anything else of that shape is a protocol error. */
  #peekAck(s: SessionRoute, content: Bytes): void {
    let total: number | undefined
    let stream = 0
    try { const b = decodeBin(content); stream = b.stream; total = decodePeekAck(b.data) } catch { total = undefined }
    if (!this.#peek || total === undefined) {
      void s.session.close(CLOSE.protocol, this.#d.now()).then((x) => this.#sessionEffects(s, x))
      return
    }
    // A frame for a stream that is not open may have crossed its close on the way: dropped, but counted per session, with the
    // same ceiling as the acknowledgements of one stream (a few late frames are normal; a flood is not).
    if (this.#peek.ack(s, stream, total)) return
    const now = this.#d.now()
    if (now - s.strayWindowMs >= 1_000) { s.strayWindowMs = now; s.strays = 0 }
    if (++s.strays === this.#lim.peekAcksPerSec + 1) void s.session.close(CLOSE.protocol, now).then((x) => this.#sessionEffects(s, x))
  }

  /** `peek.terminal.open`: the stream, the pane's size and the count of this terminal session's keys; the screen follows the answer. */
  async #peekOpen(s: SessionRoute, req: Req, body: Record<string, unknown>, op: 'peek.terminal.open' | 'peek.proc.open' = 'peek.terminal.open'): Promise<Served> {
    const peek = this.#peek
    if (!peek) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    // A process's record is a stream of the same flow, watching the key `proc:<name>` (./terminal.ts).
    const a = op === 'peek.proc.open' ? peekProcOpenArgs(body) : peekOpenArgs(body)
    if (typeof a === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody(a), final: false }
    const target = 'name' in a ? procKey(a.name) : a.slotId
    if (this.#closedTo(s)) return { status: RES_STATUS.failed, bytes: errorBody('failed'), audit: 'refused:revoked', target, final: false }
    const r = await peek.open(s, target, toHex(req.actId!))
    if (!r.ok) return { status: PEEK_OPEN_STATUS[r.why], bytes: errorBody(r.why), audit: `refused:${r.why}`, target, final: false }
    // A reopen of a terminal session the portal already held for this device is no gesture of the person: the screen reopens
    // by itself after every cut, and counting it would keep an abandoned device unlocked for as long as the link flickers (RR6 B-6).
    return { status: RES_STATUS.ok, bytes: resultBody(op, r), target, final: false, noGesture: r.reopened, after: () => peek.start(s, r.stream) }
  }

  #peekClose(s: SessionRoute, body: Record<string, unknown>, op: 'peek.terminal.close' | 'peek.proc.close' = 'peek.terminal.close'): Served {
    const peek = this.#peek
    if (!peek) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    const a = peekCloseArgs(body)
    if (typeof a === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody(a), final: false }
    const target = peek.close(s, a.stream)
    return { status: RES_STATUS.ok, bytes: resultBody(op, {}), ...(target ? { target } : {}), final: false }
  }

  /**
   * `peek.terminal.input`: the gate already checked the write scope and the elevation window of THIS message. The audit's
   * line says the device, the pane and the result; how many bytes were typed is said apart, by count (./terminal.ts); the
   * keys themselves go to the pipe and nowhere else.
   */
  #peekInput(s: SessionRoute, body: Record<string, unknown>): Served {
    const peek = this.#peek
    if (!peek) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    const a = peekInputArgs(body)
    if (typeof a === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody(a), final: false }
    if (this.#closedTo(s)) return { status: RES_STATUS.failed, bytes: errorBody('failed'), audit: 'refused:revoked', final: false }
    const r = peek.input(s, a.stream, a.seq, a.data, a.bytes)
    if (r.ok) return { status: RES_STATUS.ok, bytes: resultBody('peek.terminal.input', { seq: r.seq }), audit: r.repeat ? 'replay' : 'ok', target: r.slotId, final: false }
    if (r.why === 'read-only') return { status: RES_STATUS.failed, bytes: errorBody('read-only'), audit: 'refused:read-only', target: r.slotId, final: false }
    if (r.why === 'unknown-stream') return { status: RES_STATUS.notFound, bytes: errorBody('unknown-stream'), audit: 'refused:unknown-stream', final: false }
    return { status: RES_STATUS.failed, bytes: outOfOrderBody(r.expect), audit: 'refused:out-of-order', target: r.slotId, final: false }
  }

  /**
   * `channels.marks` takes no argument: one answer serves every device, one request at a time at tetherd, kept until the
   * next `channels` event or SHARED_READ_TTL_MS (./reads.ts SharedRead; RR3 gate M-1).
   */
  readonly #marks: SharedRead<unknown> | undefined

  /** An `ext-event` of tetherd: only what makes a thin notice is kept (./feeds.ts); its payload never goes to a device. */
  extEvent(ext: string, name: string, payload: unknown): void {
    this.#afar.news({ t: 'ext-event', ext, name, payload })
    if (ext === EXT_READS['direct.open'].ext && name.startsWith('direct.')) return this.#directFeed(name, payload)
    const item = itemsChangedOf(ext, name, payload)
    if (item) return this.#itemChanged(item)
    // `doing` moves no mark: the kept answer still serves the devices its notice makes ask.
    if (ext === EXT_READS['channels.marks'].ext && name !== 'doing') this.#marks?.invalidate()
    this.#feeds.extEvent(ext, name, payload)
    if (ext === EXT_READS['channels.marks'].ext && (name === 'line' || name === 'poll') && this.#d.push && this.#d.push.devices().length > 0) {
      void this.#channelNotice(name, payload).catch((e: Error) => this.#d.log(`push: ${e.message}`))
    }
  }

  // ---- Web Push (step 4.4) -------------------------------------------------------------------------------------

  /** The person's name in the channels, as tetherd's last marks or page said it (kept MODERATOR_TTL_MS). */
  #moderator: { name: string; atMs: number } | undefined

  #sawModerator(answer: unknown): void {
    const name = recOf(recOf(answer).moderator).name
    if (typeof name === 'string' && name.trim() !== '') this.#moderator = { name, atMs: this.#d.now() }
  }

  async #moderatorName(): Promise<string | undefined> {
    const m = this.#moderator
    if (m && this.#d.now() - m.atMs < MODERATOR_TTL_MS) return m.name
    if (!this.#marks) return m?.name
    try { this.#sawModerator(await this.#marks.get()) } catch { /* the last one known, if any */ }
    return this.#moderator?.name
  }

  /**
   * A line or a poll of a channel, from tetherd's events: a notice when a speech of an agent is addressed to the person (her
   * name in `to`, by the rule of the channels' marks) or a poll calls her (`user` among those called). Nothing of the line
   * goes on but the channel's id (the notice's opaque tag and the place it opens).
   */
  async #channelNotice(event: 'line' | 'poll', payload: unknown): Promise<void> {
    const p = recOf(payload)
    const line = recOf(p.line)
    const from = recOf(line.from)
    if (from.seat === 'user' || from.role === 'moderator' || from.role === 'system') return
    let kind: PushKind
    if (event === 'poll') {
      if (line.kind !== 'poll') return
      const to = recOf(line.poll).to
      if (!Array.isArray(to) || !to.some((x) => recOf(x).id === 'user')) return
      kind = 'poll'
    } else {
      if (line.kind !== 'message' || !Array.isArray(line.to) || line.to.length === 0) return
      const me = await this.#moderatorName()
      if (me === undefined || !line.to.some((n) => typeof n === 'string' && norm(n) === norm(me))) return
      kind = 'talk'
    }
    const notice = pushNotice({ kind, channelId: typeof p.channelId === 'string' ? p.channelId : undefined })
    if (notice) this.#d.push?.notify(notice, this.#pushTargets([PUSH_SCOPE, CHANNELS_SCOPE]))
  }

  /**
   * The devices a notice may go to: subscribed, active, holding the scopes (`attention`, and `channels` for a channel's
   * notice: it tells of a channel and opens one), not being revoked, and with no session that is live and on the person's screen.
   */
  #pushTargets(scopes: readonly string[]): string[] {
    const push = this.#d.push
    if (!push) return []
    const out: string[] = []
    for (const id of push.devices()) {
      const dv = this.#devices.get(id)
      if (!dv || dv.state !== 'active' || !scopes.every((sc) => dv.scopes.includes(sc))) continue
      const mem = this.#mem.get(id)
      if (mem?.revoking) continue
      if (mem && [...mem.sessions].some((s) => s.visible && s.session.state === 'open')) continue
      out.push(id)
    }
    return out
  }

  /** The push service said a subscription is gone (404/410): the registry's writer forgets it too. */
  pushGone(deviceId: string): void {
    const dv = this.#devices.get(deviceId)
    if (dv) delete dv.push
    void this.#d.ask({ ask: 'push-drop', deviceId, why: 'gone' }).catch((e: Error) => this.#d.log(`push: the registry did not drop a subscription (${e.message})`))
  }

  /** attention.push-on: the subscription checked (M-11), written by the registry's writer, then kept here. */
  async #pushOn(s: SessionRoute, body: Record<string, unknown>): Promise<Served> {
    const push = this.#d.push
    if (!push) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    const v = await push.check(body)
    if (!v.ok) return { status: RES_STATUS.badRequest, bytes: errorBody(v.why === 'keys' || v.why === 'malformed' ? 'bad-request' : 'push-service'), audit: `refused:${v.why}` }
    const row = { ...v.sub, at: new Date(this.#d.now()).toISOString() }
    try { await this.#d.ask({ ask: 'push-sub', deviceId: s.deviceId, sub: row }) } catch (e) {
      this.#d.log(`push: the registry refused a subscription (${(e as Error).message})`)
      return { status: RES_STATUS.failed, bytes: errorBody('failed'), final: false }
    }
    push.set(s.deviceId, row)
    const dv = this.#devices.get(s.deviceId)
    if (dv) dv.push = row
    return { status: RES_STATUS.ok, bytes: resultBody('attention.push-on', { on: push.has(s.deviceId) }) }
  }

  /** attention.push-off: the subscription goes, here and in the registry. */
  async #pushOff(s: SessionRoute): Promise<Served> {
    const push = this.#d.push
    if (!push) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    try { await this.#d.ask({ ask: 'push-drop', deviceId: s.deviceId, why: 'off' }) } catch (e) {
      this.#d.log(`push: the registry did not drop a subscription (${(e as Error).message})`)
      return { status: RES_STATUS.failed, bytes: errorBody('failed'), final: false }
    }
    push.set(s.deviceId, undefined)
    const dv = this.#devices.get(s.deviceId)
    if (dv) delete dv.push
    return { status: RES_STATUS.ok, bytes: resultBody('attention.push-off', { on: false }) }
  }

  /** A slot's state changed or it went: the Regency a device sees with the app closed changed too. */
  slotsChanged(): void { this.#feeds.slotsChanged() }

  /**
   * The origin of the PWA changed (or went): the presence credentials are checked against the new one from now on. A
   * credential keeps the relying party it was registered with, so one of another origin stops serving (its device stays
   * locked, and no attempt counts toward the lockout). When that happens to registered credentials, one security line and
   * one native notice say so.
   */
  setRelyingParty(rp: RelyingParty | undefined): void {
    this.#rp = rp
    for (const deviceId of this.#mem.keys()) this.#dropWays(deviceId)
    let stale = 0
    for (const dv of this.#devices.values()) if (dv.state !== 'revoked' && dv.credential && !usableCredential(dv.credential, rp)) stale++
    if (stale === 0) return
    this.#audit('uv.credential-stale', `n:${stale}`, undefined, rp ? new URL(rp.origin).host : 'none')
    this.#d.notice(`O endereço do app do celular mudou: ${stale === 1 ? 'um aparelho com biometria cadastrada fica trancado' : `${stale} aparelhos com biometria cadastrada ficam trancados`}. Para destravar de novo, pareie o aparelho outra vez.`)
  }

  /** The credential of a device that serves under the current origin of the PWA (see setRelyingParty), while the person lets its lock serve. */
  #credential(deviceId: string): CredentialRow | undefined {
    const dv = this.#devices.get(deviceId)
    return waysOf(dv?.ways).includes('lock') ? usableCredential(dv?.credential, this.#rp) : undefined
  }

  /** The ways this device can prove presence by now: what the person allows it, and has what it takes. */
  #ways(deviceId: string): Way[] {
    const code = this.#codes.ready && waysOf(this.#devices.get(deviceId)?.ways).includes('code')
    return [...(this.#credential(deviceId) ? ['lock' as const] : []), ...(code ? ['code' as const] : [])]
  }

  /** The key of the authenticator code (./codes.ts HouseCodes.set). What a code of the one before opened closes now. */
  codeKey(k: CodeKey | 'gone' | undefined): void {
    this.#codes.set(k && 'gone')
    for (const deviceId of this.#mem.keys()) this.#dropWays(deviceId)
    this.#codes.set(k)
  }

  /**
   * Nothing to prove presence with: it only reads. Not a device that had what to prove it with and lost it (a code whose key is
   * gone, a credential that no longer serves): that one stays locked, or losing it would open what a proof used to.
   */
  #onlyReads(deviceId: string): boolean {
    if (this.#ways(deviceId).length > 0) return false
    const dv = this.#devices.get(deviceId)
    const allowed = waysOf(dv?.ways)
    return !(this.#codes.gone && allowed.includes('code')) && !(dv?.credential !== undefined && allowed.includes('lock'))
  }

  /** Locks a device whose unlock or window was opened by a way it no longer has. */
  #dropWays(deviceId: string): void {
    if (this.#mem.get(deviceId)?.presence.keep(this.#ways(deviceId), this.#d.now())) this.#lockDevice(deviceId)
  }

  /** The device goes back to locked, in every session of it, and nothing it was being shown goes on. */
  #lockDevice(deviceId: string): void {
    const mem = this.#memOf(deviceId)
    mem.presence.lock()
    mem.locks++
    // A locked device looks at no terminal: its streams close now, told why.
    this.#peek?.closeDevice(deviceId, 'locked')
    // Nor follows a Direto.
    this.#diretos?.releaseDevice(deviceId)
    // Nor keeps a photo for its chunks.
    this.#shots.drop(deviceId)
  }

  /** `uv.ways`: what the person allows this device, what is ready of it, and until when no proof of each way is looked at. */
  #uvWays(deviceId: string): Served {
    const nowMs = this.#d.now()
    const p = this.#memOf(deviceId).presence
    const view = waysView(waysOf(this.#devices.get(deviceId)?.ways), this.#ways(deviceId), p.waitUntil('lock', nowMs), p.waitUntil('code', nowMs))
    return { status: RES_STATUS.ok, bytes: resultBody('uv.ways', view) }
  }

  /** One line of the audit (the extension writes and rotates it; never content, M-10). */
  #audit(act: string, result: string, deviceId?: string, target?: string): void {
    this.#d.note({ note: 'audit', act, result, ...(deviceId ? { deviceId } : {}), ...(target ? { target } : {}) })
  }

  async init(devices: readonly PortalDevice[], deny: readonly DenyRow[]): Promise<void> {
    this.#fingerprint = houseFingerprint(await houseIdOf(this.#d.keys.kH.pub))
    for (const dv of devices) {
      this.#devices.set(dv.deviceId, dv)
      if (dv.state === 'active') this.#d.push?.set(dv.deviceId, dv.push)
    }
    for (const r of deny) this.#addDeny(r.ticketId, r.exp)
    for (const dv of devices) this.#oweDeny(dv)
    // What a previous portal left of uploads: this one holds none of them.
    await this.#d.files?.sweepDisk()
  }

  get fingerprint(): string { return this.#fingerprint }

  /** Bytes of the relay's frames waiting their turn, all routes together (diagnostics and tests). */
  get queuedBytes(): number { return this.#queuedBytes }

  status(): PortalStatus {
    return { link: this.#linkUp ? 'up' : 'down', sessions: this.#sessionCount(), houseFingerprint: this.#fingerprint, live: this.#live() }
  }

  // ---- registry (from the extension) -------------------------------------------------------------------------

  upsertDevice(dv: PortalDevice): void {
    // A photo scope that left the device takes its kept photo at once (which tab it was of is not known here: the safe side).
    const before = this.#devices.get(dv.deviceId)?.scopes ?? []
    for (const sc of TAB_PHOTO_SCOPES) if (before.includes(sc) && !(dv.scopes ?? []).includes(sc)) { this.#shots.drop(dv.deviceId); break }
    // A device that lost the Direto's scope, or is no longer active, holds none open.
    if (dv.state !== 'active' || !(dv.scopes ?? []).includes(EVT.directEvents.scope)) this.#diretos?.releaseDevice(dv.deviceId)
    this.#devices.set(dv.deviceId, dv)
    this.#oweDeny(dv)
    this.#dropWays(dv.deviceId)
    this.#d.push?.set(dv.deviceId, dv.state === 'active' ? dv.push : undefined)
  }

  forgetDevice(deviceId: string): void {
    this.#diretos?.releaseDevice(deviceId)
    this.#d.push?.forget(deviceId)
    this.#peek?.forgetDevice(deviceId)
    this.#shots.forget(deviceId)
    this.#devices.delete(deviceId)
    this.#dropQueued(deviceId)
    this.#closeDevice(deviceId, CLOSE.revoked)
    this.#mem.delete(deviceId)
    void this.#d.files?.forgetDevice(deviceId)
  }

  /** Spec 6.1, after the registry was written: close the live sessions with CLOSE(0x04), deny every ticket, used or not, with no wait. */
  async revoke(deviceId: string, deny: readonly DenyRow[]): Promise<void> {
    const dv = this.#devices.get(deviceId)
    if (dv) { dv.state = 'revoked'; delete dv.push }
    this.#codes.forget(deviceId)
    // A revoked device is told nothing more, and what waited for it is dropped (the registry dropped its row too).
    this.#d.push?.forget(deviceId)
    const mem = this.#mem.get(deviceId)
    if (mem) mem.revoking = true
    this.#dropQueued(deviceId)
    // Its Diretos and its terminals go now, before its sessions finish closing: a revoked device sees and types nothing more.
    this.#diretos?.releaseDevice(deviceId)
    this.#peek?.forgetDevice(deviceId)
    this.#shots.forget(deviceId)
    await this.#closeDevice(deviceId, CLOSE.revoked)
    const added: DenyRow[] = []
    const held = this.#devices.get(deviceId)
    for (const r of [...deny, ...(held ? revokedTickets(held) : [])]) {
      this.#denyDue.delete(r.ticketId)
      if (this.#addDeny(r.ticketId, r.exp)) added.push(r)
    }
    if (added.length) this.#sendDeny(added)
    this.#mem.delete(deviceId)
    void this.#d.files?.forgetDevice(deviceId)
    this.#audit('device.revoke.closed', 'ok', deviceId) // the registry's own line says who revoked; this one says the sessions are down
  }

  /** Nothing that waits of the device runs any more: said before its sessions finish closing, which takes a while. */
  #dropQueued(deviceId: string): void {
    for (const s of [...(this.#mem.get(deviceId)?.sessions ?? [])]) this.#queue.endSession(s)
  }

  /** The remote goes off: every session gets CLOSE(0x06), the pairing in course is cancelled. */
  async shutdown(): Promise<void> {
    this.#peek?.shutdown()
    for (const d of this.#diretos?.devices() ?? []) this.#diretos!.releaseDevice(d)
    for (const deviceId of [...this.#mem.keys()]) await this.#closeDevice(deviceId, CLOSE.remoteOff)
    if (this.#pairing && !this.#isOver(this.#pairing.view.state)) this.#pairEffects(await this.#pairing.p.cancel(this.#d.now()))
  }

  // ---- the relay link ----------------------------------------------------------------------------------------

  linkUp(): void {
    this.#linkUp = true
    this.#pruneDeny()
    // A new socket: the relay's list starts empty, so the whole list goes again, paced (what still waited is in it).
    this.#denyQueue.clear()
    this.#denyInFlight = []
    this.#atRelay.clear()
    this.#relayFull = false
    const all = [...this.#deny].map(([ticketId, exp]) => ({ ticketId, exp }))
    if (all.length) this.#sendDeny(all)
    this.#d.note({ note: 'link', state: 'up' })
  }

  linkDown(): void {
    if (!this.#linkUp && this.#routes.size === 0) return
    this.#linkUp = false
    for (const r of this.#routes.values()) {
      if (r.kind === 'session') this.#endSession(r, 'link down')
      else if (r.kind === 'admit') void r.hs.routeClosed()
    }
    this.#routes.clear()
    this.#queues.clear()
    if (this.#pairing && !this.#isOver(this.#pairing.view.state)) void this.#pairing.p.cancel(this.#d.now()).then((fx) => this.#pairEffects(fx))
    this.#d.note({ note: 'link', state: 'down' })
    this.#noteSessions()
  }

  /** One frame of the house leg written by the relay (after R_AUTH_OK). */
  onFrame(bytes: Uint8Array): void {
    let f: OuterFrame
    try { f = decodeOuter('house', 'relay', bytes) } catch (e) {
      if (e instanceof WireError) { this.#d.log(`relay frame refused: ${e.code}`); return }
      throw e
    }
    switch (f.type) {
      case 'ROUTE_OPEN': return this.#routeOpen(f.routeId, f.kind, f.hint)
      case 'ROUTE_DATA': return this.#routeData(f.routeId, f.inner)
      case 'ROUTE_CLOSE': return this.#routeClosed(f.routeId)
      case 'R_PAIR_STATE': this.#pairing?.waitState?.(f.code); return
      case 'R_NOTICE': return this.#relayNotice(f.code)
      default: return
    }
  }

  #routeOpen(route: number, kind: number, hint: Bytes): void {
    if (this.#routes.has(route)) return this.#close(route)
    if (kind === ROUTE_KIND.admit && this.#knownHint(toHex(hint))) return this.#admitKnown(route, toHex(hint))
    if (this.#routes.size >= this.#lim.routesPerHouse) return this.#close(route)
    if (kind === ROUTE_KIND.pair) {
      if (!this.#pairing || this.#isOver(this.#pairing.view.state)) return this.#close(route)
      this.#routes.set(route, { kind: 'pair', route })
      return
    }
    if (kind !== ROUTE_KIND.admit) return this.#close(route)
    // Admission: the hint (ticketId) is unauthenticated and used only for the limits of spec 5.8.
    const hintHex = toHex(hint)
    const nowMs = this.#d.now()
    const pending = this.#pendingHs().length
    const recent = (this.#hsRate.get(hintHex) ?? []).filter((t) => nowMs - t < 60_000)
    recent.push(nowMs)
    this.#hsRate.set(hintHex, recent)
    if (this.#hsRate.size > 1024) this.#hsRate.delete(this.#hsRate.keys().next().value!)
    if (recent.length > this.#lim.hsPerTicketPerMin) {
      // The hint is unauthenticated: its denials have a share of their own and never take the revocations' reserve.
      const exp = Math.floor(nowMs / 1000) + this.#lim.hsRateDenyS
      const room = hint.length === 16 && (this.#deny.has(hintHex) || (this.#denyRoom(1, this.#lim.denyRevokeReserve) && this.#rateDeny.size < this.#lim.rateDenyMax))
      if (room && this.#addDeny(hintHex, exp)) {
        this.#rateDeny.set(hintHex, exp)
        this.#sendDeny([{ ticketId: hintHex, exp }])
      }
      return this.#close(route)
    }
    if (pending >= this.#lim.hsPendingMax) return this.#close(route)
    this.#admit(route, hintHex)
  }

  #admit(route: number, hint: string): void {
    const hs = new HouseHandshake({ kH: this.#d.keys.kH, nowMs: this.#d.now(), lookup: (id) => this.#lookup(toHex(id)) })
    this.#routes.set(route, { kind: 'admit', route, hs, hint })
  }

  /** The handshakes in course, the oldest first (the order of the map). */
  #pendingHs(): Extract<Route, { kind: 'admit' }>[] {
    return [...this.#routes.values()].filter((r) => r.kind === 'admit')
  }

  /**
   * The hint is a live ticket of an active device, or a superseded one not denied yet. An honest relay verified the ticket
   * and its key before it opened the route; a hostile one can send any hint, so telling them apart gives it nothing. A
   * comparison of strings, no crypto.
   */
  #knownHint(hint: string): boolean {
    const nowS = this.#d.now() / 1000
    // As the relay's list: an entry past its deadline refuses nothing, pruned or not.
    const denied = this.#deny.get(hint)
    if (denied !== undefined && Math.floor(nowS) <= denied + CLOCK_SKEW_S) return false
    const is = (t: DenyRow): boolean => t.ticketId === hint && t.exp > nowS
    for (const dv of this.#devices.values()) {
      if (dv.state === 'active' && (dv.tickets.some(is) || dv.denied?.some(is))) return this.#mem.get(dv.deviceId)?.revoking !== true
    }
    return false
  }

  /**
   * A paired device's admission is never paced nor denied: a dropped network reconnects many times a minute and leaves dead
   * handshakes behind. Over `sessionsPerDevice` pending ones of its hint the oldest goes; at the ceilings of the house it
   * takes the place of the oldest pending one, of an unknown hint first. Only sessions on every route leave it no place.
   */
  #admitKnown(route: number, hint: string): void {
    const give = (r: Extract<Route, { kind: 'admit' }>): void => { this.#close(r.route); void r.hs.routeClosed() }
    const own = this.#pendingHs().filter((r) => r.hint === hint)
    if (own.length >= this.#lim.sessionsPerDevice) give(own[0]!)
    const pending = this.#pendingHs()
    if (pending.length >= this.#lim.hsPendingMax || this.#routes.size >= this.#lim.routesPerHouse) {
      const oldest = pending.find((r) => !this.#knownHint(r.hint)) ?? pending[0]
      if (!oldest) return this.#close(route)
      give(oldest)
    }
    this.#admit(route, hint)
  }

  #lookup(deviceId: string): DeviceRecord | undefined {
    const dv = this.#devices.get(deviceId)
    if (!dv || dv.state !== 'active') return undefined
    const mem = this.#mem.get(deviceId)
    // The class comes from the registry (a credential and the origin to check it), never from `caps` (E-12).
    const { presence, elevUntilS } = this.#devicePresence(deviceId, this.#d.now())
    return {
      pubD: fromHex(dv.pubD), revoked: mem?.revoking === true, expired: false, maxVerUsed: dv.maxVerUsed,
      // Never at the ceiling: a device that proves itself over it yields a session of its own (#makeRoom), it is not refused.
      liveSessions: Math.min(mem?.sessions.size ?? 0, SESSIONS_PER_DEVICE - 1), presence, elevUntil: elevUntilS,
    }
  }

  /** A device's presence, as a new session of it starts: no credential, or locked / unlocked by the portal's memory. */
  #devicePresence(deviceId: string, nowMs: number): { presence: Presence; elevUntilS: number } {
    if (this.#onlyReads(deviceId)) return { presence: PRESENCE.noCredential, elevUntilS: 0 }
    const p = this.#memOf(deviceId).presence
    return { presence: p.presence(nowMs), elevUntilS: p.elevUntilS(nowMs) }
  }

  /**
   * A session's presence. The session that concluded the pairing is born locked while it may still register its credential
   * (E-10: only the session family, then uv.register and the first uv.assert); past that, a device without one only reads.
   */
  #sessionPresence(s: SessionRoute, nowMs: number): { presence: Presence; elevUntilS: number } {
    const registering = this.#rp !== undefined && s.freshPair && nowMs - s.openedMs <= FRESH_PAIR_REGISTER_MS
    if (registering && !this.#devices.get(s.deviceId)?.credential && this.#ways(s.deviceId).length === 0) return { presence: PRESENCE.locked, elevUntilS: 0 }
    return this.#devicePresence(s.deviceId, nowMs)
  }

  /**
   * Frames of one route are handled one after the other: frame N+1 is dispatched only after frame N was handled and
   * its effects applied (a pairing that becomes a session, the AES-GCM counter per direction). The kind of the route is
   * read at dispatch, never at arrival.
   */
  #routeData(route: number, inner: Bytes): void {
    if (!this.#routes.has(route)) return
    let q = this.#queues.get(route)
    if (!q) { q = { tail: Promise.resolve(), pending: 0, bytes: 0 }; this.#queues.set(route, q) }
    // Counted in bytes, per route and for the house, and in frames before a session (a paired device's burst is not an attack):
    // a frame that would pass any ceiling closes its route. The WebSocket cannot be paused, so bytes are the last ceiling.
    const n = inner.length
    const over = this.#routes.get(route)!.kind !== 'session' && q.pending >= this.#lim.routeQueueMax ? `more than ${this.#lim.routeQueueMax} frames`
      : q.bytes + n > this.#lim.routeQueueBytesMax ? `more than ${this.#lim.routeQueueBytesMax} bytes`
        : this.#queuedBytes + n > this.#lim.houseQueueBytesMax ? `the house over ${this.#lim.houseQueueBytesMax} bytes` : undefined
    if (over) {
      this.#d.log(`route ${route}: ${over} waiting; closed`)
      this.#routeClosed(route)
      this.#d.send(encodeOuter({ type: 'ROUTE_CLOSE', routeId: route }))
      return
    }
    const queue = q
    queue.pending++
    queue.bytes += n
    this.#queuedBytes += n
    queue.tail = queue.tail.then(async () => {
      try {
        if (this.#queues.get(route) === queue) await this.#dispatch(route, inner)
      } catch (e) {
        this.#d.log(`route ${route}: frame failed (${(e as Error).message})`)
      } finally {
        // Released when the frame leaves memory: handled, or skipped because its route went.
        queue.pending--
        queue.bytes -= n
        this.#queuedBytes -= n
      }
    })
  }

  async #dispatch(route: number, inner: Bytes): Promise<void> {
    const r = this.#routes.get(route)
    if (!r) return
    const nowMs = this.#d.now()
    if (r.kind === 'admit') this.#hsEffects(r, await r.hs.onFrame(inner, nowMs))
    else if (r.kind === 'pair') {
      const pr = this.#pairing
      if (!pr) return this.#close(route)
      this.#pairEffects(await pr.p.onFrame(route, inner, nowMs))
    } else {
      r.lastFrameMs = nowMs
      const confirmed = r.session.peerRecvNext
      this.#sessionEffects(r, await r.session.receive(inner, nowMs))
      if (r.session.peerRecvNext > confirmed) { this.#queue.acked(r, r.session.peerRecvNext); this.#askAcks() }
    }
  }

  #routeClosed(route: number): void {
    const r = this.#routes.get(route)
    if (!r) return
    this.#routes.delete(route)
    this.#queues.delete(route)
    if (r.kind === 'admit') void r.hs.routeClosed()
    else if (r.kind === 'pair') void this.#pairing?.p.routeClosed(route, this.#d.now()).then((fx) => this.#pairEffects(fx))
    else this.#endSession(r, 'route closed by the relay')
  }

  #close(route: number): void {
    this.#routes.delete(route)
    this.#queues.delete(route)
    this.#d.send(encodeOuter({ type: 'ROUTE_CLOSE', routeId: route }))
  }

  /** The one place a frame leaves on a route: what goes to a session is counted until the device confirms it (./queue.ts). */
  #data(route: number, inner: Bytes): void {
    const r = this.#routes.get(route)
    if (!r) return
    this.#d.send(encodeOuter({ type: 'ROUTE_DATA', routeId: route, inner }))
    if (r.kind !== 'session') return
    this.#queue.sent(r, inner.length)
    this.#askAcks()
  }

  /** A PING to each session with enough unconfirmed, one at a time: asked as the bytes go, since a tick is long for a fast link. */
  #askAcks(): void {
    for (const s of this.#queue.wantsAck() as SessionRoute[]) {
      this.#queue.asked(s, s.session.sent)
      void s.session.ping(this.#d.now()).then((fx) => this.#sessionEffects(s, fx), (e: Error) => this.#d.log(`ping: ${e.message}`))
    }
  }

  #hsEffects(r: Extract<Route, { kind: 'admit' }>, fx: HouseHsEffect[]): void {
    for (const [i, e] of fx.entries()) {
      const at = e.t === 'established' ? undefined : e.notBeforeMs
      const wait = at === undefined ? 0 : at - this.#d.now()
      if (at !== undefined && wait > 0) {
        // `notBeforeMs` (the uniform failure of spec 4.2 rule 7): this effect and the rest leave from one timer, in their
        // order, after one reading of the clock. A timer and a clock reading per effect let the clock cross the instant
        // between two effects: the close went at once and the HS_FAIL it follows was dropped with its route.
        const rest = fx.slice(i).map((x) => (x.t !== 'established' && x.notBeforeMs !== undefined && x.notBeforeMs <= at ? { ...x, notBeforeMs: undefined } : x))
        setTimeout(() => this.#hsEffects(r, rest), wait)
        return
      }
      if (e.t === 'send') this.#data(r.route, e.frame)
      else if (e.t === 'close') { if (this.#routes.get(r.route) === r) this.#close(r.route) }
      else {
        const deviceId = toHex(e.device.deviceId)
        if (this.#routes.get(r.route) !== r || !this.#makeRoom(deviceId)) {
          void e.session.close(CLOSE.limit, this.#d.now()).then((x) => this.#flush(r.route, x))
          continue
        }
        this.#adopt(r.route, e.session, deviceId, false, r.hint)
        void this.#ticketUsed(deviceId, r.hint)
        const dv = this.#devices.get(deviceId)
        if (dv && e.device.ver > dv.maxVerUsed) dv.maxVerUsed = e.device.ver
        this.#d.note({ note: 'seen', deviceId, ver: e.device.ver })
        this.#audit('session.open', 'ok', deviceId)
      }
    }
  }

  /**
   * Room for one more session of `deviceId`, which just proved itself: over `sessionsPerDevice` it yields one of its own; at
   * `sessionsMax`, a stale one of the house goes, else one of the device that holds the most, never a device's only one.
   * False: none can yield, and the new one is refused.
   */
  #makeRoom(deviceId: string): boolean {
    const nowMs = this.#d.now()
    const all = [...this.#routes.values()].filter((r) => r.kind === 'session').filter((s) => !s.yielded)
    const own = all.filter((s) => s.deviceId === deviceId)
    if (own.length >= this.#lim.sessionsPerDevice) this.#yield(this.#mostStale(own, nowMs))
    else if (all.length >= this.#lim.sessionsMax) {
      const stale = all.filter((s) => this.#isStale(s, nowMs))
      const held = [...Map.groupBy(all, (s) => s.deviceId).values()].reduce((most, of) => (of.length > most.length ? of : most), [] as SessionRoute[])
      if (stale.length > 0) this.#yield(this.#mostStale(stale, nowMs))
      else if (held.length > 1) this.#yield(this.#mostStale(held, nowMs))
      else return false
    }
    return true
  }

  /** Both ends write a PING each HB_INTERVAL: a session silent for longer is most likely a connection that fell. */
  #isStale(s: SessionRoute, nowMs: number): boolean { return nowMs - s.lastFrameMs > HB_INTERVAL_MS }

  /** The session missed the least: the longest silent among the stale, else a hidden one, else the one with the oldest request. */
  #mostStale(of: SessionRoute[], nowMs: number): SessionRoute {
    const least = (list: SessionRoute[], at: (s: SessionRoute) => number): SessionRoute | undefined => list.toSorted((a, b) => at(a) - at(b))[0]
    return least(of.filter((s) => this.#isStale(s, nowMs)), (s) => s.lastFrameMs)
      ?? least(of.filter((s) => !s.visible), (s) => s.lastReqMs)
      ?? least(of, (s) => s.lastReqMs)!
  }

  /**
   * CLOSE.idle: the one code after which a page waits for the person instead of dialling again (remote/web ended()), so the
   * pages of a device never take the place of one another in a loop. Marked at once: the close is sealed asynchronously.
   */
  #yield(s: SessionRoute): void {
    s.yielded = true
    void s.session.close(CLOSE.idle, this.#d.now()).then((fx) => {
      this.#flush(s.route, fx)
      this.#endSession(s, 'yielded to a newer session')
    })
  }

  #adopt(route: number, session: Session, deviceId: string, freshPair: boolean, ticketId?: string): void {
    const nowMs = this.#d.now()
    const s: SessionRoute = { kind: 'session', route, session, deviceId, ...(ticketId !== undefined ? { ticketId } : {}), freshPair, openedMs: nowMs, lastReqMs: nowMs, lastFrameMs: nowMs, watching: false, visible: true, follows: { channels: false, regency: false, chats: false }, afar: new Set(), uvCtr: 0, strayWindowMs: nowMs, strays: 0 }
    this.#routes.set(route, s)
    this.#memOf(deviceId).sessions.add(s)
    this.#noteSessions()
  }

  /** The extension learns every change of the sessions: their count and, per device, since when and what it does. */
  #noteSessions(): void {
    this.#d.note({ note: 'sessions', count: this.#sessionCount(), live: this.#live() })
  }

  /** The devices with a live session: the oldest one's start, and `watching` when any of them follows who waits. */
  #live(): LiveDevice[] {
    const out: LiveDevice[] = []
    for (const [deviceId, mem] of this.#mem) {
      if (mem.sessions.size === 0) continue
      let since = Infinity
      let watching = false
      for (const s of mem.sessions) { since = Math.min(since, s.openedMs); watching ||= s.watching }
      out.push({ deviceId, since: new Date(since).toISOString(), ...(watching ? { doing: 'watching' as const } : {}) })
    }
    return out
  }

  #memOf(deviceId: string): DeviceMem {
    let m = this.#mem.get(deviceId)
    if (!m) {
      m = { acts: new ActCache<DoneAct>({ sizeOf: (d) => d.body.length }), pending: new Map(), sessions: new Set(), revoking: false, locks: 0, presence: new DevicePresence(this.#clock, this.#codes.triesOf(deviceId), this.#lim) }
      this.#mem.set(deviceId, m)
    }
    return m
  }

  #sessionCount(): number {
    let n = 0
    for (const r of this.#routes.values()) if (r.kind === 'session') n++
    return n
  }

  #flush(route: number, fx: SessionEffect[]): void {
    for (const e of fx) {
      if (e.t === 'send') this.#data(route, e.frame)
      else if (e.t === 'closed' && this.#routes.has(route)) this.#close(route)
    }
  }

  #sessionEffects(s: SessionRoute, fx: SessionEffect[]): void {
    for (const e of fx) {
      if (e.t === 'send') this.#data(s.route, e.frame)
      else if (e.t === 'closed') {
        this.#endSession(s, e.reason)
        if (this.#routes.has(s.route)) this.#close(s.route)
      } else if (e.ctype === 'REQ') this.#request(s, e.content)
      // A device writes only REQ and BIN, and its only BIN is the acknowledgement of a terminal's stream (fio-spec 19).
      else if (e.ctype === 'BIN') this.#peekAck(s, e.content)
      else void s.session.close(CLOSE.protocol, this.#d.now()).then((x) => this.#sessionEffects(s, x))
    }
  }

  #endSession(s: SessionRoute, reason: string): void {
    // However the session ends, nothing stays observed at tetherd on its account (closing twice is nothing).
    this.#peek?.closeOwner(s)
    if (this.#routes.get(s.route) === s) { this.#routes.delete(s.route); this.#queues.delete(s.route) }
    else if (!this.#mem.get(s.deviceId)?.sessions.has(s)) return // already ended: one line per session
    this.#audit('session.end', reason, s.deviceId)
    const left = this.#mem.get(s.deviceId)?.sessions
    left?.delete(s)
    // The device's last session ended (it went away, the link fell, the house closed it): its Diretos go at tetherd. A
    // device that comes back opens them again.
    if (!left || left.size === 0) this.#diretos?.releaseDevice(s.deviceId)
    s.session.drop('ended')
    this.#queue.endSession(s)
    this.#noteSessions()
  }

  /**
   * The person ends the live sessions of one device on the machine (CLOSE(0x01)): nothing is denied and the registry is
   * not touched, so the device may connect again. The extension writes the line of who asked; each session's own end
   * leaves its line here.
   */
  async endSessions(deviceId: string): Promise<SessionEnded> {
    const dv = this.#devices.get(deviceId)
    if (!dv || dv.state === 'revoked') throw new PortalError('not-found', 'nenhum aparelho pareado com esse id')
    const ended = this.#mem.get(deviceId)?.sessions.size ?? 0
    await this.#closeDevice(deviceId, CLOSE.normal)
    return { deviceId, ended }
  }

  async #closeDevice(deviceId: string, code: CloseCode): Promise<void> {
    const mem = this.#mem.get(deviceId)
    if (!mem) return
    await Promise.all([...mem.sessions].map(async (s) => {
      const fx = await s.session.close(code, this.#d.now())
      this.#flush(s.route, fx)
      this.#endSession(s, 'closed by the house')
    }))
  }

  /** Whether nothing more may be served on `s`: its device is not active (revoked, forgotten), a revocation runs, or `s` ended. */
  #closedTo(s: SessionRoute): boolean {
    return this.#deviceShut(s.deviceId) || !this.#mem.get(s.deviceId)?.sessions.has(s)
  }

  /** Whether the device is not active (revoked, forgotten) or its revocation runs. */
  #deviceShut(deviceId: string): boolean {
    const dv = this.#devices.get(deviceId)
    return !dv || dv.state !== 'active' || this.#mem.get(deviceId)?.revoking === true
  }

  /** Closes `s` as revoked without serving it (closing twice is nothing: the revocation may be closing it too). */
  async #shut(s: SessionRoute): Promise<void> {
    const fx = await s.session.close(CLOSE.revoked, this.#d.now())
    this.#flush(s.route, fx)
    this.#endSession(s, 'closed by the house')
  }

  // ---- requests ----------------------------------------------------------------------------------------------

  /**
   * One request as it arrives: refused at once when the gate refuses it, else in line (./queue.ts), where what it asks is
   * decided again as it starts (#start). A burst is ordered, never refused: `busy` is only an act that does not fit the memory.
   */
  #request(s: SessionRoute, content: Bytes): void {
    let req: Req
    try { req = decodeReq(content) } catch {
      void s.session.close(CLOSE.protocol, this.#d.now()).then((fx) => this.#sessionEffects(s, fx))
      return
    }
    // A device being revoked or forgotten, or a session already ended, is served nothing (RR4 B-4): the door shuts before
    // its sessions are down. Checked before the device's memory is looked up, so a revoked device's memory never comes back.
    if (this.#closedTo(s)) { void this.#shut(s); return }
    const nowMs = this.#d.now()
    s.lastReqMs = nowMs
    const { verdict } = this.#gateNow(s, req, nowMs)
    if (!verdict.ok) { const a = this.#refused(s, verdict); void this.#send(s, req.reqId, a.status, a.body); return }
    const { line } = verdict
    // The challenge a proof answers is taken as it arrives, whatever follows (one use): the wait here neither ages it nor lets
    // the next request's take its place.
    const asked: Asked = { atMs: nowMs, locks: this.#memOf(s.deviceId).locks }
    if (req.uvProof) { asked.challenge = s.uvPending; s.uvPending = undefined }
    // What an uncached act leaves is its own session's (a terminal's stream) or the same when repeated: never another's answer.
    // One made for another portal never runs, so it neither joins an equal one nor is joined: the other's answer is its own.
    const act = this.#remembered(line, req) && !this.#foreign(line, req) ? toHex(req.actId) : undefined
    const share = this.#shareKey(line, req)
    const refuse = (status: ResStatus, body: Bytes, result: string): void => {
      if (audited(line)) this.#audit(line.name, result, s.deviceId)
      void this.#send(s, req.reqId, status, body)
    }
    const how = this.#queue.enqueue({
      line, owner: s, device: s.deviceId, hidden: !s.visible, bytes: content.length + (share?.length ?? 0),
      ...(share !== undefined ? { share } : {}), ...(act !== undefined ? { act } : {}),
      serve: () => this.#start(s, line, req, asked),
      size: (a) => (a?.status === RES_STATUS.ok ? paddedSize(RES_OVERHEAD + a.body.length) + REC_OVERHEAD : 0),
      done: this.#answers(s, line, { reqId: req.reqId, op: req.op, actId: act === undefined ? undefined : req.actId, atMs: nowMs }),
    })
    if (how === 'full') refuse(RES_STATUS.limit, errorBody('busy'), 'limit:busy')
    else if (how === 'clash') refuse(RES_STATUS.badRequest, errorBody('bad-request'), statusName(RES_STATUS.badRequest))
  }

  /** An act whose outcome is kept for its actId. */
  #remembered(line: OpLine, req: Req): req is Req & { actId: Bytes } {
    return line.mutates && req.actId !== undefined && !UNCACHED_ACT_OPS.has(req.op)
  }

  /** An act made for another portal, which may have run it: this one cannot know. */
  #foreign(line: OpLine, req: Req): boolean {
    return req.born !== undefined && this.#remembered(line, req) && toHex(req.born) !== this.#born
  }

  /** What makes two waiting reads of a session one: the body as it came. Undefined: this one always runs by itself. */
  #shareKey(line: OpLine, req: Req): string | undefined {
    if (line.mutates || line.scope === 'session' || NOT_SHARED.has(line.name)) return undefined
    try { return UTF8.decode(req.body) } catch { return undefined }
  }

  #gateNow(s: SessionRoute, req: Req, nowMs: number): { verdict: GateVerdict; presence: Presence } {
    const { presence, elevUntilS } = this.#sessionPresence(s, nowMs)
    const scopes = new Set(this.#devices.get(s.deviceId)?.scopes ?? [])
    return { presence, verdict: gate(req, { scopes, presence, elevUntilS, freshPair: s.freshPair, openedMs: s.openedMs, nowMs }) }
  }

  /** The answer of a request the gate refused, its line of the audit written. */
  #refused(s: SessionRoute, v: Extract<GateVerdict, { ok: false }>): Answer {
    if (v.line && audited(v.line)) this.#audit(v.line.name, statusName(v.status), s.deviceId)
    // The page covers the screen when a `locked` comes without a reason.
    const idle = v.status === RES_STATUS.locked && this.#memOf(s.deviceId).presence.idleLocked(this.#d.now(), this.#ways(s.deviceId))
    return { status: v.status, body: v.status === RES_STATUS.unknownOp ? errorBody('unknown-op') : idle ? errorBody('idle-lock') : emptyBody() }
  }

  /**
   * One request as it starts: the door and the gate are asked again, since a revocation, a lock or a scope taken away while it
   * waited holds (RR4 B-4). Every request of a line that changes state or is a gesture leaves a line, accepted or refused
   * (plano §2; the test of remote.audit walks the table). It is written before the answer goes, so the answer never outruns
   * its record. Undefined: the session is shut, and nothing is answered.
   */
  async #start(s: SessionRoute, line: OpLine, req: Req, asked: Asked): Promise<Answer | undefined> {
    if (this.#closedTo(s)) {
      if (audited(line)) this.#audit(line.name, 'refused:revoked', s.deviceId)
      void this.#shut(s)
      return undefined
    }
    const nowMs = this.#d.now()
    const { verdict, presence } = this.#gateNow(s, req, nowMs)
    if (!verdict.ok) return this.#refused(s, verdict)
    const mem = this.#memOf(s.deviceId)
    if (req.actId) {
      const done = mem.acts.get(req.actId, nowMs)
      if (done) return this.#replay(s, line, req.op, done)
      // Its slot is not held while the first one's outcome is waited for (#answers).
      const pending = mem.pending.get(toHex(req.actId))
      if (pending) return { status: RES_STATUS.failed, body: errorBody('timeout'), pending, repeat: true }
    }
    if (this.#foreign(line, req)) {
      // Not kept: the same actId made for this portal still runs.
      if (audited(line)) this.#audit(line.name, 'unsure', s.deviceId)
      return { status: RES_STATUS.failed, body: errorBody('unsure') }
    }
    let body: Record<string, unknown>
    try {
      if (line.name === 'uv.register' && req.body.length > UV_REGISTER_BODY_MAX) throw new WireError('malformed', 'body too large')
      body = parseJsonObject(req.body)
      const allowed = line.body
      if (allowed && Object.keys(body).some((k) => !allowed.includes(k))) throw new WireError('malformed', 'unknown field')
    } catch {
      if (audited(line)) this.#audit(line.name, statusName(RES_STATUS.badRequest), s.deviceId)
      return { status: RES_STATUS.badRequest, body: errorBody('bad-request') }
    }
    let served: Served
    try {
      served = await this.#serve(s, line, req, body, presence, asked)
    } catch (e) {
      this.#d.log(`request ${line.name} failed: ${(e as Error).message}`)
      served = { status: RES_STATUS.failed, bytes: errorBody('failed') }
    }
    const { status, bytes } = served
    // Only an accepted gesture of the person resets the idle clock (E-11), never a refused one nor a read.
    if (status === RES_STATUS.ok && line.gesture && !served.noGesture) mem.presence.gesture(this.#d.now())
    if (served.final !== false && this.#remembered(line, req)) mem.acts.put(req.actId, { op: req.op, status, body: bytes }, this.#d.now())
    if (audited(line)) this.#audit(line.name, served.audit ?? statusName(status), s.deviceId, served.target)
    // Chained after the line above, so `late:<result>` always follows the `timeout` it corrects.
    if (served.late && audited(line)) void served.late.then((r) => this.#audit(line.name, `late:${r}`, s.deviceId, served.target))
    const pending = served.late && req.actId ? mem.pending.get(toHex(req.actId)) : undefined
    return { status, body: bytes, ...(served.after ? { after: served.after } : {}), ...(pending ? { pending } : {}) }
  }

  /** The kept outcome of an act, for a repeat of it: an actId names one act of one op, so on another op it is a malformed request. */
  #replay(s: SessionRoute, line: OpLine, op: number, done: DoneAct): Answer {
    const same = done.op === op
    if (audited(line)) this.#audit(line.name, same ? 'replay' : statusName(RES_STATUS.badRequest), s.deviceId)
    return same ? { status: done.status, body: done.body } : { status: RES_STATUS.badRequest, body: errorBody('bad-request') }
  }

  /** How one request is answered once the queue is done with it. Apart from #request, so it does not keep the request's body. */
  #answers(s: SessionRoute, line: OpLine, r: { reqId: number; op: number; actId: Bytes | undefined; atMs: number }): (o: Outcome<Answer | undefined>) => void | Promise<void> {
    return (o) => {
      if (o.t === 'dropped') {
        // An act dropped with its session is said; a read nobody waits for any more is only counted.
        if (audited(line)) this.#audit(line.name, `dropped:${o.why}`, s.deviceId)
        else if (o.why !== 'ended') this.#droppedReads++
        return
      }
      if (o.t === 'late') return this.#lateAct(s, line, r, o.joined)
      const a: Answer | undefined = o.t === 'served' ? o.value : { status: RES_STATUS.failed, body: errorBody('failed') }
      if (!a) return
      if (a.pending && (a.repeat || o.joined)) { void this.#answerOutcome(s, line, r, a.pending); return }
      if (o.joined && audited(line)) this.#audit(line.name, 'replay', s.deviceId)
      if (!line.mutates && a.status === RES_STATUS.ok) {
        // What was read may have waited for the link: the door and the gate are asked again as it leaves, for this session.
        if (this.#closedTo(s)) return
        const { verdict } = this.#gateNow(s, { reqId: r.reqId, op: r.op, body: NO_BODY }, this.#d.now())
        if (!verdict.ok) { const no = this.#refused(s, verdict); return this.#send(s, r.reqId, no.status, no.body) }
      }
      const leaving = this.#send(s, r.reqId, a.status, a.body)
      return o.joined || !a.after ? leaving : leaving.then(a.after)
    }
  }

  /**
   * An act that waited too long in line: `timeout`, kept for its actId before anyone is answered, so a repeat gets the same and
   * it never starts. What an earlier request with this actId left, or will leave, is the act's own outcome and stays.
   */
  #lateAct(s: SessionRoute, line: OpLine, r: { reqId: number; op: number; actId: Bytes | undefined }, joined: boolean): Promise<void> {
    const status = RES_STATUS.failed, body = errorBody('timeout')
    const mem = this.#mem.get(s.deviceId)
    if (mem && r.actId && !mem.pending.has(toHex(r.actId))) mem.acts.put(r.actId, { op: r.op, status, body }, this.#d.now())
    if (audited(line)) this.#audit(line.name, joined ? 'replay' : 'timeout', s.deviceId)
    return this.#send(s, r.reqId, status, body)
  }

  /**
   * A repeat of an act whose outcome is still to come (./writes.ts, ./acts.ts): it waits for it, within one deadline of its
   * path from its arrival; past it, `timeout` again. The act is never run a second time.
   */
  async #answerOutcome(s: SessionRoute, line: OpLine, r: { reqId: number; op: number; atMs: number }, pending: Promise<DoneAct>): Promise<void> {
    const deadline = isManageOp(line.name) ? (this.#d.actTimeoutMs ?? PIPE_ACT_TIMEOUT_MS)
      : isAppActOp(line.name) || isCreateSlotOp(line.name) ? (this.#d.appActTimeoutMs ?? APP_ACT_PORTAL_MS)
        : (this.#d.writeTimeoutMs ?? PIPE_WRITE_TIMEOUT_MS)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<undefined>((ok) => { timer = setTimeout(() => ok(undefined), Math.max(0, r.atMs + deadline - this.#d.now())) })
    try {
      const done = await Promise.race([pending, late])
      const a = this.#replay(s, line, r.op, done ?? { op: r.op, status: RES_STATUS.failed, body: errorBody('timeout') })
      await this.#send(s, r.reqId, a.status, a.body)
    } catch (e) { this.#d.log(`request ${line.name} failed: ${(e as Error).message}`) } finally { clearTimeout(timer) }
  }

  /** The handler of one request that passed the gate. Every body is built by the projector of its op (src/remote/projection.ts). */
  async #serve(s: SessionRoute, line: OpLine, req: Req, body: Record<string, unknown>, presence: Presence, asked: Asked): Promise<Served> {
    const dv = this.#devices.get(s.deviceId)
    const ok = (bytes: Bytes): Served => ({ status: RES_STATUS.ok, bytes })
    // A per-act line runs only after its proof verified against the challenge recomputed from THIS request (spec 7.4 point 4).
    if (line.presence === 'per-act') {
      const v = await this.#checkProof(s, line, req, asked)
      // Not kept for the actId: the same act may come again with a good proof.
      if (!v.ok) return { status: v.status, bytes: v.error ? errorBody(v.error) : emptyBody(), audit: v.audit, final: false }
    }
    if (line.name === 'procs.new') return this.#procNew(s, req, body)
    if (isAfarOp(line.name)) return this.#afarServe(s, line.name, body)
    if (isManageOp(line.name)) return this.#manage(s, line.name, req, body)
    if (isAppActOp(line.name) || isCreateSlotOp(line.name)) return this.#appAct(s, line.name, req, body)
    switch (line.name) {
      case 'session.info':
        return ok(resultBody('session.info', { born: this.#born, house: this.#fingerprint, name: this.#d.houseName, deviceId: s.deviceId, ver: s.session.ver, presence, scopes: dv?.scopes ?? [] }))
      case 'attention.list':
        return ok(resultBody('attention.list', this.#d.attention.items()))
      case 'attention.watch':
        if (!s.watching) { s.watching = true; this.#noteSessions() }
        return ok(resultBody('attention.watch', this.#d.attention.items()))
      case 'session.visible':
        if (typeof body.visible !== 'boolean') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
        s.visible = body.visible
        return ok(resultBody('session.visible', {}))
      case 'attention.push-key': {
        const push = this.#d.push
        if (!push) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented') }
        return ok(resultBody('attention.push-key', { key: push.publicKey, on: push.has(s.deviceId) }))
      }
      case 'attention.push-on': return this.#pushOn(s, body)
      case 'attention.push-off': return this.#pushOff(s)
      case 'channels.marks':
      case 'channels.page':
      case 'regency.tree':
      case 'create.options':
      case 'peek.agent.last-answer':
        return this.#extRead(s, line.name, body, dv?.scopes ?? [])
      case 'channels.say':
      case 'channels.react':
      case 'channels.vote':
      case 'channels.poll':
      case 'channels.seen':
      case 'channels.create':
      case 'channels.join':
      case 'channels.remove':
      case 'channels.mute':
      case 'channels.unmute':
      case 'channels.close':
      case 'channels.reopen':
      case 'channels.rename':
      case 'channels.give':
      case 'channels.poll-close':
      case 'channels.star':
        return this.#extWrite(s, line.name, req, body)
      case 'channels.file': return this.#fileRead(s, body)
      case 'users.card': return this.#userCard(body)
      case 'channels.upload': return this.#upload(s, body)
      case 'channels.upload-cancel': return this.#uploadCancel(s, body)
      case 'admit.renew': return this.#renew(s, body)
      case 'device.revoke-self':
        // Only lowers power: no proof needed. The registry's writer runs the revocation (spec 6.1 order).
        this.#d.note({ note: 'revoke-self', deviceId: s.deviceId })
        return ok(resultBody('device.revoke-self', {}))
      case 'session.lock':
        // Only lowers power: the device goes back to locked and the window closes, in every session of it (6.2).
        this.#lockDevice(s.deviceId)
        s.uvPending = undefined
        return ok(resultBody('session.lock', this.#presenceBody(s)))
      case 'peek.terminal.open': return this.#peekOpen(s, req, body)
      case 'peek.terminal.close': return this.#peekClose(s, body)
      case 'peek.terminal.input': return this.#peekInput(s, body)
      case 'peek.proc.open': return this.#peekOpen(s, req, body, 'peek.proc.open')
      case 'peek.proc.close': return this.#peekClose(s, body, 'peek.proc.close')
      case 'peek.browser.shot': return this.#browserShot(s, body)
      case 'peek.browser.part': return this.#browserPart(s, body)
      case 'chats.catalog':
        s.follows.chats = true
        return ok(resultBody('chats.catalog', { entries: this.#d.catalog ?? [] }))
      case 'chats.list': return this.#chatsList(s, dv?.scopes ?? [])
      case 'direct.open':
      case 'direct.close':
      case 'direct.read':
      case 'direct.card':
        return this.#directRead(s, line.name, body)
      case 'direct.send':
      case 'direct.answer':
        return this.#directWrite(s, line.name, req, body)
      case 'issues.list':
      case 'issues.read':
      case 'issues.activity':
      case 'boards.list':
      case 'boards.read':
      case 'boards.issues':
      case 'boards.more':
      case 'efforts.list':
      case 'efforts.read':
      case 'efforts.activity':
      case 'notes.list':
      case 'notes.read':
        return this.#itemsRead(line.name, body)
      case 'issues.set':
      case 'issues.resolve':
      case 'issues.approve':
      case 'issues.return':
      case 'issues.close':
      case 'issues.reopen':
      case 'boards.act':
      case 'efforts.answer':
      case 'notes.write':
        return this.#itemsWrite(s, line.name, req, body)
      case 'uv.challenge': return this.#uvChallenge(s, body)
      case 'uv.ways': return this.#uvWays(s.deviceId)
      case 'uv.assert': return this.#uvAssert(s, line, req, asked)
      case 'uv.register': return this.#uvRegister(s, body)
      case 'device.revoke': {
        const target = body.deviceId
        if (typeof target !== 'string' || !HEX32.test(target)) return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
        const t = this.#devices.get(target)
        if (!t || t.state === 'revoked') return { status: RES_STATUS.notFound, bytes: emptyBody(), target }
        // The registry's writer runs the revocation in the order of spec 6.1, and its line says which device asked.
        this.#d.note({ note: 'revoke-device', deviceId: s.deviceId, target })
        return { ...ok(resultBody('device.revoke', {})), target }
      }
      default:
        return { status: RES_STATUS.failed, bytes: errorBody('not-implemented') }
    }
  }

  /**
   * A line of the app's own screen, afar: its family checks it and asks tetherd (./afar/); the body is the projector's. The
   * first read of a thing makes the session follow its changes. An act's target goes to the audit, as any other's.
   *
   * An act that left and got no answer in time may have happened, so its `timeout` is its outcome and is kept for its actId:
   * the page sends the same act again, and it must not reach tetherd twice. So is `unsure`: the pipe failed after the act left,
   * or its answer could not be read. A family asks `barred` right before an act leaves (./afar/kinds.ts): a `timeout` or a
   * failure before that is of a read the act needed, nothing was sent, and it may run again.
   */
  async #afarServe(s: SessionRoute, op: AfarOp, body: Record<string, unknown>): Promise<Served> {
    // An answer, an interruption or a change of the controls is a use of that slot's Direto.
    if (op.startsWith('talk.') && typeof body.slotId === 'string') this.#diretos?.touch(s.deviceId, body.slotId)
    let left = false
    let aim: Aim = {}
    let a: AfarAnswer
    let bytes: Bytes
    try {
      a = await this.#afar.serve(op, body, () => { left = !this.#closedTo(s); return !left }, this.#devices.get(s.deviceId)?.scopes ?? [], s.deviceId)
      if (a.target !== undefined) aim = { target: a.target }
      if (!a.ok) {
        if (a.code === 'unsure') return left ? unsure(aim) : { status: a.status, bytes: errorBody('failed'), ...aim, final: false }
        return { status: a.status, bytes: errorBody(a.code), ...aim, ...(left && a.code === 'timeout' ? {} : { final: false }) }
      }
      bytes = resultBody(op, a.src as never)
    } catch (e) {
      if (!left) throw e
      this.#d.log(`act ${op}: its answer could not be read (${(e as Error).message})`)
      return unsure(aim)
    }
    if (bytes.length > READ_BODY_MAX) return { status: RES_STATUS.failed, bytes: errorBody('too-large'), ...aim }
    for (const name of a.follow ?? []) s.afar.add(name)
    return { status: RES_STATUS.ok, bytes, ...aim }
  }

  /** Something tetherd said that only the screen afar shows (./afar/). */
  afarNews(n: AfarNews): void { this.#afar.news(n) }

  /**
   * One read of a daemon extension (PIPE_REACH `ext-read`): the pair comes from EXT_READS by the line (./reads.ts), the
   * arguments are rebuilt here from the strict body of the line, and the body of the answer from the line's projector. A
   * read is no gesture and leaves no audit line (house.ts `audited`); its first success subscribes the session to the
   * thin notice of its family.
   */
  async #extRead(s: SessionRoute, op: Exclude<ExtReadOp, 'channels.file' | 'peek.browser.shot' | 'chats.list' | DirectOp | ItemsReadOp>, body: Record<string, unknown>, scopes: readonly string[]): Promise<Served> {
    const reads = this.#d.reads
    if (!reads) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented') }
    const bad: Served = { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    const count = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
    let bytes: Bytes
    try {
      switch (op) {
        case 'channels.marks': {
          const marks = await this.#marks!.get()
          this.#sawModerator(marks)
          bytes = resultBody(op, marks as MarksSource)
          break
        }
        case 'channels.page': {
          const { channel, before } = body
          const limit = body.limit ?? PAGE_LINES_MAX
          if (typeof channel !== 'string' || !CHANNEL_ID.test(channel)) return bad
          if (before !== undefined && !count(before, 1, Number.MAX_SAFE_INTEGER)) return bad
          if (!count(limit, 1, PAGE_LINES_MAX)) return bad
          const at = before !== undefined ? { before } : {}
          const answer = await reads.read(op, { channel, limit, ...at })
          this.#sawModerator(answer)
          bytes = resultBody(op, { answer, limit, ...at, home: this.#d.userHome })
          break
        }
        case 'regency.tree': {
          const view = await reads.read(op, {})
          // The first call's text is a line of a channel: the tree carries it only to a device that may read the channels.
          bytes = resultBody(op, { view, channels: scopes.includes(opByName('channels.marks')!.scope), home: this.#d.userHome })
          const v = (view && typeof view === 'object' ? view : {}) as { live?: unknown; sig?: unknown; asOf?: unknown }
          this.#feeds.sawTree(regencyChanged(v as RegencyChanged))
          break
        }
        // "+ Novo" (RR5 5.3): the choices; the projector drops every path (the folders go by id and label).
        case 'create.options':
          bytes = resultBody(op, { answer: await reads.read(op, {}) })
          break
        // An agent's last answer (RR6 6.4): the pair is the extension's own `last-answer`; the projector is the text's floor.
        case 'peek.agent.last-answer': {
          const a = peekLastAnswerArgs(body)
          if (typeof a === 'string') return bad
          bytes = resultBody(op, { answer: await reads.read(op, { slotId: a.slotId }), home: this.#d.userHome })
          break
        }
      }
    } catch (e) {
      if (!(e instanceof ReadError)) throw e
      if (e.why === 'limit') return { status: RES_STATUS.limit, bytes: emptyBody() }
      if (e.why === 'refused' && e.code === 'unknown-channel') return { status: RES_STATUS.notFound, bytes: emptyBody() }
      // tetherd has no handler for the pair: the extension is off (an extension with no product level, as the Regency, is off until
      // the person turns it on). The device is told so, and the log names the pair and the way out.
      if (e.why === 'refused' && e.code === 'unknown-request') {
        const pair = EXT_READS[op as ExtReadOp]
        this.#d.log(`read ${op}: a extensão ${pair?.ext ?? '?'} está desligada neste tether e não responde ao pedido ${pair?.name ?? op}; ligue-a em Configurações > Extensões e tente de novo`)
        return { status: RES_STATUS.failed, bytes: errorBody('extension-off') }
      }
      if (e.why !== 'refused' || e.code !== 'bad-request') this.#d.log(`read ${op}: ${e.message}`)
      return { status: RES_STATUS.failed, bytes: errorBody('failed') }
    }
    if (bytes.length > READ_BODY_MAX) return { status: RES_STATUS.failed, bytes: errorBody('too-large') }
    if (op === 'regency.tree') s.follows.regency = true
    else if (op !== 'create.options' && op !== 'peek.agent.last-answer') s.follows.channels = true
    return { status: RES_STATUS.ok, bytes }
  }

  /**
   * `chats.list` (M2): the directs from the slots the portal keeps (AttentionView, fed by the pipe's `list` and events), and,
   * to a device that also holds `channels`, the rooms from the marks every device shares (#marks: one answer for all, kept
   * until the next `channels` event). Nothing else is read, and nothing of the Regency. Its first success subscribes the
   * session to `chats.changed`.
   */
  async #chatsList(s: SessionRoute, scopes: readonly string[]): Promise<Served> {
    let marks: MarksSource | undefined
    if (scopes.includes(opByName('channels.marks')!.scope) && this.#marks) {
      try {
        marks = await this.#marks.get() as MarksSource
        this.#sawModerator(marks)
      } catch (e) {
        if (!(e instanceof ReadError)) throw e
        if (e.why === 'limit') return { status: RES_STATUS.limit, bytes: emptyBody() }
        // The channels are off or failed: the list goes with its directs, and says it has no rooms (`channels: false`).
        if (e.why !== 'refused' || e.code !== 'unknown-request') this.#d.log(`read chats.list: ${e.message}`)
      }
    }
    const home = this.#d.userHome
    const bytes = resultBody('chats.list', { slots: this.#d.attention.slots(), direct: this.#direct, canDirect: scopes.includes(EVT.directEvents.scope), ...(marks ? { marks } : {}), ...(home ? { home } : {}) })
    if (bytes.length > READ_BODY_MAX) return { status: RES_STATUS.failed, bytes: errorBody('too-large') }
    this.#feeds.sawDirects(this.#directsKey())
    s.follows.chats = true
    return { status: RES_STATUS.ok, bytes }
  }

  /** The directs as a device sees them, as one string: what `chats.changed` compares. One pass over the kept slots. */
  #directsKey(): string {
    return chatDirectsKey(this.#d.attention.slots(), this.#direct, this.#d.userHome)
  }


  // ---- the Direto from afar (tether de bolso) ---------------------------------------------------------------------

  /** Whether the device may hold a Direto open now: active, not being revoked, holding `direct`, not locked. */
  #mayHoldDirect(deviceId: string, nowMs: number): boolean {
    if (this.#deviceShut(deviceId) || !this.#mem.has(deviceId)) return false
    if (!(this.#devices.get(deviceId)?.scopes ?? []).includes(EVT.directEvents.scope)) return false
    return this.#devicePresence(deviceId, nowMs).presence !== PRESENCE.locked
  }

  /** At each tick: a device that may no longer hold its Diretos (locked by idleness, shut) lets them go. Only the holders are looked at. */
  #directSweep(nowMs: number): void {
    const holds = this.#diretos
    if (!holds) return
    for (const d of holds.devices()) if (!this.#mayHoldDirect(d, nowMs)) holds.releaseDevice(d)
  }

  /** tetherd forgot a slot: its Direto went with it there; the holds are forgotten here (no close is sent). */
  slotRemoved(slotId: string): void { this.#diretos?.slotGone(slotId) }

  /** Readers the portal holds at tetherd, and the opens and closes it sent (a test and the status read them). */
  directLoad(): { held: number; opens: number; closes: number } {
    return { held: this.#diretos?.size ?? 0, opens: this.#diretos?.opens ?? 0, closes: this.#diretos?.closes ?? 0 }
  }

  /**
   * The Direto's reads: open (one per device and slot, ./direct.ts), close, a page, the card. The arguments are rebuilt from
   * the strict body (src/remote/direct.ts); the pair is the line's (reach.ts EXT_READS); the answer goes through the line's
   * projector. No gesture, no audit line, as every read.
   */
  async #directRead(s: SessionRoute, op: 'direct.open' | 'direct.close' | 'direct.read' | 'direct.card', body: Record<string, unknown>): Promise<Served> {
    const a = directArgs(op, body)
    if (a === 'bad-request') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    if (op === 'direct.close') {
      this.#diretos?.release(s.deviceId, a.slot)
      return { status: RES_STATUS.ok, bytes: resultBody(op, {}) }
    }
    let answer: unknown
    let released: string | undefined
    if (op === 'direct.open') {
      const holds = this.#diretos
      if (!holds) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented') }
      if (this.#closedTo(s)) return { status: RES_STATUS.failed, bytes: errorBody('failed') }
      const o = await holds.open(s.deviceId, a.slot, () => !this.#closedTo(s) && s.session.state === 'open' && this.#mayHoldDirect(s.deviceId, this.#d.now()))
      if (!o.ok) {
        if (o.why === 'refused') return this.#directRefused(op, o.code)
        if (o.why === 'timeout') return { status: RES_STATUS.failed, bytes: errorBody('timeout') }
        return { status: RES_STATUS.failed, bytes: errorBody('failed') }
      }
      answer = o.answer
      released = o.released
    } else {
      this.#diretos?.touch(s.deviceId, a.slot)
      const reads = this.#d.reads
      if (!reads) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented') }
      try { answer = await reads.read(op, { ...a }) } catch (e) {
        if (!(e instanceof ReadError)) throw e
        if (e.why === 'limit') return { status: RES_STATUS.limit, bytes: emptyBody() }
        if (e.why === 'refused') return this.#directRefused(op, e.code)
        if (e.why === 'timeout') return { status: RES_STATUS.failed, bytes: errorBody('timeout') }
        this.#d.log(`read ${op}: ${e.message}`)
        return { status: RES_STATUS.failed, bytes: errorBody('failed') }
      }
    }
    const bytes = resultBody(op, { answer, home: this.#d.userHome, ...(released !== undefined ? { released } : {}) })
    if (bytes.length > READ_BODY_MAX) return { status: RES_STATUS.failed, bytes: errorBody('too-large') }
    return { status: RES_STATUS.ok, bytes }
  }

  /** A refusal of the extension by its code: a slot that is not there is 0x06; an odd argument 0x01; the extension off says so. */
  #directRefused(op: string, code: string | undefined): Served {
    if (code === 'unknown-slot') return { status: RES_STATUS.notFound, bytes: errorBody('unknown-slot') }
    if (code === 'bad-request') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    if (code === 'unknown-request') {
      this.#d.log(`${op}: a extensão for-agents está desligada neste tether e não responde ao Direto; ligue-a em Configurações > Extensões e tente de novo`)
      return { status: RES_STATUS.failed, bytes: errorBody('extension-off') }
    }
    this.#d.log(`${op}: refused ${code ?? '?'}`)
    return { status: RES_STATUS.failed, bytes: errorBody('failed') }
  }

  /**
   * The person's text and her answer (EXT_WRITES): the arguments rebuilt from the strict body, the door conferred again as
   * the write goes (RR4 B-4), then the write path, as a speech goes (#extWrite): answered by the deadline, its real outcome
   * kept for the actId. The extension's own refusals (`with-user`, `busy`, `no-request`, ...) are its RESULT and go back as
   * the op's result, unchanged. The audit's target is the slot; the text never goes to it.
   */
  async #directWrite(s: SessionRoute, op: 'direct.send' | 'direct.answer', req: Req, body: Record<string, unknown>): Promise<Served> {
    const writes = this.#d.writes
    if (!writes) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    const a = directArgs(op, body)
    if (a === 'bad-request') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request'), final: false }
    const target = a.slot
    if (this.#closedTo(s)) return { status: RES_STATUS.failed, bytes: errorBody('failed'), audit: 'refused:revoked', target, final: false }
    this.#diretos?.touch(s.deviceId, target)
    const outcome = (o: WriteOutcome): Served => {
      if (o.ok) {
        const bytes = resultBody(op, { answer: o.result, home: this.#d.userHome })
        const r = o.result && typeof o.result === 'object' ? (o.result as { ok?: unknown; reason?: unknown }) : {}
        return { status: RES_STATUS.ok, bytes, target, ...(r.ok === false && typeof r.reason === 'string' ? { audit: `refused:${r.reason}` } : {}) }
      }
      const e = o.error
      if (e.why === 'limit') return { status: RES_STATUS.limit, bytes: errorBody('busy'), audit: 'limit:busy', target }
      if (e.why === 'timeout') return { status: RES_STATUS.failed, bytes: errorBody('timeout'), audit: 'timeout', target }
      if (e.why === 'refused') return { ...this.#directRefused(op, e.code), target, audit: `refused:${e.code ?? '?'}` }
      this.#d.log(`write ${op}: ${e.message}`)
      return unsure({ target })
    }
    return this.#flown(this.#memOf(s.deviceId), req, writes.write(op, { ...a }), outcome, { target })
  }

  /**
   * The Direto's feed (`direct.events` / `direct.card` / `direct.reset` of the for-agents extension): only to the open
   * sessions of the devices that hold that slot's Direto, each gated by its line (scope and presence). One body for all. A
   * burst too large for one record goes as `direct.reset`: the device reads the page again.
   */
  #directFeed(name: string, payload: unknown): void {
    const line: (typeof EVT)['directEvents' | 'directCard' | 'directReset'] | undefined = name === DIRECT_EVENT.events ? EVT.directEvents : name === DIRECT_EVENT.card ? EVT.directCard : name === DIRECT_EVENT.reset ? EVT.directReset : undefined
    const slot = payload && typeof payload === 'object' ? (payload as { slot?: unknown }).slot : undefined
    if (!line || typeof slot !== 'string') return
    const holders = this.#diretos?.holders(slot)
    if (!holders || holders.size === 0) return
    let evt = this.#evt(line, { payload, home: this.#d.userHome })
    if (evt.length > READ_BODY_MAX) evt = this.#evt(EVT.directReset, { payload: { slot, degraded: false } })
    const nowMs = this.#d.now()
    for (const deviceId of holders) {
      const scopes = new Set(this.#devices.get(deviceId)?.scopes ?? [])
      for (const r of this.#mem.get(deviceId)?.sessions ?? []) {
        if (r.session.state !== 'open') continue
        if (!gateEvent(line, { scopes, presence: this.#sessionPresence(r, nowMs).presence })) continue
        this.#peekWrite(r, 'EVT', evt)
      }
    }
  }

  // ---- issues, boards and efforts from afar (tether de bolso, item 5) ------------------------------------------------

  /**
   * The reads of issues, boards and efforts: the arguments rebuilt from the strict body (src/remote/items.ts), the pair is
   * the line's (reach.ts EXT_READS), the answer goes through the line's projector (the machine's paths out). No gesture, no
   * audit line, as every read.
   */
  async #itemsRead(op: ItemsReadOp, body: Record<string, unknown>): Promise<Served> {
    const reads = this.#d.reads
    if (!reads) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented') }
    const a = itemsArgs(op, body)
    if (a === 'bad-request') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    let answer: unknown
    try { answer = await reads.read(op, a) } catch (e) {
      if (!(e instanceof ReadError)) throw e
      if (e.why === 'limit') return { status: RES_STATUS.limit, bytes: emptyBody() }
      if (e.why === 'refused') return this.#itemsRefused(op, e.code)
      if (e.why === 'timeout') return { status: RES_STATUS.failed, bytes: errorBody('timeout') }
      this.#d.log(`read ${op}: ${e.message}`)
      return { status: RES_STATUS.failed, bytes: errorBody('failed') }
    }
    const bytes = resultBody(op, { answer, home: this.#d.userHome })
    if (bytes.length > READ_BODY_MAX) return { status: RES_STATUS.failed, bytes: errorBody('too-large') }
    return { status: RES_STATUS.ok, bytes }
  }

  /** A refusal of the extension by its code: what is not there is 0x06; an odd argument 0x01; the extension off says so. */
  #itemsRefused(op: ItemsOp, code: string | undefined): Served {
    if ((ITEMS_NOT_FOUND_CODES as readonly (string | undefined)[]).includes(code)) return { status: RES_STATUS.notFound, bytes: errorBody(code as ErrorCode) }
    if (code === 'bad-arg' || code === 'bad-ref' || code === 'bad-request') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    if (code === 'unknown-request') {
      const ext = op.slice(0, op.indexOf('.'))
      this.#d.log(`${op}: a extensão ${ext} está desligada neste tether e não responde de longe; ligue-a em Configurações > Extensões e tente de novo`)
      return { status: RES_STATUS.failed, bytes: errorBody('extension-off') }
    }
    // A note (or a previewed file) over the ceiling from afar (src/remote/items.ts NOTE_FILE_MAX); a preview written to.
    if (code === 'too-large' || code === 'read-only') return { status: RES_STATUS.failed, bytes: errorBody(code) }
    if ((ITEMS_ERROR_CODES as readonly (string | undefined)[]).includes(code)) return { status: RES_STATUS.failed, bytes: errorBody(code as ErrorCode) }
    this.#d.log(`${op}: refused ${code ?? '?'}`)
    return { status: RES_STATUS.failed, bytes: errorBody('failed') }
  }

  /**
   * The person's acts on an issue or an effort (EXT_WRITES): the arguments rebuilt from the strict body, the door conferred
   * again as the write goes (RR4 B-4), then the write path, as a speech goes (#extWrite): answered by the deadline, its real
   * outcome kept for the actId. The audit's target is the issue or the effort; no text goes to it.
   */
  async #itemsWrite(s: SessionRoute, op: ItemsWriteOp, req: Req, body: Record<string, unknown>): Promise<Served> {
    const writes = this.#d.writes
    if (!writes) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    const a = itemsArgs(op, body)
    if (a === 'bad-request') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request'), final: false }
    const target = itemsTarget(a)
    if (this.#closedTo(s)) return { status: RES_STATUS.failed, bytes: errorBody('failed'), audit: 'refused:revoked', target, final: false }
    const outcome = (o: WriteOutcome): Served => {
      if (o.ok) {
        const bytes = resultBody(op, { answer: o.result, home: this.#d.userHome })
        return bytes.length > READ_BODY_MAX ? { status: RES_STATUS.failed, bytes: errorBody('too-large'), target } : { status: RES_STATUS.ok, bytes, target }
      }
      const e = o.error
      if (e.why === 'limit') return { status: RES_STATUS.limit, bytes: errorBody('busy'), audit: 'limit:busy', target }
      if (e.why === 'timeout') return { status: RES_STATUS.failed, bytes: errorBody('timeout'), audit: 'timeout', target }
      if (e.why === 'refused') return { ...this.#itemsRefused(op, e.code), target, audit: `refused:${e.code ?? '?'}` }
      this.#d.log(`write ${op}: ${e.message}`)
      return unsure({ target })
    }
    return this.#flown(this.#memOf(s.deviceId), req, writes.write(op, a), outcome, { target })
  }

  /**
   * An issue, a board or an effort changed (the extensions' own event to the app): `items.changed` to every open session
   * whose device holds `items` (scope and presence by the event's line), at most once per item per gap (./feeds.ts); a change
   * while the relay is congested is held for the tick.
   */
  #itemChanged(n: ItemsChanged): void {
    if (this.#congestedNow()) return this.#items.hold(n)
    const now = this.#items.note(n, this.#d.now())
    if (now) void this.#pushEvent(EVT.itemsChanged, now, () => true).catch((e: Error) => this.#d.log(`items.changed: ${e.message}`))
  }

  /** How many items the pace of `items.changed` remembers now (a test reads it). */
  itemsLoad(): number { return this.#items.size }

  /**
   * One write of a daemon extension (the pairs of EXT_WRITES: the person's speech in a channel, step 4.2a). Order: the body
   * checked field by field and the arguments rebuilt (src/remote/talk.ts), then the ONE pair of
   * the line through the write path (./writes.ts), never the read path's slots. The device is answered by the deadline;
   * the real outcome is kept for the actId whenever it comes (a repeat waits for it meanwhile, #answerOutcome), so a resend
   * after reconnecting never speaks twice. Nothing here keeps an answer that was not tetherd's: a refusal before the pipe
   * or a `timeout` is `final: false`. The audit's target is the channel; the text never goes to it (M-10).
   */
  async #extWrite(s: SessionRoute, op: ExtWriteOp & TalkOp, req: Req, body: Record<string, unknown>): Promise<Served> {
    const writes = this.#d.writes
    if (!writes) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    const checked = talkArgs(op, body)
    if (typeof checked === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody(checked), final: false }
    const target = checked.channel
    // Checked again as the write is dispatched (RR4 B-4): a revocation that began while this request waited sends nothing.
    // From here to writes.write nothing awaits, so no revocation slips in between (nor are a speech's files marked said).
    if (this.#closedTo(s)) return { status: RES_STATUS.failed, bytes: errorBody('failed'), audit: 'refused:revoked', target, final: false }
    const mem = this.#memOf(s.deviceId)
    // A speech's files: the ones uploaded under its own actId, whole, of this channel; tetherd gets their paths (never the
    // device's words) and copies them as it does the app's. Missing or not whole: `0x06 unknown-file`, nothing sent.
    let act: string | undefined
    if (checked.files) {
      const files = this.#d.files
      if (!files) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
      act = toHex(req.actId!)
      const sources = files.forSpeech(s.deviceId, act, target, checked.files)
      if (!sources) return { status: RES_STATUS.notFound, bytes: errorBody('unknown-file'), audit: 'refused:unknown-file', target, final: false }
      checked.args.files = sources
    }
    const flight = writes.write(op, checked.args)
    if (act !== undefined) {
      const files = this.#d.files!
      const speech = act
      // Its temporary files go once tetherd answered (it copied them, or refused); a speech never sent keeps them for a resend.
      void flight.settled.then((o) => files.settled(s.deviceId, speech, o.ok === false && o.error.why === 'limit'))
    }
    return this.#flown(mem, req, flight, (o) => this.#written(op, o, target), { target })
  }

  /**
   * A write in flight (./writes.ts), as the device sees it: answered by the deadline; its real outcome kept for the actId
   * whenever it comes (a repeat waits for it meanwhile, #answerOutcome), so a resend after reconnecting never acts twice. Past
   * the deadline the act may still happen: its real outcome gets its own audit line when it comes (RR4 B-3, M-10). An answer
   * that cannot be read is `unsure`: tetherd did the act.
   */
  async #flown(mem: DeviceMem, req: Req, flight: WriteFlight, read: (o: WriteOutcome) => Served, aim: Aim): Promise<Served> {
    const outcome = (o: WriteOutcome): Served => { try { return read(o) } catch (e) { return this.#unread(req, e, aim) } }
    const id = req.actId ? toHex(req.actId) : undefined
    if (id && req.actId) {
      const actId = req.actId
      const kept = flight.settled.then((o): DoneAct => {
        const sv = outcome(o)
        // `limit`: never sent, so nothing to keep; any other outcome is the act's, whatever the device was told.
        if (!(o.ok === false && o.error.why === 'limit') && !UNCACHED_ACT_OPS.has(req.op)) mem.acts.put(actId, { op: req.op, status: sv.status, body: sv.bytes }, this.#d.now())
        return { op: req.op, status: sv.status, body: sv.bytes }
      })
      mem.pending.set(id, kept)
      void kept.finally(() => { if (mem.pending.get(id) === kept) mem.pending.delete(id) })
    }
    try {
      return { ...outcome({ ok: true, result: await flight.answer }), final: false }
    } catch (e) {
      const error = e instanceof WriteError ? e : new WriteError('failed')
      // Past the deadline the act may still happen: its real outcome gets its own audit line when it comes (RR4 B-3, M-10).
      const late = error.why === 'timeout'
        ? flight.settled.then((o) => { const sv = outcome(o); return sv.audit ?? statusName(sv.status) })
        : undefined
      return { ...outcome({ ok: false, error }), final: false, ...(late ? { late } : {}) }
    }
  }

  /** tetherd did the act and what it answered cannot be read. */
  #unread(req: Req, e: unknown, aim: Aim): Served {
    this.#d.log(`act ${opByCode(req.op)?.name ?? '?'}: its answer could not be read (${(e as Error).message})`)
    return unsure(aim)
  }

  /**
   * `channels.file`: one chunk of a file of a line. The line is read from tetherd (one line of `history`, the pair of
   * EXT_READS), its path taken from there, and the file given only by ./files.ts's rule (inside that channel's folder once
   * resolved). Every refusal of where the file is (no line, no file at that index, a path outside, a link out, gone) is the
   * same `0x06`. The first chunk of a file leaves an audit line with its size (never its name).
   */
  async #fileRead(s: SessionRoute, body: Record<string, unknown>): Promise<Served> {
    const reads = this.#d.reads
    const files = this.#d.files
    if (!reads || !files) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented') }
    const a = fileReadArgs(body)
    if (typeof a === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    const notFound: Served = { status: RES_STATUS.notFound, bytes: emptyBody() }
    let answer: unknown
    try { answer = await reads.read('channels.file', { channel: a.channel, before: a.seq + 1, limit: 1 }) } catch (e) {
      if (!(e instanceof ReadError)) throw e
      if (e.why === 'limit') return { status: RES_STATUS.limit, bytes: errorBody('busy') }
      if (e.why === 'refused' && e.code === 'unknown-channel') return notFound
      this.#d.log(`read channels.file: ${e.message}`)
      return { status: RES_STATUS.failed, bytes: errorBody('failed') }
    }
    const path = linePathOf(answer, a.seq, a.file)
    if (!path) return notFound
    const c = await files.chunk(a.channel, path, a.offset)
    if (c === 'not-found') return notFound
    if (c === 'busy') return { status: RES_STATUS.limit, bytes: errorBody('busy') }
    if (c === 'too-large') return { status: RES_STATUS.failed, bytes: errorBody('too-large') }
    if (c === 'bad-request') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    if (a.offset === 0) this.#audit('channels.file', `ok:${c.size}`, s.deviceId, a.channel)
    return { status: RES_STATUS.ok, bytes: resultBody('channels.file', c) }
  }

  /**
   * `channels.upload`: one chunk of a file of a speech still to be said (./files.ts). A repeat changes nothing; an offset
   * the portal is not at answers where it is (`received`), so a device that comes back goes on from there. The last chunk's
   * audit line carries the file's size; the others are `ok` (the audit counts equal lines together).
   */
  async #upload(s: SessionRoute, body: Record<string, unknown>): Promise<Served> {
    const files = this.#d.files
    if (!files) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    const a = uploadArgs(body)
    if (a === 'too-large') return { status: RES_STATUS.badRequest, bytes: errorBody('too-large') }
    if (typeof a === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    const target = a.channel
    const shut: Served = { status: RES_STATUS.failed, bytes: errorBody('failed'), audit: 'refused:revoked', target, final: false }
    if (this.#closedTo(s)) return shut
    const r = await files.upload(s.deviceId, a)
    // Revoked while the chunk was written: what it left goes now, the forgetting of the device having run before it (RR4 B-4).
    if (this.#deviceShut(s.deviceId)) { await files.forgetDevice(s.deviceId); return shut }
    switch (r) {
      case 'busy': return { status: RES_STATUS.limit, bytes: errorBody('busy'), audit: 'limit:busy', target, final: false }
      case 'not-found': return { status: RES_STATUS.notFound, bytes: errorBody('unknown-channel'), target }
      case 'bad-request': return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request'), target }
      case 'secret-file': return { status: RES_STATUS.failed, bytes: errorBody('secret-file'), audit: 'refused:secret-file', target }
      case 'failed': return { status: RES_STATUS.failed, bytes: errorBody('failed'), target, final: false }
    }
    return { status: RES_STATUS.ok, bytes: resultBody('channels.upload', r), target, ...(r.done ? { audit: `done:${a.size}` } : {}) }
  }

  /** `channels.upload-cancel`: the files of a speech still to be said go (one, or all). */
  async #uploadCancel(s: SessionRoute, body: Record<string, unknown>): Promise<Served> {
    const files = this.#d.files
    if (!files) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    const a = cancelArgs(body)
    if (typeof a === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    await files.cancel(s.deviceId, a.act, a.file)
    return { status: RES_STATUS.ok, bytes: resultBody('channels.upload-cancel', {}) }
  }

  /** The answer of a write's outcome: the line's projector on success, tetherd's code mapped by TALK_REFUSALS otherwise. */
  #written(op: ExtWriteOp & TalkOp, o: WriteOutcome, target: string): Served {
    if (o.ok) {
      const bytes = resultBody(op, { answer: o.result })
      return bytes.length > READ_BODY_MAX ? { status: RES_STATUS.failed, bytes: errorBody('too-large'), target } : { status: RES_STATUS.ok, bytes, target }
    }
    const e = o.error
    if (e.why === 'limit') return { status: RES_STATUS.limit, bytes: errorBody('busy'), audit: 'limit:busy', target }
    if (e.why === 'timeout') return { status: RES_STATUS.failed, bytes: errorBody('timeout'), audit: 'timeout', target }
    if (e.why === 'refused' && isTalkRefusal(e.code)) return { status: TALK_REFUSALS[e.code], bytes: errorBody(e.code), audit: `refused:${e.code}`, target }
    this.#d.log(`write ${op}: ${e.message}`)
    if (e.why === 'failed') return unsure({ target })
    return { status: RES_STATUS.failed, bytes: errorBody('failed'), target }
  }

  /**
   * The card of a user, read only: `user` is the id of its identity, absent it is the person's. By the act path (./acts.ts),
   * whose reads have a ceiling and a deadline of their own, and which checks the message by tetherd's rule before sending.
   */
  async #userCard(body: Record<string, unknown>): Promise<Served> {
    const acts = this.#d.acts
    if (!acts) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented') }
    const { user } = body
    if (user !== undefined && (typeof user !== 'string' || user === '' || user.length > USER_ID_MAX)) return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    try {
      const bytes = resultBody('users.card', { answer: await acts.read({ t: 'user-card', ...(user !== undefined ? { user } : {}) }) })
      return bytes.length > READ_BODY_MAX ? { status: RES_STATUS.failed, bytes: errorBody('too-large') } : { status: RES_STATUS.ok, bytes }
    } catch (e) {
      const { why, code } = e instanceof ActError ? e : new ActError('failed')
      if (why === 'limit') return { status: RES_STATUS.limit, bytes: errorBody('busy') }
      if (why === 'timeout') return { status: RES_STATUS.failed, bytes: errorBody('timeout') }
      // tetherd refuses a well-formed `user-card` as `bad-request` for one reason: nobody has this id.
      if (code === 'bad-request') return { status: RES_STATUS.notFound, bytes: emptyBody() }
      this.#d.log(`read users.card: ${code ?? why}`)
      return { status: RES_STATUS.failed, bytes: errorBody('failed') }
    }
  }

  /**
   * One management act (RR5 5.2, fio-spec 16): the body checked field by field and the ONE pipe message of the op rebuilt
   * (src/remote/manage.ts), the door conferred again as it is dispatched (RR4 B-4), then the act path (./acts.ts), which
   * checks the message by tetherd's own rule before sending. The target is the real id the device named; tetherd resolves
   * it and a stale one comes back `0x06`. A read answers through the projector; an act like a write (#extWrite): by its
   * deadline to the device, its real outcome kept for the actId whenever it comes (a repeat waits for it meanwhile), so a
   * resend after reconnecting never stops or restarts twice. Refused "in use by another", the answer carries the uses of
   * the others (a fresh read of the process), the board the app shows; going ahead is the `-force` op, a second act.
   */
  async #manage(s: SessionRoute, op: ManageOp, req: Req, body: Record<string, unknown>): Promise<Served> {
    const acts = this.#d.acts
    if (!acts) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    const checked = manageArgs(op, body)
    if (typeof checked === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody(checked), final: false }
    const { msg, target } = checked
    const aim = target === '' ? {} : { target }
    if (this.#closedTo(s)) return { status: RES_STATUS.failed, bytes: errorBody('failed'), audit: 'refused:revoked', ...aim, final: false }
    if (!opByName(op)!.mutates) {
      try {
        const reply = await acts.read(msg)
        const bytes = resultBody(op, { answer: reply })
        return bytes.length > READ_BODY_MAX ? { status: RES_STATUS.failed, bytes: errorBody('too-large') } : { status: RES_STATUS.ok, bytes }
      } catch (e) {
        return this.#acted(op, { ok: false, error: e instanceof ActError ? e : new ActError('failed') }, target)
      }
    }
    const flight = acts.act(msg)
    // The real outcome as the device would be told it (the board of uses read once), whenever tetherd answers.
    const result = flight.settled.then((o) => this.#acted(op, o, target)).catch((e: unknown) => this.#unread(req, e, aim))
    const mem = this.#memOf(s.deviceId)
    if (req.actId) {
      const actId = req.actId
      const id = toHex(actId)
      const kept = Promise.all([flight.settled, result]).then(([o, sv]): DoneAct => {
        if (!(o.ok === false && o.error.why === 'limit')) mem.acts.put(actId, { op: req.op, status: sv.status, body: sv.bytes }, this.#d.now())
        return { op: req.op, status: sv.status, body: sv.bytes }
      })
      mem.pending.set(id, kept)
      void kept.finally(() => { if (mem.pending.get(id) === kept) mem.pending.delete(id) })
    }
    try {
      await flight.answer
    } catch (e) {
      if (e instanceof ActError && e.why === 'timeout') {
        const late = result.then((sv) => sv.audit ?? statusName(sv.status))
        return { status: RES_STATUS.failed, bytes: errorBody('timeout'), audit: 'timeout', ...aim, final: false, late }
      }
    }
    return { ...(await result), final: false }
  }

  /**
   * "Novo processo" from afar (RR5 5.5, fio-spec 18; src/remote/procs-new.ts). Its proof was verified before (per-act). In
   * order: the body checked and the secret rules applied (a refusal names the variables, never a value); the folder's id
   * resolved against tetherd's list read now (`create.options`, never a path from the device); the name free at tetherd
   * (`proc-info` answers `unknown-proc`: from afar a recipe never replaces another); the door conferred again right before
   * the act (RR4 B-4: the reads above awaited); then `proc-start` with the recipe through the act path, which checks it by
   * tetherd's own rule. As #manage: the device answered by the deadline, the real outcome kept for the actId whenever it
   * comes. What is kept is the projected answer (env by names), never the body; the audit has the name and the result.
   */
  async #procNew(s: SessionRoute, req: Req, body: Record<string, unknown>): Promise<Served> {
    const op = 'procs.new'
    const acts = this.#d.acts
    const reads = this.#d.reads
    if (!acts || !reads) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    const checked = procNewArgs(body)
    if ('why' in checked) {
      if (checked.why === 'secret-env') return { status: RES_STATUS.failed, bytes: secretEnvBody(checked.names), audit: 'refused:secret-env', final: false }
      if (checked.why === 'secret-command') return { status: RES_STATUS.failed, bytes: errorBody('secret-command'), audit: 'refused:secret-command', final: false }
      return { status: RES_STATUS.badRequest, bytes: errorBody(checked.why), final: false }
    }
    const target = checked.name
    const shut: Served = { status: RES_STATUS.failed, bytes: errorBody('failed'), audit: 'refused:revoked', target, final: false }
    if (this.#closedTo(s)) return shut
    let cwd: string | undefined
    try { cwd = folderPathOf(await reads.read('create.options', {}), checked.folder) } catch (e) {
      if (e instanceof ReadError && e.why === 'limit') return { status: RES_STATUS.limit, bytes: errorBody('busy'), audit: 'limit:busy', target, final: false }
      this.#d.log(`${op}: the folders could not be read`)
      return { status: RES_STATUS.failed, bytes: errorBody('failed'), target, final: false }
    }
    if (cwd === undefined) return { status: RES_STATUS.notFound, bytes: errorBody('unknown-folder'), audit: 'refused:unknown-folder', target, final: false }
    try {
      await acts.read({ t: 'proc-info', name: target })
      return { status: RES_STATUS.failed, bytes: errorBody('proc-exists'), audit: 'refused:proc-exists', target, final: false }
    } catch (e) {
      if (!(e instanceof ActError && e.why === 'refused' && e.code === 'unknown-proc')) {
        if (e instanceof ActError && e.why === 'limit') return { status: RES_STATUS.limit, bytes: errorBody('busy'), audit: 'limit:busy', target, final: false }
        return { status: RES_STATUS.failed, bytes: errorBody('failed'), target, final: false }
      }
    }
    // From here to acts.act nothing awaits, so no revocation slips in between.
    if (this.#closedTo(s)) return shut
    const flight = acts.act({ t: 'proc-start', name: target, recipe: { ...checked.recipe, cwd }, device: s.deviceId })
    const result = flight.settled.then((o) => this.#acted(op, o, target)).catch((e: unknown) => this.#unread(req, e, { target }))
    const mem = this.#memOf(s.deviceId)
    if (req.actId) {
      const actId = req.actId
      const id = toHex(actId)
      const kept = Promise.all([flight.settled, result]).then(([o, sv]): DoneAct => {
        if (!(o.ok === false && o.error.why === 'limit')) mem.acts.put(actId, { op: req.op, status: sv.status, body: sv.bytes }, this.#d.now())
        return { op: req.op, status: sv.status, body: sv.bytes }
      })
      mem.pending.set(id, kept)
      void kept.finally(() => { if (mem.pending.get(id) === kept) mem.pending.delete(id) })
    }
    try {
      await flight.answer
    } catch (e) {
      if (e instanceof ActError && e.why === 'timeout') {
        const late = result.then((sv) => sv.audit ?? statusName(sv.status))
        return { status: RES_STATUS.failed, bytes: errorBody('timeout'), audit: 'timeout', target, final: false, late }
      }
    }
    return { ...(await result), final: false }
  }

  /** The answer of an act's outcome, or of a read's of this path: the line's projector on success; tetherd's code mapped by ACT_REFUSALS otherwise. */
  async #acted(op: ManageOp | 'procs.new', o: ActOutcome, target: string): Promise<Served> {
    const aim = target === '' ? {} : { target }
    if (o.ok) {
      const bytes = resultBody(op, { answer: o.reply })
      return bytes.length > READ_BODY_MAX ? { status: RES_STATUS.failed, bytes: errorBody('too-large'), ...aim } : { status: RES_STATUS.ok, bytes, ...aim }
    }
    const e = o.error
    if (e.why === 'limit') return { status: RES_STATUS.limit, bytes: errorBody('busy'), audit: 'limit:busy', ...aim }
    if (e.why === 'timeout') return { status: RES_STATUS.failed, bytes: errorBody('timeout'), audit: 'timeout', ...aim }
    if (e.why === 'refused' && isActRefusal(e.code)) {
      if (e.code === 'proc-in-use') return { status: ACT_REFUSALS[e.code], bytes: inUseBody(await this.#othersUses(target)), audit: 'refused:proc-in-use', ...aim }
      return { status: ACT_REFUSALS[e.code], bytes: errorBody(e.code), audit: `refused:${e.code}`, ...aim }
    }
    this.#d.log(`act ${op}: ${e.message}`)
    if (e.why === 'failed' && opByName(op)!.mutates) return unsure(aim)
    return { status: RES_STATUS.failed, bytes: errorBody('failed'), ...aim }
  }

  /**
   * One gesture the app does (RR5 5.1, fio-spec 17): the act built from the strict body by the closed list
   * (src/remote/app-acts.ts), the door conferred again as it is dispatched (RR4 B-4), then the ONE pair `regency/act` through
   * the app acts' own write path. tetherd confers the ids, refuses `no-app` at once when no app holds the tree's lease and
   * hands the act to the app. As a write (#extWrite): the device is answered by the deadline, the real outcome is kept for
   * the actId whenever it comes (a repeat waits for it meanwhile) and, past the deadline, gets its own `late:` audit line.
   * The audit's target is the pane, the slot or the desk by its id; never a desk's name.
   */
  async #appAct(s: SessionRoute, op: AppActOp | CreateSlotOp, req: Req, body: Record<string, unknown>): Promise<Served> {
    const acts = this.#d.appActs
    if (!acts) return { status: RES_STATUS.failed, bytes: errorBody('not-implemented'), final: false }
    // An agent or a terminal of "+ Novo" (RR5 5.3) goes the same path to the ONE pair `regency/create`: tetherd creates it alone.
    const checked = isCreateSlotOp(op) ? createSlotArgs(op, body) : appActArgs(op, body)
    if (typeof checked === 'string') return { status: RES_STATUS.badRequest, bytes: errorBody(checked), final: false }
    const aim = checked.target === '' ? {} : { target: checked.target }
    // From here to acts.write nothing awaits, so no revocation slips in between.
    if (this.#closedTo(s)) return { status: RES_STATUS.failed, bytes: errorBody('failed'), audit: 'refused:revoked', ...aim, final: false }
    // A creation names the device that asks (never from its body): tetherd counts what each device creates (RR5 M-2).
    const sentArgs = isCreateSlotOp(op) ? { ...(checked.args as unknown as Record<string, unknown>), device: s.deviceId } : checked.args as unknown as Record<string, unknown>
    return this.#flown(this.#memOf(s.deviceId), req, acts.write(op, sentArgs), (o) => this.#appActed(op, o, checked.target), aim)
  }

  /** The answer of an app's act: the line's projector on success, tetherd's or the app's code mapped by APP_ACT_REFUSALS otherwise. */
  #appActed(op: AppActOp | CreateSlotOp, o: WriteOutcome, target: string): Served {
    const aim = target === '' ? {} : { target }
    if (o.ok) {
      // A creation's audit line names the slot the house made (its id only), for the forensics.
      const made = isCreateSlotOp(op) ? createSlotAnswer(o.result).slotId : ''
      return { status: RES_STATUS.ok, bytes: resultBody(op, { answer: o.result }), ...(made ? { audit: `ok:${made}` } : {}), ...aim }
    }
    const e = o.error
    if (e.why === 'limit') return { status: RES_STATUS.limit, bytes: errorBody('busy'), audit: 'limit:busy', ...aim }
    if (e.why === 'timeout') return { status: RES_STATUS.failed, bytes: errorBody('timeout'), audit: 'timeout', ...aim }
    if (e.why === 'refused' && isCreateRefusal(e.code)) return { status: CREATE_REFUSALS[e.code], bytes: errorBody(e.code), audit: `refused:${e.code}`, ...aim }
    if (e.why === 'refused' && isAppActRefusal(e.code)) return { status: APP_ACT_REFUSALS[e.code], bytes: errorBody(e.code), audit: `refused:${e.code}`, ...aim }
    // tetherd has no handler for the pair: the Regency, which does every act and creation of this path, is off there.
    if (e.why === 'refused' && e.code === 'unknown-request') {
      this.#d.log(`app act ${op}: a extensão regency está desligada neste tether e não responde de longe; ligue-a em Configurações > Extensões e tente de novo`)
      return { status: RES_STATUS.failed, bytes: errorBody('extension-off'), audit: 'refused:extension-off', ...aim }
    }
    this.#d.log(`app act ${op}: ${e.message}`)
    if (e.why === 'failed') return unsure(aim)
    return { status: RES_STATUS.failed, bytes: errorBody('failed'), ...aim }
  }

  /** The uses of a process by others than the person (the app's `othersUses`), read now; none when it cannot be read. */
  async #othersUses(name: string): Promise<unknown[]> {
    try {
      const reply = await this.#d.acts!.read({ t: 'proc-info', name })
      const uses = (reply.proc as { uses?: unknown } | undefined)?.uses
      const now = this.#d.now()
      return Array.isArray(uses)
        ? uses.filter((u) => recOf(recOf(u).by).kind !== 'app' && Date.parse(String(recOf(u).until)) > now)
        : []
    } catch { return [] }
  }

  #presenceBody(s: SessionRoute): { presence: Presence; elevUntil: number } {
    const p = this.#sessionPresence(s, this.#d.now())
    return { presence: p.presence, elevUntil: p.elevUntilS }
  }

  // ---- presence (spec 7.4) -------------------------------------------------------------------------------------

  /**
   * `uv.challenge { purpose, op? }`: a new counter and the one pending challenge of the session (a new one replaces it).
   * For an unlock or an elevation the answer carries the challenge; for an act only the counter, because the challenge of
   * an act is computed from the request that carries the proof, by the device before sending and by the portal on receipt.
   * Never refused for a wait: the request does not say which way will answer, and each way waits by itself (#checkProof).
   */
  async #uvChallenge(s: SessionRoute, body: Record<string, unknown>): Promise<Served> {
    const bad: Served = { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    const purpose = body.purpose
    if (purpose !== 'unlock' && purpose !== 'elevate' && purpose !== 'act') return bad
    const op = body.op
    if (purpose === 'act' ? typeof op !== 'number' || opByCode(op)?.presence !== 'per-act' : op !== undefined) return bad
    const nowMs = this.#d.now()
    if (this.#ways(s.deviceId).length === 0) return { status: RES_STATUS.presenceRequired, bytes: emptyBody() }
    if (s.uvCtr >= 0xffffffff) return { status: RES_STATUS.failed, bytes: errorBody('refused') }
    const uvCtr = ++s.uvCtr
    s.uvPending = { uvCtr, purpose, ...(purpose === 'act' ? { op: op as number } : {}), issuedMs: nowMs }
    if (purpose === 'act') return { status: RES_STATUS.ok, bytes: resultBody('uv.challenge', { uvCtr }) }
    const challenge = await assertionChallenge(s.session.sessionId, uvCtr, this.#context(s, purpose))
    return { status: RES_STATUS.ok, bytes: resultBody('uv.challenge', { uvCtr, challenge: b64url(challenge) }) }
  }

  #context(s: SessionRoute, purpose: 'unlock' | 'elevate'): PresenceContext {
    return purpose === 'elevate' ? { purpose: 'elevate', deviceId: fromHex(s.deviceId) } : { purpose: 'unlock' }
  }

  /** `uv.assert` with the proof in the envelope: unlocks, or opens the elevation window (which also renews the unlock). */
  async #uvAssert(s: SessionRoute, line: OpLine, req: Req, asked: Asked): Promise<Served> {
    if (!req.uvProof) return { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    const v = await this.#checkProof(s, line, req, asked)
    if (!v.ok) return { status: v.status, bytes: v.error ? errorBody(v.error) : emptyBody(), audit: v.audit }
    const p = this.#memOf(s.deviceId).presence
    const nowMs = this.#d.now()
    if (v.purpose === 'elevate') p.elevate(nowMs, v.by)
    else p.unlock(nowMs, v.by)
    return { status: RES_STATUS.ok, bytes: resultBody('uv.assert', this.#presenceBody(s)), audit: `ok:${v.purpose}${v.by === 'code' ? ':code' : ''}` }
  }

  /** The challenge the proof of `req` must answer, or undefined when it fits no live pending one: another counter, purpose or op. */
  async #expected(s: SessionRoute, line: OpLine, req: Req, { atMs, locks, challenge: pending }: Asked): Promise<Bytes | undefined> {
    const isAct = line.presence === 'per-act'
    if (!pending || !challengeLive(pending, atMs) || pending.uvCtr !== req.uvProof!.uvCtr) return undefined
    if (isAct ? pending.purpose !== 'act' || pending.op !== req.op || locks !== this.#memOf(s.deviceId).locks : pending.purpose === 'act') return undefined
    const ctx: PresenceContext = isAct
      ? { purpose: 'act', op: req.op, actId: req.actId!, body: req.body }
      : this.#context(s, pending.purpose as 'unlock' | 'elevate')
    return assertionChallenge(s.session.sessionId, pending.uvCtr, ctx)
  }

  /**
   * Verifies the proof of `req` against the challenge taken from the session as it arrived (`asked`), whose life counts to
   * then. Inside the device's lane: the stored counter is compared and the new one written before the next proof of the
   * same device is looked at. A refusal by the counter has its own line and does not count toward the wait, nor does a lock's
   * proof with no live challenge to answer (a slow network): it tests nothing. A code with none counts, or it would be free.
   */
  async #checkProof(s: SessionRoute, line: OpLine, req: Req, asked: Asked): Promise<ProofVerdict> {
    const proof = req.uvProof!
    const mem = this.#memOf(s.deviceId)
    return mem.presence.serial(async (): Promise<ProofVerdict> => {
      const nowMs = this.#d.now()
      if (isCodeProof(proof)) {
        const challenge = await this.#expected(s, line, req, asked)
        const v = await this.#codes.check({
          deviceId: s.deviceId, presence: mem.presence, challenge, answer: proof.signature,
          allowed: () => !this.#deviceShut(s.deviceId) && this.#ways(s.deviceId).includes('code'),
        })
        if (!v.ok && v.lockout) this.#lockedOut(s, line)
        return v.ok ? { ok: true, purpose: asked.challenge!.purpose, by: 'code' } : v
      }
      const cred = this.#credential(s.deviceId)
      if (!cred) {
        const dv = this.#devices.get(s.deviceId)
        const why = !waysOf(dv?.ways).includes('lock') ? 'lock-off' : dv?.credential ? 'other-origin' : 'no-credential'
        return { ok: false, status: RES_STATUS.presenceRequired, audit: `refused:${why}` }
      }
      // The relying party stored with the credential, which usableCredential found equal to the remote's current one.
      const rp: RelyingParty = { origin: cred.origin!, rpId: cred.rpId! }
      if (mem.presence.waitUntil('lock', nowMs)) return { ok: false, status: RES_STATUS.limit, audit: 'refused:locked-out' }
      const challenge = await this.#expected(s, line, req, asked)
      if (!challenge) return { ok: false, status: RES_STATUS.presenceRequired, audit: 'refused:challenge' }
      const v = await verifyAssertion({ rp, challenge, proof, credential: { publicKey: fromHex(cred.publicKey), signCount: cred.signCount } })
      if (v.ok) {
        if (v.signCount !== cred.signCount) {
          try { await this.#d.ask({ ask: 'sign-count', deviceId: s.deviceId, signCount: v.signCount }) } catch {
            return { ok: false, status: RES_STATUS.failed, audit: 'failed:registry' }
          }
          cred.signCount = v.signCount
        }
        // Asked again after the disk: the person may have taken the way from the device meanwhile.
        if (!this.#credential(s.deviceId)) return { ok: false, status: RES_STATUS.presenceRequired, audit: 'refused:lock-off' }
        mem.presence.accepted()
        this.#codes.cleared(s.deviceId)
        return { ok: true, purpose: asked.challenge!.purpose, by: 'lock' }
      }
      if (v.reason === 'sign-count') {
        this.#audit('uv.sign-count', 'refused', s.deviceId, line.name)
        return { ok: false, status: RES_STATUS.presenceRequired, audit: 'refused:sign-count' }
      }
      if (mem.presence.invalid('lock', nowMs) === 'locked-out') this.#lockedOut(s, line)
      return { ok: false, status: RES_STATUS.presenceRequired, audit: `refused:${v.reason}` }
    })
  }

  /** A way of the device began to wait (./uv.ts): what was open locks, in every session of it, and the sessions stay. */
  #lockedOut(s: SessionRoute, line: OpLine): void {
    this.#lockDevice(s.deviceId)
    this.#audit('uv.lockout', 'locked', s.deviceId, line.name)
  }

  /**
   * `uv.register { clientDataJSON, attestationObject }` (base64url), only in the session that concluded the pairing (the
   * gate) and once per device: the registration is as trustworthy as that session, the only one that can carry it. Without
   * the origin of the PWA, or with an authenticator this profile refuses, the device stays without credential and only reads.
   */
  async #uvRegister(s: SessionRoute, body: Record<string, unknown>): Promise<Served> {
    const refused = (why: string): Served => ({ status: RES_STATUS.failed, bytes: errorBody('refused'), audit: `refused:${why}` })
    const bad: Served = { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    const dv = this.#devices.get(s.deviceId)
    const rp = this.#rp
    if (!dv || dv.state === 'revoked' || this.#mem.get(s.deviceId)?.revoking) return refused('device')
    if (dv.credential) return refused('already')
    if (!rp) return refused('no-origin')
    const cd = body.clientDataJSON
    const ao = body.attestationObject
    if (typeof cd !== 'string' || typeof ao !== 'string') return bad
    if (cd.length > b64Max(WEBAUTHN_LIMITS.clientDataJSON) || ao.length > b64Max(WEBAUTHN_LIMITS.attestationObject)) return bad
    let clientDataJSON: Bytes
    let attestationObject: Bytes
    try { clientDataJSON = fromB64url(cd); attestationObject = fromB64url(ao) } catch { return bad }
    return this.#memOf(s.deviceId).presence.serial(async (): Promise<Served> => {
      if (this.#devices.get(s.deviceId)?.credential) return refused('already')
      const challenge = await registrationChallenge(s.session.sessionId, fromHex(dv.pubD))
      const v = await verifyRegistration({ rp, challenge, clientDataJSON, attestationObject })
      if (!v.ok) return refused(v.reason)
      const credential = {
        credentialId: b64url(v.credential.credentialId), publicKey: toHex(v.credential.publicKey),
        signCount: v.credential.signCount, backupEligible: v.credential.backupEligible, rpId: rp.rpId, origin: rp.origin,
      }
      try { await this.#d.ask({ ask: 'credential', deviceId: s.deviceId, credential }) } catch { return { status: RES_STATUS.failed, bytes: errorBody('failed'), audit: 'failed:registry' } }
      const now = this.#devices.get(s.deviceId)
      if (now) now.credential = credential
      return { status: RES_STATUS.ok, bytes: resultBody('uv.register', this.#presenceBody(s)) }
    })
  }

  /**
   * admit.renew: exempt from proof, never from a ceiling (src/remoted/limits.ts). Refused with `limit`, before anything is
   * issued or written, when the device's last renewal was issued less than `renewMinGapS` ago, when the ticket in use has
   * not lived `renewMinAgeS`, when its tickets denied and to be denied would pass `deniedPerDevice`, or when the relay's
   * list has no room left outside the revocations' reserve. Every refusal is audited (the line mutates) with its reason.
   * The new ticket denies none: its answer may be lost, so the previous ones hold until it is used (#ticketUsed).
   */
  async #renew(s: SessionRoute, body: Record<string, unknown>): Promise<Served> {
    const refused: Served = { status: RES_STATUS.failed, bytes: errorBody('refused') }
    const bad: Served = { status: RES_STATUS.badRequest, bytes: errorBody('bad-request') }
    const limit = (why: string): Served => ({ status: RES_STATUS.limit, bytes: emptyBody(), audit: `limit:${why}` })
    const dv = this.#devices.get(s.deviceId)
    const mem = this.#memOf(s.deviceId)
    if (!dv || dv.state !== 'active' || mem.revoking) return refused
    if (typeof body.pubA !== 'string') return bad
    let pubA: Bytes
    try { pubA = fromB64url(body.pubA) } catch { return bad }
    const nowMs = this.#d.now()
    const nowS = Math.floor(nowMs / 1000)
    // The ticket of the pairing is no renewal: with it alone, only the age counts.
    const last = dv.usedKeyIds.length > 1 ? dv.tickets.at(-1) : undefined
    if (mem.renewing || (last && nowS - ticketIssuedAt(last) < this.#lim.renewMinGapS)) return limit('gap')
    const inUse = dv.tickets[0]
    if (inUse && nowS < ticketIssuedAt(inUse) + this.#lim.renewMinAgeS) return limit('age')
    if (supersededAfterRenewal(dv, nowS) > this.#lim.deniedPerDevice) return limit('denied')
    if (!this.#denyRoom(1, this.#lim.denyRevokeReserve)) return limit('deny-list')
    mem.renewing = true
    try {
      if (!(await admitRenewKeyAllowed(pubA, fromHex(dv.pubD), dv.usedKeyIds.map(fromHex)))) return refused
      const { ticket, row } = await this.#issue(pubA)
      try { await this.#d.ask({ ask: 'renew', deviceId: s.deviceId, ticket: row }) } catch { return refused }
      // Read again: the registry may have sent the device anew, or revoked it, while the ask was in flight.
      const now = this.#devices.get(s.deviceId)
      if (!now || now.state !== 'active' || mem.revoking) {
        if (this.#addDeny(row.ticketId, row.exp)) this.#sendDeny([{ ticketId: row.ticketId, exp: row.exp }])
        return refused
      }
      issueTicket(now, row, nowS)
      if (!now.usedKeyIds.includes(row.keyId)) now.usedKeyIds = [...now.usedKeyIds, row.keyId].slice(-this.#lim.usedKeyIdsPerDevice)
      return { status: RES_STATUS.ok, bytes: resultBody('admit.renew', { ticket: b64url(ticket) }) }
    } finally { delete mem.renewing }
  }

  /**
   * A session of the device was proven on a route of this hint. If it is one of its tickets, the ones issued before it are
   * superseded: on disk first, then at the relay (#denySuperseded). The hint alone never gets here, nor another device's.
   */
  async #ticketUsed(deviceId: string, ticketId: string): Promise<void> {
    if ((this.#devices.get(deviceId)?.tickets.findIndex((t) => t.ticketId === ticketId) ?? -1) <= 0) return
    // Refused or not answered: nothing is denied, and the next session on it asks again.
    try { await this.#d.ask({ ask: 'ticket-used', deviceId, ticketId }) } catch (e) { return this.#d.log(`the use of a renewed ticket was not written (${(e as Error).message})`) }
    const dv = this.#devices.get(deviceId)
    if (dv?.state === 'active' && useTicket(dv, ticketId, Math.floor(this.#d.now() / 1000))) this.#oweDeny(dv)
  }

  async #issue(pubA: Bytes): Promise<{ ticket: Bytes; row: TicketRow }> {
    const nowS = Math.floor(this.#d.now() / 1000)
    const cert = parseKeyCert(this.#d.keys.certT)
    const ticket = await issueAdmitTicket(this.#d.keys.kT, {
      certT: this.#d.keys.certT, pubA, aud: this.#d.aud, notBefore: nowS, exp: Math.min(nowS + ADMIT_TTL_S, cert.notAfter),
    })
    const t = parseAdmitTicket(ticket)
    return { ticket, row: { ticketId: toHex(t.ticketId), exp: t.exp, keyId: toHex(await keyIdOf(pubA)), iat: nowS } }
  }

  /** `body` comes from a projector of src/remote/projection.ts (resultBody, errorBody, emptyBody), never built here. */
  async #send(s: SessionRoute, reqId: number, status: ResStatus, body: Bytes): Promise<void> {
    if (s.session.state !== 'open') return
    try {
      const fx = await s.session.send('RES', encodeRes({ reqId, status, body }), this.#d.now())
      this.#sessionEffects(s, fx)
    } catch (e) { if (!(e instanceof WireError)) throw e }
  }

  // ---- time --------------------------------------------------------------------------------------------------

  /**
   * A session stays while its link lives (Session.tick): with no request it only loses the permission to act (./uv.ts
   * DevicePresence). `lateMs`: how late the caller's timer ran, the sign of a busy event loop.
   */
  async tick(lateMs = 0): Promise<void> {
    const nowMs = this.#d.now()
    this.#queue.tick(nowMs, lateMs)
    this.#askAcks()
    if (this.#droppedReads > 0) { this.#d.log(`queue: ${this.#droppedReads} reads left with no answer (too old, or over the memory)`); this.#droppedReads = 0 }
    if (nowMs - this.#denyPrunedMs >= DENY_PRUNE_EVERY_MS || nowMs < this.#denyPrunedMs) this.#pruneDeny()
    this.#denySuperseded(nowMs)
    this.#flushDeny()
    const jobs: Promise<void>[] = []
    for (const r of [...this.#routes.values()]) {
      if (r.kind === 'admit') jobs.push(r.hs.tick(nowMs).then((fx) => this.#hsEffects(r, fx)))
      else if (r.kind === 'session') jobs.push(r.session.tick(nowMs).then((fx) => this.#sessionEffects(r, fx)))
    }
    if (this.#pairing && !this.#isOver(this.#pairing.view.state)) jobs.push(this.#pairing.p.tick(nowMs).then((fx) => this.#pairEffects(fx)))
    if (this.#d.files) jobs.push(this.#d.files.sweep(nowMs, this.#d.uploadIdleMs))
    // Backpressure (limits.ts `relaySoftBytes`): over the first step, the `*.changed` events stay in their feeds, coalesced,
    // and go with the last state at the first tick under it; the held terminal streams are resumed then too.
    const congested = this.#congestedNow()
    if (this.#congested && !congested) this.#peek?.resume()
    this.#congested = congested
    if (!congested) this.#changes(nowMs, jobs)
    // Who began to wait since the last tick: a notice each, to the devices with no session on the screen (step 4.4).
    const entered = this.#d.attention.takeEntered()
    if (entered.length > 0 && this.#d.push) {
      const targets = this.#pushTargets([PUSH_SCOPE])
      for (const it of entered) {
        const n = pushNotice({ kind: 'waiting', slotId: it.id })
        if (n && targets.length > 0) this.#d.push.notify(n, targets)
      }
    }
    // The Diretos of a device that locked by idleness (or is shut, or lost the scope) go here.
    this.#directSweep(nowMs)
    // The terminals: a stream whose session locked by idleness or lost its scope, or that nobody draws, goes here.
    this.#peek?.tick(nowMs)
    await Promise.all(jobs)
  }

  /** The `*.changed` events due now, to the sessions that follow each. */
  #changes(nowMs: number, jobs: Promise<void>[]): void {
    if (this.#d.attention.takeChange()) jobs.push(this.#pushEvent(EVT.attentionChanged, this.#d.attention.items(), (r) => r.watching))
    const channels = this.#feeds.takeChannels(nowMs)
    if (channels) jobs.push(this.#pushEvent(EVT.channelsChanged, channels, (r) => r.follows.channels))
    const regency = this.#feeds.takeRegency(nowMs)
    if (regency) jobs.push(this.#pushEvent(EVT.regencyChanged, regency, (r) => r.follows.regency))
    // The chats' key is one pass over the slots: only while some session follows the list.
    for (const n of this.#items.take(nowMs)) jobs.push(this.#pushEvent(EVT.itemsChanged, n, () => true))
    for (const e of this.#afar.take(nowMs, (name) => this.#anyFollows((r) => r.afar.has(name)))) jobs.push(this.#pushEvent(e.line, e.src as never, (r) => r.afar.has(e.line.name) && (!e.only || e.only(this.#devices.get(r.deviceId)?.scopes ?? []))))
    if (this.#anyFollows((r) => r.follows.chats)) {
      const chats = this.#feeds.takeChats(nowMs, () => this.#directsKey())
      if (chats) jobs.push(this.#pushEvent(EVT.chatsChanged, chats, (r) => r.follows.chats))
    }
  }

  #anyFollows(follows: (r: SessionRoute) => boolean): boolean {
    for (const r of this.#routes.values()) if (r.kind === 'session' && r.session.state === 'open' && follows(r)) return true
    return false
  }

  /** The relay's socket holds too much not sent yet (limits.ts `relaySoftBytes`), by its `bufferedAmount`. Read, never kept. */
  #congestedNow(): boolean { return (this.#d.buffered?.() ?? 0) >= this.#lim.relaySoftBytes }

  /** The one place an EVT is encoded: its code from the event's line, its body from the event's projector. */
  #evt<K extends EvtName>(line: EvtLine & { name: K }, src: EventSource<K>): Bytes {
    return encodeEvt({ evt: line.code, body: eventBody(line.name, src) })
  }

  /** One event to every open session that follows it and whose device may get it now (gateEvent: scope and presence). */
  async #pushEvent<K extends EvtName>(line: EvtLine & { name: K }, src: EventSource<K>, follows: (r: SessionRoute) => boolean): Promise<void> {
    const evt = this.#evt(line, src)
    for (const r of [...this.#routes.values()]) {
      if (r.kind !== 'session' || !follows(r) || r.session.state !== 'open') continue
      const dv = this.#devices.get(r.deviceId)
      if (!gateEvent(line, { scopes: new Set(dv?.scopes ?? []), presence: this.#sessionPresence(r, this.#d.now()).presence })) continue
      try { this.#sessionEffects(r, await r.session.send('EVT', evt, this.#d.now())) } catch (e) { if (!(e instanceof WireError)) throw e }
    }
  }

  // ---- deny list ---------------------------------------------------------------------------------------------

  #addDeny(ticketId: string, exp: number): boolean {
    const cur = this.#deny.get(ticketId)
    if (cur !== undefined && cur >= exp) return false
    this.#deny.set(ticketId, exp)
    return true
  }

  /** Drops what the relay drops too (spec 11 Q13: `now > exp + CLOCK_SKEW`), so both count the same list. */
  #pruneDeny(): void {
    this.#denyPrunedMs = this.#d.now()
    const nowS = Math.floor(this.#denyPrunedMs / 1000)
    for (const [id, exp] of this.#deny) if (nowS > exp + CLOCK_SKEW_S) this.#deny.delete(id)
    for (const [id, exp] of this.#rateDeny) if (nowS > exp + CLOCK_SKEW_S) this.#rateDeny.delete(id)
    this.#pruneAtRelay()
  }

  /** The superseded tickets of a device that are not in the list yet: each is due RENEW_DENY_AFTER_MS from now. */
  #oweDeny(dv: PortalDevice): void {
    const nowMs = this.#d.now()
    for (const { ticketId, exp } of dv.denied ?? []) {
      if (!ticketAlive({ ticketId, exp }, nowMs / 1000) || (this.#deny.get(ticketId) ?? 0) >= exp || this.#denyDue.has(ticketId)) continue
      this.#denyDue.set(ticketId, { deviceId: dv.deviceId, exp, dueMs: nowMs + (this.#d.renewDenyAfterMs ?? RENEW_DENY_AFTER_MS) })
    }
  }

  /** The due ones no session of their device is on go to the relay, which drops every socket a denied ticket admitted. */
  #denySuperseded(nowMs: number): void {
    const added: DenyRow[] = []
    for (const [ticketId, { deviceId, exp, dueMs }] of this.#denyDue) {
      if (nowMs < dueMs || [...(this.#mem.get(deviceId)?.sessions ?? [])].some((s) => s.ticketId === ticketId)) continue
      this.#denyDue.delete(ticketId)
      if (this.#addDeny(ticketId, exp)) added.push({ ticketId, exp })
    }
    if (added.length) this.#sendDeny(added)
  }

  /**
   * Room of the list already promised, read from the devices (so a restart counts the same): what is due, every live ticket
   * but the newest of each device (its use denies the others), and the renewals in flight. The newest one is only ever
   * denied by a revocation, whose reserve it is.
   */
  #denyPromised(): number {
    const nowS = Math.floor(this.#d.now() / 1000)
    let n = 0
    for (const id of this.#denyDue.keys()) if (!this.#deny.has(id)) n++
    for (const dv of this.#devices.values()) if (dv.state !== 'revoked') n += Math.max(0, dv.tickets.filter((t) => ticketAlive(t, nowS)).length - 1)
    for (const m of this.#mem.values()) if (m.renewing) n++
    return n
  }

  /** `n` more entries fit in the relay's list leaving `reserve` free (what renewals promised already counts). */
  #denyRoom(n: number, reserve: number): boolean {
    this.#pruneDeny()
    return this.#deny.size + this.#denyPromised() + n <= DENY_MAX - reserve
  }

  /**
   * R_NOTICE from the relay. 0x02 is one code for three refusals, told apart by the house's own count, never resent in a
   * loop, and audited every time with which one it was:
   * - `deny-full`: what this link asked the relay to hold passes DENY_MAX, so an H_DENY was refused whole and what it
   *   carried (a revocation, a superseded ticket) is not refused there: the portal still refuses those devices, the relay
   *   no longer does. No H_DENY more on this link (each would be refused again); the next link sends the whole list. The
   *   extension is told (note `deny-full`): it changes K_T, so the old tickets die and the list empties (E-6), at most
   *   once per `ticketRotateEveryS`; it gives the person the native notice.
   * - `deny-rate`: the list has room and an H_DENY went within DENY_IN_FLIGHT_MS: the relay's bucket ran out. The entries of
   *   the frames in flight wait in the queue again, and no H_DENY goes for a hold that doubles with each such refusal
   *   within ten minutes (limits.ts `denyRateHoldS`): never five violations in ten minutes, the relay's ban.
   * - `limit`: no H_DENY in flight: a refusal of something else (a pairing listen over the relay's control rate).
   */
  #relayNotice(code: number): void {
    this.#d.log(`relay notice ${code}`)
    if (code !== NOTICE.limit) {
      this.#audit('relay.notice', code === NOTICE.secondHouse ? 'second-house' : String(code))
      return
    }
    const nowMs = this.#d.now()
    this.#pruneAtRelay()
    this.#denyInFlight = this.#denyInFlight.filter((f) => nowMs - f.atMs < DENY_IN_FLIGHT_MS)
    if (this.#atRelay.size > DENY_MAX) {
      this.#relayFull = true
      this.#denyQueue.clear()
      this.#audit('relay.notice', 'deny-full')
      this.#d.note({ note: 'deny-full' })
      return
    }
    if (this.#denyInFlight.length === 0) {
      this.#audit('relay.notice', 'limit')
      return
    }
    this.#audit('relay.notice', 'deny-rate')
    this.#denyRateRefusals = this.#denyRateRefusals.filter((t) => nowMs - t < TEN_MIN_MS)
    this.#denyRateRefusals.push(nowMs)
    const holdS = Math.min(this.#lim.denyRateHoldMaxS, this.#lim.denyRateHoldS * 2 ** (this.#denyRateRefusals.length - 1))
    this.#denyHoldUntilMs = nowMs + holdS * 1000
    this.#denyTokens = 0
    this.#denyTokensAtMs = nowMs
    // Which of the frames in flight was refused is not said: all of them wait again (an entry the relay holds is a no-op there).
    const again = new Map<string, number>()
    for (const f of this.#denyInFlight) for (const [id, exp] of f.ids) again.set(id, Math.max(exp, again.get(id) ?? 0))
    for (const [id, exp] of this.#denyQueue) again.set(id, Math.max(exp, again.get(id) ?? 0))
    this.#denyQueue.clear()
    for (const [id, exp] of again) this.#denyQueue.set(id, exp)
    this.#denyInFlight = []
  }

  /** Entries for the relay's list: queued, then sent by #flushDeny at the house's pace. While the link is down, nothing (linkUp sends all). */
  #sendDeny(rows: readonly DenyRow[]): void {
    if (!this.#linkUp || this.#relayFull) return
    for (const r of rows) this.#denyQueue.set(r.ticketId, Math.max(r.exp, this.#denyQueue.get(r.ticketId) ?? 0))
    this.#flushDeny()
  }

  /** As many frames of up to DENY_FRAME_ENTRIES as the bucket holds; the rest waits for the next tick. */
  #flushDeny(): void {
    if (!this.#linkUp || this.#relayFull || this.#denyQueue.size === 0) return
    const nowMs = this.#d.now()
    if (nowMs < this.#denyHoldUntilMs) return
    const burst = this.#lim.denyFramesBurst
    const perMs = this.#lim.denyFramesPerMin / 60_000
    this.#denyTokens = Math.min(burst, (this.#denyTokens ?? burst) + Math.max(0, nowMs - this.#denyTokensAtMs) * perMs)
    this.#denyTokensAtMs = nowMs
    const nowS = Math.floor(nowMs / 1000)
    this.#denyInFlight = this.#denyInFlight.filter((f) => nowMs - f.atMs < DENY_IN_FLIGHT_MS)
    while (this.#denyQueue.size > 0 && this.#denyTokens >= 1) {
      const ids = new Map<string, number>()
      for (const [id, exp] of this.#denyQueue) {
        if (ids.size >= DENY_FRAME_ENTRIES) break
        this.#denyQueue.delete(id)
        if (nowS > exp + CLOCK_SKEW_S) continue // the relay drops it too
        ids.set(id, exp)
      }
      if (ids.size === 0) continue
      this.#denyTokens -= 1
      for (const [id, exp] of ids) this.#atRelay.set(id, Math.max(exp, this.#atRelay.get(id) ?? 0))
      this.#denyInFlight.push({ atMs: nowMs, ids })
      this.#d.send(encodeOuter({ type: 'H_DENY', overflow: false, entries: [...ids].map(([id, exp]) => ({ ticketId: fromHex(id), exp })) }))
    }
  }

  /** Drops from the house's count what the relay drops (`now > exp + CLOCK_SKEW`). */
  #pruneAtRelay(): void {
    const nowS = Math.floor(this.#d.now() / 1000)
    for (const [id, exp] of this.#atRelay) if (nowS > exp + CLOCK_SKEW_S) this.#atRelay.delete(id)
  }

  // ---- pairing -----------------------------------------------------------------------------------------------

  #isOver(s: PairView['state']): boolean { return s === 'done' || s === 'burned' }

  async pairBegin(): Promise<PairBegun> {
    if (!this.#linkUp) throw new PortalError('offline', 'o portal não está ligado ao relay agora')
    if (this.#pairing && !this.#isOver(this.#pairing.view.state)) {
      this.#pairEffects(await this.#pairing.p.cancel(this.#d.now()))
    }
    for (let attempt = 0; attempt < PAIR_REDRAWS; attempt++) {
      let p: HousePairing
      try { p = await HousePairing.create({ kH: this.#d.keys.kH, lockout: this.#lockout, nowMs: this.#d.now() }) } catch (e) {
        if (e instanceof WireError && e.code === 'locked') throw new PortalError('locked', 'pareamento bloqueado por uma hora depois de cinco tentativas falhas')
        throw e
      }
      const view: PairView = { pairId: toHex(p.pairId), state: 'open', expiresAt: p.expiresAtMs }
      const entry: PairingEntry = { p, view }
      this.#pairing = entry
      const state = await new Promise<number | undefined>((resolve) => {
        const timer = setTimeout(() => resolve(undefined), PAIR_STATE_WAIT_MS)
        entry.waitState = (code) => { clearTimeout(timer); entry.waitState = undefined; resolve(code) }
        this.#d.send(encodeOuter({ type: 'H_PAIR_LISTEN', ttl: 120, rvs: [p.rvCode, p.rvQr] }))
      })
      if (state === PAIR_STATE.listening) {
        const code = p.code()
        const qr = qrFragment(await p.qr(this.#d.aud))
        this.#d.notice('Um pareamento de aparelho foi iniciado neste computador. Se não foi você, cancele na tela do tether.')
        // The line of the request is the extension's (`pair.begin`, by whom); the portal says the ticket is out.
        this.#audit('pair.listen', 'ok')
        return { ...view, code, qr, fingerprint: this.#fingerprint }
      }
      await p.cancel(this.#d.now())
      this.#pairing = undefined
      this.#d.send(encodeOuter({ type: 'H_PAIR_CANCEL' }))
      if (state !== PAIR_STATE.rvInUse) throw new PortalError('relay', 'o relay não confirmou o ponto de encontro')
    }
    throw new PortalError('relay', 'o relay recusou os pontos de encontro sorteados')
  }

  #pairOf(pairId: string): PairingEntry {
    const pr = this.#pairing
    if (!pr || pr.view.pairId !== pairId) throw new PortalError('not-found', 'nenhum pareamento com esse id')
    return pr
  }

  pairState(pairId: string): PairView { return { ...this.#pairOf(pairId).view } }

  async pairSas(pairId: string, digits: string): Promise<PairView> {
    const pr = this.#pairOf(pairId)
    if (pr.view.state !== 'waiting-sas') throw new PortalError('bad-state', 'o pareamento não está esperando os dígitos')
    this.#pairEffects(await pr.p.submitSas(digits, this.#d.now()))
    // sas-ok continues asynchronously (registry write, then PAIR_DONE); the view says where it is.
    return { ...pr.view }
  }

  async pairCancel(pairId: string): Promise<PairView> {
    const pr = this.#pairOf(pairId)
    if (!this.#isOver(pr.view.state)) this.#pairEffects(await pr.p.cancel(this.#d.now()))
    return { ...pr.view }
  }

  #pairEffects(fx: HousePairEffect[]): void {
    const pr = this.#pairing
    if (!pr) return
    for (const e of fx) {
      switch (e.t) {
        case 'send': this.#data(e.route, e.frame); break
        case 'close': if (this.#routes.has(e.route)) this.#close(e.route); break
        case 'await-sas':
          pr.view.state = 'waiting-sas'
          pr.view.device = { declaredName: sanitizeDeclaredName(e.device.declaredName).slice(0, 64), caps: e.device.caps, access: e.device.access }
          pr.view.triesLeft = 3
          break
        case 'sas-wrong': pr.view.triesLeft = e.triesLeft; break
        case 'sas-ok': pr.view.state = 'confirmed'; void this.#confirm(pr, e.device); break
        case 'burned': {
          pr.view.state = 'burned'
          pr.view.burnReason = e.reason
          delete pr.view.triesLeft
          if (this.#linkUp) this.#d.send(encodeOuter({ type: 'H_PAIR_CANCEL' }))
          if (e.eraseDeviceId) {
            const id = toHex(e.eraseDeviceId)
            this.#devices.delete(id)
            this.#d.note({ note: 'erase', deviceId: id })
          }
          this.#audit('pair.refused', e.reason, e.eraseDeviceId ? toHex(e.eraseDeviceId) : undefined)
          // Every failure after P2 is noticed, also those that do not count for the lockout (E-16).
          if (e.afterReveal || e.reason === 'collision') {
            this.#d.notice(e.reason === 'collision'
              ? 'Duas tentativas de pareamento ao mesmo tempo: o código foi anulado. Gere outro.'
              : 'Um pareamento de aparelho falhou neste computador e o código foi anulado.')
          }
          break
        }
        case 'done': {
          pr.view.state = 'done'
          delete pr.view.triesLeft
          if (this.#linkUp) this.#d.send(encodeOuter({ type: 'H_PAIR_CANCEL' }))
          const deviceId = toHex(e.deviceId)
          const dv = this.#devices.get(deviceId)
          if (dv) dv.state = 'active'
          this.#adopt(e.route, e.session, deviceId, true)
          this.#d.note({ note: 'acked', deviceId })
          this.#d.notice('Um aparelho foi pareado com este computador. Você pode revogá-lo a qualquer momento.')
          break
        }
      }
    }
  }

  async #confirm(pr: PairingEntry, device: { deviceId: Bytes; pubD: Bytes; pubA: Bytes; name: string; ver: number; access: 'code' | 'qr' }): Promise<void> {
    const deviceId = toHex(device.deviceId)
    try {
      const { ticket, row } = await this.#issue(device.pubA)
      const name = sanitizeDeclaredName(device.name).slice(0, 64)
      await this.#d.ask({ ask: 'paired', device: { deviceId, pubD: toHex(device.pubD), name, ver: device.ver, access: device.access }, ticket: row })
      this.#devices.set(deviceId, {
        deviceId, pubD: toHex(device.pubD), state: 'pending', maxVerUsed: device.ver, scopes: [...DEFAULT_SCOPES],
        tickets: [row], usedKeyIds: [row.keyId], ways: defaultWays({ name, access: device.access }),
      })
      if (this.#pairing !== pr) return
      this.#pairEffects(await pr.p.confirm({ admitTicket: ticket, houseName: sanitizeDeclaredName(this.#d.houseName).slice(0, 64), nowMs: this.#d.now() }))
    } catch (e) {
      this.#d.log(`pairing: the device could not be written (${(e as Error).message}); cancelled`)
      if (this.#pairing === pr) this.#pairEffects(await pr.p.cancel(this.#d.now()))
    }
  }
}

/** A line of the table whose every request is audited: it changes state or is a gesture. */
export const audited = (line: OpLine): boolean => line.mutates || line.gesture

/** The name of a RES status, as the audit says it (`ok`, `failed`, `presenceRequired`…). */
const statusName = (status: ResStatus): string => Object.entries(RES_STATUS).find(([, v]) => v === status)?.[0] ?? String(status)

/** Every scope a device gets at pairing (plano §2 "Escopos": all on, adjustable on the machine from RR2). */
export const DEFAULT_SCOPES = SCOPE_FAMILIES

export class PortalError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'PortalError'
    this.code = code
  }
}
