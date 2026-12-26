// What her other machines say of who commands, as the app has it: asked of the daemon (daemon/travel-wire.ts) at the start, when it
// says that it changed and when the connection comes back. One of the process, as `ownerBoard`: the menus and the inventory pad read it.
// Nothing decides by it: it is drawn, and given only by the person's click (gestures.ts `giveAway`).
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { AWAY_EVENT, AWAY_REQUEST, NOTHING_AWAY, type AwayState } from '../travel-rules.ts'

let now = NOTHING_AWAY
const listeners = new Set<() => void>()

export const awayOwners = {
  state: (): AwayState => now,
  onDidChange(listener: () => void): IDisposable { listeners.add(listener); return { dispose: () => { listeners.delete(listener) } } },
  set(next: AwayState): void {
    if (JSON.stringify(next) === JSON.stringify(now)) return
    now = next
    for (const l of [...listeners]) l()
  },
}

export function awayFeed(ui: Pick<TetherUi, 'daemon'>): IDisposable[] {
  let asked = 0
  const ask = (): void => {
    const n = ++asked
    // A tetherd from before does not know the question: nothing is shown.
    ui.daemon.request<AwayState>(AWAY_REQUEST, {}).then(
      (s) => { if (n === asked) awayOwners.set(s && Array.isArray(s.desks) && Array.isArray(s.panes) ? s : NOTHING_AWAY) },
      () => { if (n === asked) awayOwners.set(NOTHING_AWAY) },
    )
  }
  ask()
  return [
    ui.daemon.onEvent(AWAY_EVENT, ask),
    ...(ui.daemon.onConnected ? [ui.daemon.onConnected(ask)] : []),
    { dispose() { asked++; awayOwners.set(NOTHING_AWAY) } },
  ]
}
