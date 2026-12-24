// E2E of a link's quick view: a tetherd in this process on a private home and pipe, the real app on the same pipe, hidden window
// 1366x768. Nothing touches the person's tether, no LLM.
//   1. Ctrl+Alt+click ("Espiar") on a file path written in a channel speech opens the small card docked over the channel, with
//      the file in it (the note editor "Abrir em guia" would open);
//   2. closing it leaves no tab behind;
//   3. Ctrl+Shift+click ("Visualizar") opens the large card, the same file;
//   4. the right button on the link: the menu has "Espiar" and "Visualizar" with their gestures;
//   5. a plain click on the link shows the file in the large card first, with no tab;
//   6. a plain click on an address shows it in the large card, and closing the card closes the tab born for it; "Ir até a
//      guia" keeps it;
//   7. with a default desk the card says "Abrir em <desk>": the address's tab and the file's tab go there, the person stays;
//      the link of a file that has a tab reveals it, with no card.
// Run alone: node --test test/e2e/app.link-preview.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'
import { inBrowser } from './browser-kit.ts'

type Hooks = {
  ext: { channels: { run(id: string, arg?: unknown): void } }
  notes(): { id: string; path: string }[]
  activeDesk(): string
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  switchDesk(id: string): void
  deskOf(id: string): string | undefined
  panelIds(): string[]
}
declare const window: { __tether: Hooks; tether: { settingsSet(key: string, value: unknown): Promise<unknown> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const SHOTS = process.env.LINK_PREVIEW_SHOTS_DIR ?? 'C:/atrium/.tmp/tether-chat-texto/link-piece'
const slash = (p: string): string => p.replace(/\\/g, '/')

type Tabs = { registry: { list(): { tabId: string; url: string }[] } }

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack ?? e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

/** The card's body shows the file's third line (Monaco draws a space as U+00A0: it is read back as a plain space). */
const SHOWS_FILE = (): boolean => String(document.querySelector('#peek .peek-body')?.innerText ?? '').replace(/ /g, ' ').includes('linha tres')

/** What the card shows now: open, its mode and size, what kind of screen, its width, and the text of its body. */
async function card(page: Page): Promise<{ open: boolean; mode?: string; size?: string; screen?: string; width: number; text: string }> {
  return page.evaluate(() => {
    const root = document.getElementById('peek')
    const box = root?.querySelector('.peek-card')?.getBoundingClientRect()
    return {
      open: root?.dataset.open === 'true',
      mode: root?.dataset.mode,
      size: root?.dataset.size,
      screen: root?.querySelector('.peek-screen')?.dataset.screen,
      width: Math.round(box?.width ?? 0),
      text: String(root?.querySelector('.peek-body')?.innerText ?? ''),
    }
  })
}

test('link preview: Ctrl+Alt+click peeks a file in the small docked card, Ctrl+Shift+click in the large one', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, channelOf: () => undefined, door, log: m => logs.push(m) })
  const doorApi = door.apiFor('channels', own)
  const api: ChannelsApi = { slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery, events: doorApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(doorApi, Promise.resolve(ch))) own.add(d)

  const site = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>Pagina do link</title><link rel="icon" href="data:,"><h1>PAGINA DO LINK</h1>') })
  await new Promise<void>(r => site.listen(0, '127.0.0.1', () => r()))
  const address = `http://localhost:${(site.address() as AddressInfo).port}/pagina`

  let app: ElectronApplication | undefined
  try {
    const dir = join(home, 'obra')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'alvo.ts')
    writeFileSync(file, 'linha um\nlinha dois\nlinha tres\nlinha quatro\nlinha cinco\n')
    const f = slash(file)

    const made = await ch.create(USER, { name: 'espiar' })
    assert.ok(made.ok)
    const id = made.channel.id
    const said = await ch.say(USER, id, { body: `abra o arquivo ${f} agora` })
    assert.ok(said.ok)
    const seq = said.line.seq
    const second = join(dir, 'outro.ts')
    writeFileSync(second, 'linha um\nlinha dois\nlinha tres\n')
    const linked = await ch.say(USER, id, { body: `veja ${address} também` })
    assert.ok(linked.ok)
    const other = await ch.say(USER, id, { body: `e o ${slash(second)} depois` })
    assert.ok(other.ok)

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1366, 768))
    await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), id)
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    await pane.waitFor({ state: 'visible' })
    const link = pane.locator(`.ch-msg[data-seq="${seq}"] a.ch-link`).first()
    await link.waitFor()
    assert.equal(slash(await link.innerText()), f)

    // A hidden window never embeds a tab's native view: holding the app's own freeze signal paints its still picture of the page.
    const pagePhoto = async (name: string): Promise<void> => {
      await page.evaluate(() => {
        const hold = document.createElement('div')
        hold.id = 'e2e-hold'
        hold.setAttribute('data-freezes', '')
        hold.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px'
        document.body.append(hold)
      })
      await page.locator('img[data-surface-freeze]:visible').first().waitFor()
      await page.screenshot({ path: join(SHOTS, name) })
      await page.evaluate(() => document.getElementById('e2e-hold')?.remove())
      await page.waitForFunction(() => document.querySelector('img[data-surface-freeze]') === null)
    }

    const closeCard = async (): Promise<void> => {
      await page.locator('#peek .peek-close:visible').first().click()
      await page.waitForFunction(() => document.getElementById('peek')?.dataset.open !== 'true')
    }

    // ---- 1. Espiar: the small card, docked over the channel, with the file ----
    await link.click({ modifiers: ['Control', 'Alt'] })
    await page.waitForFunction(() => document.getElementById('peek')?.dataset.open === 'true')
    await page.waitForFunction(SHOWS_FILE)
    const small = await card(page)
    assert.equal(small.mode, 'docked', JSON.stringify(small))
    assert.equal(small.size, 'docked', JSON.stringify(small))
    assert.equal(small.screen, 'note', 'the note editor shows the file')
    assert.ok(small.width > 0 && small.width < 700, `a small card: ${small.width}px`)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(SHOTS, 'espiar.png') })

    // ---- 2. closing leaves no tab ----
    await closeCard()
    assert.equal((await page.evaluate(() => window.__tether.notes())).length, 0, 'no note tab was opened')

    // ---- 3. Visualizar: the large card, the same file ----
    await link.click({ modifiers: ['Control', 'Shift'] })
    await page.waitForFunction(() => document.getElementById('peek')?.dataset.open === 'true')
    await page.waitForFunction(SHOWS_FILE)
    const large = await card(page)
    assert.equal(large.mode, 'docked', JSON.stringify(large))
    assert.equal(large.size, 'large', JSON.stringify(large))
    assert.equal(large.screen, 'note')
    assert.ok(large.width > small.width + 300, `a large card: ${large.width}px against ${small.width}px`)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(SHOTS, 'visualizar.png') })
    await closeCard()

    // ---- 4. the menu has both, with their gestures ----
    await link.click({ button: 'right' })
    await page.waitForSelector('#ctx-menu')
    const rows = (await page.locator('#ctx-menu li').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim())
    assert.ok(rows.some(r => r.startsWith('Espiar') && r.includes('Ctrl+Alt+clique')), `menu: ${rows.join(' | ')}`)
    assert.ok(rows.some(r => r.startsWith('Visualizar') && r.includes('Ctrl+Shift+clique')), `menu: ${rows.join(' | ')}`)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.getElementById('ctx-menu') === null)

    // ---- 5. a plain click: the large card first, no tab; with no default desk the button is the usual one ----
    const opened = (): Promise<unknown> => page.waitForFunction(() => document.getElementById('peek')?.dataset.open === 'true')
    const shut = (): Promise<unknown> => page.waitForFunction(() => document.getElementById('peek')?.dataset.open !== 'true')
    await link.click()
    await opened()
    await page.waitForFunction(SHOWS_FILE)
    const plain = await card(page)
    assert.equal(plain.size, 'large', JSON.stringify(plain))
    assert.equal(plain.screen, 'note')
    assert.equal((await page.locator('#peek button.peek-open:visible').innerText()).trim(), 'Abrir nesta mesa')
    await closeCard()
    assert.equal((await page.evaluate(() => window.__tether.notes())).length, 0, 'no note tab was opened')

    // ---- 6. an address: the tab born for the card closes with it ----
    const web = pane.locator(`.ch-msg[data-seq="${linked.line.seq}"] a.ch-link`).first()
    const tabs = (): Promise<number> => inBrowser(app!, () => (globalThis as unknown as { __browserTabs: Tabs }).__browserTabs.registry.list().length)
    const tabsBecome = async (n: number, what: string): Promise<void> => {
      for (let i = 0; i < 100 && await tabs() !== n; i++) await new Promise(r => setTimeout(r, 100))
      assert.equal(await tabs(), n, what)
    }
    const shown = async (): Promise<string> => {
      await web.click()
      await opened()
      return (await page.locator('#peek .peek-pane').getAttribute('data-pane'))!
    }
    await shown()
    assert.equal((await card(page)).size, 'large')
    await tabsBecome(1, 'the card has a tab of the browser')
    await page.mouse.move(5, 5)
    await pagePhoto('endereco-sem-mesa-padrao.png')
    await closeCard()
    await tabsBecome(0, 'closing the card closed the tab born for it')

    const desk = await page.evaluate(() => window.__tether.activeDesk())
    const kept = await shown()
    await page.locator('#peek button.qv-go:visible').click()
    await shut()
    assert.notEqual(await page.evaluate(() => window.__tether.activeDesk()), desk, 'went to the tab')
    await tabsBecome(1, '"Ir até a guia" keeps the tab')
    assert.ok(await page.evaluate(p => window.__tether.deskOf(p), kept))
    await page.evaluate(d => window.__tether.switchDesk(d), desk)

    // ---- 7. with a default desk the card names it and sends the target there ----
    const chosen = await page.evaluate(d => window.__tether.createDesk('after', d), desk)
    await page.evaluate(d => window.__tether.switchDesk(d), desk)
    await page.locator(`.seg[data-desk="${chosen}"]:visible`).click({ button: 'right' })
    await page.locator('#ctx-menu li', { hasText: 'Mesa padrão' }).click()
    // The mark on the desk and the checked row, in one photo.
    await page.locator(`.seg[data-desk="${chosen}"]:visible`).click({ button: 'right' })
    await page.locator('#ctx-menu li', { hasText: 'Mesa padrão' }).waitFor()
    await page.screenshot({ path: join(SHOTS, 'menu-mesa-padrao.png') })
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.getElementById('ctx-menu') === null)
    await pane.waitFor({ state: 'visible' })

    const moved = await shown()
    const button = page.locator('#peek button.peek-open:visible')
    assert.match((await button.innerText()).trim(), /^Abrir em /)
    await pagePhoto('abrir-em-mesa.png')
    await button.click()
    await shut()
    await page.waitForFunction(([p, d]) => window.__tether.deskOf(p!) === d, [moved, chosen] as const)
    assert.equal(await page.evaluate(() => window.__tether.activeDesk()), desk, 'the person stays where she is')
    await tabsBecome(2, 'the kept tabs stay')
    await page.evaluate(d => window.__tether.switchDesk(d), chosen)
    await page.locator('img[data-surface-freeze]').waitFor({ state: 'detached' })
    await page.mouse.move(5, 5)
    await pagePhoto('guia-na-mesa-padrao.png')
    await page.evaluate(d => window.__tether.switchDesk(d), desk)
    await pane.waitFor({ state: 'visible' })

    await link.click()
    await opened()
    await page.waitForFunction(SHOWS_FILE)
    assert.match((await button.innerText()).trim(), /^Abrir em /)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(SHOTS, 'abrir-em-mesa-arquivo.png') })
    await button.click()
    await shut()
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    const note = (await page.evaluate(() => window.__tether.notes()))[0]!.id
    assert.equal(await page.evaluate(n => window.__tether.deskOf(n), note), chosen)
    assert.equal(await page.evaluate(() => window.__tether.activeDesk()), desk)

    await link.click()
    await page.waitForFunction(d => window.__tether.activeDesk() === d, chosen)
    assert.notEqual(await page.evaluate(() => document.getElementById('peek')?.dataset.open), 'true', 'a file with a tab is revealed, with no card')

    // ---- 8. her star on "Abrir em guia, nesta mesa": the plain click opens here, with no card and not in the default desk ----
    await page.evaluate(d => window.__tether.switchDesk(d), desk)
    await page.evaluate(() => window.tether.settingsSet('links.plainClick', 'follow'))
    const ids = (): Promise<string[]> => inBrowser(app!, () => (globalThis as unknown as { __browserTabs: Tabs }).__browserTabs.registry.list().map(t => t.tabId))
    const before = await ids()
    await pane.waitFor({ state: 'visible' })
    await web.click()
    await tabsBecome(before.length + 1, 'the starred row opened a tab')
    const here = (await ids()).find(t => !before.includes(t))!
    await page.waitForFunction(([t, d]) => window.__tether.panelIds().some(p => p.includes(t!) && window.__tether.deskOf(p) === d), [here, desk] as const)
    assert.notEqual(await page.evaluate(() => document.getElementById('peek')?.dataset.open), 'true', 'no card')

    // ---- 9. with the default desk unmarked, the quick view and its button are as before ----
    await page.evaluate(() => window.tether.settingsSet('links.plainClick', 'view'))
    await page.evaluate(d => window.__tether.switchDesk(d), desk)
    await page.locator(`.seg[data-desk="${chosen}"]:visible`).click({ button: 'right' })
    await page.locator('#ctx-menu li', { hasText: 'Mesa padrão' }).click()
    await page.waitForFunction(() => document.getElementById('ctx-menu') === null)
    // The tab of step 8 is in front of the channel's: the channel is brought forward again.
    await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), id)
    await pane.waitFor({ state: 'visible' })
    await pane.locator(`.ch-msg[data-seq="${other.line.seq}"] a.ch-link`).first().click()
    await opened()
    await page.waitForFunction(SHOWS_FILE)
    assert.equal((await button.innerText()).trim(), 'Abrir nesta mesa')
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(SHOTS, 'sem-mesa-padrao-botao.png') })
    await button.click()
    await shut()
    await page.waitForFunction(() => window.__tether.notes().length === 2)
    const born = (await page.evaluate(() => window.__tether.notes())).find(n => n.id !== note)!.id
    assert.equal(await page.evaluate(n => window.__tether.deskOf(n), born), desk)
    await page.mouse.move(5, 5)
    await page.screenshot({ path: join(SHOTS, 'sem-mesa-padrao-resultado.png') })
  } finally {
    site.close()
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
