// The front door (index.html of a build with `--afar`): the app's own screen, afar. The house this device is paired with, its
// session, and the person's presence; then the renderer (./screen.ts), loaded only once the house answered unlocked. Pairing,
// protecting and signing out are the other page's (pair.html, ../main.ts): with no house here, that one takes over, and it
// comes back only with a house. What covers the screen (locked, no connection yet, open elsewhere, a proof to give) is drawn
// over it, never in its place, so a half-written text outlives a lock.
import { CLOSE, IDLE_LOCK_MS, OP_CODES, RES_STATUS, relayUrlAllowed, selfTest } from '../../../../src/remote/index.ts'
import { h, mount } from '../dom.ts'
import { browserLocks, holdHouse, type HouseLock } from '../house-lock.ts'
import { deviceOfPage } from '../guard-rules.ts'
import { connect, type Ended, type Live } from '../live.ts'
import { paceOf } from '../pace.ts'
import { readWays, stopCeremony, withPresence, type PresenceFail } from '../presence.ts'
import { renewDue, renewTicket } from '../renew.ts'
import { SIGN_OUT_TEXT } from '../sign-out.ts'
import { deleteHouse, loadHouse, saveHouse, type HouseRecord } from '../store.ts'
import type { AskBox, Chosen } from '../unlock.ts'
import { offerOf, UNLOCK_TITLE, type Offer } from '../unlock-rules.ts'
import { unlockFocus, unlockParts } from '../unlock-view.ts'
import { watchUpdates } from '../update.ts'
import { coverClock, tellingOpen } from './cover-clock.ts'
import { noticePlace, placeOfMessage, type NoticePlace } from './notice-place.ts'
import { deviceHere } from './notices.ts'
import type { Screen } from './screen.ts'
import { askUnsure } from './unsure.ts'

const RETRY_MAX_MS = 30_000
/** A session that lived this long worked: the next cut is retried soon again. One that ends before goes on waiting a little more each time. */
const STEADY_MS = 60_000
/** The first cuts are of the network (a phone that changes it, an app that comes back): the first calls go at once. */
const SOON_MS = [0, 500]
/** How long the connection has to answer when the page comes back. */
const ANSWER_MS = 4_000
/** A wait for the house shorter than this is not said: it is over before it is read. */
const SAY_WAIT_MS = 1_500
/** A pending record whose first handshake fails this soon after pairing is dropped, as in the other page (spec 3.4 step 14). */
const PENDING_GRACE_MS = 10 * 60_000
const cover = document.getElementById('afar-cover') as HTMLDialogElement
const relayUrl = document.querySelector<HTMLMetaElement>('meta[name="tether-relay"]')?.content ?? ''

let record: HouseRecord | undefined
let live: Live | undefined
let screen: Screen | undefined
let lock: HouseLock | undefined
/** Where a notice leads, until there is a screen to take it there. */
let place: NoticePlace | undefined
let mine = false
let dialling = false
let attempt = 0
let liveSince = 0
let timer: ReturnType<typeof setTimeout> | undefined

interface Act { label: string; run(): void }
interface Cover {
  kind: 'connecting' | 'waiting' | 'locked' | 'proof' | 'offline' | 'outdated' | 'hard' | 'elsewhere' | 'unsupported'
  title: string
  text?: string
  act?: Act
  /** The ways to prove it is the person (../unlock-view.ts), and which of them takes the keyboard. */
  parts?: HTMLElement[]
  focus?(): HTMLElement | undefined
  /** A second, quiet way out. */
  quiet?: Act
}

/** The question over the screen (`askInCover`), while it waits for the person. */
let dropAsk: (() => void) | undefined
/** "Há uma versão nova": inside the cover while there is one (outside it nothing takes a tap), else over the page. */
let updateBar: HTMLElement | undefined
const placeBar = (): void => { if (updateBar) (cover.open ? cover : document.body).append(updateBar) }

// The app listens to keys on the window, before any element: under a cover no key is its. (This listener is first: the
// renderer is not loaded yet.)
for (const type of ['keydown', 'keyup', 'paste'] as const) window.addEventListener(type, e => { if (cover.open) e.stopImmediatePropagation() }, true)
cover.addEventListener('cancel', e => e.preventDefault())

