// The efforts extension in tetherd: the record opened once tetherd owns its pipe (the CLI and Electron main activate this only
// to read the manifests and never open it), the verbs and the screen's requests over one layer of operations (daemon/ops.ts),
// the effort's channel through the channels' linked gestures (daemon/channel.ts), and the events the screen draws from:
// `effort` ({ id, summary }; no summary when it is gone) at each change of one effort, `labels` ({ labels }) at each change of
// the catalog. Nothing here runs when the module loads.
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { agentExecutor } from '../../src/agents/agent-exec.ts'
import { channelsReady } from '../channels/daemon.ts'
import { slotsWithBeings } from '../channels/daemon/sight.ts'
import { deskPort } from '../for-agents/daemon.ts'
import { deskOwnerFeed, type DeskOwnerFeed } from '../for-agents/desk-owners.ts'
import { teachEfforts } from './daemon/beings.ts'
import { withChannelInfo } from './daemon/channel.ts'
import { createCodeKit } from './daemon/code.ts'
import { reconcileDesks, watchDeskOwners, withDesk, type DeskInfo } from './daemon/desk.ts'
import type { EffortsCtx } from './daemon/ops.ts'
import { registerEffortRequests } from './daemon/requests.ts'
import { openEffortsStore, type ChangeEvent, type EffortsStore } from './daemon/store.ts'
import { registerEffortVerbs } from './daemon/verbs.ts'
import type { Label, ScreenSummary } from './rules.ts'

export { manifest } from './manifest.ts'

/** Event `effort`: one effort after a change; `summary` absent when it is gone. */
export interface EffortEvent { id: string; summary?: ScreenSummary & DeskInfo }
/** Event `labels`: the catalog after a change. */
export interface LabelsEvent { labels: Label[] }

/** Wires the store's changes to the screen's events. */
export function emitChanges(api: Pick<TetherDaemon, 'events' | 'log'>, ctx: EffortsCtx): () => void {
  return ctx.store.onChange((e: ChangeEvent) => {
    if (e.kind === 'effort') { api.events.emit('effort', { id: e.id, ...(e.summary ? { summary: withChannelInfo(ctx.store, withDesk(ctx, e.summary)) } : {}) } satisfies EffortEvent); return }
    void ctx.store.labels().then((labels) => api.events.emit('labels', { labels } satisfies LabelsEvent))
      .catch((err: unknown) => api.log(`efforts: catálogo de labels: ${(err as Error).message}`))
  })
}

export function activate(api: TetherDaemon): IDisposable[] {
  let resolve!: (c: EffortsCtx) => void
  const ready = new Promise<EffortsCtx>((r) => { resolve = r })
  let stop: (() => void) | undefined
  let disposed = false
  let record: EffortsStore | undefined
  /** Once the record is open: the desks are reconciled (now, and each time for-agents turns on) and their owners listened to. */
  const followDesks = async (a: TetherDaemon, ctx: EffortsCtx, feed: DeskOwnerFeed): Promise<void> => {
    await Promise.all([a.desks.ready, feed.ready])
    if (disposed) return
    const run = (): void => { reconcileDesks(ctx).catch((e: unknown) => a.log(`efforts: a mesa dos efforts não reconciliou: ${(e as Error).message}`)) }
    run()
    const off = watchDeskOwners(ctx, feed)
    const on = feed.onDidActivate(run)
    const prev = stop
    stop = () => { prev?.(); off(); on.dispose() }
  }
  return [
    api.onStarted(() => {
      if (disposed) return
      const store = record = openEffortsStore({ io: api.io, home: api.home })
      // Git runs on the executor's workers (never a process of the loop); the places are read through the daemon's io.
      const code = createCodeKit({ run: (cwd, args) => agentExecutor().run('gitRun', [cwd, args]), io: api.io, home: api.home })
      const ctx: EffortsCtx = {
        store, slots: slotsWithBeings(api.slots, api), delivery: api.delivery, channels: channelsReady, desks: api.desks, deskPort, log: (m) => api.log(m), nameOf: (id) => api.agents.nameOf(id), code,
      }
      stop = emitChanges(api, ctx)
      store.ready.then(() => { resolve(ctx); return followDesks(api, ctx, deskOwnerFeed) }, (e: unknown) => api.log(`o registro dos efforts não abriu: ${(e as Error).message}`))
    }),
    ...registerEffortVerbs(api, ready),
    ...teachEfforts(api, () => record),
    ...registerEffortRequests(api, ready),
    toDisposable(() => { disposed = true; stop?.() }),
  ]
}
