// What the person's screen tells the daemon so a verb can say "essas" and "this board": the board she touched last, and what she has
// chosen in each list (the ids only while there are 20 or fewer: above that the agent asks, so the count is all that is needed).
// Memory only, never on disk. An entry is made at a change of the choice (never at a repaint), bounded by the boards that have a
// choice now, and goes with the connection that sent it.
import { ASK_ABOVE } from '../many-rules.ts'

export interface Chosen { ids: string[]; n: number }

export class Focus {
  #last: string | undefined
  readonly #choices = new Map<string, { conn: number | undefined; ids: string[]; n: number }>()

  /** The board the person touched last (a gesture of hers on it, or its choice). */
  get last(): string | undefined { return this.#last }
  touch(board: string): void { this.#last = board }

  /** The choice of one board, as the screen says it now (empty: nothing is chosen). */
  choose(board: string, conn: number | undefined, ids: readonly string[], n: number): void {
    this.#last = board
    if (n <= 0) this.#choices.delete(board)
    else this.#choices.set(board, { conn, ids: n <= ASK_ABOVE ? [...ids] : [], n })
  }

  /** What is chosen in this board, in the order of the list; undefined when nothing is. */
  chosenIn(board: string): Chosen | undefined {
    const c = this.#choices.get(board)
    return c ? { ids: [...c.ids], n: c.n } : undefined
  }

  /** The connection closed: its choices go (nobody sees them any more). */
  dropConn(conn: number): void {
    for (const [b, c] of this.#choices) if (c.conn === conn) this.#choices.delete(b)
  }

  /** The board is gone. */
  forget(board: string): void {
    this.#choices.delete(board)
    if (this.#last === board) this.#last = undefined
  }

  get size(): number { return this.#choices.size }
}
