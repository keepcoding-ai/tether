// The remote web client (RR1 step 1.5; tether de bolso M5): pair this device with a tether, keep its keys, and open the
// house on its conversations. Once the session is unlocked (and the offer to protect the device is over), the screen is
// the pocket app's shell (bolso.ts): "Conversas" (the agents' Diretos and the rooms) and "Itens", over the session; the
// Regency's tree is never read. While the house is out of reach, the same shell shows only "offline", with the last
// contact and "Tentar agora". Nothing of the house is written to the device:
// the keys and the record of the pairing are, and nothing else. The relay of this origin comes from `<meta name="tether-relay">`, written by the build; a QR
// link (`#pair=`) must name the same relay. Order of a visit: self-test of the crypto, then the stored house (reconnect
// without pairing) or the pairing screen. Reconnection after a cut retries with backoff; nothing polls the house.
//
// In a build with the app's own screen (build.mjs `--afar`) this page is pair.html and only pairs, protects and signs out: a
// paired device goes to `./` (afar/entry.ts), which sends back here only a device with no house. `?said=` brings why it came
// back, and `?leave` asks to sign out; both leave the address at once.
import { CLOSE, evtByCode, opByName, RES_STATUS, relayUrlAllowed, selfTest, type WaysView } from '../../../src/remote/index.ts'
import { parseWaiting, waitedFor, type WaitingList } from './attention.ts'
import { h, mount } from './dom.ts'
import { deviceOfPage } from './guard-rules.ts'
import { entryPlan, type EntryEnv } from './entry-rules.ts'
import { copyOffered } from './qr-rules.ts'
import { browserLocks, holdHouse, type HouseLock } from './house-lock.ts'
import { connect, type Ended, type Live } from './live.ts'
import { pair, type PairInput } from './pair.ts'
import { createPush } from './push.ts'
import { createManager, type Manager } from './manage.ts'
import { biometricsAvailable, readWays, webauthnPresent, registerPresence, registrationOf, stopCeremony, withPresence } from './presence.ts'
import { mountBolso, type Bolso } from './bolso.ts'
import { sessionSource, type SessionSource } from './source.ts'
import { createTalker, type Talker } from './talk.ts'
import {
  connectingScreen, elsewhereScreen, hardScreen, hasHouseScreen, HAS_HOUSE_TITLE, idleScreen, isPairNotice, leaveScreen, listScreen, offlineScreen, pairFailedScreen, pairScreen,
  pairWaitScreen, retryText, unsupportedScreen, type Guard, type Lock, type PairNotice,
} from './screens.ts'
import { signOut, SIGN_OUT_TEXT } from './sign-out.ts'
import { deleteHouse, loadHouse, saveHouse, type HouseRecord } from './store.ts'
import { createProver } from './unlock.ts'
import { canProve, offerOf } from './unlock-rules.ts'
import { unlockFocus } from './unlock-view.ts'
import { watchUpdates } from './update.ts'

const root = document.getElementById('app') as HTMLElement
const relayUrl = document.querySelector<HTMLMetaElement>('meta[name="tether-relay"]')?.content ?? ''

/** The front door is the app's own screen; this page is the one that pairs. */
const WHOLE = document.querySelector('meta[name="tether-afar"][content="1"]') !== null

const WATCH = opByName('attention.watch')!.code
/** A pending record whose first handshake fails this soon after pairing may be dropped (spec 3.4 step 14, E-15). */
const PENDING_GRACE_MS = 10 * 60_000
/** The pairing session accepts `uv.register` for 5 min (spec 7.4 point 1); the offer closes a little before. */
const REGISTER_WINDOW_MS = 5 * 60_000 - 15_000
const RETRY_MAX_MS = 30_000
const SINCE_REFRESH_MS = 30_000

type View =
  | { s: 'pair'; notice?: PairNotice; value?: string }
  | { s: 'pair-wait'; sas?: string }
  | { s: 'pair-failed'; kind: 'refused' | 'expired' | 'not-confirmed' | 'cut' }
  | { s: 'has-house' }
  | { s: 'connecting' }
  | { s: 'list'; notice?: string; problem?: string }
  | { s: 'home' }
  | { s: 'offline' | 'hard' }
  | { s: 'idle' }
  | { s: 'elsewhere' }
  | { s: 'leave' }
  | { s: 'unsupported' }

