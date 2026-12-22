// "Converter gaveta em mesa", as rules (no DOM): everything a drawer holds becomes a new common desk, the same arrangement,
// the processes untouched (guide-exits.ts wholeDeskUnit moves it; main.ts convertDrawer runs it). Before it, a field asks the
// new desk's name, prefilled with the default and fully selected: Enter takes what is typed (nothing typed = the default),
// Esc changes nothing. An empty drawer has nothing to convert: the command is unavailable and the menu row disabled.
import { cleanDeskName } from './desks.ts'
import { isEmptyDrawer } from './drawers-rules.ts'

/** The command's id (palette, CLI) and its title. */
export const CONVERT_DRAWER_COMMAND = 'drawer.convert-to-desk'
export const CONVERT_DRAWER_TITLE = 'Converter gaveta em mesa'
/** The row of the drawer pill's menu (the ⋯ and the right click). */
export const CONVERT_DRAWER_ROW = 'Converter em mesa'
/** The field's label and the name it starts with. */
export const CONVERTED_DESK_LABEL = 'Nome da nova mesa'
export const CONVERTED_DESK_DEFAULT = 'Da gaveta'

/** The drawer can be converted: it holds something other than the "Vazio" pane. */
export function canConvertDrawer(paneIds: readonly string[]): boolean {
  return !isEmptyDrawer(paneIds)
}

/** The name the new desk takes from what the person typed: cleaned as any desk name; nothing left is the default. */
export function convertedDeskName(typed: string): string {
  return cleanDeskName(typed) ?? CONVERTED_DESK_DEFAULT
}

/** What a key in the name field does: Enter confirms, Esc cancels, anything else is typing. */
export function nameFieldKey(key: string): 'confirm' | 'cancel' | undefined {
  return key === 'Enter' ? 'confirm' : key === 'Escape' ? 'cancel' : undefined
}
