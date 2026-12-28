// The code of the authenticator app as the portal checks it (src/remote/totp.ts has the arithmetic): one key for the whole
// house, each code taken once by any device, and two ceilings of wrong ones. The device's is the one its lock already has
// (./uv.ts, five in a row, five minutes, its sessions closed). The house's adds up every device: a code has a million values
// and three of them are good at any time, so many devices, or one that keeps coming back, must not get more guesses by it.
// Over it no code is looked at for an hour, twice as long each time it happens again; a device's own lock goes on serving.
//
// Everything here goes to the disk before the answer goes to the device (the asks `code-spent` and `code-wrong`): a portal
// that comes back takes no code again and forgives no guess. One check at a time in the house, so two devices with the same
// code find it spent. No error, audit or log line of this file carries a code, an answer or the key.
import { importTotpKey, matchTotp, codeAnswer } from '../remote/totp.ts'
import { RES_STATUS, type Bytes, type ResStatus, type Way, type WaysView } from '../remote/index.ts'
import type { ErrorCode } from '../remote/projection.ts'
import type { PortalAsk, ToPortal } from './ipc.ts'
import type { Limits } from './limits.ts'
import { parseTotpFile, secretOf, type CodeTries, type DeviceTries } from './totpfile.ts'
import type { DevicePresence } from './uv.ts'

/** A block this long after the end of the last one starts the doubling again. */
const LEVEL_FORGET_MS = 24 * 3600_000

/** The key in the portal's memory, non-extractable, with what the file says of its use. */
export interface CodeKey { keyId: string; key: CryptoKey; lastStep: number; tries: CodeTries }

export async function loadCodeKey(text: string): Promise<CodeKey | undefined> {
  const f = parseTotpFile(text)
  if (!f) return undefined
  const secret = secretOf(f)
  try { return { keyId: f.keyId, key: await importTotpKey(secret), lastStep: f.lastStep, tries: f.tries } } finally { secret.fill(0) }
}

export type CodeVerdict = { ok: true } | { ok: false; status: ResStatus; audit: string; error?: ErrorCode; lockout?: true }

export interface HouseCodesDeps {
  ask(a: PortalAsk): Promise<void>
  now(): number
  log(msg: string): void
  /** The house stopped looking at codes until this instant; `deviceId` sent the last wrong one. */
  blocked(untilMs: number, deviceId: string): void
  limits: Pick<Limits, 'codeWrongPerHouse' | 'codeWrongWindowMs' | 'codeBlockMs' | 'codeBlockMaxMs'>
}

export class HouseCodes {
  readonly #d: HouseCodesDeps
  #key: CodeKey | undefined
  #gone = false
  #tail: Promise<unknown> = Promise.resolve()

