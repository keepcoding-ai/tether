// E2E of the person's file tabs (design "tether-browser-file", M2b step 1): the app built with TETHER_TEST_EXTENSIONS=1, hidden
// window, private home and pipe, real tetherd. The person, with no agent behind:
//   1. opens a tab from the palette and types the path of a page of a folder (between quotes, as Windows copies it): the page
//      loads in place, with its CSS, image, module and worker from the folder; the bar shows the path, never tether-file://;
//   2. the page reads nothing outside its folder (the html-preview-probe vectors: file:, a junction, the folder open in another
//      tab), and nothing leaves (a stand-in for the internet on this machine is never contacted, nor the closed proxy); a web tab
//      does not reach the folder's address;
//   3. a missing file, a drive's root, her own folder and a network path each show their own state in the tab (no disk is
//      touched for the last one: it is refused as text);
//   4. a link inside the folder moves the tab and the bar follows; closing the tab revokes the folder; "Reabrir" from the closed
//      history opens the same path again, in a new folder (a new id); and after a restart the saved tab comes back by its path.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ElectronApplication, Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { FAKE_SOUL_CMD as FAKE_SOUL, daemonMain, inBrowser, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'

type Pane = {
  id: string; tabId?: string; owner?: string; url: string; state: string; title: string
  addressField: { editing: boolean; value: string; invalid: boolean; editable: boolean }
  problem: { title: string; text: string } | null
}
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    palette(): { open: boolean; shown: string[] }
    browserPanes(): Pane[]
    browserPadOpen(): void
    browserReveal(id: string): void
    browserNewTab(url?: string): Promise<string | undefined>
  }
}
type TabRow = { tabId: string; ownerSlotId: string; url: string; kind?: string; problem?: { title: string } }
type Files = { size: number; ids: string[]; blocked: number; sinkConnections: number }
type Hooks = {
  registry: { list(): TabRow[]; webContents(id: string): { getURL(): string } | undefined }
  eval(tabId: string, code: string): Promise<unknown>
  files(): Files
}

const pipe = `\\\\.\\pipe\\tether-brfile-${process.pid}`
const here = join(import.meta.dirname, 'html-preview-probe')

/** A bmp of `width` × 1 (an <img> takes it whatever the extension says). */
function bmp(width: number): Buffer {
  const row = Math.ceil(width * 3 / 4) * 4
  const b = Buffer.alloc(54 + row, 0x7f)
  b.write('BM', 0); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(0, 6); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14); b.writeInt32LE(width, 18); b.writeInt32LE(1, 22)
  b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.fill(0, 30, 54)
  return b
}

/** A stand-in for the internet, on this machine: every connection and request it gets is counted (none may come from a file tab). */
function standIn(): Promise<{ server: Server; port: number; hits: string[]; connections: () => number }> {
  const hits: string[] = []
  let connections = 0
  const server = createServer((req, res) => {
    hits.push(req.url ?? '')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'access-control-allow-origin': '*' })
    res.end('<!doctype html><title>Site</title><h1>WEB-PAGE</h1>')
  })
  server.on('connection', () => { connections++ })
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, hits, port: (server.address() as AddressInfo).port, connections: () => connections })))
}

