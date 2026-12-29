// The code of an authenticator app (RFC 6238 over RFC 4226): SHA-1, six digits, thirty seconds, what Google Authenticator
// reads. Pure: crypto.subtle only, the same file on the machine and in the browser.
//
// The machine holds the key and checks. The device never sends the six digits: it sends `codeAnswer(challenge, code)`, a
// hash of them with the challenge of this very proof (presence.ts uvChallenge: the session, the counter, the purpose and,
// for an act, the digest of the request). So the answer given for one act is no answer for another, nor in another session,
// and the machine finds the code by computing the answers of the steps it accepts. The answer hides nothing from whoever
// reads it (a million codes are quickly tried): what hides it is the encrypted session, the only place it ever is.
//
// It travels in the proof field of a request (content.ts UvProof), told from a WebAuthn proof by its empty authenticator
// data, which no authenticator produces: an earlier machine refuses it as a malformed proof.
import { ascii, base32, concat, ctEqual, fail, u64, type Bytes } from './bytes.ts'
import { LBL } from './constants.ts'
import type { UvProof } from './content.ts'
import { sha256 } from './crypto.ts'

export const TOTP = { digits: 6, periodS: 30, secretBytes: 20 } as const
/** Steps of the clock accepted on each side of now: one, for a phone whose clock is a little off (RFC 6238 5.2). */
export const TOTP_TOLERANCE = 1

const CODE = /^[0-9]{6}$/

/** The code as the person types it (`123 456`), or undefined when it is not six digits. */
export function typedTotp(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 16) return undefined
  const code = v.replace(/[ -]/g, '')
  return CODE.test(code) ? code : undefined
}

/** The key as the checks use it: non-extractable, so nothing that holds it can give it away again. */
export async function importTotpKey(secret: Uint8Array): Promise<CryptoKey> {
  if (secret.length < 16) fail('malformed', 'the TOTP key is too short')
  return globalThis.crypto.subtle.importKey('raw', secret.slice(), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
}

export const totpStep = (nowMs: number): number => Math.floor(nowMs / 1000 / TOTP.periodS)

/** The code of one step (RFC 4226 5.3). */
export async function totpCode(key: CryptoKey, step: number, digits: number = TOTP.digits): Promise<string> {
  const h = new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', key, u64(step)))
  const at = h[19]! & 15
  const n = ((h[at]! & 0x7f) << 24 | h[at + 1]! << 16 | h[at + 2]! << 8 | h[at + 3]!) >>> 0
  return String(n % 10 ** digits).padStart(digits, '0')
}

/**
 * The step whose code `given` stands for, or undefined. `of` says how a code is compared: itself (typed on the machine) or
 * its answer to a challenge. Every accepted step is computed and compared, in constant time, whatever the earlier ones
 * said; when two match, the later is the one spent.
 */
export async function matchTotp(key: CryptoKey, nowMs: number, given: Uint8Array, of: (code: string) => Bytes | Promise<Bytes>): Promise<number | undefined> {
  const now = totpStep(nowMs)
  let found: number | undefined
  for (let step = Math.max(0, now - TOTP_TOLERANCE); step <= now + TOTP_TOLERANCE; step++) {
    if (ctEqual(await of(await totpCode(key, step)), given)) found = step
  }
  return found
}

/** `answer = H(LBL("uv-code") ‖ chal(32) ‖ code(6))` */
export async function codeAnswer(challenge: Uint8Array, code: string): Promise<Bytes> {
  if (challenge.length !== 32) fail('malformed', 'the challenge must be 32 bytes')
  if (!CODE.test(code)) fail('malformed', 'the code is six digits')
  return sha256(LBL('uv-code'), challenge, ascii(code))
}

const ANSWER_BYTES = 32
const NONE = new Uint8Array(0)

/** The proof a request carries for a typed code: `challenge` is assertionChallenge of this session, counter and purpose. */
export async function codeProof(uvCtr: number, challenge: Uint8Array, code: string): Promise<UvProof> {
  return { uvCtr, authenticatorData: NONE, clientDataJSON: NONE, signature: await codeAnswer(challenge, code) }
}

/** Whether a proof is a code's (its answer is `signature`). Anything else goes the way of WebAuthn, which refuses what it cannot read. */
export const isCodeProof = (p: UvProof): boolean =>
  p.authenticatorData.length === 0 && p.clientDataJSON.length === 0 && p.signature.length === ANSWER_BYTES

/** The key as an authenticator app reads it from a QR (the Key URI format). It IS the key: shown once, on the machine, and kept nowhere. */
export function otpauthUri(secret: Uint8Array, label: string): string {
  const name = encodeURIComponent(label.replaceAll(':', ' ').trim() || 'tether')
  return `otpauth://totp/Tether:${name}?secret=${base32(concat(secret)).toUpperCase()}&issuer=Tether&algorithm=SHA1&digits=${TOTP.digits}&period=${TOTP.periodS}`
}
