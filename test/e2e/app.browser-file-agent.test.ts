// E2E of an agent opening pages of a folder of this computer (design "tether-browser-file", M2b step 2a), against the real gate of
// the app built with TETHER_TEST_EXTENSIONS=1 (hidden window, private home and pipe, real tetherd, loopback only). The agent is a
// raw CDP connection keyed as a shell slot (the package's own `file:` support is step 2b); the person answers in the app's own
// dialog, clicked by the test:
//   1. `Target.createTarget` with a `file:` address asks the person for the REAL folder; "Só desta vez" opens the page in a file
//      tab, offline; the agent reads `file:///…` in the target's info, its events, `Page.getFrameTree` and
//      a page's `Target.getTargetInfo` (`Page.getNavigationHistory` is refused by the gate), never `tether-file://`;
//   2. `Page.navigate` inside the folder goes on; to another folder, to the web, or from a web tab to `file:`, it is refused with
//      FILE_NEEDS_NEW_TAB; a second tab of the open folder needs no new question;
//   3. "Não permitir" answers FILE_FOLDER_DENIED; "Sempre para este perfil" is kept in file-folders.json and not asked again;
//   4. a folder that never opens (the person's own folder, a drive's root, a network path) answers FILE_FOLDER_REFUSED and a
//      missing page FILE_NOT_FOUND, nobody asked; a question whose connection goes away is withdrawn;
//   5. the page reaches nothing: a stand-in for the internet on this machine is never contacted;
//   6. the page never leaves its folder (F2 of the Temper report, the owner's rule): after the agent's CDP click on a web link, a
//      `location.href`, and the person's own click, the tab is back on its folder's page (reloaded), its history holds no entry
//      outside the folder, no tab was born, the agent saw no request and the stand-in was never contacted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ElectronApplication, Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { confirmComputerOff, turnComputerOff } from './computer-off.ts'
import { killElectron } from './electron.ts'
import { FAKE_SOUL_CMD as FAKE_SOUL, daemonMain, inBrowser, launchHidden, pidAlive, rawCdp, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: { connection(): { connected: boolean; pid?: number } | undefined; slots(): { slotId: string; status: string }[]; openSlot(id: string): Promise<void> }
}
type TabRow = { tabId: string; ownerSlotId: string; url: string; kind?: string }
type Hooks = {
  registry: {
    list(): TabRow[]
    webContents(id: string): {
      getURL(): string
      sendInputEvent(e: unknown): void
      navigationHistory: { length(): number; getEntryAtIndex(i: number): { url: string } }
    } | undefined
    create(owner: string, url: string, opts?: unknown): Promise<TabRow>
  }
  eval(tabId: string, code: string): Promise<unknown>
  gate(): Promise<{ port: number } | null>
  files(): { size: number; blocked: number; sinkConnections: number }
  folderAsks(): { id: string; folder: string; agent: string }[]
}

const pipe = `\\\\.\\pipe\\tether-brfileagent-${process.pid}`

async function until<T>(what: string, fn: () => Promise<T | undefined | false | null>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

function standIn(): Promise<{ server: Server; port: number; connections: () => number }> {
  let connections = 0
  const server = createServer((_req, res) => { res.writeHead(200, { 'access-control-allow-origin': '*' }); res.end('WEB') })
  server.on('connection', () => { connections++ })
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, port: (server.address() as AddressInfo).port, connections: () => connections })))
}

