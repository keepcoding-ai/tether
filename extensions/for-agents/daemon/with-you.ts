// The pane that stays with the person, in tetherd ("D ajustada"; the rules are with-you-rules.ts). What it keeps, in memory:
// the quiet period of each watched pane (the person holds it by her own hand, an owner commands it from outside) and ONE
// scheduler for every pane: an ExpiryQueue (heap) with a single timer armed at its earliest entry. A touch of hers (the app's
// `touch` request: key, click or scroll in the pane) only writes the pane's `lastTouch` (O(1), no heap work); the entry that
// fires re-reads the facts and moves itself later when she touched the pane meanwhile. So 200 held panes cost one timer.
//
// The request (`agents request`) is data on the pane object (`ask`), which the app draws as the pane's request and answers ("Ainda
// preciso" writes `answer: 'keep'`; "Devolver" gives the hand back). The daemon alone closes a request: it gives the hand back
// on a timeout (never with unsent text in the box), tells the owner the outcome and clears `ask`.
import { ExpiryQueue } from '../../../app/shared/resource-life.ts'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { EXT_ID } from '../manifest.ts'
import { OBJECT_KEYS, type Hand, type OwnerId } from '../rules.ts'
import {
  ANSWER_KEY, NUDGE_KEY, afterKeep, afterNudge, asAsk, askStep, configOf, mayAsk, nudgeAt, nudgeDue, nudgeText, openAsk,
  outcomeText, startQuiet, touched, watched, type Ask, type AskRefusal, type Quiet, type WithYouConfig,
} from '../with-you-rules.ts'
import { aboutPane } from './about.ts'
import { ownerIsThere, ownerName } from './owner.ts'
import type { OwnershipStore } from './ownership.ts'

export type WithYouApi = Pick<TetherDaemon, 'objects' | 'slots' | 'desks' | 'delivery' | 'log' | 'requests'> & { settings: Pick<TetherDaemon['settings'], 'get'> }

