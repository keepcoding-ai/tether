// What the screens watch: the boards open (and shown) in some connection. A board nobody watches costs nothing; for the watched
// ones, ONE listener on the issues' changes (taken when the first board is watched, let go when the last one is) tests the
// changed summary against each watched board's filter, in memory: no disk, no timer, no scan of the issues. For that each watched
// board keeps the ids it shows (built once, from the issues' own memory index, when the watch begins and when its filter
// changes), so "enters", "moves within" and "leaves" are told apart without asking anybody. The event is
// `board-issue` { board, id, summary?, from? }: with `summary` the issue is in the board (new or changed), without it, it left;
// `from` is the stage it was in for this board before (none: it is new to the board), so a screen that never loaded the card can
// still keep its stage totals.
//
// A watch is a (connection, board) pair, not a count: the window's client sends it once however many panes show the board, a
// repeated one is a no-op, and `unwatch` removes the pair. `dropConn` lets all of a connection's watches go.
import type { IssuesDoor } from '../../issues/daemon.ts'
import type { IssueEvent, Summary } from '../../issues/schema.ts'
import { passes, type Env, type Filter, type Stage } from '../filter-rules.ts'
import type { BoardRecord } from '../schema.ts'
import { scanIds } from './listing.ts'

export interface WatchDeps {
  door: Pick<IssuesDoor, 'list' | 'onChange'>
  board(id: string): BoardRecord | undefined
  emit(name: string, payload: unknown): void
  now(): number
  log(msg: string): void
  /** Where a slot works (the `dir` condition); absent: no folder is known. */
  env?: Env
}

interface Watched {
  id: string
  filter: Filter
  sig: string
  /** The connections that watch the board. */
  conns: Set<number>
  /** The ids the board shows; undefined while it is being built. */
  members: Map<string, Stage> | undefined
  /** What changed while the ids were being built, told in order afterwards. */
  pending: IssueEvent[]
  /** A newer build voids an older one. */
  gen: number
}

export class Watches {
  readonly #deps: WatchDeps
  readonly #by = new Map<string, Watched>()
  readonly #ofConn = new Map<number, Set<string>>()
  #off: (() => void) | undefined
  #disposed = false

  constructor(deps: WatchDeps) { this.#deps = deps }

  /** How many boards are watched (the work of a change is this many tests). */
  get size(): number { return this.#by.size }

  watch(id: string, conn: number): void {
    if (this.#disposed) return
    let w = this.#by.get(id)
    if (!w) {
      const board = this.#deps.board(id)
      if (!board) return
      w = { id, filter: board.filter, sig: JSON.stringify(board.filter), conns: new Set(), members: undefined, pending: [], gen: 0 }
      this.#by.set(id, w)
      this.#off ??= this.#deps.door.onChange((e) => { this.#heard(e) })
      void this.#build(w)
    }
    w.conns.add(conn)
    let mine = this.#ofConn.get(conn)
    if (!mine) this.#ofConn.set(conn, mine = new Set())
    mine.add(id)
  }

  unwatch(id: string, conn: number): void {
    const w = this.#by.get(id)
    if (!w || !w.conns.has(conn)) return
    this.#release(id, w, conn)
  }

  /** The connection is gone: every watch of it goes with it. */
  dropConn(conn: number): void {
    const mine = this.#ofConn.get(conn)
    if (!mine) return
    for (const id of [...mine]) { const w = this.#by.get(id); if (w) this.#release(id, w, conn) }
    this.#ofConn.delete(conn)
  }

  /** The record changed (or is gone): a new filter builds the ids again, a gone board is let go. */
  boardChanged(id: string, board: BoardRecord | undefined): void {
    const w = this.#by.get(id)
    if (!w) return
    if (!board) { this.#drop(id, w); return }
    const sig = JSON.stringify(board.filter)
    if (sig === w.sig) return
    w.filter = board.filter
    w.sig = sig
    void this.#build(w)
  }

  /** The issues' record opened: what each watched board shows is built again, and its screens read it again. */
  again(): void {
    for (const [id, w] of this.#by) {
      void this.#build(w)
      this.#deps.emit('board', { id, board: this.#deps.board(id), again: true })
    }
  }

  dispose(): void {
    this.#disposed = true
    this.#off?.()
    this.#off = undefined
    this.#by.clear()
    this.#ofConn.clear()
  }

  #release(id: string, w: Watched, conn: number): void {
    w.conns.delete(conn)
    this.#ofConn.get(conn)?.delete(id)
    if (this.#ofConn.get(conn)?.size === 0) this.#ofConn.delete(conn)
    if (w.conns.size === 0) this.#drop(id, w)
  }

  #drop(id: string, w: Watched): void {
    w.gen++
    this.#by.delete(id)
    for (const c of w.conns) { this.#ofConn.get(c)?.delete(id); if (this.#ofConn.get(c)?.size === 0) this.#ofConn.delete(c) }
    w.conns.clear()
    if (this.#by.size === 0) { this.#off?.(); this.#off = undefined }
  }

  async #build(w: Watched): Promise<void> {
    const gen = ++w.gen
    w.members = undefined
    w.pending = []
    let ids: Map<string, Stage>
    try { ids = await scanIds(this.#deps.door, w.filter, this.#deps.now(), this.#deps.env) } catch (e) { this.#deps.log(`quadros: não consegui montar o que o quadro mostra: ${(e as Error).message}`); ids = new Map() }
    if (w.gen !== gen) return
    w.members = ids
    const pending = w.pending
    w.pending = []
    for (const e of pending) this.#apply(w.id, w, e)
  }

  #heard(e: IssueEvent): void {
    for (const [id, w] of this.#by) {
      if (w.members === undefined) w.pending.push(e)
      else this.#apply(id, w, e)
    }
  }

  #apply(board: string, w: Watched, e: IssueEvent): void {
    const members = w.members!
    const s: Summary | undefined = e.summary
    const from = members.get(e.id)
    if (s && passes(w.filter, s, this.#deps.now(), undefined, this.#deps.env)) {
      members.set(e.id, s.stage)
      this.#deps.emit('board-issue', { board, id: e.id, summary: s, ...(from ? { from } : {}) })
    } else if (from) {
      members.delete(e.id)
      this.#deps.emit('board-issue', { board, id: e.id, from })
    }
  }
}
