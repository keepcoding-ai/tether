// The drawer's rules as pure data (unit-tested; main.ts wires them to the DOM). The drawer is a desk now (layout.ts
// DRAWER_DESK_ID, mounted by the DeskSet): going there and back is the toggle of return-place-rules.ts, and Esc is the
// programs' as on any desk. What is left here is the Esc rule of a card over the window (the peek card's) and the attention
// count of the drawer's button.
//   (the folder of the empty drawer's shell lives in drawer-cwd-rules.ts: it reads core/desk-habits, which the remote web
//   bundle, that takes this module through peek-rules, must not hold.)
import type { SlotKind } from '../../src/daemon/protocol.ts'

// ---------- Esc ----------

/** Two Esc within this many ms (in a shell at its prompt) close the card. */
export const DOUBLE_ESC_MS = 600

/**
 * What an Esc inside a card over the window means (the drawer's rule while it was a card; the peek card keeps it, peek-rules.ts):
 *   close  the card closes and the key is swallowed;
 *   arm    the key goes to the program as usual and counts as the first of a double Esc;
 *   pass   the key is the program's (or somebody else's): the card does nothing.
 *
 * Esc belongs to the programs: Claude uses it to interrupt (and twice to rewind), vim and less to leave a mode.
 *   - not in a terminal (the card's header, a button): Esc closes;
 *   - an agent (Claude, soul): never; the close button is the way out;
 *   - a shell on the alternate screen or with mouse tracking (vim, less, htop): never;
 *   - a shell at its prompt: the first Esc reaches the shell (harmless there), a second one within DOUBLE_ESC_MS closes.
 */
export interface EscInput {
  open: boolean
  /** A dialog, a menu or an editor field is up: its Esc is its own. */
  blocked: boolean
  focus: { in: 'chrome' } | { in: 'terminal'; kind: SlotKind; programOwnsScreen: boolean }
  now: number
  /** When the previous armed Esc happened. */
  lastEsc: number | undefined
}

export type EscAction = 'close' | 'arm' | 'pass'

export function escAction(input: EscInput): EscAction {
  if (!input.open || input.blocked) return 'pass'
  if (input.focus.in === 'chrome') return 'close'
  if (input.focus.kind !== 'shell' || input.focus.programOwnsScreen) return 'pass'
  return input.lastEsc !== undefined && input.now - input.lastEsc <= DOUBLE_ESC_MS ? 'close' : 'arm'
}

// ---------- attention ----------

/** How many panes finished / wait for the user, from their attention values (the drawer button's badge). */
export function countAttention(values: Iterable<'done' | 'waiting' | undefined>): { done: number; waiting: number } {
  const out = { done: 0, waiting: 0 }
  for (const v of values) { if (v === 'done') out.done++; else if (v === 'waiting') out.waiting++ }
  return out
}
