// The member's menu and action bar as one surface of the app's menu system (the bar is the menu's strip of pins, the "⋯" opens the
// same menu). The person's marks (pin, star, hide) live in the app's preferences under the surface id, so a pin is global: it holds
// for every channel and every member, never per room. Pure: no DOM.
import type { ContextMenuSurface } from '../../../app/renderer/ext-api.ts'
import { EXT_ID } from '../manifest.ts'

/** The name of the member's surface inside the extension (the core keeps it as `ext:channels:member`). */
export const MEMBER_MENU = 'member'
export const MEMBER_SURFACE_ID = `ext:${EXT_ID}:${MEMBER_MENU}`
/** The plain name the quick-actions screen lists the surface by. */
export const MEMBER_SURFACE_LABEL = 'Canais: membro'

/** The surface of the member's menu: with its strip of pins (right button on a row) or without it (the bar's "⋯": the bar is the strip). */
export function memberSurface(strip: boolean): ContextMenuSurface {
  return { menu: MEMBER_MENU, preset: true, label: MEMBER_SURFACE_LABEL, ...(strip ? {} : { strip: false }) }
}

/** The pins that act with the members' box open: a toggle that opens nothing and that the same button takes back (the box's row shows it). */
export const MEMBER_IN_PLACE: ReadonlySet<string> = new Set(['channels.mute', 'channels.deafen'])

/** The stable row ids the bar's buttons carry (`data-id`), mapped to the `data-act` the pane and its tests know them by. */
export const MEMBER_ACT_OF_ROW: Readonly<Record<string, string>> = {
  'channels.mute': 'mute', 'channels.deafen': 'deafen', 'channels.remove': 'remove', 'channels.talk': 'talk',
}
