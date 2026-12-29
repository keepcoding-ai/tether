// The presence of one device in the portal's memory (fio-spec 6.2, 7.3, 7.4): destrancado, the elevation window, the
// wait of each way after wrong proofs in a row, and the serial lane that verifies and stores one proof of the device at a
// time. The two ways count apart: wrong codes never delay the device's own lock, nor the other way round. It lives per device (deviceId), never per session: a reconnection neither unlocks nor renews a deadline, because the
// handshake proves the browser, not the person. A portal restart forgets it all (the window ends at restart, 6.2), but the
// wrong codes, which are on the disk (./codes.ts): a new portal starts from them.
// What opened it is kept too (the device's own lock or a code): the person may take a way from the device, and what that way
// opened closes with it. It also says how long the device may go without a gesture: long for its own lock, short for a code.
// The clock is the portal's: every expiry is computed against `nowMs` when the state is read. Pure: no node:*.
import { ABS_LOCK_MS, ELEV_WINDOW_S, IDLE_LOCK_BY_LOCK_MS, IDLE_LOCK_MS, PRESENCE, UV_CHALLENGE_TTL_MS, type Presence, type Way } from '../remote/index.ts'
import { LIMITS, type Limits } from './limits.ts'
import type { DeviceTries } from './totpfile.ts'

const noTries = (): Record<Way, DeviceTries> => ({ lock: { wrong: 0, until: 0 }, code: { wrong: 0, until: 0 } })

/** A refusal by the signature counter is not an attack on the proof: it gets its own audit line and does not count here. */
export type UvOutcome = 'ok' | 'invalid' | 'locked-out'

/** `idleMs`: without a gesture, what a code opened; `idleLockMs`: what the device's own lock opened. `absMs`: since the unlock, both. */
export interface PresenceClock { idleMs: number; idleLockMs: number; absMs: number }
export const PRESENCE_CLOCK: Readonly<PresenceClock> = Object.freeze({ idleMs: IDLE_LOCK_MS, idleLockMs: IDLE_LOCK_BY_LOCK_MS, absMs: ABS_LOCK_MS })
/** The clock with what a bench changes of it: `idleMs` alone is the idle time of every way. */
export const presenceClock = (o: Partial<PresenceClock> = {}): PresenceClock =>
  ({ ...PRESENCE_CLOCK, ...(o.idleMs !== undefined ? { idleLockMs: o.idleMs } : {}), ...o })

export class DevicePresence {
  readonly #clock: PresenceClock
  #unlockedAtMs: number | undefined
  #lastGestureMs = 0
  #elevUntilS = 0
  /** The way of the last unlock, and the one of the window. */
  #openedBy: Way = 'lock'
  #elevatedBy: Way = 'lock'
  /** Locked for lack of use alone: the unlock that ended so. Anything else that locks, even afterwards, clears it. */
  #idled: { by: Way; unlockedAtMs: number } | undefined
  readonly #lim: Pick<Limits, 'uvWrongMax' | 'uvWaitMs' | 'uvWaitMaxMs'>
  #tries = noTries()
  #tail: Promise<unknown> = Promise.resolve()

  /** `codes`: the wrong codes in a row the last portal left. */
  constructor(clock: PresenceClock = PRESENCE_CLOCK, codes?: DeviceTries, lim: Pick<Limits, 'uvWrongMax' | 'uvWaitMs' | 'uvWaitMaxMs'> = LIMITS) {
    this.#clock = clock
    this.#lim = lim
    if (codes) this.#tries.code = { ...codes }
  }

