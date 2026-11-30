// Driving the tether's select button (app/renderer/select-button.ts) from a test: click the button, pick a row of its menu.
import type { Locator, Page } from 'playwright-core'
import { fontOf } from '../../app/shared/terminal-theme.ts'

/** The label on a select button. */
export const selectText = (button: Locator): Promise<string> => button.locator('.tsel-t').innerText()

/** The terminal font's select, in "Tema do tether…": picks the font with this id. */
export async function pickFont(page: Page, id: string): Promise<void> {
  await pickOption(page, page.locator('#term-font'), fontOf(id).label)
}

/** Opens the select's menu with a click and picks the row with this exact label. */
export async function pickOption(page: Page, button: Locator, label: string): Promise<void> {
  await button.click()
  await page.locator('#ctx-menu').waitFor()
  const exact = new RegExp('^\\s*' + label.replace(/\W/g, '\\$&') + '\\s*$')
  await page.locator('#ctx-menu li[role^=menuitem]', { hasText: exact }).first().click()
  await page.locator('#ctx-menu').waitFor({ state: 'detached' })
}
