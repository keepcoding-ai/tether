// The surface of a channel tab's own bar: the "⋯" that holds the tab menu, and the pins the person takes from it (the bar is the
// menu's strip). The person's marks live in the app's preferences under the surface id, global to every channel. Pure: no DOM.
import type { ContextMenuSurface } from '../../../app/renderer/ext-api.ts'
import { EXT_ID } from '../manifest.ts'

/** The name of the surface inside the extension (the core keeps it as `ext:channels:pane-bar`). */
export const PANE_BAR_MENU = 'pane-bar'
export const PANE_BAR_SURFACE_ID = `ext:${EXT_ID}:${PANE_BAR_MENU}`
/** The plain name the quick-actions screen lists the surface by. */
export const PANE_BAR_SURFACE_LABEL = 'Canais: guia do canal'
/** The "⋯"'s menu: on the bar's surface, without the strip (the bar is the strip), with the rows' own pins as the preset. */
export const PANE_BAR_SURFACE: ContextMenuSurface = { menu: PANE_BAR_MENU, label: PANE_BAR_SURFACE_LABEL, strip: false, preset: true }