let view: View = { s: 'connecting' }
let record: HouseRecord | undefined
let live: Live | undefined
let list: WaitingList = { items: [], more: 0 }
/** House clock minus this clock, from the last HS_DONE: "há quanto tempo" is measured on the house's clock. */
let skewMs = 0
let busy = false
/** The session that concluded the pairing, kept only while it may still register the presence credential. */
let pairing: Live | undefined
let pairingTimer: ReturnType<typeof setTimeout> | 0 = 0
let regChallenge: Uint8Array = new Uint8Array(0)
/** What the browser answered to "is there a biometric here?": a hint to show when the registration fails, never a verdict. */
let biometricHint: boolean | undefined

/** Presence of this device when nothing is registered; a stored credential always reads as protected. */
let guard: Guard = { s: 'read-only' }
let lock: Lock | undefined
/** What this device may prove presence by, as the PC said last (docs/remote/liberar-edicao.md); it lasts through a cut. */
let ways: WaysView | undefined
const mayAct = (): boolean => canProve(ways, record?.credentialId !== undefined)
/** Whether the shell on screen was mounted for a device that writes. */
let homeActs = false
const retry = { attempt: 0, timer: 0 as ReturnType<typeof setTimeout> | 0, atMs: 0 }
/** The pocket app's shell, while the screen is the house or its "offline" notice. */
let home: Bolso | undefined
/** The channels' source over the session the shell reads now; one per session. */
let source: { live: Live; src: SessionSource } | undefined
/** When the house last answered, on this device's clock (memory only: the offline notice says it). */
let lastContactMs: number | undefined
/** One session per device and house across tabs: this tab talks to the house only while it holds the lock. */
let houseLock: HouseLock | undefined
let holdsHouse = true

/**
 * Each screen's name, for who listens to the page. The document's title is always "Tether" (index.html): the iPhone names the
 * home screen's icon with it. So the name of a new screen goes to a live region of its own, outside the app's root.
 */
const SCREEN_NAME: Record<View['s'], string> = {
  pair: 'Parear este aparelho', 'pair-wait': 'Pareando', 'pair-failed': 'O pareamento não deu certo', 'has-house': HAS_HOUSE_TITLE, connecting: 'Conectando', list: 'Esperam você',
  home: 'Conversas', offline: 'Offline', hard: 'Atenção', idle: 'Sessão fechada', elsewhere: 'Outra janela', leave: SIGN_OUT_TEXT.action, unsupported: 'Navegador sem suporte',
}

const announcer = h('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite', 'data-announce': 'screen' })
document.body.append(announcer)

/** Says the screen's name when the screen changes; a repaint of the same one says nothing. */
function announce(v: View): void {
  const name = v.s === 'pair-wait' && v.sas !== undefined ? 'Digite no computador os seis números' : WHOLE && (v.s === 'list' || v.s === 'connecting') ? SIGN_OUT_TEXT.menu : SCREEN_NAME[v.s]
  if (announcer.textContent !== name) announcer.textContent = name
}

/** What this device is, for the version of the entry page (entry-rules.ts). */
function entryEnv(): EntryEnv {
  return {
    ua: navigator.userAgent, touchPoints: navigator.maxTouchPoints,
    installed: matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true,
  }
}

function dropSource(): void {
  source?.src.dispose()
  source = undefined
  talker?.detach()
  manager?.detach()
  devicePush.detach()
}

/**
 * Managing from afar (manage.ts), for the house this device knows: one per record, like the talker. Only a device
 * that may prove presence manages; the proofs (unlock.ts) are made over the session the act goes in.
 */
let manager: Manager | undefined
let managerOf = ''

function managerFor(rec: HouseRecord | undefined): Manager | undefined {
  if (!rec || !mayAct()) return undefined
  if (manager && managerOf === rec.id) return manager
  manager?.dispose()
  managerOf = rec.id
  manager = createManager({ credential: true, prover: createProver({ credentialId: () => record?.credentialId }) })
  manager.onLocked = () => { if (live) locked(live) }
  return manager
}

/** "Avisos neste aparelho" (push.ts): one per page; the session it reads is the shell's. */
const devicePush = createPush()
const VISIBLE = opByName('session.visible')!.code

/** Tells the house whether this page is on the person's screen: it sends no notice to a device that is looking (step 4.4). */
function sayVisible(l: Live | undefined): void {
  if (l && !l.ended) void l.request(VISIBLE, { visible: document.visibilityState === 'visible' })
}

