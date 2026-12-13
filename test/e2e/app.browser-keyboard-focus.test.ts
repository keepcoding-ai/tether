// E2E: the person's click on a field of a tab's page gives the page the keyboard. The page lives in the browser process, in a
// window embedded as a child of the app's window (app/main/win32-embed.ts, extensions/browser/process-child.ts): a click there
// does not move the operating system's keyboard by itself (app/main/surfaces.ts gives it on the press), so what she types after
// it must reach the page, never a box of the app's interface that had the keyboard before (a password typed into a channel).
//
// The case that broke: the field inside a frame of another site (an out-of-process frame, as login forms often are). The press
// on it never reached the main frame's `input-event`, so the keyboard stayed on the app's window and the text went to the box.
//
// Real input of the operating system, as the person's mouse and keyboard send it (SendInput): the app's window is shown on top
// for a few seconds (the embedding needs a shown window; TETHER_E2E_HIDDEN would not embed). No click is sent unless the point
// is this app's window, and no key unless this app's window is in the foreground.
//
// Four tabs, each beside a text box of the interface that holds the keyboard first (she clicks it):
//   1. her own tab, the field in the page's main frame;
//   2. her own tab, the field in a frame of another site;
//   3. an agent's tab she took ("Com você"), the field in a frame of another site;
//   4. an agent's tab the agent drove with its real tools (the vendored MCP server), then taken by her, same field.
// What it counts, for each: the characters that reached the page's field and those that reached the interface's box.
// Windows only.
//
// TETHER_E2E_EXE=<path to tether.exe of an unpacked package (win-unpacked)> runs the same flow against the PACKAGED app instead
// of the checkout's Electron (the build step is skipped; the package must carry the test hooks, i.e. be built with
// TETHER_TEST_EXTENSIONS=1). Same private home and pipe. Only tabs 1 and 2 run (the agent tabs need the checkout's MCP server and a
// fake soul on the checkout's Electron). TETHER_E2E_LOG=<file> keeps the packaged app's stdout/stderr, to look for koffi errors.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, createWriteStream, mkdirSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { confirmComputerOff, turnComputerOff } from './computer-off.ts'
import { killElectron } from './electron.ts'
import { FAKE_SOUL_CMD, cleanEnv, daemonMain, electronPath, inBrowser, mainPath, mcpServer, pidAlive, root, sleep } from './browser-kit.ts'

type Pane = { id: string; tabId?: string }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    browserPanes(): Pane[]
    browserNewTab(url?: string): Promise<string | undefined>
    browserReveal(id: string): void
    browserClick(tabId: string, where: string): void
    openSlot(id: string): Promise<void>
    slots(): { slotId: string; status: string }[]
  }
}
type Rect = { x: number; y: number; width: number; height: number }
type Tabs = {
  registry: { surface(id: string): { state(): { visibility: string; rect?: Rect; effective?: Rect; shield: boolean } } | undefined }
  create(owner: string, url: string, ticket?: boolean | string): Promise<{ tabId: string }>
  eval(tabId: string, code: string): Promise<unknown>
  control: { view(id: string): { holder: string }; take(id: string): void }
}