  /**
   * One verification of this device at a time, all its sessions together: the stored signature counter is read, compared
   * and written inside the lane, so two assertions never both pass against the same stored value.
   */
  serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(fn, fn)
    this.#tail = run.catch(() => undefined)
    return run
  }

  /** `locked` or `unlocked` of a device that holds a credential; idle (no gesture) and the absolute ceiling lock it again. */
  presence(nowMs: number): Presence {
    if (this.#unlockedAtMs === undefined) return PRESENCE.locked
    const unlockedAtMs = this.#unlockedAtMs, by = this.#openedBy
    const past = nowMs - unlockedAtMs >= this.#clock.absMs
    if (past || nowMs - this.#lastGestureMs >= (by === 'lock' ? this.#clock.idleLockMs : this.#clock.idleMs)) {
      this.lock()
      if (!past) this.#idled = { by, unlockedAtMs }
      return PRESENCE.locked
    }
    return PRESENCE.unlocked
  }

  /**
   * Locked for lack of use and nothing else: the page may leave what is on view. It fails closed: false past the ceiling of
   * that unlock, after any other lock, and when the way that opened it is not among `ways`, those the device has now.
   */
  idleLocked(nowMs: number, ways: readonly Way[]): boolean {
    if (this.presence(nowMs) !== PRESENCE.locked || !this.#idled) return false
    if (nowMs - this.#idled.unlockedAtMs >= this.#clock.absMs) this.#idled = undefined
    return this.#idled !== undefined && ways.includes(this.#idled.by)
  }

  /** Unix seconds of the end of the elevation window, 0 when there is none. Read after `presence`, which may close it. */
  elevUntilS(nowMs: number): number {
    if (this.presence(nowMs) !== PRESENCE.unlocked) return 0
    return this.#elevUntilS * 1000 > nowMs ? this.#elevUntilS : 0
  }

  /** An accepted request of a gesture line (E-11): the idle clock starts again. Nothing to renew while locked. */
  gesture(nowMs: number): void {
    if (this.presence(nowMs) === PRESENCE.unlocked) this.#lastGestureMs = nowMs
  }

  unlock(nowMs: number, by: Way): void {
    this.#idled = undefined
    this.#openedBy = by
    this.#unlockedAtMs = nowMs
    this.#lastGestureMs = nowMs
    this.accepted()
  }

  /** An elevation also renews the unlock (spec 7.4 point 3). */
  elevate(nowMs: number, by: Way): void {
    this.unlock(nowMs, by)
    this.#elevatedBy = by
    this.#elevUntilS = Math.floor(nowMs / 1000) + ELEV_WINDOW_S
  }

  /** Back to `locked`: the window goes with it, and so does the reason of a lock by lack of use that came before. */
  lock(): void {
    this.#idled = undefined
    this.#unlockedAtMs = undefined
    this.#elevUntilS = 0
  }

  /** Locks when what is open now, the unlock or the window, was opened by a way that is not among `ways`; says whether it did. */
  keep(ways: readonly Way[], nowMs: number): boolean {
    if (this.presence(nowMs) !== PRESENCE.unlocked) {
      // Already locked by lack of use: the way that opened it went, so that is no longer the only reason.
      if (this.#idled && !ways.includes(this.#idled.by)) this.#idled = undefined
      return false
    }
    if (ways.includes(this.#openedBy) && (this.elevUntilS(nowMs) === 0 || ways.includes(this.#elevatedBy))) return false
    this.lock()
    return true
  }

  /** A proof that verified, by either way: the counts and the waits of both are over. */
  accepted(): void { this.#tries = noTries() }

  /** One wrong proof of `way`. From the fifth in a row on (limits.ts), that way waits and the presence drops; no session closes. */
  invalid(way: Way, nowMs: number): UvOutcome {
    const t = this.#tries[way]
    t.wrong++
    if (t.wrong < this.#lim.uvWrongMax) return 'invalid'
    t.until = nowMs + Math.min(this.#lim.uvWaitMaxMs, this.#lim.uvWaitMs * 2 ** (t.wrong - this.#lim.uvWrongMax))
    this.lock()
    return 'locked-out'
  }

  /** Until when no proof of `way` is looked at (Unix ms), 0 when one is. */
  waitUntil(way: Way, nowMs: number): number {
    const { until } = this.#tries[way]
    return until > nowMs ? until : 0
  }
  tries(way: Way): DeviceTries { return { ...this.#tries[way] } }
}

export type UvPurposeName = 'unlock' | 'elevate' | 'act'

/** The one pending challenge of a session (spec 7.4 point 6): it is taken at the first use, and dies after UV_CHALLENGE_TTL. */
export interface PendingChallenge { uvCtr: number; purpose: UvPurposeName; op?: number; issuedMs: number }

/** Whether it was alive when the request that answers it arrived: what the request waits in the portal is not the device's time. */
export const challengeLive = (p: PendingChallenge, arrivedMs: number): boolean => arrivedMs - p.issuedMs < UV_CHALLENGE_TTL_MS
