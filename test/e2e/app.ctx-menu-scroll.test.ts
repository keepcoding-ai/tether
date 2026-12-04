// E2E of the tab context menu in a short window: the menu (#ctx-menu) never leaves the window, scrolls when its rows do
// not fit, and its last row ("Fechar painel…") stays reachable; in a tall window it does not scroll at all.
// Real tetherd in this process on a private home and pipe, the real app on the same pipe, hidden window. No agent, no LLM.
// Every kill goes through test/kill.ts (pid + creation time); the daemon here is closed in-process.
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = { openSlot(id: string): Promise<void> }
declare const window: { innerHeight: number; __tether: Hooks; tether: { request(r: unknown): Promise<{ slot?: { slotId: string } }> } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const LAST_ROW = /^Fechar painel/

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

async function resize(app: ElectronApplication, page: Page, w: number, h: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [ww, hh]) => {
    const win = BrowserWindow.getAllWindows()[0]!
    win.unmaximize(); win.setMinimumSize(1, 1); win.setContentSize(ww!, hh!)
  }, [w, h])
  await page.waitForFunction(hh => Math.abs(window.innerHeight - hh) <= 40, h).catch(async () => {
    throw new Error(`window did not resize to ${w}x${h}: innerHeight=${await page.evaluate(() => window.innerHeight)}`)
  })
}

/** Geometry of the open tab menu and of its last row, as the page sees them. */
const measure = (page: Page): Promise<{ top: number; bottom: number; innerHeight: number; scrollHeight: number; clientHeight: number; lastTop: number; lastBottom: number; lastHit: boolean }> =>
  page.evaluate(() => {
    const d = (globalThis as unknown as { document: Document }).document
    const menu = d.querySelector('#ctx-menu') as HTMLElement
    const rows = [...menu.querySelectorAll<HTMLElement>(':scope > li[role^=menuitem]')]
    const last = rows.at(-1)!
    const m = menu.getBoundingClientRect(), l = last.getBoundingClientRect()
    const hit = d.elementFromPoint(l.left + l.width / 2, l.top + l.height / 2)
    return { top: m.top, bottom: m.bottom, innerHeight: window.innerHeight, scrollHeight: menu.scrollHeight, clientHeight: menu.clientHeight, lastTop: l.top, lastBottom: l.bottom, lastHit: !!hit && last.contains(hit) }
  })

before(() => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: process.env })
  assert.equal(build.status, 0, 'app build failed')
})

test('tab menu in a short window: inside the window, scrolls, last row reachable; tall window: no scroll', { timeout: 300_000 }, async () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    const shellId = await page.evaluate(async cwd => (await window.tether.request({ t: 'create', kind: 'shell', cwd, name: 'RolagemShell', start: false })).slot!.slotId, home)
    await page.evaluate(id => window.__tether.openSlot(id), shellId)
    const tab = page.locator('.tether-tab', { hasText: 'RolagemShell' }).first()
    await tab.waitFor()

    // ---- short window: the menu has more rows than fit (grouped, its root is about 315 px tall) ----
    await resize(app, page, 900, 260)
    await tab.click({ button: 'right' })
    await page.waitForSelector('#ctx-menu li')
    const labels = (await page.locator('#ctx-menu > li[role^=menuitem]').allInnerTexts()).map(t => t.trim())
    assert.ok(LAST_ROW.test(labels.at(-1)!), `the last row is the close of the panel (${labels.join(' | ')})`)
    const short = await measure(page)
    assert.ok(short.top >= 0 && short.bottom <= short.innerHeight, `(a) the menu box is inside the window: ${JSON.stringify(short)}`)
    assert.ok(short.scrollHeight > short.clientHeight, `(b) the menu scrolls: ${JSON.stringify(short)}`)
    // (c) End moves the focus to the last row, which scrolls into view and takes the click.
    await page.keyboard.press('End')
    const reached = await measure(page)
    assert.ok(reached.lastTop >= reached.top && reached.lastBottom <= reached.bottom, `(c) the last row is inside the menu box after End: ${JSON.stringify(reached)}`)
    assert.ok(reached.lastHit, `(c) the last row takes the pointer: ${JSON.stringify(reached)}`)
    await page.locator('#ctx-menu > li', { hasText: LAST_ROW }).hover()
    await page.keyboard.press('Escape')
    await page.waitForSelector('#ctx-menu', { state: 'detached' })

    // ---- tall window: everything fits, nothing scrolls ----
    await resize(app, page, 1366, 900)
    await tab.click({ button: 'right' })
    await page.waitForSelector('#ctx-menu li')
    const tall = await measure(page)
    assert.ok(tall.bottom <= tall.innerHeight, `(d) inside the window: ${JSON.stringify(tall)}`)
    assert.ok(tall.scrollHeight <= tall.clientHeight, `(d) the menu does not scroll: ${JSON.stringify(tall)}`)
    await page.keyboard.press('Escape')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
