// tether-remoted, the remote portal (plano D1b): `node src/remoted/main.ts`, spawned by the `remote` extension of tetherd
// with stdin (the credential), its log as stdout/stderr, and Node's IPC channel to the extension. It is a client of the
// tetherd pipe as `client:'remote'`, dials OUT to the relay, does the house's half of the cipher, checks each device and
// each request by the operations table, and projects what it tells a device by allow list. It never forwards the pipe.
//
// Start, in this order, and refusing to serve at the first failure (a `fatal` line on the IPC, then the exit code):
//   1. the credential: 64 hex and a newline on stdin, then stdin closes (fio-spec 1.5; never env, argument or file);
//   2. <home>/remote/ must be private to the user (M-7): an open folder may hold a planted device or a stolen key;
//   3. the extension's `init` (relay URL, house name, registry), the URL checked by relayUrlAllowed (B-8);
//   4. the keys of <home>/remote/, imported non-extractable, each from a file that is itself the user's and closed to others
//      (what the folder says now tells nothing of who opened it before);
//   5. the pipe, whose hello must come back as `remote` (a portal whose credential is not tetherd's is nobody).
// It leaves when the pipe closes, when the IPC channel goes (tetherd died) or on `stop`: a portal never outlives the
// tetherd that spawned it, so the credential and the pairing tickets die with both. Async fs only (sync-fs ratchet root).
import { appendFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { agentExecutor } from '../agents/agent-exec.ts'
import { remoteBenchOn, tetherHome } from '../core/paths.ts'
import { requirePrivate } from '../core/private-file.ts'
import { DaemonClient } from '../daemon/client.ts'
import { pipePath } from '../daemon/protocol.ts'
import { buildHouseAuth, relayUrlAllowed, selfTest, type RelyingParty } from '../remote/index.ts'
import { AttentionView } from './attention.ts'
import { House, PortalError } from './house.ts'
import { PORTAL_EXIT, webRelyingParty, type FromPortal, type PortalAsk, type ToPortal } from './ipc.ts'
import { KEY_FILES, loadKeys, loadVapidKey, TOTP_FILE } from './keyfiles.ts'
import { CodeKeyFeed } from './codes.ts'
import { makeNotice } from './notice.ts'
import { PortalPush } from './push.ts'
import { benchPushOrigin } from '../remote/webpush.ts'
import { pipeReads } from './reads.ts'
import { pipeWrites } from './writes.ts'
import { pipeActs } from './acts.ts'
import { APP_ACT_PORTAL_MS } from '../remote/app-acts.ts'
import { PortalFiles } from './files.ts'
import { withSavedLabels } from './afar/house.ts'
import { audOf, RelayLink } from './relay.ts'
import { pipePeek, slotHasEnded } from './terminal.ts'
import { procKey } from '../remote/peek.ts'
import type { Limits } from './limits.ts'

const home = tetherHome()
const remoteDir = join(home, 'remote')
const logPath = join(home, 'tether-remoted.log')
const bench = remoteBenchOn(process.env, home)
const knob = (name: string): number | undefined => {
  const v = bench ? Number(process.env[name]) : NaN
  return Number.isFinite(v) && v > 0 ? v : undefined
}

function log(msg: string): void {
  appendFile(logPath, `${new Date().toISOString()} [${process.pid}] ${msg}\n`).catch(() => { /* disk full or gone */ })
}

function send(m: FromPortal): void {
  if (process.send && process.connected) process.send(m)
}

let exiting = false
function leave(code: number, reason: string): void {
  if (exiting) return
  exiting = true
  log(`exiting: ${reason}`)
  if (code !== PORTAL_EXIT.ok) send({ t: 'fatal', reason })
  setTimeout(() => process.exit(code), 150)
}

/** The credential from stdin: exactly 64 lowercase hex and a newline, within 5 s. */
function readCredential(): Promise<string | undefined> {
  return new Promise((resolve) => {
    let got = ''
    const done = (v: string | undefined): void => { clearTimeout(timer); process.stdin.removeAllListeners(); process.stdin.pause(); resolve(v) }
    const timer = setTimeout(() => done(undefined), 5_000)
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (c: string) => {
      got += c
      if (got.length > 128) done(undefined)
      else if (got.includes('\n')) done(/^[0-9a-f]{64}\n$/.test(got) ? got.slice(0, 64) : undefined)
    })
    process.stdin.on('end', () => done(/^[0-9a-f]{64}\n?$/.test(got) ? got.slice(0, 64) : undefined))
    process.stdin.on('error', () => done(undefined))
  })
}

