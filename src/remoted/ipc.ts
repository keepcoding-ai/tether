// The private channel between the `remote` extension (in tetherd) and the portal process it spawned: Node's IPC channel of
// that child (fd 3), which no other process can open. It carries the extension's commands (pairing gestures of the app,
// revocations, registry changes) and the portal's asks (write this device, this ticket) and notes. Nothing here goes on
// the tetherd pipe, so no client of the pipe, greeted or not, ever sees a pairing code, a typed SAS or a ticket state.
// The credential is NOT on this channel: it goes on stdin, once, as fio-spec 1.5 says.
// Pure module (no node:*): both sides import it; the messages are JSON (Node's 'json' serialization).
import { ADMIT_TTL_S, CLOCK_SKEW_S } from '../remote/constants.ts'
import { relyingParty, type RelyingParty } from '../remote/webauthn.ts'
import type { ChatsCatalogSource } from '../remote/projection.ts'
import type { Way } from '../remote/ways.ts'
import type { DeviceTries, HouseTries } from './totpfile.ts'

/** A device as the portal needs it: identity, state and the tickets the deny list is made of. Hex for bytes. */
export interface PortalDevice {
  deviceId: string
  pubD: string
  /** `pending`: written at the SAS, waiting for PAIR_ACK; `active`; `revoked`. */
  state: 'pending' | 'active' | 'revoked'
  maxVerUsed: number
  scopes: string[]
  /** Its live tickets in order of issue: the one in use, then the ones issued after it and not used yet. */
  tickets: TicketRow[]
  /** keyId(pub_A) of every admission key this device ever had (E-2: a renewal never reuses one). */
  usedKeyIds: string[]
  /** Its superseded tickets still alive, denied until their exp (at the relay, once no session is on them). */
  denied?: DenyRow[]
  /** The presence credential registered in the pairing session (spec 7.4 point 1). Absent: the device only reads (E-8). */
  credential?: CredentialRow
  /** Its Web Push subscription (step 4.4), when it turned the notices on. */
  push?: PushSubRow
  /** The ways it may prove presence, the person's choice on the machine (src/remote/ways.ts). Absent: its own lock. */
  ways?: Way[]
}

/**
 * A Web Push subscription as the registry keeps it (one per device): the endpoint the device's browser gave (checked by
 * src/remote/webpush.ts pushEndpointCheck when taken and again before every send), its `p256dh` and `auth` (base64url),
 * and when it was taken. Never in a log, an audit line or a view: the endpoint is the device's address at its push service.
 */
export interface PushSubRow { endpoint: string; p256dh: string; auth: string; at: string }

/**
 * A WebAuthn credential as the registry keeps it: the id (base64url, the device keeps it too), the uncompressed P-256 key
 * (hex), the last signature counter seen, whether it is a synced passkey (fixed at registration), and the relying party it
 * was registered with (`rpId`, `origin`). A credential serves only while the remote's PWA has that same origin and rpId
 * (`usableCredential`); one without them (written before they were kept) serves under none: its device stays locked.
 */
export interface CredentialRow { credentialId: string; publicKey: string; signCount: number; backupEligible: boolean; rpId?: string; origin?: string }

/**
 * The relying party of WebAuthn from the address of the phone's app: its origin, and its host as rpId. Without an address,
 * or with one no browser would report as an origin, there is none and no device registers or uses a credential.
 */
export function webRelyingParty(webUrl: string | undefined): RelyingParty | undefined {
  if (webUrl === undefined) return undefined
  try { return relyingParty(new URL(webUrl).origin) } catch { return undefined }
}

/** The credential when it was registered with this relying party; otherwise none (its device stays locked, no lockout counts). */
export function usableCredential(c: CredentialRow | undefined, rp: { origin: string; rpId: string } | undefined): CredentialRow | undefined {
  return c && rp && c.rpId === rp.rpId && c.origin === rp.origin ? c : undefined
}

/** `iat`: when it was issued (Unix s). A row of before goes without. */
export interface TicketRow { ticketId: string; exp: number; keyId: string; iat?: number }
export interface DenyRow { ticketId: string; exp: number }

/** The tickets of a device as both sides hold them (the registry's entry, the portal's PortalDevice). */
export interface DeviceTickets { tickets: TicketRow[]; denied?: DenyRow[] }

/** The relay still takes (or, denied, still has to refuse) it: the relay's own window, exp + CLOCK_SKEW. */
export const ticketAlive = (t: DenyRow, nowS: number): boolean => t.exp + CLOCK_SKEW_S >= nowS

