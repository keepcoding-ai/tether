// E2E of a pane label following its pane across desks (hidden window, private home/pipe, real tetherd, PowerShell
// slots): "Nova etiqueta…" creates and marks → Ctrl+P finds the pane by the label → "Mover…" sends it to another desk,
// where the slot still carries the label, the submenu has it checked and Ctrl+P finds it. TETHER_E2E_SHOTS picks the
// folder of the screenshots.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { revealCtxItem } from './ctx-menu-helpers.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  panelIds(): string[]
  activate(id: string): void
  activeDesk(): string
  deskOf(id: string): string | undefined
}
declare const window: { __tether: Hooks }
declare const document: { querySelector(s: string): { dataset: { theme?: string } } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const shots = process.env.TETHER_E2E_SHOTS ?? join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-pane-labels-move-${process.pid}`

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(ELECTRON_|CLAUDE|TETHER_)/i.test(k)) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

const tab = (id: string): string => `.tether-tab[data-slot="${id}"]`
const shot = (page: Page, name: string): Promise<Buffer> => page.screenshot({ path: join(shots, `${name}.png`) })
const ROW = '#ctx-menu li.sub[aria-label="Etiquetas"]'
const checkRow = (name: string): string => `${ROW} ul.submenu li[role=menuitemcheckbox][aria-label="${name}"]`

async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.locator('#dlg-new[open]').waitFor({ state: 'hidden' })
  await page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  return (await page.evaluate(() => window.__tether.panelIds())).find(i => !before.includes(i))!
}

async function openLabels(page: Page, id: string): Promise<void> {
  await page.evaluate(i => window.__tether.activate(i), id)
  await page.click(tab(id), { button: 'right' })
  await (await revealCtxItem(page, 'Etiquetas')).waitFor().catch(() => {})
  await page.locator(ROW).hover()
  await page.waitForSelector(`${ROW}[aria-expanded="true"]`)
}

async function closeMenu(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.locator('#ctx-menu').waitFor({ state: 'detached' })
}

/** Ctrl+P, types the label name, and returns the text of the only pane listed under "guias". */
async function findByLabel(page: Page, name: string, shotName: string): Promise<string> {
  await page.keyboard.press('Control+p')
  await page.fill('#palette-input', name)
  const guides = page.locator('#palette li.qo-pane')
  await guides.first().waitFor()
  assert.equal(await guides.count(), 1, 'only the wearer is listed')
  assert.equal(await page.locator('#palette ul > li').first().innerText(), 'guias')
  assert.equal(await page.locator('#palette li.qo-pane .lbl-chip', { hasText: name }).count(), 1)
  await shot(page, shotName)
  const text = await guides.innerText()
  await page.press('#palette-input', 'Escape')
  await page.locator('#palette[open]').waitFor({ state: 'hidden' })
  return text
}

test('pane labels: the label stays on a pane moved to another desk', { timeout: 300_000 }, async () => {
  if (!process.env.TETHER_E2E_NO_BUILD) {
    const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
    assert.equal(build.status, 0, 'app build failed')
  }
  mkdirSync(shots, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-labels-move-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-labels-move-work-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ Menu }) => { Menu.getApplicationMenu()?.getMenuItemById('theme-dark')?.click() })
    await page.waitForFunction(() => document.querySelector('html')?.dataset.theme === 'dark')

    // Two desks with a shell each, so that the destination has a frame and the wearer is told apart.
    const a = await createShell(page, work)
    await page.keyboard.press('Control+Shift+N')
    await page.waitForFunction(() => window.__tether.activeDesk() === 'desk-2')
    await createShell(page, work)
    await page.keyboard.press('Control+1')
    await page.waitForFunction(() => window.__tether.activeDesk() === 'desk-1')

    const slotLabels = (): string => ((JSON.parse(readFileSync(join(home, 'slots', `${a}.json`), 'utf8')) as { labels?: string[] }).labels ?? []).join()

    // ---- 1. "Nova etiqueta…" ----
    await openLabels(page, a)
    await page.locator(`${ROW} ul.submenu li`, { hasText: 'Nova etiqueta…' }).click()
    await page.waitForSelector('dialog.lbl-pop[open]')
    await page.fill('dialog.lbl-pop .lbl-name', 'revisão')
    await page.click('dialog.lbl-pop .emb-s[data-c="purple"]')
    await page.click('dialog.lbl-pop .emb-c[data-i="eye"]')
    await shot(page, '1-menu-nova-etiqueta')
    await page.locator('dialog.lbl-pop button', { hasText: 'Criar e marcar' }).click()
    await page.waitForSelector('dialog.lbl-pop[open]', { state: 'hidden' })
    await page.waitForFunction(id => window.__tether.deskOf(id) === 'desk-1', a)
    await openLabels(page, a)
    assert.equal(await page.locator(checkRow('revisão')).getAttribute('aria-checked'), 'true')
    await closeMenu(page)
    const labelled = slotLabels()
    assert.notEqual(labelled, '', 'the label is on the slot')

    // ---- 2. Ctrl+P by the label name ----
    const before = await findByLabel(page, 'revisão', '2-ctrlp')
    console.log(`ctrl+p before the move: ${JSON.stringify(before)}`)

    // ---- 3. "Mover…" to the other desk ----
    await page.click(tab(a), { button: 'right' })
    await (await revealCtxItem(page, 'Mover…')).click()
    await page.waitForSelector('dialog.move[open]')
    await page.click('dialog.move .mv-row.f[data-scope="desk-2"]')
    await page.click('dialog.move .mv-pn .z-tab')
    await page.click('#mv-go')
    await page.waitForFunction(id => window.__tether.deskOf(id) === 'desk-2', a)
    if (await page.evaluate(() => window.__tether.activeDesk()) !== 'desk-2') await page.keyboard.press('Control+2')
    await page.waitForFunction(() => window.__tether.activeDesk() === 'desk-2')
    assert.equal(slotLabels(), labelled, 'the slot keeps the label after the move')
    await openLabels(page, a)
    assert.equal(await page.locator(checkRow('revisão')).getAttribute('aria-checked'), 'true', 'still checked in the new desk')
    await shot(page, '3-mudou-de-mesa')
    await closeMenu(page)
    const after = await findByLabel(page, 'revisão', '3b-mudou-de-mesa-ctrlp')
    console.log(`ctrl+p after the move: ${JSON.stringify(after)}`)
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(e))
    for (const d of daemons) await killOwned(d, { tree: true }).catch(e => console.error(e))
  }
})
