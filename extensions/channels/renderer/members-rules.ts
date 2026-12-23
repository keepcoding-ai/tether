// Whether the members' box beside (or on top of) the conversation is open as the pane takes a width, as pure rules.

export interface MembersBoxState {
  open: boolean
  /** The person opened or closed it herself: the width no longer decides. */
  touched: boolean
  /** The pane has had a size before (a hidden pane has none). */
  measured: boolean
}

/**
 * The width decides how a pane starts (open with room, closed without) and may open a closed box when room comes; it never
 * closes an open one: narrowing only moves it on top of the conversation.
 */
export function membersOnWidth(s: MembersBoxState, width: number, topPx: number): MembersBoxState {
  if (width <= 0) return s
  const open = s.touched ? s.open : width >= topPx || (s.measured && s.open)
  return { open, touched: s.touched, measured: true }
}
