// The remote extension's pure rules: who may ask what (E-7, A-2), the registry of devices (<home>/remote/devices.json) and
// its transitions, the deny list it implies, and the projections that leave the extension. No I/O.
import { relayUrlAllowed } from '../../src/remote/aud.ts'
import { PERSON_TAB_SCOPE, SCOPE_FAMILIES, type ScopeFamily } from '../../src/remote/scopes.ts'
import { waysOf, type Way } from '../../src/remote/ways.ts'
import { issueTicket, LIVE_DOING, revokedTickets, supersededAfterRenewal, usableCredential, type CredentialRow, type DenyRow, type LiveDevice, type PortalDevice, type PushSubRow, type TicketRow } from '../../src/remoted/ipc.ts'

export const EXT_ID = 'remote'

/** The bench flag (molde TETHER_TEST_BLOCK): in tetherd's env, pairing and switching on are also accepted from cli/test. */
export const ENV_TEST_REMOTE = 'TETHER_TEST_REMOTE'

/**
 * Who may ask each request. `app`: only a connection that said `client:'app'` (or any non-remote one on the bench).
 * `any`: whatever lowers power (status, revoke, off) — the CLI keeps these (A-2). Nobody asks the portal's side: that
 * goes on the portal's private IPC channel, never on the pipe.
 */
export const ORIGIN = {
  'remote.status': 'any',
  'remote.off': 'any',
  'device.list': 'any',
  'device.revoke': 'any',
  /** Ends a device's live sessions without revoking it: it lowers power, like revoke. */
  'session.end': 'any',
  'remote.on': 'app',
  /** Sets what one device may do: it can raise power, so only the app, like pairing (the CLI only lowers power). */
  'device.scopes': 'app',
  /** Which ways one device may prove presence by (src/remote/ways.ts): the person's choice, never the device's. */
  'device.ways': 'app',
  /** The key of the authenticator code: made (its URI goes once, to the screen that asked), confirmed with a code of it, removed. */
  'code.new': 'app',
  'code.confirm': 'app',
  'code.remove': 'app',
  'pair.begin': 'app',
  'pair.sas': 'app',
  'pair.cancel': 'app',
  'pair.state': 'app',
} as const
export type RemoteRequest = keyof typeof ORIGIN

/** E-7 (b): `pair.*` and `remote.on` only from an `app` connection; the bench flag widens it to cli/test, never to remote. */
export function originAllowed(name: RemoteRequest, client: string | undefined, bench: boolean): boolean {
  if (ORIGIN[name] === 'any') return true
  if (client === 'app') return true
  return bench && (client === 'cli' || client === 'test')
}

export interface DeviceEntry {
  deviceId: string
  pubD: string
  /** Declared by the device, sanitized: never an identity. */
  name: string
  access: 'code' | 'qr'
  state: 'pending' | 'active' | 'revoked'
  scopes: string[]
  createdAt: string
  activatedAt?: string
  revokedAt?: string
  lastSeenAt?: string
  maxVerUsed: number
  /** The live admission tickets in order of issue: the one in use, then the ones issued after it and not used yet. */
  tickets: TicketRow[]
  usedKeyIds: string[]
  /** Tickets superseded by the use of a newer one: denied at the relay until they expire. */
  denied: DenyRow[]
  /** The presence credential (WebAuthn), registered once, in the pairing session. Absent: the device only reads. */
  credential?: CredentialRow
  registeredAt?: string
  /** Its Web Push subscription (step 4.4). Gone at revocation, at `push-off` and when its push service says 404/410. */
  push?: PushSubRow
  /**
   * The ids of SCOPE_MIGRATIONS already applied to this device (absent on a row written before the first one). Once an id is
   * here its migration never runs again, so a scope the person switched off after it stays off.
   */
  scopeMigrations?: string[]
  /** The ways it may prove presence by (src/remote/ways.ts waysOf). Absent (paired before the choice existed): its own lock. */
  ways?: Way[]
}

/**
 * A one-time change of a paired device's scopes, for a scope family added after it was paired. The registry keeps `v: 1`
 * (a new `v` would make an earlier version of the app drop every device): each device carries the ids it already got.
 */
export interface ScopeMigration { id: string; apply(scopes: readonly string[]): string[] }

export const SCOPE_MIGRATIONS: readonly ScopeMigration[] = [
  // The person's own browser tab ("Você"): a device that could see the agents' tabs gets it, as a new pairing does.
  { id: 'person-tab', apply: (s) => s.includes('peek:browser') && !s.includes(PERSON_TAB_SCOPE) ? [...s, PERSON_TAB_SCOPE] : [...s] },
  // The pocket app's chats (M2): a device that could see the desks and their agents gets the list of chats, as a new pairing
  // does, so the app it has loses nothing when it moves to the chats.
  { id: 'chats', apply: (s) => s.includes('regency:read') && !s.includes('chats') ? [...s, 'chats'] : [...s] },
  // The Direto from afar: the same power the device already had over the agents' terminals. Who could see them reads the
  // conversation (`direct`); who could type in them writes to the agent and answers it (`direct:write`).
  { id: 'direct', apply: (s) => {
    const out = [...s]
    if (s.includes('peek:terminal:read') && !out.includes('direct')) out.push('direct')
    if (s.includes('peek:terminal:write') && out.includes('direct') && !out.includes('direct:write')) out.push('direct:write')
    return out
  } },
  // Issues, boards and efforts from afar: who could see the desks reads them (`items`); who could create and wake agents
  // acts on them (`items:write`), never without reading them.
  { id: 'items', apply: (s) => {
    const out = [...s]
    if (s.includes('regency:read') && !out.includes('items')) out.push('items')
    if (s.includes('manage:agents') && out.includes('items') && !out.includes('items:write')) out.push('items:write')
    return out
  } },
]
export const SCOPE_MIGRATION_IDS: readonly string[] = SCOPE_MIGRATIONS.map((m) => m.id)

/**
 * Applies to each device the migrations it lacks, and marks them. A revoked device is left as it is. A marker that does not
 * parse counts as every migration applied (a doubt never raises a device's power). Every other field is kept as read.
 * `migrated`: how many devices changed, so the caller knows whether to write.
 */
export function migrateScopes(devices: readonly DeviceEntry[]): { devices: DeviceEntry[]; migrated: number } {
  let migrated = 0
  const out = devices.map((d): DeviceEntry => {
    if (d.state === 'revoked') return d
    const raw: unknown = d.scopeMigrations
    const applied = raw === undefined ? [] : Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [...SCOPE_MIGRATION_IDS]
    const todo = SCOPE_MIGRATIONS.filter((m) => !applied.includes(m.id))
    if (todo.length === 0 && Array.isArray(raw) && applied.length === raw.length) return d
    migrated++
    const scopes = todo.reduce<string[]>((s, m) => m.apply(s), d.scopes)
    return { ...d, scopes, scopeMigrations: [...applied, ...todo.map((m) => m.id)] }
  })
  return { devices: out, migrated }
}

