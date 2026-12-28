// The two screens of docs/remote/liberar-edicao.md, for real and together: the app ("Aparelhos") and the web client in a
// Chromium, over the REAL relay, portal and tetherd of the bench. The authenticator app is this test: it reads the QR of the
// screen's own pixels and makes the codes. In order: the code is made on the PC (a wrong one, a right one); the device's
// switches; locked, the device unlocks with the code alone (a wrong one says so; a paste sends); an act asks for
// its own code, by name; the key removed, who stays locked, by name; the two ways; the lock alone; the code blocked.
// Captures of every state at 1440 and 390, dark and light: REMOTE_SHOTS_DIR (else test/e2e/artifacts), unlock-*.png.
// Run: npm run app:build && node --import ./test/svg-hook.mjs --test --test-force-exit test/e2e/remote.unlock.test.ts (TETHER_* unset)
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { after, afterEach, before, describe, test } from 'node:test'
import { _electron, chromium, type Browser, type CDPSession, type ElectronApplication, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { importTotpKey, totpCode, totpStep } from '../../src/remote/totp.ts'
import { activateWith } from '../../extensions/remote/daemon.ts'
import { manifest } from '../../extensions/remote/manifest.ts'
import { activate as activateChannels } from '../../extensions/channels/daemon.ts'
import { manifest as channelsManifest } from '../../extensions/channels/manifest.ts'
import { decodeQr } from '../../remote/web/src/qr-decode.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { keyOfUri } from '../unit/remote.authenticator-app.ts'
import { benchHome, until } from '../unit/remoted.helpers.ts'
import { guardAppEnv } from './app-env.ts'
import { killElectron } from './electron.ts'

type Hooks = { ext: { remote: { refresh(): Promise<void>; devices(): { code?: { state: string; sheet?: { phase: string; text: string } } } | undefined } }; runCommand(id: string): Promise<string> }
declare const window: { __tether: Hooks; tether: { setTheme(t: string): Promise<unknown> } }

const root = resolve(import.meta.dirname, '..', '..')
const shots = resolve(process.env.REMOTE_SHOTS_DIR ?? join(root, 'test', 'e2e', 'artifacts'))
const electronPath = createRequire(import.meta.url)('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>, extName = 'remote'): Promise<Record<string, unknown>> =>
  (await c.request({ t: 'ext-request', ext: extName, name, ...(args ? { args } : {}) })).result as Record<string, unknown>

function spawnNode(args: string[], event: string): Promise<{ proc: ChildProcess; line: Record<string, unknown> }> {
  return new Promise((ok, no) => {
    const proc = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => no(new Error(`${args[0]}: no ${event}`)), 20_000)
    let pending = ''
    proc.stdout!.on('data', (c: Buffer) => {
      pending += c.toString('utf8')
      for (let i; (i = pending.indexOf('\n')) >= 0; pending = pending.slice(i + 1)) {
        try { const j = JSON.parse(pending.slice(0, i)) as Record<string, unknown>; if (j.event === event) { clearTimeout(timer); ok({ proc, line: j }) } } catch { /* not JSON */ }
      }
    })
    proc.stderr!.on('data', () => undefined)
    proc.on('exit', (code) => { clearTimeout(timer); no(new Error(`${args[0]} exited ${code}`)) })
  })
}
async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, 'localhost', r))
  const port = (s.address() as { port: number }).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}