/** The clock and the one timer, injectable for the tests. */
export interface WithYouClock {
  now(): number
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const realClock: WithYouClock = {
  now: () => Date.now(),
  set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

const SYSTEM_FROM = { name: 'tether', id: 'tether', role: 'system' } as const

/** The touches the app reports. */
export type TouchKind = 'key' | 'pointer' | 'scroll'

/** What `agents request` gets back. */
export type RequestAnswer =
  | { state: 'yours' }
  | { state: 'asked'; until?: string; already?: boolean }
  | { refused: AskRefusal }

export class WithYou {
  private readonly api: WithYouApi
  private readonly store: OwnershipStore
  private readonly clock: WithYouClock
  private readonly quiet = new Map<string, Quiet>()
  /** One heap for every pane: when each must be looked at next. */
  private readonly due = new ExpiryQueue<string>()
  private timer: unknown
  private timerAt: number | undefined
  /** Panes she typed in while a request was open: the request is answered "Ainda preciso". */
  private readonly typed = new Set<string>()
  /** The line the hand notice says when a request gave the pane back (Notices reads and drops it). */
  private readonly reasons = new Map<string, string>()
  private disposed = false

  constructor(api: WithYouApi, store: OwnershipStore, clock: WithYouClock = realClock) {
    this.api = api
    this.store = store
    this.clock = clock
  }

  config(): WithYouConfig {
    return configOf(this.api.settings.get(`extensions.${EXT_ID}.${NUDGE_KEY}`), this.api.settings.get(`extensions.${EXT_ID}.${ANSWER_KEY}`))
  }

  // ---- reads ------------------------------------------------------------------------------------------------------------------

  private handOf(paneId: string): Hand | undefined { return this.store.paneFacts(paneId).hand }
  private askOf(paneId: string): Ask | undefined { return asAsk(this.api.objects.get('pane', paneId, OBJECT_KEYS.ask)) }
  private isWatched(paneId: string): boolean { return watched(this.store.effectiveOf(paneId), this.handOf(paneId)) }
  private nameOf(id: string): string { return ownerName(this.api, id) }
  /** Unsent text in the pane's box: a draft of hers, or her typing still settling (the delivery's interlock). */
  private unsent(paneId: string): boolean { return this.api.slots.get(paneId) !== undefined && !this.api.slots.userFree(paneId) }

  /** The quiet period of a pane, for the tests and the list. */
  quietOf(paneId: string): Quiet | undefined { return this.quiet.get(paneId) }

  /** The line of the hand notice for a pane a request gave back (taken once). */
  takeReason(paneId: string): string | undefined {
    const r = this.reasons.get(paneId)
    if (r !== undefined) this.reasons.delete(paneId)
    return r
  }

  // ---- the data changes ---------------------------------------------------------------------------------------------------------

  /** Start: every pane she holds starts a quiet period now; every open request is looked at. */
  seed(): void {
    for (const [id] of this.api.objects.entries<unknown>('pane', OBJECT_KEYS.hand)) this.refresh(id)
    for (const [id] of this.api.objects.entries<unknown>('pane', OBJECT_KEYS.ask)) this.refresh(id)
  }

  /** A change of this extension's objects: the panes it touches are looked at again (a request before anything else). */
  objectChanged(e: { kind: 'desk' | 'pane'; id: string; key: string }): void {
    if (this.disposed) return
    let ids: string[] = []
    if (e.kind === 'pane' && (e.key === OBJECT_KEYS.hand || e.key === OBJECT_KEYS.ask || e.key === OBJECT_KEYS.owner)) ids = [e.id]
    else if (e.key === OBJECT_KEYS.owner || e.key === OBJECT_KEYS.hand || e.key === OBJECT_KEYS.frozen) {
      ids = e.kind === 'pane' ? [...this.store.panesOf(e.id)] : (this.api.desks.map()?.desks.find((d) => d.id === e.id)?.panes.map((p) => p.id) ?? [])
    }
    for (const id of ids) this.refresh(id)
  }

  /** A pane was forgotten: nothing of it stays. */
  forget(paneId: string): void {
    this.drop(paneId)
    this.reasons.delete(paneId)
  }

  /** The person touched the pane (the app's report). */
  touch(paneId: string, kind: TouchKind): void {
    if (this.disposed) return
    if (this.config().nudgeMs === undefined) return
    const now = this.clock.now()
    const q = this.quiet.get(paneId)
    if (q) this.quiet.set(paneId, touched(q, now))
    else if (this.isWatched(paneId)) this.quiet.set(paneId, startQuiet(now))
    else return
    if (kind === 'key' && this.askOf(paneId)) { this.typed.add(paneId); this.settle(paneId); return }
    // Lazy: an entry already waiting moves itself when it fires; one that is not waiting (nudged, kept) is put back.
    if (!this.due.has(paneId)) this.schedule(paneId)
  }

  private refresh(paneId: string): void {
    if (this.askOf(paneId)) { this.settle(paneId); return }
    if (this.config().nudgeMs !== undefined && this.isWatched(paneId)) {
      if (!this.quiet.has(paneId)) this.quiet.set(paneId, startQuiet(this.clock.now()))
      this.schedule(paneId)
    } else this.drop(paneId)
  }

  /** The pane is no longer watched: its state goes, and the one timer is re-aimed (stopped when nothing else waits). */
  private drop(paneId: string): void {
    this.quiet.delete(paneId)
    this.typed.delete(paneId)
    if (this.due.has(paneId)) { this.due.delete(paneId); this.arm() }
  }

  // ---- the scheduler ----------------------------------------------------------------------------------------------------------

  private schedule(paneId: string, at?: number): void {
    const q = this.quiet.get(paneId)
    const next = at ?? (q && !this.askOf(paneId) ? nudgeAt(q, this.config()) : undefined)
    if (next === undefined) { if (this.due.has(paneId)) { this.due.delete(paneId); this.arm() } return }
    this.due.set(paneId, next)
    this.arm()
  }

  private arm(): void {
    if (this.disposed) return
    const at = this.due.oldest()
    if (at === undefined) { this.stop(); return }
    if (this.timerAt === at && this.timer !== undefined) return
    this.stop()
    this.timerAt = at
    this.timer = this.clock.set(() => { this.timer = undefined; this.timerAt = undefined; this.fire() }, Math.max(0, at - this.clock.now()))
  }

  private stop(): void {
    if (this.timer !== undefined) this.clock.clear(this.timer)
    this.timer = undefined
    this.timerAt = undefined
  }

  /** Runs what is due now (the tests call it after moving the clock). */
  fire(): void {
    if (this.disposed) return
    for (const id of this.due.due(this.clock.now())) this.step(id)
    this.arm()
  }

  private step(paneId: string): void {
    if (this.askOf(paneId)) { this.settle(paneId); return }
    if (!this.isWatched(paneId)) { this.drop(paneId); return }
    const q = this.quiet.get(paneId) ?? startQuiet(this.clock.now())
    const cfg = this.config()
    if (nudgeDue(q, cfg, this.clock.now(), false)) {
      this.quiet.set(paneId, afterNudge(q))
      this.nudge(paneId, cfg)
      return
    }
    this.quiet.set(paneId, q)
    this.schedule(paneId)
  }

  private nudge(paneId: string, cfg: WithYouConfig): void {
    const owner = this.store.effectiveOf(paneId).commander
    if (owner === undefined) return
    const desk = this.api.desks.deskOf(paneId)?.name ?? 'sem mesa'
    this.api.log(`com você: cutucada ao dono ${owner} pela guia ${paneId}`)
    this.tell(owner, paneId, nudgeText(paneId, this.nameOf(paneId), desk, cfg.nudgeMs ?? 0))
  }

  private tell(owner: OwnerId, paneId: string, body: string): void {
    if (!ownerIsThere(this.api, owner)) return
    this.api.delivery.deliver(owner, { kind: 'notice', from: SYSTEM_FROM, body, about: aboutPane(paneId) }).catch((e: unknown) => this.api.log(`com você: aviso a ${owner} falhou: ${(e as Error).message}`))
  }

  // ---- the request ------------------------------------------------------------------------------------------------------------

  /** An owner asks for a pane it commands (the verb checked the command). */
  async request(paneId: string, by: OwnerId): Promise<RequestAnswer> {
    const cfg = this.config()
    const eff = this.store.effectiveFor(by, paneId)
    const target = eff.hand === 'owner'
      ? { state: 'owner' as const }
      : { state: 'user' as const, hand: this.handOf(paneId), quiet: this.quiet.get(paneId) }
    const open = this.askOf(paneId)
    if (open && target.state === 'user' && cfg.nudgeMs !== undefined) return { state: 'asked', ...(open.until ? { until: open.until } : {}), already: true }
    const why = mayAsk(target, cfg, this.clock.now())
    if (why === 'yours') return { state: 'yours' }
    if (why !== undefined) return { refused: why }
    const ask = openAsk(by, this.clock.now(), cfg)
    await this.api.objects.set('pane', paneId, OBJECT_KEYS.ask, ask)
    this.api.log(`com você: ${by} pediu a guia ${paneId}`)
    // The change event settles it too; this makes sure the deadline is on the heap even if the event came first.
    this.settle(paneId)
    return { state: 'asked', ...(ask.until ? { until: ask.until } : {}) }
  }

  /** Looks at the pane's open request and does what is due (one outcome, then the request is cleared). */
  private settle(paneId: string): void {
    const ask = this.askOf(paneId)
    if (!ask) return
    const cfg = this.config()
    const hand = this.handOf(paneId)
    const now = this.clock.now()
    // Turned off while a request was open, or the pane is no longer hers to give (revoked, given to another): it just goes.
    if (cfg.nudgeMs === undefined || this.store.effectiveFor(ask.by, paneId).commander !== ask.by) { this.clearAsk(paneId); return }
    const step = askStep(ask, { now, hand, unsent: this.unsent(paneId), typed: this.typed.has(paneId) })
    if (step.do === 'wait') {
      if (step.at !== undefined) this.schedule(paneId, step.at)
      else if (this.due.has(paneId)) { this.due.delete(paneId); this.arm() }
      return
    }
    this.typed.delete(paneId)
    const text = outcomeText(step, this.nameOf(paneId), ask.until !== undefined ? Date.parse(ask.until) - Date.parse(ask.at) : cfg.answerMs)
    this.api.log(`com você: pedido de ${ask.by} pela guia ${paneId}: ${step.do} (${step.why})`)
    if (step.do === 'give') {
      // The hand notice (notices.ts) says this line instead of "o usuário devolveu": the owner hears the outcome once.
      // This service hears the change of the objects before notices.ts does (daemon.ts wires it first), so when she gave the
      // pane back herself the reason is read in this same dispatch; on a timeout the hand's event fires before `giveBack`
      // resolves. Either way the reason never outlives the change it explains.
      // The hand notice goes to the pane's owner: a being that asked for a pane it does not own is told here.
      if (this.store.effectiveOf(paneId).commander === ask.by) this.reasons.set(paneId, text)
      else this.tell(ask.by, paneId, text)
      this.clearAsk(paneId)
      if (hand) {
        this.store.giveBack({ pane: paneId })
          .catch((e: unknown) => this.api.log(`com você: devolver ${paneId} falhou: ${(e as Error).message}`))
          .finally(() => this.reasons.delete(paneId))
      } else queueMicrotask(() => this.reasons.delete(paneId))
      return
    }
    const q = this.quiet.get(paneId)
    if (step.why !== 'typed' && q) this.quiet.set(paneId, afterKeep(q))
    this.clearAsk(paneId)
    if (step.why === 'typed') this.schedule(paneId)
    else if (this.due.has(paneId)) { this.due.delete(paneId); this.arm() }
    this.tell(ask.by, paneId, text)
  }

  private clearAsk(paneId: string): void {
    this.api.objects.set('pane', paneId, OBJECT_KEYS.ask, undefined).catch((e: unknown) => this.api.log(`com você: limpar o pedido de ${paneId} falhou: ${(e as Error).message}`))
  }

  dispose(): void {
    this.disposed = true
    this.stop()
    this.quiet.clear()
    this.typed.clear()
    this.reasons.clear()
  }
}

/** The person's clients: the app and the remote portal. A touch from anyone else (an agent's CLI) does not count. */
const PERSON = new Set(['app', 'remote'])

export function registerWithYou(api: WithYouApi & Pick<TetherDaemon, 'onSlot'>, withYou: WithYou): IDisposable[] {
  Promise.all([api.objects.ready, api.desks.ready]).then(() => withYou.seed()).catch(() => {})
  return [
    api.objects.onDidChange((e) => withYou.objectChanged(e)),
    api.onSlot((ev) => { if (ev.kind === 'removed') withYou.forget(ev.slot.slotId) }),
    api.requests.handle<{ pane?: unknown; kind?: unknown }>('touch', (args, ctx) => {
      if (!PERSON.has(ctx.client ?? '')) return { ok: false }
      const pane = typeof args?.pane === 'string' ? args.pane : ''
      const kind = args?.kind === 'key' || args?.kind === 'scroll' ? args.kind : 'pointer'
      if (pane) withYou.touch(pane, kind)
      return { ok: true }
    }),
    toDisposable(() => withYou.dispose()),
  ]
}
