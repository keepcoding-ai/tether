// E2E of the tether's select (app/renderer/select-button.ts) on the core's screens, in the Electron app against the real
// tetherd on a private home/pipe/user folder, hidden window:
//   1. "Tema do tether…" (a modal dialog): the list is over the dialog, Esc closes only the list, the keyboard picks a font
//      and it lands in the appearance, each row in its own face;
//   2. "Configurações": a choice setting by the mouse and by the keyboard, its "Redefinir", the disabled look;
//   3. "Atalhos de teclado": the filter.
// With TETHER_SHOT_DIR set, each select open, dark and light. Every kill goes through test/kill.ts.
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
import { assertOnTop, pickFont, pickOption, resizeTo, selectText, shootSelect } from './select-kit.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  terminalAppearance(): { font: string }
  settingsScreen(): { rows: { key: string; value: unknown; configured: boolean; text: string }[] }[]
  runCommand(id: string): Promise<string>
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-selects-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string, userDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_USER_DIR = userDir
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('selects: the font dialog, the settings and the shortcuts use the tether\'s select, by mouse and keyboard', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-selectstest-'))
  const userDir = mkdtempSync(join(tmpdir(), 'tether-selectstest-user-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, userDir))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const menu = page.locator('#ctx-menu.tsel-menu')
    const run = (id: string): Promise<unknown> => page.evaluate(c => window.__tether.runCommand(c), id)

    // 1. The terminal font, in its modal dialog.
    await run('terminal.theme')
    await page.waitForSelector('#dlg-term-theme[open]')
    const font = page.locator('#term-font')
    const fontNow = async (): Promise<string> => (await page.evaluate(() => window.__tether.terminalAppearance())).font
    const before = await fontNow()
    await font.focus()
    await page.keyboard.press('Enter')
    await menu.waitFor()
    await assertOnTop(page)
    const faces = await menu.locator('[role=menuitemradio]').evaluateAll(ls => ls.map(l => (l as unknown as { style: { fontFamily: string } }).style.fontFamily))
    assert.equal(new Set(faces).size, faces.length, 'each row is written in its own face')
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    assert.equal(await page.locator('#dlg-term-theme[open]').count(), 1, 'Esc closed only the list')
    assert.equal(await font.evaluate(b => b === b.ownerDocument.activeElement), true, 'the focus is back on the button')
    await page.keyboard.press('Space')
    await menu.waitFor()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await menu.waitFor({ state: 'detached' })
    const picked = await font.getAttribute('value')
    assert.notEqual(picked, before)
    await page.waitForFunction(f => window.__tether.terminalAppearance().font === f, picked)
    await pickFont(page, before)
    await page.waitForFunction(f => window.__tether.terminalAppearance().font === f, before)
    await shootSelect(page, font, 'tema-fonte')
    // A narrow, short window: the list stays inside it, scrolls, and reaches its last row without closing.
    await resizeTo(app, page, 420, 300)
    await font.scrollIntoViewIfNeeded()
    await font.click()
    await menu.waitFor()
    await assertOnTop(page)
    await page.keyboard.press('End')
    const lastRow = await menu.locator('[role=menuitemradio]').last().evaluate(li => {
      const r = li.getBoundingClientRect(), m = li.parentElement!.getBoundingClientRect()
      return { focus: li === li.ownerDocument.activeElement, seen: r.top >= m.top - 1 && r.bottom <= m.bottom + 1 }
    })
    assert.deepEqual(lastRow, { focus: true, seen: true }, 'End reaches the last row and shows it')
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    await shootSelect(page, font, 'estreita-tema-fonte')
    await resizeTo(app, page, 1400, 860)
    await page.locator('#btn-term-theme-done').click()

    // 2. The settings.
    await run('settings.show')
    const KEY = 'ui.dimLevel'
    const item = page.locator(`.st-pane .st-item[data-key="${KEY}"]`)
    const level = item.locator('.st-select')
    await level.waitFor()
    const row = () => page.evaluate(k => window.__tether.settingsScreen()[0]?.rows.find(r => r.key === k), KEY)
    const until = async (what: string, ok: (r: { value: unknown; configured: boolean; text: string }) => boolean): Promise<void> => {
      const end = Date.now() + 10_000
      for (;;) {
        const r = await row()
        if (r && ok(r)) return
        if (Date.now() > end) assert.fail(`never: ${what} (${JSON.stringify(r)})`)
        await sleep(100)
      }
    }
    const first = (await row())!
    const firstText = await selectText(level)
    const other = firstText === 'Forte' ? 'Fraco' : 'Forte'
    await level.scrollIntoViewIfNeeded()
    await level.click()
    await menu.waitFor()
    await assertOnTop(page)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    assert.equal(await level.count(), 1, 'Esc closed only the list, not the settings card')
    await pickOption(page, level, other)
    await until('the mouse pick is written', r => r.configured && r.value !== first.value)
    assert.equal(await selectText(level), other)
    await shootSelect(page, level, 'configuracoes')
    await item.locator('.st-reset').click()
    await until('reset goes back to the default', r => !r.configured && r.value === first.value)
    assert.equal(await selectText(level), firstText)
    await level.focus()
    await page.keyboard.press('ArrowDown')
    await menu.waitFor()
    await page.keyboard.press(other[0]!.toLowerCase())
    await page.keyboard.press('Enter')
    await until('the keyboard pick is written', r => r.configured && r.value !== first.value)

    // 3. The shortcuts' filter.
    await run('keybindings.show')
    const filter = page.locator('.kb-filter')
    await filter.waitFor()
    assert.equal(await selectText(filter), 'Todos')
    await shootSelect(page, filter, 'atalhos-filtro')
    await pickOption(page, filter, 'Sem atalho')
    assert.equal(await filter.getAttribute('value'), 'unbound')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (let i = 0; i < 5; i++) {
      try { for (const d of [home, userDir]) rmSync(d, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