/** A scope that means nothing without another one: switching the other off takes it off too. */
export const SCOPE_NEEDS: Readonly<Partial<Record<ScopeFamily, ScopeFamily>>> = {
  'peek:browser:person': 'peek:browser',
  // Typing from afar without seeing what is typed into makes no sense.
  'peek:terminal:write': 'peek:terminal:read',
  // Writing to an agent without seeing its conversation makes no sense either.
  'direct:write': 'direct',
  // Acting on an issue, a board or an effort without seeing it makes no sense.
  'items:write': 'items',
}

/**
 * The scopes the person chose for one device (`device.scopes`), or why they are refused: not a list of strings, or a name
 * that is not a scope family (refused, never dropped in silence). Duplicates go; the order is SCOPE_FAMILIES'; a scope whose
 * SCOPE_NEEDS is off is taken off.
 */
export function chosenScopes(raw: unknown): { scopes: ScopeFamily[] } | { refused: 'shape' | 'unknown' } {
  if (!Array.isArray(raw) || raw.length > 4 * SCOPE_FAMILIES.length || !raw.every((s) => typeof s === 'string')) return { refused: 'shape' }
  if (!raw.every((s) => (SCOPE_FAMILIES as readonly string[]).includes(s))) return { refused: 'unknown' }
  const on = SCOPE_FAMILIES.filter((s) => raw.includes(s))
  return { scopes: on.filter((s) => { const need = SCOPE_NEEDS[s]; return need === undefined || on.includes(need) }) }
}

/**
 * The device's scopes after the person's choice: the chosen families, plus any scope it holds that this version does not
 * know (written by a newer one, which the person cannot see here). Every migration counts as applied: the choice is hers.
 */
export function withScopes(d: DeviceEntry, chosen: readonly ScopeFamily[]): DeviceEntry {
  const foreign = d.scopes.filter((s) => !(SCOPE_FAMILIES as readonly string[]).includes(s))
  const applied = Array.isArray(d.scopeMigrations) ? d.scopeMigrations.filter((x) => typeof x === 'string') : []
  return { ...d, scopes: [...chosen, ...foreign], scopeMigrations: [...applied, ...SCOPE_MIGRATION_IDS.filter((id) => !applied.includes(id))] }
}

/** The known scopes of a list as hex bits in SCOPE_FAMILIES order (bit 0 the first): the audit's short form of a choice. */
export function scopeBits(scopes: readonly string[]): string {
  let n = 0
  SCOPE_FAMILIES.forEach((s, i) => { if (scopes.includes(s)) n |= 1 << i })
  return n.toString(16)
}

/**
 * A subscription row by its shape: an endpoint that parses (at most 1024 characters; which hosts the portal POSTs to is
 * its rule, checked again before each send), a base64url P-256 point and a 16-octet secret, an ISO time.
 */
export function isPushSub(p: unknown): p is PushSubRow {
  const x = p as PushSubRow
  if (typeof x !== 'object' || x === null || typeof x.endpoint !== 'string' || x.endpoint.length > 1024) return false
  try { new URL(x.endpoint) } catch { return false }
  return /^[A-Za-z0-9_-]{87}$/.test(String(x.p256dh)) && /^[A-Za-z0-9_-]{22}$/.test(String(x.auth)) && typeof x.at === 'string' && !Number.isNaN(Date.parse(x.at))
}

export interface RegistryFile { v: 1; devices: DeviceEntry[] }

/** At most this many devices that are not revoked; a pairing beyond it is refused. */
export const DEVICES_MAX = 32

const HEX = (n: number): RegExp => new RegExp(`^[0-9a-f]{${n}}$`)
const isTicket = (t: unknown): t is TicketRow => {
  const x = t as TicketRow
  return typeof x === 'object' && x !== null && HEX(32).test(x.ticketId) && Number.isInteger(x.exp) && HEX(16).test(x.keyId)
}

/** A credential row: base64url id within the WebAuthn cap, an uncompressed P-256 point, a u32 counter, a boolean. */
export function isCredential(c: unknown): c is CredentialRow {
  const x = c as CredentialRow
  return typeof x === 'object' && x !== null && typeof x.credentialId === 'string' && /^[A-Za-z0-9_-]{2,1364}$/.test(x.credentialId)
    && /^04[0-9a-f]{128}$/.test(String(x.publicKey)) && Number.isInteger(x.signCount) && x.signCount >= 0 && x.signCount <= 0xffffffff
    && typeof x.backupEligible === 'boolean'
    // The relying party it was registered with: both or neither (a row written before they were kept serves under none).
    && (x.rpId === undefined && x.origin === undefined
      || typeof x.rpId === 'string' && /^[a-z0-9.-]{1,253}$/.test(x.rpId) && typeof x.origin === 'string' && /^https?:\/\/[a-z0-9.-]{1,253}(:\d{1,5})?$/.test(x.origin))
}

/** Reads devices.json strictly: an entry that does not parse is dropped (and the drop is the caller's to log). */
export function parseRegistry(text: string | undefined): { devices: DeviceEntry[]; dropped: number } {
  if (text === undefined) return { devices: [], dropped: 0 }
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return { devices: [], dropped: 1 } }
  const list = (raw as Partial<RegistryFile>)?.devices
  if ((raw as Partial<RegistryFile>)?.v !== 1 || !Array.isArray(list)) return { devices: [], dropped: 1 }
  const devices: DeviceEntry[] = []
  let dropped = 0
  for (const d of list as Partial<DeviceEntry>[]) {
    const ok = d && HEX(32).test(String(d.deviceId)) && HEX(130).test(String(d.pubD)) && typeof d.name === 'string'
      && (d.state === 'pending' || d.state === 'active' || d.state === 'revoked') && Array.isArray(d.scopes)
      && Array.isArray(d.tickets) && d.tickets.every(isTicket) && Array.isArray(d.usedKeyIds) && Array.isArray(d.denied)
      && Number.isInteger(d.maxVerUsed) && typeof d.createdAt === 'string'
      && (d.credential === undefined || isCredential(d.credential))
    if (!ok) { dropped++; continue }
    // A subscription that does not parse is let go, not the device: the device turns its notices on again.
    if (d.push !== undefined && !isPushSub(d.push)) delete d.push
    devices.push(d as DeviceEntry)
  }
  return { devices, dropped }
}