/**
 * The person's acts in the channels (talk.ts), for the house this device knows: one per record, kept across sessions (the
 * outbox waits for the next one). Only a device that may prove presence converses; one that only reads has none.
 */
let talker: Talker | undefined
let talkerOf = ''

function talkerFor(rec: HouseRecord | undefined): Talker | undefined {
  if (!rec || !mayAct()) return undefined
  if (talker && talkerOf === rec.id) return talker
  talker?.dispose()
  talkerOf = rec.id
  talker = createTalker({ houseId: rec.id })
  talker.onLocked = () => { if (live) locked(live) }
  return talker
}

const LOCK = opByName('session.lock')!.code

/** "Trancar": the session locks at the device's asking, and the screen is the one of a locked session. */
async function lockHere(): Promise<void> {
  const l = live
  if (!l || lock) return
  talker?.detach()
  manager?.detach()
  const r = await l.request(LOCK, {}, { mutates: true })
  if (live !== l) return
  if (r.status === RES_STATUS.ok) { lock = {}; show({ s: 'list' }); void askWays(l) } else if (!l.ended) { talker?.attach(l); manager?.attach(l) }
}

/** What only the house's own screen shows: with the app's screen in the build, it is over there. */
const HOUSE_VIEWS: ReadonlySet<View['s']> = new Set<View['s']>(['list', 'home', 'offline', 'hard', 'idle', 'elsewhere'])
const offering = (): boolean => guard.s === 'offer' || guard.s === 'registering'
let going = false

/** This device is paired and nothing is left to do here: the sessions close cleanly and the app's own screen takes over. */
function goHome(): void {
  if (going) return
  going = true
  holdsHouse = false
  clearRetry()
  if (pairingTimer) clearTimeout(pairingTimer)
  const open = [pairing, live]
  pairing = undefined
  live = undefined
  const closed = Promise.all(open.map(s => (s && !s.ended ? s.close(CLOSE.normal).catch(() => undefined) : undefined)))
  void Promise.race([closed, new Promise(r => setTimeout(r, 500))]).finally(() => {
    houseLock?.release()
    location.replace(`./${location.search}`)
  })
}

function show(v: View): void {
  if (going) return
  if (WHOLE && record && HOUSE_VIEWS.has(v.s)) {
    // While the offer to protect is open, a cut or another window does not take it off the screen: it has a session of its own.
    if (offering()) { if (v.s !== 'list') v = { s: 'list' } } else if (!lock?.busy) { goHome(); return }
  }
  // The shell lives through the house's screen and "offline"; any other screen lets it go, and what it read with it.
  if (v.s !== 'home' && !(v.s === 'offline' && record)) {
    dropSource()
    home?.dispose()
    home = undefined
  }
  view = v
  root.dataset.view = v.s
  // The page's ground follows the screen (bolso.css): the shell's strip and the system's bars share one colour.
  document.documentElement.dataset.view = v.s
  announce(v)
  render()
}

function retryInS(): number | undefined {
  return retry.timer ? Math.max(0, Math.ceil((retry.atMs - Date.now()) / 1000)) : undefined
}

