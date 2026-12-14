// E2E of the visible ✕ on the overlay screens (docs/inventory/telas-fechar.md): the key chip alone is not a way out a person
// finds, so each screen shows a close button beside it. Against the real tetherd on a private home/pipe, hidden window:
//   1. the palette (Ctrl+P: quick open; Ctrl+Shift+P: commands) shows the ✕ beside the Esc chip, and a click on it closes the box;
//   2. the drawer (the "F3" popup, its key chip in the header: `.popup-key`) shows the ✕ beside the chip and closes by it;
//   3. the quick view card (the peek of a pane, via `peek`) shows its ✕ in the header, and a click on it closes the card.
// Every kill goes through test/kill.ts (pid + creation time).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  connection(): { connected: boolean; pid?: number } | undefined
  palette(): { open: boolean }
  peek(slotId: string): void
  peekState(): { open: boolean; slotId?: string; routed: boolean }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-close-btn-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')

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
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
  return { app, page }
}

async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await page.locator('.tether-tab').count()
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go') // two steps: the click selects, the button opens
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(n => document.querySelectorAll('.tether-tab').length === n, before + 1)
  const ids = await page.evaluate(() => window.__tether.panelIds())
  return ids[ids.length - 1]!
}

const paletteOpen = (page: Page, open: boolean): Promise<unknown> => page.waitForFunction(o => window.__tether.palette().open === o, open)

test('telas sobrepostas: a paleta e o cartão do quickview mostram um ✕ e fecham por ele', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-close-btn-'))
  // Drawer 3 has F3 as its own key: the popup's chip reads "F3" (the person's screenshot).
  writeFileSync(join(home, 'keybindings.json'), JSON.stringify([{ key: 'f3', command: 'drawer.toggle.3' }]))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const shell = await createShell(page, root)

    // 1. the palette, both modes: the ✕ sits in the field's row, beside the Esc chip, and closes the box.
    for (const chord of ['Control+P', 'Control+Shift+P']) {
      await page.keyboard.press(chord)
      await paletteOpen(page, true)
      const x = page.locator('#palette .pal-field #palette-close')
      await x.waitFor({ state: 'visible' })
      assert.equal(await page.locator('#palette .pal-field kbd').innerText(), 'Esc', 'the chip stays')
      assert.ok(await x.locator('svg').count() > 0, 'the ✕ is drawn (an icon, not an empty button)')
      assert.equal(await x.getAttribute('aria-label'), 'Fechar')
      await x.click()
      await paletteOpen(page, false)
    }

    // 2. a drawer popup: the header's chip names the key; the ✕ beside it closes the popup.
    await page.keyboard.press('Control+Backquote')
    const popup = '.desk-layer.popup:not(.inactive)'
    await page.waitForSelector(popup)
    const px = page.locator(`${popup} .popup-head .popup-x`)
    await px.waitFor({ state: 'visible' })
    assert.ok(await px.locator('svg').count() > 0, 'the popup\'s ✕ is drawn')
    assert.equal(await page.locator(`${popup} .popup-head .popup-key`).count(), 1, 'the key chip stays beside it')
    await px.click()
    await page.waitForFunction(() => !document.querySelector('.desk-layer.popup:not(.inactive)'))

    // 2b. drawer 3 by its own key F3: the chip reads "F3" and the ✕ beside it closes the popup.
    await page.keyboard.press('F3')
    await page.waitForSelector(popup)
    assert.equal(await page.locator(`${popup} .popup-head .popup-key`).innerText(), 'F3')
    await page.locator(`${popup} .popup-head .popup-x`).click()
    await page.waitForFunction(() => !document.querySelector('.desk-layer.popup:not(.inactive)'))

    // 3. the quick view card: the ✕ in its header closes it.
    // A shell closed with "só fechar" keeps running without a tab: that slot is what the card shows (as app.peek does).
    const tab = page.locator(`.tether-tab[data-slot="${shell}"]`)
    await tab.hover()
    await tab.locator('.close').click()
    await page.locator('dialog[open] button.choice[data-choice="detach"]').click()
    await page.waitForFunction(id => !window.__tether.panelIds().includes(id), shell)
    await page.evaluate(id => window.__tether.peek(id), shell)
    await page.waitForSelector('#peek[data-open="true"]')
    const close = page.locator('#peek .peek-close, #peek .qv-close').first()
    await close.waitFor({ state: 'visible' })
    assert.ok(await close.locator('svg').count() > 0, 'the card\'s ✕ is drawn')
    await close.click()
    await page.waitForSelector('#peek', { state: 'hidden' })
    assert.equal((await page.evaluate(() => window.__tether.peekState())).open, false)
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
