// The page of the app's own screen, afar (afar.html): the house this device is paired with, its session, and the person's
// presence; then the renderer (./screen.ts), loaded only once the house answered unlocked. Pairing, protecting and signing
// out stay in the other page (../main.ts): with no house here, that one takes over. What covers the screen (locked, no
// connection yet, open elsewhere) is drawn over it, never in its place, so a half-written text outlives a lock.
import { CLOSE, OP_CODES, RES_STATUS, relayUrlAllowed, selfTest } from '../../../../src/remote/index.ts'
import { h, mount } from '../dom.ts'
import { browserLocks, holdHouse, type HouseLock } from '../house-lock.ts'
import { connect, type Ended, type Live } from '../live.ts'
import type { Prover } from '../manage.ts'
import { elevate, proveAct, withPresence } from '../presence.ts'
import { deleteHouse, loadHouse, saveHouse, type HouseRecord } from '../store.ts'
import type { Screen } from './screen.ts'

const RETRY_MAX_MS = 30_000
const cover = document.getElementById('afar-cover') as HTMLDialogElement
const relayUrl = document.querySelector<HTMLMetaElement>('meta[name="tether-relay"]')?.content ?? ''

let record: HouseRecord | undefined
let live: Live | undefined
let screen: Screen | undefined
let lock: HouseLock | undefined
let mine = false
let dialling = false
let attempt = 0
let timer: ReturnType<typeof setTimeout> | undefined

interface Cover { kind: 'connecting' | 'locked' | 'offline' | 'idle' | 'elsewhere' | 'unsupported'; title: string; text?: string; act?: { label: string; run(): void } }

// The app listens to keys on the window, before any element: under a cover no key is its. (This listener is first: the
// renderer is not loaded yet.)
for (const type of ['keydown', 'keyup', 'paste'] as const) window.addEventListener(type, e => { if (cover.open) e.stopImmediatePropagation() }, true)
cover.addEventListener('cancel', e => e.preventDefault())

/**
 * What is over the screen now; undefined: nothing, the screen is the person's. A modal of its own, put last: a dialog the app
 * left open would otherwise stay above it. Closed, the keyboard goes back to where it was.
 */
function draw(c: Cover | undefined): void {
  document.body.dataset.afar = c?.kind ?? 'open'
  if (cover.open) cover.close()
  if (!c) { cover.replaceChildren(); return }
  cover.showModal()
  const button = c.act && h('button', { type: 'button', class: 'afar-act' }, c.act.label)
  button?.addEventListener('click', () => c.act!.run())
  mount(cover, h('div', { class: 'afar-card', role: 'status' }, h('h1', {}, c.title), c.text && h('p', {}, c.text), button))
  button?.focus()
}

/** The person's proof for an act or for the window, as the other page asks it (../main.ts). */
const prover: Prover = {
  act: (s, op, actId, body) => proveAct({ live: s, credentialId: record?.credentialId, op, actId, body }),
  window: (s, deviceId) => elevate({ live: s, credentialId: record?.credentialId, deviceId }),
}

const toPairing = (): void => { location.replace('./') }

function locked(l: Live, said?: string): void {
  if (live !== l) return
  screen?.down('')
  draw({ kind: 'locked', title: 'Trancado', text: said ?? `Confirme que é você para ver ${record?.houseName || 'a sua casa'}.`, act: { label: 'Destrancar', run: () => void unlock(l) } })
}

async function unlock(l: Live): Promise<void> {
  cover.querySelector('button')?.setAttribute('disabled', '')
  const r = await withPresence({ live: l, credentialId: record?.credentialId, ask: { purpose: 'unlock' } })
  if (live !== l) return
  if (r.ok) await open(l)
  else locked(l, 'Não deu para confirmar. Tente de novo.')
}