/** When it was issued. Without `iat`, the earliest its exp allows for (an exp capped by the certificate reads as older than it is). */
export const ticketIssuedAt = (t: TicketRow): number => (Number.isInteger(t.iat) ? t.iat! : t.exp - ADMIT_TTL_S)

/** What the ceiling per device counts if one more ticket is issued now: the denied ones and the ones its use will deny. */
export function supersededAfterRenewal(d: DeviceTickets, nowS: number): number {
  return (d.denied ?? []).filter((t) => ticketAlive(t, nowS)).length + d.tickets.filter((t) => ticketAlive(t, nowS)).length
}

/**
 * A renewal: the new ticket goes after the others and denies none, for its answer may be lost. The one in use stays even
 * expired (a session outlives it, and the age of a renewal is measured on it); the other expired ones leave.
 */
export function issueTicket(d: DeviceTickets, row: TicketRow, nowS: number): void {
  if (!d.tickets.some((t) => t.ticketId === row.ticketId)) d.tickets = [...d.tickets.filter((t, i) => i === 0 || ticketAlive(t, nowS)), row]
  d.denied = (d.denied ?? []).filter((t) => ticketAlive(t, nowS))
}

/** A session was proven on `ticketId`: the ones issued before it are superseded, the ones after it stay. False: not a live ticket of the device. */
export function useTicket(d: DeviceTickets, ticketId: string, nowS: number): boolean {
  const at = d.tickets.findIndex((t) => t.ticketId === ticketId)
  if (at < 0) return false
  const before = d.tickets.slice(0, at).map((t) => ({ ticketId: t.ticketId, exp: t.exp }))
  d.denied = [...(d.denied ?? []), ...before].filter((t) => ticketAlive(t, nowS))
  d.tickets = d.tickets.slice(at)
  return true
}

/** What a revocation denies: every ticket of the device, used or not, and the superseded ones (their denial may still be due). */
export const revokedTickets = (d: DeviceTickets): DenyRow[] => [...(d.denied ?? []), ...d.tickets].map((t) => ({ ticketId: t.ticketId, exp: t.exp }))

export type PairCmd =
  | { cmd: 'pair.begin' }
  | { cmd: 'pair.sas'; pairId: string; digits: string }
  | { cmd: 'pair.cancel'; pairId: string }
  | { cmd: 'pair.state'; pairId: string }
  | { cmd: 'status' }
  /** The person ends the live sessions of one device on the machine; the device is not revoked and may come back. */
  | { cmd: 'session.end'; deviceId: string }

/** extension → portal */
export type ToPortal =
  /** `webUrl`: the address of the phone's app; its origin is the relying party of WebAuthn. Absent: no presence credential. */
  | { t: 'init'; relayUrl: string; houseName: string; webUrl?: string; devices: PortalDevice[]; deny: DenyRow[]
      /** `webUrl` changed while no portal was up: the portal says it as `web` would (credentials of another origin). */
      webChanged?: boolean
      /** The catalog of what reaches a remote screen (app/shared/remote-catalog.ts over the manifests tetherd activated; M2). */
      catalog?: ChatsCatalogSource['entries']
      /** The key of the authenticator code: `on`, the portal reads it from its file (./totpfile.ts), never from here; `gone`, there was one. Absent: never made. */
      code?: 'on' | 'gone' }
  /** The address of the phone's app changed while the portal was up. */
  | { t: 'web'; webUrl?: string }
  | ({ t: 'cmd'; id: number } & PairCmd)
  /** The key of the authenticator code changed: read it again, or (`on` false) it is gone. */
  | { t: 'code-key'; on: boolean }
  | { t: 'device'; device: PortalDevice }
  | { t: 'forget'; deviceId: string }
  /** Revocation, after the registry was written (spec 6.1 order): close its sessions with CLOSE(0x04), deny its tickets. */
  | { t: 'revoke'; deviceId: string; deny: DenyRow[] }
  | { t: 'answer'; id: number; ok: boolean; error?: string }
  | { t: 'stop' }

