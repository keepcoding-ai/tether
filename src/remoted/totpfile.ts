// The key of the authenticator code on disk: <home>/remote/totp.key, private like the other keys of the house (./keyfiles.ts)
// and written by the same one writer, the remote extension. One key for the whole house, and beside it what makes a code
// count once and a guess count for good: the last step spent and the wrong tries, so neither is forgotten by a restart.
//   { v:1, role:'totp', keyId, secret, madeAt, lastStep, tries }   the key in use
//   { v:1, role:'totp', none:true }                                there was a key and it was removed
//   no file                                                         the person never confirmed one
// The last two are not the same: a device that waits for a code stays locked when the key is gone, and only reads when there
// never was one. A new key starts with everything clean. Pure.
import { fromB64url } from '../remote/index.ts'

/** The invalid proofs of one device in a row, and until when (Unix ms) it is locked out. */
export interface DeviceTries { wrong: number; until: number }
/**
 * The wrong codes of every device together: when each came (Unix ms) and from which device, until when none is looked at, how
 * many blocks in a row, and the device that sent most of the wrong ones of the last block. `warned`: when (Unix ms) the person
 * was last warned of each device in its series of wrong codes (./codes.ts).
 */
export interface HouseTries { at: { t: number; device: string }[]; until: number; level: number; by?: string; warned?: Record<string, number> }
export interface CodeTries { devices: Record<string, DeviceTries>; house: HouseTries }

export interface TotpKeyFile { v: 1; role: 'totp'; keyId: string; secret: string; madeAt: string; lastStep: number; tries: CodeTries }

export const NO_TRIES = (): CodeTries => ({ devices: {}, house: { at: [], until: 0, level: 0 } })
export const TOTP_NONE = JSON.stringify({ v: 1, role: 'totp', none: true }) + '\n'

const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const DEVICE = /^[0-9a-f]{32}$/
const rec = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined)

export function isDeviceTries(v: unknown): v is DeviceTries {
  const x = rec(v)
  return !!x && count(x.wrong) && count(x.until)
}
export function isHouseTries(v: unknown): v is HouseTries {
  const x = rec(v)
  return !!x && Array.isArray(x.at) && x.at.length <= 1000 && x.at.every((a) => count(rec(a)?.t) && DEVICE.test(String(rec(a)?.device)))
    && count(x.until) && count(x.level) && (x.by === undefined || DEVICE.test(String(x.by)))
    && (x.warned === undefined || isWarned(x.warned))
}
function isWarned(v: unknown): boolean {
  const x = rec(v)
  return !!x && Object.keys(x).length <= 1000 && Object.entries(x).every(([id, t]) => DEVICE.test(id) && count(t))
}

/** The tries without a device, revoked or past a right code: its guesses are gone, with its warning and the block it caused. */
export function triesWithout(t: CodeTries, deviceId: string): CodeTries {
  const { [deviceId]: _gone, ...devices } = t.devices
  const at = t.house.at.filter((a) => a.device !== deviceId)
  const { [deviceId]: _warned, ...warned } = t.house.warned ?? {}
  const { warned: _all, ...house } = t.house
  const kept = Object.keys(warned).length ? { warned } : {}
  return { devices, house: t.house.by === deviceId ? { at, until: 0, level: 0, ...kept } : { ...house, at, ...kept } }
}

/** The key in the file, undefined when it says there is none; throws with a short reason (never the content) when malformed. */
export function parseTotpFile(text: string): TotpKeyFile | undefined {
  const bad = (): never => { throw new Error('totp.key malformado') }
  let k: Partial<TotpKeyFile> & { none?: unknown }
  // The parser's own message quotes the text it could not read.
  try { k = rec(JSON.parse(text)) as typeof k ?? bad() } catch { return bad() }
  if (k.v !== 1 || k.role !== 'totp') return bad()
  if (k.none === true) return undefined
  const devices = rec(k.tries?.devices)
  if (typeof k.keyId !== 'string' || !/^[0-9a-f]{16}$/.test(k.keyId) || typeof k.secret !== 'string' || !/^[A-Za-z0-9_-]{27}$/.test(k.secret)
    || typeof k.madeAt !== 'string' || !count(k.lastStep) || !devices || !isHouseTries(k.tries?.house)
    || !Object.entries(devices).every(([id, t]) => DEVICE.test(id) && isDeviceTries(t))) return bad()
  return k as TotpKeyFile
}

/** The bytes of the key; the caller wipes them when done. */
export const secretOf = (k: TotpKeyFile): Uint8Array => fromB64url(k.secret)
