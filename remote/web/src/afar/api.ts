// `window.tether` of a screen afar: the app's own contract (app/shared/api.ts), over the encrypted session with the house.
// Each thing the renderer asks has one line in the classification (src/remote/afar/, AFAR_ASKS): the house answers it by its
// lines, this device answers it, or it stops here. An ask with no line stops here too, before the wire; and the house refuses
// it again whatever a page sends.
import { NO_DAEMON, type ConnectionState, type AfarDevice, type RequestBody, type TetherApi } from '../../../../app/shared/api.ts'
import { ISSUE_ID_RE, issueUrl, tabUrl } from '../../../../app/shared/tether-url.ts'
import type { ToastTarget } from '../../../../app/shared/toast-target.ts'
import type { Event as DaemonEvent, Reply } from '../../../../src/daemon/protocol.ts'
import { askOf } from '../../../../src/remote/afar/index.ts'
import type { OpName } from '../../../../src/remote/scopes.ts'
import { EVT, opByName, RES_STATUS, type Bytes, type UvProof } from '../../../../src/remote/index.ts'
import { noticeTag } from '../../../../src/remote/webpush.ts'
import { createManager, type Prover } from '../manage.ts'
import { refusalWords } from '../manage-rules.ts'
import type { Rank } from '../pace.ts'
import { deviceApi, type DeviceOptions } from './device.ts'
import { houseDigest } from './digest.ts'
import { houseFamily } from './house.ts'
import { itemsFamily } from './items.ts'
import { Away, Refused, type AfarWire, type AskBody, type DeviceFamily } from './kinds.ts'
import { notesFamily } from './notes.ts'
import type { NoticePlace } from './notice-place.ts'
import { nothing, ON_THE_PC } from './nothing.ts'
import { talkFamily } from './talk.ts'

/** What of a live session this needs (../live.ts Live). */
export interface AfarSession {
  readonly ended: unknown
  readonly sessionId: Bytes
  request(op: number, body?: Record<string, unknown> | Bytes, o?: { mutates?: boolean; actId?: Bytes; born?: Bytes; uvProof?: UvProof; rank?: Rank; sent?(): void }): Promise<{ status: number; body: Record<string, unknown> }>
}

/** An act the house does not know whether it did. */
export interface Unsure {
  /** What she wrote in it, when it carries words of hers. */
  said?: string
  /** Brings forward the place where it shows; absent: it has none of its own. */
  check?(): void
}

export interface AfarScreenOptions extends DeviceOptions {
  houseName: string
  /** This device's biometrics, for the acts whose line asks a proof. */
  prover: Prover
  /** The house says this device is locked: whoever owns the screen covers it and asks for the person. */
  onLocked(): void
  /**
   * The house locked this device for lack of use alone: what is in sight stays, and nothing new comes. `wanted`: the person did or
   * opened something, and is to be asked for; false: the screen only read by itself.
   */
  onIdle?(wanted: boolean): void
  /**
   * The house does not know whether an act of the person's happened. Resolves true: she wants it done again, as a new act; false: she
   * leaves it, and who asked hears `unsure`. Until then who asked still waits, so what she wrote stays where it was.
   */
  onUnsure?(u: Unsure): Promise<boolean>
  /** The renderer asked for the connection again. */
  reconnect(): void
  /** The device this screen runs on; absent in a test. */
  here?: AfarDevice
}

export interface AfarApi {
  readonly tether: TetherApi
  /** There is a session, and it is unlocked: the renderer reads what it needs, once. */
  up(session: AfarSession): void
  /** The session went, or was locked: what the renderer shows stays, and nothing is asked until `up`. */
  down(why: string): void
  /** The house answers, locked for lack of use: what the renderer shows stays, and the person's next step says `onIdle`. */
  idle(): void
  /** An event of the session, by its code. */
  event(code: number, body: Record<string, unknown>): void
  /** The person tapped a notice: its channel or agent comes forward, now or once there is a session. */
  go(place: NoticePlace): void
}

/**
 * What the screen shows well without for a while: it waits for what the person does and sees (../pace.ts), and until it comes the
 * screen keeps what it had.
 */
