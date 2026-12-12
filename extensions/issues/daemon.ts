// The issues extension in tetherd: the record opened once tetherd owns its pipe (the CLI and Electron main activate this only to
// read the manifests and never open it), the verbs of the agents and the requests of the screen over one layer of operations
// (daemon/ops.ts), the notices to the agents (daemon/notify.ts), and the event the screen draws from: `issue` (the store's
// change, in the contract's shape) at each act. Nothing here runs when the module loads.
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { channelsReady } from '../channels/daemon.ts'
import { createNotifier, type Notifier } from './daemon/notify.ts'
import type { IssuesCtx } from './daemon/ops.ts'
import { registerIssueRequests } from './daemon/requests.ts'
import { openIssuesStore, type IssuesStore, type ListPage, type ListQuery } from './daemon/store.ts'
import { registerIssueVerbs } from './daemon/verbs.ts'
import type { IssueEvent } from './schema.ts'

export { manifest } from './manifest.ts'

/** Wires the store's changes to the screen's event `issue`. */
export function emitChanges(api: Pick<TetherDaemon, 'events'>, store: Pick<IssuesStore, 'onChange'>): () => void {
  return store.onChange((e: IssueEvent) => { api.events.emit('issue', e) })
}

/** What another daemon extension may do with the issues: read them and hear their changes; every write stays in ops/rules. */
export interface IssuesDoor {
  /** The store's list: the same filters, paging and summaries as the screen and the verb `list`. */
  list(q?: ListQuery): Promise<ListPage>
  /** The store's change, in the shape of the event `issue`; returns the unsubscribe. */
  onChange(listener: (e: IssueEvent) => void): () => void
}

let ready: Promise<IssuesDoor> | undefined

/**
 * The door for another daemon extension (one that `requires` issues, so it activates after): the read-only door once the
 * record opened; undefined while issues did not activate in this process.
 */
export function issuesReady(): Promise<IssuesDoor> | undefined {
  return ready
}

export function activate(api: TetherDaemon): IDisposable[] {
  let resolve!: (c: IssuesCtx) => void
  let resolveDoor!: (d: IssuesDoor) => void
  const ctxReady = new Promise<IssuesCtx>((r) => { resolve = r })
  const door = new Promise<IssuesDoor>((r) => { resolveDoor = r })
  ready = door
  let stop: (() => void) | undefined
  let closing: (() => Promise<void>) | undefined
  let disposed = false
  return [
    api.onStarted(() => {
      if (disposed) return
      const store = openIssuesStore({ io: api.io, home: api.home, log: (m) => api.log(m) })
      const notifier: Notifier = createNotifier(api.delivery, (m) => api.log(m))
      const ctx: IssuesCtx = { store, slots: api.slots, channels: channelsReady, notifier, desks: api.desks }
      stop = emitChanges(api, store)
      // What is pending is told, then the index is written: the next start reads only what differs from it.
      closing = async () => { await notifier.settled(); await store.dispose() }
      store.ready.then(() => { resolve(ctx); resolveDoor({ list: (q) => store.list(q), onChange: (l) => store.onChange(l) }) }, (e: unknown) => api.log(`o registro das issues não abriu: ${(e as Error).message}`))
    }),
    ...registerIssueVerbs(api, ctxReady),
    ...registerIssueRequests(api, ctxReady),
    toDisposable(() => {
      disposed = true
      if (ready === door) ready = undefined
      stop?.()
      // The disposal is synchronous: the flush starts here and is left to finish; a cut one costs one reread at the next start.
      closing?.().catch((e: unknown) => api.log(`issues: o fim da gravação falhou: ${(e as Error).message}`))
    }),
  ]
}
