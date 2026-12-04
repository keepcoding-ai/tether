// E2E of what a daemon `state` event that changes nothing visible costs the panel headers: the status bars must not be
// rewritten (text, class, title, aria-label) when the values they show are the same. Counts DOM mutations in every
// panel's status bar (and the panel's own attributes) over EVENTS state events that only change memoryMB.
//   TETHER_PERF_NOBUILD is not needed: the test uses the current app/dist.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { ptydEnv, stopPtyd } from './ptyd-driver.ts'

type Hooks = { panelIds(): string[]; slots(): SlotState[]; connection(): { connected: boolean; pid?: number } | undefined }
declare const window: { __tether: Hooks; __headerMutations: number; __headerObserver?: { disconnect(): void }; requestAnimationFrame(cb: () => void): number }
declare const document: { querySelectorAll(selector: string): { length: number; forEach(cb: (el: unknown) => void): void } }
declare const MutationObserver: new (cb: (records: unknown[]) => void) => { observe(el: unknown, o: object): void; disconnect(): void }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-hdr-${process.pid}`
const EVENTS = 40
const PANELS = 3

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  ptydEnv(env, undefined)
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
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
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  return (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
}

const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => { window.requestAnimationFrame(() => { window.requestAnimationFrame(() => r()) }) }))

test('header: a state event that changes nothing visible mutates no panel header', { timeout: 300_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-hdr-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))!.pid!
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const shells: string[] = []
    for (let i = 0; i < PANELS; i++) shells.push(await createShell(page, root))
    await page.waitForFunction(ids => ids.every(id => window.__tether.slots().some(s => s.slotId === id && s.status === 'running')), shells, { timeout: 20_000 })
    await frames(page)
    await page.evaluate(() => {
      window.__headerMutations = 0
      const obs = new MutationObserver(records => { window.__headerMutations += records.length })
      document.querySelectorAll('.panel').forEach(p => {
        obs.observe(p, { attributes: true })
        const bar = (p as { querySelector(s: string): unknown }).querySelector('.status-bar')
        if (bar) obs.observe(bar, { subtree: true, childList: true, characterData: true, attributes: true })
      })
      window.__headerObserver = obs
    })
    const watched = await page.evaluate(() => document.querySelectorAll('.panel .status-bar').length)
    assert.ok(watched >= 1, `status bars watched: ${watched}`)
    const send = (s: SlotState): Promise<void> => app!.evaluate(({ BrowserWindow }, ev) => {
      const w = BrowserWindow.getAllWindows().find(x => /\/renderer\/index\.html(\?|$)/.test(x.webContents.getURL()))
      w!.webContents.send('tether:event', ev)
    }, { t: 'state', slot: s })
    const slots = (await page.evaluate(() => window.__tether.slots())).filter(s => shells.includes(s.slotId))
    for (let i = 0; i < EVENTS; i++) {
      for (const s of slots) await send({ ...s, memoryMB: (s.memoryMB ?? 100) + 1 + i } as SlotState)
      await frames(page)
    }
    const mutations = await page.evaluate(() => window.__headerMutations)
    console.log(`status bars watched: ${watched}; header mutations over ${EVENTS} x ${slots.length} state events that change only memoryMB: ${mutations}`)
    assert.equal(mutations, 0, `header mutations: ${mutations}`)
  } finally {
    if (app) await killElectron(app, root)
    for (const d of daemons) await killOwned(d, { tree: true })
    await stopPtyd(home)
    try { rmSync(home, { recursive: true, force: true }) } catch { /* daemon files may linger a moment */ }
  }
})
