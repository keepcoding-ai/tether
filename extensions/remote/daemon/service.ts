// The daemon half of the `remote` extension: the only writer of <home>/remote/ (house keys by role, the registry of devices
// with its states pending / active / revoked, a minimal append-only audit with a ceiling, the config), the person-facing
// requests on the pipe with the origin rules of E-7, and the portal it starts and stops by PID. The audit (audit.ts) gets
// a line for every act: its own and the portal's notes.
//
// What travels where: the pipe carries only the requests below and their replies, which go to the connection that asked
// and never in a transmission (no ext-event, no object). The pairing code (R and S), the typed SAS and the ticket's state
// go between this extension and the portal on the portal's private IPC channel. The SAS the house expects lives only in
// the portal's memory; nothing here ever sees it.
import { join } from 'node:path'
import { userInfo } from 'node:os'
import { remoteBenchOn } from '../../../src/core/paths.ts'
import { requirePrivate } from '../../../src/core/private-file.ts'
import { setPortalCredential } from '../../../src/daemon/handshake.ts'
import { servedPipeOf } from '../../../src/daemon/pipe-key.ts'
import { pipePath } from '../../../src/daemon/protocol.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { DaemonIo, ExtRequestContext } from '../../../src/daemon/ext-api.ts'
import type { Executor } from '../../../src/exec/executor.ts'
import { relayUrlAllowed } from '../../../src/remote/index.ts'
import { DEFAULT_SCOPES } from '../../../src/remoted/house.ts'
import { KEY_FILES } from '../../../src/remoted/keyfiles.ts'
import { LIMITS } from '../../../src/remoted/limits.ts'
import {
  PORTAL_EXIT, webRelyingParty, type FromPortal, type LiveDevice, type PairBegun, type PairView, type PortalAsk, type PortalNote, type PortalStatus,
  type SessionEnded, revokedTickets, useTicket,
} from '../../../src/remoted/ipc.ts'
import {
  acceptCurrent, chosenScopes, codeOnly, denyList, deviceView, DEVICES_MAX, digitsOk, findDevice, isCredential, isPushSub, KEEP_DOWN, KEEP_RELAY, KEEP_TERMS, KEEP_UNAVAILABLE, migrateScopes, ORIGIN, originAllowed,
  PAIR_ID_RE, pairedRelay, parseConfig, parseRegistry, pruneRegistry, relayAud, relayChangeVoids, relayOf, RELAY_CHANGE_WARNING, renewDevice, sanitizeLive, scopeBits,
  SCOPE_MIGRATION_IDS, servedRelay, serializeRegistry, toPortalDevice, webUrlAllowed, withScopes, type DeviceEntry, type RelayChoice, type RemoteConfig, type RemoteRequest,
} from '../rules.ts'
import { makeNotice } from '../../../src/remoted/notice.ts'
import type { RemoteCatalogEntry } from '../../../app/shared/remote-catalog.ts'
import { AuditLog } from './audit.ts'
import { ensureKeys, rotateTicketKey, type KeyTexts } from './keys.ts'
import { CodeStore } from './codes.ts'
import { chosenWays, defaultWays, waysOf } from '../../../src/remote/ways.ts'
import { TOTP_FILE } from '../../../src/remoted/keyfiles.ts'
import { newPortalCredential, spawnPortal, type PortalChild, type SpawnPortal } from './portal.ts'

/** The requests that only read: every other one of the pipe changes state or is a gesture, so it leaves a line even when refused. */
export const READ_REQUESTS: ReadonlySet<RemoteRequest> = new Set<RemoteRequest>(['remote.status', 'device.list', 'pair.state'])
const CMD_TIMEOUT_MS = 15_000
const PENDING_CMDS_MAX = 8
/** 32 devices with their tickets and used key ids fit many times over. */
const REGISTRY_BYTES_MAX = 4 << 20
const RESPAWN_FIRST_MS = 2_000
const RESPAWN_MAX_MS = 5 * 60_000
/** The native notice of a K_T change for a full deny list (fio-spec 6.1 E-6): what happened, and what the person does. */
export const DENY_FULL_NOTICE = 'A lista de bloqueio deste computador no relay encheu, e por segurança todos os aparelhos foram revogados. Os aparelhos pareados precisam parear de novo.'

export interface RemoteDeps {
  home: string
  io: DaemonIo
  log(msg: string): void
  env: NodeJS.ProcessEnv
  executor: Pick<Executor, 'run'>
  spawn?: SpawnPortal
  now?: () => number
  /** The Keep's terms in force (default KEEP_TERMS; a test passes a newer text). */
  keepTerms?: { version: number; text: string }
  /** Whether the Keep's relay is up (default KEEP_RELAY.available; a unit test passes `true` to walk its path). */
  keepAvailable?: boolean
  /** The machine's native notice (default src/remoted/notice.ts makeNotice, the portal's own; a test passes a recorder). */
  notice?: (text: string) => void
  /** What reaches the remote app (TetherDaemon `extensions.remoteCatalog`), handed to the portal at start. Absent: none. */
  catalog?: () => readonly RemoteCatalogEntry[]
}

type PortalState = { kind: 'off' } | { kind: 'starting' } | { kind: 'up' } | { kind: 'refused'; reason: string } | { kind: 'down'; reason: string }