/** The relying party of WebAuthn from the address of the phone's app (ipc.ts webRelyingParty), saying in the log when there is none. */
function rpOf(webUrl: string | undefined): RelyingParty | undefined {
  const rp = webRelyingParty(webUrl)
  if (webUrl !== undefined && !rp) log('the address of the phone app gives no WebAuthn origin: no presence credential')
  return rp
}

/**
 * What the extension said after `init` and before the house could hear it, in order: a revocation, a way or a scope taken away
 * while the portal starts must hold once it is up. The one listener of the channel is never taken off.
 */
const early: ToPortal[] = []
let hear: (m: ToPortal) => void = (m) => {
  if (m.t === 'stop') leave(PORTAL_EXIT.ok, 'stop') // nothing is up yet to be shut down
  else early.push(m)
}

/** Asks for `init` once listening (a message sent before a listener exists would be lost) and waits for it. */
function askInit(timeoutMs: number): Promise<ToPortal | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs)
    const queue = hear
    hear = (m) => { clearTimeout(timer); hear = queue; resolve(m) }
    process.on('message', (m) => hear(m as ToPortal))
    send({ t: 'want-init' })
  })
}

/** The house is ready: it hears what waited, before the relay starts and any device can come, and everything from here on. */
function hearWith(take: (m: ToPortal) => void): void {
  hear = take
  for (const m of early.splice(0)) take(m)
}

/** The text of one of the house's keys, only from a file nobody else can reach. Throws with a reason in Portuguese. */
async function keyText(file: string): Promise<string> {
  const text = await requirePrivate(join(remoteDir, file))
  if (text === undefined) throw new Error(`falta ${join(remoteDir, file)}`)
  return text
}