/**
 * What is over the screen now; undefined: nothing, the screen is the person's. A modal of its own, put last: a dialog the app
 * left open would otherwise stay above it. Closed, the keyboard goes back to where it was.
 */
function draw(c: Cover | undefined): void {
  // Whatever takes the cover ends the question that was on it: the act is not proven.
  dropAsk?.()
  paint(c)
}

function paint(c: Cover | undefined): void {
  document.body.dataset.afar = c?.kind ?? 'open'
  if (cover.open) cover.close()
  if (!c) { cover.replaceChildren(); placeBar(); return }
  cover.showModal()
  const button = c.act && actButton(c.act, 'afar-act')
  mount(cover, h('div', { class: 'afar-card', ...(c.parts ? {} : { role: 'status' }) },
    h('h1', {}, c.title), c.text && h('p', {}, c.text), c.parts && h('div', { class: 'afar-parts' }, ...c.parts), button, c.quiet && actButton(c.quiet, 'afar-quiet')))
  placeBar()
  ;(button ?? c.focus?.())?.focus()
}

function actButton(a: Act, kind: string): HTMLButtonElement {
  const b = h('button', { type: 'button', class: kind }, a.label)
  b.addEventListener('click', () => a.run())
  return b
}

/**
 * The other page, with the query and the fragment this one was opened with (a pairing link is `#pair=`). `said`: why the
 * device has no house any more; `leave`: the person wants to sign out.
 */
function toPairing(o: { said?: 'revoked' | 'pending-failed'; leave?: true } = {}): void {
  const q = new URLSearchParams(location.search)
  if (o.said) q.set('said', o.said)
  if (o.leave) q.set('leave', '1')
  const query = q.toString()
  location.replace(`./pair.html${query ? `?${query}` : ''}${location.hash}`)
}

const here = deviceHere(() => toPairing({ leave: true }))

const leave: Act = { label: SIGN_OUT_TEXT.action, run: () => toPairing({ leave: true }) }

/**
 * The house and its keys leave this device, with what the person had written for it in the page of before (../talk.ts); then the
 * other page says why (`said`).
 */
async function forgetHouse(id: string, said: 'revoked' | 'pending-failed'): Promise<void> {
  for (const what of ['outbox', 'drafts']) try { localStorage.removeItem(`tether.remote.v1.${id}.${what}`) } catch { /* nothing to remove */ }
  try { await deleteHouse(id) } catch {
    // Still stored: the other page would send it back here, in circles. It stops here, and the person may try again.
    draw({ kind: 'hard', title: 'Este aparelho foi desligado da casa', text: 'Não consegui apagar daqui o que ele guarda dela.', act: { label: 'Tentar de novo', run: () => void forgetHouse(id, said) } })
    return
  }
  toPairing({ said })
}

/**
 * The question of a proof that has something to choose, to type or to say (../unlock.ts), over the screen: the device's own
 * lock, the authenticator's code, or why this device cannot do it.
 */
const askInCover: AskBox = (a) => new Promise<Chosen | undefined>((resolve) => {
  dropAsk?.()
  // Something else covers the screen (locked, no connection): nothing is asked over it.
  if (cover.open) { resolve(undefined); return }
  const drop = (): void => { if (dropAsk === drop) dropAsk = undefined; resolve(undefined) }
  dropAsk = drop
  const done = (c: Chosen | undefined): void => { if (dropAsk !== drop) return; dropAsk = undefined; paint(undefined); resolve(c) }
  const device = deviceOfPage()
  const ask = (offer: Offer | undefined, fail: PresenceFail | undefined): void => {
    const why = fail ? { fail } : {}
    paint({
      kind: 'proof', title: UNLOCK_TITLE, text: `Para ${a.what}.${a.lasts ? ` ${a.lasts}` : ''}`,
      parts: unlockParts({
        offer, ...why, device, now: Date.now(), onLock: () => done({ by: 'lock' }), onCode: (code) => done({ by: 'code', code }),
        onAgain: () => { void a.again().then((next) => { if (dropAsk === drop) ask(next, next ? undefined : 'cut') }) },
      }),
      focus: () => unlockFocus(cover, { offer, ...why, device }), quiet: { label: 'Cancelar', run: () => done(undefined) },
    })
  }
  ask(a.offer, a.fail)
})

/** The lock on the cover is only for lack of use, and the person asked for it: she may go back to what was in sight. */
let idle = false

