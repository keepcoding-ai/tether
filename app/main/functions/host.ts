// The app's side of tether's functions (app/shared/functions.ts): main's own ones and the window's, which main relays. On each
// connection to tetherd both lists are offered; a call runs here or goes to the window, and is answered once, a throw included,
// on the connection that made it. The window gets the name main gave the call and, as its `proof`, the one tetherd knows. A call
// the window answers `pending` stays here until the window says its command settled, or goes: tetherd is told then, by the name
// it knows. No Electron import: main.ts passes the connection and the window in.
import type { FunctionCall, FunctionInfo, FunctionRefused, FunctionResult, FunctionsOffer } from '../../shared/functions.ts'

/** One of main's functions. `run` returns the output; it refuses with a FunctionError, whose code goes as it is. */
export interface MainFunction extends Omit<FunctionInfo, 'host'> {
  run(input: Record<string, unknown>): unknown
}

export class FunctionError extends Error {
  readonly code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}

/** One connection to tetherd. Both reject when it is gone. */
export interface FunctionConnection {
  offer(offer: FunctionsOffer): Promise<readonly FunctionRefused[]>
  result(result: FunctionResult): Promise<void>
}

export interface FunctionHostDeps {
  /** Main's functions as they are now; read for each offer and each call. */
  functions(): readonly MainFunction[]
  /** Hands a call to the window; false when there is none. */
  toWindow(call: FunctionCall): boolean
  log(msg: string): void
  /** The app is quitting: its functions leave one by one, and what tetherd knows of them must not follow. No offer is made then. */
  quitting?(): boolean
  /** Changes closer than this are one offer. Default 100 ms. */
  delayMs?: number
}

type Outcome = { pending?: true } & ({ ok: true; output: unknown } | { ok: false; code: string; message: string })
/** A call whose command did not settle in the window. `answer` is gone once it was answered. */
interface AtWindow { connection: FunctionConnection; proof: string; id: string; answer?: ((outcome: Outcome) => void) | undefined }

const WINDOW_GONE = 'the tether window closed or reloaded with this call under way: it may or may not have been done'
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export class AppFunctions {
  private readonly deps: FunctionHostDeps
  private connection: FunctionConnection | undefined
  /** The window's last list; undefined until it offers one. It outlives the window. */
  private window: readonly FunctionInfo[] | undefined
  private windowAway = false
  /** The calls with the window, by the name they have there. */
  private readonly atWindow = new Map<string, AtWindow>()
  private seq = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(deps: FunctionHostDeps) { this.deps = deps }

  connected(connection: FunctionConnection): void {
    this.connection = connection
    this.offerMain()
    this.offerWindow()
  }

  /** The connection closed: its offers ended with it, and nobody waits for its calls. */
  lost(connection: FunctionConnection): void {
    for (const [call, at] of this.atWindow) if (at.connection === connection && !at.answer) this.atWindow.delete(call)
    if (this.connection === connection) this.connection = undefined
  }

  /** Main's functions changed (a setting came or went). */
  changed(): void {
    this.timer ??= setTimeout(() => { this.timer = undefined; this.offerMain() }, this.deps.delayMs ?? 100)
  }

  /** A call of `connection`. Resolves once it was answered; never rejects. */
  async call(connection: FunctionConnection, { call, id, input, desk }: FunctionCall): Promise<void> {
    const outcome = await this.run(connection, call, id, input, desk)
    await this.tell(connection, call, id, outcome)
  }

  // ---------- the window ----------

  windowOffers(functions: unknown): void {
    if (!Array.isArray(functions)) return
    this.window = functions as FunctionInfo[]
    this.windowAway = false
    this.offerWindow()
  }

  windowAnswers(result: unknown): void {
    const r = result as FunctionResult | null | undefined
    if (!r || typeof r.call !== 'string') return
    this.heard(r.call, { ...(r.pending === true ? { pending: true } : {}), ...(r.ok ? { ok: true, output: r.output } : { ok: false, code: r.code, message: r.message }) })
  }

  /** The window closed, or its page is going away: nobody there answers any more. */
  windowGone(): void {
    for (const call of [...this.atWindow.keys()]) this.heard(call, { ok: false, code: 'app-gone', message: WINDOW_GONE })
    if (this.windowAway) return
    this.windowAway = true
    this.offerWindow()
  }

  // ---------- inside ----------

  private async tell(connection: FunctionConnection, call: string, id: string, outcome: Outcome): Promise<void> {
    try { await connection.result({ call, ...outcome }) } catch (e) {
      this.deps.log(`funções: a resposta de ${id} não chegou ao tetherd: ${messageOf(e)}`)
      // While the connection stands tetherd waits for this call: an answer that cannot travel is told as such.
      await connection.result({ call, ok: false, code: 'failed', message: 'it ran, and its answer could not be delivered: check whether it was done before repeating it' }).catch(() => {})
    }
  }

  /** What the window says of a call: its answer, or, for one already answered, that its command settled. */
  private heard(call: string, outcome: Outcome): void {
    const at = this.atWindow.get(call)
    if (!at) return
    if (!outcome.pending) this.atWindow.delete(call)
    const { answer } = at
    at.answer = undefined
    if (answer) answer(outcome)
    else if (!outcome.pending) void this.tell(at.connection, at.proof, at.id, outcome)
  }

  private async run(connection: FunctionConnection, proof: string, id: string, input: Record<string, unknown>, desk: string | undefined): Promise<Outcome> {
    try {
      const own = this.deps.functions().find(f => f.id === id)
      if (own) return { ok: true, output: (await own.run(input)) ?? null }
      if (this.window?.some(f => f.id === id)) return await this.askWindow(connection, proof, id, input, desk)
      return { ok: false, code: 'unknown-function', message: `the app has no function "${id}" now` }
    } catch (e) {
      return { ok: false, code: e instanceof FunctionError ? e.code : 'failed', message: messageOf(e) || 'the function failed' }
    }
  }

  private askWindow(connection: FunctionConnection, proof: string, id: string, input: Record<string, unknown>, desk: string | undefined): Promise<Outcome> {
    const call = `w${++this.seq}`
    return new Promise(resolve => {
      this.atWindow.set(call, { connection, proof, id, answer: resolve })
      // A page that is still loading would not hear it, and nobody would answer.
      if (this.windowAway || !this.deps.toWindow({ call, proof, id, input, ...(desk !== undefined ? { desk } : {}) })) this.heard(call, { ok: false, code: 'no-app', message: 'nothing was run: the tether window is closed or still loading. If it stays so, the person opens it from the tray' })
    })
  }

  private offerMain(): void {
    this.offer({ host: 'main', functions: this.deps.functions().map(({ run: _run, ...f }): FunctionInfo => ({ ...f, host: 'main' })) })
  }

  /** Before the window's first list there is nothing to say: tetherd may still know the one of the app's last run. */
  private offerWindow(): void {
    if (this.window) this.offer({ host: 'window', functions: [...this.window], ...(this.windowAway ? { away: true } : {}) })
  }

  private offer(offer: FunctionsOffer): void {
    if (this.deps.quitting?.()) return
    this.connection?.offer(offer).then(refused => {
      if (refused.length) this.deps.log(`funções: ${refused.length} de ${offer.host} recusadas pelo tetherd: ${refused.slice(0, 5).map(r => `${r.id} (${r.why})`).join('; ')}`)
    }, (e: unknown) => { this.deps.log(`funções: a lista de ${offer.host} não foi oferecida: ${messageOf(e)}`) })
  }
}
