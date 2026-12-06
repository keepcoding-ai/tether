// E2E of the Browser desk's "+": the app built with TETHER_TEST_EXTENSIONS=1, hidden window, private home and pipe, real tetherd.
// The "+" of the tab strip in the Browser desk opens a browser tab there (same group), not the generic empty pane that the
// "no intruders" rule would throw out to another desk; Ctrl+N (pane.new-tab) does the same. The desk stays the active one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { FAKE_SOUL_CMD as FAKE_SOUL, daemonMain, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'

type Pane = { id: string; tabId?: string; owner?: string; url: string; state: string; title: string }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    runCommand(id: string): Promise<void>
    activeDesk(): string
    browserPanes(): Pane[]
  }
}

const pipe = `\\\\.\\pipe\\tether-brplus-${process.pid}`

async function until<T>(what: string, fn: () => Promise<T | undefined | false | null>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch { /* retry */ }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}`)
}

test('browser: the "+" and Ctrl+N in the Browser desk open a browser tab there and do not switch desks', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'tether-brplus-')))
  process.env.TETHER_SOUL_CMD = FAKE_SOUL
  const daemons: Owned[] = []
  let app: Awaited<ReturnType<typeof launchHidden>>['app'] | undefined
  try {
    const launched = await launchHidden(home, pipe)
    app = launched.app
    const win = launched.page
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await win.evaluate(() => window.__tether.runCommand('desk.system.browser.desk'))
    await until('the Browser desk in front', async () => (await win.evaluate(() => window.__tether.activeDesk())) === 'browser.desk')
    const empty = win.locator('.desk-layer[data-desk="browser.desk"] [data-role="empty-desk"]')
    await empty.waitFor({ state: 'visible' })
    await empty.locator('button[data-action="new-tab"]').click()
    await until('the first tab', async () => (await win.evaluate(() => window.__tether.browserPanes())).length === 1)
    const plus = win.locator('.desk-layer[data-desk="browser.desk"] button[data-action="add-tab"]').first()
    await plus.click()
    await until('a second browser tab', async () => (await win.evaluate(() => window.__tether.browserPanes())).length === 2)
    assert.equal(await win.evaluate(() => window.__tether.activeDesk()), 'browser.desk', 'the "+" did not switch desks')
    await win.keyboard.press('Control+N')
    await until('a third browser tab', async () => (await win.evaluate(() => window.__tether.browserPanes())).length === 3)
    assert.equal(await win.evaluate(() => window.__tether.activeDesk()), 'browser.desk', 'the chord did not switch desks')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
  }
})