/** Locked for lack of use: what is in sight stays, said to be standing still, and her next step asks for her (./api.ts). */
function resting(l: Live, wanted: boolean): void {
  if (live !== l || cover.open) return
  if (wanted) void locked(l, true)
  else sayNote('Parado por falta de uso.', { label: 'Desbloquear', run: () => { if (live) void locked(live, true) } })
}

/**
 * The house asks for the person: the screen is covered at once, and the ways this device has now come right after. `rests`: it
 * locked for lack of use alone, so what is under the cover stays as it was.
 */
async function locked(l: Live, rests = false): Promise<void> {
  if (live !== l) return
  idle = rests
  if (!rests) screen?.down('')
  draw({ kind: 'locked', title: 'Trancado' })
  const w = await readWays(l, record?.credentialId !== undefined)
  if (live === l) drawLocked(l, w && offerOf(w), w ? {} : { fail: 'cut' })
}

/** With no way at all, the parts say so and what to do on the PC (../unlock-rules.ts NONE_TEXT). */
function drawLocked(l: Live, offer: Offer | undefined, now: { fail?: PresenceFail; busy?: 'lock' | 'code' }): void {
  const device = deviceOfPage()
  draw({
    kind: 'locked', title: 'Trancado', ...(offer && !offer.none ? { text: `Confirme que é você para ver ${record?.houseName || 'a sua casa'}.` } : {}),
    parts: unlockParts({ offer, ...now, device, now: Date.now(), onLock: () => void unlock(l, offer), onCode: (code) => void unlock(l, offer, code), onAgain: () => void locked(l, idle) }),
    // The house says again whether it is still for lack of use alone.
    focus: () => unlockFocus(cover, { offer, ...now, device }), quiet: idle ? { label: 'Agora não', run: () => { unlocking++; stopCeremony(); void open(l, true) } } : leave,
  })
}

/** The last unlock asked for: only its failure is drawn (she may ask again while the device says nothing). */
let unlocking = 0

async function unlock(l: Live, offer: Offer | undefined, code?: string): Promise<void> {
  if (live !== l) return
  const mine = ++unlocking
  drawLocked(l, offer, { busy: code === undefined ? 'lock' : 'code' })
  const r = await withPresence({ live: l, credentialId: record?.credentialId, ask: { purpose: 'unlock' }, ...(code !== undefined ? { code } : {}) })
  if (live !== l) return
  if (r.ok) {
    // One asked again while this one was on its way to the house has nothing left to prove.
    if (mine !== unlocking) { unlocking++; stopCeremony() }
    unlocked()
    await open(l)
    return
  }
  if (mine !== unlocking) return
  // What serves now may have changed with it: a block began, or the PC took the way off.
  const w = r.fail === 'cancelled' ? undefined : await readWays(l, record?.credentialId !== undefined)
  if (live === l && mine === unlocking) drawLocked(l, w ? offerOf(w) : offer, { fail: r.fail })
}

/** The session answers: unlocked, the renderer gets it (the first time, it is loaded); locked, the person is asked. */
async function open(l: Live, back = false): Promise<void> {
  const r = await l.request(OP_CODES['house.extensions'])
  if (live !== l) return
  if (r.status === RES_STATUS.locked) {
    if (r.body.error !== 'idle-lock' || !screen || !(back || overScreen())) { await locked(l); return }
    if (back) draw(undefined)
    screen.idle()
    resting(l, false)
    return
  }
  if (r.status !== RES_STATUS.ok) {
    if (!l.ended) { live = undefined; void l.close(CLOSE.normal) }
    // It answered, and does not know the question: a tether of before this screen.
    retryLater(r.status === RES_STATUS.unknownOp ? 'outdated' : 'offline')
    return
  }
  if (!screen) {
    const [{ openScreen }, { createProver }] = await Promise.all([import('./screen.ts'), import('../unlock.ts')])
    const prover = tellingOpen(createProver({ credentialId: () => record?.credentialId, ask: askInCover }), unlocked)
    screen ??= await openScreen({ house: record!.id, houseName: record!.houseName, active: r.body.active as string[], prover, here: here.device, onLocked: () => { if (live) void locked(live) }, onIdle: (wanted) => { if (live) resting(live, wanted) }, onUnsure: askUnsure, reconnect: retryNow })
    if (live !== l) return
  }
  sayVisible()
  here.attach(l)
  if (place) { screen.go(place); place = undefined }
  screen.up(l)
  sayNote(undefined)
  draw(undefined)
  cover12h.arm()
  void renew(l)
}

