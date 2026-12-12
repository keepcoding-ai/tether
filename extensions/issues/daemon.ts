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
import { openIssuesStore, type IssuesStore } from './daemon/store.ts'
import { registerIssueVerbs } from './daemon/verbs.ts'
import type { IssueEvent } from './schema.ts'

export { manifest } from './manifest.ts'

/** Wires the store's changes to the screen's event `issue`. */
export function emitChanges(api: Pick<TetherDaemon, 'events'>, store: Pick<IssuesStore, 'onChange'>): () => void {
  return store.onChange((e: IssueEvent) => { api.events.emit('issue', e) })
}

export function activate(api: TetherDaemon): IDisposable[] {
  let resolve!: (c: IssuesCtx) => void
  const ready = new Promise<IssuesCtx>((r) => { resolve = r })
  let stop: (() => void) | undefined
  let closing: (() => Promise<void>) | undefined
  let disposed = false
  return [
    api.onStarted(() => {
      if (disposed) return
      const store = openIssuesStore({ io: api.io, home: api.home, log: (m) => api.log(m) })
      const notifier: Notifier = createNotifier(api.delivery, (m) => api.log(m))
      const ctx: IssuesCtx = { store, slots: api.slots, channels: channelsReady, notifier }
      stop = emitChanges(api, store)
      // What is pending is told, then the index is written: the next start reads only what differs from it.
      closing = async () => { await notifier.settled(); await store.dispose() }
      store.ready.then(() => resolve(ctx), (e: unknown) => api.log(`o registro das issues não abriu: ${(e as Error).message}`))
    }),
    ...registerIssueVerbs(api, ready),
    ...registerIssueRequests(api, ready),
    toDisposable(() => {
      disposed = true
      stop?.()
      // The disposal is synchronous: the flush starts here and is left to finish; a cut one costs one reread at the next start.
      closing?.().catch((e: unknown) => api.log(`issues: o fim da gravação falhou: ${(e as Error).message}`))
    }),
  ]
}
