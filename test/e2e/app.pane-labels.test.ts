// E2E of the pane labels on the desktop (app/renderer/label-menu.ts), hidden window, private home/pipe, real tetherd,
// PowerShell slots: tab menu → "Etiquetas" → "Nova etiqueta…" creates and marks; in the submenu a second label is checked
// with the menu still open; both land in the slot's meta and the catalog in layout.json; an empty pane keeps its ids in its
// params; "Buscar guia…" shows the chips and filters by them; "Sessões em andamento" shows them and checks them;
// "Gerenciar etiquetas…" says how many panes wear the label before deleting it.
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
  activeId(): string | undefined
  openSlot(id: string): void
  closePanel(id: string): void
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
}
declare const window: { __tether: Hooks }
declare const document: { querySelector(s: string): { dataset: { theme?: string } } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-pane-labels-${process.pid}`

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
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

const clickMenu = (app: ElectronApplication, id: string) => app.evaluate(({ Menu }, id) => { Menu.getApplicationMenu()?.getMenuItemById(id)?.click() }, id)
const tab = (id: string): string => `.tether-tab[data-slot="${id}"]`
const shot = (page: Page, name: string): Promise<Buffer> => page.screenshot({ path: join(artifacts, `pane-labels-${name}.png`) })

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

async function focusShell(page: Page, id: string): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await page.evaluate(id => window.__tether.activate(id), id)
    await page.locator(`.panel[data-slot-id="${id}"] .panel-term`).click()
    try { await page.waitForFunction(id => window.__tether.activeId() === id, id, { timeout: 2000 }); return } catch { await sleep(150) }
  }
}

/** A narrow frame cannot fit every tab and its pins: the tab used longest ago goes to the "+N". Using it brings it back. */
async function showTab(page: Page, id: string): Promise<void> {
  await page.evaluate(i => window.__tether.activate(i), id)
  await page.locator(tab(id)).waitFor({ state: 'visible' })
}

type Json = Record<string, unknown>
function readJson(...path: string[]): Json { return JSON.parse(readFileSync(join(...path), 'utf8')) as Json }
/** The params of panel `id` anywhere in layout.json (dockview's serialized panels). */
function savedParams(layout: unknown, id: string): Json | undefined {
  if (typeof layout !== 'object' || layout === null) return undefined
  const o = layout as Json
  if (o.id === id && typeof o.params === 'object' && o.params !== null) return o.params as Json
  for (const v of Object.values(o)) { const r = savedParams(v, id); if (r) return r }
  return undefined
}
async function waitFor(read: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    try { if (read()) return } catch { /* absent or being written */ }
    await sleep(200)
  }
  assert.fail(what)
}

const ROW = '#ctx-menu li.sub[aria-label="Etiquetas"]'
const checkRow = (name: string): string => `${ROW} ul.submenu li[role=menuitemcheckbox][aria-label="${name}"]`

async function openLabels(page: Page, id: string): Promise<void> {
  await showTab(page, id)
  await page.click(tab(id), { button: 'right' })
  await (await revealCtxItem(page, 'Etiquetas')).waitFor().catch(() => {})
  await page.locator(ROW).hover()
  await page.waitForSelector(`${ROW}[aria-expanded="true"]`)
}

async function newLabel(page: Page, id: string, name: string, color: string, iconName: string, shotName?: string): Promise<void> {
  await openLabels(page, id)
  await page.locator(`${ROW} ul.submenu li`, { hasText: 'Nova etiqueta…' }).click()
  await page.waitForSelector('dialog.lbl-pop[open]')
  await page.fill('dialog.lbl-pop .lbl-name', name)
  await page.click(`dialog.lbl-pop .emb-s[data-c="${color}"]`)
  await page.click(`dialog.lbl-pop .emb-c[data-i="${iconName}"]`)
  if (shotName) await shot(page, shotName)
  await page.locator('dialog.lbl-pop button', { hasText: 'Criar e marcar' }).click()
  await page.waitForSelector('dialog.lbl-pop[open]', { state: 'hidden' })
}

test('pane labels: create, check a second one, persist on the slot, delete confirmation', { timeout: 300_000 }, async () => {
  if (!process.env.TETHER_E2E_NO_BUILD) {
    const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
    assert.equal(build.status, 0, 'app build failed')
  }
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-labels-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-labels-work-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await clickMenu(app, 'theme-dark')
    await page.waitForFunction(() => document.querySelector('html')?.dataset.theme === 'dark')
    const a = await createShellPanel(page, work)
    const b = await createShellPanel(page, work)
    const catalog = (): { id: string; name: string }[] => readJson(home, 'layout.json').labels as { id: string; name: string }[]
    const idOf = (name: string): string => catalog().find(l => l.name === name)!.id
    const slotLabels = (id: string): string[] => (readJson(home, 'slots', `${id}.json`).labels as string[] | undefined) ?? []

    await newLabel(page, b, 'urgente', 'red', 'fire')
    await newLabel(page, a, 'revisão', 'purple', 'eye', 'editor-new')
    await waitFor(() => slotLabels(a).join() === idOf('revisão'), 'the created label is on the slot')

    // ---- check the second one in the submenu: the menu stays open ----
    await openLabels(page, a)
    assert.equal(await page.locator(checkRow('revisão')).getAttribute('aria-checked'), 'true')
    assert.equal(await page.locator(checkRow('urgente')).getAttribute('aria-checked'), 'false')
    await page.locator(checkRow('urgente')).click()
    assert.equal(await page.locator(checkRow('urgente')).getAttribute('aria-checked'), 'true')
    await page.locator(checkRow('urgente')).click()
    await page.locator(checkRow('urgente')).click()
    assert.equal(await page.locator('#ctx-menu').count(), 1, 'the menu stays open')
    assert.equal(await page.locator(`${ROW} .lbl-dot`).count(), 2)
    await shot(page, 'menu')
    await waitFor(() => slotLabels(a).length === 2 && slotLabels(a).includes(idOf('urgente')), 'both labels persisted on the slot')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.locator('#ctx-menu').waitFor({ state: 'detached' })

    // ---- a pane with no slot keeps its ids in its params ----
    await focusShell(page, b)
    const before = await page.evaluate(() => window.__tether.panelIds())
    assert.equal(await page.evaluate(() => window.__tether.runCommand('pane.split-empty.pane.right')), 'ran')
    await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
    const empty = (await page.evaluate(() => window.__tether.panelIds())).find(i => !before.includes(i))!
    await openLabels(page, empty)
    await page.locator(checkRow('revisão')).click()
    await waitFor(() => JSON.stringify(savedParams(readJson(home, 'layout.json'), empty)?.labels) === JSON.stringify([idOf('revisão')]), 'params.labels of the empty pane')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    // ---- "Buscar guia…": two chips and "+N", a typed label name, a chip click filters, Backspace removes it ----
    await newLabel(page, a, 'cliente', 'teal', 'briefcase')
    await waitFor(() => slotLabels(a).length === 3, 'the third label is on the slot')
    const hit = '#session-search .ss-item'
    const filterChip = page.locator('#session-search .ss-filter .lbl-chip')
    await page.click('#session-search .ss-open')
    await page.fill('#session-search input', 'urgente')
    assert.equal(await page.locator(hit).count(), 2, 'the label name finds both wearers')
    assert.equal(await page.locator(hit, { has: page.locator('.lbl-more', { hasText: '+1' }) }).count(), 1)
    assert.equal((await page.locator('#session-search .ss-list').boundingBox())!.width, 440)
    await shot(page, 'search')
    await page.locator(`${hit} .lbl-chip`, { hasText: 'revisão' }).first().click()
    assert.equal(await filterChip.innerText(), 'revisão')
    assert.equal(await page.inputValue('#session-search input'), '')
    assert.equal(await page.locator(hit).count(), 2, 'the slot pane and the empty pane wear it')
    await shot(page, 'search-filter')
    await page.press('#session-search input', 'Backspace')
    assert.equal(await filterChip.count(), 0)
    await page.press('#session-search input', 'Escape')

    // ---- "Sessões em andamento": chips on the rows, the "Etiquetas" line unchecks through "+" ----
    assert.equal(await page.evaluate(() => window.__tether.runCommand('sessions.manage')), 'ran')
    await page.click(`.pd-row[data-slot="${a}"]`)
    assert.equal(await page.locator(`.pd-row[data-slot="${a}"] .lbl-chip`).count(), 3)
    assert.equal(await page.locator(`.pd-row[data-slot="${b}"] .lbl-chip`).count(), 1)
    assert.equal(await page.locator('.pd-labels > .lbl-chips .lbl-chip').count(), 3)
    await page.click('.pd-label-add')
    await shot(page, 'sessions')
    await page.click('.pd-labels .lbl-opt[aria-label="cliente"]')
    await waitFor(() => slotLabels(a).length === 2, 'unchecked in the detail')
    assert.equal(await page.locator(`.pd-row[data-slot="${a}"] .lbl-chip`).count(), 2)
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('.lbl-picker').count(), 0, 'Esc closes the checklist first')
    await page.keyboard.press('Escape')
    await page.locator('dialog.pause-dlg').waitFor({ state: 'detached' })

    // ---- Ctrl+P "Ir para…": a label name lists its wearers above the files; Enter focuses the pane ----
    const guides = '#palette li.qo-pane'
    await focusShell(page, b)
    assert.equal(await page.evaluate(() => window.__tether.runCommand('palette.quick-open')), 'ran')
    await page.fill('#palette-input', 'revisao')
    await page.locator(guides).first().waitFor()
    assert.equal(await page.locator(guides).count(), 2, 'the slot pane and the empty pane wear it')
    assert.equal(await page.locator('#palette ul > li').first().innerText(), 'guias')
    assert.equal(await page.locator(`${guides} .lbl-chip`, { hasText: 'revisão' }).count(), 2)
    await shot(page, 'ctrlp')
    await page.locator(`${guides}.selected`).waitFor()
    const picked = (await page.locator(`${guides}.selected`).getAttribute('data-pane'))!
    assert.notEqual(picked, b)
    await page.press('#palette-input', 'Enter')
    await page.locator('#palette[open]').waitFor({ state: 'hidden' })
    await page.waitForFunction(id => window.__tether.activeId() === id, picked)

    // ---- manage: the delete confirmation counts the wearers ----
    const urgent = idOf('urgente')
    await openLabels(page, a)
    await page.locator(`${ROW} ul.submenu li`, { hasText: 'Gerenciar etiquetas…' }).click()
    await page.waitForSelector('dialog.lbl-pop[open]')
    await page.click(`dialog.lbl-pop [data-label="${urgent}"]`)
    await shot(page, 'editor-manage')
    await page.click('dialog.lbl-pop [data-a="del"]')
    assert.equal(await page.locator('dialog.lbl-pop .lbl-msg').innerText(), 'Excluir "urgente"? Está em 2 guias, que ficam sem ela.')
    await shot(page, 'delete')
    await page.click('dialog.lbl-pop [data-a="confirm"]')
    await waitFor(() => catalog().map(l => l.name).join() === 'revisão,cliente', 'urgente left the catalog')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(e))
    for (const d of daemons) await killOwned(d, { tree: true }).catch(e => console.error(e))
  }
})