/** The person's last unlock runs out by this page's clock too: then what is in sight is covered, before the house is asked anything. */
const cover12h = coverClock({ at: () => record?.unlockedAtMs, over: coverNow })

/** The house accepted a proof that opens: its 12 h count from now, and this page's with them. */
function unlocked(): void {
  if (!record) return
  record = { ...record, unlockedAtMs: Date.now() }
  void saveHouse(record).catch(() => undefined)
  cover12h.arm()
}

function coverNow(): void {
  // Once: were she unlocked elsewhere since, the house opens, and this page knows until when at her next proof here.
  record = { ...record!, unlockedAtMs: undefined }
  if (!screen || document.body.dataset.afar === 'locked' && !idle) return
  screen.down('')
  draw({ kind: 'locked', title: 'Trancado', ...(live ? {} : { act: { label: 'Tentar agora', run: retryNow } }), quiet: leave })
  if (live) void open(live)
}

let renewing = false
/** The next ticket, once the one in use lived half its life (../renew.ts). It fails in silence: the one held still opens. */
async function renew(l: Live): Promise<void> {
  if (renewing || !record || !renewDue(record, Date.now())) return
  renewing = true
  try {
    record = { ...record, renewAskedAtMs: Date.now() }
    await saveHouse(record)
    const got = await renewTicket(record, l)
    if (!got || !record) return
    // On the disk before it is used: from its first use on the one before is refused.
    await saveHouse({ ...record, ...got })
    record = { ...record, ...got }
  } catch { /* another day */ } finally { renewing = false }
}

function sayVisible(): void {
  if (live && !live.ended) void live.request(OP_CODES['session.visible'], { visible: document.visibilityState === 'visible' })
}

/** The network changed, or the page came back: a connection that no longer answers is let go now, not when its silence is noticed. */
async function stillThere(): Promise<void> {
  const l = live
  if (!l || l.ended) return
  const answered = await new Promise<boolean>((done) => {
    // Its time counts from when it left: one that waits for its turn says nothing of the connection.
    const sent = (): void => { setTimeout(() => done(false), ANSWER_MS) }
    void l.request(OP_CODES['session.visible'], { visible: document.visibilityState === 'visible' }, { sent }).then((r) => done(r.status !== -1))
  })
  if (!answered && live === l && !l.ended && document.visibilityState === 'visible') void l.close(CLOSE.normal)
}

/** The small notice over the screen: what it had stays in sight and in use while there is no connection. Its text changes in place. */
const note = h('div', { class: 'afar-note', role: 'status' })
const noteText = h('span', {}), noteAct = h('button', { type: 'button' })
const AGAIN: Act = { label: 'Tentar agora', run: retryNow }
let noteRun: Act = AGAIN
noteAct.addEventListener('click', () => noteRun.run())
note.append(noteText, noteAct)
function sayNote(text: string | undefined, act: Act | boolean = false): void {
  if (text === undefined) { note.hidden = true; return }
  if (!note.isConnected) document.body.append(note)
  noteText.textContent = text
  noteRun = typeof act === 'object' ? act : AGAIN
  noteAct.textContent = noteRun.label
  noteAct.hidden = !act
  note.hidden = false
}
/** The screen is drawn and nothing covers it: what there is to say of the connection goes in the notice. */
const overScreen = (): boolean => screen !== undefined && !cover.open

