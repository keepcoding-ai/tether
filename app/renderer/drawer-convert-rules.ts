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

/** What the person reads when the drawer's issues stayed behind. */
export const ISSUES_LEFT_BEHIND = 'As issues da gaveta não vieram para a mesa nova'

/** What taking the drawer's issues to the new desk needs. */
export interface RehomeSteps {
  /** Tells tetherd the desks there are now; resolves once it holds them, rejects when it did not take them. */
  tellDesks(): Promise<void>
  /** Asks the issues extension to move them. */
  rehome(): Promise<unknown>
  log(message: string): void
  /** A short line to the person. */
  tell(text: string): void
}

/**
 * The drawer's issues follow it to the new desk, in this order: tetherd refuses a desk it does not know, so it hears of the new
 * one first. A failure of either step is logged and told to the person; with no issues extension to answer (`unknown-request`)
 * it is only logged. Never rejects: the conversion itself already happened.
 */
export async function rehomeDrawerIssues(steps: RehomeSteps): Promise<void> {
  try {
    await steps.tellDesks()
    await steps.rehome()
  } catch (e) {
    const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown }
    steps.log(`tether: as issues da gaveta não foram para a mesa nova (${String(message ?? e)})`)
    if (code !== 'unknown-request') steps.tell(ISSUES_LEFT_BEHIND)
  }
}
