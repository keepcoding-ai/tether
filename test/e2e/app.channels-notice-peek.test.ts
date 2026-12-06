// E2E of the click on a chat notification: a channel with no tab opens in the quick view on the speech (no tab made); with a tab, the tab
// comes forward. A tetherd in this process on a private home and pipe,
// the real app on the same pipe, hidden window; the click is the main's `tether:open-target`. Nothing touches the
// person's tether.
// Run alone: node --test test/e2e/app.channels-notice-peek.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  switchDesk(id: string): void
  movePaneToDesk(slotId: string, deskId: string): void
  peekState(): { open: boolean; slotId?: string; routed: boolean; lent: boolean; pane?: string }
  openNote(path: string): Promise<void>
  ext: { channels: { run(id: string, arg?: unknown): void } }
}
declare const window: { __tether: Hooks }
declare const document: { querySelector(s: string): { clientWidth: number; closest(s: string): { classList: { contains(c: string): boolean }; getAttribute(n: string): string | null } | null } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('notification click: no tab opens the channel in the quick view on the speech; with a tab the tab comes forward', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, channelOf: () => undefined, door, log: m => logs.push(m) })
  const doorApi = door.apiFor('channels', own)
  own.add(doorApi.delivery.enable())
  const api: ChannelsApi = { slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery, events: doorApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(doorApi, Promise.resolve(ch))) own.add(d)
  let app: ElectronApplication | undefined
  try {
    const made = await ch.create(USER, { name: 'avisos' })
    assert.ok(made.ok)
    const id = made.channel.id
    for (let i = 1; i <= 60; i++) assert.ok((await ch.say(USER, id, { body: `fala numero ${i}` })).ok)
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    // The extension activated (it did not in the build where the handler's map was declared after the activation).
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    const click = (seq: number) => app!.evaluate(({ BrowserWindow }, t) => { BrowserWindow.getAllWindows()[0]!.webContents.send('tether:open-target', t) }, { kind: 'channel', id, seq })
    const tabs = (): Promise<string[]> => page.evaluate(i => window.__tether.panelIds().filter(p => p.includes(i)), id)

    // No tab: the card, with the channel's view on the speech; no tab is made.
    await click(7)
    await page.waitForSelector('#peek[data-open="true"]')
    await page.waitForSelector(`#peek .ch-pane[data-channel="${id}"]`)
    await page.waitForSelector(`#peek .ch-msg[data-seq="7"]`)
    assert.deepEqual(await tabs(), [], 'a notification makes no tab')
    // The speech is revealed: in view inside the card's list, not only present in the DOM.
    await page.waitForFunction(() => {
      const rect = (sel: string) => (document.querySelector(sel) as unknown as { getBoundingClientRect(): { top: number; bottom: number } } | null)?.getBoundingClientRect()
      const m = rect('#peek .ch-msg[data-seq="7"]')
      const box = rect('#peek .ch-msgs')
      return !!m && !!box && m.top >= box.top - 1 && m.bottom <= box.bottom + 1
    })
    // Closing the card unmounts the view: nothing of the channel stays in the DOM.
    await page.click('#peek .peek-close')
    await page.waitForSelector('#peek', { state: 'hidden' })
    assert.equal(await page.locator(`.ch-pane[data-channel="${id}"]`).count(), 0, 'the view left with the card')
    assert.deepEqual(await tabs(), [])

    // With a tab: the tab comes forward on the speech and the card does not open.
    await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), id)
    await page.waitForSelector(`.ch-pane[data-channel="${id}"]`)
    assert.equal((await tabs()).length, 1)
    await click(9)
    await page.waitForSelector(`.ch-pane[data-channel="${id}"] .ch-msg[data-seq="9"]`)
    assert.equal((await page.evaluate(() => window.__tether.peekState())).open, false, 'a channel with a tab does not use the card')
    assert.equal((await tabs()).length, 1, 'still one tab')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    ch.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
  }
})