const REST: ReadonlySet<OpName> = new Set<OpName>(['channels.seen', 'talk.asks', 'house.seen', 'house.labels', 'house.names', 'house.habits', 'house.procs', 'house.profiles', 'items.labels', 'items.board.watch', 'items.efforts.code'])
/** Acts the screen does by itself, or in many pieces: nobody is asked about one of them, and who sent it hears `unsure`. */
const BY_ITSELF = /\.(?:un|vision-)?seen$|\.(?:write|watch|mute-device)$|^(?:peek|attention|channels\.upload)\b/
/**
 * Reads the house counts: each ask takes or gives back its one hold of this device. None is joined to an equal one on its
 * way, or an open, a close and an open of one Direto would reach the house as an open and a close.
 */
const COUNTED: ReadonlySet<OpName> = new Set<OpName>(['direct.open', 'direct.close'])
/** A read this soon after a tap or a key is of what the person opened. */
const OF_A_TAP_MS = 1_000
const NOT_YET = 'Isto ainda não funciona de longe.'
/** Why the house said no, where the code alone would leave the person guessing. */
const REFUSED: Readonly<Record<string, string>> = {
  'not-implemented': NOT_YET, 'busy': 'A casa está ocupada. Tente de novo em instantes.', 'slow-down': 'Muitos pedidos de uma vez. Espere um instante.',
  'timeout': 'A casa ainda não confirmou. Confira antes de repetir.', 'extension-off': 'Esta parte está desligada no computador.',
}
const EVENT_NAMES: ReadonlyMap<number, string> = new Map(Object.values(EVT).map((l) => [l.code, l.name]))

