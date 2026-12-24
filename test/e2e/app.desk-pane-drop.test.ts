// E2E of a pane's tab dropped on the special desks of the capsule ("mesa é mesa"), with shells only (hidden window, private
// home/pipe, real tetherd, CLAUDE* stripped, no tray icon):
//   1. a tab dragged onto a ⚡ (every one the capsule shows) lights it and opens "Mover…" on that drawer alone; a zone and
//      "Mover" put the tab there;
//   2. the same on the Browser's pill;
//   3. "Mover…" from the tab lists every drawer the capsule shows and the Browser, and moving there through the dialog works;
//   4. once step 3 filled them and the capsule is set to "Em linha" (the default, "Menu", shows one ⚡), the four ⚡ are shown, and the drag works on the ones step 1 did not have.
// The counts of drawers are never fixed: the test walks what the capsule and the dialog show.
// Proof photos: TETHER_SHOTS=<folder> saves numbered PNGs of the drag, the dialog and the arrival; without it, none is taken.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  connection(): { connected: boolean; pid?: number } | undefined
  deskOf(slotId: string): string | undefined
  inDrawer(slotId: string): boolean
  moveTree(): { id: string; kind: string; name: string }[]
  openMove(slotId: string): void
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-panedrop-${process.pid}`

const shotsDir = process.env.TETHER_SHOTS ? resolve(process.env.TETHER_SHOTS) : undefined
let shots = 0
async function shot(page: Page, name: string): Promise<void> {
  if (!shotsDir) return
  await sleep(600) // let the dialog, the desk switch and the terminal paint
  await page.screenshot({ path: join(shotsDir, `${String(++shots).padStart(2, '0')}-${name}.png`) })
}

/** For the photos only: the shell of `slotId` prints a line that tells its pane apart on screen. */
async function mark(page: Page, slotId: string, text: string): Promise<void> {
  if (!shotsDir) return
  await sleep(2_500) // the prompt
  await page.evaluate(([id, data]) => (window as unknown as { tether: { notice(m: unknown): void } }).tether.notice({ t: 'input', slotId: id, data }), [slotId, `clear; echo "${text}"\r`] as const)
  await sleep(1_000)
}

/** For the photos only: opens the drawer or the Browser desk by its control in the capsule and shows the moved pane there. */
async function shootArrival(page: Page, control: string, deskId: string, name: string): Promise<void> {
  if (!shotsDir) return
  const active = () => page.evaluate(() => (window as unknown as { __tether: { activeDesk(): string } }).__tether.activeDesk())
  const origin = await active()
  if (origin !== deskId) await page.click(control)
  await page.waitForFunction(d => (window as unknown as { __tether: { activeDesk(): string } }).__tether.activeDesk() === d, deskId)
  await sleep(1_000)
  await shot(page, name)
  await page.keyboard.press('Control+1')
  await page.waitForFunction(() => (window as unknown as { __tether: { activeDesk(): string } }).__tether.activeDesk() === 'desk-1')
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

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
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.locator('#dlg-new[open]').waitFor({ state: 'hidden' })
  await page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  const added = (await page.evaluate(() => window.__tether.panelIds())).filter(id => !before.includes(id))
  assert.equal(added.length, 1)
  return added[0]!
}

type Pt = { x: number; y: number }
async function center(page: Page, selector: string): Promise<Pt> {
  const r = await page.locator(selector).first().boundingBox()
  assert.ok(r, `nothing at ${selector}`)
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/**
 * The newest tab of desk-1 dragged to `target` (a selector in the capsule), held over it, released. A real mouse drag does not start an
 * HTML5 drag under Playwright here (no dragstart reaches the document), so the events are the ones the browser fires:
 * dragstart on the tab (dockview's own handler records the dragged pane), dragover and drop on the target, dragend.
 */
async function dragTabTo(page: Page, target: string, photo?: string): Promise<void> {
  const lit = await page.evaluate(async ([tabSel, targetSel]) => {
    const tab = [...document.querySelectorAll(tabSel!)].at(-1) as HTMLElement // the newest tab: the pane just created
    const to = document.querySelector(targetSel!) as HTMLElement
    const dt = new DataTransfer()
    const fire = (el: HTMLElement, type: string): boolean => {
      const r = el.getBoundingClientRect()
      return el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }))
    }
    fire(tab, 'dragstart')
    fire(to, 'dragenter')
    fire(to, 'dragover')
    // The drag is held here, over the target, until the second evaluate releases it.
    ;(globalThis as unknown as { __release: () => void }).__release = () => { fire(to, 'drop'); fire(tab, 'dragend') }
    await new Promise(r => setTimeout(r, 100))
    return to.classList.contains('pane-drop')
  }, ['.desk-layer[data-desk="desk-1"] .tether-tab', target] as const)
  if (photo) await shot(page, photo)
  await page.evaluate(() => (globalThis as unknown as { __release: () => void }).__release())
  assert.ok(lit, `${target} lights up: it takes the drop`)
}

const dialogOpen = (page: Page) => page.waitForSelector('dialog.move[open]')
const dialogClosed = (page: Page) => page.waitForSelector('dialog.move', { state: 'detached' })

test('a tab dropped on a drawer or on the Browser opens "Mover…" there, and the dialog lists every special desk', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  if (shotsDir) mkdirSync(shotsDir, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-panedrop-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // ---- the capsule's special desks: every ⚡ it shows and the Browser's pill take a drop ----
    const bolts = await page.locator('#desk-switch .seg.drawer-bolt[data-drop-desk]').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.dropDesk!))
    assert.ok(bolts.length >= 1, 'the capsule shows at least one ⚡')
    const browserPill = '#desk-switch .seg.sys[data-system="browser.desk"][data-drop-desk="browser.desk"]'
    await page.waitForSelector(browserPill)
    const tree = await page.evaluate(() => window.__tether.moveTree())
    for (const id of [...bolts, 'browser.desk']) assert.ok(tree.some(s => s.id === id), `"Mover…" lists ${id}, as the strip takes drops on it`)
    const drawers = tree.filter(s => s.kind === 'drawer')
    assert.ok(drawers.length >= bolts.length, 'every drawer is a destination of its own, not one "Gaveta" for all')

    // ---- control: an ordinary desk takes the drop (the drag itself works) ----
    console.log('control: drop on a common desk')
    await page.keyboard.press('Control+Shift+N')
    await page.waitForFunction(() => document.querySelectorAll('#desk-switch .seg[data-desk]').length >= 2)
    await page.keyboard.press('Control+1')
    const common = await createShell(page, root)
    await dragTabTo(page, '#desk-switch .seg[data-desk="desk-2"]')
    await dialogOpen(page)
    await page.click('dialog.move [data-all]').catch(() => {})
    await page.keyboard.press('Escape')
    await dialogClosed(page)
    void common

    // ---- 1. each ⚡ ----
    const dropOnBolt = async (bolt: string, label: string, dragPhoto: boolean, arrivalPhoto: boolean): Promise<void> => {
      console.log(`drop on ${bolt}`)
      const pane = await createShell(page, root)
      await mark(page, pane, `PAINEL MOVIDO PARA ${label.toUpperCase()}`)
      const control = `#desk-switch .seg.drawer-bolt[data-drop-desk="${bolt}"]`
      await dragTabTo(page, control, dragPhoto ? `${label}-a-arrasto-sobre-o-raio` : undefined)
      await dialogOpen(page)
      assert.deepEqual(await page.locator('dialog.move .mv-row').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.scope).filter((v, i, a) => a.indexOf(v) === i)), [bolt], 'the dialog shows that drawer alone')
      await page.click(`dialog.move .mv-row[data-scope="${bolt}"]:not(.f)`)
      await page.click('dialog.move .oz.bottom')
      await shot(page, `${label}-b-dialogo-mover`)
      await page.click('#mv-go')
      await dialogClosed(page)
      await page.waitForFunction(([id, d]) => window.__tether.deskOf(id!) === d, [pane, bolt] as const)
      if (arrivalPhoto) await shootArrival(page, control, bolt, `${label}-c-aberta-com-o-painel`)
    }
    for (const [i, bolt] of bolts.entries()) await dropOnBolt(bolt, `gaveta-${i + 1}`, i === 0, i === 0)

    // ---- 2. the Browser's pill ----
    console.log('drop on the Browser')
    const onBrowser = await createShell(page, root)
    await mark(page, onBrowser, 'PAINEL MOVIDO PARA O BROWSER')
    await dragTabTo(page, browserPill, 'browser-a-arrasto-sobre-a-pilula')
    await dialogOpen(page)
    assert.deepEqual(await page.locator('dialog.move .mv-row').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.scope).filter((v, i, a) => a.indexOf(v) === i)), ['browser.desk'], 'the dialog shows the Browser alone')
    await page.click('dialog.move .mv-row[data-scope="browser.desk"]:not(.f)')
    await page.click('dialog.move .oz.bottom')
    await shot(page, 'browser-b-dialogo-mover')
    await page.click('#mv-go')
    await dialogClosed(page)
    await page.waitForFunction(id => window.__tether.deskOf(id) === 'browser.desk', onBrowser)
    await shootArrival(page, browserPill, 'browser.desk', 'browser-c-aberto-com-o-painel')

    // ---- photos of the whole "Mover…", opened from the tab's own menu: every drawer and the Browser ----
    if (shotsDir) {
      await createShell(page, root)
      await page.locator('.desk-layer[data-desk="desk-1"] .tether-tab').last().click({ button: 'right' })
      await page.getByText('Mover…', { exact: true }).last().click()
      await dialogOpen(page)
      // As many shots as it takes for every drawer and the Browser to have been in view in the tree.
      let pending = [...drawers.map(d => d.id), 'browser.desk']
      for (let n = 1; pending.length; n++) {
        await page.locator(`dialog.move .mv-row[data-scope="${pending[0]}"]:not(.f)`).evaluate((e, block) => e.scrollIntoView({ block }), n === 1 ? 'nearest' as const : 'start' as const)
        const seen = await page.evaluate(ids => {
          const box = document.querySelector('dialog.move .mv-tree')!.getBoundingClientRect()
          return ids.filter(id => {
            const r = document.querySelector(`dialog.move .mv-row[data-scope="${id}"]:not(.f)`)!.getBoundingClientRect()
            return r.top >= box.top - 1 && r.bottom <= box.bottom + 1
          })
        }, pending)
        assert.ok(seen.length, `${pending[0]} can be scrolled into view`)
        await shot(page, `mover-pela-aba-todas-as-gavetas-e-o-browser-${n}`)
        pending = pending.filter(id => !seen.includes(id))
      }
      await page.keyboard.press('Escape')
      await dialogClosed(page)
    }

    // ---- 3. "Mover…" lists the same desks and moves there ----
    console.log('Mover… to every special desk')
    for (const target of [...drawers.map(d => d.id), 'browser.desk']) {
      const pane = await createShell(page, root)
      await page.evaluate(id => window.__tether.openMove(id), pane)
      await dialogOpen(page)
      await page.click(`dialog.move .mv-row[data-scope="${target}"]:not(.f)`)
      await page.click('dialog.move .oz.bottom')
      const other = drawers.findIndex(d => d.id === target)
      if (other >= 0 && !bolts.includes(target)) await shot(page, `gaveta-${other + 1}-dialogo-mover-pela-aba`)
      await page.click('#mv-go')
      await dialogClosed(page)
      await page.waitForFunction(([id, d]) => window.__tether.deskOf(id!) === d, [pane, target] as const)
    }

    // ---- 4. the drag on the other drawers: inline, the capsule shows one ⚡ per drawer that holds panes (step 3 filled them) ----
    await page.click('#btn-drawer-menu')
    await page.getByText('Em linha', { exact: true }).click()
    await page.keyboard.press('Escape')
    const shown = () => page.locator('#desk-switch .seg.drawer-bolt[data-drop-desk]').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.dropDesk!))
    await page.waitForFunction(n => document.querySelectorAll('#desk-switch .seg.drawer-bolt[data-drop-desk]').length === n, drawers.length)
    const all = await shown()
    assert.equal(all.length, 4, 'the four ⚡ are shown')
    assert.deepEqual(all, drawers.map(d => d.id))
    for (const [i, bolt] of all.entries()) if (!bolts.includes(bolt)) await dropOnBolt(bolt, `gaveta-${i + 1}`, true, true)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
  }
})
