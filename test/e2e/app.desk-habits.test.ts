// E2E of the habits of the desks (hidden window, private home/pipe, real tetherd, CLAUDE* stripped): what a new pane is suggested
// comes from the desk where it will be born.
//   1. a shell opened in folder A on desk 1 and one in folder B on desk 2 (by the "Novo painel…" popup, the person's way);
//   2. both are parked on a third desk, so desks 1 and 2 hold no pane that would point at a folder;
//   3. back on desk 1 the popup suggests A; on desk 2, B; on a brand new desk with no habit, the last of the overall habit (B).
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

type Snap = { highlight: string | undefined; folder: string; effectiveFolder: string }
type Hooks = {
  panelIds(): string[]
  connection(): { connected: boolean; pid?: number } | undefined
  profiles(): { id: string }[]
  chooser(): Snap | undefined
  slots(): { slotId: string; kind: string; cwd: string }[]
  desks(): { id: string; panes: string[] }[]
  activeDesk(): string
  switchDesk(id: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  movePaneToDesk(slotId: string, deskId: string): void
}
declare const window: { __tether: Hooks }
declare const document: { querySelectorAll(sel: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-deskhabits-${process.pid}`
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
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
  return { app, page }
}

const noDialog = (page: Page) => page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)

/** The "Novo painel…" popup, a PowerShell opened in `folder`, in the desk on the screen. */
async function openShellIn(page: Page, folder: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.slots().map(s => s.slotId))
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', folder)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go') // two steps: the click selects, the button opens
  await noDialog(page)
  await page.waitForFunction(b => window.__tether.slots().length > b.length, before)
  const fresh = (await page.evaluate(() => window.__tether.slots())).filter(s => !before.includes(s.slotId))
  assert.equal(fresh.length, 1)
  return fresh[0]!.slotId
}

/** What the popup suggests on the desk on the screen, once the habits answered; the popup is closed again. */
async function suggestedHere(page: Page, expected: string): Promise<void> {
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.waitForFunction(f => window.__tether.chooser()?.effectiveFolder === f, expected, { timeout: 10_000 }).catch(async () => {
    assert.equal((await page.evaluate(() => window.__tether.chooser()))?.effectiveFolder, expected)
  })
  await page.keyboard.press('Escape')
  await noDialog(page)
}

test('app desk habits: the popup suggests the folder of the desk where the pane will be born', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-habits-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-habits-work-'))
  const folderA = join(work, 'a')
  const folderB = join(work, 'b')
  mkdirSync(folderA); mkdirSync(folderB)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(() => window.__tether.profiles().length >= 3)

    // 1. A on desk 1, B on desk 2.
    const desk1 = await page.evaluate(() => window.__tether.activeDesk())
    const shellA = await openShellIn(page, folderA)
    const desk2 = await page.evaluate(d => window.__tether.createDesk('after', d), desk1)
    await page.evaluate(d => window.__tether.switchDesk(d), desk2)
    const shellB = await openShellIn(page, folderB)
    assert.equal(await page.evaluate(s => window.__tether.desks().find(d => d.panes.includes(s))?.id, shellA), desk1)
    assert.equal(await page.evaluate(s => window.__tether.desks().find(d => d.panes.includes(s))?.id, shellB), desk2)

    // 2. Both shells go to a third desk: desks 1 and 2 keep only their habit.
    const parking = await page.evaluate(d => window.__tether.createDesk('after', d), desk2)
    for (const s of [shellA, shellB]) await page.evaluate(([s, d]) => window.__tether.movePaneToDesk(s!, d!), [s, parking])
    await page.waitForFunction(([a, b, d]) => { const p = window.__tether.desks().find(x => x.id === d)?.panes ?? []; return p.includes(a!) && p.includes(b!) }, [shellA, shellB, parking])

    // 3. Each desk suggests its own folder; a new desk with no habit, the last one opened anywhere.
    await page.evaluate(d => window.__tether.switchDesk(d), desk1)
    await suggestedHere(page, folderA)
    await page.evaluate(d => window.__tether.switchDesk(d), desk2)
    await suggestedHere(page, folderB)
    const fresh = await page.evaluate(d => window.__tether.createDesk('after', d), parking)
    await page.evaluate(d => window.__tether.switchDesk(d), fresh)
    await suggestedHere(page, folderB)
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const dir of [home, work]) {
      for (let i = 0; i < 5; i++) {
        try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) }
      }
    }
  }
})
