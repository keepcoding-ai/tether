// E2E of the note strip's pins: a row pinned in the strip's "⋯" shows up as a button of the strip's bar, in a ~430 px pane
// and in a wide one (the file's name gives way before the pins do), and leaves the bar when unpinned. Against the real tetherd
// on a private home/pipe, hidden window. Screenshot note-strip-pins.png (TETHER_SHOT_DIR overrides the folder).
// Every kill goes through test/kill.ts (pid + creation time).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { clickMenuItem } from './menu-helpers.ts'
import { renameNoteTab } from './note-helpers.ts'

type Hooks = { panelIds(): string[]; notes(): { id: string }[]; connection(): { connected: boolean; pid?: number } | undefined }
type El = { classList: { contains(c: string): boolean; toString(): string }; clientWidth: number; hidden: boolean; querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El>; getBoundingClientRect(): { width: number }; getAttribute(n: string): string | null }
declare const window: { __tether: Hooks }
declare const document: { querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El> }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-notestrippins-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const outDir = process.env.TETHER_SHOT_DIR ?? join(root, 'test', 'e2e', 'artifacts')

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
  page.setDefaultTimeout(15_000)
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
  return { app, page }
}

async function shot(app: ElectronApplication, file: string): Promise<void> {
  const b64 = await app.evaluate(async ({ BrowserWindow }) => {
    const img = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()
    return img.toPNG().toString('base64')
  })
  writeFileSync(file, Buffer.from(b64, 'base64'))
}

const BAR = '.note-panel .note-strip .action-bar'
const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
const closeMenu = async (p: Page): Promise<void> => {
  for (let i = 0; i < 4 && await p.locator('#ctx-menu').count(); i++) await p.keyboard.press('Escape')
  await p.waitForFunction(() => !document.querySelector('#ctx-menu'))
}

/** What the bar shows: its classes, its width, the pane's width and, for each button, whether it is hidden and how wide it is. */
const measure = (page: Page) => page.evaluate(() => {
  const bar = document.querySelector('.note-panel .note-strip .action-bar')!
  const panel = document.querySelector('.note-panel')!
  const name = document.querySelector('.note-panel .ns-name')!
  return {
    classes: bar.classList.toString(), barWidth: bar.clientWidth, panelWidth: panel.clientWidth, nameWidth: name.getBoundingClientRect().width,
    buttons: Array.from(bar.querySelectorAll('.ab-act')).map(b => ({ id: b.getAttribute('data-id') ?? '(more)', hidden: b.hidden, width: b.getBoundingClientRect().width })),
  }
})

/** Whether the bar draws the pin `id`: it exists, is not hidden and has a width. */
async function shown(page: Page, id: string): Promise<boolean> {
  const m = await measure(page)
  const b = m.buttons.find(x => x.id === id)
  return !!b && !b.hidden && b.width > 0
}

/** Opens the strip's "⋯", hovers the row and toggles its pin star. */
async function togglePin(page: Page, id: string): Promise<void> {
  await page.locator(`${BAR} .ab-more`).click()
  const row = page.locator(`#ctx-menu li[data-row-id="${id}"]`)
  await row.waitFor()
  await row.hover()
  await row.locator('> .ctx-slot button[data-mark="pin"]').click()
  await closeMenu(page)
  await frames(page)
}

async function setPaneWidth(app: ElectronApplication, page: Page, want: number): Promise<number> {
  // The pane takes the window's width less the app's own chrome: find it by measuring, then correct.
  let w = want + 80
  for (let i = 0; i < 4; i++) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]?.setContentSize(width, 800), w)
    await sleep(300)
    await frames(page)
    const got = (await measure(page)).panelWidth
    if (Math.abs(got - want) <= 6) return got
    w += want - got
  }
  return (await measure(page)).panelWidth
}

test('note strip: a row pinned in the "⋯" shows in the bar, in a narrow pane and in a wide one', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(outDir, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-notestrippins-'))
  const cwd = mkdtempSync(join(tmpdir(), 'tether-notestrippins-cwd-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))

    await page.click('#btn-new')
    await page.waitForSelector('#dlg-new[open]')
    await page.fill('#dlg-new .ch-path-input', cwd)
    await page.click('#dlg-new .ch-item[data-id="powershell"]')
    await page.click('#dlg-new .btn.primary.go')
    await page.waitForFunction(() => !document.querySelector('#dlg-new[open]'))
    await page.waitForFunction(() => document.querySelectorAll('.tether-tab').length === 1)
    const [shell] = await page.evaluate(() => window.__tether.panelIds())
    await page.locator(`.panel[data-slot-id="${shell}"] .panel-term`).click()
    await page.click('#btn-menu')
    await page.waitForSelector('#app-menu:not([hidden])')
    await clickMenuItem(page, 'note.new')
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    const noteId = (await page.evaluate(() => window.__tether.notes()))[0]!.id
    await renameNoteTab(page, noteId, 'uma-nota-com-um-nome-bem-comprido-para-a-faixa.md')
    await page.locator(`${BAR} .ab-more`).waitFor()

    for (const [label, want] of [['narrow', 430], ['wide', 1000]] as const) {
      const got = await setPaneWidth(app, page, want)
      console.log(label, 'pane', got)
      console.log(label, 'initial', JSON.stringify(await measure(page)))
      for (const id of ['note.strip-language', 'note.rename']) {
        // "Markdown" is pinned by the preset: unpin it first, so both directions are proved. ("Renomear…" is the row note.rename, the pane.rename of the tab menu.)
        if (await shown(page, id)) {
          await togglePin(page, id)
          assert.equal(await shown(page, id), false, `${label}: ${id} leaves the bar once unpinned (${JSON.stringify(await measure(page))})`)
        }
        await togglePin(page, id)
        const m = await measure(page)
        console.log(label, id, 'pinned', JSON.stringify(m))
        assert.ok(await shown(page, id), `${label}: ${id} shows in the bar once pinned (${JSON.stringify(m)})`)
        assert.ok(m.nameWidth > 0, `${label}: the name keeps some room`)
        if (id === 'note.strip-language') {
          await shot(app, join(outDir, `note-strip-pins-${label}.png`))
          await togglePin(page, id)
          assert.equal(await shown(page, id), false, `${label}: ${id} leaves the bar once unpinned again`)
          await togglePin(page, id)
          assert.ok(await shown(page, id), `${label}: ${id} is back once pinned again`)
        }
      }
      await shot(app, join(outDir, `note-strip-pins-${label}-both.png`))
    }
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const dir of [home, cwd]) for (let i = 0; i < 5; i++) {
      try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
