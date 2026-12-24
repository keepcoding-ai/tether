// E2E of a link to a local web page with a `#`: a tetherd in this process on a private home and pipe (its panes hosted in this
// process too: daemon.helpers), the real app on the same pipe, hidden window. Nothing touches the person's tether, no LLM.
//   1. file:///…/page.html#16 clicked in a channel speech, in a note and in a terminal: the preview opens showing scene 16;
//   2. with the page open in a tab, another `#` clicked: the same tab shows the new scene;
//   3. a code link with a line (`:3`, `#4`) still opens the file at that line;
//   4. "Ver código" on the page shows its source.
// LINK_FRAGMENT_REAL_PAGE=<a .html with scenes> also opens a copy of it at #16. Photos: LINK_FRAGMENT_SHOTS_DIR.
// Run alone: node --test test/e2e/app.link-page-fragment.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { userDir } from '../../src/core/paths.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { underTestTmp } from './app-env.ts'
import { killElectron } from './electron.ts'

type Snap = { id: string; path: string; text: string; cursor?: { lineNumber: number; column: number } }
type Hooks = {
  ext: { channels: { run(id: string, arg?: unknown): void } }
  notes(): Snap[]
  note(id: string): Snap | undefined
  openNote(path: string): Promise<void>
  panelIds(): string[]
  activate(id: string): void
  activeId(): string | undefined
  htmlPreviews(): { id: string; path: string }[]
  text(id: string): string
  screenPos(id: string, needle: string): { row: number; col: number } | undefined
  cellSize(id: string): { width: number; height: number } | undefined
}
declare const window: { __tether: Hooks }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const SHOTS = process.env.LINK_FRAGMENT_SHOTS_DIR ?? 'C:/atrium/.tmp/tether-link-fragment'
const REAL_PAGE = process.env.LINK_FRAGMENT_REAL_PAGE
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const slash = (p: string): string => p.replace(/\\/g, '/')

/** It reads its fragment only as it loads, so a scene that changes proves a fresh load on the new address. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>Cenas</title>
<style>body{margin:0;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;background:#fffbe6;color:#222;font-family:sans-serif}
h1{font-size:110px;margin:0}p{font-size:24px}</style>
<h1 id="s">SEM CENA</h1><p id="h"></p>
<script>if (location.hash) document.getElementById('s').textContent = 'CENA ' + location.hash.slice(1)
document.getElementById('h').textContent = 'location.hash = "' + location.hash + '"'</script>
`

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack ?? e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1400, 860))
  return { app, page }
}

/** What each preview guest of the app shows, asked from main (the app itself has no way into a guest). */
function guests(app: ElectronApplication): Promise<{ url: string; text: string }[]> {
  return app.evaluate(async ({ webContents }) => {
    const out: { url: string; text: string }[] = []
    for (const wc of webContents.getAllWebContents()) {
      if (wc.getType() !== 'webview' || wc.isLoading()) continue
      out.push({ url: wc.getURL(), text: String(await wc.executeJavaScript('document.body?.innerText ?? ""').catch(() => '')) })
    }
    return out
  })
}

/** Waits for a guest of the page `name` to show `scene`; fails saying what the guests showed. */
async function sees(app: ElectronApplication, name: string, scene: (text: string, url: string) => boolean, what: string): Promise<{ url: string; text: string }> {
  let seen: { url: string; text: string }[] = []
  for (let i = 0; i < 100; i++) {
    seen = await guests(app)
    const hit = seen.find(g => g.url.split('#')[0]!.endsWith(`/${name}`) && scene(g.text, g.url))
    if (hit) return hit
    await sleep(150)
  }
  throw new Error(`${what}: ${JSON.stringify(seen.map(g => ({ url: g.url, text: g.text.slice(0, 200) })))}`)
}

async function shot(app: ElectronApplication, name: string): Promise<void> {
  await sleep(900) // the card's motion and the guest's first paint
  const b64 = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'))
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(b64, 'base64'))
}

const cardOpen = (page: Page): Promise<unknown> => page.waitForSelector('#peek[data-open="true"]')
async function closeCard(page: Page): Promise<void> {
  await page.locator('#peek .peek-close:visible').first().click()
  await page.waitForFunction(() => document.getElementById('peek')?.dataset.open !== 'true')
}
async function keep(page: Page): Promise<void> {
  await cardOpen(page)
  await page.locator('#peek button.peek-open:visible').click()
  await page.waitForFunction(() => document.getElementById('peek')?.dataset.open !== 'true')
}