const pipe = `\\\\.\\pipe\\tether-brkeys-${process.pid}`
const AGENT = 'a1b2c3d4'
const BOX = 'kbd-probe-box'
const TYPED = 'abc123'
// Every page keeps the presses on its field (`__downs`) and the field's value (`__value`) in its main frame.
const PAGE = `<!doctype html><title>Login</title><link rel="icon" href="data:,">
<body style="margin:0;font:16px sans-serif"><h1 style="margin:16px">PAGE-READY</h1>
<input id="email" autocomplete="off" style="position:absolute;left:20px;top:80px;width:300px;height:40px;font-size:18px" placeholder="E-mail ou telefone">
<script>window.__downs = 0; window.__value = ''; const f = document.getElementById('email')
f.addEventListener('mousedown', () => { window.__downs++ }); f.addEventListener('input', () => { window.__value = f.value })</script>`
// The field in a frame of another site (127.0.0.1 inside localhost: another site, so another process); it tells the page.
const INNER = `<!doctype html><body style="margin:0"><input id="f" autocomplete="off" style="width:300px;height:40px;font-size:18px;box-sizing:border-box" placeholder="E-mail ou telefone">
<script>const f = document.getElementById('f'); f.addEventListener('mousedown', () => parent.postMessage({ down: 1 }, '*')); f.addEventListener('input', () => parent.postMessage({ value: f.value }, '*'))</script>`
const FRAMED = (src: string): string => `<!doctype html><title>Login</title><link rel="icon" href="data:,">
<body style="margin:0;font:16px sans-serif"><h1 style="margin:16px">PAGE-READY</h1>
<iframe id="email" src="${src}" style="position:absolute;left:20px;top:80px;width:300px;height:40px;border:0"></iframe>
<script>window.__downs = 0; window.__value = ''; addEventListener('message', e => { if (e.data.down) window.__downs++; if ('value' in e.data) window.__value = e.data.value })</script>`

function servePages(): Promise<{ server: Server; base: string }> {
  let port = 0
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    const path = new URL(req.url ?? '/', 'http://x').pathname
    if (path === '/inner') return res.end(INNER)
    if (path.startsWith('/framed')) return res.end(FRAMED(`http://127.0.0.1:${port}/inner`))
    res.end(PAGE)
  })
  return new Promise(r => server.listen(0, '127.0.0.1', () => { port = (server.address() as AddressInfo).port; r({ server, base: `http://localhost:${port}` }) }))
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

