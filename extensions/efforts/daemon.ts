// The efforts extension in tetherd: the record opened once tetherd owns its pipe (the CLI and Electron main activate this only
// to read the manifests and never open it), the verbs and the screen's requests over one layer of operations (daemon/ops.ts),
// the effort's channel through the channels' linked gestures (daemon/channel.ts), and the events the screen draws from:
// `effort` ({ id, summary }; no summary when it is gone) at each change of one effort, `labels` ({ labels }) at each change of
// the catalog. Nothing here runs when the module loads.
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { channelsReady } from '../channels/daemon.ts'
import type { EffortsCtx } from './daemon/ops.ts'
import { registerEffortRequests } from './daemon/requests.ts'
import { openEffortsStore, type ChangeEvent } from './daemon/store.ts'
import { registerEffortVerbs } from './daemon/verbs.ts'
import type { Label, Summary } from './rules.ts'

export { manifest } from './manifest.ts'

/** Event `effort`: one effort after a change; `summary` absent when it is gone. */
export interface EffortEvent { id: string; summary?: Summary }
/** Event `labels`: the catalog after a change. */
export interface LabelsEvent { labels: Label[] }

/** Wires the store's changes to the screen's events. */
export function emitChanges(api: Pick<TetherDaemon, 'events' | 'log'>, ctx: EffortsCtx): () => void {
  return ctx.store.onChange((e: ChangeEvent) => {
    if (e.kind === 'effort') { api.events.emit('effort', { id: e.id, ...(e.summary ? { summary: e.summary } : {}) } satisfies EffortEvent); return }
    void ctx.store.labels().then((labels) => api.events.emit('labels', { labels } satisfies LabelsEvent))
      .catch((err: unknown) => api.log(`efforts: catálogo de labels: ${(err as Error).message}`))
  })
}

export function activate(api: TetherDaemon): IDisposable[] {
  let resolve!: (c: EffortsCtx) => void
  const ready = new Promise<EffortsCtx>((r) => { resolve = r })
  let stop: (() => void) | undefined
  let disposed = false
  return [
    api.onStarted(() => {
      if (disposed) return
      const store = openEffortsStore({ io: api.io, home: api.home })
      const ctx: EffortsCtx = { store, slots: api.slots, channels: channelsReady, log: (m) => api.log(m) }
      stop = emitChanges(api, ctx)
      store.ready.then(() => resolve(ctx), (e: unknown) => api.log(`o registro dos efforts não abriu: ${(e as Error).message}`))
    }),
    ...registerEffortVerbs(api, ready),
    ...registerEffortRequests(api, ready),
    toDisposable(() => { disposed = true; stop?.() }),
  ]
}
