// The ways a paired device may prove the person is in front of it: the device's own lock (`lock`, the WebAuthn of
// webauthn.ts) and the code of an authenticator app (`code`, totp.ts). Which of them each device may use is the person's
// choice, made on the machine alone (the `device.ways` request of the remote extension): no operation of the wire carries
// one. A device with none only reads. Pure.

export const WAYS = ['lock', 'code'] as const
export type Way = (typeof WAYS)[number]

/** What a device paired before the choice existed keeps: its own lock, as it always had. */
export const WAYS_BEFORE: readonly Way[] = ['lock']

/** The ways of a registry row: absent, those of before; anything that is not a list, none (a doubt never raises power). */
export function waysOf(raw: unknown): Way[] {
  if (raw === undefined) return [...WAYS_BEFORE]
  return Array.isArray(raw) ? WAYS.filter((w) => raw.includes(w)) : []
}

/** The person's choice, strictly: a list of known ways, in the order of WAYS; undefined refuses it whole. */
export function chosenWays(raw: unknown): Way[] | undefined {
  if (!Array.isArray(raw) || raw.length > 2 * WAYS.length || !raw.every((w) => (WAYS as readonly unknown[]).includes(w))) return undefined
  return WAYS.filter((w) => raw.includes(w))
}

/** The systems of a computer, as the web app declares them in the device's name (remote/web/src/pair.ts deviceName). */
const COMPUTER = /\((Windows|Mac|Linux)\)$/

/**
 * What a device that just paired gets: a computer both ways, anything else (a phone, a tablet, a name that says nothing)
 * its own lock. The only sign there is comes from the device, so it counts only with the typed code: an iPad says it is a
 * Mac, and it is the QR that a phone or a tablet reads. The worst a false name gets is to be allowed to try a code.
 */
export function defaultWays(d: { name: string; access: 'code' | 'qr' }): Way[] {
  return d.access === 'code' && COMPUTER.test(d.name) ? ['lock', 'code'] : ['lock']
}

/** One way as the device is told of it: `ready`, `absent` (allowed, but nothing is registered or no key was made), `off` (the person's choice). */
export type WayState = 'ready' | 'absent' | 'off'
/** The answer of `uv.ways`. `retryAt` (Unix seconds): too many wrong proofs, nothing is looked at before it. */
export type WaysView = Record<Way, { state: WayState; retryAt?: number }>