export function serializeRegistry(devices: readonly DeviceEntry[]): string {
  return JSON.stringify({ v: 1, devices: [...devices] } satisfies RegistryFile, null, 2) + '\n'
}

/** What the portal needs of a device. */
export function toPortalDevice(d: DeviceEntry): PortalDevice {
  return {
    deviceId: d.deviceId, pubD: d.pubD, state: d.state, maxVerUsed: d.maxVerUsed, scopes: [...d.scopes], tickets: d.tickets.map((t) => ({ ...t })),
    usedKeyIds: [...d.usedKeyIds], denied: d.denied.map((t) => ({ ...t })), ...(d.credential ? { credential: { ...d.credential } } : {}),
    // A revoked device sends nothing: its subscription never reaches the portal (and the revocation drops it anyway).
    ...(d.push && d.state !== 'revoked' ? { push: { ...d.push } } : {}),
    ways: waysOf(d.ways),
  }
}

/** The relay must refuse: every live ticket of a revoked device, and every superseded ticket, until it expires. */
export function denyList(devices: readonly DeviceEntry[], nowS: number): DenyRow[] {
  const out = new Map<string, number>()
  const add = (ticketId: string, exp: number): void => { if (exp + 300 >= nowS) out.set(ticketId, Math.max(exp, out.get(ticketId) ?? 0)) }
  for (const d of devices) {
    for (const t of d.state === 'revoked' ? revokedTickets(d) : d.denied) add(t.ticketId, t.exp)
  }
  return [...out].map(([ticketId, exp]) => ({ ticketId, exp }))
}

/** Drops what no longer matters: a revoked device whose tickets, the denied ones included, all expired, and expired superseded tickets. */
export function pruneRegistry(devices: readonly DeviceEntry[], nowS: number): DeviceEntry[] {
  const out: DeviceEntry[] = []
  for (const d of devices) {
    const denied = d.denied.filter((t) => t.exp + 300 >= nowS)
    if (d.state === 'revoked' && denied.length === 0 && d.tickets.every((t) => t.exp + 300 < nowS)) continue
    out.push(denied.length === d.denied.length ? d : { ...d, denied })
  }
  return out
}

/**
 * A renewal written to the registry (the portal already checked its rhythm): the new ticket goes after the live ones, which
 * stay until it is used (ipc.ts useTicket). Bounded twice, so devices.json never grows because of one device: expired tickets
 * go, and a renewal that would leave more than `deniedMax` alive, denied or to be denied by the use of the new one, is
 * refused; the past keys keep the newest `keyIdsMax`.
 */
export function renewDevice(d: DeviceEntry, ticket: TicketRow, nowS: number, deniedMax: number, keyIdsMax: number): void {
  if (d.usedKeyIds.includes(ticket.keyId)) throw new Error('admission key already used')
  if (supersededAfterRenewal(d, nowS) > deniedMax) throw new Error('too many superseded tickets')
  issueTicket(d, ticket, nowS)
  d.usedKeyIds = [...d.usedKeyIds, ticket.keyId].slice(-keyIdsMax)
}

/**
 * A device as status and lists show it: no key, no ticket, no credential. `biometrics`: it registered a presence credential
 * that serves under `rp`, the remote's current origin (it can unlock and act); without one it only reads.
 */
export interface DeviceView {
  id: string; name: string; state: DeviceEntry['state']; access: DeviceEntry['access']; biometrics: boolean; createdAt: string
  lastSeenAt?: string; revokedAt?: string
  /** What it may do: its scope families (a daemon of before did not say them). */
  scopes?: string[]
  /** It registered a credential that does not serve under `rp` (the app's address changed): by `lock` alone it is locked, not a reader. */
  stale?: true
  /** The ways it may prove presence by, the person's choice (`biometrics` and the status' `code` say which can serve). */
  ways?: Way[]
}

export function deviceView(d: DeviceEntry, rp?: { origin: string; rpId: string }): DeviceView {
  const biometrics = usableCredential(d.credential, rp) !== undefined
  return {
    id: d.deviceId, name: d.name, state: d.state, access: d.access, biometrics, createdAt: d.createdAt,
    ...(d.credential && !biometrics ? { stale: true as const } : {}),
    scopes: [...d.scopes], ways: waysOf(d.ways),
    ...(d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {}), ...(d.revokedAt ? { revokedAt: d.revokedAt } : {}),
  }
}

/** Whether the authenticator code is the one way this device can prove presence by: without the key it stays locked. */
export const codeOnly = (d: DeviceView): boolean => !!d.ways?.includes('code') && !(d.ways.includes('lock') && d.biometrics)

/** The device a CLI argument names: its whole id, or a unique prefix of at least 4 hex digits. */
export function findDevice(devices: readonly DeviceEntry[], arg: unknown): DeviceEntry | 'ambiguous' | undefined {
  if (typeof arg !== 'string') return undefined
  const a = arg.trim().toLowerCase()
  if (!/^[0-9a-f]{4,32}$/.test(a)) return undefined
  const hits = devices.filter((d) => d.deviceId.startsWith(a))
  if (hits.length > 1) return hits.find((d) => d.deviceId === a) ?? 'ambiguous'
  return hits[0]
}

/** The SAS the person typed on the machine: six digits, spaces and hyphens allowed. */
export function digitsOk(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 32 && /^[0-9 -]+$/.test(v) && v.replace(/[ -]/g, '').length === 6
}

export const PAIR_ID_RE = /^[0-9a-f]{32}$/

// ---- the app's screen (RR2.2): pure words and states of the devices, the state icon and the pairing ---------------------
// Everything here is a projection of what the daemon answers (`remote.status`, `pair.begin`, `pair.state`, `pair.sas`): the
// screen decides nothing the daemon or the portal already decides. Time is an input (`now`, ms), never read here.