function render(): void {
  const v = view
  switch (v.s) {
    case 'pair': {
      mount(root, pairScreen({ plan: entryPlan(entryEnv(), v.notice), language: navigator.language, ...(v.notice ? { notice: v.notice } : {}), ...(v.value ? { value: v.value } : {}), onSubmit: (code) => void startPair({ code }), onQr: (qrFragment) => void startPair({ qrFragment }) }))
      window.scrollTo(0, 0)
      // The field takes the focus only to mend a code just typed: on arrival the keyboard would cover the page.
      if (v.notice === 'bad-code') root.querySelector<HTMLInputElement>('#pair-code')?.focus()
      return
    }
    case 'pair-wait': mount(root, pairWaitScreen(v.sas !== undefined ? { sas: v.sas, canCopy: copyOffered(entryEnv()) } : {})); return
    case 'pair-failed': mount(root, pairFailedScreen(v.kind, () => show({ s: 'pair' }))); return
    case 'has-house': mount(root, hasHouseScreen({ houseName: record?.houseName ?? '', onLeave: () => show({ s: 'leave' }), onStay: goHome })); return
    case 'connecting': mount(root, connectingScreen(WHOLE ? SIGN_OUT_TEXT.menu : undefined)); return
    case 'leave': mount(root, leaveScreen({ houseName: record?.houseName ?? '', onLeave: () => void leaveHere(), onStay: goHome })); return
    case 'list': {
      const held = document.activeElement?.closest('[data-panel="lock"]') !== null
      mount(root, listScreen({
        ...(WHOLE ? { deviceOnly: true } : {}),
        list, nowMs: Date.now() + skewMs, houseName: record?.houseName ?? '', ...(v.notice ? { notice: v.notice } : {}), ...(v.problem ? { problem: v.problem } : {}),
        guard: guard.s !== 'offer' && guard.s !== 'registering' && mayAct() ? { s: 'protected' } : guard, ...(lock ? { lock } : {}), ...(ways ? { ways } : {}),
        onProtect: () => void protect(), onUnlock: (code) => void unlock(code), onWays: () => { if (live) void askWays(live) }, onSkip: () => { endPairingSession(); if (WHOLE) goHome() },
        ...(record ? { onSignOut: () => { if (confirm(`${SIGN_OUT_TEXT.action}?\n\n${SIGN_OUT_TEXT.lead(record?.houseName ?? '')}`)) void signOutHere() } } : {}),
      }))
      if (lock) focusUnlock(held)
      return
    }
    case 'home': {
      const r = casing()
      const l = live
      if (l && source?.live !== l) {
        dropSource()
        // The channels' readings alone: the pocket app never asks for the Regency's tree.
        const src = sessionSource(l, { tree: false, onLocked: () => locked(l), onContact: () => { lastContactMs = Date.now() } })
        source = { live: l, src }
        r.online({ live: l, source: src })
        // Unlocked and on screen: what waited to be said goes now, with its own actId.
        const t = talkerFor(record)
        t?.attach(l)
        managerFor(record)?.attach(l)
        if (t) devicePush.attach(l)
      }
      return
    }
    case 'offline': {
      if (!record) { mount(root, offlineScreen({ retryInS: retryInS(), onRetry: retryNow })); return }
      dropSource()
      casing().offline({ ...(lastContactMs !== undefined ? { lastContactMs } : {}), ...(retryInS() !== undefined ? { retryInS: retryInS() } : {}) })
      return
    }
    case 'hard': mount(root, hardScreen({ retryInS: retryInS(), onRetry: retryNow })); return
    case 'idle': mount(root, idleScreen(retryNow)); return
    case 'elsewhere':
      mount(root, elsewhereScreen(() => houseLock?.takeOver()))
      root.querySelector<HTMLButtonElement>('.btn')?.focus()
      return
    case 'unsupported': mount(root, unsupportedScreen()); return
  }
}

// ---- pairing ----------------------------------------------------------------------------------------------------

async function startPair(input: Omit<PairInput, 'relayUrl' | 'onSas'>): Promise<void> {
  if (busy) return
  busy = true
  show({ s: 'pair-wait' })
  let fresh: Live | undefined
  try {
    const out = await pair({ ...input, relayUrl, onSas: (sas) => show({ s: 'pair-wait', sas }) })
    if (!out.ok) {
      if (out.kind === 'has-house') { record = out.house; show({ s: 'has-house' }); return }
      if (isPairNotice(out.kind)) show({ s: 'pair', notice: out.kind, ...(out.kind === 'bad-code' && input.code ? { value: input.code } : {}) })
      else show({ s: 'pair-failed', kind: out.kind as Exclude<typeof out.kind, PairNotice> })
      return
    }
    record = out.record
    fresh = out.live
  } catch {
    show({ s: 'unsupported' })
    return
  } finally {
    busy = false
  }
  // The session that concluded the pairing stays quiet: the portal of RR1.3 may lose a record that arrives right after
  // PAIR_ACK, before it adopts the session. A normal session follows at once (it also makes the record definitive,
  // E-15). The quiet one is the only session that may register the presence credential (spec 7.4 point 1), so it is
  // kept open for the registration window, while the screen offers it, and closed when the offer is over.
  const kept = fresh
  pairing = kept
  kept.onEnded = () => { if (pairing === kept) { pairing = undefined; offerOver() } }
  regChallenge = await registrationOf(kept, record.kD.pub)
  // Only a browser with no WebAuthn at all reads only. The answer of "is there a biometric?" is a hint (Safari says false
  // where the ceremony may still work): it is asked without waiting, and the `create()` inside the tap decides.
  biometricHint = undefined
  void biometricsAvailable().then((a) => { biometricHint = a })
  guard = webauthnPresent() ? { s: 'offer' } : { s: 'read-only', fail: 'no-webauthn' }
  pairingTimer = setTimeout(() => endPairingSession(), REGISTER_WINDOW_MS)
  await claimHouse({ afterPair: true })
  if (guard.s === 'read-only') endPairingSession()
}

