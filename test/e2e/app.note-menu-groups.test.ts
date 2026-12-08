// E2E of the note tab's grouped menu, against the real tetherd on a private home/pipe, hidden window:
//   1. right click on a markdown note's tab: the root holds the file rows, the identity block, the submenus "Novo",
//      "Pasta e link" and "Ajustes" and the close row; "Minimapa neste editor" is not at the root, it is inside "Ajustes";
//   2. the preview tab's menu keeps its folder rows in "Pasta e link";
//   3. the note bar's "⋮" is read and printed (the rows it joins from the tab menu are not asserted here).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { renameNoteTab } from './note-helpers.ts'
import { ctxRows, revealCtxItem } from './ctx-menu-helpers.ts'

declare const window: { __tether: { runCommand(id: string): Promise<unknown>; notes(): { id: string }[]; connection(): { pid?: number } | undefined } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-notemenu-${process.pid}`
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
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
  return { app, page }
}

test('app note: the tab menu opens in groups (Novo, Pasta e link, Ajustes)', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-notemenu-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))

    assert.equal(await page.evaluate(() => window.__tether.runCommand('note.new')), 'ran')
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    const id = (await page.evaluate(() => window.__tether.notes()))[0]!.id
    const tab = page.locator(`.tether-tab[data-pane-type="note"][data-slot="${id}"]`)

    // 1. The note tab: grouped root.
    await tab.click({ button: 'right' })
    await page.waitForSelector('#ctx-menu')
    const root1 = await ctxRows(page)
    console.log('note tab root:', JSON.stringify(root1))
    for (const sub of ['Novo', 'Pasta e link', 'Ajustes']) assert.ok(root1.includes(sub), `"${sub}" is a submenu of the root: ${root1.join(' | ')}`)
    for (const label of ['Renomear…', 'Fechar nota']) assert.ok(root1.includes(label), `"${label}" stays at the root`)
    // No loose type rows on top: the first row is the identity block's, as in the agent tab.
    assert.equal(root1.find(r => r !== '—' && r !== ''), 'Renomear…', `the note's root starts at the identity block: ${root1.join(' | ')}`)
    for (const label of ['Salvar nota como…', 'Abrir prévia', 'Abrir prévia ao lado']) assert.ok(!root1.includes(label), `"${label}" is in a submenu`)
    await (await revealCtxItem(page, 'Salvar nota como…')).waitFor()
    assert.ok(!root1.includes('Minimapa neste editor'), 'the minimap row is not at the root')
    assert.ok(!root1.includes('Copiar link do painel') && !root1.includes('Nova nota'), 'folder and new rows are not at the root')
    await (await revealCtxItem(page, 'Minimapa neste editor')).waitFor()
    await page.keyboard.press('Escape')

    // 2. The preview tab.
    await tab.click({ button: 'right' })
    await (await revealCtxItem(page, 'Abrir prévia')).click()
    const previewTab = page.locator('.tether-tab', { hasText: 'Prévia' }).first()
    await previewTab.waitFor()
    await previewTab.click({ button: 'right' })
    await page.waitForSelector('#ctx-menu')
    const root2 = await ctxRows(page)
    console.log('preview tab root:', JSON.stringify(root2))
    assert.ok(root2.includes('Pasta e link') || root2.includes('Copiar link do painel'), `the preview's folder rows are there: ${root2.join(' | ')}`)
    await (await revealCtxItem(page, 'Copiar caminho do arquivo')).waitFor()
    await page.keyboard.press('Escape')

    // 3. The strip's "⋮": printed for the report.
    assert.equal(await page.evaluate(() => window.__tether.runCommand('note.new')), 'ran')
    await page.waitForFunction(() => window.__tether.notes().length === 2)
    const id2 = (await page.evaluate(() => window.__tether.notes())).map(n => n.id).find(n => n !== id)!
    await renameNoteTab(page, id2, 'strip.txt') // the strip belongs to the Monaco engine
    const more = page.locator('.note-strip:not([hidden]) .ab-more').first()
    console.log('strips:', await page.locator('.note-strip').evaluateAll(l => l.map(e => `${(e as HTMLElement).hidden}/${e.querySelectorAll('.ab-more').length}`)))
    if (await more.count()) {
      await more.click()
      await page.waitForSelector('#ctx-menu')
      console.log('strip menu root:', JSON.stringify(await ctxRows(page)))
      await page.keyboard.press('Escape')
    } else console.log('strip menu: the "⋮" button was not found')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) await killOwned(d, { tree: true })
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