/** What `remote.status` answers (the daemon's #status), as the screen reads it. */
export interface RemoteStatusInput {
  on: boolean
  relay?: string
  portal: { state: 'off' | 'starting' | 'up' | 'refused' | 'down'; reason?: string }
  link: 'up' | 'down'
  /** Live sessions in the portal, all devices together. */
  sessions: number
  fingerprint?: string
  devices: readonly DeviceView[]
  /** The devices live now (src/remoted/ipc.ts LiveDevice): since when, and one word of what they do. Absent = none. */
  live?: readonly { deviceId: string; since: string; doing?: string }[]
  /** The address of the phone's app, when configured: the QR carries it. */
  webUrl?: string
  /** The relay chosen (absent from a daemon of before RR8: `on` says it). */
  mode?: RelayMode
  last?: RelayChoice
  /** The person's own relay, by host, and the phone app's address that goes with it (kept while off or on the Keep's). */
  own?: { relay?: string; webUrl?: string }
  /** The Keep's terms accepted (version and when). */
  accepted?: RelayAccept
  /**
   * The key of the authenticator code (extensions/remote/daemon/codes.ts CodeStatus). `onlyWay`: the devices (whole ids) with
   * no other way that can serve now; removing the key locks them, and with `removed` they are locked already. Absent from a
   * daemon of before.
   */
  code?: { state: 'none' | 'removed' | 'on'; madeAt?: string; pendingUntil?: number; onlyWay: string[] }
  /** The Keep's terms in force, for whoever reads the status outside the screen (the CLI). */
  keepTerms?: { version: number; text: string }
}

/**
 * The live devices as the extension passes them on: a hex id, an ISO instant and a word of LIVE_DOING, nothing else.
 * Whatever else came from the portal is dropped, never forwarded.
 */
export function sanitizeLive(raw: unknown): LiveDevice[] {
  if (!Array.isArray(raw)) return []
  const out: LiveDevice[] = []
  for (const x of raw.slice(0, DEVICES_MAX) as Partial<LiveDevice>[]) {
    if (!x || !HEX(32).test(String(x.deviceId)) || typeof x.since !== 'string' || Number.isNaN(Date.parse(x.since))) continue
    const doing = (LIVE_DOING as readonly string[]).includes(String(x.doing)) ? x.doing : undefined
    out.push({ deviceId: x.deviceId!, since: new Date(Date.parse(x.since)).toISOString(), ...(doing ? { doing } : {}) })
  }
  return out
}

/** The closed vocabulary of `doing` (src/remoted/ipc.ts LIVE_DOING) in the person's words; an unknown word says nothing. */
export const DOING_WORDS: Readonly<Record<string, string>> = {
  watching: 'acompanhando quem espera você',
}