/** The session answers: unlocked, the renderer gets it (the first time, it is loaded); locked, the person is asked. */
async function open(l: Live): Promise<void> {
  const r = await l.request(OP_CODES['house.extensions'])
  if (live !== l) return
  if (r.status === RES_STATUS.locked) { locked(l); return }
  if (r.status !== RES_STATUS.ok) { if (!l.ended) { live = undefined; void l.close(CLOSE.normal) } retryLater(); return }
  if (!screen) {
    const { openScreen } = await import('./screen.ts')
    screen ??= await openScreen({ house: record!.id, houseName: record!.houseName, active: r.body.active as string[], prover, onLocked: () => { if (live) locked(live) }, reconnect: retryNow })
    if (live !== l) return
  }
  sayVisible()
  screen.up(l)
  draw(undefined)
}

function sayVisible(): void {
  if (live && !live.ended) void live.request(OP_CODES['session.visible'], { visible: document.visibilityState === 'visible' })
}

async function dial(): Promise<void> {
  if (dialling || live || !record || !mine) return
  dialling = true
  clearTimeout(timer)
  timer = undefined
  const rec = record
  try {
    const r = await connect(rec)
    if (!r.ok) { retryLater(); return }
    if (!mine) { void r.live.close(CLOSE.normal); return }
    if (rec.state === 'pending' || r.info.pinnedVer !== rec.pinnedVer) {
      record = { ...rec, state: 'active', pinnedVer: Math.max(rec.pinnedVer, r.info.pinnedVer) }
      await saveHouse(record)
    }
    attempt = 0
    const l = live = r.live
    l.onEvent = (code, body) => { if (live === l) screen?.event(code, body) }
    l.onEnded = (e) => { if (live === l) { live = undefined; void ended(e) } }
    if (l.ended) { live = undefined; retryLater(); return }
    await open(l)
  } catch { retryLater() } finally { dialling = false }
}

async function ended(e: Ended): Promise<void> {
  const code = e.by === 'route' ? undefined : e.code
  if (e.by === 'peer' && code === CLOSE.revoked) {
    // Unpaired at the machine: the keys, and what this screen kept, leave the device (store.ts deleteHouse).
    if (record) await deleteHouse(record.id).catch(() => undefined)
    toPairing()
    return
  }
  screen?.down('A conexão com a sua casa caiu.')
  if (e.by === 'peer' && code === CLOSE.idle) { draw({ kind: 'idle', title: 'A sessão fechou por falta de uso', act: { label: 'Voltar', run: retryNow } }); return }
  if (code === CLOSE.rekey) { void dial(); return }
  retryLater()
}

/** Tries again by itself, each time a little later. Once the renderer is drawn it says so itself; before, the cover does. */
function retryLater(): void {
  if (!mine) return
  clearTimeout(timer)
  timer = setTimeout(() => { timer = undefined; void dial() }, Math.min(RETRY_MAX_MS, 1000 * 2 ** attempt++) * (1 + Math.random() * 0.2))
  if (!screen) draw({ kind: 'offline', title: 'Não achei a sua casa', text: 'O computador está ligado e com o tether aberto? Vou tentando daqui.', act: { label: 'Tentar agora', run: retryNow } })
}

function retryNow(): void {
  attempt = 0
  if (!screen || cover.open) draw({ kind: 'connecting', title: 'Conectando…' })
  void dial()
}

async function boot(): Promise<void> {
  try {
    await selfTest()
    if (typeof indexedDB === 'undefined' || !relayUrlAllowed(relayUrl)) throw new Error('unsupported')
    record = await loadHouse()
  } catch { draw({ kind: 'unsupported', title: 'Este navegador não consegue abrir o tether' }); return }
  if (!record) { toPairing(); return }
  // One session per device across tabs, as in the other page.
  lock = holdHouse(browserLocks(navigator), record.id, {
    own: () => { mine = true; retryNow() },
    wait: () => {
      mine = false
      clearTimeout(timer)
      const l = live
      live = undefined
      screen?.down('')
      if (l && !l.ended) void l.close(CLOSE.normal)
      draw({ kind: 'elsewhere', title: 'O tether está aberto em outra janela', act: { label: 'Usar aqui', run: () => lock?.takeOver() } })
    },
  })
}

addEventListener('online', () => { if (timer) retryNow() })
document.addEventListener('visibilitychange', () => {
  sayVisible()
  if (document.visibilityState === 'visible' && timer) retryNow()
})

void boot()