/** user32 through koffi: real input of the operating system, and where its keyboard is. Physical pixels throughout. */
function user32() {
  const koffi = createRequire(import.meta.url)('koffi') as {
    load(name: string): { func(sig: string): (...a: unknown[]) => unknown }
    struct(name: string, def: Record<string, unknown>): unknown
    union(name: string, def: Record<string, unknown>): unknown
    sizeof(t: unknown): number
  }
  koffi.struct('POINT', { x: 'long', y: 'long' })
  const RECT = koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' })
  koffi.struct('GUITHREADINFO', { cbSize: 'uint32_t', flags: 'uint32_t', hwndActive: 'intptr_t', hwndFocus: 'intptr_t', hwndCapture: 'intptr_t', hwndMenuOwner: 'intptr_t', hwndMoveSize: 'intptr_t', hwndCaret: 'intptr_t', rcCaret: RECT })
  const MOUSEINPUT = koffi.struct('MOUSEINPUT', { dx: 'long', dy: 'long', mouseData: 'uint32_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t' })
  const KEYBDINPUT = koffi.struct('KEYBDINPUT', { wVk: 'uint16_t', wScan: 'uint16_t', dwFlags: 'uint32_t', time: 'uint32_t', dwExtraInfo: 'uintptr_t' })
  const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', { uMsg: 'uint32_t', wParamL: 'uint16_t', wParamH: 'uint16_t' })
  const INPUT = koffi.struct('INPUT', { type: 'uint32_t', u: koffi.union('INPUT_U', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT }) })
  const u = koffi.load('user32.dll')
  // A DPI-unaware process gets scaled coordinates from Windows; Electron's screen speaks physical pixels.
  u.func('int __stdcall SetProcessDpiAwarenessContext(intptr_t)')(-4) // PER_MONITOR_AWARE_V2
  const sendInput = u.func('uint32_t __stdcall SendInput(uint32_t, INPUT *, int)')
  const size = koffi.sizeof(INPUT)
  const mouse = (flags: number): number => Number(sendInput(1, [{ type: 0, u: { mi: { dx: 0, dy: 0, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }], size))
  const key = (vk: number, up: boolean): number => Number(sendInput(1, [{ type: 1, u: { ki: { wVk: vk, wScan: 0, dwFlags: up ? 2 : 0, time: 0, dwExtraInfo: 0 } } }], size))
  const getRect = u.func('int __stdcall GetWindowRect(intptr_t, _Out_ RECT *)')
  const getClass = u.func('int __stdcall GetClassNameW(intptr_t, void *, int)')
  const threadOf = u.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t, void *)') as (h: number, p: null) => number
  const guiInfo = u.func('int __stdcall GetGUIThreadInfo(uint32_t, _Inout_ GUITHREADINFO *)') as (tid: number, info: Record<string, unknown>) => number
  return {
    setCursorPos: u.func('int __stdcall SetCursorPos(int, int)') as (x: number, y: number) => number,
    getCursorPos: u.func('int __stdcall GetCursorPos(_Out_ POINT *)') as (p: { x: number; y: number }) => number,
    windowFromPoint: u.func('intptr_t __stdcall WindowFromPoint(POINT)') as (p: { x: number; y: number }) => number,
    getAncestor: u.func('intptr_t __stdcall GetAncestor(intptr_t, uint32_t)') as (h: number, flags: number) => number,
    getForegroundWindow: u.func('intptr_t __stdcall GetForegroundWindow()') as () => number,
    windowRect: (h: number): { left: number; top: number; right: number; bottom: number } => { const r = { left: 0, top: 0, right: 0, bottom: 0 }; getRect(h, r); return r },
    className: (h: number): string => { const b = Buffer.alloc(512); const n = Number(getClass(h, b, 256)); return b.subarray(0, n * 2).toString('utf16le') },
    click: (): number => mouse(0x0002) + mouse(0x0004), // MOUSEEVENTF_LEFTDOWN, LEFTUP
    /** Lowercase letters and digits only (their virtual keys are their uppercase codes). */
    type: (text: string): number => { let n = 0; for (const ch of text.toUpperCase()) n += key(ch.charCodeAt(0), false) + key(ch.charCodeAt(0), true); return n },
    /** The window with the keyboard in the queue of `hwnd`'s thread (the app's and its embedded windows' share one). */
    focusOf: (hwnd: number): number => {
      const info: Record<string, unknown> = { cbSize: 72, flags: 0, hwndActive: 0, hwndFocus: 0, hwndCapture: 0, hwndMenuOwner: 0, hwndMoveSize: 0, hwndCaret: 0, rcCaret: { left: 0, top: 0, right: 0, bottom: 0 } }
      return guiInfo(threadOf(hwnd, null), info) ? Number(info.hwndFocus) : 0
    },
  }
}