async function ctrlClick(page: Page, p: { x: number; y: number }): Promise<void> {
  await page.mouse.move(5, 5)
  await page.keyboard.down('Control')
  await page.mouse.move(p.x, p.y, { steps: 3 })
  await sleep(300)
  await page.mouse.move(p.x + 6, p.y); await sleep(100); await page.mouse.move(p.x, p.y)
  await sleep(400)
  await page.mouse.down(); await page.mouse.up()
  await page.keyboard.up('Control')
  await page.mouse.move(5, 5)
}

test('a clicked local web page opens in the preview on its #fragment: chat, note, terminal', { timeout: 600_000 }, async () => {
  // A tether pane exports the person's real home, pipe and preferences: none of it reaches the daemon of this process.
  for (const k of Object.keys(process.env)) if (/^(TETHER_(?!PTYD_)|CLAUDE)/i.test(k)) delete process.env[k]
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  const pipe = uniquePipe(home)
  // Not TETHER_HOME: the app guard refuses a value the app would only inherit.
  process.env.TETHER_USER_DIR = home
  assert.ok(underTestTmp(userDir()), `preferences of this process are temporary: ${userDir()}`)
  // The computer extension registers a system-wide shortcut: off, or the test takes it from the person.
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['computer'] } }))
  const dir = mkdtempSync(join(tmpdir(), 'tether-lf-'))
  for (const name of ['chat.html', 'nota.html', 'term.html']) writeFileSync(join(dir, name), PAGE)
  writeFileSync(join(dir, 'alvo.ts'), 'linha um\nlinha dois\nlinha tres\nlinha quatro\nlinha cinco\n')
  if (REAL_PAGE) { mkdirSync(join(dir, 'real')); copyFileSync(REAL_PAGE, join(dir, 'real', 'quadro.html')) }
  const url = (name: string, fragment: string): string => `${pathToFileURL(join(dir, name)).href}#${fragment}`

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
    const made = await ch.create(USER, { name: 'regencia' })
    assert.ok(made.ok)
    const channel = made.channel.id
    const say = async (body: string): Promise<number> => {
      const r = await ch.say(USER, channel, { body })
      assert.ok(r.ok)
      return r.line.seq
    }
    const s16 = await say(`veja a cena: ${url('chat.html', '16')}`)
    const s7 = await say(`agora a outra: ${url('chat.html', '7')}`)
    const sColon = await say(`olhe ${slash(join(dir, 'alvo.ts'))}:3 aqui`)
    const sHash = await say(`e ${slash(join(dir, 'alvo.ts'))}#4 ali`)
    const sReal = REAL_PAGE ? await say(`o quadro: ${url('real/quadro.html', '16')}`) : undefined

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function')

    // The shell is born first, while there is no other pane: it is the group the rest opens in.
    await page.click('#btn-new')
    await page.waitForSelector('#dlg-new[open]')
    await page.fill('#dlg-new .ch-path-input', dir)
    await page.click('#dlg-new .ch-item[data-id="powershell"]')
    await page.click('#dlg-new .btn.primary.go')
    await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
    await page.waitForFunction(() => window.__tether.panelIds().length === 1)
    const shell = (await page.evaluate(() => window.__tether.panelIds()))[0]!
    await page.waitForFunction(id => /PS .*>/.test(window.__tether.text(id)), shell, { timeout: 30_000 })

    const pane = page.locator(`.ch-pane[data-channel="${channel}"]`)
    const chat = async (seq: number): Promise<void> => {
      await page.evaluate(i => window.__tether.ext.channels.run('channels.open', { channel: i }), channel)
      const link = pane.locator(`.ch-msg[data-seq="${seq}"] a`).first()
      await link.waitFor({ state: 'visible' })
      await link.click()
    }

    // ---- 1a. chat ----
    console.log('step 1a: chat')
    await chat(s16)
    await cardOpen(page)
    await sees(app, 'chat.html', t => /CENA 16\b/.test(t), 'chat: the card shows scene 16')
    await shot(app, '1a-chat-cena16')
    await keep(page)
    await page.waitForFunction(() => window.__tether.htmlPreviews().length === 1)
    const preview = (await page.evaluate(() => window.__tether.htmlPreviews()))[0]!.id
    await sees(app, 'chat.html', t => /CENA 16\b/.test(t), 'chat: the tab shows scene 16')
    await shot(app, '1a-chat-cena16-guia')

    // ---- 2. the page is open: another # ----
    console.log('step 2: another fragment')
    await chat(s7)
    await page.waitForFunction(id => window.__tether.activeId() === id, preview)
    await sees(app, 'chat.html', t => /CENA 7\b/.test(t), 'the open page shows scene 7')
    assert.equal((await page.evaluate(() => window.__tether.htmlPreviews())).length, 1, 'the same tab, no second one')
    await shot(app, '2-outra-cena7')

    // ---- 4. "Ver código" ----
    console.log('step 4: ver codigo')
    await page.click(`.html-preview[data-preview-id="${preview}"] .hp-strip .ab-act[data-action="source"]`)
    await page.waitForFunction(() => window.__tether.notes().some(n => n.path.toLowerCase().endsWith('chat.html') && n.text.includes('location.hash')))
    await shot(app, '4-ver-codigo')

    // ---- 1b. note ----
    console.log('step 1b: note')
    const md = join(dir, 'nota.md')
    writeFileSync(md, `# Nota\n\ntexto\n\nabra ${url('nota.html', '16')} fim\n`)
    await page.evaluate(p => window.__tether.openNote(p), md)
    await page.waitForFunction(() => window.__tether.notes().some(n => n.path.toLowerCase().endsWith('nota.md') && n.text.length > 0))
    const noteId = (await page.evaluate(() => window.__tether.notes())).find(n => n.path.toLowerCase().endsWith('nota.md'))!.id
    await page.evaluate(id => window.__tether.activate(id), noteId)
    await sleep(1500) // the link provider answers
    await shot(app, '1b-nota-link')
    const point = await page.evaluate(([id, needle]) => {
      const host = document.querySelector(`.note-panel[data-note-id="${id}"]`)
      const walker = document.createTreeWalker(host, 4 /* NodeFilter.SHOW_TEXT */)
      for (let node = walker.nextNode() as any; node; node = walker.nextNode()) {
        const at = String(node.textContent).indexOf(needle)
        if (at < 0) continue
        const r = document.createRange()
        r.setStart(node, at + 2); r.setEnd(node, at + 3)
        const b = r.getBoundingClientRect()
        if (b.width) return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      }
      return undefined
    }, [noteId, 'nota.html'] as [string, string])
    assert.ok(point, 'the link is on the note')
    await ctrlClick(page, point)
    await cardOpen(page)
    await sees(app, 'nota.html', t => /CENA 16\b/.test(t), 'note: scene 16')
    await shot(app, '1b-nota-cena16')
    await closeCard(page)

    // ---- 1c. terminal ----
    console.log('step 1c: terminal')
    await page.evaluate(id => window.__tether.activate(id), shell)
    await page.locator(`.panel[data-slot-id="${shell}"] .panel-term`).click()
    await page.waitForFunction(id => window.__tether.activeId() === id, shell)
    const printed = url('term.html', '16')
    const half = Math.floor(printed.length / 2)
    await page.keyboard.type(`cls; Write-Output ('${printed.slice(0, half)}'+'${printed.slice(half)}')`)
    await page.keyboard.press('Enter')
    await page.waitForFunction(([id, n]) => window.__tether.screenPos(id!, n!) !== undefined, [shell, printed] as [string, string])
    await shot(app, '1c-terminal-link')
    const pos = (await page.evaluate(([id, n]) => window.__tether.screenPos(id!, n!), [shell, printed] as [string, string]))!
    const cell = (await page.evaluate(id => window.__tether.cellSize(id), shell))!
    const box = (await page.locator(`.panel[data-slot-id="${shell}"] .xterm-screen`).boundingBox())!
    await ctrlClick(page, { x: box.x + (pos.col + 10.5) * cell.width, y: box.y + (pos.row + 0.5) * cell.height })
    await cardOpen(page)
    await sees(app, 'term.html', t => /CENA 16\b/.test(t), 'terminal: scene 16')
    await shot(app, '1c-terminal-cena16')
    await closeCard(page)

    // ---- 3. code with a line ----
    console.log('step 3: code link')
    const atLine = async (line: number): Promise<void> => {
      await page.waitForFunction(l => window.__tether.notes().some(n => n.path.toLowerCase().endsWith('alvo.ts') && n.cursor?.lineNumber === l), line)
    }
    await chat(sColon)
    await keep(page)
    await atLine(3)
    await shot(app, '3-codigo-linha3')
    await chat(sHash)
    await atLine(4)
    await shot(app, '3-codigo-cerquilha4')
    assert.equal((await page.evaluate(() => window.__tether.htmlPreviews())).filter(p => p.path.toLowerCase().endsWith('.ts')).length, 0)

    // ---- the person's page, a copy ----
    if (sReal !== undefined) {
      console.log('real page')
      await chat(sReal)
      await cardOpen(page)
      const seen = await sees(app, 'quadro.html', (_t, u) => u.endsWith('#16'), 'real page: opened on #16')
      console.log(`real page: ${seen.url} :: ${seen.text.slice(0, 300).replace(/\s+/g, ' ')}`)
      await sleep(1500)
      await shot(app, '5-quadro-real-16')
      await keep(page)
      await sleep(2500)
      await shot(app, '5-quadro-real-16-guia')
    }
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    ch.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    for (const d of [home, dir]) await removeHome(d)
  }
})
