// E2E of installing an extension from outside by the "Extensões" screen alone, against the real tetherd on a private home/pipe,
// hidden window. The folder picker is replaced in main (ipcMain 'folder:pick') and so is the trash (a folder of the test). The
// extension is written by the test: one pane that shows the version of the code that drew it.
//   1. install: the card says what installing means, the focus is on Cancelar, Esc drops it and a click a script makes does
//      nothing; a real click installs, and the row waits for the restart;
//   2. after a restart it runs, and its pane is saved with the layout;
//   3. update from the same folder, then back to the version before, each after a restart;
//   4. taken out, its saved pane keeps its place; installed again, the pane opens as it was;
//   5. the "contador" example of the tether-dev skill (read from its .md): installed, its pad counts from the bar, and the count
//      survives a restart (written to settings.json).
// Every kill goes through test/kill.ts (pid + creation time).
// With EXT_INSTALL_SHOTS_DIR set (and only then) it also photographs the window at the key questions and screens into that folder.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { parseSettings } from '../../app/shared/settings-file.ts'
import { writeDocExample } from '../doc-example.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  commands(): { id: string }[]
  runCommand(id: string): Promise<string>
  proposeExtension(folder: string): void
}
declare const window: { __tether: Hooks }
declare const document: { activeElement: { dataset: Record<string, string> } | null; querySelector(sel: string): { click(): void } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-ext-external-install-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const isolated = ['computer', 'web-bridge']
const ID = 'guia-de-fora'
const ROW = `.ext-row[data-ext="${ID}"]`
const PANE = '.guia-de-fora'
const SHOTS = process.env.EXT_INSTALL_SHOTS_DIR

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  await sleep(250)
  await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

function writeSource(dir: string, version: string): void {
  mkdirSync(dir, { recursive: true })
  const pane = { id: ID, idPrefix: `${ID}:`, component: ID, tabComponent: `${ID}-tab`, remote: 'pc-only' }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    id: ID, version, displayName: 'Guia de fora', hosts: ['renderer'], engines: { tether: '^1.0' }, access: [`Nada além da janela (${version})`],
    contributes: { commands: [{ command: `${ID}.open`, title: 'Abrir a guia de fora', category: 'Guia de fora', icon: 'puzzle-piece' }], paneTypes: [pane] },
  }))
  writeFileSync(join(dir, 'renderer.js'), `
const live = new Set()
export function activate(ui) {
  const optionsOf = p => ({ id: p.id, component: '${ID}', tabComponent: '${ID}-tab', title: p.title ?? 'Guia de fora', params: p.params ?? {} })
  return [
    ui.panes.register({
      ...${JSON.stringify(pane)}, hasSlot: false, icon: 'puzzle-piece', optionsOf, work: { none: 'only a text' }, has: id => live.has(id),
      create: () => {
        const element = document.createElement('div')
        element.className = '${ID}'
        element.textContent = 'versão ${version}'
        let id = ''
        return { element, init: p => { id = p.api.id; live.add(id) }, dispose: () => { live.delete(id) } }
      },
    }),
    ui.commands.registerCommand('${ID}.open', () => { ui.panes.open(optionsOf({ id: '${ID}:1' })) }),
  ]
}
`)
}

interface Run { app: ElectronApplication; page: Page; errors: string[]; daemon: Owned }

