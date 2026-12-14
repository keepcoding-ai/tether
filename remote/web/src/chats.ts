// The pocket app's two readings over a live session (tether de bolso, M5 5a): the catalog of what the house declares for
// a remote screen (`chats.catalog`, read once per session: it is fixed for the portal's life) and the list of chats
// (`chats.list`: the Diretos and the rooms), read at the start and again at each thin notice `chats.changed`. One reading
// of the list in flight; a notice that comes meanwhile asks once more when it ends (the last state wins). Nothing polls,
// nothing is kept on the device: what was read lives in memory while the session does. Bodies are checked by
// bolso-rules.ts before the screen sees them.
import { EVT, opByName, RES_STATUS } from '../../../src/remote/index.ts'
import { catalogOf, chatsOf, type CatalogEntry, type Chats } from './bolso-rules.ts'
import type { Reply } from './live.ts'

export interface ChatsSession { request(op: number, body: Record<string, unknown>): Promise<Reply> }

export interface ChatsOptions {
  /** A reading answered "trancado": the session asks for presence. */
  onLocked?: () => void
  /** The house answered: it was seen alive now. */
  onContact?: () => void
  wait?: (ms: number) => Promise<void>
}

/** Why the list is not shown: the device lacks `chats`, or the reading failed (the next notice asks again). */
export type ChatsProblem = 'no-scope' | 'failed'

export interface ChatsStore {
  /** The catalog's entries (empty until read, or when the house has none). */
  readonly catalog: readonly CatalogEntry[]
  /** The list as last read; undefined until the first reading. */
  readonly list: Chats | undefined
  readonly problem: ChatsProblem | undefined
  /** The first reading of the list ended (it came, or the house said why not). */
  readonly loaded: boolean
  /** How many times the list was read (a test counts the readings a gesture costs). */
  readonly reads: number
  start(): void
  /** An event of the session. True when it was `chats.changed` (taken here). */
  heard(evt: number, body: Record<string, unknown>): boolean
  onChange(listener: () => void): { dispose(): void }
  dispose(): void
}

const OP = { catalog: opByName('chats.catalog')!.code, list: opByName('chats.list')!.code }
/** How long a reading waits after the portal said "limit" before it asks once more. */
export const LIMIT_WAIT_MS = 10_000

export function createChats(session: ChatsSession, o: ChatsOptions = {}): ChatsStore {
  const wait = o.wait ?? ((ms: number) => new Promise<void>(done => setTimeout(done, ms)))
  const listeners = new Set<() => void>()
  let catalog: CatalogEntry[] = []
  let list: Chats | undefined
  let problem: ChatsProblem | undefined
  let loaded = false
  let reading = false
  let again = false
  let started = false
  let disposed = false
  let reads = 0

  const notify = (): void => { for (const l of [...listeners]) { try { l() } catch (e) { console.error('chats listener', e) } } }

  /** One request; a "limit" waits and asks once more. Undefined: the session ended or this store was disposed. */
  const ask = async (op: number): Promise<Reply | undefined> => {
    for (let attempt = 0; ; attempt++) {
      const r = await session.request(op, {})
      if (disposed || r.status === -1) return undefined
      o.onContact?.()
      if (r.status === RES_STATUS.limit && attempt === 0) { await wait(LIMIT_WAIT_MS); if (disposed) return undefined; continue }
      if (r.status === RES_STATUS.locked) { o.onLocked?.(); return undefined }
      return r
    }
  }

  const readCatalog = async (): Promise<void> => {
    const r = await ask(OP.catalog)
    if (!r || r.status !== RES_STATUS.ok) return
    const c = catalogOf(r.body)
    if (!c) return
    catalog = c
    notify()
  }

  const readList = async (): Promise<void> => {
    if (reading) { again = true; return }
    reading = true
    try {
      do {
        again = false
        reads++
        const r = await ask(OP.list)
        if (!r) return
        const c = r.status === RES_STATUS.ok ? chatsOf(r.body) : undefined
        if (c) { list = c; problem = undefined } else problem = r.status === RES_STATUS.noScope ? 'no-scope' : 'failed'
        if (problem === 'no-scope') list = undefined
        loaded = true
        notify()
      } while (again && !disposed)
    } finally { reading = false }
  }

  return {
    get catalog() { return catalog },
    get list() { return list },
    get problem() { return problem },
    get loaded() { return loaded },
    get reads() { return reads },
    start: () => {
      if (started || disposed) return
      started = true
      void readCatalog()
      void readList()
    },
    heard: (evt, _body) => {
      if (evt !== EVT.chatsChanged.code) return false
      if (!disposed && started) void readList()
      return true
    },
    onChange: listener => { listeners.add(listener); return { dispose: () => { listeners.delete(listener) } } },
    dispose: () => { disposed = true; listeners.clear() },
  }
}