  constructor(d: HouseCodesDeps) { this.#d = d }

  /** The key in use; `gone`, there was one and there is none now; undefined, the person never made one. */
  set(key: CodeKey | 'gone' | undefined): void {
    this.#gone = key === 'gone'
    this.#key = key === 'gone' ? undefined : key
  }
  get ready(): boolean { return this.#key !== undefined }
  /** A device that waits for a code stays locked while this holds: a key that goes away opens nothing. */
  get gone(): boolean { return this.#gone }
  /** Until when the house looks at no code (Unix ms, 0 when it does). */
  blockedUntil(nowMs: number): number {
    const until = this.#key?.tries.house.until ?? 0
    return until > nowMs ? until : 0
  }
  /** What a device's lockout was when the last portal left. */
  triesOf(deviceId: string): DeviceTries | undefined { return this.#key?.tries.devices[deviceId] }

  /**
   * One code of one device. `challenge` undefined: the proof fits no pending challenge, so it is wrong whatever it says.
   * `allowed` is asked again after the disk: the person may have taken the way from the device meanwhile.
   */
  check(o: { deviceId: string; presence: DevicePresence; challenge: Bytes | undefined; answer: Uint8Array; allowed(): boolean }): Promise<CodeVerdict> {
    const run = this.#tail.then(() => this.#check(o))
    this.#tail = run.catch(() => undefined)
    return run
  }

  async #check(o: Parameters<HouseCodes['check']>[0]): Promise<CodeVerdict> {
    const off: CodeVerdict = { ok: false, status: RES_STATUS.presenceRequired, audit: 'refused:code-off', error: 'code-off' }
    const nowMs = this.#d.now()
    const k = this.#key
    if (!k || !o.allowed()) return off
    if (o.presence.lockedOut(nowMs)) return { ok: false, status: RES_STATUS.limit, audit: 'refused:locked-out', error: 'code-blocked' }
    if (this.blockedUntil(nowMs)) return { ok: false, status: RES_STATUS.limit, audit: 'refused:code-blocked', error: 'code-blocked' }
    const { challenge } = o
    const step = challenge && await matchTotp(k.key, nowMs, o.answer, (code) => codeAnswer(challenge, code))
    if (step === undefined) return this.#wrong(k, o.deviceId, o.presence, nowMs, challenge ? 'code-wrong' : 'challenge')
    // A good code already spent, or older than one spent: no guess, so it does not count as one.
    if (step <= k.lastStep) return { ok: false, status: RES_STATUS.presenceRequired, audit: 'refused:code-used', error: 'code-used' }
    k.lastStep = step // spent from here on, whatever the disk says
    try { await this.#d.ask({ ask: 'code-spent', deviceId: o.deviceId, keyId: k.keyId, step }) } catch {
      return { ok: false, status: RES_STATUS.failed, audit: 'failed:registry', error: 'failed' }
    }
    if (this.#key !== k || !o.allowed()) return off
    delete k.tries.devices[o.deviceId]
    o.presence.accepted()
    return { ok: true }
  }

  async #wrong(k: CodeKey, deviceId: string, presence: DevicePresence, nowMs: number, why: string): Promise<CodeVerdict> {
    const lockout = presence.invalid(nowMs) === 'locked-out'
    const { codeWrongPerHouse, codeWrongWindowMs, codeBlockMs, codeBlockMaxMs } = this.#d.limits
    const house = k.tries.house
    house.at = [...house.at.filter((t) => nowMs - t < codeWrongWindowMs), nowMs]
    if (house.at.length >= codeWrongPerHouse) {
      house.level = nowMs - house.until > LEVEL_FORGET_MS ? 1 : house.level + 1
      house.until = nowMs + Math.min(codeBlockMaxMs, codeBlockMs * 2 ** (house.level - 1))
      house.at = []
      this.#d.blocked(house.until, deviceId)
    }
    k.tries.devices[deviceId] = presence.tries
    // The refusal goes even if the disk failed: this portal's memory has counted it.
    await this.#d.ask({ ask: 'code-wrong', deviceId, keyId: k.keyId, tries: presence.tries, house: { ...house, at: [...house.at] } })
      .catch((e: Error) => this.#d.log(`code: a wrong try was not written (${e.message})`))
    return { ok: false, status: RES_STATUS.presenceRequired, audit: `refused:${why}`, error: 'code-wrong', ...(lockout ? { lockout: true } : {}) }
  }
}

/** The answer of `uv.ways` from what the person allows the device, what of it is ready, and until when (Unix ms) nothing is looked at. */
export function waysView(allowed: readonly Way[], ready: readonly Way[], deviceUntilMs: number, houseUntilMs: number): WaysView {
  const way = (w: Way, untilMs: number): WaysView[Way] => ({
    state: !allowed.includes(w) ? 'off' : ready.includes(w) ? 'ready' : 'absent',
    ...(untilMs ? { retryAt: Math.ceil(untilMs / 1000) } : {}),
  })
  return { lock: way('lock', deviceUntilMs), code: way('code', Math.max(deviceUntilMs, houseUntilMs)) }
}

/** What the extension says of the key: `none`, never made; `gone`, removed or unreadable; `on`, in its file. */
export type CodeKeyState = 'none' | 'gone' | 'on'

/**
 * The key from its file into the house, at the start and whenever the extension says it changed. The old one leaves the
 * house at once, before the file is read; of two changes in a row, only the last one's reading is kept. A file that cannot
 * be used is a key that is gone, never one that was not made.
 */
export class CodeKeyFeed {
  readonly #d: { read(): Promise<string>; set(k: CodeKey | 'gone' | undefined): void; log(msg: string): void }
  #seq = 0
  constructor(d: { read(): Promise<string>; set(k: CodeKey | 'gone' | undefined): void; log(msg: string): void }) { this.#d = d }

  /** Listens to the extension before the first wait: a key that goes away while this one is read must not stay in use. */
  start(from: { on(event: 'message', heard: (m: unknown) => void): unknown }, state: CodeKeyState): Promise<void> {
    from.on('message', (raw) => {
      const m = raw as ToPortal
      if (m.t === 'code-key') void this.tell(m.on ? 'on' : 'gone')
    })
    return this.tell(state)
  }

  async tell(state: CodeKeyState): Promise<void> {
    const seq = ++this.#seq
    this.#d.set(state === 'none' ? undefined : 'gone')
    if (state !== 'on') return
    try {
      const k = await loadCodeKey(await this.#d.read())
      if (k && seq === this.#seq) this.#d.set(k)
    } catch (e) { this.#d.log(`the key of the authenticator code was not used: ${(e as Error).message}`) }
  }
}