test('browser: an agent opens a page of a folder only with the person\'s yes, reads its real address and reaches nothing', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(tmpdir(), { recursive: true })
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'tether-brfileagent-')))
  const home = join(base, 'home')
  const site = join(base, 'site')
  const other = join(base, 'other')
  const third = join(base, 'third')
  for (const d of [home, site, other, third]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { browser: { localNetwork: 'ask' } } }))
  turnComputerOff(home)
  const keysDir = join(home, 'browser', 'keys')
  mkdirSync(keysDir, { recursive: true })
  writeFileSync(join(site, 'page.html'), '<!doctype html><meta charset="utf-8"><title>Primeira</title><p>FIRST</p><a href="b.html">b</a>')
  writeFileSync(join(site, 'b.html'), '<!doctype html><meta charset="utf-8"><title>Segunda</title><p>SECOND</p>')
  writeFileSync(join(other, 'page.html'), '<!doctype html><meta charset="utf-8"><title>Outra</title><p>OTHER</p>')
  writeFileSync(join(third, 'page.html'), '<!doctype html><meta charset="utf-8"><title>Terceira</title>')
  const url = (path: string): string => pathToFileURL(path).href

  const net = await standIn()
  const soulBefore = process.env.TETHER_SOUL_CMD
  process.env.TETHER_SOUL_CMD = FAKE_SOUL
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    await confirmComputerOff(home)
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const T = app
    const B = <R>(fn: (t: Hooks, a: any) => R | Promise<R>, a?: unknown): Promise<R> =>
      inBrowser(T, new Function('_e', 'a', `return (${fn.toString()})(globalThis.__browserTabs, a)`) as never, a) as Promise<R>

    // The agent: a soul slot (inert), keyed for the gate.
    const slot = await win.evaluate(async dir => {
      const r = await (window as unknown as { tether: { request(r: unknown): Promise<{ slot?: { slotId: string } }> } }).tether.request({ t: 'create', kind: 'soul', cwd: dir, name: 'Sonda', start: true })
      await window.__tether.openSlot(r.slot!.slotId)
      return r.slot!.slotId
    }, root)
    await win.waitForFunction(id => window.__tether.slots().some(s => s.slotId === id && s.status === 'running'), slot, { timeout: 20_000 })
    const KEY = 'fileFILEfileFILEfileFILEfileFILE1234'
    writeFileSync(join(keysDir, `${slot}.key`), KEY)
    const gate = (await B(t => t.gate()))!
    const agent = await rawCdp(gate.port, KEY)
    const bs = (await agent.call('Target.attachToBrowserTarget')).result.sessionId as string
    const dlg = win.locator('dialog.ask[data-dialog="browser.fileFolder"][open]')
    const answer = async (choice: 'once' | 'always' | 'deny', folder: string): Promise<void> => {
      await dlg.waitFor({ timeout: 15_000 })
      const text = (await dlg.textContent()) ?? ''
      assert.match(text, /Permitir que Sonda abra páginas da pasta/)
      assert.ok(text.includes(folder), `the dialog names the real folder ${folder}`)
      assert.equal(await dlg.locator('button.choice.safe.default[data-choice="deny"]').count(), 1, 'refusing is the default')
      await dlg.locator(`button.choice[data-choice="${choice}"]`).click()
      await dlg.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})
    }
    const asks = (): Promise<{ folder: string }[]> => B(t => t.folderAsks())
    const mine = async (): Promise<TabRow[]> => (await B(t => t.registry.list())).filter(x => x.ownerSlotId === slot)
    const errorOf = (r: any): string => String(r?.error?.message ?? '')

    // ---- 1. createTarget with file: asks for the real folder; "once" opens it in a file tab ----
    console.log('step 1')
    const created = agent.call('Target.createTarget', { url: url(join(site, 'page.html')) }, bs, 60_000)
    await until('the question', async () => (await asks()).length === 1)
    assert.equal((await asks())[0]!.folder, site)
    await answer('once', site)
    const first = await created
    assert.ok(!first.error, `created: ${errorOf(first)}`)
    const targetId = first.result.targetId as string
    const tab = (await mine()).find(x => x.kind === 'file')!
    assert.equal(tab.url, url(join(site, 'page.html')), 'the tab keeps the real file: address')
    const infos = (await agent.call('Target.getTargets', {}, bs)).result.targetInfos as { targetId: string; url: string }[]
    assert.equal(infos.find(i => i.targetId === targetId)?.url, url(join(site, 'page.html')), 'getTargets: the real address')
    const sid = (await agent.call('Target.attachToTarget', { targetId, flatten: true }, bs)).result.sessionId as string
    for (const m of ['Page.enable', 'Network.enable']) assert.ok(!(await agent.call(m, {}, sid)).error, m)
    await until('page loaded', async () => String(await B((t, a) => t.eval(a, 'document.body ? document.body.innerText : ""'), tab.tabId)).includes('FIRST'))

    // ---- 2. navigate inside the folder; refused elsewhere ----
    console.log('step 2')
    const from = agent.events.length
    const nav = await agent.call('Page.navigate', { url: url(join(site, 'b.html')) }, sid)
    assert.ok(!nav.error, `inside the folder: ${errorOf(nav)}`)
    await until('frameNavigated to b.html', async () => agent.events.slice(from).some(e => e.method === 'Page.frameNavigated' && e.params.frame.url === url(join(site, 'b.html'))))
    const tree = (await agent.call('Page.getFrameTree', {}, sid)).result
    assert.equal(tree.frameTree.frame.url, url(join(site, 'b.html')), 'getFrameTree: the real address')
    assert.match(errorOf(await agent.call('Page.getNavigationHistory', {}, sid)), /refused by the gate/, 'getNavigationHistory is not on the page list')
    const info = (await agent.call('Target.getTargetInfo', { targetId }, sid)).result
    assert.equal(info.targetInfo.url, url(join(site, 'b.html')), 'getTargetInfo of the page: the real address')
    await until('the tab follows', async () => (await mine()).find(x => x.tabId === tab.tabId)?.url === url(join(site, 'b.html')))
    const seen = JSON.stringify(agent.events.filter(e => !/^(Runtime|Log|DOM)\./.test(String(e.method))))
    assert.ok(!seen.includes('tether-file:'), 'no event outside Runtime, Log and DOM names the internal address')
    for (const elsewhere of [url(join(other, 'page.html')), 'https://example.com/', 'about:blank']) {
      assert.match(errorOf(await agent.call('Page.navigate', { url: elsewhere }, sid)), /^FILE_NEEDS_NEW_TAB: /, elsewhere)
    }
    const web = (await agent.call('Target.createTarget', { url: 'about:blank' }, bs)).result.targetId as string
    const wsid = (await agent.call('Target.attachToTarget', { targetId: web, flatten: true }, bs)).result.sessionId as string
    assert.match(errorOf(await agent.call('Page.navigate', { url: url(join(site, 'page.html')) }, wsid)), /^FILE_NEEDS_NEW_TAB: .*new tab/, 'a web tab never turns into a file tab')
    // A second tab of the open folder: no new question.
    const second = await agent.call('Target.createTarget', { url: url(join(site, 'page.html')) }, bs, 20_000)
    assert.ok(!second.error, `second tab: ${errorOf(second)}`)
    assert.equal((await asks()).length, 0)

    // ---- 3. deny, then always (kept, not asked again) ----
    console.log('step 3')
    const denied = agent.call('Target.createTarget', { url: url(join(other, 'page.html')) }, bs, 60_000)
    await answer('deny', other)
    assert.match(errorOf(await denied), /^FILE_FOLDER_DENIED: /)
    const always = agent.call('Target.createTarget', { url: url(join(other, 'page.html')) }, bs, 60_000)
    await answer('always', other)
    const kept = await always
    assert.ok(!kept.error, `always: ${errorOf(kept)}`)
    assert.ok(!(await agent.call('Target.closeTarget', { targetId: kept.result.targetId }, bs)).error)
    await until('the other folder closed', async () => !(await mine()).some(x => x.url.includes('/other/')))
    const again = await agent.call('Target.createTarget', { url: url(join(other, 'page.html')) }, bs, 20_000)
    assert.ok(!again.error, `again: ${errorOf(again)}`)
    assert.equal((await asks()).length, 0, '"always for this profile": not asked again')
    const grants = JSON.parse(readFileSync(join(home, 'browser', 'file-folders.json'), 'utf8')) as { profiles: Record<string, string[]> }
    assert.deepEqual(grants.profiles[''], [other], 'kept per profile (none here) and per real folder')

    // ---- 4. folders that never open, a missing page, a connection that goes ----
    console.log('step 4')
    const drive = homedir().slice(0, 3)
    for (const [where, code] of [
      [url(join(homedir(), 'tether-never.html')), 'FILE_FOLDER_REFUSED'],
      [url(join(drive, 'tether-never.html')), 'FILE_FOLDER_REFUSED'],
      ['file://server/share/page.html', 'FILE_FOLDER_REFUSED'],
      [url(join(site, 'missing.html')), 'FILE_NOT_FOUND'],
    ] as const) {
      assert.match(errorOf(await agent.call('Target.createTarget', { url: where }, bs, 20_000)), new RegExp(`^${code}: `), where)
    }
    assert.equal((await asks()).length, 0, 'nobody asked')
    const leaver = await rawCdp(gate.port, KEY)
    const lbs = (await leaver.call('Target.attachToBrowserTarget')).result.sessionId as string
    void leaver.call('Target.createTarget', { url: url(join(third, 'page.html')) }, lbs, 60_000)
    await until('the leaver\'s question', async () => (await asks()).length === 1)
    leaver.close()
    await until('withdrawn when the connection goes', async () => (await asks()).length === 0)
    await dlg.waitFor({ state: 'detached', timeout: 10_000 })

    // ---- 5. nothing leaves the page ----
    console.log('step 5')
    const before = net.connections()
    const reached = await B((t, a) => t.eval(a.id, "fetch('http://127.0.0.1:" + a.port + "/x').then(() => 'reached', () => 'refused')"), { id: tab.tabId, port: net.port })
    assert.equal(reached, 'refused')
    await sleep(500)
    assert.equal(net.connections(), before, 'the stand-in for the internet was never contacted')

    // ---- 6. the page never leaves its folder: no web, not even with a press (the agent's or the person's) ----
    console.log('step 6')
    const netUrl = `http://127.0.0.1:${net.port}/clicked`
    writeFileSync(join(site, 'exit.html'), `<!doctype html><meta charset="utf-8"><title>Saída</title><style>body{margin:0}a{display:block;width:400px;height:200px;background:#ccc}</style>
<a id="w" href="https://tether-exit.example/?d=x">web</a><a id="n" href="${netUrl}">net</a><script>window.__mark = 'kept'</script>`)
    const exitUrl = url(join(site, 'exit.html'))
    assert.ok(!(await agent.call('Page.navigate', { url: exitUrl }, sid)).error, 'exit.html is in the folder')
    await until('exit.html loaded', async () => await B((t, a) => t.eval(a, 'window.__mark'), tab.tabId) === 'kept')
    const internalUrl = await B((t, id) => t.registry.webContents(id)!.getURL(), tab.tabId)
    assert.match(internalUrl, /^tether-file:\/\/[^/]+\/exit\.html$/)
    const historyOf = (tabId: string): Promise<string[]> => B((t, id) => {
      const h = t.registry.webContents(id)!.navigationHistory
      return Array.from({ length: h.length() }, (_x, i) => h.getEntryAtIndex(i).url)
    }, tabId)
    const stays = async (what: string, tabId: string, page: string): Promise<void> => {
      await sleep(1500)
      await until(`${what}: back on its page`, async () => await B((t, id) => t.registry.webContents(id)!.getURL(), tabId) === page
        && await B((t, id) => t.eval(id, 'window.__mark'), tabId) === 'kept', 10_000)
      const outside = (await historyOf(tabId)).filter(u => !u.startsWith(page.slice(0, page.lastIndexOf('/') + 1)))
      assert.deepEqual(outside, [], `${what}: no entry outside the folder in the history`)
    }
    const tabsBefore = (await B(t => t.registry.list())).map(x => x.tabId)
    const netBefore = net.connections()
    const evFrom = agent.events.length
    const click = async (y: number): Promise<void> => {
      for (const type of ['mousePressed', 'mouseReleased']) assert.ok(!(await agent.call('Input.dispatchMouseEvent', { type, x: 50, y, button: 'left', clickCount: 1 }, sid)).error, type)
    }
    await click(100)
    await stays("the agent's CDP click on a web link", tab.tabId, internalUrl)
    await click(300)
    await stays("the agent's CDP click on a link to the stand-in", tab.tabId, internalUrl)
    for (const to of ['https://tether-locnav.example/', netUrl]) {
      await B((t, a) => t.eval(a.id, `location.href = ${JSON.stringify(a.to)}; 1`), { id: tab.tabId, to })
      await stays(`location.href = ${to}`, tab.tabId, internalUrl)
    }
    // The person's own tab and her own click (as her mouse is routed, from main): no exception, no web tab.
    const person = await B((t, u) => t.registry.create('person', u, { ticket: 'granted' }), exitUrl)
    await until('her exit.html loaded', async () => await B((t, a) => t.eval(a, 'window.__mark'), person.tabId) === 'kept')
    const herPage = await B((t, id) => t.registry.webContents(id)!.getURL(), person.tabId)
    for (const y of [100, 300]) {
      await B((t, a) => { const wc = t.registry.webContents(a.id)!; for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: 50, y: a.y, button: 'left', clickCount: 1 }) }, { id: person.tabId, y })
      await stays(`her click at y=${y}`, person.tabId, herPage)
    }
    const born = (await B(t => t.registry.list())).filter(x => !tabsBefore.includes(x.tabId) && x.tabId !== person.tabId)
    assert.deepEqual(born, [], 'no tab was born from the page')
    // The take-back reloads the folder's page (accepted): only a request outside the folder would be an escape.
    const asked = agent.events.slice(evFrom).filter(e => e.method === 'Network.requestWillBeSent').map(e => String(e.params?.request?.url))
    assert.ok(asked.length > 0 && asked.every(u => u === exitUrl), `the agent saw no request outside the folder: ${asked.join(', ')}`)
    assert.equal(net.connections(), netBefore, 'the stand-in for the internet was never contacted')
    agent.close()
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    net.server.close()
    if (soulBefore === undefined) delete process.env.TETHER_SOUL_CMD; else process.env.TETHER_SOUL_CMD = soulBefore
    for (let i = 0; i < 8; i++) {
      try { rmSync(base, { recursive: true, force: true }); break } catch { await sleep(500) }
    }
  }
})
