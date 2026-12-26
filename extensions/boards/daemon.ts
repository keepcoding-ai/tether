// The boards extension in tetherd: the agents' verbs (daemon/verbs.ts, the same operations as the requests) and the records (daemon/store.ts, opened once tetherd owns its pipe: the CLI and Electron main
// activate this only to read the manifests and never open it), the screen's requests (daemon/requests.ts) and the two events the
// screen draws from: `board` { id, board?, again? } at each change of a record (gone when absent; `again`: only its issues are to be read again) and `board-issue` { board, id, summary? }
// for the boards a connection watches (daemon/watching.ts). It reads the issues through their door; it writes in them only the person's own
// acts on a request (daemon/ops.ts `actOnIssue`), for a gesture of hers in the list, never on its own.
// The boards go to her other machines by daemon/travel.ts, whose state is the event `travel` (and the request of the same name).
// Nothing here runs when the module loads, nothing when no board is watched, and nothing on a clock but the 2 s of the order notice
// (daemon/order-notice.ts), which exists only between someone moving the order of a delivered list and the notice.
import { slotIsLive, slotTitle } from '../../app/shared/agent-info.ts'
import { toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { issuesReady } from '../issues/daemon.ts'
import { manyOf } from './away-refs.ts'
import type { Env } from './filter-rules.ts'
import type { BoardDoor, BoardsCtx } from './daemon/ops.ts'
import { Focus } from './daemon/focus.ts'
import { createOrderNotices, type OrderNotices } from './daemon/order-notice.ts'
import { registerBoardRequests } from './daemon/requests.ts'
import { openBoardsStore } from './daemon/store.ts'
import { registerBoardVerbs } from './daemon/verbs.ts'
import { openBoardTravel, type BoardTravel, type TravelKindState } from './daemon/travel.ts'
import { Watches } from './daemon/watching.ts'
import { kindOf } from '../sync/travels.ts'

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
  let orders: OrderNotices | undefined
  let travel: BoardTravel | undefined
  let offSettings: IDisposable | undefined
  const focus = new Focus()
  return [
    api.onStarted(() => {
      if (disposed) return
      const doorReady = doorOf()
      if (!doorReady) { reject(new Error('o registro das issues não está ativo: ligue as Issues para usar os Quadros')); return }
      const store = openBoardsStore({ io: api.io, home: api.home, log: (m) => api.log(m) })
      // The project of an issue is the folder of its owner's slot: the daemon's slots know it (fixed for the slot's life).
      const env: Env = { folderOf: (slot) => { try { const s = api.slots.get(slot); return s ? (s.folder ?? s.cwd) : undefined } catch { return undefined } } }
      const names = (slot: string): string => { try { const s = api.slots.get(slot); return s ? slotTitle(s) : slot } catch { return slot } }
      // An agent by slot id, else by a name only one live agent has: what the verbs mean by "knot".
      const agents = (ref: string): { id: string; name: string } | undefined => {
        try {
          const byId = api.slots.get(ref)
          if (byId && byId.kind !== 'shell') return { id: byId.slotId, name: slotTitle(byId) }
          const named = api.slots.list().filter((s) => s.kind !== 'shell' && slotIsLive(s) && slotTitle(s) === ref)
          return named.length === 1 ? { id: named[0]!.slotId, name: slotTitle(named[0]!) } : undefined
        } catch { return undefined }
      }
      Promise.all([store.ready, doorReady]).then(([, door]) => {
        if (disposed) return
        const w = watches = new Watches({ door, board: (id) => store.get(id), emit: (n, p) => { api.events.emit(n, p, { to: 'person' }) }, now, log: (m) => api.log(m), env })
        orders = createOrderNotices({ delivery: api.delivery, reader: { door, now, env }, board: (id) => store.get(id), log: (m) => api.log(m) })
        const offOpen = door.onOpen?.(() => { w.again(); orders?.again() })
        const offBoards = store.onChange((id, board) => {
          api.events.emit('board', board ? { id, board } : { id }, { to: 'person' })
          w.boardChanged(id, board)
          if (!board) { orders?.forget(id); focus.forget(id) }
        })
        stop = () => { offOpen?.(); offBoards() }
        // A tether without the synced folder keeps the boards here, as always.
        const { synced, desks, settings } = api as Partial<TetherDaemon>
        if (synced && desks) {
          const kind = (): TravelKindState => kindOf(settings?.get<unknown>('extensions'), 'boards')
          const t = travel = openBoardTravel({
            io: api.io, home: api.home, synced, store, desks, now, log: (m) => api.log(m),
            kind,
            agentName: (slot) => { const n = names(slot); return n === slot ? undefined : n },
            changed: (before, after) => { orders?.touch(before, after) },
            emit: (state) => { api.events.emit('travel', state, { to: 'person' }) },
          })
          // Her answer may come by the sync, with no screen to ask for a look. A tether before API 1.23 tells nothing: there the screen asks.
          let was = kind()
          offSettings = settings?.onDidChange?.(() => {
            const is = kind()
            if (is === was) return
            was = is
            t.settingChanged()
          })
        }
        resolve({ manyDesks: (name) => manyOf(desks?.map()?.desks ?? [])(name), store, door, watches: w, now, env, names, agents, focus, orders, ...(api.delivery ? { delivery: api.delivery } : {}), ...(travel ? { travel } : {}) })
      }, (e: unknown) => { api.log(`o registro dos quadros não abriu: ${(e as Error).message}`); reject(e as Error) })
    }),
    ...registerBoardRequests(api, ready),
    ...registerBoardVerbs(api, ready),
    api.requests.onConnClosed((conn) => { watches?.dropConn(conn); focus.dropConn(conn) }),
    toDisposable(() => { disposed = true; stop?.(); offSettings?.dispose(); travel?.dispose(); watches?.dispose(); orders?.dispose() }),
  ]
}

export function activate(api: TetherDaemon): IDisposable[] {
  return wire(api, issuesReady)
}