/** The pairing ticket as the screen that asked sees it (src/remoted/ipc.ts PairView/PairBegun, structurally). */
export interface PairViewInput {
  pairId: string
  state: 'open' | 'revealed' | 'waiting-sas' | 'confirmed' | 'done' | 'burned'
  /** Unix ms. */
  expiresAt: number
  device?: { declaredName: string; caps: number; access: 'code' | 'qr' }
  triesLeft?: number
  burnReason?: string
  code?: string
  qr?: string
  fingerprint?: string
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** A span in words: "menos de 1 min", "5 min", "2 h", "3 d". */
export function spanWords(ms: number): string {
  const min = Math.round(Math.max(0, ms) / 60_000)
  if (min < 1) return 'menos de 1 min'
  if (min < 60) return `${min} min`
  if (min < 24 * 60) return `${Math.round(min / 60)} h`
  return `${Math.round(min / 1440)} d`
}

const ago = (iso: string | undefined, now: number): string | undefined => {
  const t = iso === undefined ? NaN : Date.parse(iso)
  return Number.isNaN(t) ? undefined : `há ${spanWords(now - t)}`
}

/** The state icon of the top bar: off, on with nobody, N devices connected; trouble when on and not reaching the relay. */
export interface RemoteIcon {
  kind: 'unknown' | 'off' | 'idle' | 'live' | 'trouble'
  /** The core's colour state of a status icon. */
  state: 'idle' | 'normal' | 'ok' | 'busy' | 'warn' | 'error'
  badge?: number
  /** The tooltip: the state in one sentence. */
  title: string
}

/** How many DEVICES are connected now (a device with three sessions is one). */
export function liveCount(s: RemoteStatusInput): number {
  if (!s.on) return 0
  return new Set((s.live ?? []).map(l => l.deviceId)).size
}

export function remoteIcon(s: RemoteStatusInput | undefined): RemoteIcon {
  if (!s) return { kind: 'unknown', state: 'idle', title: 'Acesso remoto: sem notícia do tether agora' }
  if (!s.on) return { kind: 'off', state: 'idle', title: 'Acesso remoto desligado: nenhum aparelho alcança este tether' }
  if (s.portal.state === 'refused') return { kind: 'trouble', state: 'error', title: `Acesso remoto ligado, mas recusado: ${s.portal.reason ?? 'o portal não sobe'}` }
  if (s.portal.state !== 'up' || s.link !== 'up') return { kind: 'trouble', state: 'warn', title: 'Acesso remoto ligado, mas sem conexão agora: os aparelhos não alcançam este tether' }
  const n = liveCount(s)
  if (n === 0) return { kind: 'idle', state: 'ok', title: 'Acesso remoto ligado: nenhum aparelho conectado agora' }
  return { kind: 'live', state: 'ok', badge: n, title: `Acesso remoto ligado: ${plural(n, 'aparelho conectado', 'aparelhos conectados')} agora` }
}

/** What a paired device may do (the scopes of fio-spec 7), in the person's words, in the order the screen lists them. */
export const SCOPE_WORDS: Readonly<Record<string, string>> = {
  'attention': 'ver quem espera você',
  'channels': 'ler e falar nos canais',
  'regency:read': 'ver as mesas e as guias',
  'manage:agents': 'criar, hibernar e despertar agentes',
  'manage:desks': 'criar e arrumar mesas',
  'manage:procs': 'iniciar e parar processos',
  'manage:destructive': 'fechar e apagar',
  'peek:terminal:read': 'ver os terminais',
  'peek:terminal:write': 'digitar nos terminais',
  'peek:browser': 'ver as guias do navegador dos agentes',
  'peek:browser:person': 'ver a sua guia do navegador',
  'chats': 'ver as conversas com os agentes',
  'direct': 'ler a conversa com os agentes (Direto)',
  'direct:write': 'escrever aos agentes e responder às perguntas deles',
  'items': 'ver issues, quadros e frentes',
  'items:write': 'mexer em issues e quadros e responder decisões',
}
/** The scopes a pairing grants (the portal's DEFAULT_SCOPES; a unit test keeps them equal). */
export const PAIR_SCOPES: readonly string[] = Object.keys(SCOPE_WORDS)

export function scopeWords(scopes: readonly string[]): string[] {
  return scopes.map(s => SCOPE_WORDS[s] ?? s)
}

/** One paired device as the list draws it. */
export interface DeviceRow {
  id: string
  /** Declared by the device (sanitized by the portal): shown as such, never as an identity. */
  name: string
  nameTip: string
  state: 'pending' | 'active'
  stateText: string
  live: boolean
  /** "Ligado agora há 5 min · acompanhando quem espera você" / "Desligado". */
  liveText: string
  lastText: string
  pairedText: string
  /**
   * Every scope family in SCOPE_WORDS' order, whether this device holds it, and the one it needs (SCOPE_NEEDS): with that one
   * off, this one is off and cannot be switched on. Empty when the daemon did not say the device's scopes.
   */
  scopes: DeviceScopeRow[]
  /** `scopes`: the person may change them (`device.scopes`). */
  can: { end: boolean; revoke: boolean; scopes: boolean }
}

export interface DeviceScopeRow { id: string; words: string; on: boolean; needs?: string }

/** The scope rows of one device: all families, on or off; a scope whose need is off is off. */
export function scopeRows(held: readonly string[] | undefined): DeviceScopeRow[] {
  if (!held) return []
  return Object.keys(SCOPE_WORDS).map((id): DeviceScopeRow => {
    const needs = SCOPE_NEEDS[id as ScopeFamily]
    return { id, words: SCOPE_WORDS[id]!, on: held.includes(id) && (needs === undefined || held.includes(needs)), ...(needs ? { needs } : {}) }
  })
}

export interface DevicesModel {
  on: boolean
  /** The head's sentence: "Ligada · relay x · 2 aparelhos conectados". */
  headText: string
  headIntent: 'ok' | 'warn' | 'bad' | 'off'
  fingerprint?: string
  rows: DeviceRow[]
  revoked: number
  can: { on: boolean; off: boolean; pair: boolean }
  /** Why "Parear um aparelho" is off, when it is. */
  pairWhy?: string
  empty?: string
}

export function devicesModel(s: RemoteStatusInput | undefined, now: number): DevicesModel {
  if (!s) {
    return { on: false, headText: 'Sem notícia do tether agora', headIntent: 'off', rows: [], revoked: 0, can: { on: false, off: false, pair: false }, pairWhy: 'O tether não respondeu', empty: 'Sem notícia do tether agora.' }
  }
  const icon = remoteIcon(s)
  const liveOf = (id: string): { since: string; doing?: string }[] => (s.live ?? []).filter(l => l.deviceId === id)
  const kept = s.devices.filter(d => d.state !== 'revoked')
  const rows = kept.map((d): DeviceRow => {
    const ls = s.on ? liveOf(d.id) : []
    const live = ls.length > 0
    const sinceMs = Math.min(...ls.map(l => Date.parse(l.since)).filter(t => !Number.isNaN(t)))
    const doing = [...new Set(ls.map(l => DOING_WORDS[l.doing ?? '']).filter((x): x is string => x !== undefined))]
    const liveText = !s.on ? 'Desligado: a remota está desligada'
      : live ? `Ligado agora${Number.isFinite(sinceMs) ? ` há ${spanWords(now - sinceMs)}` : ''}${doing.length ? ` · ${doing.join(', ')}` : ''}` : 'Desligado'
    const last = ago(d.lastSeenAt, now)
    return {
      id: d.id, name: d.name || 'Aparelho sem nome', nameTip: `Nome que o aparelho declarou: ${d.name || '(nenhum)'}`,
      state: d.state === 'pending' ? 'pending' : 'active',
      stateText: d.state === 'pending' ? 'Concluindo o pareamento' : 'Pareado',
      live, liveText,
      lastText: last ? `último uso ${last}` : 'nunca usado',
      pairedText: `pareado ${ago(d.createdAt, now) ?? ''} pelo ${d.access === 'qr' ? 'QR' : 'código'}`.replace('  ', ' '),
      scopes: scopeRows(d.scopes),
      can: { end: live, revoke: true, scopes: d.scopes !== undefined },
    }
  }).sort((a, b) => Number(b.live) - Number(a.live) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.id < b.id ? -1 : 1))
  const n = liveCount(s)
  const headText = !s.on ? 'Desligada: nenhum aparelho alcança este tether'
    : icon.kind === 'trouble' ? (s.portal.state === 'refused' ? `Ligada, mas recusada: ${s.portal.reason ?? 'o portal não sobe'}` : 'Ligada, mas sem conexão agora')
      : `Ligada${s.relay ? ` pelo relay ${s.relay}` : ''} · ${n === 0 ? 'nenhum aparelho conectado' : plural(n, 'aparelho conectado', 'aparelhos conectados')}`
  const pairWhy = !s.on ? 'Ligue a remota para parear' : icon.kind === 'trouble' ? 'Sem conexão com o relay agora' : undefined
  return {
    on: s.on, headText, headIntent: !s.on ? 'off' : icon.kind === 'trouble' ? (icon.state === 'error' ? 'bad' : 'warn') : 'ok',
    ...(s.fingerprint ? { fingerprint: s.fingerprint } : {}),
    rows, revoked: s.devices.length - kept.length,
    can: { on: !s.on, off: s.on, pair: pairWhy === undefined },
    ...(pairWhy ? { pairWhy } : {}),
    ...(rows.length === 0 ? { empty: 'Nenhum aparelho pareado.' } : {}),
  }
}

/** The six digits typed so far: digits only (spaces and hyphens dropped), at most six. */
export function sasDigits(raw: string): { digits: string; complete: boolean } {
  const digits = raw.replace(/\D/g, '').slice(0, 6)
  return { digits, complete: digits.length === 6 }
}