/** Waits for the hour the house may be called again (../pace.ts), says it with the time left, then calls. Every road to `dial` passes here. */
function holdOn(ms: number): void {
  const until = Date.now() + ms, asked = paceOf(record!.id).closedFor > 0
  const small = overScreen(), left = h('strong', { 'aria-live': 'off' })
  const say = (): void => {
    const s = `${Math.max(1, Math.ceil((until - Date.now()) / 1000))} s`
    if (!small) left.textContent = s
    else if (ms > SAY_WAIT_MS) sayNote(asked ? `A sua casa pediu uma pausa. Volto sozinho em ${s}.` : `Muitas tentativas seguidas. Tento de novo em ${s}.`)
  }
  const tick = (): void => {
    if (Date.now() >= until) {
      timer = undefined
      if (!small && document.body.dataset.afar === 'waiting') draw({ kind: 'connecting', title: 'Conectando…' })
      void dial()
      return
    }
    say()
    timer = setTimeout(tick, Math.min(1000, until - Date.now()))
  }
  if (!small && ms > SAY_WAIT_MS) {
    draw({
      kind: 'waiting', title: asked ? 'A sua casa pediu uma pausa' : 'Muitas tentativas seguidas',
      text: asked ? 'Foram pedidos demais em pouco tempo. Volto a conectar sozinho.' : 'Volto a tentar sozinho.',
      parts: [h('p', {}, 'Faltam ', left, '.')], quiet: leave,
    })
  }
  tick()
}

async function dial(): Promise<void> {
  if (dialling) { again = !live; return }
  if (live || !record || !mine) return
  clearTimeout(timer)
  timer = undefined
  const wait = paceOf(record.id).dialWait()
  if (wait > 0) { holdOn(wait); return }
  dialling = true
  const rec = record
  try {
    const r = await connect(rec)
    if (!r.ok) {
      if (r.why === 'hs-fail' && rec.state === 'pending' && Date.now() - rec.pairedAtMs < PENDING_GRACE_MS) {
        await forgetHouse(rec.id, 'pending-failed')
        return
      }
      retryLater(r.why === 'house-not-proven' ? 'hard' : 'offline')
      return
    }
    if (!mine) { void r.live.close(CLOSE.normal); return }
    const changed = rec.state === 'pending' || r.info.pinnedVer !== rec.pinnedVer
    record = { ...rec, state: 'active', pinnedVer: Math.max(rec.pinnedVer, r.info.pinnedVer), usedAtMs: Date.now() }
    // Only the hour of this use: a device that cannot write it still opens its house.
    await saveHouse(record).catch((e: unknown) => { if (changed) throw e })
    liveSince = Date.now()
    const l = live = r.live
    l.pace = paceOf(rec.id)
    l.onEvent = (code, body) => { if (live === l) screen?.event(code, body) }
    l.onEnded = (e) => { if (live === l) { live = undefined; void ended(e) } }
    if (l.ended) { live = undefined; void ended(l.ended); return }
    await open(l)
  } catch { retryLater() } finally {
    dialling = false
    // The session may have ended while it opened, and asked for the next call then.
    if (again) { again = false; void dial() }
  }
}
/** This page gave its place to a newer one: it comes back when the person does. */
let yielded = false
const ELSEWHERE = 'O tether está aberto em outra janela'
/** A call was asked while another was at work. */
let again = false

async function ended(e: Ended): Promise<void> {
  here.detach()
  const code = e.by === 'route' ? undefined : e.code
  if (Date.now() - liveSince >= STEADY_MS) attempt = 0
  if (e.by === 'peer' && code === CLOSE.revoked) {
    // Unpaired at the machine: the keys, and what this screen kept, leave the device (store.ts deleteHouse).
    if (record) await forgetHouse(record.id, 'revoked')
    else toPairing({ said: 'revoked' })
    return
  }
  if (e.by === 'peer' && code === CLOSE.limit) {
    // Its minute has to pass before anything else: calling now would be refused too, and count.
    if (record) paceOf(record.id).closed()
    attempt = Math.max(attempt, SOON_MS.length)
    screen?.down('A sua casa pediu uma pausa.')
    void dial()
    return
  }
  screen?.down('A conexão com a sua casa caiu.')
  // A question of the session that went: the screen under it says there is no connection.
  if (dropAsk) draw(undefined)
  if (e.by === 'peer' && code === CLOSE.idle && document.visibilityState === 'visible') {
    // A house that queues lets go of none for lack of use: this page gave its place. A house of before lets go of a session with no request for a while: it comes back by itself. One closed sooner gave its place to
    // a newer page of this device: to call at once would take it back, and so on in circles, so it waits for the person.
    if (!(record && paceOf(record.id).queues) && Date.now() - liveSince >= IDLE_LOCK_MS) { attempt = 0; retryNow(); return }
    yielded = true
    if (overScreen()) sayNote(ELSEWHERE, true)
    else draw({ kind: 'elsewhere', title: ELSEWHERE, act: { label: 'Usar aqui', run: retryNow }, quiet: leave })
    return
  }
  if (code === CLOSE.rekey) { void dial(); return }
  retryLater()
}

