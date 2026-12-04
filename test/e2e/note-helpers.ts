// Helpers for note e2e: "Nova nota" always creates a `.md`, which the markdown engine edits. A test whose subject is
// the Monaco editor renames the note to a file that stays on Monaco (the rename swaps the engine in place).
import type { Page } from 'playwright-core'

declare const window: { __tether: { note(id: string): { path: string } | undefined } }

/** Renames a note through its tab (double click, type, Enter) and waits for the new path. `name` carries its extension. */
export async function renameNoteTab(page: Page, id: string, name: string): Promise<void> {
  const tab = page.locator(`.tether-tab[data-pane-type="note"][data-slot="${id}"]`)
  await tab.dblclick()
  const input = tab.locator('input.rename')
  await input.waitFor()
  await input.fill(name)
  await input.press('Enter')
  await page.waitForFunction(([id, name]) => (window.__tether.note(id!)?.path ?? '').toLowerCase().endsWith(name!.toLowerCase()), [id, name] as const)
}
