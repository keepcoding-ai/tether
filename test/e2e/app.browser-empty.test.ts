// E2E of the Browser desk's empty state: the app built with TETHER_TEST_EXTENSIONS=1, hidden window, private home and pipe, real tetherd.
// The Browser desk has no tab: its frame shows "Nova guia" and the address box. She types the path of a page of a temp folder
// (file:///…html) in the box and presses Enter: her tab is born at that address, as if she had opened a tab and typed it in the bar.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { daemonMain, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'

type Pane = { id: string; tabId?: string; owner?: string; url: string; state: string; title: string }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    runCommand(id: string): Promise<void>
    activeDesk(): string
    browserPanes(): Pane[]
  }
}

const pipe = `\\\\.\\pipe\\tether-bremp-${process.pid}`
const artifacts = 'C:/atrium/.tmp/browser-empty'

async function until<T>(what: string, fn: () => Promise<T | undefined | false | null>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('browser: the empty Browser desk opens a tab at the address typed in its box', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const base = realpathSync.native(mkdtempSync(join(artifacts, 'run-')))
  const home = join(base, 'home')
  const pages = join(base, 'pages')
  mkdirSync(home, { recursive: true })
  mkdirSync(pages, { recursive: true })
  const index = join(pages, 'empty-desk.html')
  writeFileSync(index, '<!doctype html><meta charset="utf-8"><title>Da mesa vazia</title><h1>DA-MESA-VAZIA</h1>')
  const url = pathToFileURL(index).href
  process.env.TETHER_SOUL_CMD = `"${process.execPath}" -e "setInterval(()=>{},1000)" --`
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
    assert.equal(await empty.locator('button[data-action="new-tab"]').textContent(), 'Nova guia')
    const field = empty.locator('input[data-role="empty-desk-address"]')
    assert.equal(await field.getAttribute('placeholder'), 'Digite um endereço ou caminho')
    assert.equal((await win.evaluate(() => window.__tether.browserPanes())).length, 0, 'no tab yet')
    await win.screenshot({ path: join(artifacts, 'empty-desk-before.png') })

    await field.click()
    await win.keyboard.type(index)
    await win.keyboard.press('Enter')
    const born = await until('her tab at that address (the bar shows the path)', async () => (await win.evaluate(() => window.__tether.browserPanes())).find(p => p.url === index && p.owner === 'person'))
    await until('the page loaded', async () => (await win.evaluate(() => window.__tether.browserPanes())).find(p => p.tabId === born.tabId && p.state === 'live' && p.title === 'Da mesa vazia'), 20_000)
    assert.equal((await win.evaluate(() => window.__tether.browserPanes())).length, 1, 'one tab, born from the box')
    assert.ok(url.startsWith('file:///'))
    await win.screenshot({ path: join(artifacts, 'empty-desk-after.png') })
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
  }
})