export class RemoteService {
  readonly #d: RemoteDeps
  readonly #dir: string
  readonly #auditLog: AuditLog
  #devices: DeviceEntry[] = []
  #config: RemoteConfig = { v: 2, mode: 'off', houseName: 'tether' }
  #loaded: Promise<void> | undefined
  /** Why devices.json or config.json was refused: nothing is served or written over them until a later load takes them. */
  #untrusted: string | undefined
  #portal: PortalChild | undefined
  #portalState: PortalState = { kind: 'off' }
  #link: 'up' | 'down' = 'down'
  #sessions = 0
  /** The devices live now, as the portal's last note said (the status asks the portal itself when it is up). */
  #live: LiveDevice[] = []
  #cmdSeq = 0
  readonly #cmds = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  /** pairId → the connection that began it: only that connection sees or drives the ticket (E-7 (c)). */
  readonly #pairOwner = new Map<string, number>()
  #respawnMs = RESPAWN_FIRST_MS
  #respawnTimer: NodeJS.Timeout | undefined
  #stopping = false
  #chain: Promise<unknown> = Promise.resolve()
  /** `webUrl` changed while no portal was up: the next init says so (ToPortal `webChanged`). */
  #webChanged = false
  /** When K_T was last changed for a full deny list (LIMITS.ticketRotateEveryS): in memory, so a tetherd restart opens the window. */
  #ticketRotatedMs: number | undefined
  readonly #notice: (text: string) => void
  readonly #codes: CodeStore

  constructor(deps: RemoteDeps) {
    this.#d = deps
    this.#dir = join(deps.home, 'remote')
    this.#notice = deps.notice ?? makeNotice(remoteBenchOn(deps.env, deps.home) ? deps.env : {}, deps.log)
    this.#codes = new CodeStore({
      read: () => this.#read(TOTP_FILE), now: () => this.#now, log: deps.log,
      write: async (text) => { await this.#privateFolder(); await this.#write(TOTP_FILE, text) },
      changed: (on) => this.#portal?.send({ t: 'code-key', on }),
      known: (id) => this.#devices.some((d) => d.deviceId === id && d.state !== 'revoked'),
    })
    this.#auditLog = new AuditLog({
      dir: this.#dir, io: deps.io, now: () => this.#now, log: deps.log,
      ensureDir: async () => { if (!(await deps.io.exists(this.#dir))) await deps.executor.run('ensurePrivateDir', [this.#dir]) },
    })
  }

  get #now(): number { return (this.#d.now ?? Date.now)() }

  /** A device for the screen: `biometrics` only for a credential that serves under the current address of the phone's app. */
  #view(d: DeviceEntry): ReturnType<typeof deviceView> { return deviceView(d, webRelyingParty(this.#webUrl)) }
  /** The phone app's address in force: the served relay's, or the last one's while off. */
  get #webUrl(): string | undefined { return (this.#served(this.#config) ?? pairedRelay(this.#config))?.webUrl }
  get #on(): boolean { return this.#config.mode !== 'off' }
  get #keepAvailable(): boolean { return this.#d.keepAvailable ?? KEEP_RELAY.available }
  #served(c: RemoteConfig): ReturnType<typeof servedRelay> { return servedRelay(c, this.#keepAvailable) }
  get #terms(): { version: number; text: string } { return this.#d.keepTerms ?? KEEP_TERMS }
  get #bench(): boolean { return remoteBenchOn(this.#d.env, this.#d.home) }

  /** One writer at a time: every change of the registry, the config or the keys runs in this chain. */
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(fn, fn)
    this.#chain = run.catch(() => undefined)
    return run
  }