// ---- presence (spec 7.4) ---------------------------------------------------------------------------------------------

function endPairingSession(): void {
  if (pairingTimer) clearTimeout(pairingTimer)
  pairingTimer = 0
  const p = pairing
  pairing = undefined
  if (p && !p.ended) void p.close(CLOSE.normal)
  offerOver()
}

/** The registration window closed (or the person said "Agora não"): an offer still open becomes "read only". */
function offerOver(): void {
  if (guard.s !== 'offer' && guard.s !== 'registering') return
  guard = { s: 'read-only', ...(guard.s === 'offer' && guard.said ? { said: guard.said } : {}) }
  if (WHOLE && record) { goHome(); return }
  if (view.s !== 'list') return
  if (live && !lock) enter()
  else render()
}

// ---- the house's screen -------------------------------------------------------------------------------------------------

function casing(): Bolso {
  // The ways changed since the shell was mounted (the PC said them, or changed them): its parts are others.
  if (home && homeActs !== mayAct()) { dropSource(); home.dispose(); home = undefined }
  homeActs = mayAct()
  const talk = talkerFor(record)
  home ??= mountBolso(root, {
    houseName: record?.houseName ?? '', onRetry: retryNow, onSignOut: () => void signOutHere(),
    onLocked: () => { if (live) locked(live) }, onContact: () => { lastContactMs = Date.now() },
    ...(talk ? { talk, onLock: () => void lockHere(), push: devicePush } : {}),
    ...(talk && managerFor(record) ? { manage: managerFor(record)! } : {}),
  })
  return home
}

/**
 * The session is open and unlocked: the screen is the house's ("Conversas"). While the offer to protect this device is open (right after
 * pairing, for the registration window), the list stays, with the offer: it is the one moment the device may take it.
 */
function enter(notice?: string): void {
  if (guard.s === 'offer' || guard.s === 'registering') show({ s: 'list', ...(notice ? { notice } : {}) })
  else show({ s: 'home' })
}

/** A reading answered "trancado": the session asks for presence; the unlock panel takes the screen. */
function locked(l: Live): void {
  if (live !== l || lock) return
  lock = {}
  show({ s: 'list' })
  void askWays(l)
}

/** The ways of this device now (`uv.ways`), and the unlock drawn again with them. */
async function askWays(l: Live): Promise<void> {
  const w = await readWays(l, record?.credentialId !== undefined)
  if (live !== l) return
  if (w) ways = w
  // A proof on its way draws its own answer.
  if (!lock || lock.busy) return
  lock = w ? {} : { fail: 'cut' }
  if (view.s === 'list') render()
}

/** The field takes the keyboard when it is the way; on a repaint only if the panel had it (nobody else's focus is taken). */
function focusUnlock(held: boolean): void {
  if (!held && document.activeElement !== document.body) return
  const device = deviceOfPage()
  unlockFocus(root, { offer: ways && offerOf(ways), ...(lock?.fail ? { fail: lock.fail } : {}), ...(lock?.busy ? { busy: lock.busy } : {}), device })?.focus({ preventScroll: true })
}

async function protect(): Promise<void> {
  const rec = record
  const p = pairing
  if (!rec || guard.s !== 'offer') return
  if (!p) { guard = { s: 'read-only', fail: 'too-late' }; render(); return }
  guard = { s: 'registering' }
  render()
  const r = await registerPresence({ fresh: p, challenge: regChallenge, houseName: rec.houseName })
  if (!r.ok) {
    // Whatever the failure (even "no biometrics"), the offer stays while the window lasts: the person may fix it and try again.
    const said = { ...(r.error ? { error: r.error } : {}), ...(biometricHint !== undefined ? { available: biometricHint } : {}) }
    guard = r.fail === 'too-late' ? { s: 'read-only', fail: r.fail } : { s: 'offer', fail: r.fail, said }
    if (guard.s === 'read-only') endPairingSession()
    render()
    return
  }
  record = { ...rec, credentialId: r.credentialId }
  await saveHouse(record)
  guard = { s: 'protected' }
  endPairingSession()
  render()
  // The pairing session is born locked (E-10); the first unlock follows the registration at once. It is the device's, so it
  // still stands in the app's own screen.
  if (live) void unlock()
  else if (WHOLE) goHome()
}

