// Driving the tether's select button (app/renderer/select-button.ts) from a test: click the button, pick a row of its menu.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import type { ElectronApplication, Locator, Page } from 'playwright-core'
import { fontOf } from '../../app/shared/terminal-theme.ts'

/** The label on a select button. */
export const selectText = (button: Locator): Promise<string> => button.locator('.tsel-t').innerText()

/** With TETHER_SHOT_DIR set: the window with this select open, dark and light. The scheme it had comes back. */
export async function shootSelect(page: Page, button: Locator, name: string): Promise<void> {
  const dir = process.env.TETHER_SHOT_DIR
  if (!dir) return
  const was = await page.locator('html').getAttribute('data-theme')
  const paint = (scheme: string): Promise<unknown> => page.locator('html').evaluate((h, s) => { (h as unknown as { dataset: Record<string, string> }).dataset.theme = s }, scheme)
  for (const scheme of ['dark', 'light']) {
    await paint(scheme)
    // As a click finds it: without the keyboard's ring.
    await button.evaluate(b => { (b as unknown as { blur(): void }).blur() })
    await button.click()
    await page.locator('#ctx-menu.tsel-menu').waitFor()
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(dir, `${name}-${scheme}.png`) })
    await page.keyboard.press('Escape')
    await page.locator('#ctx-menu').waitFor({ state: 'detached' })
  }
  if (was) await paint(was)
}

/** The open list lies inside the window, is what the pointer hits at its middle and first row (nothing over it), and has the focus. */
export async function assertOnTop(page: Page): Promise<void> {
  const seen = await page.locator('#ctx-menu.tsel-menu').evaluate(node => {
    type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number }
    type Node = { getBoundingClientRect(): Box; contains(n: unknown): boolean; querySelector(s: string): Node | null }
    type Win = { innerWidth: number; innerHeight: number; document: { elementFromPoint(x: number, y: number): unknown; activeElement: unknown } }
    const w = globalThis as unknown as Win
    const el = node as unknown as Node
    const hits = (b: Box): boolean => el.contains(w.document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))
    const r = el.getBoundingClientRect()
    return {
      inside: r.left >= 0 && r.top >= 0 && r.right <= w.innerWidth && r.bottom <= w.innerHeight,
      middle: hits(r), first: hits(el.querySelector('[role=menuitemradio]')!.getBoundingClientRect()), focus: el.contains(w.document.activeElement),
    }
  })
  assert.deepEqual(seen, { inside: true, middle: true, first: true, focus: true }, 'the list is inside the window, over everything, with the focus')
}

/** The window's content at this size, once its layout has settled. */
export async function resizeTo(app: ElectronApplication, page: Page, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, s) => {
    const w = BrowserWindow.getAllWindows()[0]!
    w.setMinimumSize(300, 240)
    w.setContentSize(s.width, s.height)
  }, { width, height })
  const read = (): Promise<string> => page.evaluate(() => { const w = globalThis as unknown as { innerWidth: number; innerHeight: number }; return `${w.innerWidth}x${w.innerHeight}` })
  let last = ''
  for (let same = 0, i = 0; same < 4 && i < 50; i++) {
    const now = await read()
    same = now === last ? same + 1 : 0
    last = now
    await page.waitForTimeout(100)
  }
}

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
