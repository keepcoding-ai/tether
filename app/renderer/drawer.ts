// The drawer as the window reads it. The drawer is a desk of the DeskSet (layout.ts DRAWER_DESK_ID): mounted outside the
// queue like a system desk, in its own layer of #dock, with the top bar, the side bars and the pads as on any desk. The ⚡
// (#btn-drawer), Ctrl+` and Ctrl+Shift+G take the window there and, again, back to the desk the person came from
// (return-place-rules.ts). It opens as a popup over that desk (special-desk-rules.ts): the desk below stays on screen, inert. This view only answers "which Desk is it" and "is it on screen", so the
// renderer's many places that ask that (new panes, the move dialog, the peek card) need no map of their own.
import type { Desk } from './desk.ts'
import type { DeskSet } from './desk-set.ts'
import { DRAWER_DESK_ID } from './layout.ts'

export interface DrawerView {
  /** The drawer's desk id. */
  readonly id: string
  /** The drawer's Desk (mounted by the DeskSet; never keep a reference across a layout load). */
  readonly desk: Desk
  /** The drawer is the desk on screen. */
  readonly isOpen: boolean
  /** Its Desk is mounted (false only in the middle of a layout load, while the set remounts every desk). */
  readonly mounted: boolean
}

/**
 * The drawer `id` of a DeskSet, read live: the set remounts its desks on every load. `id` may be a function: the window's
 * "the drawer" is the active one of four (drawers-rules.ts ActiveDrawer), read anew on every access.
 */
export function drawerView(desks: DeskSet, id: string | (() => string) = DRAWER_DESK_ID): DrawerView {
  const idNow = typeof id === 'function' ? id : () => id
  return {
    get id(): string { return idNow() },
    get desk(): Desk {
      const at = idNow()
      const d = desks.desk(at)
      if (!d) throw new Error(`drawer ${at} is not mounted`)
      return d
    },
    get isOpen(): boolean { return desks.activeDeskId === idNow() },
    get mounted(): boolean { return desks.desk(idNow()) !== undefined },
  }
}
