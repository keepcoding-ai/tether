// A system desk's owner may give the desk's "+" (and Ctrl+Shift+T) its own meaning: the Browser desk opens a browser tab, not
// the generic empty pane (which the "no intruders" rule would then throw out to another desk). Absent a hook, nothing changes.

/** The owner's "new tab" for `deskId`, when the desk is a system desk that declared one; otherwise the generic empty pane is right. */
export function systemNewTabOf(deskId: string | undefined, hooks: ReadonlyMap<string, () => void>): (() => void) | undefined {
  return deskId === undefined ? undefined : hooks.get(deskId)
}