export function afarApi(o: AfarScreenOptions): AfarApi {
  let session: AfarSession | undefined
  let state: ConnectionState = { connected: false, pipe: o.houseName, error: NO_DAEMON }
  const events = new Set<(e: DaemonEvent) => void>(), connections = new Set<(s: ConnectionState) => void>()

  // ---- the acts: the same way the other screens of this device manage the house (../manage.ts)
  const acts = createManager({ credential: true, prover: o.prover })
  acts.onLocked = (idle) => { if (!session) return; if (idle) rest(true); else o.onLocked() }

  // ---- locked for lack of use: the screen stays as it was, and only what the person does asks for her
  let resting = false
  let tapped = -Infinity
  for (const type of ['click', 'keydown'] as const) globalThis.addEventListener?.(type, () => { tapped = Date.now() }, true)
  const byHand = (): boolean => Date.now() - tapped < OF_A_TAP_MS
  const rest = (wanted: boolean): void => {
    session = undefined
    resting = true
    reads.clear()
    acts.detach()
    digest.down()
    o.onIdle?.(wanted)
  }

  // ---- the wire. The session keeps the pace (../live.ts); here the same read on its way serves whoever asks it
  /** Counts what the house told: a read that left before may be older than it. */
  let news = 0
  const reads = new Map<string, { at: number; answer: Promise<Record<string, unknown>> }>()
  const ask = async (op: OpName, body: AskBody, sent: () => void): Promise<Record<string, unknown>> => {
    const line = opByName(op)!, s = session, wanted = byHand()
    if (!s) { if (resting && wanted) o.onIdle?.(true); throw new Away() }
    const r = await s.request(line.code, body as Record<string, unknown>, { mutates: line.mutates, sent, ...(REST.has(op) ? { rank: 'rest' } : {}) })
    if (r.status === RES_STATUS.ok) return r.body
    if (r.status === -1) throw new Away()
    if (r.status === RES_STATUS.locked) {
      if (session === s) { if (o.onIdle && r.body.error === 'idle-lock') rest(wanted); else o.onLocked() }
      throw new Away()
    }
    throw new Refused(typeof r.body.error === 'string' ? r.body.error : r.status === RES_STATUS.limit ? 'slow-down' : 'failed')
  }
  /** Where an act shows, by what it is about. */
  const placeOf = (body: AskBody): (() => void) | undefined => {
    const { slotId, paneId, channel, issue, item } = body
    if (typeof channel === 'string') return () => { wanted = { channel }; void deliver() }
    const url = typeof issue === 'string' && ISSUE_ID_RE.test(issue) ? issueUrl(issue, typeof item === 'string' ? item : undefined)
      : typeof paneId === 'string' ? tabUrl(paneId) : typeof slotId === 'string' ? tabUrl(slotId) : undefined
    return url === undefined ? undefined : () => { for (const l of [...toLink]) l(url) }
  }
  /** Does it, and again only when the person says so: each time is an act of its own. */
  const surely = async (op: OpName, body: AskBody, run: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> => {
    for (;;) {
      try { return await run() } catch (e) {
        if (!(e instanceof Refused) || e.code !== 'unsure' || !o.onUnsure || BY_ITSELF.test(op)) throw e
        const check = placeOf(body), said = typeof body.text === 'string' ? body.text.trim() : ''
        if (!await o.onUnsure({ ...(said ? { said } : {}), ...(check ? { check } : {}) })) throw e
      } finally { news++ }
    }
  }
  const wire: AfarWire = {
    emit: (e) => { for (const l of [...events]) try { l(e) } catch (err) { console.error('onEvent', err) } },
    async call(op, body = {}) {
      if (opByName(op)!.mutates) return surely(op, body, () => ask(op, body, () => {}))
      if (COUNTED.has(op)) return ask(op, body, () => {})
      const key = `${op} ${JSON.stringify(body)}`
      const held = reads.get(key)
      // Infinity: it did not leave yet, so nothing is newer than its answer.
      if (held && held.at >= news) return held.answer
      const mine = { at: Infinity, answer: undefined as unknown as Promise<Record<string, unknown>> }
      reads.set(key, mine)
      mine.answer = ask(op, body, () => { mine.at = news }).finally(() => { if (reads.get(key) === mine) reads.delete(key) })
      return mine.answer
    },
    act: (op, body = {}) => surely(op, body, async () => {
      if (resting) { o.onIdle?.(true); throw new Refused('locked') }
      const proof = opByName(op)!.presence
      const r = await acts.act(op, body as Record<string, unknown>, proof === 'per-act' ? { proof: 'act' } : proof === 'window' ? { proof: 'window' } : {})
      if (r.ok) return r.body
      throw new Refused(r.code)
    }),
  }

  const device = deviceApi(o)
  const digest = houseDigest(wire)
  const house = houseFamily(wire, device.mute, digest)
  const families: DeviceFamily[] = [house, talkFamily(wire, digest), itemsFamily(wire), notesFamily(wire)]
  const requests = Object.assign({}, ...families.map((f) => f.requests)) as NonNullable<DeviceFamily['requests']>
  const ext = Object.assign({}, ...families.map((f) => f.ext)) as NonNullable<DeviceFamily['ext']>

  const refuse = (code: string, message: string): Reply => ({ t: 'error', id: 0, code, message }) as Reply
  const told = new Set<string>()
  /** The answer to an ask that stops here; said once in the console, for who builds the family. */
  const stop = (key: string): Reply => {
    const ask = askOf(key)
    if (!told.has(key)) { told.add(key); console.debug(`afar: ${key} ${ask ? ask.ask.by : 'has no line'}`) }
    return refuse('afar', ask?.ask.by === 'never' ? ON_THE_PC : NOT_YET)
  }
  async function request(body: RequestBody): Promise<Reply> {
    const b = body as unknown as AskBody
    const isExt = b.t === 'ext-request'
    const key = isExt ? `ext ${String(b.ext)}/${String(b.name)}` : `req ${String(b.t)}`
    const name = key.slice(key.indexOf(' ') + 1)
    const by = askOf(key)?.ask.by
    const answers = isExt ? ext : requests
    if (by !== 'op' || !Object.hasOwn(answers, name)) return stop(key)
    try {
      if (!isExt) return { t: 'ok', id: 0, ...(await requests[name]!(b)) } as Reply
      return { t: 'ok', id: 0, result: await ext[name]!((b.args ?? {}) as AskBody) } as Reply
    } catch (e) {
      if (e instanceof Away) return refuse('bad-request', NO_DAEMON)
      if (e instanceof Refused) return refuse(e.code, REFUSED[e.code] ?? e.words ?? (e.code === 'failed' ? 'A casa recusou o pedido.' : refusalWords(e.code)))
      throw e
    }
  }

  // ---- a notice's click, by the doors the renderer has for a toast of the app: it waits for the desks and the channels by itself
  const toSlot = new Set<(slotId: string) => void>(), toTarget = new Set<(t: ToastTarget) => void>(), toLink = new Set<(url: string) => void>()
  let wanted: NoticePlace | undefined
  const deliver = async (): Promise<void> => {
    const place = wanted
    if (!place || !session) return
    wanted = undefined
    try {
      if ('channel' in place) {
        // The notice names no speech: the channel opens at its newest one.
        const last = ((await wire.call('talk.page', { channel: place.channel, limit: 1 })).lines as { seq?: unknown }[] | undefined)?.at(-1)?.seq
        if (typeof last === 'number') for (const l of [...toTarget]) l({ kind: 'channel', id: place.channel, seq: last })
        return
      }
      const { slots } = await requests.list!({ t: 'list' }) as unknown as { slots: { slotId: string }[] }
      const slot = slots.find((s) => noticeTag('a', s.slotId) === place.agentTag)
      if (slot) for (const l of [...toSlot]) l(slot.slotId)
    } catch (e) {
      // The session went meanwhile: the next one takes it there. What the house refuses (the channel is gone) leads nowhere.
      if (e instanceof Away) wanted ??= place
      else if (!(e instanceof Refused)) throw e
    }
  }

  const say = (s: ConnectionState): void => { state = s; for (const l of [...connections]) l(s) }
  const tether: TetherApi = {
    ...nothing, ...device.api, ...house.api!,
    afar: { ...device.api.afar, waiting: { now: () => digest.waiting(), onChange: (l) => { digest.onAgents(l); digest.onRooms(l) } }, ...(o.here ? { device: o.here } : {}) },
    onFocusSlot: (l) => { toSlot.add(l); return () => { toSlot.delete(l) } },
    onOpenTarget: (l) => { toTarget.add(l); return () => { toTarget.delete(l) } },
    onTetherLink: (l) => { toLink.add(l); return () => { toLink.delete(l) } },
    request,
    // Typing in a terminal has lines of its own; from here nothing is written blindly.
    notice: () => {},
    onEvent: (l) => { events.add(l); return () => { events.delete(l) } },
    onConnection: (l) => { connections.add(l); return () => { connections.delete(l) } },
    getConnection: async () => state,
    reconnect: () => o.reconnect(),
    // The other half of an extension lives in the machine's app: from afar there is none to answer.
    ext: {
      invoke: (id, channel) => { stop(`ipc ${id}:${channel}`); return Promise.reject(new Error(ON_THE_PC)) },
      send: (id, channel) => { stop(`ipc ${id}:${channel}`) },
      on: () => () => {},
    },
  }

  return {
    tether,
    up(s) {
      // The renderer reads everything again when the connection comes back, once: it must first hear that it had gone.
      if (state.connected) this.down('')
      session = s
      resting = false
      acts.attach(s)
      // Before the lists: who needs the person, and what is new.
      digest.up()
      say({ connected: true, pipe: o.houseName, pid: 1, version: '' })
      void deliver()
    },
    go(place) { wanted = place; void deliver() },
    idle() { resting = true },
    down(why) {
      session = undefined
      resting = false
      reads.clear()
      acts.detach()
      digest.down()
      for (const f of families) f.lost?.()
      if (state.connected) say({ connected: false, pipe: o.houseName, error: why || NO_DAEMON })
    },
    event(code, body) {
      news++
      const name = EVENT_NAMES.get(code)
      if (name === 'digest.changed' || name === 'digest.rooms.changed') digest.event(body)
      else if (name !== undefined) for (const f of families) f.events?.[name]?.(body)
    },
  }
}