/** "1:45": minutes and seconds left, never below zero. */
export function clockWords(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const BURN_WORDS: Readonly<Record<string, string>> = {
  'expired': 'O código venceu: passaram os 2 minutos sem o aparelho chegar.',
  'collision': 'Dois aparelhos tentaram ao mesmo tempo: o código foi anulado por segurança.',
  'reveal-mismatch': 'O aparelho não provou quem é: o código foi anulado.',
  'key-reuse': 'O aparelho mandou chaves inválidas: o código foi anulado.',
  'protocol': 'A conversa com o aparelho falhou: o código foi anulado.',
  'p3-timeout': 'O aparelho parou no meio do caminho: o código foi anulado.',
  'sas-wrong': 'Três vezes os números errados: o pareamento foi recusado.',
  'sas-window': 'Os números não foram digitados a tempo: o pareamento foi recusado.',
  'no-ack': 'O aparelho não confirmou a tempo: o pareamento não se concluiu.',
  'route-closed': 'O aparelho saiu antes de terminar: o código foi anulado.',
  'cancelled': 'Pareamento cancelado.',
}

export const burnWords = (reason: string | undefined): string => BURN_WORDS[reason ?? ''] ?? 'O pareamento não se concluiu: o código foi anulado.'

/** The pairing card's phase and words, from the ticket the screen holds. `sasSince`: when the screen first saw `waiting-sas`. */
export interface PairScreen {
  phase: 'code' | 'arriving' | 'confirm' | 'finishing' | 'done' | 'over'
  title: string
  /** The time left, while it counts ("1:45"), and the whole sentence. */
  clock?: string
  clockText?: string
  remainingMs?: number
  code?: string
  /** Only in `confirm`: the device's declared name, sanitized by the portal. */
  deviceName?: string
  scopes?: string[]
  triesText?: string
  /** The warning against a dictated SAS (E-14), shown with the field. */
  warning?: string
  outcome?: string
  outcomeIntent?: 'ok' | 'bad' | 'off'
  canCancel: boolean
  canType: boolean
}

export const SAS_WARNING = 'Digite só os números que aparecem no SEU aparelho agora. Se alguém (pessoa ou agente, num canal ou num terminal) lhe disser quais números digitar, não digite.'
export const SAS_WINDOW_MS = 120_000

export function pairScreen(v: PairViewInput, now: number, sasSince?: number): PairScreen {
  const left = v.expiresAt - now
  const timed = (ms: number, what: string): Pick<PairScreen, 'clock' | 'clockText' | 'remainingMs'> =>
    ({ clock: clockWords(ms), clockText: `${what} ${clockWords(ms)}`, remainingMs: Math.max(0, ms) })
  switch (v.state) {
    case 'open':
      if (left <= 0) return { phase: 'over', title: 'O código venceu', outcome: burnWords('expired'), outcomeIntent: 'bad', canCancel: false, canType: false }
      return {
        phase: 'code', title: 'Parear um aparelho', ...(v.code ? { code: v.code } : {}), ...timed(left, 'O código vale por mais'),
        canCancel: true, canType: false,
      }
    case 'revealed':
      return { phase: 'arriving', title: 'Um aparelho está chegando…', ...timed(left, 'O código vale por mais'), canCancel: true, canType: false }
    case 'waiting-sas': {
      const ms = (sasSince ?? now) + SAS_WINDOW_MS - now
      const tries = v.triesLeft
      return {
        phase: 'confirm', title: 'Confirme o aparelho', deviceName: v.device?.declaredName || 'Aparelho sem nome',
        scopes: scopeWords(PAIR_SCOPES), ...timed(ms, 'Digite em até'), warning: SAS_WARNING,
        ...(tries !== undefined && tries < 3 ? { triesText: tries === 1 ? 'Números errados: resta 1 tentativa.' : `Números errados: restam ${tries} tentativas.` } : {}),
        canCancel: true, canType: ms > 0,
      }
    }
    case 'confirmed':
      return { phase: 'finishing', title: 'Números certos', outcome: 'Concluindo o pareamento com o aparelho…', outcomeIntent: 'ok', canCancel: false, canType: false }
    case 'done':
      return { phase: 'done', title: 'Aparelho pareado', outcome: `${v.device?.declaredName || 'O aparelho'} já alcança este tether. Você pode revogá-lo a qualquer momento.`, outcomeIntent: 'ok', canCancel: false, canType: false }
    case 'burned':
      return { phase: 'over', title: v.burnReason === 'cancelled' ? 'Pareamento cancelado' : 'Pareamento recusado', outcome: burnWords(v.burnReason), outcomeIntent: v.burnReason === 'cancelled' ? 'off' : 'bad', canCancel: false, canType: false }
  }
}

/** The pairing link the QR carries: the PWA's address with the fragment, or the fragment alone while no address is known. */
export function qrPayload(qr: string, webUrl?: string): string {
  if (!webUrl) return qr
  return `${webUrl.replace(/#.*$/, '').replace(/\/?$/, '/')}${qr}`
}

/** "123 456 789 012 345" in three-digit groups (the portal already spaces it; a raw one is grouped here). */
export function codeGroups(code: string): string[] {
  const d = code.replace(/\D/g, '')
  const out: string[] = []
  for (let i = 0; i < d.length; i += 3) out.push(d.slice(i, i + 3))
  return out
}

/** The confirmation of a destructive act, in the house's words: the sentence, the button and what it does. */
export function confirmOf(act: 'off' | 'revoke' | 'end', name?: string): { sentence: string; go: string; hint: string } {
  switch (act) {
    case 'off': return { sentence: 'Desligar a remota? Todos os aparelhos perdem a conexão agora; os pareamentos continuam.', go: 'Desligar a remota', hint: 'Derruba todas as sessões e para o portal' }
    case 'revoke': return { sentence: `Revogar ${name ?? 'este aparelho'}? Ele perde a conexão agora e não volta mais; para usá-lo de novo, pareie outra vez.`, go: 'Revogar aparelho', hint: 'Derruba as sessões dele e recusa as próximas' }
    case 'end': return { sentence: `Encerrar a sessão de ${name ?? 'este aparelho'}? Ele cai agora e pode se conectar de novo.`, go: 'Encerrar sessão', hint: 'Derruba a conexão sem revogar o aparelho' }
  }
}

/**
 * The address of the phone's app the QR carries (B-8's rule for the relay, for pages): `https://`, or `http://` only for
 * `localhost`; no user nor password; no fragment (the QR's `#pair=` goes there).
 */
export function webUrlAllowed(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 512) return false
  let u: URL
  try { u = new URL(url) } catch { return false }
  if (u.username !== '' || u.password !== '' || u.hash !== '') return false
  return u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === 'localhost')
}

/** The line above the code: with the app's address the QR opens it; without it, the code has to be typed. */
export function qrStepWords(webUrl: string | undefined): string {
  return webUrl
    ? 'No aparelho, aponte a câmera para o QR (ele abre o tether remoto), ou abra o tether remoto e digite o código:'
    : 'Este tether ainda não sabe o endereço do app do celular, então o QR não abre o app sozinho. No aparelho, abra o tether remoto e digite o código:'
}

// ---- the relay: off, the Keep's, or the person's own (RR8) ---------------------------------------------------------------

/** `off`: the remote is off (the default of whoever never chose). `keep`: the Keep's relay. `own`: a relay of the person's. */
export type RelayMode = 'off' | 'keep' | 'own'
export type RelayChoice = Exclude<RelayMode, 'off'>
export const RELAY_MODES: readonly RelayMode[] = ['off', 'keep', 'own']

/**
 * THE KEEP'S RELAY: the one place its addresses live, published and up. Changing them here changes them everywhere
 * (daemon, screen, CLI). `available: false` withdraws it: the daemon refuses to switch on through it (nothing accepted, no
 * device revoked) and the screen stops offering it.
 */
export const KEEP_RELAY = {
  available: true as boolean,
  relayUrl: 'wss://relay.tether.keepcoding.app/v1/house',
  webUrl: 'https://app.tether.keepcoding.app/',
} as const

