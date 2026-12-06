// How a pad's bar with tabs gives up room, pure and unit-tested (the DOM side is tab-strip.ts, in its pad mode).
//
// A pad that holds panes shows their tabs where the other pads show their name. Short of room the bar gives way one step
// at a time, and takes it back in the reverse order when the room returns:
//   1. the tabs shrink, down to a least width (CSS: they share what the pins leave);
//   2. the pins drop their text, 3. the pins leave to the "⋯" (the action bar's own order, shared/actions/bar.ts);
//   4. the inactive tabs leave to the "+N", from the end of the strip to its start;
//   5. the "+" leaves to the "⋯";
//   6. the active tab shrinks under the least width.
// The active tab, the "+N" (while a tab is out), the "⋯" and the X never leave.
// The rule works on widths the DOM read once: it never asks the page whether something fits, so a pass is one read of
// the widths and one write of the result, however many tabs there are.

/** The least width of a tab in a pad's bar (styles.css `.pad-tabs .dv-tab`). */
export const PAD_TAB_MIN = 84
/** The least width of the active tab once it is the last thing that can give (styles.css `.pad-tabs .dv-tab.tab-alone`). */
export const PAD_TAB_TINY = 44

export interface PadTabsWidths {
  /** The least width of a tab. */
  min: number
  /** The "+N" button. */
  more: number
  /** The "+" button. */
  plus: number
}

/**
 * The room the pins may take (steps 2 and 3): what the bar has after its fixed end (`fixed`: the "⋯", the X and whatever
 * else never leaves) and after every tab at its least width with the "+" beside them. While the tabs are wider than
 * their least this is more than the pins need, so no pin gives way before the tabs have shrunk (step 1 first); below it
 * the pins give way with every tab still in the bar (steps 2 and 3 before step 4).
 */
export function padPinsRoom(bar: number, fixed: number, tabs: number, w: PadTabsWidths): number {
  return Math.max(0, bar - fixed - tabs * w.min - (tabs > 0 ? w.plus : 0))
}

export interface PadTabsPlan {
  /** The tabs that stay in the bar, in the strip's order. */
  visible: string[]
  /** The tabs the "+N" lists, in the strip's order. */
  hidden: string[]
  /** Whether the "+" stays in the bar (out: it is a row of the "⋯"). */
  plus: boolean
  /** The active tab is the last thing left to give: it may shrink under the least width. */
  activeShrinks: boolean
}

/**
 * Steps 4 to 6, for the `room` the tabs, the "+N" and the "+" share (what the pins left: this runs after them). Every
 * tab that fits at its least width stays; the others leave from the end to the start, the active one never; with only
 * the active tab left the "+" leaves; and only then the active tab shrinks. A strip with no active tab keeps its first.
 */
export function padTabsPlan(order: readonly string[], active: string | undefined, room: number, w: PadTabsWidths): PadTabsPlan {
  const n = order.length
  if (n === 0) return { visible: [], hidden: [], plus: true, activeShrinks: false }
  const kept = active !== undefined && order.includes(active) ? active : order[0]!
  const others = order.filter(id => id !== kept)
  const plan = (count: number, plus: boolean, activeShrinks: boolean): PadTabsPlan => {
    const stay = new Set<string>([kept, ...others.slice(0, count - 1)])
    return { visible: order.filter(id => stay.has(id)), hidden: order.filter(id => !stay.has(id)), plus, activeShrinks }
  }
  const need = (count: number, plus: boolean): number => count * w.min + (count < n ? w.more : 0) + (plus ? w.plus : 0)
  for (let count = n; count >= 1; count--) if (need(count, true) <= room) return plan(count, true, false)
  if (need(1, false) <= room) return plan(1, false, false)
  return plan(1, false, true)
}
