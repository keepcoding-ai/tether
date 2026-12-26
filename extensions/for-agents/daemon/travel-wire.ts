// Hooks the owners' travel (travel.ts) to the daemon: the one setting, the name of this machine, and the app's question. Only the
// person's app is answered: an agent has no verb for what the other machines say, and there is no request here that gives anything.
import { join } from 'node:path'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { travelsOn } from '../../sync/travels.ts'
import { AWAY_EVENT, AWAY_REQUEST, NOTHING_AWAY } from '../travel-rules.ts'
import { ownerName } from './owner.ts'
import { openOwnersTravel } from './travel.ts'

export function registerOwnersTravel(api: TetherDaemon): IDisposable[] {
  const { synced, settings } = api as Partial<TetherDaemon>
  if (!synced || !settings) return []
  const on = (): boolean => travelsOn(settings.get<unknown>('extensions'))
  const travel = openOwnersTravel({
    synced, objects: api.objects, desks: api.desks, reach: api.reach, on, now: Date.now, log: (m) => api.log(m),
    nameOf: (id) => ownerName(api, id),
    async label() {
      // The link of the sync. Only this field is taken: its address may hold a password.
      try { const { machine } = JSON.parse(await api.io.tryReadText(join(api.home, 'sync.json')) ?? '{}') as { machine?: unknown }; return typeof machine === 'string' ? machine : undefined } catch { return undefined }
    },
    // Thin: what the machines say goes only in the answer to the app.
    tell: () => api.events.emit(AWAY_EVENT, {}, { to: 'person' }),
  })
  let was = on()
  // A tether before API 1.23 tells nothing: there it holds from the next start.
  const changed = settings.onDidChange?.(() => { const is = on(); if (is !== was) { was = is; travel.look() } })
  return [
    travel,
    api.requests.handle(AWAY_REQUEST, (_args, ctx) => (ctx.client === 'app' ? travel.away() : NOTHING_AWAY)),
    api.onStarted(() => { travel.look() }),
    ...(changed ? [changed] : []),
  ]
}
