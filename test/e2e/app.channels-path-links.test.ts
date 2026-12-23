// E2E of the file and folder paths written in a channel speech: a tetherd in this process on a private home and pipe, the real
// app on the same pipe, hidden window 1366x768. Nothing touches the person's tether, no LLM.
//   1. an absolute path of an existing file in loose text is a link; a click opens the file in a tab;
//   2. the same path with ":3" opens the file at line 3;
//   3. a path in inline code and in a code block is a link and the text stays monospaced;
//   4. an existing folder is a link;
//   5. an absolute path that does not exist stays text;   6. a relative path stays text;
//   7. a URL holding something path-like: only the URL is a link;
//   8. the right button on the file's link: the menu has "Abrir em guia" and "Copiar caminho";
//   9. Ctrl+click on another file's link opens it in a tab too (the plain click opens in a speech, the text being to read).
// Run alone: node --test test/e2e/app.channels-path-links.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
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

type Hooks = {
  ext: { channels: { run(id: string, arg?: unknown): void } }
  notes(): { id: string; path: string; cursor: { lineNumber: number; column: number } | undefined }[]
}
declare const window: { __tether: Hooks }
declare const document: any
declare const getComputedStyle: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const SHOTS = process.env.CHANNELS_PATH_LINKS_SHOTS_DIR ?? 'C:/atrium/.tmp/tether-chat-texto/m1'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const slash = (p: string): string => p.replace(/\\/g, '/')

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
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

/** A followed link to what has no tab yet is seen in the quick view first: "Abrir nesta mesa" makes it the tab, as the link did. */
async function keep(page: Page): Promise<void> {
  await page.waitForSelector('#peek[data-open="true"]')
  await page.locator('#peek button.peek-open:visible').click()
  await page.waitForSelector('#peek[data-open="true"]', { state: 'detached' })
}

test('channel speech: absolute paths that exist become file links; the rest stays text', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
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

  let app: ElectronApplication | undefined
  try {
    const dir = join(home, 'obra')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'alvo.ts')
    writeFileSync(file, 'linha um\nlinha dois\nlinha tres\nlinha quatro\nlinha cinco\n')
    const f = slash(file)
    const d = slash(dir)
    const missing = slash(join(home, 'obra', 'nao-existe.ts'))
    const url = 'https://exemplo.com/home/user/alvo.ts?x=1'
    const other = join(dir, 'outro.ts')
    writeFileSync(other, 'outro\n')

    const made = await ch.create(USER, { name: 'caminhos' })
    assert.ok(made.ok)
    const id = made.channel.id
    const say = async (body: string): Promise<number> => {
      const r = await ch.say(USER, id, { body })
      assert.ok(r.ok)
      return r.line.seq
    }
    const sPlain = await say(`abra o arquivo ${f} agora`)
    const sLine = await say(`veja a linha ${f}:3 aqui`)
    const sInline = await say(`no codigo \`${f}\` inline`)
    const sBlock = await say(`bloco:\n\n\`\`\`\n${f}\n\`\`\``)
    const sDir = await say(`a pasta ${d} fica ali`)
    const sMissing = await say(`sumiu ${missing} de vez`)
    const sRel = await say('relativo ./src/alvo.ts e src/alvo.ts nada')
    const sUrl = await say(`o site ${url} basta`)
    const sOther = await say(`e o outro ${slash(other)} tambem`)

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1366, 768))
    const openPane = async (): Promise<void> => { await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), id) }
    await openPane()
    const pane = page.locator(`.ch-pane[data-channel="${id}"]`)
    await pane.waitFor({ state: 'visible' })
    const row = (seq: number) => pane.locator(`.ch-msg[data-seq="${seq}"]`)
    const links = (seq: number) => row(seq).locator('a.ch-link')

    // ---- 1. loose text ----
    await links(sPlain).first().waitFor()
    assert.equal(await links(sPlain).count(), 1)
    assert.equal(slash(await links(sPlain).first().innerText()), f)

    // ---- 2. the ":3" suffix is part of the link text ----
    await links(sLine).first().waitFor()
    assert.equal(slash(await links(sLine).first().innerText()), `${f}:3`)

    // ---- 3. code, inline and block: a link, and still monospaced ----
    for (const seq of [sInline, sBlock]) {
      await links(seq).first().waitFor()
      assert.equal(await links(seq).count(), 1)
      assert.equal(slash(await links(seq).first().innerText()), f)
      const mono = await links(seq).first().evaluate(a => {
        const family = (e: any): string => getComputedStyle(e).fontFamily
        const code = a.closest('code, pre')
        return { link: family(a), code: code ? family(code) : '', inCode: code !== null }
      })
      assert.ok(mono.inCode, 'the link stays inside the code element')
      assert.match(mono.link, /mono|consolas|courier/i, `monospaced: ${mono.link}`)
      assert.equal(mono.link, mono.code)
    }

    // ---- 4. a folder ----
    await links(sDir).first().waitFor()
    assert.equal(slash(await links(sDir).first().innerText()), d)

    // ---- 5, 6, 7: the rest is text (let the resolver answer before judging) ----
    await sleep(1500)
    assert.equal(await links(sMissing).count(), 0, 'a path that does not exist is text')
    assert.ok(slash(await row(sMissing).innerText()).includes(missing), 'and the text is still there')
    assert.equal(await links(sRel).count(), 0, 'a relative path is text')
    assert.equal(await links(sUrl).count(), 1, 'a URL is one link')
    assert.equal(await links(sUrl).first().innerText(), url, 'only the URL is a link')

    // ---- 8. the right button on the file's link ----
    await links(sPlain).first().click({ button: 'right' })
    await page.waitForSelector('#ctx-menu')
    const rows = (await page.locator('#ctx-menu li').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim())
    assert.ok(rows.includes('Copiar caminho'), `menu: ${rows.join(' | ')}`)
    assert.ok(rows.includes('Abrir em guia') /* no tab yet: Ctrl+click shows the quick view, so the row has no hint */, `menu: ${rows.join(' | ')}`)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.getElementById('ctx-menu') === null)
    await page.mouse.move(5, 5)

    await page.screenshot({ path: join(SHOTS, 'chat-links.png') })

    // ---- 1 and 2: the clicks open the file in a tab, at the line ----
    const notesOf = (): Promise<{ path: string; cursor?: { lineNumber: number } }[]> => page.evaluate(() => window.__tether.notes())
    const same = (a: string, b: string): boolean => slash(a).toLowerCase() === slash(b).toLowerCase()
    await links(sPlain).first().click()
    await keep(page)
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    assert.ok(same((await notesOf())[0]!.path, file), 'the click opened the file')

    await openPane()
    await pane.waitFor({ state: 'visible' })
    await links(sLine).first().click()
    await page.waitForFunction(() => window.__tether.notes()[0]?.cursor?.lineNumber === 3)
    assert.equal((await notesOf()).length, 1, 'the same file: still one tab')

    // ---- 9. Ctrl+click opens too ----
    await openPane()
    await pane.waitFor({ state: 'visible' })
    await links(sOther).first().waitFor()
    await links(sOther).first().click({ modifiers: ['Control'] })
    await keep(page)
    await page.waitForFunction(() => window.__tether.notes().length === 2)
    assert.ok((await notesOf()).some(n => same(n.path, other)), 'Ctrl+click opened the other file')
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