let unlocking = 0
/** "Liberar edição": the device's own lock or, with `code`, the authenticator's; taken, the list is asked for again. */
async function unlock(code?: string): Promise<void> {
  const l = live
  // While the device's own lock says nothing she may ask it again: the last one asked counts.
  if (!l || lock?.busy === 'code' || (lock?.busy && code !== undefined)) return
  const mine = ++unlocking
  lock = { busy: code === undefined ? 'lock' : 'code' }
  render()
  const r = await withPresence({ live: l, credentialId: record?.credentialId, ask: { purpose: 'unlock' }, ...(code !== undefined ? { code } : {}) })
  if (live !== l || (!r.ok && mine !== unlocking)) return
  if (!r.ok) {
    // The app's own screen asks again, with every way there is.
    if (WHOLE && !offering()) { goHome(); return }
    // What serves now may have changed with it: a block began, or the PC took the way off.
    const w = r.fail === 'cancelled' ? undefined : await readWays(l, record?.credentialId !== undefined)
    if (live !== l || mine !== unlocking) return
    if (w) ways = w
    lock = { fail: r.fail }
    render()
    return
  }
  if (mine !== unlocking) { unlocking++; stopCeremony() }
  lock = undefined
  await watch(l)
}

// ---- the session --------------------------------------------------------------------------------------------------

async function adopt(l: Live, notice?: string): Promise<void> {
  live = l
  retry.attempt = 0
  lastContactMs = Date.now()
  l.onEvent = (evt, body) => {
    if (live === l) lastContactMs = Date.now()
    if (source?.live === l && source.src.heard(evt, body)) return
    if (source?.live === l && home?.heard(evt, body)) return
    if (evtByCode(evt)?.name !== 'attention.changed') return
    const w = parseWaiting(body)
    if (!w) return
    list = w
    if (view.s === 'list') show({ s: 'list' })
  }
  l.onBin = () => { if (live === l) lastContactMs = Date.now() }
  l.onEnded = (e) => { if (live === l) { live = undefined; lock = undefined; void ended(e) } }
  lock = undefined
  sayVisible(l)
  await watch(l, notice)
}

/**
 * Subscribes to the list, which also tells whether the session is unlocked. A locked session (status 0x04) asks for
 * presence first: the unlock panel takes its place. Unlocked, the screen is the house's (with or without the list: a
 * device without `attention` still reads what its other scopes let it).
 */
async function watch(l: Live, notice?: string): Promise<void> {
  const [r, w] = await Promise.all([l.request(WATCH), readWays(l, record?.credentialId !== undefined)])
  if (l.ended || live !== l) return
  if (w) ways = w
  if (r.status === RES_STATUS.locked) {
    lock = {}
    show({ s: 'list', ...(notice ? { notice } : {}) })
    return
  }
  if (r.status === RES_STATUS.ok) list = parseWaiting(r.body) ?? { items: [], more: 0 }
  enter(notice)
}

/**
 * Takes this house's lock (one session per device across tabs) and connects once this tab holds it. Before pairing there
 * is no house id and so no lock.
 */
function claimHouse(o: { afterPair?: boolean } = {}): Promise<void> {
  houseLock?.release()
  houseLock = undefined
  if (!record) return Promise.resolve()
  let first: { afterPair?: boolean } | undefined = o
  holdsHouse = false
  const lock = holdHouse(browserLocks(navigator), record.id, {
    own: () => { holdsHouse = true; const a = first ?? {}; first = undefined; return reconnect(a) },
    wait: yieldHouse,
  })
  houseLock = lock
  return lock.started
}

/** Another window holds the session: this one closes its own, cleanly, and says where the house is open. */
function yieldHouse(): void {
  holdsHouse = false
  clearRetry()
  // The other window goes on with what waited to be said (the outbox is the origin's): this one sends nothing more.
  talker?.detach()
  manager?.detach()
  const l = live
  live = undefined
  lock = undefined
  if (l && !l.ended) void l.close(CLOSE.normal)
  show({ s: 'elsewhere' })
}

