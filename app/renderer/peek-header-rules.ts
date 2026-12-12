// The ⤢ ("Espiar") of every pane's header, pure for the unit tests. It is ONE row of the header's action bar (tab-strip.ts),
// not a button of each pane type: whatever the active pane is, the header offers the quick view's large card for it, and the
// card behaves alike (opens over the work without changing the desk, Esc closes, the live pane is lent: a terminal keeps
// running and keeps the keyboard). The inventory is docs/inventory/peek.md.
import { paneLendPlan, type LendDeclaration } from './pane-loan-rules.ts'
import { PEEK_ID } from './tab-menu-basics.ts'

/** The id of the row: the same as the tab menu's "Espiar", so a person's pin of it and the header's row are one thing. */
export const PEEK_HEADER_ID = PEEK_ID
export const PEEK_HEADER_LABEL = 'Espiar'
/** The tooltip, the browser's words from the start. */
export const PEEK_HEADER_TIP = 'Visualizar esta guia grande (Esc fecha)'
export const PEEK_HEADER_ICON = 'arrows-out'

/** The types where the header offers no ⤢, with the reason (docs/inventory/peek.md): a blank "new tab" has nothing to see. */
const NO_PEEK_TYPES: ReadonlySet<string> = new Set(['empty'])

/** What the rule reads of the active pane. */
export interface HeaderPeekFacts {
  /** The pane's type id; undefined = no type knows the pane. */
  typeId: string | undefined
  /** The type's lending declaration (`peek`, `lend`/`takeBack`). */
  type: LendDeclaration | undefined
  /** The pane is the stand-in of a disabled extension's type (nothing alive to see). */
  placeholder?: boolean
}

/** Whether the header offers the ⤢ for the pane: a known, live type that lends (not `peek: 'none'`) and is not a blank tab or a stand-in. */
export function headerPeekOffered(f: HeaderPeekFacts): boolean {
  if (f.placeholder || !f.type || f.typeId === undefined || NO_PEEK_TYPES.has(f.typeId)) return false
  return paneLendPlan(f.type) !== 'none'
}

/** How the header opens the card: the live pane is lent even in view (no reload, no copy), as the browser's own ⤢ always did. */
export const HEADER_PEEK_OPTIONS = { lendVisible: true } as const

/** The menu row's "Espiar" (tab.peek) runs the header's gesture: the tab whose menu it is is in view, and without `lendVisible` the route is "reveal" (nothing opens). */
export function menuPeekRun(open: (paneId: string, opts: typeof HEADER_PEEK_OPTIONS) => void, paneId: string): () => void {
  return () => open(paneId, { ...HEADER_PEEK_OPTIONS })
}

/**
 * Whether an Esc pressed in the card's content closes it. A page (the browser's webview), a note or a preview has no use for
 * Esc, so it closes; a terminal's Esc is the program's (an agent's interrupt) and stays there, the card closing by its own
 * header, a click outside or Esc anywhere else on the card.
 */
export function escInContentCloses(lendVisible: boolean, typeId: string | undefined): boolean {
  return lendVisible && typeId !== 'terminal'
}