/** Our own bench process and its tree, by PID only. */
function killTree(p: ChildProcess | undefined): void {
  if (!p?.pid || p.exitCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' })
  else p.kill('SIGKILL')
}
async function eventually<T>(f: () => Promise<T | undefined | false>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v !== undefined && v !== false) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${what}`)
    await sleep(150)
  }
}

describe('"Aparelhos" and "Liberar edição", for real', { timeout: 900_000 }, () => {
  const home = benchHome('tether-remote-unlock-')
  const pipe = uniquePipe(home)
  const out = join(home, 'web-dist')
  const profile = join(home, 'browser-profile')
  const env: NodeJS.ProcessEnv = { ...process.env, TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200' }
  delete env.NODE_TEST_CONTEXT
  let door: DoorHost
  let extHost: DaemonExtensionHost
  let daemon: Daemon | undefined
  let bench: DaemonClient
  let relay: ChildProcess | undefined
  let web: ChildProcess | undefined
  let electron: ChildProcess | undefined
  let browser: Browser | undefined
  let app: ElectronApplication | undefined
  /** The device's page and the PC's. */
  let page: Page
  let pc: Page
  let cdp: CDPSession
  let pageUrl = ''
  let device = ''
  let key: CryptoKey | undefined
  let lastStep = 0
  const S = '.rr-screen'
  const rr = (id: string) => pc.locator(`${S} button[data-rr="${id}"]:visible`)

  /** The next code no one used: one of the steps the PC takes now, later than the last one spent. */
  const nextCode = async (): Promise<string> => {
    await eventually(async () => totpStep(Date.now()) + 1 > lastStep, 40_000, 'the next code')
    lastStep = Math.max(lastStep + 1, totpStep(Date.now()))
    return totpCode(key!, lastStep)
  }
  const wrongCode = async (): Promise<string> => {
    const now = totpStep(Date.now())
    const good = await Promise.all([-2, -1, 0, 1, 2].map((d) => totpCode(key!, now + d)))
    return ['000000', '000001', '000002', '000003', '000004', '000005'].find((c) => !good.includes(c))!
  }

  /** The QR of the screen, read from its pixels as a phone does. A failure here never prints what it read. */
  const scan = async (): Promise<string> => {
    const canvas = pc.locator(`${S} .rr-sheet canvas:visible`)
    await canvas.waitFor()
    const img = await canvas.evaluate((c) => { const x = c as HTMLCanvasElement; return { w: x.width, h: x.height, d: [...x.getContext('2d')!.getImageData(0, 0, x.width, x.height).data] } })
    const uri = decodeQr(new Uint8ClampedArray(img.d), img.w, img.h)
    assert.equal(uri?.startsWith('otpauth://totp/'), true, 'the QR of the screen is read')
    const k = keyOfUri(uri!)
    key = await importTotpKey(k.secret)
    lastStep = 0
    return k.text
  }

  // ---- captures: both widths, both themes ----
  const webShots = async (name: string): Promise<void> => {
    for (const [w, ht] of [[390, 844], [1440, 900]] as const) {
      await page.setViewportSize({ width: w, height: ht })
      for (const scheme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        await sleep(350)
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= w, `${name}: no horizontal scroll at ${w}`)
        await page.screenshot({ path: join(shots, `unlock-web-${name}-${w}-${scheme}.png`) })
      }
      const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-uv]')]
        .filter((e) => /^(BUTTON|INPUT)$/.test(e.tagName) && e.offsetParent !== null).map((e) => [e.dataset.uv, Math.round(e.getBoundingClientRect().height)] as const).filter(([, hh]) => hh < 44))
      assert.deepEqual(small, [], `${name}: targets of 44 px at ${w}`)
    }
    await page.setViewportSize({ width: 390, height: 844 })
  }
  const pcShots = async (name: string, at?: string): Promise<void> => {
    for (const [w, ht] of [[1440, 900], [390, 844]] as const) {
      await app!.evaluate(({ BrowserWindow }, s) => { const b = BrowserWindow.getAllWindows()[0]!; b.setMinimumSize(200, 200); b.setContentSize(s[0]!, s[1]!) }, [w, ht])
      for (const scheme of ['dark', 'light'] as const) {
        await pc.evaluate((s) => window.tether.setTheme(s), scheme)
        await sleep(450)
        if (at) await pc.locator(at).first().scrollIntoViewIfNeeded()
        await pc.screenshot({ path: join(shots, `unlock-pc-${name}-${w}-${scheme}.png`) })
      }
      const over = await pc.evaluate((s) => { const e = document.querySelector<HTMLElement>(`${s} .rr-dev`); return e ? e.scrollWidth - e.clientWidth : 0 }, S)
      assert.ok(over <= 0, `${name}: "Aparelhos" does not overflow at ${w} (${over})`)
    }
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900))
    await sleep(200)
  }

  // ---- the device ----
  const text = async (sel: string): Promise<string> => (await page.textContent(sel)) ?? ''
  const LOCK = '[data-panel="lock"]'
  const HOME = '#app[data-view="home"] .bl[data-link="live"]'
  const locked = (): Promise<unknown> => page.waitForSelector(`${LOCK} [data-uv]`, { timeout: 40_000 })
  const lockHere = async (): Promise<void> => {
    await page.setViewportSize({ width: 390, height: 844 })
    await eventually(async () => {
      if (await page.isVisible(`${LOCK} [data-uv]`)) return true
      if (await page.isVisible('.bl-back')) await page.click('.bl-back', { timeout: 1500 }).catch(() => undefined)
      if (await page.isVisible('.bl-top .bl-lock')) await page.click('.bl-top .bl-lock', { timeout: 1500 }).catch(() => undefined)
      return undefined
    }, 40_000, 'the locked screen')
  }
  const paste = (sel: string, t: string): Promise<void> => page.fill(sel, t)

  before(async () => {
    assert.ok(existsSync(mainPath), 'npm run app:build first')
    mkdirSync(shots, { recursive: true })
    mkdirSync(profile, { recursive: true })
    const w = await spawnNode(['remote/web/bench/serve.ts', '--dir', out, '--port', '0'], 'web.listening')
    web = w.proc
    pageUrl = `http://localhost:${Number(w.line.port)}/`
    const relayPort = await freePort()
    const relayUrl = `ws://localhost:${relayPort}`
    const b = spawnSync(process.execPath, ['remote/web/build.mjs', '--relay', relayUrl, '--out', out], { cwd: root, encoding: 'utf8' })
    assert.equal(b.status, 0, `web build: ${b.stdout}${b.stderr}`)
    relay = (await spawnNode(['remote/relay/src/main.ts', 'serve', '--port', String(relayPort), '--aud', `localhost:${relayPort}`, '--origins', new URL(pageUrl).origin], 'relay.listening')).proc

    door = new DoorHost({ log: () => {} })
    extHost = new DaemonExtensionHost({
      home, log: () => undefined, door, enabled: [],
      extensions: [{ manifest, activate: (api) => activateWith(api, { env }).disposables }, { manifest: channelsManifest, activate: (api) => activateChannels(api) }],
    })
    extHost.activate()
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door, log: () => undefined, panelHost: false })
    extHost.emitStarted()
    bench = await DaemonClient.open(pipe, 'app', { home })
    assert.deepEqual(await ext(bench, 'remote.on', { relayUrl: `${relayUrl}/v1/house`, webUrl: pageUrl }), { on: true })
    await eventually(async () => (await ext(bench, 'remote.status')).link === 'up', 30_000, 'the house at the relay')
    await ext(bench, 'create', { name: 'obra' }, 'channels')

    const clean: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(TETHER_|ELECTRON_|CHROME_|CLAUDE)/i.test(k) && k !== 'NODE_TEST_CONTEXT') clean[k] = v
    const port = await freePort()
    electron = spawn(electronPath, [`--remote-debugging-port=${port}`, join(root, 'remote', 'web', 'bench', 'browser-main.cjs')], {
      env: guardAppEnv({ ...clean, REMOTE_WEB_URL: pageUrl, REMOTE_WEB_PROFILE: profile, TETHER_HOME: join(home, 'browser-home'), TETHER_PIPE: `${pipe}-browser` }), stdio: 'ignore',
    })
    for (let i = 0; ; i++) { try { browser = await chromium.connectOverCDP(`http://localhost:${port}`); break } catch (e) { if (i > 80) throw e; await sleep(250) } }
    page = await until(() => browser!.contexts()[0]?.pages().find((p) => p.url().startsWith(pageUrl)), 20_000, 'the page in the browser window')
    cdp = await page.context().newCDPSession(page)
    await cdp.send('WebAuthn.enable', { enableUI: false })
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    })
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page.waitForLoadState('load')
    await page.reload()
    await page.setViewportSize({ width: 390, height: 844 })

    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env: { ...clean, TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1' } })
    pc = await app.firstWindow()
    pc.setDefaultTimeout(15_000)
    await pc.waitForSelector('#conn.on', { timeout: 30_000 })
    await pc.waitForFunction(() => typeof window.__tether.ext?.remote?.devices === 'function')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900))
  })

  after(async () => {
    if (app) await killElectron(app, root)
    await browser?.close().catch(() => undefined)
    killTree(electron)
    try { await ext(bench, 'remote.off') } catch { /* already off */ }
    bench?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => undefined)
    await daemon?.close()
    killTree(relay)
    killTree(web)
    await removeHome(home)
  })

  // Where the device stood when a step ended: what a failed step is read by.
  let step = 0
  afterEach(async () => { await page.screenshot({ path: join(shots, `end-of-${++step}.png`) }).catch(() => undefined) })

  test('1. a computer pairs and registers its lock; then the PC lets it use only the code', async () => {
    await page.waitForSelector('#app[data-view="pair"]')
    const begun = await ext(bench, 'pair.begin')
    await page.fill('#pair-code', String(begun.code))
    await page.click('button[type="submit"]')
    await page.waitForSelector('.sas', { timeout: 20_000 })
    const digits = (await text('.sas')).replace(/\s/g, '')
    await eventually(async () => (await ext(bench, 'pair.state', { pairId: begun.pairId })).state === 'waiting-sas', 15_000, 'the machine waiting for the digits')
    await ext(bench, 'pair.sas', { pairId: begun.pairId, digits })
    await page.waitForSelector('[data-panel="guard"] #guard-protect', { timeout: 20_000 })
    await webShots('0-guard')
    await page.click('#guard-protect')
    await eventually(async () => {
      if (await page.isVisible(`${LOCK} #unlock:not([disabled])`)) await page.click('#unlock', { timeout: 1500 }).catch(() => undefined)
      return page.isVisible(HOME)
    }, 45_000, 'the house after the registration')
    await page.waitForSelector(HOME, { timeout: 40_000 })
    const [d] = ((await ext(bench, 'device.list')).devices as { id: string; state: string; ways: string[] }[]).filter((x) => x.state !== 'revoked')
    device = d!.id
    await ext(bench, 'device.ways', { device, ways: ['code'] })
  })

  test('2. "Aparelhos": the code is made from the QR on screen; a wrong one says how many tries are left', async () => {
    await pc.evaluate(() => window.__tether.runCommand('remote.devices.show'))
    await rr('code-new').waitFor()
    await pcShots('1-none', `${S} [data-rr="code-new"]`)
    await rr('code-new').click()
    const canvas = pc.locator(`${S} .rr-sheet canvas:visible`)
    await canvas.waitFor()
    assert.equal(await pc.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.field), 'code', 'the keyboard is in the field')
    const secret = await scan()
    const leaked = await pc.evaluate((s) => document.documentElement.outerHTML.includes(s), secret)
    assert.equal(leaked, false, 'the key is in no attribute or text of the page')
    await pc.locator(`${S} [data-field="code"]`).fill(await wrongCode())
    await rr('code-go').click()
    await pc.locator(`${S} .rr-sheet [role="alert"]:visible`).waitFor()
    // The QR of a throwaway key, of a house that is gone when the test ends.
    await pcShots('2-qr-wrong')
    assert.equal(await scan(), secret, 'the QR is still there after the window changed size and theme')
    await pc.locator(`${S} [data-field="code"]`).fill(await nextCode())
    await pc.keyboard.press('Enter')
    await eventually(async () => (await ext(bench, 'remote.status') as { code?: { state: string } }).code?.state === 'on', 15_000, 'the code on')
    await canvas.waitFor({ state: 'hidden' })
    await rr('code-remove').waitFor()
    await pcShots('3-on', `${S} [data-rr="code-remove"]`)
  })

  test('3. "Aparelhos": the switches of the device say what they mean', async () => {
    await rr('device-more').click()
    await pc.locator(`${S} [data-rr="way"]`).first().waitFor()
    await pcShots('4-ways', `${S} [data-way="code"]`)
    await pc.locator(`${S} [data-way="code"]`).click()
    await pc.locator(`${S} [data-rr="ask-go"]:visible`).waitFor()
    await pcShots('5-last-way')
    await rr('ask-cancel').click()
  })

  test('4. the device, with the code alone: a wrong one, then a paste', async () => {
    await lockHere()
    await locked()
    assert.equal(await page.locator(`${LOCK} [data-uv="lock"]`).count(), 0)
    assert.doesNotMatch(await text(LOCK), /biometri/i)
    await webShots('1-code')
    await page.fill(`${LOCK} [data-uv="code"]`, await wrongCode())
    await page.waitForSelector(`${LOCK} [data-uv="said"]`, { timeout: 20_000 })
    assert.match(await text(`${LOCK} [data-uv="said"]`), /espere o próximo/)
    await webShots('2-wrong')
    const c = await nextCode()
    await paste(`${LOCK} [data-uv="code"]`, `${c.slice(0, 3)} ${c.slice(3)}`)
    await page.waitForSelector(HOME, { timeout: 40_000 })
  })

  test('5. an act names itself and asks for a code of its own', async () => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.locator('.bl-row', { hasText: 'obra' }).first().click()
    await page.waitForSelector('.bl-rr .ch-msgs', { timeout: 20_000 })
    await page.locator('.bl-rr .ch-more:visible').first().click()
    await page.locator('#ctx-menu .rr-mi', { hasText: 'Encerrar canal' }).click({ timeout: 10_000 })
    await page.getByRole('button', { name: /^Encerrar canal/ }).last().click({ timeout: 10_000 })
    await page.waitForSelector('[data-uv="what"]', { timeout: 20_000 })
    assert.match(await text('[data-uv="what"]'), /encerrar o canal.*obra/)
    await webShots('3-act')
    await page.fill('[data-uv="code"]', await wrongCode())
    await page.waitForSelector('[data-uv="said"]', { timeout: 20_000 })
    await webShots('4-act-wrong')
    await page.fill('[data-uv="code"]', await nextCode())
    await eventually(async () => ((await ext(bench, 'list', {}, 'channels')).channels as { name: string; closed?: unknown }[]).some((c) => c.name === 'obra' && c.closed), 20_000, 'the channel closed')
    await page.waitForSelector('[data-uv="what"]', { state: 'detached' })
  })

  test('6. the code turned off on the PC, then the key removed: what the device says', async () => {
    await rr('code-remove').click()
    await pc.locator(`${S} [data-rr="ask-go"]:visible`).waitFor()
    assert.match(await pc.locator(`${S} .rr-dialog-box`).innerText(), /fica trancado/)
    await pcShots('6-remove')
    await rr('ask-go').click()
    await rr('ask-go').waitFor({ state: 'hidden' })
    await pcShots('7-removed', `${S} [data-rr="code-new"]`)
    // The PC does not tell the page that it locked: the next thing the page reads does.
    await eventually(async () => {
      if (await page.isVisible(`${LOCK} [data-uv="again"]`)) return true
      if (await page.isVisible('.bl-back')) await page.click('.bl-back', { timeout: 1500 }).catch(() => undefined)
      for (const t of ['items', 'chats']) await page.click(`.bl-tab[data-tab="${t}"]`, { timeout: 1000 }).catch(() => undefined)
      return undefined
    }, 60_000, 'the device locked with no way')
    assert.match(await text(LOCK), /no computador/i)
    await webShots('5-none')
  })

  test('7. a new key, and the two ways: both on screen; the device\'s own lock opens; then it alone', async () => {
    await rr('code-new').click()
    await scan()
    await pc.locator(`${S} [data-field="code"]`).fill(await nextCode())
    await rr('code-go').click()
    await rr('code-remove').waitFor()
    await ext(bench, 'device.ways', { device, ways: ['lock', 'code'] })
    await page.click(`${LOCK} [data-uv="again"]`, { timeout: 3000 }).catch(() => undefined)
    await page.waitForSelector(`${LOCK} [data-uv="code"]`, { timeout: 20_000 })
    await page.waitForSelector(`${LOCK} #unlock`, { timeout: 20_000 })
    await webShots('6-both')
    await page.click('#unlock')
    await page.waitForSelector(HOME, { timeout: 40_000 })
    await ext(bench, 'device.ways', { device, ways: ['lock'] })
    await lockHere()
    await page.waitForSelector(`${LOCK} #unlock:not([disabled])`)
    assert.equal(await page.locator(`${LOCK} [data-uv="code"]`).count(), 0)
    await webShots('7-lock')
  })

  test('8. too many wrong codes: until when, on both screens', async () => {
    await ext(bench, 'device.ways', { device, ways: ['code'] })
    await page.reload()
    for (let i = 0; i < 12; i++) {
      await page.waitForSelector(`${LOCK} [data-uv="code"]:not([disabled]), ${LOCK} [data-uv="again"]`, { timeout: 40_000 })
      if (await page.isVisible(`${LOCK} [data-uv="again"]`)) break
      await page.fill(`${LOCK} [data-uv="code"]`, await wrongCode())
      await sleep(400)
    }
    assert.match(await text(`${LOCK} [data-uv="said"]`), /até (amanhã, )?\d\d:\d\d/)
    await webShots('8-blocked')
    await pcShots('8-blocked', `${S} [data-rr="code-remove"]`)
  })
})
