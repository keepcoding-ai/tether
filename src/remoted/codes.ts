// The code of the authenticator app as the portal checks it (src/remote/totp.ts has the arithmetic): one key for the whole
// house, each code taken once by any device, and the wrong ones counted per device: after five in a row the codes of that
// device wait (./uv.ts), and no other device nor its own lock does. The wrong ones of the last day are kept by device: at
// `codeGuessWarn` of one (limits.ts) the person is warned on the machine, again once a day while the wrong ones go on, and
// may revoke it. A good proof, by the code or the
// device's own lock, ends the wrong ones in a row and their wait, never the count of the day nor the last warning.
//
// Everything here goes to the disk before the answer goes to the device (the asks `code-spent` and `code-wrong`): a portal
// that comes back takes no code again and forgives no guess. One check at a time in the house, so two devices with the same
// code find it spent. No error, audit or log line of this file carries a code, an answer or the key.
import { importTotpKey, matchTotp, codeAnswer } from '../remote/totp.ts'
import { RES_STATUS, type Bytes, type ResStatus, type Way, type WaysView } from '../remote/index.ts'
import type { ErrorCode } from '../remote/projection.ts'
import type { PortalAsk } from './ipc.ts'
import type { Limits } from './limits.ts'
import { parseTotpFile, secretOf, triesWithout, type CodeTries, type DeviceTries, type HouseTries } from './totpfile.ts'
import type { DevicePresence } from './uv.ts'

/** The warnings still within the window: an older one no longer holds back the next, so it is not written again. */
function recent(warned: HouseTries['warned'], nowMs: number, windowMs: number): Record<string, number> {
  return Object.fromEntries(Object.entries(warned ?? {}).filter(([, t]) => nowMs - t < windowMs))
}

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
  /** A wrong code of a device with `codeGuessWarn` or more within a day, not warned of for a day. The extension tells the person. */
  blocked(deviceId: string): void
  limits: Pick<Limits, 'codeGuessWarn' | 'codeWrongWindowMs' | 'codeWrongKept'>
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
  /** A revoked device: its wrong codes go with it. */
  forget(deviceId: string): void { if (this.#key) this.#key.tries = triesWithout(this.#key.tries, deviceId) }
  /** The wrong codes in a row of a device, and its wait, when the last portal left. */
  triesOf(deviceId: string): DeviceTries | undefined { return this.#key?.tries.devices[deviceId] }
  /** The device proved its presence by its own lock: its count of wrong codes is over on the disk too, or a restart would bring it back. */
  cleared(deviceId: string): void {
    const k = this.#key
    const t = k?.tries.devices[deviceId]
    if (!k || !t) return
    delete k.tries.devices[deviceId]
    if (t.wrong === 0 && t.until === 0) return
    const { house } = k.tries
    const warned = recent(house.warned, this.#d.now(), this.#d.limits.codeWrongWindowMs)
    this.#d.ask({ ask: 'code-wrong', deviceId, keyId: k.keyId, tries: { wrong: 0, until: 0 }, house: { at: [...house.at], until: 0, level: 0, warned } })
      .catch((e: Error) => this.#d.log(`code: the end of a wait was not written (${e.message})`))
  }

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
    if (o.presence.waitUntil('code', nowMs)) return { ok: false, status: RES_STATUS.limit, audit: 'refused:locked-out', error: 'code-blocked' }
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
    const lockout = presence.invalid('code', nowMs) === 'locked-out'
    const { codeGuessWarn, codeWrongWindowMs, codeWrongKept } = this.#d.limits
    const at = [...k.tries.house.at.filter((a) => nowMs - a.t < codeWrongWindowMs), { t: nowMs, device: deviceId }].slice(-codeWrongKept)
    const warned = recent(k.tries.house.warned, nowMs, codeWrongWindowMs)
    // Once a day (the window the wrong ones are counted in), and only at a wrong code: silence warns of nothing.
    const warn = at.filter((a) => a.device === deviceId).length >= codeGuessWarn && warned[deviceId] === undefined
    if (warn) warned[deviceId] = nowMs
    // `until` and `level` were a block of the whole house: written 0, and never read.
    const house: HouseTries = { at, until: 0, level: 0, warned }
    k.tries.house = house
    if (warn) this.#d.blocked(deviceId)
    const tries = presence.tries('code')
    k.tries.devices[deviceId] = tries
    // The refusal goes even if the disk failed: this portal's memory has counted it.
    await this.#d.ask({ ask: 'code-wrong', deviceId, keyId: k.keyId, tries, house: { ...house, at: [...at] } })
      .catch((e: Error) => this.#d.log(`code: a wrong try was not written (${e.message})`))
    return { ok: false, status: RES_STATUS.presenceRequired, audit: `refused:${why}`, error: 'code-wrong', ...(lockout ? { lockout: true } : {}) }
  }
}

/** The answer of `uv.ways` from what the person allows the device, what of it is ready, and until when (Unix ms, 0 for none) each way waits. */
export function waysView(allowed: readonly Way[], ready: readonly Way[], lockUntilMs: number, codeUntilMs: number): WaysView {
  const way = (w: Way, untilMs: number): WaysView[Way] => ({
    state: !allowed.includes(w) ? 'off' : ready.includes(w) ? 'ready' : 'absent',
    ...(untilMs ? { retryAt: Math.ceil(untilMs / 1000) } : {}),
  })
  return { lock: way('lock', lockUntilMs), code: way('code', codeUntilMs) }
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
