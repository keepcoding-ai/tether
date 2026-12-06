// Which agent panes are mid-turn, for the "pensando" line of the channels (the tether's own state; the agent sends nothing).
import type { Disposable, TetherUi } from '../../../app/renderer/ext-api.ts'
import type { ChannelHost } from './host.ts'

/** Delay that gathers a burst of tree changes into one read of who is busy (one timer for the whole tether, not one per pane or agent). */
export const BUSY_COALESCE_MS = 150

/**
 * Which agent panes are mid-turn, from the tree the app already keeps (`desks.tree()`, pane `busy`). It listens to the tree only
 * while some channel view listens to it, reads the tree once per burst (one timer for all views) and tells its listeners only
 * when the set of busy panes changed.
 */
export function createBusyBoard(ui: TetherUi, delay = BUSY_COALESCE_MS): NonNullable<ChannelHost['busy']> {
  const listeners = new Set<() => void>()
  let busy = new Set<string>()
  let sub: Disposable | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const read = (): Set<string> => {
    const now = new Set<string>()
    try {
      for (const d of ui.desks.tree().desks) for (const p of d.panes) if (p.busy === true) now.add(p.id)
    } catch { /* the desks do not exist yet */ }
    return now
  }
  const same = (a: Set<string>, b: Set<string>): boolean => a.size === b.size && [...a].every(x => b.has(x))
  const settle = (): void => {
    timer = undefined
    const now = read()
    if (same(now, busy)) return
    busy = now
    for (const l of [...listeners]) l()
  }
  return {
    // A member's id is its slot id; the tree speaks of panes, and `agents.get` says which one.
    is: id => busy.has(ui.agents.get(id)?.paneId ?? id),
    onDidChange(listener) {
      listeners.add(listener)
      if (!sub) {
        busy = read()
        sub = ui.desks.onDidChangeTree(() => { timer ??= setTimeout(settle, delay) })
      }
      return {
        dispose() {
          listeners.delete(listener)
          if (listeners.size > 0) return
          sub?.dispose(); sub = undefined
          if (timer !== undefined) { clearTimeout(timer); timer = undefined }
        },
      }
    },
  }
}
