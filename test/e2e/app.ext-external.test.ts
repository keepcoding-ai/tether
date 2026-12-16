// E2E of an extension from outside the product (test/fixtures/external-ext, installed in the test home by its registry) against
// the real tetherd on a private home/pipe, hidden window:
//   1. on: its command is in the palette and opens its pad, which shows main's answer (the bus) and tetherd's (its request);
//      its style.css applies; the pieces of `ui.kit` work in it (the icon, the action bar, the select, whose choice asks tetherd
//      again); "Extensões" lists it. Another one, whose renderer.js does not parse, fails alone
//      and is turned off, with the reason (what else may go wrong: app.ext-external-faults.test.ts);
//   2. turned off on the screen, after the app and tetherd start again: none of its files is imported, its command, its pad
//      and its request are gone, and the screen still lists it.
// Every kill goes through test/kill.ts (pid + creation time).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { parseSettings } from '../../app/shared/settings-file.ts'
import { EXTERNAL_PROBE, installExternal } from '../install-external-ext.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  palette(): { open: boolean; shown: string[] }
  runCommand(id: string): Promise<string>
  commands(): { id: string }[]
}
declare const window: {
  __tether: Hooks
  __externalProbeLoaded?: boolean
  tether: { request(r: unknown): Promise<{ t: string; result?: unknown; code?: string }> }
}
declare const document: { activeElement: { matches(sel: string): boolean } | null; querySelector(sel: string): unknown }
declare function getComputedStyle(el: unknown): { outlineColor: string }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-ext-external-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
// Off only to keep the test out of the person's machine: a global shortcut (computer), the bridge's fixed port (web-bridge).
const isolated = ['computer', 'web-bridge']
const PAD = '.pad[data-pad="external-probe.pad"]'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string, marks: string): Promise<{ app: ElectronApplication; page: Page; errors: string[]; daemon: Owned }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.EXTERNAL_PROBE_MARKS = marks
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
  assert.ok(pid && pidAlive(pid), 'the app spawned a tetherd')
  return { app, page, errors, daemon: await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }) }
}

async function stopDaemon(d: Owned): Promise<void> {
  if (await killOwned(d, { tree: true }) === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline && pidAlive(d.pid)) await sleep(200)
}

const commandIds = (page: Page): Promise<string[]> => page.evaluate(() => window.__tether.commands().map(c => c.id))
const imported = (marks: string): string[] => existsSync(marks) ? readFileSync(marks, 'utf8').split('\n').filter(Boolean).sort() : []
const askDaemon = (page: Page): Promise<{ t: string; result?: unknown; code?: string }> =>
  page.evaluate(() => window.tether.request({ t: 'ext-request', ext: 'external-probe', name: 'hello', args: { from: 'teste' } }))