/** What the portal asks the registry's only writer to do; the portal goes on only after `answer ok`. */
export type PortalAsk =
  /** The SAS matched: write the device as `pending` with its first ticket. */
  | { ask: 'paired'; device: { deviceId: string; pubD: string; name: string; ver: number; access: 'code' | 'qr' }; ticket: TicketRow }
  /** admit.renew: record the new ticket; refused when the device is not active (a revocation runs first) or the key was used. */
  | { ask: 'renew'; deviceId: string; ticket: TicketRow }
  /** A session was proven on this ticket: the ones issued before it become denied. Refused when the device is not active or the ticket is not live. */
  | { ask: 'ticket-used'; deviceId: string; ticketId: string }
  /** uv.register verified: keep the credential; refused when the device already has one or is revoked. */
  | { ask: 'credential'; deviceId: string; credential: CredentialRow }
  /** An assertion verified with a new signature counter: written before the answer goes (one device at a time). */
  | { ask: 'sign-count'; deviceId: string; signCount: number }
  /** attention.push-on with a checked subscription: keep it (it replaces the device's previous one); refused when not active. */
  | { ask: 'push-sub'; deviceId: string; sub: PushSubRow }
  /** The subscription goes: the device turned it off, or its push service said it is gone (404/410). */
  | { ask: 'push-drop'; deviceId: string; why: 'off' | 'gone' }
  /** A good code of the authenticator: its step is spent for the whole house; refused when it already was, or the way is off. */
  | { ask: 'code-spent'; deviceId: string; keyId: string; step: number }
  /** A wrong one: the tries of the device and of the house after it. */
  | { ask: 'code-wrong'; deviceId: string; keyId: string; tries: DeviceTries; house: HouseTries }

export type PortalNote =
  | { note: 'acked'; deviceId: string }
  | { note: 'erase'; deviceId: string }
  | { note: 'seen'; deviceId: string; ver: number }
  | { note: 'revoke-self'; deviceId: string }
  /** device.revoke with its proof checked: `deviceId` revokes `target` (spec 6.1, from another device). */
  | { note: 'revoke-device'; deviceId: string; target: string }
  | { note: 'link'; state: 'up' | 'down' }
  /**
   * The relay's deny list is full by the house's own count (an R_NOTICE 0x02 confirmed as `deny-full`, fio-spec 6.1 E-6):
   * the extension, the only writer of the keys, changes K_T, revokes every device and starts a portal with the new key.
   */
  | { note: 'deny-full' }
  /** The sessions changed (opened, ended, or what one does): the count and the devices live now. */
  | { note: 'sessions'; count: number; live: LiveDevice[] }
  /** One audit line: the kind of act, the device by id, the target by id or operation name, the result. Never content (M-10). */
  | { note: 'audit'; act: string; deviceId?: string; target?: string; result: string }

/** portal → extension */
export type FromPortal =
  /** The credential was read and the folder is private: the portal listens now and waits for `init`. */
  | { t: 'want-init' }
  | { t: 'ready'; pid: number }
  | { t: 'reply'; id: number; ok: true; result: unknown }
  | { t: 'reply'; id: number; ok: false; error: string; code?: string }
  | ({ t: 'ask'; id: number } & PortalAsk)
  | ({ t: 'note' } & PortalNote)
  /** The portal refuses to serve (folder open, bad config, missing keys): the reason, then it exits. */
  | { t: 'fatal'; reason: string }

/** The pairing ticket as the screen that asked may see it. Never the expected SAS; the code only while `open`. */
export interface PairView {
  pairId: string
  state: 'open' | 'revealed' | 'waiting-sas' | 'confirmed' | 'done' | 'burned'
  expiresAt: number
  /** While `waiting-sas`: what the device declares (sanitized) and the access it used. A declared name is no identity. */
  device?: { declaredName: string; caps: number; access: 'code' | 'qr' }
  triesLeft?: number
  burnReason?: string
}

/** The answer of `pair.begin`: secret, for the connection that asked only. */
export interface PairBegun extends PairView {
  /** `123 456 789 012 345`. */
  code: string
  /** `#pair=<base64url>` for the PWA's URL fragment. */
  qr: string
  /** The house's fingerprint, to show next to the code. */
  fingerprint: string
}

/**
 * What a device does in its live sessions, as one word of a closed vocabulary: never content, never a request's
 * argument. `watching`: it follows who waits (attention.watch).
 */
export const LIVE_DOING = ['watching'] as const
export type LiveDoing = (typeof LIVE_DOING)[number]

/** One device with at least one live session: since when (ISO, its oldest live session) and what it does, if anything. */
export interface LiveDevice { deviceId: string; since: string; doing?: LiveDoing }

export interface PortalStatus {
  link: 'up' | 'down'
  sessions: number
  houseFingerprint: string
  live: LiveDevice[]
}

/** The answer of `session.end`: how many sessions of the device were closed. */
export interface SessionEnded { deviceId: string; ended: number }

/** Exit codes of the portal: why it did not serve. */
export const PORTAL_EXIT = { ok: 0, crashed: 1, badCredential: 2, folderOpen: 3, config: 4, keys: 5, pipe: 6 } as const