type Why = 'offline' | 'outdated' | 'hard'
const WHY: Record<Why, { title: string; text: string }> = {
  offline: { title: 'Não achei a sua casa', text: 'O computador está ligado e com o tether aberto? Vou tentando daqui.' },
  outdated: { title: 'O tether do computador precisa ser atualizado.', text: 'Reinicie-o lá.' },
  hard: { title: 'A máquina não provou quem é', text: 'A resposta não veio da máquina que este aparelho conhece. Pode ser um problema de rede, ou alguém tentando se passar por ela. Nada deste aparelho foi revelado.' },
}

/** Tries again by itself, each time a little later. Once the renderer is drawn it says so itself; before, or covered, the cover does. */
function retryLater(why: Why = 'offline'): void {
  if (!mine) return
  clearTimeout(timer)
  // The connection itself works, so nothing else would slow this one down.
  if (why === 'outdated') attempt = 5 + SOON_MS.length
  const step = attempt++ - SOON_MS.length
  const ms = SOON_MS[step + SOON_MS.length] ?? Math.min(RETRY_MAX_MS, 1000 * 2 ** step) * (1 + Math.random() * 0.2)
  timer = setTimeout(() => {
    // Nobody is looking: each return would read the screen again for nothing. Shown again, it calls at once (`visibilitychange`).
    if (document.visibilityState === 'hidden') return
    timer = undefined
    void dial()
  }, ms)
  if (overScreen() && why !== 'hard') sayNote(why === 'outdated' ? `${WHY.outdated.title} ${WHY.outdated.text}` : step < 0 ? 'Reconectando…' : 'Sem conexão com a sua casa. Vou tentando daqui.', step >= 0)
  else draw({ kind: why, ...WHY[why], act: { label: 'Tentar agora', run: retryNow }, quiet: leave })
}

/** At once, or at the hour the house allows; the waits after it stay as long as they were. */
function retryNow(): void {
  if (live) return
  yielded = false
  if (overScreen()) sayNote('Reconectando…')
  else draw({ kind: 'connecting', title: 'Conectando…' })
  void dial()
}

async function boot(): Promise<void> {
  try {
    await selfTest()
    if (typeof indexedDB === 'undefined' || !relayUrlAllowed(relayUrl)) throw new Error('unsupported')
    record = await loadHouse()
  } catch { draw({ kind: 'unsupported', title: 'Este navegador não consegue abrir o tether' }); return }
  if (!record) { toPairing(); return }
  // A pairing link opened on a device that has its house: the secret leaves the address, and nothing else happens.
  // The place a notice names is taken once: a reload does not go there again.
  place = noticePlace(location.search)
  if (location.search || location.hash.startsWith('#pair=')) history.replaceState(null, '', location.pathname)
  // One session per device across tabs, as in the other page.
  lock = holdHouse(browserLocks(navigator), record.id, {
    own: () => { mine = true; retryNow() },
    wait: () => {
      mine = false
      clearTimeout(timer)
      const l = live
      live = undefined
      here.detach()
      screen?.down('')
      if (l && !l.ended) void l.close(CLOSE.normal)
      draw({ kind: 'elsewhere', title: ELSEWHERE, act: { label: 'Usar aqui', run: () => lock?.takeOver() } })
    },
  })
}

addEventListener('online', () => { if (timer) retryNow(); else void stillThere() })
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    // A phone asleep holds the timers back.
    cover12h.arm()
    void stillThere()
    if (live && !cover.open) void renew(live)
  }
  else sayVisible()
  if (document.visibilityState === 'visible' && (timer || yielded)) retryNow()
})

// The worker of the shell (../sw.ts), as the other page registers it: a new version waits for the person's tap.
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => {
  const to = placeOfMessage(e.data)
  if (!to) return
  if (screen) screen.go(to)
  else place = to
})
if ('serviceWorker' in navigator) addEventListener('load', () => {
  navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).then((reg) => watchUpdates(reg, (bar) => {
    updateBar = bar
    // The tap is the person's word: a terminal or a field that keeps the keyboard does not hold the reload back.
    bar.addEventListener('click', () => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
    placeBar()
  })).catch(() => undefined)
})

void boot()
