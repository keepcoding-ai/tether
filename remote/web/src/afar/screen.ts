// The app's renderer in this page: `window.tether` over the session is put in place, then the renderer's own code is loaded,
// as it is. It runs once; a session that comes back is handed to the same screen.
import { manifests } from '../../../../extensions/index.manifests.ts'
import type { AfarDevice } from '../../../../app/shared/api.ts'
import type { Prover } from '../manage.ts'
import { afarApi, type AfarApi, type AfarSession, type Unsure } from './api.ts'
import { loadKept, saveKept } from './kept.ts'
import type { NoticePlace } from './notice-place.ts'

export interface Screen {
  up(session: AfarSession): void
  down(why: string): void
  idle(): void
  event(code: number, body: Record<string, unknown>): void
  go(place: NoticePlace): void
}

export async function openScreen(o: { house: string; houseName: string; active: readonly string[]; prover: Prover; here: AfarDevice; onLocked(): void; onIdle(wanted: boolean): void; onUnsure(u: Unsure): Promise<boolean>; reconnect(): void }): Promise<Screen> {
  const api: AfarApi = afarApi({
    kept: await loadKept(o.house), save: (k) => saveKept(o.house, k), manifests, active: o.active,
    houseName: o.houseName, prover: o.prover, here: o.here, onLocked: o.onLocked, onIdle: o.onIdle, onUnsure: o.onUnsure, reconnect: o.reconnect,
  })
  window.tether = api.tether
  // The app's own words for a missing connection speak of the machine's service and files; here it is the house that is away.
  const lost = document.getElementById('overlay')
  const title = lost?.querySelector('h2')
  if (title) title.textContent = 'Sem conexão com a sua casa'
  lost?.querySelector('.hint')?.remove()
  await import('../../../../app/renderer/main.ts')
  return api
}