/** The terms of the Keep's relay. A text that changes gets a higher version: whoever accepted an older one is asked again. */
export const KEEP_TERMS = {
  version: 1,
  text: 'O relay não lê o que passa por ele: tudo vai cifrado de ponta a ponta. Ele vê o seu endereço IP, os horários e os tamanhos das mensagens. Quem publica o app web que você abre no aparelho faz parte da confiança.',
} as const

/** The short sentence of an own relay: no terms to accept, the trust is in whoever hosts it. */
export const OWN_TRUST = 'O relay é seu: a confiança fica com quem hospeda o relay e o app web que você abre no aparelho.'

/** The Keep's relay while it is withdrawn (`available: false`): the daemon's refusal and the screen's sentence under the option. */
export const KEEP_UNAVAILABLE = 'O relay da Keep ainda não está disponível.'
export const KEEP_UNAVAILABLE_SHORT = 'Ainda não disponível.'
/** The remote was on the Keep's relay and the Keep took it down: the portal does not start, and the status says why. */
export const KEEP_DOWN = 'O relay da Keep está indisponível: a remota não liga por ele. Escolha o seu relay ou espere ele voltar.'

/** Said before switching relays with paired devices: their admission tickets are bound to the relay's host (`aud`). */
export const RELAY_CHANGE_WARNING = 'Ao trocar de relay, os aparelhos pareados deixam de entrar. Você vai parear cada um de novo.'

export interface RelayAccept { version: number; at: string }

export interface RemoteConfig {
  v: 2
  mode: RelayMode
  /**
   * The relay the remote was last on with: the paired devices' admission tickets carry its host (`aud`), and switching on
   * again without a choice goes back to it. Kept while off.
   */
  last?: RelayChoice
  /** The person's own relay and the address of the phone's app that goes with it: kept while off or on the Keep's. */
  relayUrl?: string
  webUrl?: string
  /** The Keep's terms as accepted: which version, and when. */
  accepted?: RelayAccept
  houseName: string
  /** A key of the authenticator code was confirmed here once: without its file, the key is gone, not never made. */
  hadCode?: true
}

const isChoice = (v: unknown): v is RelayChoice => v === 'keep' || v === 'own'

function acceptOf(v: unknown): RelayAccept | undefined {
  const a = v as Partial<RelayAccept> | undefined
  if (!a || typeof a !== 'object' || !Number.isInteger(a.version) || a.version! < 1 || typeof a.at !== 'string' || Number.isNaN(Date.parse(a.at))) return undefined
  return { version: a.version!, at: new Date(Date.parse(a.at)).toISOString() }
}

/**
 * The config file, of either shape. v1 (`on` + `relayUrl`) migrates without losing anything: `on:false` is `off` (its relay
 * kept as `last`), `on:true` with a relay is `own` with that relay and NO acceptance (the relay was the person's). A v2 file
 * that does not hold together falls back to `off`: `keep` without an acceptance, `own` without a relay.
 */
export function parseConfig(text: string | undefined): RemoteConfig {
  const base: RemoteConfig = { v: 2, mode: 'off', houseName: 'tether' }
  if (text === undefined) return base
  let c: Record<string, unknown>
  try { c = JSON.parse(text) as Record<string, unknown> } catch { return base }
  if (!c || typeof c !== 'object') return base
  const houseName = typeof c.houseName === 'string' && c.houseName.trim() ? c.houseName.slice(0, 64) : 'tether'
  const relayUrl = typeof c.relayUrl === 'string' ? c.relayUrl : undefined
  const webUrl = webUrlAllowed(c.webUrl) ? c.webUrl : undefined
  const own = { ...(relayUrl !== undefined ? { relayUrl } : {}), ...(webUrl !== undefined ? { webUrl } : {}), ...(c.hadCode === true ? { hadCode: true as const } : {}) }
  if (c.mode === undefined) {
    const mode: RelayMode = c.on === true && relayUrl !== undefined ? 'own' : 'off'
    return { v: 2, mode, ...(relayUrl !== undefined ? { last: 'own' as const } : {}), ...own, houseName }
  }
  const accepted = acceptOf(c.accepted)
  let mode: RelayMode = (RELAY_MODES as readonly unknown[]).includes(c.mode) ? c.mode as RelayMode : 'off'
  if ((mode === 'keep' && !accepted) || (mode === 'own' && relayUrl === undefined)) mode = 'off'
  let last = mode !== 'off' ? mode : isChoice(c.last) ? c.last : undefined
  if (last === 'own' && relayUrl === undefined) last = undefined
  return { v: 2, mode, ...(last ? { last } : {}), ...own, ...(accepted ? { accepted } : {}), houseName }
}

/** The relay and phone app of a choice; `own` without a relay configured has none. */
export function relayOf(c: RemoteConfig, choice: RelayChoice): { relayUrl: string; webUrl?: string } | undefined {
  if (choice === 'keep') return { relayUrl: KEEP_RELAY.relayUrl, webUrl: KEEP_RELAY.webUrl }
  return c.relayUrl === undefined ? undefined : { relayUrl: c.relayUrl, ...(c.webUrl !== undefined ? { webUrl: c.webUrl } : {}) }
}

/**
 * The relay the portal serves now; none while off, and none on the Keep's while it is not available (a Keep that withdraws
 * its relay switches off every house on it, and a config written by hand cannot switch it on). `keepAvailable`: default
 * KEEP_RELAY.available; a test passes `true` to walk its path.
 */
export function servedRelay(c: RemoteConfig, keepAvailable: boolean = KEEP_RELAY.available): { relayUrl: string; webUrl?: string } | undefined {
  if (c.mode === 'off' || (c.mode === 'keep' && !keepAvailable)) return undefined
  return relayOf(c, c.mode)
}

/** The relay the paired devices were admitted for (the one served now, or the last one while off). */
export function pairedRelay(c: RemoteConfig): { relayUrl: string; webUrl?: string } | undefined {
  return c.last === undefined ? undefined : relayOf(c, c.last)
}

/** The `aud` of a relay URL, as the portal derives it (src/remoted/relay.ts audOf): its host, lowercase, with the port. */
export function relayAud(url: string | undefined): string | undefined {
  if (url === undefined) return undefined
  try { return new URL(url).host.toLowerCase() || undefined } catch { return undefined }
}

/** Whether the Keep's terms accepted are the current text (`version`: the text in force). */
export function acceptCurrent(accepted: RelayAccept | undefined, version: number = KEEP_TERMS.version): boolean {
  return (accepted?.version ?? 0) >= version
}

