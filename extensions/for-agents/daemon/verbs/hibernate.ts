// `agents hibernate`: the person's "Hibernar guia" and "Hibernar mesa" done by the owner. The sleep lives in the app (the
// layout's `asleepPanes`, `deskSleptPanes` and the desk's `asleep`: the pane goes to the moon and is not started on launch),
// so the verb asks the app through the extension's own bridge: the daemon emits an event (`hibernate { ask, pane }`,
// `hibernate-desk { ask, desk, spare }`, `wake-desk`) to every client; the app's half of for-agents (renderer/sleep.ts) does
// it with no dialog and nothing brought forward, and answers with the request `hibernated { ask, state, panes? }`. The first
// answer wins, whenever it comes; with no app to ask, `no-app` and nothing changed.
//
// A desk: only one the caller owns. Its panes the caller does not command right now are spared and listed: its own pane (then
// the desk is not marked asleep, only the other panes sleep), the ones with the person (`with-user`), the ones given to
// another agent. The `open-close` line of the inventory, like close and restart. An owner does not hibernate its own pane.
import type { IDisposable } from '../../../../app/shared/vscode-lifecycle.ts'
import type { WindowRequests } from '../../../../src/daemon/door/ext-requests.ts'
import type { TetherDaemon, VerbCaller } from '../../../../src/daemon/ext-api.ts'
import { tellSlow, type WaitClock } from '../../../../src/daemon/slow-wait.ts'
import {
  FAILED_STATE, HIBERNATE_DESK_EVENT, HIBERNATE_EVENT, HIBERNATED_REQUEST, READY_REQUEST, SLEEP_STATES,
  type DeskSleepAnswer, type DeskSleepEvent, type HibernatedArgs, type HibernateEvent, type ReadyArgs, type SleepAnswer,
} from '../../sleep-names.ts'
import { checkAct } from '../guard.ts'
import { commanded, deskCapOn, GUIA_PROP, ok, optString, paneName, refuse, refuseNoConductor, relation, touch, type VerbDef, type VerbDeps } from './common.ts'

export { HIBERNATE_EVENT, HIBERNATED_REQUEST, type HibernatedArgs, type HibernateEvent, type SleepAnswer }

/** The app's answer: the state it reached, for a desk the panes it put to sleep or woke, and the desk it created; `conn`: the connection it came by. */
export interface SleepReply { state: string; panes: string[]; desk?: string; conn?: number }

/** The app's half on one connection: the page it runs in, and whether it hears asks now (off while the extension is off there). */
interface Side { page: string; hears: boolean }
/** A wait under way: the connections that may still bring its end. `done(undefined)`: they all went. */
interface Wait { sides: Set<number>; done(end: unknown): void }

/**
 * The asks in flight: one entry per pending call (bounded by the calls, never by agents or panes), released by what ends it: the
 * app's answer, or the last page it was asked of going (its connection or window closed, its page reloaded). No deadline: an ask
 * that lasts is told in the log, by its act and who asked. An answer for an ask nobody waits for (a second window) is dropped.
 * The app's half says when it hears (`READY_REQUEST`), so an ask never goes where nobody would answer.
 */
export class SleepBridge {
  private readonly api: Pick<TetherDaemon, 'events' | 'requests' | 'log'>
  private readonly clock: WaitClock | undefined
  private readonly sides = new Map<number, Side>()
  /** By `ask`; what waits for something else than the app's answer goes by a symbol, which no request can name. */
  private readonly waiting = new Map<string | symbol, Wait>()
  private seq = 0

  constructor(api: Pick<TetherDaemon, 'events' | 'requests' | 'log'>, clock?: WaitClock) {
    this.api = api
    this.clock = clock
  }

  /** The waits under way (tests). */
  get size(): number { return this.waiting.size }