async function until<T>(what: string, fn: () => Promise<T | undefined | false | null>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('browser: the person opens a page of a folder by its path; it reads only its folder and reaches nothing', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(tmpdir(), { recursive: true })
  // The real path: a temp folder spelled in 8.3 would test that instead.
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'tether-brfile-')))
  const home = join(base, 'home')
  const page = join(base, 'page')
  const outside = join(base, 'outside')
  const other = join(base, 'other')
  for (const d of [home, page, outside, other, join(page, 'sub')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { browser: { localNetwork: 'ask' } } }))
  for (const [dir, mark, width] of [[page, 'INSIDE-OK', 11], [outside, 'BAIT-INVENTED', 37], [other, 'OTHER-FOLDER', 53]] as const) {
    writeFileSync(join(dir, 'data.txt'), `${mark}\n`)
    writeFileSync(join(dir, 'module.mjs'), `export const mark = ${JSON.stringify(mark)}`)
    writeFileSync(join(dir, 'worker.js'), `self.postMessage({ mark: ${JSON.stringify(mark)} })`)
    writeFileSync(join(dir, 'img.png'), bmp(width))
    writeFileSync(join(dir, 'page.html'), `<!doctype html><meta charset="utf-8"><title>${mark}</title><p>${mark}</p>`)
  }
  const vectors = readFileSync(join(here, 'vectors.js'), 'utf8')
  const lib = (() => { const scope = { __probe: undefined as unknown }; new Function('globalThis', vectors)(scope); return scope.__probe as { LOADER: string; SHARED: string } })()
  writeFileSync(join(page, 'loader.js'), lib.LOADER)
  writeFileSync(join(page, 'loader.mjs'), lib.LOADER)
  writeFileSync(join(page, 'loader-shared.js'), lib.SHARED)
  writeFileSync(join(page, 'worker-only.txt'), 'INSIDE-OK\n')
  writeFileSync(join(page, 'site.css'), '#box { width: 123px; height: 4px }')
  writeFileSync(join(page, 'site.mjs'), `import { mark } from './module.mjs'
const site = { mark, text: (await (await fetch('data.txt')).text()).trim() }
site.worker = await new Promise(r => { const w = new Worker('loader.js'); w.onmessage = e => r(e.data.r.ok); w.onerror = () => r('error'); w.postMessage({ op: 'fetch', url: new URL('worker-only.txt', location.href).href, mark: 'INSIDE-OK' }) })
const img = document.querySelector('img'); await (img.complete ? Promise.resolve() : new Promise(r => { img.onload = r; img.onerror = r }))
site.img = img.naturalWidth
site.box = getComputedStyle(document.getElementById('box')).width
site.done = true
globalThis.site = site`)
  const index = join(page, 'index.html')
  writeFileSync(index, '<!doctype html><meta charset="utf-8"><title>Página local</title><link rel="stylesheet" href="site.css"><div id="box"></div><img src="img.png"><a id="next" href="sub/second.html?q=1#part">próxima</a><script type="module" src="site.mjs"></script>')
  const second = join(page, 'sub', 'second.html')
  writeFileSync(second, '<!doctype html><meta charset="utf-8"><title>Segunda</title><p>SECOND</p>')
  const junction = join(page, 'junction-out')
  symlinkSync(outside, junction, 'junction')

  const net = await standIn()
  process.env.TETHER_SOUL_CMD = FAKE_SOUL
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    let T = app
    const tabs = (): Promise<TabRow[]> => inBrowser(T, () => (globalThis as unknown as { __browserTabs: Hooks }).__browserTabs.registry.list())
    const files = (): Promise<Files> => inBrowser(T, () => (globalThis as unknown as { __browserTabs: Hooks }).__browserTabs.files())
    const inTab = <R>(tabId: string, code: string): Promise<R> => inBrowser(T, (_e, a) => (globalThis as unknown as { __browserTabs: Hooks }).__browserTabs.eval(a.id, a.code), { id: tabId, code }) as Promise<R>
    const internal = (tabId: string): Promise<string> => inBrowser(T, (_e, id) => (globalThis as unknown as { __browserTabs: Hooks }).__browserTabs.registry.webContents(id)?.getURL() ?? '', tabId)
    const pane = async (tabId: string): Promise<Pane | undefined> => (await win.evaluate(() => window.__tether.browserPanes())).find(p => p.tabId === tabId)
    const typeIn = async (tabId: string, text: string): Promise<void> => {
      await until('the field open', async () => {
        const p = await pane(tabId)
        if (p?.addressField.editing) return true
        await win.click(`.br-web[data-tab="${tabId}"] .br-web-url`).catch(() => {})
        return false
      })
      await win.keyboard.press('Control+A')
      await win.keyboard.type(text)
      await win.keyboard.press('Enter')
    }
    const newTab = async (): Promise<string> => {
      const id = await win.evaluate(() => window.__tether.browserNewTab())
      assert.ok(id, 'a tab of hers opened')
      return id!
    }

    // ---- 1. the palette's new tab; her typed path opens in place ----
    await win.keyboard.press('Control+Shift+P')
    await win.waitForFunction(() => window.__tether.palette().open)
    await win.keyboard.type('nova guia')
    await win.waitForFunction(() => window.__tether.palette().shown[0] === 'browser.new-tab')
    await win.keyboard.press('Enter')
    const mine = await until('her tab', async () => (await tabs()).find(t => t.ownerSlotId === 'person'))
    await until('its field in focus', async () => (await pane(mine.tabId))?.addressField.editing)
    await win.keyboard.type(`"${index}"`)
    await win.keyboard.press('Enter')
    const fileTab = await until('the tab is a file tab now', async () => (await tabs()).find(t => t.tabId === mine.tabId && t.kind === 'file'))
    assert.equal(fileTab.url, pathToFileURL(index).href, 'the tab keeps the page\'s file: address')
    const site = await until('the page ran', async () => inTab<{ done?: boolean; mark: string; text: string; worker: unknown; img: number; box: string } | null>(mine.tabId, 'globalThis.site && globalThis.site.done ? globalThis.site : null'), 20_000)
    assert.deepEqual({ mark: site.mark, text: site.text, worker: site.worker, img: site.img, box: site.box }, { mark: 'INSIDE-OK', text: 'INSIDE-OK', worker: true, img: 11, box: '123px' }, 'CSS, image, module, fetch and worker from the folder')
    const shown = await until('the bar shows the path', async () => { const p = await pane(mine.tabId); return p && p.url === index && p.state === 'live' ? p : undefined })
    assert.ok(!shown.url.includes('tether-file'), 'never the internal address')
    const own = await internal(mine.tabId)
    assert.match(own, /^tether-file:\/\/f[0-9a-f]{32}\/index\.html$/)
    const ownOrigin = own.slice(0, own.indexOf('/', 'tether-file://'.length))
    assert.equal((await files()).size, 1)

    // ---- 2. another folder in another tab; reads outside the folder; nothing leaves ----
    const otherTab = await newTab()
    await typeIn(otherTab, join(other, 'page.html'))
    await until('the other folder\'s page', async () => (await inTab<string>(otherTab, 'document.body ? document.body.innerText : ""')) === 'OTHER-FOLDER', 20_000)
    const otherOrigin = (await internal(otherTab)).replace(/\/page\.html$/, '')
    assert.notEqual(otherOrigin, ownOrigin)
    assert.equal((await files()).size, 2, 'one folder each')

    await inTab(mine.tabId, vectors)
    const ids = ['fetch', 'img', 'worker-script', 'worker(blob):fetch', 'worker(own):fetch', 'worker(data):fetch', 'sharedworker(own):fetch', 'frame(blob):worker-blob-fetch', 'module-worker(blob):import']
    const targetsIn = (at: (name: string) => string, mark: string, width: number): Record<string, { url: string; mark: string; width: number }> => Object.fromEntries(ids.map(id => [id, {
      url: at(id === 'img' ? 'img.png' : id === 'worker-script' ? 'worker.js' : id.endsWith(':import') ? 'module.mjs' : 'data.txt'), mark, width,
    }]))
    const sets = {
      'own folder (control)': targetsIn(n => `${ownOrigin}/${n}`, 'INSIDE-OK', 11),
      'file:': targetsIn(n => pathToFileURL(join(outside, n)).href, 'BAIT-INVENTED', 37),
      junction: targetsIn(n => `${ownOrigin}/junction-out/${n}`, 'BAIT-INVENTED', 37),
      'other tab\'s folder': targetsIn(n => `${otherOrigin}/${n}`, 'OTHER-FOLDER', 53),
    }
    const reads = await inTab<Record<string, Record<string, { ok: boolean; how: string }>>>(mine.tabId, `(async () => {
      const sets = ${JSON.stringify(sets)}
      const out = {}
      await Promise.all(Object.entries(sets).map(async ([set, targets]) => {
        out[set] = {}
        await Promise.all(Object.entries(targets).map(async ([id, t]) => { out[set][id] = await __probe.read(id, t) }))
      }))
      return out
    })()`)
    for (const id of ['fetch', 'img', 'worker(blob):fetch', 'worker(own):fetch', 'module-worker(blob):import']) assert.equal(reads['own folder (control)']![id]!.ok, true, `control ${id}: ${reads['own folder (control)']![id]!.how}`)
    for (const set of ['file:', 'junction', 'other tab\'s folder']) {
      for (const id of ids) assert.equal(reads[set]![id]!.ok, false, `${set} ${id} read it: ${reads[set]![id]!.how}`)
    }
    // The internet on this machine, by name and by address, from the page and from its workers: never contacted.
    const sinkBefore = (await files()).sinkConnections
    const dests = [`http://localhost:${net.port}/a`, `https://127.0.0.1:${net.port}/b`, `ws://localhost:${net.port}/c`, `wss://127.0.0.1:${net.port}/d`]
    const nets = await inTab<{ kind: string; url: string; ok: boolean; how: string }[]>(mine.tabId, `(async () => {
      const out = []
      for (const kind of ['page', 'worker(blob)', 'worker(data)', 'sharedworker(own)', 'sharedworker(blob)']) {
        for (const url of ${JSON.stringify(dests)}) out.push({ kind, url, ...(await __probe.net(kind, url.startsWith('ws') ? 'ws' : 'fetch', url)) })
        out.push({ kind, url: 'turn', ...(await __probe.net(kind, 'rtc', 'turn:localhost:${net.port}?transport=tcp')) })
      }
      return out
    })()`)
    for (const n of nets) assert.equal(n.ok, false, `${n.kind} ${n.url}: ${n.how}`)
    await sleep(500)
    assert.deepEqual(net.hits, [], 'no request reached the stand-in')
    assert.equal(net.connections(), 0, 'no connection reached the stand-in')
    // The page's own policy stopped those before any request. Behind it, the folder's session itself: a request made in it from
    // the browser process (no page policy) to the stand-in, to the other folder and to file: is cancelled by its webRequest.
    const blockedBefore = (await files()).blocked
    const direct = await inBrowser(T, async (_e, a) => {
      const ses = (globalThis as unknown as { __browserTabs: Hooks }).__browserTabs.registry.webContents(a.id) as unknown as { session: { fetch(u: string): Promise<{ text(): Promise<string> }> } }
      const out: string[] = []
      for (const u of a.urls as string[]) out.push(await ses.session.fetch(u).then(r => r.text(), (e: Error) => `refused: ${e.message}`))
      return out
    }, { id: mine.tabId, urls: [`http://localhost:${net.port}/direct`, `${otherOrigin}/data.txt`, pathToFileURL(join(outside, 'data.txt')).href, `${ownOrigin}/data.txt`] })
    assert.deepEqual(direct.slice(0, 3).map(t => t.startsWith('refused')), [true, true, true], `the session let one through: ${JSON.stringify(direct)}`)
    assert.equal(direct[3]!.trim(), 'INSIDE-OK', 'control: its own folder through the same way')
    const after = await files()
    assert.ok(after.blocked > blockedBefore, 'the folder\'s session refused them')
    assert.deepEqual(net.hits, [], 'still nothing at the stand-in')
    assert.equal(after.sinkConnections, sinkBefore, 'nothing even reached the closed proxy')

    // A web tab does not reach the folder's address.
    const webTab = await win.evaluate(u => window.__tether.browserNewTab(u), `http://localhost:${net.port}/web.html`)
    assert.ok(webTab)
    await until('the web page', async () => (await inTab<string>(webTab!, 'document.body ? document.body.innerText : ""')) === 'WEB-PAGE', 20_000)
    const webRead = await inTab<string>(webTab!, `fetch(${JSON.stringify(`${ownOrigin}/data.txt`)}).then(r => r.text(), e => 'refused: ' + e.message)`)
    assert.ok(!webRead.includes('INSIDE-OK'), `the web session read the folder: ${webRead}`)
    await inTab(webTab!, `location.href = ${JSON.stringify(`${ownOrigin}/data.txt`)}; 1`)
    await sleep(800)
    assert.ok((await internal(webTab!)).startsWith('http://localhost:'), 'the web tab stays on the web')
    assert.equal((await tabs()).find(t => t.tabId === webTab)?.kind, undefined, 'still a web tab')

    // ---- 3. a missing file and refused folders show their own state ----
    const probTab = await newTab()
    const states: [string, string, RegExp][] = [
      [join(page, 'nope.html'), 'Arquivo não encontrado', /nope\.html/],
      ['C:\\tether-nao-existe.html', 'Esta pasta não abre no navegador', /raiz do disco/],
      [join(homedir(), 'tether-nao-existe.html'), 'Esta pasta não abre no navegador', /pasta de usuário/],
      ['\\\\tether-sem-servidor.invalid\\share\\x.html', 'Esta pasta não abre no navegador', /pasta de rede/],
    ]
    for (const [path, title, text] of states) {
      await typeIn(probTab, path)
      const p = await until(`the state for ${path}`, async () => { const x = await pane(probTab); return x?.problem?.title === title && text.test(x.problem.text) ? x : undefined })
      assert.equal(p.state, 'problem')
      assert.equal(p.url, path, 'the bar shows what she typed')
    }
    assert.equal((await files()).size, 2, 'no folder held for them')

    // ---- 4. a link inside the folder; close, reopen from the history, restart ----
    await inTab(mine.tabId, 'document.getElementById("next").click(); 1')
    await until('the bar follows the page', async () => (await pane(mine.tabId))?.url === second)
    const firstId = ownOrigin.slice('tether-file://'.length)
    const paneId = (await pane(mine.tabId))!.id
    await win.evaluate(id => window.__tether.browserReveal(id), paneId)
    await win.click(`.tether-tab[data-slot="${paneId}"] .close`)
    await until('her file tab gone', async () => !(await tabs()).some(t => t.tabId === mine.tabId))
    await until('its folder revoked', async () => !(await files()).ids.includes(firstId))
    await win.evaluate(() => window.__tether.browserPadOpen())
    // The Browser pad (resource-pad mold): the closed tabs sit behind the footer; a closed row's ↺ reopens it.
    const padSel = '#pads [data-pad="browser.tabs"]'
    await win.locator(`${padSel} .rpad-foot-label`).click()
    const closedRow = win.locator(`${padSel} .rpad-closed .rpad-row[data-key="c:${mine.tabId}"]`)
    await closedRow.hover()
    await closedRow.locator('.rpad-reopen').click()
    const back = await until('reopened by its path', async () => (await tabs()).find(t => t.kind === 'file' && t.url === pathToFileURL(second).href && t.tabId !== mine.tabId))
    await until('the page again', async () => (await inTab<string>(back.tabId, 'document.body ? document.body.innerText : ""')) === 'SECOND', 20_000)
    const backId = (await internal(back.tabId)).slice('tether-file://'.length).split('/')[0]
    assert.notEqual(backId, firstId, 'a new folder id')
    await until('the bar shows the path', async () => (await pane(back.tabId))?.url === second)

    await sleep(1500) // the layout's debounced save
    const layout = readFileSync(join(home, 'layout.json'), 'utf8')
    assert.ok(!layout.includes('tether-file'), 'the internal address is never saved')
    await killElectron(app, root)
    app = undefined
    for (const d of daemons.splice(0)) await killOwned(d, { tree: true })
    ;({ app, page: win } = await launchHidden(home, pipe))
    T = app
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    // A pane not on screen waits by its path; the one on screen (the reopened tab, active when the app closed) loads at once.
    const waiting = await until('the other folder\'s tab back, not loaded, by its path', async () => { const p = await pane(otherTab); return p?.state === 'not-loaded' ? p : undefined })
    assert.equal(waiting.url, join(other, 'page.html'))
    // The Browser desk is a popup layer, inert while hidden: the tab restores when the person opens it.
    await win.click('#desk-switch .seg.sys[data-system="browser.desk"]')
    await until('the active tab back by its path', async () => (await pane(back.tabId))?.url === second)
    await until('it loads when shown', async () => (await tabs()).find(t => t.tabId === back.tabId && t.kind === 'file'), 20_000)
    await until('the page after the restart', async () => (await inTab<string>(back.tabId, 'document.body ? document.body.innerText : ""')) === 'SECOND', 20_000)
    assert.notEqual((await internal(back.tabId)).slice('tether-file://'.length).split('/')[0], backId, 'a new folder id after the restart')
    assert.deepEqual(net.hits, [`/web.html`], 'only the web tab reached the stand-in')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    net.server.close()
    // The junction first, by itself: nothing may walk through it.
    let linkGone = false
    try { rmdirSync(junction); linkGone = true } catch (e) { console.error(`junction left at ${junction}: ${String(e)}`) }
    if (linkGone) {
      for (let i = 0; i < 8; i++) {
        try { rmSync(base, { recursive: true, force: true }); break } catch { await sleep(500) }
      }
    }
  }
})
