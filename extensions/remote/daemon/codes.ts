// The key of the authenticator code (src/remote/totp.ts), one for the whole house, on the side of its one writer: made here,
// shown once to the screen that asked, and kept in <home>/remote/totp.key (src/remoted/totpfile.ts) only after the person
// typed a code of it. Until then it lives in this memory alone and opens nothing, and the one in use goes on: a new key that
// is abandoned changes nothing. The confirmation swaps them in one write, and the codes of the old one are over.
// A key removed leaves a mark in the file: there was one, so a device that waits for a code stays locked (src/remoted/codes.ts).
//
// The portal reads the key from the file and checks the codes of the devices (src/remoted/codes.ts); it asks here to write
// each code spent and each wrong try. Every method runs in the service's chain, one at a time. The key and the codes are in
// no message of this file: neither its errors, nor the log, nor what it says to the portal.
import { ascii, randomBytes, toHex, b64url } from '../../../src/remote/bytes.ts'
import { importTotpKey, matchTotp, otpauthUri, TOTP, typedTotp } from '../../../src/remote/totp.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { CodeKeyState } from '../../../src/remoted/codes.ts'
import type { PortalAsk } from '../../../src/remoted/ipc.ts'
import { isDeviceTries, isHouseTries, NO_TRIES, parseTotpFile, TOTP_NONE, triesWithout, type TotpKeyFile } from '../../../src/remoted/totpfile.ts'

/** How long a key waits for the person's first code, and how many wrong ones it takes. */
export const CODE_PENDING_MS = 10 * 60_000
export const CODE_CONFIRM_TRIES = 5

/**
 * What the status says of the key, never the key: `none`, the person never confirmed one; `removed`, there was one (or its
 * file cannot be used); `on`. `pendingUntil` (Unix ms): a new one waits for its first code until then, whatever the state.
 */
export interface CodeStatus { state: 'none' | 'removed' | 'on'; madeAt?: string; pendingUntil?: number }
/** The answer of `code.new`: the URI IS the key, for the QR of the screen that asked, this once. */
export interface CodeMade { uri: string; expiresAt: number }
export type CodeConfirmed = { confirmed: true } | { confirmed: false; why: 'wrong' | 'over'; triesLeft: number }

export interface CodeStoreDeps {
  read(): Promise<string | undefined>
  write(text: string): Promise<void>
  now(): number
  log(msg: string): void
  /** The portal reads the file again, or (false) the key is gone. */
  changed(on: boolean): void
  /** A device of the registry, not revoked: the tries of any other are let go. */
  known(deviceId: string): boolean
}

interface Pending { secret: Uint8Array; conn: number; expiresAt: number; triesLeft: number }

export class CodeStore {
  readonly #d: CodeStoreDeps
  #file: TotpKeyFile | undefined
  /** There is a file, whatever it holds: the person confirmed a key once. */
  #had = false
  #pending: Pending | undefined