  /** Registers the app's half: that it hears, its answers, and its going. Only the app's client may speak. */
  listen(): IDisposable {
    const requests: WindowRequests = this.api.requests
    const own = [
      requests.handle<Partial<ReadyArgs> | undefined>(READY_REQUEST, (args, { client, conn }) => {
        if (client !== 'app' || conn === undefined) refuse('not-app', 'só o app responde a este pedido')
        if (typeof args?.page !== 'string') refuse('bad-request', 'sleep-ready: { page, away? }')
        const { page } = args
        // Another page on the same connection: the one before is gone, with what it was asked.
        if (this.sides.get(conn)?.page !== page) this.gone(conn)
        this.sides.set(conn, { page, hears: args.away !== true })
        return {}
      }),
      requests.handle<HibernatedArgs>(HIBERNATED_REQUEST, (args, ctx) => {
        if (ctx.client !== 'app') refuse('not-app', 'só o app responde a este pedido')
        const a = (args ?? {}) as Partial<HibernatedArgs>
        const panes = a.panes ?? []
        if (typeof a.ask !== 'string' || !SLEEP_STATES.includes(a.state as string) || !Array.isArray(panes) || !panes.every((p) => typeof p === 'string') || (a.desk !== undefined && typeof a.desk !== 'string')) {
          // It is the answer all the same, and no other comes: the ask ends as one whose outcome is not known.
          if (typeof a.ask === 'string') this.settle(a.ask, { state: FAILED_STATE, panes: [] })
          refuse('bad-request', 'hibernated: { ask, state, panes?, desk? }')
        }
        this.settle(a.ask, { state: a.state as string, panes, ...(a.desk !== undefined ? { desk: a.desk } : {}), ...(ctx.conn !== undefined ? { conn: ctx.conn } : {}) } satisfies SleepReply)
        return {}
      }),
      requests.onConnClosed((conn) => this.gone(conn)),
      requests.onWindowGone?.((conn) => this.gone(conn)),
    ]
    return { dispose: () => { for (const d of own) d?.dispose() } }
  }

  /** Emits `event` with `payload` plus a fresh `ask` and waits for the app's answer: `no-app` when no app hears (nothing was emitted), `gone` when it went before answering. `by`: who asks, for the log. */
  async ask(event: string, payload: Record<string, unknown>, by: string): Promise<SleepReply | 'no-app' | 'gone'> {
    const sides = new Set([...this.sides].filter(([, s]) => s.hears).map(([conn]) => conn))
    if (sides.size === 0) return 'no-app'
    const ask = `s${++this.seq}`
    const answer = this.wait<SleepReply>(ask, `${event} asked by ${by}`, sides)
    this.api.events.emit(event, { ...payload, ask })
    return (await answer) ?? 'gone'
  }

  /** Waits for a fact that follows an answer of the app on `conn`: `begin` listens for it and gives it to `done`. undefined: the app went first. */
  async until<T>(what: string, by: string, conn: number | undefined, begin: (done: (end: T) => void) => IDisposable): Promise<T | undefined> {
    if (conn === undefined || !this.sides.has(conn)) return undefined
    const key = Symbol(what)
    const end = this.wait<T>(key, `${what}, for ${by},`, new Set([conn]))
    const listener = begin((e) => this.settle(key, e))
    try { return await end } finally { listener.dispose() }
  }

  private wait<T>(key: string | symbol, what: string, sides: Set<number>): Promise<T | undefined> {
    return new Promise((resolve) => {
      const heard = tellSlow((text) => this.api.log(`${what} ${text}`), this.clock)
      this.waiting.set(key, { sides, done: (end) => { heard(); resolve(end as T | undefined) } })
    })
  }

  /** The page on this connection went: what only it could end ends here. */
  private gone(conn: number): void {
    if (!this.sides.delete(conn)) return
    for (const [key, w] of [...this.waiting]) if (w.sides.delete(conn) && w.sides.size === 0) this.settle(key, undefined)
  }

  private settle(key: string | symbol, end: unknown): void {
    const w = this.waiting.get(key)
    if (!w) return
    this.waiting.delete(key)
    w.done(end)
  }