test('browser: a click on a field of the page gives it the keyboard, the field in a frame of another site too', { skip: process.platform !== 'win32', timeout: 300_000 }, async () => {
  const exe = process.env.TETHER_E2E_EXE
  if (!exe) {
    const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
    assert.equal(build.status, 0, 'app build failed')
  }
  const os = user32()
  const pages = await servePages()
  mkdirSync(tmpdir(), { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-brkeys-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { browser: { localNetwork: 'allow' } } }))
  // The computer extension registers a real system-wide shortcut (Ctrl+Alt+Esc): off, or the test takes it from the person.
  turnComputerOff(home)
  const keysDir = join(home, 'browser', 'keys')
  mkdirSync(keysDir, { recursive: true })
  const soulBefore = process.env.TETHER_SOUL_CMD
  process.env.TETHER_SOUL_CMD = FAKE_SOUL_CMD
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  let server: ReturnType<typeof mcpServer> | undefined
  const saved = { x: 0, y: 0 }
  os.getCursorPos(saved)
  try {
    const env = cleanEnv()
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_BROWSER_EAGER = '1'
    delete env.TETHER_CLAUDE_ARGS
    console.log(`[keyboard-focus] app: ${exe ?? electronPath}\n[keyboard-focus] TETHER_HOME=${env.TETHER_HOME}\n[keyboard-focus] TETHER_PIPE=${env.TETHER_PIPE}`)
    app = await _electron.launch({ executablePath: exe ?? electronPath, args: exe ? [] : [mainPath], env })
    if (process.env.TETHER_E2E_LOG) {
      const log = createWriteStream(process.env.TETHER_E2E_LOG)
      app.process().stdout?.pipe(log, { end: false })
      app.process().stderr?.pipe(log, { end: false })
    }
    app.context().on('dialog', () => {})
    const win: Page = await app.firstWindow()
    win.setDefaultTimeout(10_000)
    await win.waitForSelector('#conn.on', { timeout: 30_000 })
    await confirmComputerOff(home)
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: exe ? join(dirname(exe), 'resources', 'app.asar.unpacked', 'src', 'daemon', 'main.ts') : daemonMain, what: 'tetherd' }))
    const T = app
    const B = <R>(fn: (t: Tabs, a: any) => R, arg?: unknown): Promise<Awaited<R>> =>
      inBrowser(T, new Function('_e', 'a', `return (${fn.toString()})(globalThis.__browserTabs, a)`), arg) as Promise<Awaited<R>>
    const pageEval = (tabId: string, code: string): Promise<unknown> => B((t, a) => t.eval(a.id, a.code), { id: tabId, code })
    const pane = async (tabId: string): Promise<Pane | undefined> => (await win.evaluate(() => window.__tether.browserPanes())).find(p => p.tabId === tabId)
    /** A point of the app's content (DIP) in screen pixels. */
    const screenOf = (p: { x: number; y: number }): Promise<{ x: number; y: number }> => T.evaluate(({ BrowserWindow, screen }, a) => {
      const c = BrowserWindow.getAllWindows().find(x => x.isVisible())!.getContentBounds()
      return screen.dipToScreenPoint({ x: c.x + a.x, y: c.y + a.y })
    }, p)

    // The app's window on top, inside the screen; its handle.
    const appHwnd = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find(x => !x.isDestroyed() && x.isVisible()) ?? BrowserWindow.getAllWindows()[0]
      if (!w) throw new Error('the app has no window')
      w.setBounds({ x: 40, y: 40, width: 1100, height: 700 })
      w.show()
      w.setAlwaysOnTop(true, 'screen-saver')
      w.moveTop()
      w.focus()
      const b = w.getNativeWindowHandle()
      return Number(b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0)))
    })
    assert.ok(appHwnd, 'the app\'s window handle')
    // The interface's text box (it stands for the channel's box), where no page covers it: the bottom-left corner.
    await win.evaluate(id => {
      const box = document.createElement('textarea')
      box.id = id
      box.style.cssText = 'position:fixed;left:2px;bottom:2px;width:40px;height:30px;z-index:99999'
      document.body.appendChild(box)
    }, BOX)

    /** She clicks the box, then the page's field, and types. What reached the field and what reached the box. */
    const clickAndType = async (label: string, tabId: string): Promise<{ page: string; box: string }> => {
      await until(`${label}: the page loaded`, async () => (await pageEval(tabId, 'document.body && document.body.innerText.includes("PAGE-READY")')) === true, 20_000)
      const p = await until(`${label}: its pane`, () => pane(tabId))
      await win.evaluate(id => window.__tether.browserReveal(id), p.id)
      const state = await until(`${label}: the page shown, no shield`, () => B((t, id) => { const s = t.registry.surface(id)?.state(); return s && s.visibility === 'shown' && s.rect && s.rect.width > 100 && !s.shield ? s : undefined }, tabId))
      // The field ready (inside its frame, when framed): the counters at zero.
      await until(`${label}: the field ready`, async () => (await pageEval(tabId, 'window.__downs === 0 && !!document.getElementById("email")')) === true)
      await sleep(500)

      // 1. The box takes the keyboard: a real click on the app's own window (as she clicks the channel's box).
      const boxAt = await win.evaluate(id => { const b = document.getElementById(id) as HTMLTextAreaElement; b.value = ''; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }, BOX)
      const boxScreen = await screenOf(boxAt)
      const boxHit = os.windowFromPoint(boxScreen)
      assert.ok(boxHit === appHwnd || (os.getAncestor(boxHit, 1) === appHwnd && os.className(boxHit) === 'Chrome_RenderWidgetHostHWND'), `${label}: the box's point is the app's own window`)
      await until(`${label}: the box has the keyboard`, async () => {
        os.setCursorPos(boxScreen.x, boxScreen.y)
        await sleep(150)
        os.click()
        await sleep(300)
        return os.getForegroundWindow() === appHwnd && os.focusOf(appHwnd) === appHwnd && await win.evaluate(id => document.activeElement?.id === id, BOX)
      })

      // 2. The page's field: its middle, from the page's own native window (the page's px per CSS px is its width over the page's:
      // the emulated metrics make devicePixelRatio not the screen's).
      const field = JSON.parse(await pageEval(tabId, 'JSON.stringify((r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 }))(document.getElementById("email").getBoundingClientRect()))') as string) as { x: number; y: number }
      const view = state.effective ?? state.rect!
      const pageHwnd = os.windowFromPoint(await screenOf({ x: view.x + view.width / 2, y: view.y + view.height / 2 }))
      assert.equal(os.className(pageHwnd), 'Chrome_RenderWidgetHostHWND', `${label}: the page's window is under its rectangle`)
      assert.notEqual(os.getAncestor(pageHwnd, 1), appHwnd, `${label}: the page's window is the browser's, embedded (not the app's own)`)
      const r = os.windowRect(pageHwnd)
      const ratio = (r.right - r.left) / Number(await pageEval(tabId, 'innerWidth'))
      const at = { x: Math.round(r.left + field.x * ratio), y: Math.round(r.top + field.y * ratio) }
      assert.equal(os.getAncestor(os.windowFromPoint(at), 2), appHwnd, `${label}: the point clicked is this app's window`) // GA_ROOT
      os.setCursorPos(at.x, at.y)
      await sleep(150)
      assert.equal(os.click(), 2, `${label}: the click was sent`)
      await until(`${label}: the press reached the field`, async () => (await pageEval(tabId, 'window.__downs')) === 1)
      await sleep(300)

      // 3. She types.
      assert.equal(os.getForegroundWindow(), appHwnd, `${label}: the app's window is in the foreground (no key goes elsewhere)`)
      const keyboardOnApp = os.focusOf(appHwnd) === appHwnd
      assert.equal(os.type(TYPED), TYPED.length * 2, `${label}: the keys were sent`)
      await sleep(700)
      const got = { page: String(await pageEval(tabId, 'window.__value')), box: await win.evaluate(id => (document.getElementById(id) as HTMLTextAreaElement).value, BOX) }
      console.log(`[keyboard-focus] ${label}: field=${JSON.stringify(got.page)} box=${JSON.stringify(got.box)} keyboard after the click on the app's window: ${keyboardOnApp}`)
      return got
    }

    // ---- 1. her own tab, the field in the main frame ----
    const mine = await win.evaluate(u => window.__tether.browserNewTab(u), `${pages.base}/login`)
    assert.ok(mine, 'her tab opened')
    const plain = await clickAndType('her tab, field in the page', mine)

    // ---- 2. her own tab, the field in a frame of another site ----
    const mineFramed = await win.evaluate(u => window.__tether.browserNewTab(u), `${pages.base}/framed`)
    assert.ok(mineFramed, 'her second tab opened')
    const framed = await clickAndType('her tab, field in a frame of another site', mineFramed)

    const want = { page: TYPED, box: '' }
    if (exe) {
      assert.deepEqual(plain, want, 'packaged: her tab: what she typed after the click is in the field, nothing in the box')
      assert.deepEqual(framed, want, 'packaged: her tab, the field in a frame of another site: what she typed is in the field, nothing in the box')
      return
    }

    // ---- 3. an agent's tab she took ("Com você") ----
    const agentTab = (await B((t, a) => t.create(a.owner, a.url, 'granted'), { owner: AGENT, url: `${pages.base}/framed-agent` })).tabId
    await until('the agent\'s pane', () => pane(agentTab))
    await B((t, id) => t.control.take(id), agentTab)
    await until('she holds the agent\'s tab', async () => (await B((t, id) => t.control.view(id).holder, agentTab)) === 'user')
    const taken = await clickAndType('agent\'s tab she took, field in a frame', agentTab)

    // ---- 4. an agent's tab the agent drove with its real tools, then taken by her ("Assumir") ----
    const slot = await win.evaluate(async dir => {
      const r = await (window as unknown as { tether: { request(r: unknown): Promise<{ slot?: { slotId: string } }> } }).tether.request({ t: 'create', kind: 'soul', cwd: dir, name: 'Sonda', start: true })
      await window.__tether.openSlot(r.slot!.slotId)
      return r.slot!.slotId
    }, root)
    await win.waitForFunction(id => window.__tether.slots().some(s => s.slotId === id && s.status === 'running'), slot, { timeout: 20_000 })
    writeFileSync(join(keysDir, `${slot}.key`), 'kbdKBDkbdKBDkbdKBDkbdKBDkbdKBD1234')
    const driven = (await B((t, a) => t.create(a.slot, a.url), { slot, url: `${pages.base}/framed-driven` })).tabId
    server = mcpServer(join(home, 'browser', 'endpoint.json'), join(keysDir, `${slot}.key`))
    const nav = await server.tool('WebNavigate', { url: `${pages.base}/framed-driven` })
    assert.equal(nav.isError, false, `the agent acts: ${nav.text}`)
    assert.equal((await server.tool('WebSnapshot')).isError, false, 'the agent reads the page')
    await until('the driven tab\'s pane', () => pane(driven))
    await win.evaluate(id => window.__tether.browserReveal(`web:${id}`), driven) // the bar of a pane out of sight is not painted until it appears
    await win.waitForSelector(`.br-web[data-tab="${driven}"] .br-web-actions .ab-act[data-pin="highlight"]`, { state: 'visible' })
    await win.evaluate(id => window.__tether.browserClick(id, 'bar'), driven) // "Assumir"
    await until('she holds the driven tab', async () => (await B((t, id) => t.control.view(id).holder, driven)) === 'user')
    const drove = await clickAndType('agent\'s tab it drove, taken by her, field in a frame', driven)

    assert.deepEqual(plain, want, 'her tab: what she typed after the click is in the field, nothing in the box')
    assert.deepEqual(framed, want, 'her tab, the field in a frame of another site: what she typed is in the field, nothing in the box')
    assert.deepEqual(taken, want, 'the agent\'s tab she took: what she typed is in the field, nothing in the box')
    assert.deepEqual(drove, want, 'the tab the agent drove, taken by her: what she typed is in the field, nothing in the box')
  } finally {
    os.setCursorPos(saved.x, saved.y)
    server?.child.kill()
    if (soulBefore === undefined) delete process.env.TETHER_SOUL_CMD
    else process.env.TETHER_SOUL_CMD = soulBefore
    if (app) await killElectron(app, exe ? dirname(exe) : root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    pages.server.close()
    // The home's own logs (the daemon's, the browser's) next to the child's output: what a failed launch leaves to read.
    if (process.env.TETHER_E2E_LOG) for (const f of readdirSync(home).filter(n => n.endsWith('.log'))) copyFileSync(join(home, f), `${process.env.TETHER_E2E_LOG}.${f}`)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
