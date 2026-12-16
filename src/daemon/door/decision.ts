// The decisions only the person can take (core half): while one is on her screen, nothing but her may act on this machine. The
// app opens a hold before it shows the question and drops it when she answered; what can act here (an extension that moves the
// mouse) reads `open` and refuses, and is told when the first one opens so that the app hears `ok` only after what was under
// way ended. A hold belongs to its connection: closed, its holds go. Several may stand together; no timer but the opening's.
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError, type DoorReplyBody, type DoorRequestContext } from './port.ts'

/** How long an act under way has to end before the opening is refused. */
export const DECISION_SETTLE_MS = 10_000
const KEY_MAX = 100

/** Resolves when nothing this participant started is under way any more. Called with `open` already true. */
export type DecisionSettle = () => void | Promise<void>

interface Hold { conn: number; /** Rejects the opening still waiting. */ drop(why: DoorError): void }
type Req = { t: string; id: number } & Record<string, unknown>

export class DecisionHolds {
  /** `conn/key` → hold. Grows with the questions on the person's screen. */
  private readonly holds = new Map<string, Hold>()
  private readonly guards = new Map<DecisionSettle, string>()
  private readonly log: (msg: string) => void
  private readonly settleMs: number

  constructor(o: { log: (msg: string) => void; settleMs?: number }) {
    this.log = o.log
    this.settleMs = o.settleMs ?? DECISION_SETTLE_MS
  }

  /** The person is at such a decision now (or one is being opened). */
  get open(): boolean { return this.holds.size > 0 }

  /** `ext` takes part: `guard` runs at every opening. One that fails refuses the opening (nobody knows what it left running). */
  guard(ext: string, guard: DecisionSettle): IDisposable {
    const own: DecisionSettle = () => guard()
    this.guards.set(own, ext)
    return toDisposable(() => { this.guards.delete(own) })
  }

  /** `decision-hold`: from here on `open` is true; answers once every participant settled, or refuses and leaves no hold. */
  readonly handleHold = async (req: Req, ctx: DoorRequestContext): Promise<DoorReplyBody> => {
    const { conn, at } = this.named(req, ctx)
    if (this.holds.has(at)) throw new DoorError('bad-request', 'esta decisão já está aberta')
    let timer: ReturnType<typeof setTimeout> | undefined
    const dropped = new Promise<never>((_, reject) => {
      this.holds.set(at, { conn, drop: reject })
      timer = setTimeout(() => reject(new DoorError('machine-busy', 'uma ação no computador ainda não terminou')), this.settleMs)
    })
    const mine = this.holds.get(at)
    try {
      await Promise.race([Promise.all([...this.guards].map(([guard, ext]) => this.settle(guard, ext))), dropped])
      // Released and settled in the same turn of the loop: the settling may win the race.
      if (this.holds.get(at) !== mine) throw new DoorError('bad-request', 'a decisão foi solta antes de abrir')
      return {}
    } catch (e) {
      if (this.holds.get(at) === mine) this.holds.delete(at)
      throw e
    } finally {
      clearTimeout(timer)
      dropped.catch(() => {}) // a late drop has nobody to tell
    }
  }

  /** `decision-release`: also of one still opening. One that is not there (any more) is fine. */
  readonly handleRelease = (req: Req, ctx: DoorRequestContext): DoorReplyBody => {
    this.drop(this.named(req, ctx).at)
    return {}
  }

  connClosed(conn: number): void {
    for (const [at, h] of [...this.holds]) if (h.conn === conn) this.drop(at)
  }

  private drop(at: string): void {
    const h = this.holds.get(at)
    if (!h) return
    this.holds.delete(at)
    h.drop(new DoorError('bad-request', 'a decisão foi solta antes de abrir'))
  }

  private async settle(guard: DecisionSettle, ext: string): Promise<void> {
    try { await guard() } catch (e) {
      this.log(`decisão da pessoa: a extensão ${ext} não soube parar: ${e instanceof Error ? e.message : String(e)}`)
      throw new DoorError('machine-busy', `a extensão ${ext} não confirmou que parou`)
    }
  }

  /** Only the person's app asks, and only for its own connection. */
  private named(req: Req, ctx: DoorRequestContext): { conn: number; at: string } {
    if (ctx.client !== 'app' || ctx.conn === undefined) throw new DoorError('app-only', 'só o app do tether abre uma decisão da pessoa')
    const key = req.hold
    if (typeof key !== 'string' || !key || key.length > KEY_MAX) throw new DoorError('bad-request', 'hold inválido')
    return { conn: ctx.conn, at: `${ctx.conn}/${key}` }
  }
}