function dropHouseLock(): void {
  houseLock?.release()
  houseLock = undefined
  holdsHouse = true
}

async function reconnect(o: { afterPair?: boolean } = {}): Promise<void> {
  if (busy || !record || !holdsHouse) return
  busy = true
  clearRetry()
  // A retry under an open offer leaves the offer on the screen.
  if (WHOLE && offering() && !o.afterPair) show({ s: 'list' })
  else if (view.s !== 'offline' && view.s !== 'hard') show({ s: 'connecting' })
  else render()
  const rec = record
  try {
    const r = await connect(rec)
    if (r.ok && record !== rec && record?.id !== rec.id) {
      // The person left this device ("Sair deste aparelho") while it was dialling: the record is gone.
      void r.live.close(CLOSE.normal)
      return
    }
    if (r.ok && !holdsHouse) {
      // The lock went to another window while this one was dialling.
      void r.live.close(CLOSE.normal)
      return
    }
    if (r.ok) {
      skewMs = r.info.houseNow * 1000 - Date.now()
      const changed = rec.state === 'pending' || r.info.pinnedVer !== rec.pinnedVer
      // Over the record of now: the credential may have been registered while this was dialling.
      record = { ...(record ?? rec), state: 'active', pinnedVer: Math.max(rec.pinnedVer, r.info.pinnedVer), usedAtMs: Date.now() }
      // Only the hour of this use: a device that cannot write it still opens its house.
      await saveHouse(record).catch((e: unknown) => { if (changed) throw e })
      await adopt(r.live, o.afterPair ? 'Aparelho pareado.' : undefined)
      return
    }
    // Not on the connection right after pairing: the house may still be taking the PAIR_ACK in.
    if (!o.afterPair && r.why === 'hs-fail' && rec.state === 'pending' && Date.now() - rec.pairedAtMs < PENDING_GRACE_MS) {
      await deleteHouse(rec.id)
      record = undefined
      dropHouseLock()
      show({ s: 'pair', notice: 'pending-failed' })
      return
    }
    scheduleRetry(r.why === 'house-not-proven' ? 'hard' : 'offline')
  } catch {
    scheduleRetry('offline')
  } finally {
    busy = false
  }
}

async function ended(e: Ended): Promise<void> {
  const code = e.by === 'route' ? undefined : e.code
  if (e.by === 'peer' && code === CLOSE.revoked) {
    // Spec 4.7: CLOSE(0x04) erases this house from the device, keys included, and the person's text kept for it.
    if (record) await deleteHouse(record.id).catch(() => undefined)
    dropHouse()
    show({ s: 'pair', notice: 'revoked' })
    return
  }
  if (e.by === 'peer' && code === CLOSE.idle) { show({ s: 'idle' }); return }
  if (code === CLOSE.rekey) { void reconnect(); return }
  scheduleRetry('offline')
}

/** What this page holds of the house, let go once its record left the device (revoked here or on the machine). */
function dropHouse(): void {
  talker?.forget()
  talker?.dispose()
  talker = undefined
  talkerOf = ''
  manager?.dispose()
  manager = undefined
  managerOf = ''
  record = undefined
  ways = undefined
  dropHouseLock()
  list = { items: [], more: 0 }
  endPairingSession()
  guard = { s: 'read-only' }
}

/**
 * "Sair deste aparelho" (sign-out.ts): the house is asked to revoke this device over the session, when there is one, and the
 * record and its keys leave this device whatever it answered. The session is let go first, so its close is not a cut to retry.
 */
async function signOutHere(): Promise<void> {
  const rec = record
  if (!rec) return
  clearRetry()
  talker?.detach()
  manager?.detach()
  const l = live
  live = undefined
  lock = undefined
  show({ s: 'connecting' })
  await signOut({ session: l, houseId: rec.id, forget: id => deleteHouse(id).catch(() => undefined) })
  // A push subscription of this browser has no house to send it anything any more.
  void navigator.serviceWorker?.getRegistration().then(r => r?.pushManager.getSubscription()).then(s => s?.unsubscribe()).catch(() => undefined)
  dropHouse()
  show({ s: 'pair', notice: 'signed-out' })
}

/** "Sair" on the page that pairs: it has no session of its own, so it opens one to tell the house, then leaves as ever. */
async function leaveHere(): Promise<void> {
  const rec = record
  if (!rec || busy) return
  busy = true
  show({ s: 'connecting' })
  try { const r = await connect(rec); if (r.ok) live = r.live } catch { /* out of reach: only this device forgets */ }
  busy = false
  // What was written here for the house, and not sent, goes with it.
  talkerOf = rec.id
  talker = createTalker({ houseId: rec.id })
  await signOutHere()
}

