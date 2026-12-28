// The key of the authenticator code (src/remote/totp.ts), one for the whole house, on the side of its one writer: made here,
// shown once to the screen that asked, and kept in <home>/remote/totp.key (src/remoted/totpfile.ts) only after the person
// typed a code of it. Until then it lives in this memory alone. Making a new one kills the one before at that moment, not
// when the new one is confirmed: whoever makes a new key may have lost the phone that holds the old one.
//
// The portal reads the key from the file and checks the codes of the devices (src/remoted/codes.ts); it asks here to write
// each code spent and each wrong try. Every method runs in the service's chain, one at a time. The key and the codes are in
// no message of this file: neither its errors, nor the log, nor what it says to the portal.
import { ascii, randomBytes, toHex, b64url } from '../../../src/remote/bytes.ts'
import { importTotpKey, matchTotp, otpauthUri, TOTP, typedTotp } from '../../../src/remote/totp.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { PortalAsk } from '../../../src/remoted/ipc.ts'
import { isDeviceTries, isHouseTries, NO_TRIES, parseTotpFile, TOTP_NONE, type TotpKeyFile } from '../../../src/remoted/totpfile.ts'

/** How long a key waits for the person's first code, and how many wrong ones it takes. */
export const CODE_PENDING_MS = 10 * 60_000
export const CODE_CONFIRM_TRIES = 5

/** What the status says of the key: `pending` waits for the first code. Never the key. `blockedUntil`, Unix ms: too many wrong codes from afar. */
export interface CodeStatus { state: 'none' | 'pending' | 'on'; madeAt?: string; expiresAt?: number; blockedUntil?: number }
/** The answer of `code.new`: the URI IS the key, for the QR of the screen that asked, this once. */
export interface CodeMade { uri: string; expiresAt: number }
export type CodeConfirmed = { confirmed: true } | { confirmed: false; why: 'wrong' | 'over'; triesLeft: number }

export interface CodeStoreDeps {
  read(): Promise<string | undefined>
  write(text: string): Promise<void>
  now(): number
  log(msg: string): void
  /** The portal reads the file again, or (false) has no key any more. */
  changed(on: boolean): void
  /** A device of the registry, not revoked: the tries of any other are let go. */
  known(deviceId: string): boolean
}

interface Pending { secret: Uint8Array; conn: number; expiresAt: number; triesLeft: number }

export class CodeStore {
  readonly #d: CodeStoreDeps
  #file: TotpKeyFile | undefined
  #pending: Pending | undefined

  constructor(d: CodeStoreDeps) { this.#d = d }

  get on(): boolean { return this.#file !== undefined }

  async load(): Promise<void> {
    try {
      const text = await this.#d.read()
      this.#file = text === undefined ? undefined : parseTotpFile(text)
    } catch (e) {
      // Without its key the code is not offered; the devices' own locks and the rest of the remote go on.
      this.#file = undefined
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
    if (p) return { state: 'pending', expiresAt: p.expiresAt }
    const f = this.#file
    if (!f) return { state: 'none' }
    return { state: 'on', madeAt: f.madeAt, ...(f.tries.house.until > this.#d.now() ? { blockedUntil: f.tries.house.until } : {}) }
  }

  /** `code.new`: the one before is dead from here on, on disk and in the portal, confirmed the new one or not. */
  async make(conn: number, houseName: string): Promise<CodeMade> {
    await this.remove()
    const p: Pending = { secret: randomBytes(TOTP.secretBytes), conn, expiresAt: this.#d.now() + CODE_PENDING_MS, triesLeft: CODE_CONFIRM_TRIES }
    this.#pending = p
    return { uri: otpauthUri(p.secret, houseName), expiresAt: p.expiresAt }
  }

  /** `code.confirm`: the first code, typed on the machine by whoever saw the QR, puts the key in use. That code is spent too. */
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

  /** `code.remove`: no key, in use or waiting. */
  async remove(): Promise<{ removed: boolean }> {
    const was = this.#file !== undefined || this.#waiting() !== undefined
    this.#drop()
    // The portal first: if the disk fails, the person is told so and the key is out of use all the same until a restart.
    this.#d.changed(false)
    if (this.#file) {
      await this.#d.write(TOTP_NONE)
      this.#file = undefined
    }
    return { removed: was }
  }

  async #save(f: TotpKeyFile): Promise<void> {
    await this.#d.write(JSON.stringify(f) + '\n')
    this.#file = f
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

  async wrong(a: Extract<PortalAsk, { ask: 'code-wrong' }>): Promise<void> {
    const f = this.#inUse(a.keyId)
    if (!isDeviceTries(a.tries) || !isHouseTries(a.house)) throw new Error('tries malformed')
    const devices = Object.fromEntries(Object.entries({ ...f.tries.devices, [a.deviceId]: { wrong: a.tries.wrong, until: a.tries.until } }).filter(([id]) => this.#d.known(id)))
    await this.#save({ ...f, tries: { devices, house: { at: [...a.house.at], until: a.house.until, level: a.house.level } } })
  }
}