test('app external extension: loads in the window, the app and tetherd; off → restart → nothing of it is imported', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-ext-external-'))
  const marks = join(home, 'marks.txt')
  installExternal(home, EXTERNAL_PROBE)
  const broken = join(home, 'broken-source')
  mkdirSync(broken)
  writeFileSync(join(broken, 'manifest.json'), JSON.stringify({ id: 'broken-probe', version: '1.0.0', displayName: 'Sonda quebrada', hosts: ['renderer'], engines: { tether: '^1.0' }, access: ['nada'] }))
  writeFileSync(join(broken, 'renderer.js'), 'export const = 1\n')
  installExternal(home, broken)
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['external-probe', 'broken-probe'], disabled: isolated } }))
  let app: ElectronApplication | undefined
  let daemon: Owned | undefined
  try {
    // ---------- 1. on ----------
    let page: Page
    let errors: string[]
    ;({ app, page, errors, daemon } = await launch(home, marks))
    await page.waitForFunction(() => window.__externalProbeLoaded === true)
    assert.deepEqual(imported(marks), ['daemon', 'main'], 'each process imported its file once')
    await page.keyboard.press('Control+Shift+P')
    await page.waitForFunction(() => window.__tether.palette().open)
    await page.keyboard.type('mostrar a sonda de fora')
    await page.waitForFunction(() => window.__tether.palette().shown[0] === 'external-probe.show')
    await page.keyboard.press('Enter')
    await page.locator(`${PAD} [data-from="main"]`, { hasText: 'olá do app' }).waitFor()
    await page.locator(`${PAD} [data-from="daemon"]`, { hasText: 'olá do tetherd para renderer' }).waitFor()
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.external-probe')).outlineColor === 'rgb(1, 2, 3)')
    await page.locator(`${PAD} .external-probe-head > svg.ph`).waitFor()
    await page.locator(`${PAD} .action-bar [data-id="external-probe.ask"]`).waitFor()
    await page.locator(`${PAD} .tsel[data-label="Quem pergunta"]`).click()
    await page.locator('#ctx-menu.tsel-menu [role="menuitemradio"]', { hasText: 'A pessoa' }).click()
    await page.locator(`${PAD} [data-from="daemon"]`, { hasText: 'olá do tetherd para pessoa' }).waitFor()

    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    const row = page.locator('.ext-row[data-ext="external-probe"]')
    await row.waitFor()
    assert.equal(await row.getAttribute('data-state'), 'enabled')
    assert.match(await row.locator('.ext-meta').innerText(), /janela, app, tetherd/)
    const bad = page.locator('.ext-row[data-ext="broken-probe"]')
    assert.equal(await bad.getAttribute('data-state'), 'fault', 'it fails by itself: the app turned it off')
    assert.equal(await bad.locator('.ext-toggle').getAttribute('aria-checked'), 'false')
    assert.match(await bad.locator('.ext-reason').innerText(), /renderer\.js não carregou/)
    const toggle = row.locator('.ext-toggle'), question = page.locator('dialog[data-dialog="extension-turn-on"]')
    const isNow = (on: boolean) => page.waitForSelector(`.ext-row[data-ext="external-probe"] .ext-toggle[aria-checked="${on}"]`)
    await toggle.click()
    await isNow(false)
    // Off takes one click; on is asked, and Esc leaves it off with the keyboard on the switch.
    await toggle.click()
    await question.waitFor()
    await page.keyboard.press('Escape')
    await question.waitFor({ state: 'detached' })
    await page.waitForFunction(() => document.activeElement?.matches('.ext-row[data-ext="external-probe"] .ext-toggle[aria-checked="false"]') === true)
    await toggle.click()
    await question.locator('button.choice[data-choice="turn-on"]').click()
    await isNow(true)
    await toggle.click()
    await isNow(false)
    assert.deepEqual(errors, [], 'no page errors')
    const saved = parseSettings(readFileSync(join(home, 'settings.json'), 'utf8')).value.extensions as { disabled?: string[] }
    assert.ok(saved.disabled?.includes('external-probe'))
    await killElectron(app, root)
    app = undefined
    await stopDaemon(daemon)
    daemon = undefined
    writeFileSync(marks, '')

    // ---------- 2. off ----------
    ;({ app, page, errors, daemon } = await launch(home, marks))
    await page.waitForFunction(() => window.__tether.commands().length > 0)
    assert.deepEqual(imported(marks), [], 'neither the app nor tetherd imported it')
    assert.equal(await page.evaluate(() => window.__externalProbeLoaded), undefined, 'nor the window')
    assert.deepEqual((await commandIds(page)).filter(id => id.includes('external-probe')), [])
    assert.equal(await page.locator('[data-pad="external-probe.pad"]').count(), 0, 'no pad and no icon of it')
    assert.notEqual((await askDaemon(page)).result, 'olá do tetherd para teste', 'its daemon half answers nobody')
    await page.evaluate(() => window.__tether.runCommand('extensions.show'))
    const rowOff = page.locator('.ext-row[data-ext="external-probe"]')
    await rowOff.waitFor()
    assert.equal(await rowOff.getAttribute('data-state'), 'disabled')
    assert.deepEqual(errors, [], 'no page errors')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    if (daemon) await stopDaemon(daemon)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