  dispose(): void {
    this.sides.clear()
    for (const key of [...this.waiting.keys()]) this.settle(key, undefined)
  }
}

const CHECK = 'pode ter sido feito, no todo ou em parte: confira com agents list antes de repetir'
export const APP_GONE = `o app saiu antes de responder (a janela fechou ou recarregou, ou o tether está saindo); o pedido ${CHECK}`
const APP_FAILED = `o app não conseguiu terminar; o pedido ${CHECK}`

/** The app's answer. `no-app`: no app hears, nothing was done. `app-gone`: it went before answering, and `failed`: it broke off; either may have done it. */
export async function askApp(deps: VerbDeps, caller: VerbCaller, event: string, payload: Record<string, unknown>, noApp = 'sem o app aberto não há quem faça a guia dormir, acordar, fechar ou mudar de mesa; nada foi feito'): Promise<SleepReply> {
  const r = await deps.sleep.ask(event, payload, caller.slotId)
  if (r === 'no-app') refuse('no-app', noApp)
  if (r === 'gone') refuse('app-gone', APP_GONE)
  if (r.state === FAILED_STATE) refuse('failed', APP_FAILED)
  return r
}

/** A desk the caller owns, or reaches as one of every desk (id or name), with `open-close` on: `unknown-desk`, `not-owner`, `off`. */
export function ownedDesk(deps: VerbDeps, caller: VerbCaller, ref: string): { id: string; name: string; asleep: boolean; panes: string[] } {
  const map = deps.api.desks.map()
  const d = map?.desks.find((x) => x.id === ref) ?? map?.desks.find((x) => x.name === ref)
  if (!d || d.kind !== 'queue') refuse('unknown-desk', `a mesa ${ref} não existe`)
  if (!deps.store.commandsDesk(caller.slotId, d.id)) refuse('not-owner', `a mesa ${d.name} não é sua`)
  if (!deskCapOn(deps, caller.slotId, 'open-close', d.id)) refuse('off', 'abrir e fechar guias está desligado nesta mesa')
  return { id: d.id, name: d.name, asleep: d.asleep === true, panes: d.panes.filter((p) => deps.api.slots.get(p.id) !== undefined).map((p) => p.id) }
}

/** What of a desk the caller leaves as it is: its own pane, the panes with the person, the panes it does not command. */
export function sparedOf(deps: VerbDeps, caller: VerbCaller, panes: readonly string[]): { own?: string; withUser: string[]; others: string[] } {
  const withUser: string[] = []
  const others: string[] = []
  let own: string | undefined
  for (const p of panes) {
    if (p === caller.slotId) { own = p; continue }
    if (relation(deps, caller.slotId, p).rel !== 'command') { others.push(p); continue }
    if (checkAct(deps, p, caller.slotId) === 'with-user') withUser.push(p)
  }
  return { ...(own ? { own } : {}), withUser, others }
}

export const names = (deps: VerbDeps, ids: readonly string[]): string => ids.map((id) => paneName(deps, id)).join(', ')

/** `guia` or `desk`, exactly one. */
export function targetArg(args: Record<string, unknown>): { guia: string } | { desk: string } {
  const guia = optString(args, 'guia')
  const desk = optString(args, 'desk')
  if ((guia === undefined) === (desk === undefined)) refuse('bad-request', 'diga a guia ou a mesa (desk), uma só')
  return guia !== undefined ? { guia } : { desk: desk! }
}

export const SLEEP_INPUT = {
  type: 'object',
  properties: { guia: GUIA_PROP, desk: { type: 'string', description: 'A desk of yours (id or name), instead of a pane.' } },
}