  #load(): Promise<void> {
    this.#loaded ??= (async () => {
      let config: string | undefined
      let registry: string | undefined
      try {
        config = await this.#read('config.json')
        registry = await this.#read('devices.json')
      } catch (e) {
        const why = (e as Error).message
        if (this.#untrusted !== why) this.#d.log(`remote: ${why}`)
        this.#untrusted = why
        this.#portalState = { kind: 'refused', reason: why }
        this.#loaded = undefined // the next request looks again: the person may have put the file right
        return
      }
      const recovered = this.#untrusted !== undefined
      this.#untrusted = undefined
      if (recovered) this.#portalState = { kind: 'off' }
      this.#config = parseConfig(config)
      await this.#codes.load(this.#config.hadCode)
      await this.#markCode()
      const reg = parseRegistry(registry)
      if (reg.dropped) this.#d.log(`remote: ${reg.dropped} unreadable entr${reg.dropped === 1 ? 'y' : 'ies'} of devices.json ignored`)
      // Scope families added after a device was paired (rules.ts SCOPE_MIGRATIONS): once per device, written at once, so the
      // portal's init carries the migrated scopes and a scope the person switches off later is never switched on again.
      const mig = migrateScopes(pruneRegistry(reg.devices, Math.floor(this.#now / 1000)))
      this.#devices = mig.devices
      if (mig.migrated) {
        await this.#saveRegistry().then(
          () => this.#d.log(`remote: scopes of ${mig.migrated} device${mig.migrated === 1 ? '' : 's'} migrated`),
          (e: Error) => this.#d.log(`remote: migrated scopes not written (${e.message})`))
      }
      if (recovered && this.#on) void this.#serial(() => this.#startPortal()).catch((e: Error) => this.#d.log(`remote: not started (${e.message})`))
    })()
    return this.#loaded
  }

  // ---- the folder -------------------------------------------------------------------------------------------------

  /**
   * <home>/remote/ private to the user before anything is written (M-7). A folder that does not exist yet is created
   * private; one that exists and is open is refused, not fixed: whoever could write there may have planted a device.
   */
  async #privateFolder(): Promise<void> {
    this.#trusted()
    if (!(await this.#d.io.exists(this.#dir))) {
      await this.#d.executor.run('ensurePrivateDir', [this.#dir])
    }
    if (!(await this.#d.executor.run('isPrivateFolder', [this.#dir]).catch(() => false))) {
      throw new DoorError('bad-request', `a pasta ${this.#dir} está aberta a outras contas da máquina: a remota não liga. Restrinja a pasta ao seu usuário ou apague-a para parear de novo`)
    }
  }

  /** Throws while the registry or the config on disk is refused: this process knows neither, so it must not act on them. */
  #trusted(): void {
    if (this.#untrusted !== undefined) throw new DoorError('bad-request', this.#untrusted)
  }

  /**
   * A file of the folder that holds a key or decides whom the house trusts, only while the file itself is the user's and closed
   * to others: a refusal throws with what to do, and never counts as missing (a missing house.key is a new identity, which
   * unpairs every device). Files of the previous versions pass on Windows, where they carry the private folder's entries;
   * elsewhere they were born readable by all inside the 0700 folder that guarded them, so while it does they are restricted first.
   */
  async #read(name: string): Promise<string | undefined> {
    const path = join(this.#dir, name)
    const { executor } = this.#d
    if (process.platform !== 'win32' && await executor.run('isPrivateFolder', [this.#dir]).catch(() => false)) {
      await executor.run('restrictKeyFile', [path]).catch(() => { /* missing or not ours: the read says which */ })
    }
    try { return await requirePrivate(path, { executor, max: REGISTRY_BYTES_MAX }) } catch (e) {
      throw new DoorError('bad-request', `${(e as Error).message}. A remota não usa esse arquivo. Se ele é seu, deixe-o só para o seu usuário; se não, apague a pasta ${this.#dir} e pareie de novo`)
    }
  }

  /** Every file of the folder but the audit is born private: the keys, and the registry and config that say whom to trust. */
  async #write(name: string, text: string): Promise<void> {
    this.#trusted()
    await this.#d.executor.run('writePrivateFile', [join(this.#dir, name), text])
  }

  #saveRegistry(): Promise<void> { return this.#write('devices.json', serializeRegistry(this.#devices)) }
  /** Says in config.json that a key was confirmed here, once: a totp.key deleted by hand must not look like a house without one. */
  async #markCode(): Promise<void> {
    if (this.#config.hadCode || this.#codes.key === 'none') return
    this.#config = { ...this.#config, hadCode: true }
    await this.#saveConfig().catch((e: Error) => this.#d.log(`remote: the mark of the code's key was not written (${e.message})`))
  }

  /** How a notice names a device: what it declared, and when it was paired, since many declare the same. */
  #named(d: DeviceEntry): string { return `“${d.name}” (pareado em ${this.#when(Date.parse(d.createdAt))})` }
  #when(ms: number): string { return new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) }

  #saveConfig(): Promise<void> { return this.#write('config.json', JSON.stringify(this.#config, null, 2) + '\n') }

  /** One line per act, never content (M-10): queued here, written and rotated by AuditLog without holding the loop. */
  #audit(act: string, result: string, deviceId?: string, target?: string): void {
    this.#auditLog.record({ act, result, ...(deviceId ? { device: deviceId } : {}), ...(target ? { target } : {}) })
  }

  // ---- the portal -------------------------------------------------------------------------------------------------

  #pipe(): string {
    return servedPipeOf(this.#d.home) ?? this.#d.env.TETHER_PIPE ?? pipePath(this.#d.home, userInfo().username)
  }

  /** tetherd owns its pipe: the remote comes back on if it was on. */
  async started(): Promise<void> {
    await this.#load()
    // On the Keep's relay with an older text accepted, it stays on: the screen asks for the new acceptance.
    if (this.#on) await this.#serial(() => this.#startPortal()).catch((e: Error) => this.#d.log(`remote: not started (${e.message})`))
  }

  async #startPortal(): Promise<void> {
    if (this.#portal) return
    if (this.#config.mode === 'keep' && !this.#keepAvailable) {
      // On the Keep's relay and the Keep took it down: no portal, and the status says why (the mode stays as the person chose).
      this.#portalState = { kind: 'refused', reason: KEEP_DOWN }
      throw new DoorError('bad-request', KEEP_DOWN)
    }
    const relay = this.#served(this.#config)?.relayUrl
    if (!relay || !relayUrlAllowed(relay)) throw new DoorError('bad-request', 'sem relay válido configurado (wss://, ou ws:// só para localhost)')
    await this.#privateFolder()
    let cur: KeyTexts
    try {
      cur = {
        house: await this.#read(KEY_FILES.house), relay: await this.#read(KEY_FILES.relay),
        ticket: await this.#read(KEY_FILES.ticket), vapid: await this.#read(KEY_FILES.vapid),
      }
    } catch (e) {
      this.#portalState = { kind: 'refused', reason: (e as Error).message }
      throw e
    }
    const keys = await ensureKeys(cur, Math.floor(this.#now / 1000))
    if (keys.house && this.#devices.length > 0) this.#d.log(`remote: ${KEY_FILES.house} ${cur.house === undefined ? 'missing' : 'malformed'}: new identity, the ${this.#devices.length} device(s) of the old one are dropped`)
    if (keys.house) await this.#write(KEY_FILES.house, keys.house)
    if (keys.relay) await this.#write(KEY_FILES.relay, keys.relay)
    if (keys.ticket) await this.#write(KEY_FILES.ticket, keys.ticket)
    if (keys.vapid) await this.#write(KEY_FILES.vapid, keys.vapid)
    if (keys.house) { this.#devices = []; await this.#saveRegistry() } // a new identity: no device of the old one can connect
    else if (keys.vapid && this.#devices.some((d) => d.push)) {
      // A new K_V: every subscription was made for the old one, and the push services refuse it now; the devices subscribe again.
      for (const d of this.#devices) delete d.push
      await this.#saveRegistry()
    }
    const cred = newPortalCredential()
    setPortalCredential(this.#d.home, cred)
    this.#portalState = { kind: 'starting' }
    this.#stopping = false
    const spawn = this.#d.spawn ?? spawnPortal
    let child: PortalChild | undefined
    try {
      child = await spawn({
        home: this.#d.home, pipe: this.#pipe(), node: this.#d.env.TETHER_NODE?.trim() || process.execPath, env: this.#d.env, cred,
        onMessage: (m) => this.#onPortal(child, m),
        onExit: (code) => this.#onExit(child, code),
      })
    } finally { cred.fill(0) }
    this.#portal = child
    this.#d.log(`remote: portal started (pid ${child.pid ?? '?'})`)
  }

  async #stopPortal(): Promise<void> {
    clearTimeout(this.#respawnTimer)
    const p = this.#portal
    this.#stopping = true
    this.#portal = undefined
    setPortalCredential(this.#d.home, undefined)
    for (const [, w] of this.#cmds) { clearTimeout(w.timer); w.reject(new DoorError('bad-request', 'a remota foi desligada')) }
    this.#cmds.clear()
    this.#pairOwner.clear()
    this.#link = 'down'
    this.#sessions = 0
    this.#live = []
    this.#portalState = { kind: 'off' }
    if (p) await p.kill()
  }

  #onExit(child: PortalChild | undefined, code: number | null): void {
    if (child === undefined || this.#portal !== child) return
    this.#portal = undefined
    setPortalCredential(this.#d.home, undefined)
    this.#link = 'down'
    this.#sessions = 0
    this.#live = []
    for (const [, w] of this.#cmds) { clearTimeout(w.timer); w.reject(new DoorError('bad-request', 'o portal saiu')) }
    this.#cmds.clear()
    this.#pairOwner.clear()
    if (this.#stopping) return
    const permanent = code === PORTAL_EXIT.folderOpen || code === PORTAL_EXIT.config || code === PORTAL_EXIT.keys || code === PORTAL_EXIT.badCredential
    if (this.#portalState.kind !== 'refused') this.#portalState = permanent ? { kind: 'refused', reason: `saiu com o código ${code}` } : { kind: 'down', reason: `saiu com o código ${code ?? 'sinal'}` }
    this.#d.log(`remote: portal exited (code ${code ?? 'signal'})`)
    this.#audit('portal.exit', String(code ?? 'signal'))
    if (permanent || !this.#on) return
    const wait = this.#respawnMs
    this.#respawnMs = Math.min(RESPAWN_MAX_MS, this.#respawnMs * 2)
    this.#respawnTimer = setTimeout(() => {
      if (this.#on && !this.#portal) void this.#serial(() => this.#startPortal()).catch((e: Error) => this.#d.log(`remote: respawn failed (${e.message})`))
    }, wait)
    this.#respawnTimer.unref?.()
  }

  #onPortal(child: PortalChild | undefined, m: FromPortal): void {
    if (child === undefined || this.#portal !== child) return
    switch (m.t) {
      case 'want-init': {
        const served = this.#served(this.#config)
        child.send({
          t: 'init', relayUrl: served?.relayUrl ?? '', houseName: this.#config.houseName,
          ...(served?.webUrl ? { webUrl: served.webUrl } : {}), ...(this.#webChanged ? { webChanged: true } : {}),
          devices: this.#devices.map(toPortalDevice), deny: denyList(this.#devices, Math.floor(this.#now / 1000)),
          catalog: [...(this.#d.catalog?.() ?? [])],
          ...(this.#codes.key !== 'none' ? { code: this.#codes.key } : {}),
        })
        this.#webChanged = false
        return
      }
      case 'ready':
        this.#portalState = { kind: 'up' }
        this.#respawnMs = RESPAWN_FIRST_MS
        return
      case 'fatal':
        this.#portalState = { kind: 'refused', reason: m.reason }
        this.#d.log(`remote: the portal refused to serve: ${m.reason}`)
        return
      case 'reply': {
        const w = this.#cmds.get(m.id)
        if (!w) return
        this.#cmds.delete(m.id)
        clearTimeout(w.timer)
        if (m.ok) w.resolve(m.result)
        else w.reject(new DoorError('bad-request', m.error))
        return
      }
      case 'ask': {
        const { id, t: _t, ...a } = m
        void this.#serial(() => this.#answerAsk(a as PortalAsk)).then(
          () => child.send({ t: 'answer', id, ok: true }),
          (e: Error) => child.send({ t: 'answer', id, ok: false, error: e.message }),
        )
        return
      }
      case 'note': {
        const { t: _t, ...n } = m
        void this.#serial(() => this.#onNote(n as PortalNote)).catch((e: Error) => this.#d.log(`remote: note failed (${e.message})`))
      }
    }
  }

  async #answerAsk(a: PortalAsk): Promise<void> {
    const nowIso = new Date(this.#now).toISOString()
    if (a.ask === 'paired') {
      if (this.#devices.some((d) => d.deviceId === a.device.deviceId)) throw new Error('device already in the registry')
      if (this.#devices.filter((d) => d.state !== 'revoked').length >= DEVICES_MAX) throw new Error('too many devices')
      this.#devices.push({
        deviceId: a.device.deviceId, pubD: a.device.pubD, name: a.device.name, access: a.device.access, state: 'pending',
        // A new device already holds every family: every migration counts as applied to it.
        scopes: [...DEFAULT_SCOPES], scopeMigrations: [...SCOPE_MIGRATION_IDS], createdAt: nowIso, maxVerUsed: a.device.ver, tickets: [a.ticket], usedKeyIds: [a.ticket.keyId], denied: [],
        ways: defaultWays(a.device),
      })
      await this.#saveRegistry()
      this.#audit('pair.sas-ok', 'pending', a.device.deviceId)
      return
    }
    const d = this.#devices.find((x) => x.deviceId === a.deviceId)
    if (a.ask === 'credential') {
      // Once per device, never over another one: changing the credential is pairing again (spec 7.4 point 1).
      if (!d || d.state === 'revoked') throw new Error('device not paired')
      if (d.credential) throw new Error('credential already registered')
      // A new credential always says the relying party it was registered with (only rows of before go without).
      if (!isCredential(a.credential) || a.credential.rpId === undefined) throw new Error('credential malformed')
      d.credential = { ...a.credential }
      d.registeredAt = nowIso
      await this.#saveRegistry()
      return
    }
    if (a.ask === 'push-sub') {
      // Only an active device keeps a subscription; the portal checked the endpoint and the keys, this checks the row's shape.
      if (!d || d.state !== 'active') throw new Error('device not active')
      if (!isPushSub(a.sub)) throw new Error('subscription malformed')
      d.push = { endpoint: a.sub.endpoint, p256dh: a.sub.p256dh, auth: a.sub.auth, at: a.sub.at }
      await this.#saveRegistry()
      return
    }
    if (a.ask === 'push-drop') {
      if (d?.push) { delete d.push; await this.#saveRegistry() }
      return
    }
    if (a.ask === 'code-spent' || a.ask === 'code-wrong') {
      if (!d || d.state !== 'active' || !waysOf(d.ways).includes('code')) throw new Error('the code is off for this device')
      if (a.ask === 'code-spent') return this.#codes.spent(a)
      if (await this.#codes.wrong(a)) this.#notice(`Muitos códigos errados do autenticador no aparelho ${this.#named(d)}: ${LIMITS.codeGuessWarn} em 24 horas. Alguém pode estar tentando adivinhar o código por ele. Se não foi você, revogue esse aparelho em Aparelhos.`)
      return
    }
    if (a.ask === 'sign-count') {
      if (!d || d.state === 'revoked' || !d.credential) throw new Error('no credential')
      if (!Number.isInteger(a.signCount) || a.signCount < 0 || a.signCount > 0xffffffff) throw new Error('sign count out of range')
      d.credential = { ...d.credential, signCount: a.signCount }
      await this.#saveRegistry()
      return
    }
    // A revocation is written before anything else happens to the device (spec 6.1), so a renewal after it is refused.
    if (!d || d.state !== 'active') throw new Error('device not active')
    if (a.ask === 'ticket-used') {
      // Asked again it changes nothing, and is still written: the portal denies only after a write that went.
      if (!useTicket(d, a.ticketId, Math.floor(this.#now / 1000))) throw new Error('not a live ticket of the device')
      await this.#saveRegistry()
      return
    }
    renewDevice(d, a.ticket, Math.floor(this.#now / 1000), LIMITS.deniedPerDevice, LIMITS.usedKeyIdsPerDevice)
    await this.#saveRegistry()
  }

  async #onNote(n: PortalNote): Promise<void> {
    const d = 'deviceId' in n && n.deviceId ? this.#devices.find((x) => x.deviceId === n.deviceId) : undefined
    switch (n.note) {
      case 'acked':
        if (d && d.state === 'pending') { d.state = 'active'; d.activatedAt = new Date(this.#now).toISOString(); await this.#saveRegistry() }
        this.#audit('pair.done', d ? 'active' : 'unknown', n.deviceId)
        return
      case 'erase':
        if (d && d.state === 'pending') { this.#devices = this.#devices.filter((x) => x !== d); await this.#saveRegistry() }
        this.#audit('pair.erase', 'ok', n.deviceId)
        return
      case 'seen':
        if (d) { d.lastSeenAt = new Date(this.#now).toISOString(); d.maxVerUsed = Math.max(d.maxVerUsed, n.ver); await this.#saveRegistry() }
        return
      case 'revoke-self':
        if (d) await this.#revoke(d, 'device')
        return
      case 'revoke-device': {
        // The portal checked the proof of the act (spec 6.1, from another device); the asking device must still be paired.
        const target = this.#devices.find((x) => x.deviceId === n.target)
        if (d && d.state !== 'revoked' && target) await this.#revoke(target, `device:${n.deviceId}`)
        return
      }
      case 'deny-full': await this.#denyFull(); return
      case 'link': this.#link = n.state; return
      case 'sessions': this.#sessions = n.count; this.#live = sanitizeLive(n.live); return
      case 'audit': this.#audit(n.act, n.result, n.deviceId, n.target); return
    }
  }

  /** Spec 6.1, in order: (1) write `revoked`; (2)+(3) the portal closes its sessions and denies its tickets, used or not; (4) the portal drops its state. */
  async #revoke(d: DeviceEntry, by: string): Promise<void> {
    if (d.state === 'revoked') return
    d.state = 'revoked'
    d.revokedAt = new Date(this.#now).toISOString()
    // A revoked device is told nothing more: its subscription goes with the same write.
    delete d.push
    await this.#saveRegistry()
    this.#audit('device.revoke', `by:${by}`, d.deviceId)
    await this.#codes.forget(d.deviceId).catch((e: Error) => this.#d.log(`remote: the tries of a revoked device were not cleared (${e.message})`))
    this.#portal?.send({ t: 'revoke', deviceId: d.deviceId, deny: revokedTickets(d) })
  }

  /**
   * The relay's deny list is full by the portal's own count (fio-spec 6.1 E-6). In the registry's chain, at most once per
   * LIMITS.ticketRotateEveryS (a second one inside the window is only audited: no loop of changes):
   *   1. every paired device is revoked (`by:deny-full`), written first as every revocation (spec 6.1);
   *   2. K_T is changed for a new one ALONE in ticket.key: every ticket of the old keys dies at the relay with them;
   *   3. nothing of those tickets is denied any more: the registry's deny list (and the new portal's) is empty;
   *   4. the security line and the person's native notice;
   *   5. the portal starts again: it loads the new key and its link presents only the new certificate in H_AUTH.
   * The new key is made before anything is written, so a house without K_H changes nothing.
   */
  async #denyFull(): Promise<void> {
    const nowMs = this.#now
    if (this.#ticketRotatedMs !== undefined && nowMs - this.#ticketRotatedMs < LIMITS.ticketRotateEveryS * 1000) {
      this.#audit('remote.ticket-rotate', 'held:deny-full')
      return
    }
    const ticket = await rotateTicketKey(await this.#read(KEY_FILES.house), Math.floor(nowMs / 1000))
    this.#ticketRotatedMs = nowMs
    const kept = this.#devices.filter((d) => d.state !== 'revoked')
    for (const d of kept) await this.#revoke(d, 'deny-full')
    await this.#write(KEY_FILES.ticket, ticket)
    for (const d of this.#devices) { d.tickets = []; d.denied = [] }
    await this.#saveRegistry()
    this.#audit('remote.ticket-rotate', 'by:deny-full', undefined, `revoked:${kept.length}`)
    this.#notice(DENY_FULL_NOTICE)
    if (this.#portal) {
      await this.#stopPortal()
      if (this.#on) await this.#startPortal()
    }
  }

  #command(cmd: Record<string, unknown> & { cmd: string }): Promise<unknown> {
    const p = this.#portal
    if (!p || this.#portalState.kind !== 'up') return Promise.reject(new DoorError('bad-request', 'o portal da remota não está no ar'))
    if (this.#cmds.size >= PENDING_CMDS_MAX) return Promise.reject(new DoorError('bad-request', 'pedidos demais em curso'))
    const id = ++this.#cmdSeq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#cmds.delete(id); reject(new DoorError('bad-request', 'o portal não respondeu')) }, CMD_TIMEOUT_MS)
      this.#cmds.set(id, { resolve, reject, timer })
      p.send({ t: 'cmd', id, ...cmd } as never)
    })
  }

  // ---- the pipe's requests ----------------------------------------------------------------------------------------

  /** The handler of one request, after the origin rule. */
  async handle(name: RemoteRequest, args: unknown, ctx: ExtRequestContext): Promise<unknown> {
    try { return await this.#handle(name, args, ctx) } catch (e) {
      // A request that changes state or is a gesture leaves a line when refused too: at the door, for a ticket that is not
      // the connection's, for a bad argument or a portal that is not up. Only the kind of refusal is said, never the argument.
      if (!READ_REQUESTS.has(name)) this.#audit(name, `refused:${e instanceof DoorError ? e.code : 'failed'}`, undefined, ctx.client ?? '?')
      throw e
    }
  }

  async #handle(name: RemoteRequest, args: unknown, ctx: ExtRequestContext): Promise<unknown> {
    // `by`: an agent asked it of the app, by a command. What is the app's alone is the person's, not the agent's.
    if (!originAllowed(name, ctx.client, this.#bench) || (ORIGIN[name] === 'app' && ctx.by)) {
      throw new DoorError('door-denied', `${name} só é aceito do app do tether, pela tela, com a pessoa diante da máquina`)
    }
    await this.#load()
    const a = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>
    switch (name) {
      case 'remote.status': return this.#status(ctx.client === 'app')
      case 'device.list': return { devices: this.#devices.map((d) => this.#view(d)) }
      case 'remote.off':
        return this.#serial(async () => {
          const was = this.#on
          // `last` stays: the paired devices still belong to that relay, and switching on again goes back to it.
          this.#config = { ...this.#config, mode: 'off' }
          if (await this.#d.io.exists(this.#dir)) await this.#saveConfig()
          await this.#stopPortal()
          this.#audit('remote.off', `${was ? 'by' : 'already-off:by'}:${ctx.client ?? '?'}`)
          return { on: false }
        })
      case 'remote.on': return this.#turnOn(a, ctx.client ?? '?')
      case 'device.revoke': {
        const d = findDevice(this.#devices, a.device)
        if (d === 'ambiguous') throw new DoorError('bad-request', 'esse começo de id serve a mais de um aparelho: dê mais dígitos')
        if (!d) throw new DoorError('bad-request', 'nenhum aparelho com esse id')
        await this.#serial(() => this.#revoke(d, ctx.client ?? '?'))
        return { device: this.#view(d) }
      }
      case 'device.scopes': {
        // The whole id (the screen has it): a choice that can raise power never rides on a prefix.
        const d = typeof a.device === 'string' ? this.#devices.find((x) => x.deviceId === a.device) : undefined
        if (!d || d.state === 'revoked') throw new DoorError('bad-request', 'nenhum aparelho pareado com esse id')
        const chosen = chosenScopes(a.scopes)
        if ('refused' in chosen) {
          throw new DoorError('bad-request', chosen.refused === 'unknown' ? 'escopo desconhecido: nada foi mudado' : 'escopos inválidos: mande a lista dos escopos que ficam ligados')
        }
        return this.#serial(async () => {
          // Looked up again inside the chain: a revocation queued before this one wins.
          // Changed in place: other requests hold this row (a revocation found it before its turn) and must see one device.
          const cur = this.#devices.find((x) => x.deviceId === d.deviceId)
          if (!cur || cur.state === 'revoked') throw new DoorError('bad-request', 'nenhum aparelho pareado com esse id')
          const { scopes, scopeMigrations } = withScopes(cur, chosen.scopes)
          cur.scopes = scopes
          cur.scopeMigrations = scopeMigrations
          await this.#saveRegistry()
          // The portal reads a device's scopes on every request: the next one already goes by these.
          this.#portal?.send({ t: 'device', device: toPortalDevice(cur) })
          this.#audit('device.scopes', `by:${ctx.client ?? '?'}`, cur.deviceId, `scopes:${scopeBits(cur.scopes)}`)
          return { device: this.#view(cur) }
        })
      }
      case 'device.ways': {
        // The whole id, as for the scopes: a choice that can raise power never rides on a prefix.
        const ways = chosenWays(a.ways)
        if (!ways) throw new DoorError('bad-request', 'jeito de liberar desconhecido: nada foi mudado')
        return this.#serial(async () => {
          const d = this.#devices.find((x) => x.deviceId === a.device)
          if (!d || d.state === 'revoked') throw new DoorError('bad-request', 'nenhum aparelho pareado com esse id')
          const before = d.ways
          d.ways = ways
          try { await this.#saveRegistry() } catch (e) { d.ways = before; throw e }
          // The portal locks at once what a way taken away had opened.
          this.#portal?.send({ t: 'device', device: toPortalDevice(d) })
          const gained = ways.filter((w) => !waysOf(before).includes(w)).map((w) => (w === 'code' ? 'o código do autenticador' : 'a proteção dele'))
          if (gained.length) this.#notice(`O aparelho ${this.#named(d)} passou a poder liberar a edição com ${gained.join(' e ')}. Se não foi você, revogue-o em Aparelhos.`)
          this.#audit('device.ways', `by:${ctx.client ?? '?'}`, d.deviceId, `ways:${ways.join('.') || 'none'}`)
          return { device: this.#view(d) }
        })
      }
      case 'code.new':
      case 'code.confirm':
      case 'code.remove': {
        if (ctx.conn === undefined) throw new DoorError('bad-request', 'conexão sem número')
        const { conn } = ctx
        return this.#serial(async () => {
          this.#trusted()
          const r = name === 'code.new' ? this.#codes.make(conn, this.#config.houseName)
            : name === 'code.confirm' ? await this.#codes.confirm(conn, a.code) : await this.#codes.remove()
          if ('confirmed' in r && r.confirmed) {
            await this.#markCode()
            this.#notice('Uma chave do código do autenticador passou a valer neste computador. Se não foi você, remova-a em Aparelhos.')
          } else if ('removed' in r && r.removed) this.#notice('A chave do código do autenticador foi removida deste computador. Se não foi você, veja Aparelhos.')
          this.#audit(name, 'confirmed' in r && !r.confirmed ? `refused:${r.why}` : `by:${ctx.client ?? '?'}`)
          return r
        })
      }
      case 'session.end': {
        const d = findDevice(this.#devices, a.device)
        if (d === 'ambiguous') throw new DoorError('bad-request', 'esse começo de id serve a mais de um aparelho: dê mais dígitos')
        if (!d || d.state === 'revoked') throw new DoorError('bad-request', 'nenhum aparelho pareado com esse id')
        // Not revoked, nothing denied: the device may connect again. The line says who ended it.
        const r = await this.#command({ cmd: 'session.end', deviceId: d.deviceId }) as SessionEnded
        this.#audit('session.end', `by:${ctx.client ?? '?'}`, d.deviceId)
        return { device: this.#view(d), ended: r.ended }
      }
      case 'pair.begin': {
        if (ctx.conn === undefined) throw new DoorError('bad-request', 'conexão sem número')
        const r = await this.#command({ cmd: 'pair.begin' }) as PairBegun
        this.#pairOwner.clear() // one ticket at a time: a new one voids the old
        this.#pairOwner.set(r.pairId, ctx.conn)
        this.#audit('pair.begin', `by:${ctx.client ?? '?'}`)
        return r
      }
      case 'pair.sas':
      case 'pair.cancel':
      case 'pair.state': {
        const pairId = a.pairId
        if (typeof pairId !== 'string' || !PAIR_ID_RE.test(pairId)) throw new DoorError('bad-request', 'pairId inválido')
        if (ctx.conn === undefined || this.#pairOwner.get(pairId) !== ctx.conn) throw new DoorError('door-denied', 'esse pareamento é de outra tela')
        if (name === 'pair.sas') {
          if (!digitsOk(a.digits)) throw new DoorError('bad-request', 'digite os 6 números que o aparelho mostra')
          const view = await this.#command({ cmd: 'pair.sas', pairId, digits: a.digits }) as PairView
          this.#audit('pair.sas', 'submitted') // the digits are never in the line
          return view
        }
        const view = await this.#command({ cmd: name, pairId }) as PairView
        if (name === 'pair.cancel') this.#audit('pair.cancel', `by:${ctx.client ?? '?'}`)
        return view
      }
    }
  }

  /**
   * `remote.on`: the relay chosen (`relay`: 'keep' | 'own'; absent, the one in force, or the last one while off; a `relayUrl`
   * alone is `own`, as before RR8), the Keep's terms accepted (`accept`: the version the person read), and the confirmation
   * of a relay change that leaves the paired devices out (`confirmRelayChange`). Answers `{ on: true }`.
   */
  async #turnOn(a: Record<string, unknown>, by: string): Promise<{ on: true }> {
    this.#trusted()
    const bad = (m: string): DoorError => new DoorError('bad-request', m)
    const c = this.#config
    if (a.relay !== undefined && a.relay !== 'keep' && a.relay !== 'own') throw bad('relay desconhecido: escolha o relay da Keep ou o seu')
    const choice: RelayChoice | undefined = a.relay !== undefined ? a.relay as RelayChoice
      : a.relayUrl !== undefined ? 'own' : c.mode !== 'off' ? c.mode : c.last
    if (choice === undefined) throw bad('relay inválido: escolha o relay da Keep ou informe o seu (wss://, ou ws:// só para localhost)')
    let target: { relayUrl: string; webUrl?: string }
    let accept: number | undefined
    if (choice === 'keep') {
      // Before anything else: nothing accepted, no device revoked, the config untouched.
      if (!this.#keepAvailable) throw bad(KEEP_UNAVAILABLE)
      if (a.relayUrl !== undefined || a.webUrl !== undefined) throw bad('o relay da Keep já traz os endereços dele: não se informa relay nem app do celular com ele')
      const terms = this.#terms
      if (a.accept !== undefined) {
        if (a.accept !== terms.version) throw bad('esse não é o texto atual do relay da Keep: leia de novo e aceite')
        accept = terms.version
      } else if (!acceptCurrent(c.accepted, terms.version)) {
        // Whoever is already on stays on (started() does not ask): only switching on asks the text again.
        throw bad(`para ligar pelo relay da Keep, aceite antes o texto dele (versão ${terms.version}): ${terms.text}`)
      }
      target = { relayUrl: KEEP_RELAY.relayUrl, webUrl: KEEP_RELAY.webUrl }
    } else {
      if (a.accept !== undefined) throw bad('o relay próprio não pede aceite: ele é seu')
      const url = a.relayUrl === undefined ? c.relayUrl : a.relayUrl
      if (typeof url !== 'string' || !relayUrlAllowed(url)) throw bad('relay inválido: wss://, ou ws:// só para localhost, sem usuário nem senha na URL')
      // The phone app's address goes with the relay: absent, kept; '' or null, forgotten; else https (http only for localhost).
      const web = a.webUrl === undefined ? c.webUrl : a.webUrl === null || a.webUrl === '' ? undefined : a.webUrl
      if (web !== undefined && !webUrlAllowed(web)) throw bad('endereço do app do celular inválido: https://, ou http:// só para localhost, sem usuário, senha nem # na URL')
      target = { relayUrl: url, ...(web !== undefined ? { webUrl: web } : {}) }
    }
    return this.#serial(async () => {
      const cur = this.#config
      // Looked at inside the chain: a pairing that finished meanwhile counts.
      const kept = this.#devices.filter((d) => d.state !== 'revoked')
      const voids = kept.length > 0 && relayChangeVoids(cur, target.relayUrl)
      if (voids && a.confirmRelayChange !== true) throw bad(`${RELAY_CHANGE_WARNING} Confirme a troca para seguir.`)
      await this.#privateFolder()
      const before = this.#served(cur)
      const oldWeb = (before ?? pairedRelay(cur))?.webUrl
      const web = target.webUrl
      const relayChanged = before?.relayUrl !== target.relayUrl
      if (relayChanged && this.#portal) await this.#stopPortal()
      // A portal already up keeps serving: it only learns the new origin of the PWA (one that is starting reads it in init).
      const tellWeb = this.#portal !== undefined && this.#portalState.kind === 'up' && oldWeb !== web
      if (voids) {
        // The paired devices' admission tickets name the old relay's host: no relay admits them again. They are revoked
        // before the config changes (spec 6.1: the revocation is written first), so none is ever listed as usable.
        for (const d of kept) await this.#revoke(d, 'relay-change')
        this.#audit('remote.relay-change', `revoked:${kept.length}`, undefined, by)
      }
      const { relayUrl: _r, webUrl: _w, ...rest } = cur
      // The own relay is remembered while on the Keep's: going back to it needs no retyping.
      const own = choice === 'own' ? target : relayOf(cur, 'own')
      this.#config = {
        ...rest, mode: choice, last: choice,
        ...(own ? { relayUrl: own.relayUrl, ...(own.webUrl !== undefined ? { webUrl: own.webUrl } : {}) } : {}),
        ...(accept !== undefined ? { accepted: { version: accept, at: new Date(this.#now).toISOString() } } : {}),
      }
      await this.#saveConfig()
      if (accept !== undefined) this.#audit('remote.accept', `v:${accept}`, undefined, by)
      this.#audit('remote.on', `by:${by}`)
      if (cur.mode !== choice || relayChanged) this.#audit('remote.relay', `${choice}:${relayAud(target.relayUrl) ?? '-'}`, undefined, by)
      // The origin of the PWA is the relying party of the biometrics: its change is a security line of its own, with the
      // host; the portal checks the registered credentials against it and gives the notice (web, or init after this).
      if (oldWeb !== web) {
        this.#audit('remote.web', web !== undefined ? `web:${new URL(web).host}` : 'web:none', undefined, by)
        if (!tellWeb) this.#webChanged = true
      }
      await this.#startPortal()
      if (tellWeb) this.#portal?.send(web !== undefined ? { t: 'web', webUrl: web } : { t: 'web' })
      return { on: true as const }
    })
  }

  /** `screen`: the app's screen asks, and gets the own relay's whole address to fill its field again (others, the host alone). */
  async #status(screen = false): Promise<unknown> {
    let portal: PortalStatus | undefined
    if (this.#portal && this.#portalState.kind === 'up') portal = await this.#command({ cmd: 'status' }).catch(() => undefined) as PortalStatus | undefined
    const st = this.#portalState
    const c = this.#config
    const ownRelay = relayAud(c.relayUrl)
    const ownUrl = screen && ownRelay ? { relayUrl: c.relayUrl } : {}
    return {
      on: this.#on,
      mode: c.mode,
      ...(c.last ? { last: c.last } : {}),
      relay: relayAud((this.#served(c) ?? pairedRelay(c))?.relayUrl),
      ...(ownRelay || c.webUrl ? { own: { ...(ownRelay ? { relay: ownRelay } : {}), ...ownUrl, ...(c.webUrl ? { webUrl: c.webUrl } : {}) } } : {}),
      ...(c.accepted ? { accepted: c.accepted } : {}),
      keepTerms: { version: this.#terms.version, text: this.#terms.text },
      portal: st.kind === 'refused' || st.kind === 'down' ? { state: st.kind, reason: st.reason, ...(this.#portal?.pid ? { pid: this.#portal.pid } : {}) } : { state: st.kind, ...(this.#portal?.pid ? { pid: this.#portal.pid } : {}) },
      link: portal?.link ?? this.#link,
      sessions: portal?.sessions ?? this.#sessions,
      live: this.#on ? (portal ? sanitizeLive(portal.live) : this.#live) : [],
      ...(portal ? { fingerprint: portal.houseFingerprint } : {}),
      ...(this.#webUrl ? { webUrl: this.#webUrl } : {}),
      devices: this.#devices.map((d) => this.#view(d)),
      code: { ...this.#codes.status(), onlyWay: this.#devices.filter((d) => d.state !== 'revoked' && codeOnly(this.#view(d))).map((d) => d.deviceId) },
    }
  }

  async dispose(): Promise<void> {
    await this.#stopPortal()
    await this.#auditLog.flush()
  }
}