/** Going on with `next` leaves the paired devices out: their tickets name another relay's host. */
export function relayChangeVoids(c: RemoteConfig, next: string): boolean {
  const p = pairedRelay(c)
  return p !== undefined && relayAud(p.relayUrl) !== relayAud(next)
}

/** What the person has chosen on the screen, not sent yet. */
export interface RelayDraft { choice: RelayMode; relayUrl: string; webUrl: string }

/** The relay section of the screen, from the status and the draft. */
export interface RelayPanel {
  /** The mode in force now. */
  current: RelayMode
  /** `disabled` with `why`: the option cannot be picked now (the Keep's relay while it is withdrawn). */
  options: readonly { id: RelayMode; label: string; hint: string; disabled?: boolean; why?: string }[]
  /**
   * What going ahead does: nothing; switch off (asks first); switch on with the choice; accept the Keep's terms and switch on;
   * accept them again while already on the Keep's relay (it stays on meanwhile).
   */
  action: 'none' | 'off' | 'on' | 'accept-on' | 'accept'
  goLabel?: string
  goHint?: string
  /** The Keep's terms, when acceptance is asked. */
  terms?: string
  /** The own relay's trust sentence. */
  trust?: string
  /** On the Keep's relay with an older text accepted. */
  notice?: string
  /** Going ahead leaves the paired devices out: asked before. */
  warn?: string
  /** The draft cannot go: why (and the go button is off). */
  error?: string
  /** The own relay now, by host, for the field's placeholder. */
  ownRelay?: string
  /** What `remote.on` gets, when the action switches on or accepts. */
  args?: Record<string, unknown>
}

export const RELAY_OPTIONS: RelayPanel['options'] = [
  { id: 'off', label: 'Desligada', hint: 'Nenhum aparelho alcança este tether' },
  { id: 'keep', label: 'Relay da Keep', hint: 'O relay que a Keep mantém: você não precisa hospedar nada' },
  { id: 'own', label: 'Relay próprio', hint: 'Um relay seu, com o endereço dele e o do app do celular' },
]

/** The mode the status says (a daemon of before says only `on`: its relay was the person's). */
export function modeOf(s: RemoteStatusInput | undefined): RelayMode {
  if (!s) return 'off'
  return s.mode ?? (s.on ? 'own' : 'off')
}

/** The draft a fresh screen starts from: the mode in force (or, while off, nothing picked but off) and the own fields. */
export function relayDraft(s: RemoteStatusInput | undefined): RelayDraft {
  return { choice: modeOf(s), relayUrl: '', webUrl: s?.own?.webUrl ?? '' }
}

/** `keepAvailable`: whether the Keep's relay is up (KEEP_RELAY.available; a test passes `true` to see its path). */
export function relayPanel(s: RemoteStatusInput | undefined, d: RelayDraft, keepAvailable: boolean = KEEP_RELAY.available): RelayPanel {
  const current = modeOf(s)
  const paired = (s?.devices ?? []).filter(x => x.state !== 'revoked').length
  const ownRelay = s?.own?.relay
  // Already on the Keep's relay (a file of a build where it was up), the option stays: the person can still see and leave it.
  const keepOff = !keepAvailable && current !== 'keep'
  const options = keepOff ? RELAY_OPTIONS.map(o => o.id === 'keep' ? { ...o, disabled: true, why: KEEP_UNAVAILABLE_SHORT } : o) : RELAY_OPTIONS
  const base = { current, options, ...(ownRelay ? { ownRelay } : {}) }
  if (d.choice === 'keep' && !keepAvailable) return { ...base, action: 'none' }
  const voids = (next: string | undefined): string | undefined =>
    paired > 0 && s?.relay !== undefined && next !== undefined && next !== s.relay ? RELAY_CHANGE_WARNING : undefined
  if (d.choice === 'off') {
    return current === 'off' ? { ...base, action: 'none' } : { ...base, action: 'off', goLabel: 'Desligar a remota', goHint: 'Derruba todos os aparelhos agora; os pareamentos continuam' }
  }
  if (d.choice === 'keep') {
    // The daemon says the text in force; this screen's copy is the same build's.
    const terms = s?.keepTerms ?? KEEP_TERMS
    const stale = !acceptCurrent(s?.accepted, terms.version)
    const accept = stale ? { accept: terms.version } : {}
    if (current === 'keep') {
      if (!stale) return { ...base, action: 'none' }
      return {
        ...base, action: 'accept', goLabel: 'Aceitar', goHint: 'Grava que você leu e aceitou este texto', terms: terms.text,
        notice: 'O texto do relay da Keep mudou. Leia e aceite de novo: enquanto isso, a remota segue ligada.', args: { relay: 'keep', ...accept },
      }
    }
    const warn = voids(relayAud(KEEP_RELAY.relayUrl))
    return {
      ...base, action: stale ? 'accept-on' : 'on', goLabel: stale ? 'Aceitar e ligar' : 'Ligar',
      goHint: stale ? 'Grava que você aceitou este texto e liga a remota pelo relay da Keep' : 'Liga a remota pelo relay da Keep',
      ...(stale ? { terms: terms.text } : {}), ...(warn ? { warn } : {}), args: { relay: 'keep', ...accept, ...(warn ? { confirmRelayChange: true } : {}) },
    }
  }
  const typed = d.relayUrl.trim()
  const web = d.webUrl.trim()
  const own = { ...base, trust: OWN_TRUST }
  if (typed === '' && !ownRelay) return { ...own, action: 'on', goLabel: 'Ligar', error: 'Digite o endereço do relay (wss://…).' }
  if (typed !== '' && !relayUrlAllowed(typed)) return { ...own, action: 'on', goLabel: 'Ligar', error: 'Endereço do relay inválido: wss://, ou ws:// só para localhost, sem usuário nem senha.' }
  if (web !== '' && !webUrlAllowed(web)) return { ...own, action: 'on', goLabel: 'Ligar', error: 'Endereço do app do celular inválido: https://, ou http:// só para localhost, sem usuário, senha nem #.' }
  const same = current === 'own' && typed === '' && web === (s?.own?.webUrl ?? '')
  if (same) return { ...own, action: 'none' }
  const warn = voids(typed !== '' ? relayAud(typed) : ownRelay)
  return {
    ...own, action: 'on', goLabel: current === 'own' ? 'Salvar' : 'Ligar', goHint: current === 'own' ? 'Passa a usar estes endereços' : 'Liga a remota pelo seu relay',
    ...(warn ? { warn } : {}), args: { relay: 'own', ...(typed !== '' ? { relayUrl: typed } : {}), webUrl: web, ...(warn ? { confirmRelayChange: true } : {}) },
  }
}
