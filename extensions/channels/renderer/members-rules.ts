// Whether the members' box beside (or on top of) the conversation is open as the pane takes a width, as pure rules.

export interface MembersBoxState {
  open: boolean
  /** The person opened or closed it herself: the width no longer decides. */
  touched: boolean
  /** The person has seen the pane: it was painted visible and its size settled (a hidden pane is never seen). */
  seen: boolean
}

/**
 * Until the pane is seen the width alone decides (open with room, closed without): a pane opened while the dock is still laying
 * out is first measured with the old width. Once seen, the width may open a closed box when room comes but never closes an open
 * one: narrowing only moves it on top of the conversation.
 */
export function membersOnWidth(s: MembersBoxState, width: number, topPx: number): MembersBoxState {
  if (width <= 0) return s
  const open = s.touched ? s.open : width >= topPx || (s.seen && s.open)
  return { open, touched: s.touched, seen: s.seen }
}

/**
 * A frame was painted with the pane at this width: the box it shows now is the one the person has seen. Not so while the layout
 * reaching to `right` overflows the window: the window already narrowed and the dock has yet to follow (measured 120 to 340 ms
 * later), so the width is the old one.
 */
export function membersOnPaint(s: MembersBoxState, width: number, topPx: number, right: number, windowWidth: number): MembersBoxState {
  const next = membersOnWidth(s, width, topPx)
  return width <= 0 || right > windowWidth + 1 ? next : { ...next, seen: true }
}