test('app external extension, by the screen alone: install, use, update, go back, take out, and the saved pane survives', { timeout: 600_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-ext-external-install-'))
  const folder = join(home, 'feitas', 'guia')
  const trash = join(home, 'lixeira')
  mkdirSync(trash)
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  writeSource(folder, '1.0.0')
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: isolated } }))
  const nothingInstalled = (): boolean => {
    const file = join(home, 'extensions', 'installed.json')
    return !existsSync(file) || ((JSON.parse(readFileSync(file, 'utf8')) as { extensions?: unknown[] }).extensions ?? []).length === 0
  }
  const registry = (): { extensions: { id: string; version: string; previous?: { version: string } }[]; removed?: { id: string }[] } => JSON.parse(readFileSync(join(home, 'extensions', 'installed.json'), 'utf8')) as never
  let run: Run | undefined

  async function stop(): Promise<void> {
    if (!run) return
    const { app, daemon } = run
    run = undefined
    await killElectron(app, root)
    if (await killOwned(daemon, { tree: true }) === 'not-ours') console.error(`tetherd cleanup: pid ${daemon.pid} is no longer ours; not killed`)
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && pidAlive(daemon.pid)) await sleep(200)
  }

  /** The app and tetherd again over the same home, with the picker and the trash of the test. */
  async function restart(): Promise<Page> {
    await stop()
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1' })
    const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(String(e)))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid && pidAlive(pid), 'the app spawned a tetherd')
    run = { app, page, errors, daemon: await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }) }
    await app.evaluate(({ ipcMain, shell }, o) => {
      ipcMain.removeHandler('folder:pick')
      ipcMain.handle('folder:pick', () => o.folder)
      const fs = process.getBuiltinModule('node:fs')
      let n = 0
      shell.trashItem = async path => { fs.renameSync(path, `${o.trash}/${Date.now()}-${n++}`) }
    }, { folder, trash })
    return page
  }

  const screen = async (page: Page): Promise<void> => {
    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    await page.waitForSelector('.ext-pane .ext-install')
  }
  const choose = (page: Page, situation: string, choice: string): Promise<void> => page.locator(`dialog[data-dialog="${situation}"] button.choice[data-choice="${choice}"]`).click()
  const fromMenu = async (page: Page, label: string): Promise<void> => {
    await page.locator(`${ROW} .ab-more`).click()
    await page.locator('#ctx-menu li', { hasText: label }).click()
  }
  const saved = async (): Promise<void> => {
    const file = join(home, 'layout.json')
    for (let i = 0; i < 100 && !(existsSync(file) && readFileSync(file, 'utf8').includes(`${ID}:1`)); i++) await sleep(100)
    assert.ok(readFileSync(file, 'utf8').includes(`${ID}:1`), 'the layout has the pane')
  }
  /** To the front: after a restart the "Extensões" tab, active when the app went down, is over it. */
  const toPane = (page: Page): Promise<void> => page.locator(`.tether-tab[data-slot="${ID}:1"]`).click()
  const shows = async (page: Page, version: string): Promise<void> => { await toPane(page); await page.locator(PANE, { hasText: `versão ${version}` }).waitFor() }

  try {
    // ---------- 1. install ----------
    let page = await restart()
    await screen(page)
    const card = page.locator('dialog[data-dialog="extension-install"]')
    await page.locator('.ext-install').click()
    await card.waitFor()
    const text = await card.innerText()
    for (const said of ['Instalar Guia de fora?', 'Versão 1.0.0', ID, folder, 'Sem assinatura: o Tether não sabe quem fez.', '1 comando e 1 tipo de guia', 'O autor diz que ela usa:', 'Nada além da janela', 'Ela poderá fazer neste computador tudo o que você pode. Instale só se confia em quem fez.']) assert.ok(text.includes(said), `${said}\n---\n${text}`)
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.choice), 'cancel')
    await shoot(page, 'card-install')
    await page.evaluate(() => { document.querySelector('dialog[data-dialog="extension-install"] button.choice[data-choice="install"]')!.click() })
    await sleep(500)
    assert.ok(await card.isVisible(), 'a click made by a script does not answer')
    await page.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
    assert.ok(nothingInstalled(), 'cancelled: nothing installed')

    await page.evaluate(f => { window.__tether.proposeExtension(f) }, folder)
    await card.waitFor()
    assert.ok(nothingInstalled(), 'a folder given beforehand only shows the card')
    await choose(page, 'extension-install', 'install')
    await page.locator(ROW).waitFor()
    assert.match(await page.locator(`${ROW} .ext-pending`).innerText(), /Liga depois de "Reiniciar o app"/)
    assert.equal(await page.locator(`${ROW} .ext-outside`).innerText(), 'De fora')
    assert.ok((await page.locator(`${ROW} .ext-source`).innerText()).includes(folder))
    assert.ok(await page.locator('.ext-relaunch').isVisible())

    // ---------- 2. use ----------
    page = await restart()
    await page.waitForFunction(id => window.__tether.commands().some(c => c.id === `${id}.open`), ID)
    await page.evaluate(id => window.__tether.runCommand(`${id}.open`), ID)
    await shows(page, '1.0.0')
    await saved()

    // ---------- 3. update, then back ----------
    await screen(page)
    if (SHOTS) {
      await page.locator(ROW).waitFor()
      await shoot(page, 'screen-installed')
      const sw = page.locator(`${ROW} .ext-toggle`)
      await sw.click()
      await page.locator(`${ROW} .ext-toggle[aria-checked="false"]`).waitFor()
      await sw.click()
      const ask = page.locator('dialog[data-dialog="extension-turn-on"]')
      await ask.waitFor()
      await shoot(page, 'question-turn-on')
      await choose(page, 'extension-turn-on', 'turn-on')
      await ask.waitFor({ state: 'detached' })
      await page.locator(`${ROW} .ext-toggle[aria-checked="true"]`).waitFor()
    }
    await page.locator(`${ROW} .ab-act[data-id="extensions.update"]`).click()
    await page.locator('.ext-said', { hasText: 'Nada novo' }).waitFor()
    writeSource(folder, '2.0.0')
    await page.locator(`${ROW} .ab-act[data-id="extensions.update"]`).click()
    const update = page.locator('dialog[data-dialog="extension-update"]')
    await update.waitFor()
    assert.match(await update.innerText(), /Versão 1\.0\.0 → 2\.0\.0/)
    await choose(page, 'extension-update', 'install')
    await page.locator(`${ROW} .ext-pending`, { hasText: 'A versão 2.0.0 entra no lugar desta' }).waitFor()
    page = await restart()
    await shows(page, '2.0.0')
    await screen(page)
    await fromMenu(page, 'Voltar à versão anterior')
    const back = page.locator('dialog[data-dialog="extension-revert"]')
    await back.waitFor()
    assert.match(await back.innerText(), /Voltar Guia de fora à versão 1\.0\.0\?/)
    await shoot(page, 'question-revert')
    await page.keyboard.press('Escape')
    await back.waitFor({ state: 'detached' })
    assert.equal(registry().extensions[0]!.version, '2.0.0', 'cancelled: nothing changed')
    await fromMenu(page, 'Voltar à versão anterior')
    await choose(page, 'extension-revert', 'revert')
    await page.locator(`${ROW} .ext-pending`, { hasText: 'A versão 1.0.0 entra no lugar desta' }).waitFor()
    assert.deepEqual(registry().extensions.map(e => [e.version, e.previous?.version]), [['1.0.0', '2.0.0']])
    page = await restart()
    await shows(page, '1.0.0')

    // ---------- 4. take out, and install again ----------
    await screen(page)
    await fromMenu(page, 'Tirar…')
    if (SHOTS) {
      await page.locator('dialog[data-dialog="extension-remove"]').waitFor()
      await shoot(page, 'question-remove')
    }
    await choose(page, 'extension-remove', 'remove')
    await page.locator(`${ROW} .ext-pending`, { hasText: 'Tirada' }).waitFor()
    assert.equal(await page.locator(`${ROW} .ext-toggle`).count(), 0)
    assert.equal(readdirSync(trash).length, 1, 'its folder is in the trash')
    assert.deepEqual([registry().extensions, registry().removed?.map(r => r.id)], [[], [ID]])
    page = await restart()
    await toPane(page)
    await page.locator('.ext-off-pane', { hasText: 'A extensão Guia de fora foi tirada.' }).waitFor()
    await saved()
    await screen(page)
    assert.equal(await page.locator(ROW).count(), 0, 'no row of it')
    writeSource(folder, '3.0.0')
    await page.locator('.ext-install').click()
    await choose(page, 'extension-install', 'install')
    await page.locator(ROW).waitFor()
    page = await restart()
    await shows(page, '3.0.0')
    assert.equal(registry().removed, undefined)

    // ---------- 5. the example of the skill: install, count, restart, still counted ----------
    const example = join(home, 'feitas', 'contador')
    writeDocExample(example)
    const COUNTER = '.ext-row[data-ext="contador"]'
    const total = (p: Page) => p.locator('.contador output')
    const countSaved = async (): Promise<void> => {
      const file = join(home, 'settings.json')
      const value = (): unknown => {
        try {
          const { raw, value: tree } = parseSettings(readFileSync(file, 'utf8'))
          return raw['extensions.contador.total'] ?? ((tree.extensions as { contador?: { total?: unknown } } | undefined)?.contador)?.total
        } catch { return undefined }
      }
      for (let i = 0; i < 100 && value() !== 1; i++) await sleep(100)
      assert.equal(value(), 1, 'settings.json holds the count')
    }
    await screen(page)
    await page.evaluate(f => { window.__tether.proposeExtension(f) }, example)
    await page.locator('dialog[data-dialog="extension-install"]').waitFor()
    await choose(page, 'extension-install', 'install')
    await page.locator(COUNTER).waitFor()
    assert.deepEqual(run!.errors, [], 'no page errors before the restart that turns the example on')
    page = await restart()
    await page.waitForFunction(() => window.__tether.commands().some(c => c.id === 'pad.toggle.contador.pad'))
    await page.evaluate(() => window.__tether.runCommand('pad.toggle.contador.pad'))
    await total(page).waitFor()
    assert.equal(await total(page).innerText(), '0')
    await page.locator('.contador .ab-act[data-id="contador.add"]').click()
    await page.locator('.contador output', { hasText: '1' }).waitFor()
    await countSaved()
    assert.deepEqual(run!.errors, [], 'no page errors before the last restart')
    page = await restart()
    // The side bars are restored with the app: toggle the pad only if it did not come back open.
    const open = await total(page).waitFor({ timeout: 5_000 }).then(() => true, () => false)
    if (!open) await page.evaluate(() => window.__tether.runCommand('pad.toggle.contador.pad'))
    await page.locator('.contador output', { hasText: '1' }).waitFor()
    assert.deepEqual(run!.errors, [], 'no page errors')
  } finally {
    await stop().catch(e => console.error(String(e)))
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
