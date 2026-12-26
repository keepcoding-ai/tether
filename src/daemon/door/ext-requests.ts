// Extension requests and events (N1, daemon half): the pipe's `ext-request` reaches the handler the extension registered
// under that name, and `events.emit` goes to every client as `ext-event` (or, with `to: 'person'`, only to the app and remote). The core sets `ext` (an extension's API only
// ever acts under its own id), so two extensions may use the same name. Registering always works, satellites included:
// only tetherd gets requests from a pipe, and only tetherd has clients to emit to.
import { toDisposable, type DisposableStore, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError, type DoorReplyBody, type DoorRequestContext, type SlotPort } from './port.ts'
import type { ActAuthor, DoorEvents, DoorRequests, ExtRequestHandler } from './types.ts'

/** The clients the person uses: the app and the remote portal (a `remote` hello without the portal credential is a `cli`). */
const PERSON_CLIENTS: readonly string[] = ['app', 'remote']

/** The refusal of an act whose proof of who acts is a call that is not under way on that connection. */
export const callOver = (): DoorError => new DoorError('door-denied', 'nada foi feito: o comando que pediu isto já terminou, e não há como saber em nome de quem')

/** `DoorRequests` with what only the tether's own extensions use: outside the versioned API. */
export type WindowRequests = DoorRequests & {
  /** The window of the app on this connection closed, or its page is going away, and the connection stands: nobody of that page answers any more. */
  onWindowGone?(listener: (conn: number) => void): IDisposable
}

export class ExtRequestService {
  /** ext → name → handler. Grows with what the extensions register, not with clients or calls. */
  private readonly handlers = new Map<string, Map<string, ExtRequestHandler>>()
  /** The server's port: undefined in a satellite, where emitting does nothing. */
  private readonly port: () => SlotPort | undefined

  /** Who hears a closed connection: grows with the extensions' listeners, not with connections. */
  private readonly closeListeners = new Set<(conn: number) => void>()
  /** Who hears of a window that went: grows as `closeListeners` does. */
  private readonly windowListeners = new Set<(conn: number) => void>()
  private readonly log: ((msg: string) => void) | undefined

  /** Who made a call of a function that is under way on a connection (functions/registry.ts). */
  private readonly authorOf: (conn: number | undefined, call: unknown) => ActAuthor | undefined

  constructor(port: () => SlotPort | undefined, log?: (msg: string) => void, authorOf: (conn: number | undefined, call: unknown) => ActAuthor | undefined = () => undefined) {
    this.port = port
    this.log = log
    this.authorOf = authorOf
  }

  register(ext: string, name: string, handler: ExtRequestHandler): IDisposable {
    if (typeof name !== 'string' || !name) throw new Error(`pedido de extensão sem nome (${ext})`)
    let byName = this.handlers.get(ext)
    if (!byName) { byName = new Map(); this.handlers.set(ext, byName) }
    if (byName.has(name)) throw new Error(`o pedido ${name} da extensão ${ext} já tem quem responda`)
    byName.set(name, handler)
    return toDisposable(() => {
      const now = this.handlers.get(ext)
      if (now?.get(name) !== handler) return
      now.delete(name)
      if (now.size === 0) this.handlers.delete(ext)
    })
  }

  /** The `ext-request` of the door's request registry. */
  readonly handleRequest = async (req: { t: string; id: number } & Record<string, unknown>, ctx: DoorRequestContext): Promise<DoorReplyBody> => {
    const { ext, name } = req
    if (typeof ext !== 'string' || !ext || typeof name !== 'string' || !name) throw new DoorError('bad-request', 'ext-request pede ext e name')
    const handler = this.handlers.get(ext)?.get(name)
    if (!handler) throw new DoorError('unknown-request', `a extensão ${ext} não responde ao pedido ${name}`)
    // A `call` that proves nobody is refused: the act would otherwise be recorded as the person's.
    const by = req.call === undefined ? undefined : this.authorOf(ctx.conn, req.call)
    if (req.call !== undefined && !by) throw callOver()
    const result = await handler(req.args, { client: ctx.client, ...(ctx.conn === undefined ? {} : { conn: ctx.conn }), ...(by ? { by } : {}) })
    if (result === undefined) return {}
    // The reply is encoded after the request settles, outside any catch: what cannot become JSON must fail here, as the
    // request's error, not as a throw in the daemon's loop.
    try { JSON.stringify(result) } catch (e) { throw new DoorError('bad-request', `o pedido ${name} da extensão ${ext} respondeu algo que não é JSON: ${(e as Error).message}`) }
    return { result }
  }

  /** A connection closed: every extension's listener hears it; one that throws is logged and the others still hear. */
  connClosed(conn: number): void { this.tellGone(this.closeListeners, conn, 'conexão fechada') }

  /** The app's window on this connection went, as the app said: heard as a closed connection is. */
  windowGone(conn: number): void { this.tellGone(this.windowListeners, conn, 'janela fechada') }

  private tellGone(listeners: ReadonlySet<(conn: number) => void>, conn: number, what: string): void {
    for (const l of [...listeners]) {
      try { l(conn) } catch (e) { this.log?.(`ouvinte de ${what} falhou: ${(e as Error).message}`) }
    }
  }

  /** The `requests` part of extension `ext`'s DoorApi; its registrations land in `own`. */
  requestsFor(ext: string, own: DisposableStore): WindowRequests {
    return {
      handle: (name, handler) => own.add(this.register(ext, name, handler as ExtRequestHandler)),
      onConnClosed: (listener) => {
        this.closeListeners.add(listener)
        return own.add(toDisposable(() => { this.closeListeners.delete(listener) }))
      },
      onWindowGone: (listener) => {
        this.windowListeners.add(listener)
        return own.add(toDisposable(() => { this.windowListeners.delete(listener) }))
      },
    }
  }

  /** The `events` part of extension `ext`'s DoorApi: silent once `own` is disposed (the extension left). */
  eventsFor(ext: string, own: DisposableStore): DoorEvents {
    return {
      emit: (name, payload, opts) => {
        if (typeof name !== 'string' || !name) throw new Error(`evento de extensão sem nome (${ext})`)
        const port = this.port()
        if (!port || own.isDisposed) return
        const event = payload === undefined ? { t: 'ext-event' as const, ext, name } : { t: 'ext-event' as const, ext, name, payload }
        if (opts?.to === 'person') port.broadcast(event, PERSON_CLIENTS)
        else port.broadcast(event)
      },
    }
  }
}
