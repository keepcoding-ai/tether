// Helpers for tests that use the tab's context menu (#ctx-menu): its root groups rows in submenus that open on hover.
import type { Locator, Page } from 'playwright-core'

/** The row labelled `label` anywhere in the open #ctx-menu, its submenu opened first (hover, like the person) when it lives in one. */
export async function revealCtxItem(page: Page, label: string): Promise<Locator> {
  // The row whose own text is the label (a submenu row's text also holds its children's).
  const own = `li[@role='menuitem' or @role='menuitemcheckbox'][./text()[normalize-space()=${JSON.stringify(label)}]]`
  const item = page.locator(`xpath=//ul[@id='ctx-menu']//${own}`).first()
  const parent = page.locator(`xpath=//ul[@id='ctx-menu']/li[contains(@class,'sub')][./ul[contains(@class,'submenu')]/${own}]`).first()
  if (await parent.count()) {
    await parent.hover()
    await page.waitForSelector('#ctx-menu > li.sub[aria-expanded="true"]')
  }
  return item
}

/** Clicks the row labelled `label` of the open #ctx-menu, opening its submenu first when it has one. */
export async function clickCtxItem(page: Page, label: string): Promise<void> {
  await (await revealCtxItem(page, label)).click()
}

/** The rows of one level of the open #ctx-menu as text: their own text only ('—' a separator, '# …' a heading), a submenu's rows left out. */
export function ctxRows(page: Page, selector = '#ctx-menu > li'): Promise<string[]> {
  return page.locator(selector).evaluateAll(lis => lis.map(li => {
    if (li.classList.contains('sep')) return '—'
    if (li.classList.contains('hd')) return `# ${li.textContent ?? ''}`
    return [...li.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent ?? '').join('')
  }))
}
