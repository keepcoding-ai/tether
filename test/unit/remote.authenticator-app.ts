// What an authenticator app does with the QR, for the tests: takes the key out of the otpauth URI. (Its codes are
// src/remote/totp.ts totpCode, checked against the vectors of the RFC in remote.totp.test.ts.)
import { base32, type Bytes } from '../../src/remote/bytes.ts'

/** RFC 4648 base32 as the URI writes it: A to Z are 0 to 25, 2 to 7 are 26 to 31. */
export function keyOfUri(uri: string): { text: string; secret: Bytes } {
  const text = new URL(uri).searchParams.get('secret')!
  const bits = [...text].map((c) => (c >= 'A' ? c.charCodeAt(0) - 65 : Number(c) + 24).toString(2).padStart(5, '0')).join('')
  const secret = new Uint8Array(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))
  if (base32(secret).toUpperCase() !== text) throw new Error('not the base32 of a key')
  return { text, secret }
}