async function main(): Promise<void> {
  if (!process.send) { process.stderr.write('tether-remoted: só sobe pelo tetherd (extensão remote)\n'); process.exit(PORTAL_EXIT.config) }
  const cred = await readCredential()
  if (!cred) return leave(PORTAL_EXIT.badCredential, 'no valid credential on stdin')
  process.on('disconnect', () => leave(PORTAL_EXIT.ok, 'the IPC channel closed (tetherd is gone)'))

  const isPrivate = await agentExecutor().run('isPrivateFolder', [remoteDir]).catch(() => false)
  if (!isPrivate) return leave(PORTAL_EXIT.folderOpen, `a pasta ${remoteDir} está aberta a outras contas da máquina: recusei subir`)

  const init = await askInit(10_000)
  if (!init || init.t !== 'init') return leave(PORTAL_EXIT.config, 'no init from the extension')
  if (!relayUrlAllowed(init.relayUrl)) return leave(PORTAL_EXIT.config, 'relay URL refused (wss:// only; ws:// only for localhost)')
  const aud = audOf(init.relayUrl)

  await selfTest()
  let keys
  let vapid
  try {
    keys = await loadKeys({
      house: await keyText(KEY_FILES.house),
      relay: await keyText(KEY_FILES.relay),
      ticket: await keyText(KEY_FILES.ticket),
    })
    vapid = await loadVapidKey(await keyText(KEY_FILES.vapid))
  } catch (e) { return leave(PORTAL_EXIT.keys, `não usei as chaves da casa: ${(e as Error).message}`) }

  const pipe = process.env.TETHER_PIPE ?? pipePath(home, userInfo().username)
  let client: DaemonClient
  try { client = await DaemonClient.open(pipe, 'remote', { home, cred }) } catch (e) {
    return leave(PORTAL_EXIT.pipe, `cannot reach tetherd (${(e as Error).message})`)
  }
  if (client.hello.client !== 'remote') { client.close(); return leave(PORTAL_EXIT.badCredential, 'tetherd did not take this portal as remote') }
  client.on('close', () => leave(PORTAL_EXIT.ok, 'the pipe closed'))

  const attention = new AttentionView()
  let feed: House | undefined // the slots and tetherd's events also feed the house's thin notices, once it exists
  client.on('state', (s) => { attention.state(s); feed?.slotsChanged(); feed?.afarNews({ t: 'slot', slotId: s.slotId }); if (slotHasEnded(s.status)) feed?.slotEnded(s.slotId) })
  client.on('removed', (id) => { attention.removed(id); feed?.slotsChanged(); feed?.afarNews({ t: 'slot', slotId: id }); feed?.slotEnded(id); feed?.slotRemoved(id) })
  // The output and the size of the panes the portal observes for a device that peeks (./terminal.ts): only those reach it.
  client.on('data', (slotId, data) => feed?.slotOutput(slotId, data))
  // The record of a process (RR6 6.4): the same flow, under the key `proc:<name>` (src/remote/peek.ts).
  client.on('proc-data', (name, data) => feed?.slotOutput(procKey(name), data))
  client.on('proc-removed', (name) => { feed?.procRemoved(name); feed?.afarNews({ t: 'proc', name }) })
  client.on('proc', (proc) => feed?.afarNews({ t: 'proc', name: proc.name, proc }))
  client.on('resized', (slotId, cols, rows) => feed?.slotResized(slotId, cols, rows))
  client.on('ext-event', (e) => feed?.extEvent(e.ext, e.name, e.payload))
  // What only the app's own screen shows, afar (./afar/): the desks, the extensions' data on them, the pause.
  client.on('desks', (map) => feed?.afarNews({ t: 'desks', map }))
  client.on('object', (e) => feed?.afarNews({ t: 'object', ext: e.ext, kind: e.kind, id: e.objectId, key: e.key, ...(e.value !== undefined ? { value: e.value } : {}) }))
  client.on('pause', (batch) => feed?.afarNews({ t: 'pause', batch }))
  attention.reset((await client.request({ t: 'list' })).slots ?? [])

  let askSeq = 0
  const asks = new Map<number, { resolve: () => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  const ask = (a: PortalAsk): Promise<void> => new Promise((resolve, reject) => {
    const id = ++askSeq
    const timer = setTimeout(() => { asks.delete(id); reject(new Error('the registry did not answer')) }, 10_000)
    asks.set(id, { resolve, reject, timer })
    send({ t: 'ask', id, ...a })
  })

  let link: RelayLink | undefined // the house writes through it; it is made right after the house
  const renewDenyAfterMs = knob('TETHER_TEST_REMOTE_DENY_AFTER_MS')
  const channelsGap = knob('TETHER_TEST_REMOTE_CHANNELS_GAP_MS')
  const regencyGap = knob('TETHER_TEST_REMOTE_REGENCY_GAP_MS')
  const chatsGap = knob('TETHER_TEST_REMOTE_CHATS_GAP_MS')
  const uploadIdleMs = knob('TETHER_TEST_REMOTE_UPLOAD_IDLE_MS')
  // Bench: a smaller window and ceiling of a terminal's stream, to reach them with a short flood (./limits.ts).
  const peekKnobs = {
    peekWindowBytes: knob('TETHER_TEST_REMOTE_PEEK_WINDOW'), peekPendingBytesMax: knob('TETHER_TEST_REMOTE_PEEK_PENDING'),
    peekRingBytes: knob('TETHER_TEST_REMOTE_PEEK_RING'), peekResyncGapMs: knob('TETHER_TEST_REMOTE_PEEK_RESYNC_MS'),
  }
  const peekLimits = Object.fromEntries(Object.entries(peekKnobs).filter(([, v]) => v !== undefined)) as Partial<Limits>

  // Web Push (./push.ts): the portal dials the devices' push services itself, never through the relay. On the bench it dials
  // only the fake service of TETHER_TEST_REMOTE_PUSH_ORIGIN (http://localhost:<port>), so no test reaches a real one.
  let pushHouse: House | undefined
  const push = new PortalPush({
    key: vapid, now: Date.now, log,
    ...(bench ? { benchOnly: true } : {}),
    ...(knob('TETHER_TEST_REMOTE_PUSH_GAP_MS') !== undefined ? { gapMs: knob('TETHER_TEST_REMOTE_PUSH_GAP_MS')! } : {}),
    ...(bench && benchPushOrigin(process.env.TETHER_TEST_REMOTE_PUSH_ORIGIN) ? { benchOrigin: benchPushOrigin(process.env.TETHER_TEST_REMOTE_PUSH_ORIGIN)! } : {}),
    audit: (act, result, deviceId, target) => send({ t: 'note', note: 'audit', act, result, ...(deviceId ? { deviceId } : {}), ...(target ? { target } : {}) }),
    gone: (deviceId) => pushHouse?.pushGone(deviceId),
  })
  const house = new House({
    push,
    keys, aud, houseName: init.houseName, attention, ask, log, now: Date.now, rp: rpOf(init.webUrl),
    // The class `ext-read` of PIPE_REACH: the only paths from a device to tetherd's extensions, the reads (./reads.ts) and,
    // apart, with slots of their own, the person's speech (./writes.ts).
    reads: withSavedLabels(pipeReads((body) => client.request(body)), home),
    writes: pipeWrites((body) => client.request(body), { log, onStuck: () => leave(PORTAL_EXIT.pipe, 'tetherd does not answer the writes') }),
    // The class `op`: the management acts (RR5 5.2), one pipe message each, by tetherd's own rule (./acts.ts).
    acts: pipeActs((msg) => client.request(msg as never) as Promise<Record<string, unknown>>, { log }),
    // The gestures the app does (RR5 5.1): the one pair `regency/act`, on a write path of its own. No `onStuck`: tetherd
    // answers every act by its own wait for the app (APP_ACT_BRIDGE_MS), so a late one always settles.
    appActs: pipeWrites((body) => client.request(body), { log, timeoutMs: APP_ACT_PORTAL_MS }),
    // The Direto's open and close (./direct.ts): one reader at tetherd per (device, slot), on a path of their own so a busy
    // read path never leaves one unclosed.
    directRequest: (body) => client.request(body),
    // The class `observe`: peeking at a terminal and typing in it (RR6 6.2), the attach's answer taken in the pipe's order.
    peek: pipePeek({
      ask: (body, done) => client.ask(body as never, done),
      request: (body) => client.request(body as never),
      input: (slotId, data) => client.input(slotId, data),
    }),
    ...(Object.keys(peekLimits).length > 0 ? { limits: peekLimits } : {}),
    userHome: homedir(),
    // The files of a speech from afar: read from and written to the channels' folders under tetherd's home, nowhere else.
    files: new PortalFiles({ home, now: Date.now, log }),
    ...(uploadIdleMs !== undefined ? { uploadIdleMs } : {}),
    ...(channelsGap !== undefined || regencyGap !== undefined || chatsGap !== undefined
      ? { noticeGapsMs: { ...(channelsGap !== undefined ? { channels: channelsGap } : {}), ...(regencyGap !== undefined ? { regency: regencyGap } : {}), ...(chatsGap !== undefined ? { chats: chatsGap } : {}) } }
      : {}),
    ...(init.catalog ? { catalog: init.catalog } : {}),
    send: (f) => link?.send(f),
    buffered: () => link?.buffered ?? 0,
    note: (n) => send({ t: 'note', ...n }),
    notice: makeNotice(bench ? process.env : {}, log),
    ...(renewDenyAfterMs !== undefined ? { renewDenyAfterMs } : {}),
  })
  feed = house
  pushHouse = house
  const codeKey = new CodeKeyFeed({ read: () => keyText(TOTP_FILE), set: (k) => house.codeKey(k), log })
  // Together, so the wait for the other messages is no longer than it was; no session exists before the relay starts.
  await Promise.all([codeKey.tell(init.code ?? 'none'), house.init(init.devices, init.deny)])
  // The address changed while no portal was up: said now, as a `web` message says it to a portal already up.
  if (init.webChanged) house.setRelyingParty(rpOf(init.webUrl))
  const relay = new RelayLink({
    url: init.relayUrl, log,
    auth: (r) => buildHouseAuth({ r, aud, pubH: keys.kH.pub, certR: keys.certR, certsT: keys.certsT, kR: keys.kR, nowS: Math.floor(Date.now() / 1000) }),
    up: () => house.linkUp(),
    down: () => house.linkDown(),
    frame: (b) => house.onFrame(b),
    ...(bench ? { backoffMs: { first: 200, max: 2_000 } } : {}),
  })
  link = relay

  hearWith((m) => {
    switch (m.t) {
      case 'answer': {
        const w = asks.get(m.id)
        if (!w) return
        asks.delete(m.id)
        clearTimeout(w.timer)
        if (m.ok) w.resolve()
        else w.reject(new Error(m.error ?? 'refused'))
        return
      }
      case 'device': house.upsertDevice(m.device); return
      case 'code-key': void codeKey.tell(m.on ? 'on' : 'gone'); return
      case 'web': house.setRelyingParty(rpOf(m.webUrl)); return
      case 'forget': house.forgetDevice(m.deviceId); return
      case 'revoke': void house.revoke(m.deviceId, m.deny); return
      case 'stop':
        void house.shutdown().finally(() => { relay.stop(); client.close(); leave(PORTAL_EXIT.ok, 'stop') })
        return
      case 'cmd': void command(m)
    }
  })

  async function command(m: Extract<ToPortal, { t: 'cmd' }>): Promise<void> {
    try {
      let result: unknown
      switch (m.cmd) {
        case 'pair.begin': result = await house.pairBegin(); break
        case 'pair.sas': result = await house.pairSas(m.pairId, m.digits); break
        case 'pair.cancel': result = await house.pairCancel(m.pairId); break
        case 'pair.state': result = house.pairState(m.pairId); break
        case 'status': result = house.status(); break
        case 'session.end': result = await house.endSessions(m.deviceId); break
      }
      send({ t: 'reply', id: m.id, ok: true, result })
    } catch (e) {
      const code = e instanceof PortalError ? e.code : 'failed'
      if (!(e instanceof PortalError)) log(`command ${m.cmd} failed: ${(e as Error).message}`)
      send({ t: 'reply', id: m.id, ok: false, code, error: e instanceof PortalError ? e.message : 'falhou' })
    }
  }

  const tickMs = knob('TETHER_TEST_REMOTE_TICK_MS') ?? 1_000
  // How late each tick runs tells the house its event loop is behind. By a clock no adjustment of the machine's moves.
  let due = performance.now() + tickMs
  setInterval(() => {
    const at = performance.now()
    const late = Math.max(0, at - due)
    due = at + tickMs
    void house.tick(late).catch((e: Error) => log(`tick: ${e.message}`))
  }, tickMs)
  relay.start()
  log(`started pid ${process.pid}, home ${home}, relay ${aud}`)
  send({ t: 'ready', pid: process.pid })

  process.on('uncaughtException', (e) => log(`uncaught: ${e.stack ?? e.message}`))
  process.on('unhandledRejection', (r) => log(`unhandled rejection: ${String((r as Error)?.stack ?? r)}`))
}

void main().catch((e: Error) => {
  log(`crashed: ${e.message}`)
  leave(PORTAL_EXIT.crashed, 'crashed')
})
