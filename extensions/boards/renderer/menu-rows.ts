// The menu of a row of the list as rows: what it holds follows the row and the choice (a pure function the screen and the guard
// share). The blocks are the table's (menu-groups.ts inBlocks): answer | order and choose | tags, desk, owner | suspend. With the
// issues' acts on and one row in hand only `ownRows` is used, inside the issue's menu.
import type { ContextMenuRow } from '../../../app/renderer/ext-api.ts'
import { inBlocks } from './menu-groups.ts'

export interface RowMenuView {
  /** The issue waits for the person: the word is "Responder" with a question, else "Conferir". */
  waits?: { questions: number }
  /** The list is sorted by a column: the order cannot be carried, it can be kept or given back. */
  sorted: boolean
  canTop: boolean
  canEnd: boolean
  /** The row is one of the chosen ones, and how many are chosen. */
  batch: boolean
  n: number
  canSuspend: boolean
}

export interface RowMenuActs {
  answer(): void
  keepSort(): void
  backOwn(): void
  putFirst(): void
  putLast(): void
  choose(): void
  pick(kind: 'tag' | 'desk' | 'owner'): void
  suspend(): void
}

/** The row's own acts, the ones the issue's menu has no row for: answer, the order, choose. */
export function ownRows(v: RowMenuView, a: RowMenuActs): ContextMenuRow[] {
  const rows: ContextMenuRow[] = []
  if (v.waits) rows.push({ id: 'boards.answer', icon: 'question', label: v.waits.questions > 0 ? 'Responder' : 'Conferir', dynamic: true, run: () => { a.answer() } })
  if (v.sorted) {
    rows.push({ id: 'boards.keep-sort', icon: 'sort-ascending', label: 'Guardar como minha ordem', dynamic: true, run: () => { a.keepSort() } })
    rows.push({ id: 'boards.back-own', icon: 'arrow-line-up', label: 'Voltar à minha ordem', dynamic: true, run: () => { a.backOwn() } })
  } else {
    if (v.canTop) rows.push({ id: 'boards.put-first', icon: 'arrow-line-up', label: 'Pôr em primeiro', dynamic: true, run: () => { a.putFirst() } })
    if (v.canEnd) rows.push({ id: 'boards.put-last', icon: 'arrow-line-down', label: 'Pôr no fim', dynamic: true, run: () => { a.putLast() } })
  }
  rows.push({ id: 'boards.choose', icon: 'check', label: v.batch ? 'Soltar' : 'Escolher', hint: 'Espaço', dynamic: true, run: () => { a.choose() } })
  return rows
}

/** The whole menu of the board's own: the row's acts and what is set on it, one or all the chosen. */
export function rowMenuRows(v: RowMenuView, a: RowMenuActs): ContextMenuRow[] {
  const rows = ownRows(v, a)
  const n = v.n
  rows.push({ id: 'boards.tags', icon: 'tag', label: n > 1 ? `Etiquetas das ${n}…` : 'Etiquetas…', hint: 'T', dynamic: true, run: () => { a.pick('tag') } })
  rows.push({ id: 'boards.desk', icon: 'monitor', label: n > 1 ? `Mesa das ${n}…` : 'Mesa…', hint: 'D', dynamic: true, run: () => { a.pick('desk') } })
  rows.push({ id: 'boards.owner', icon: 'robot', label: n > 1 ? `Quem dirige das ${n}…` : 'Quem dirige…', hint: 'O', dynamic: true, run: () => { a.pick('owner') } })
  if (v.canSuspend) rows.push({ id: 'boards.suspend', icon: 'pause', label: n > 1 ? `Suspender as ${n}…` : 'Suspender…', dynamic: true, run: () => { a.suspend() } })
  return inBlocks(rows)
}