function clearRetry(): void {
  if (retry.timer) clearTimeout(retry.timer)
  retry.timer = 0
}

function scheduleRetry(kind: 'offline' | 'hard'): void {
  clearRetry()
  const base = Math.min(RETRY_MAX_MS, 1000 * 2 ** retry.attempt)
  const delay = Math.round(base * (1 + Math.random() * 0.2))
  retry.attempt++
  retry.atMs = Date.now() + delay
  retry.timer = setTimeout(() => { retry.timer = 0; void reconnect() }, delay)
  show({ s: kind })
}

function retryNow(): void {
  retry.attempt = 0
  void reconnect()
}

// ---- boot ----------------------------------------------------------------------------------------------------------

async function boot(): Promise<void> {
  try {
    await selfTest()
    if (typeof indexedDB === 'undefined' || !relayUrlAllowed(relayUrl)) throw new Error('unsupported')
  } catch {
    show({ s: 'unsupported' })
    return
  }
  // A QR link carries R and S in the fragment (spec 3.2): read it once, then take it out of the address and history.
  const fragment = location.hash
  if (fragment.startsWith('#pair=')) history.replaceState(null, '', location.pathname + location.search)
  try { record = await loadHouse() } catch { show({ s: 'unsupported' }); return }
  if (fragment.startsWith('#pair=') && !record) { void startPair({ qrFragment: fragment }); return }
  if (WHOLE) {
    const q = new URLSearchParams(location.search)
    const said = q.get('said'), leave = q.has('leave')
    if (said !== null || leave) {
      q.delete('said')
      q.delete('leave')
      const rest = q.toString()
      history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : ''))
    }
    // Anyone can write a link with `said`: with a house stored it says nothing (afar/entry.ts sends it only once the record left).
    if (!record && (said === 'revoked' || said === 'pending-failed')) { show({ s: 'pair', notice: said }); return }
    if (record) { if (leave) show({ s: 'leave' }); else goHome(); return }
  }
  if (!record) { show({ s: 'pair' }); return }
  void claimHouse()
}

// The countdown and "há quanto tempo" are rewritten in place from memory; no request leaves for them.
setInterval(() => {
  if (!retry.timer || (view.s !== 'offline' && view.s !== 'hard')) return
  if (view.s === 'offline' && home) { home.retryIn(retryInS()); return }
  const t = root.querySelector('.status-text')
  if (t) t.textContent = retryText(retryInS())
}, 1_000)
setInterval(() => {
  if (view.s !== 'list') return
  for (const li of root.querySelectorAll<HTMLElement>('.waiting-item')) {
    const t = li.querySelector('.wi-since')
    if (t) t.textContent = waitedFor(Number(li.dataset.since), Date.now() + skewMs)
  }
}, SINCE_REFRESH_MS)
addEventListener('online', () => { if (view.s === 'offline') retryNow() })
document.addEventListener('visibilitychange', () => {
  sayVisible(live)
  if (document.visibilityState === 'visible' && view.s === 'offline') retryNow()
})

// The service worker holds the shell only (sw.ts): a new version waits, the page says so ("Há uma versão nova"), and only the
// person's tap swaps it (update.ts); never under a screen in use.
if ('serviceWorker' in navigator) {
  // Trusted Types makes the worker's script URL a sink: the one policy the CSP names hands out only this file's name.
  const tt = (window as unknown as { trustedTypes?: { createPolicy(name: string, rules: { createScriptURL(u: string): string }): { createScriptURL(u: string): unknown } } }).trustedTypes
  const swPolicy = tt?.createPolicy('tether-sw', {
    createScriptURL: u => { if (u !== 'sw.js') throw new TypeError('sw.js only'); return u },
  })
  addEventListener('load', () => {
    const url = swPolicy ? (swPolicy.createScriptURL('sw.js') as string) : 'sw.js'
    // `updateViaCache: 'none'`: the browser rereads sw.js from the network, never from its HTTP cache (debt B-5).
    navigator.serviceWorker.register(url, { scope: './', updateViaCache: 'none' }).then(watchUpdates).catch(() => undefined)
  })
}

void boot()