  constructor(d: CodeStoreDeps) { this.#d = d }

  /** What the portal is told of it at the start (src/remoted/codes.ts CodeKeyState). */
  get key(): CodeKeyState { return this.#file ? 'on' : this.#had ? 'gone' : 'none' }

  /** `had`: config.json says a key was confirmed here once, so a file that is missing was deleted, and the key is gone. */
  async load(had = false): Promise<void> {
    this.#file = undefined
    this.#had = true // until the file is known to be missing: one that cannot be read is a key that is gone
    try {
      const text = await this.#d.read()
      if (text === undefined) this.#had = had
      else this.#file = parseTotpFile(text)
    } catch (e) {
      // Without its key the code is not offered; the devices' own locks and the rest of the remote go on.
      this.#d.log(`remote: the authenticator code is off: ${(e as Error).message}`)
    }
  }

  #waiting(): Pending | undefined {
    if (this.#pending && this.#d.now() >= this.#pending.expiresAt) this.#drop()
    return this.#pending
  }

  #drop(): void {
    this.#pending?.secret.fill(0)
    this.#pending = undefined
  }

  status(): CodeStatus {
    const p = this.#waiting()
    const pending = p ? { pendingUntil: p.expiresAt } : {}
    const f = this.#file
    if (!f) return { state: this.#had ? 'removed' : 'none', ...pending }
    return { state: 'on', madeAt: f.madeAt, ...pending }
  }

  /** `code.new`: a key that waits for its first code, beside the one in use. Another that waited is over. */
  make(conn: number, houseName: string): CodeMade {
    this.#drop()
    const p: Pending = { secret: randomBytes(TOTP.secretBytes), conn, expiresAt: this.#d.now() + CODE_PENDING_MS, triesLeft: CODE_CONFIRM_TRIES }
    this.#pending = p
    return { uri: otpauthUri(p.secret, houseName), expiresAt: p.expiresAt }
  }

  /** `code.confirm`: the first code, typed on the machine by whoever saw the QR, puts the key in use, in the place of the one before. That code is spent too. */
  async confirm(conn: number, raw: unknown): Promise<CodeConfirmed> {
    const p = this.#waiting()
    if (!p) return { confirmed: false, why: 'over', triesLeft: 0 }
    if (p.conn !== conn) throw new DoorError('door-denied', 'essa chave é de outra tela')
    const typed = typedTotp(raw)
    if (typed === undefined) throw new DoorError('bad-request', 'digite os 6 números que o autenticador mostra')
    const step = await matchTotp(await importTotpKey(p.secret), this.#d.now(), ascii(typed), ascii)
    if (step === undefined) {
      p.triesLeft--
      if (p.triesLeft > 0) return { confirmed: false, why: 'wrong', triesLeft: p.triesLeft }
      this.#drop()
      return { confirmed: false, why: 'over', triesLeft: 0 }
    }
    await this.#save({
      v: 1, role: 'totp', keyId: toHex(randomBytes(8)), secret: b64url(p.secret), madeAt: new Date(this.#d.now()).toISOString(), lastStep: step, tries: NO_TRIES(),
    })
    this.#drop()
    this.#d.changed(true)
    return { confirmed: true }
  }

  /** `code.remove`: no key in use, and none waiting. `removed`: there was one in use. */
  async remove(): Promise<{ removed: boolean }> {
    this.#drop()
    if (!this.#file) return { removed: false }
    await this.#d.write(TOTP_NONE)
    this.#file = undefined
    this.#d.changed(false)
    return { removed: true }
  }

  async #save(f: TotpKeyFile): Promise<void> {
    await this.#d.write(JSON.stringify(f) + '\n')
    this.#file = f
    this.#had = true
  }

  #inUse(keyId: string): TotpKeyFile {
    if (!this.#file || this.#file.keyId !== keyId) throw new Error('not the key in use')
    return this.#file
  }

  /** `code-spent`: the step goes up or the code is refused, whatever the portal thought. */
  async spent(a: Extract<PortalAsk, { ask: 'code-spent' }>): Promise<void> {
    const f = this.#inUse(a.keyId)
    if (!Number.isSafeInteger(a.step) || a.step <= f.lastStep) throw new Error('code already spent')
    const { [a.deviceId]: _gone, ...devices } = f.tries.devices
    await this.#save({ ...f, lastStep: a.step, tries: { ...f.tries, devices } })
  }

  /** `code-wrong`: the tries as the portal counted them. True: the portal warns of this device anew (src/remoted/codes.ts). */
  async wrong(a: Extract<PortalAsk, { ask: 'code-wrong' }>): Promise<boolean> {
    const f = this.#inUse(a.keyId)
    if (!isDeviceTries(a.tries) || !isHouseTries(a.house)) throw new Error('tries malformed')
    const mark = a.house.warned?.[a.deviceId]
    const guessing = mark !== undefined && mark !== f.tries.house.warned?.[a.deviceId]
    const warned = Object.fromEntries(Object.entries(a.house.warned ?? {}).filter(([id]) => this.#d.known(id)))
    const devices = Object.fromEntries(Object.entries({ ...f.tries.devices, [a.deviceId]: { wrong: a.tries.wrong, until: a.tries.until } }).filter(([id]) => this.#d.known(id)))
    await this.#save({ ...f, tries: { devices, house: { at: a.house.at.map((x) => ({ t: x.t, device: x.device })), until: a.house.until, level: a.house.level, ...(a.house.by ? { by: a.house.by } : {}), ...(Object.keys(warned).length ? { warned } : {}) } } })
    return guessing
  }

  /** A device was revoked: its guesses go (the portal does the same in its memory). */
  async forget(deviceId: string): Promise<void> {
    if (this.#file) await this.#save({ ...this.#file, tries: triesWithout(this.#file.tries, deviceId) })
  }
}
