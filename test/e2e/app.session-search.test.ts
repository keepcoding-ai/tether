// E2E of the toolbar's tab search (app/renderer/session-search.ts), hidden window, private home/pipe: always a magnifier at
// rest, its box over the capsule without moving it, opened by click and command, closed by Esc and a click outside.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  panelIds(): string[]
  activeId(): string | undefined
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = process.env.TETHER_E2E_SHOTS ?? join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-search-icon-${process.pid}`

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

async function createShellPanel(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.locator('#dlg-new[open]').waitFor({ state: 'hidden' })
  await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
  return (await page.evaluate(() => window.__tether.panelIds())).find(i => !before.includes(i))!
}

test('the search: a magnifier, its box over the capsule, the room given to the desks', { timeout: 240_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-search-icon-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-search-icon-work-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    // A hidden window paints late: the toolbar lays out in animation frames, so wait for frames and not only for time.
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 4; i++) { await page.screenshot(); await page.evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`) }
    }
    const resize = async (w: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, w) => { BrowserWindow.getAllWindows()[0]!.setContentSize(w, 800) }, w)
      await settle()
    }
    const shot = async (name: string): Promise<void> => {
      const { width } = (await page.locator('#toolbar').boundingBox())!
      await page.screenshot({ path: join(artifacts, `search-icon-${name}.png`), clip: { x: 0, y: 0, width, height: 260 } })
    }
    const capsule = async (): Promise<{ x: number; width: number }> => {
      const { x, width } = (await page.locator('#desk-switch').boundingBox())!
      return { x, width }
    }
    const box = page.locator('#session-search .ss-box')
    const input = page.locator('#session-search input')
    const opened = async (): Promise<void> => {
      await box.waitFor({ state: 'visible' })
      assert.equal(await page.evaluate(`document.activeElement === document.querySelector('#session-search input')`), true, 'the caret is in the box')
    }

    await resize(1600)
    const a = await createShellPanel(page, work)
    for (let i = 0; i < 16; i++) await page.click('.desk-add')
    await settle()
    assert.notEqual(await page.evaluate(() => window.__tether.activeId()), a, 'another desk is the active one')

    // At rest: the magnifier at any width; the capsule against what a 180px box (and its 6px margin) would leave it.
    for (const w of [1600, 1280]) {
      await resize(w)
      assert.equal(await box.isVisible(), false)
      assert.equal((await page.locator('#ss-open').boundingBox())!.width, 30)
      const segs = `document.querySelectorAll('#desk-switch .desk-segs .seg').length`
      const now = await capsule(), segsNow = await page.evaluate(segs)
      await page.evaluate(`document.querySelector('#session-search').style.cssText = 'width:180px;margin-right:6px'`)
      await settle()
      const wide = await capsule(), segsWide = await page.evaluate(segs)
      await page.evaluate(`document.querySelector('#session-search').style.cssText = ''`)
      await settle()
      console.log(`CAPSULE ${w}: box ${Math.round(wide.width)} (${segsWide} desks), magnifier ${Math.round(now.width)} (${segsNow} desks)`)
      if (w === 1600) assert.ok(now.width > wide.width, 'the capsule gains room')
    }
    await resize(1600)
    await shot('wide')

    // Click: the box opens over the capsule, which does not move; Esc closes.
    const rest = await capsule()
    await page.click('#ss-open')
    await opened()
    await settle()
    assert.deepEqual(await capsule(), rest, 'the capsule keeps its place and width')
    await input.fill('search-icon')
    await page.locator('.ss-item.selected').waitFor()
    await shot('open')
    await page.keyboard.press('Escape')
    await box.waitFor({ state: 'hidden' })

    // The command opens it too; a click outside closes.
    assert.equal(await page.evaluate(() => window.__tether.runCommand('sessions.search')), 'ran')
    await opened()
    await page.mouse.click(800, 500)
    await box.waitFor({ state: 'hidden' })
    assert.deepEqual(await capsule(), rest)

    // Narrow: the magnifier is off the bar, the command still opens the box, and nothing moves.
    await resize(700)
    assert.equal(await page.locator('#ss-open').isVisible(), false)
    await shot('narrow')
    const narrow = await capsule()
    assert.equal(await page.evaluate(() => window.__tether.runCommand('sessions.search')), 'ran')
    await opened()
    await settle()
    assert.deepEqual(await capsule(), narrow)
    await shot('narrow-open')
    await page.keyboard.press('Escape')
    await box.waitFor({ state: 'hidden' })

    // Choosing a tab by keyboard jumps to it, in another desk.
    await resize(1600)
    await page.click('#ss-open')
    await opened()
    await input.fill('search-icon')
    await page.locator('.ss-item.selected').waitFor()
    await page.keyboard.press('Enter')
    await page.waitForFunction(id => window.__tether.activeId() === id, a)
    await box.waitFor({ state: 'hidden' })
  } finally {
    console.log('teardown')
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (const dir of [home, work]) for (let i = 0; i < 5; i++) {
      try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
