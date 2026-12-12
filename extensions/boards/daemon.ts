// The boards extension in tetherd: the agents' verbs (daemon/verbs.ts, the same operations as the requests) and the records (daemon/store.ts, opened once tetherd owns its pipe: the CLI and Electron main
// activate this only to read the manifests and never open it), the screen's requests (daemon/requests.ts) and the two events the
// screen draws from: `board` { id, board? } at each change of a record (gone when absent) and `board-issue` { board, id, summary? }
// for the boards a connection watches (daemon/watching.ts). It reads the issues through their door; it writes in them only the person's own
// acts on a request (daemon/ops.ts `actOnIssue`), for a gesture of hers in the list, never on its own.
// Nothing here runs when the module loads, nothing when no board is watched, and nothing on a clock.
import { slotTitle } from '../../app/shared/agent-info.ts'
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { issuesReady } from '../issues/daemon.ts'
import type { Env } from './filter-rules.ts'
import type { BoardDoor, BoardsCtx } from './daemon/ops.ts'
import { registerBoardRequests } from './daemon/requests.ts'
import { openBoardsStore } from './daemon/store.ts'
import { registerBoardVerbs } from './daemon/verbs.ts'
import { Watches } from './daemon/watching.ts'

export { manifest } from './manifest.ts'

type DoorOf = () => Promise<BoardDoor> | undefined

/** The extension over a way to get the issues' door (the real one is `issuesReady`; the tests give a fake). */
export function wire(api: TetherDaemon, doorOf: DoorOf, now: () => number = Date.now): IDisposable[] {
  let resolve!: (c: BoardsCtx) => void
  let reject!: (e: Error) => void
  const ready = new Promise<BoardsCtx>((res, rej) => { resolve = res; reject = rej })
  ready.catch(() => {}) // a request that waits for it hears the reason; nobody else needs to
  let disposed = false
  let stop: (() => void) | undefined
  let watches: Watches | undefined
  return [
    api.onStarted(() => {
      if (disposed) return
      const doorReady = doorOf()
      if (!doorReady) { reject(new Error('o registro das issues não está ativo: ligue as Issues para usar os Quadros')); return }
      const store = openBoardsStore({ io: api.io, home: api.home, log: (m) => api.log(m) })
      // The project of an issue is the folder of its owner's slot: the daemon's slots know it (fixed for the slot's life).
      const env: Env = { folderOf: (slot) => { try { const s = api.slots.get(slot); return s ? (s.folder ?? s.cwd) : undefined } catch { return undefined } } }
      const names = (slot: string): string => { try { const s = api.slots.get(slot); return s ? slotTitle(s) : slot } catch { return slot } }
      Promise.all([store.ready, doorReady]).then(([, door]) => {
        if (disposed) return
        const w = watches = new Watches({ door, board: (id) => store.get(id), emit: (n, p) => { api.events.emit(n, p, { to: 'person' }) }, now, log: (m) => api.log(m), env })
        stop = store.onChange((id, board) => {
          api.events.emit('board', board ? { id, board } : { id }, { to: 'person' })
          w.boardChanged(id, board)
        })
        resolve({ store, door, watches: w, now, env, names, ...(api.delivery ? { delivery: api.delivery } : {}) })
      }, (e: unknown) => { api.log(`o registro dos quadros não abriu: ${(e as Error).message}`); reject(e as Error) })
    }),
    ...registerBoardRequests(api, ready),
    ...registerBoardVerbs(api, ready),
    api.requests.onConnClosed((conn) => watches?.dropConn(conn)),
    toDisposable(() => { disposed = true; stop?.(); watches?.dispose() }),
  ]
}

export function activate(api: TetherDaemon): IDisposable[] {
  return wire(api, issuesReady)
}