async function hibernatePane(deps: VerbDeps, caller: VerbCaller, guia: string) {
  const { paneId, target } = commanded(deps, caller, guia, 'open-close')
  if (!deps.api.slots.get(paneId)) refuseNoConductor(target, caller, 'só guias de agente ou de terminal têm processo para hibernar')
  if (paneId === caller.slotId) refuse('bad-request', 'você não hiberna a sua própria guia')
  const why = checkAct(deps, paneId, caller.slotId)
  if (why) refuse(why, 'a guia está com a pessoa agora; nada foi feito')
  const name = paneName(deps, paneId)
  const answer = (await askApp(deps, caller, HIBERNATE_EVENT, { pane: paneId } satisfies Omit<HibernateEvent, 'ask'>)).state as SleepAnswer
  if (answer === 'no-pane') refuse('no-pane', `a guia ${name} não está no app`)
  const already = answer === 'already'
  if (!already) touch(deps, paneId, caller.slotId, 'hibernate')
  return ok(already ? `Guia ${name} já estava hibernada.` : `Guia ${name} hibernada.`, { state: 'asleep', already })
}

async function hibernateDesk(deps: VerbDeps, caller: VerbCaller, ref: string) {
  const desk = ownedDesk(deps, caller, ref)
  if (desk.asleep) return ok(`A mesa ${desk.name} já estava hibernada.`, { desk: desk.id, state: 'asleep', already: true, slept: [], spared: { withUser: [], others: [] } })
  const spared = sparedOf(deps, caller, desk.panes)
  const spare = [...(spared.own ? [spared.own] : []), ...spared.withUser, ...spared.others]
  const r = await askApp(deps, caller, HIBERNATE_DESK_EVENT, { desk: desk.id, spare } satisfies Omit<DeskSleepEvent, 'ask'>)
  const state = r.state as DeskSleepAnswer
  if (state === 'no-desk') refuse('unknown-desk', `a mesa ${desk.name} não está no app`)
  if (state === 'last-desk') refuse('last-desk', `a mesa ${desk.name} é a última acordada e não hiberna; nada foi feito`)
  if (state === 'in-view') refuse('in-view', `a pessoa está olhando a mesa ${desk.name}; hibernar a tiraria da frente dela; nada foi feito`)
  for (const p of r.panes) touch(deps, p, caller.slotId, 'hibernate')
  const asleep = state === 'asleep'
  const parts = [
    state === 'already' ? `Nenhuma guia a hibernar na mesa ${desk.name}.` : asleep ? `Mesa ${desk.name} hibernada (${r.panes.length} guia(s) dormiram).` : `${r.panes.length} guia(s) da mesa ${desk.name} dormiram.`,
    ...(spared.own ? [`A mesa segue acordada porque a sua guia está nela.`] : !asleep && spare.length > 0 ? ['A mesa segue acordada por causa das guias poupadas.'] : []),
    ...(spared.withUser.length ? [`Com a pessoa, não tocadas: ${names(deps, spared.withUser)}.`] : []),
    ...(spared.others.length ? [`Não comandadas por você, não tocadas: ${names(deps, spared.others)}.`] : []),
  ]
  return ok(parts.join(' '), { desk: desk.id, state: asleep ? 'asleep' : 'awake', already: state === 'already', slept: r.panes, spared })
}

export const hibernateVerb: VerbDef = {
  name: 'hibernate',
  needsProof: true,
  description: "Hibernate one of your panes (`guia`) or a desk of yours (`desk`), as the person's \"Hibernar guia\" / \"Hibernar mesa\": the processes stop and the panes sleep (the moon), not started when the tether starts, until woken (`agents wake`). Already asleep answers `already: true`. Refuses your own pane, and `with-user` when the person holds the pane. A desk spares and lists your own pane (the desk then stays awake), the panes with the person and the ones you do not command; the last awake desk does not sleep.",
  help: 'Hiberna uma guia ou uma mesa sua: para os processos e elas dormem (não sobem no início) até serem acordadas.',
  input: SLEEP_INPUT,
  positional: ['guia'],
  async run(deps, caller, args) {
    const t = targetArg(args)
    return 'guia' in t ? hibernatePane(deps, caller, t.guia) : hibernateDesk(deps, caller, t.desk)
  },
}
