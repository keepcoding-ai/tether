// E2E of "Aparelhos" WITHOUT the Regency (the remote access is the tether's, not the Regency's), proposal v3: the same bench
// as app.remote-devices.test.ts (a tetherd in this process with the `remote` extension and its real portal, a fake relay, the
// real app on the same pipe, hidden window), with the Regency off (the default settings). Played in order:
//   1. the top bar's icon says "off"; a click opens the extension's own screen in the peek card: the first time, with
//      "Relay da Keep" already the choice and "Aceitar e ligar" (never clicked here: no test reaches the Keep's real relay);
//   2. "Usar servidor próprio…" opens the form (Cancelar brings the Keep's relay back); the server and the phone page typed, "Testar e ligar": on, and "Adicionar aparelho" opens by itself with the four ways
//      (QR, browser, link, code), the QR and the link carrying `<webUrl>#pair=…`; copy puts the link in the clipboard and
//      "Abrir" hands it to the default browser; the steps of an arrived device are not there yet;
//   3. ✕ closes the sheet: "Seus aparelhos · 0 de até 32" and "+ Adicionar aparelho" can be clicked again;
//   4. "Desligar" asks first (Cancelar changes nothing); then off, "Ligar de novo" brings it back with nothing typed, and
//      "Trocar servidor…" starts from the address in force, never empty;
//   5. the command `remote.devices.show` brings the same one screen back (one at a time).
// Run: npm run app:build && node --test --test-force-exit --test-concurrency=1 test/e2e/app.remote-devices-alone.test.ts (TETHER_* unset)
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { activateWith } from '../../extensions/remote/daemon.ts'
import { manifest } from '../../extensions/remote/manifest.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { benchHome, FakeRelay, until as untilSync } from '../unit/remoted.helpers.ts'
import { killElectron } from './electron.ts'

type Snap = {
  kind: string; head: string; acts: string[]; count: string
  server: { open: boolean; url: string; web: string; text: string; acts: string[] }
  keep?: { text: string; acts: string[] }
  dialog?: { title: string; text: string }
  pair?: { phase: string; code: string; qr: boolean; qrText?: string; link?: string; ways: string[]; text: string }
}
type Hooks = {
  runCommand(id: string): Promise<string>
  ext: {
    remote: { devices(): Snap | undefined; icon(): { kind: string; title: string }; refresh(): Promise<void>; devicesScreen(): string[] }
    regency?: unknown
  }
}
declare const window: { __tether: Hooks }
declare const getComputedStyle: (e: unknown) => { opacity: string }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const WEB = 'https://remota.exemplo/app/'

const ext = async (c: DaemonClient, name: string): Promise<Record<string, unknown>> =>
  (await c.request({ t: 'ext-request', ext: 'remote', name })).result as Record<string, unknown>

test('remote devices without the Regency: the icon opens "Aparelhos", own relay on, QR', { timeout: 300_000 }, async () => {
  assert.ok(existsSync(mainPath), 'npm run app:build first')
  const home = benchHome('tether-remote-alone-')
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const env: NodeJS.ProcessEnv = { ...process.env, TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_TICK_MS: '200' }
  delete env.NODE_TEST_CONTEXT
  const door = new DoorHost({ log: () => {} })
  const relay = await FakeRelay.start()
  const extHost = new DaemonExtensionHost({ home, log: m => logs.push(m), door, extensions: [{ manifest, activate: api => activateWith(api, { env }).disposables }] })
  extHost.activate()
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door, log: m => logs.push(m) })
  extHost.emitStarted()
  const cli = await DaemonClient.open(pipe, 'cli', { home })
  let app: ElectronApplication | undefined
  try {
    const appEnv: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) appEnv[k] = v
    appEnv.TETHER_PIPE = pipe
    appEnv.TETHER_HOME = home
    appEnv.TETHER_E2E_HIDDEN = '1'
    delete appEnv.NODE_TEST_CONTEXT
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env: appEnv })
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await page.waitForFunction(() => typeof window.__tether.ext?.remote?.devices === 'function')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1440, 900) })
    const until = async (what: string, fn: () => Promise<unknown>, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      let last: unknown
      while (Date.now() < end) { try { if (await fn()) return } catch (e) { last = e } await page.waitForTimeout(120) }
      throw new Error(`timeout: ${what}${last ? ` (${(last as Error).message})` : ''}\n${logs.slice(-15).join('\n')}`)
    }
    const snap = async (): Promise<Snap | undefined> => page.evaluate(() => window.__tether.ext.remote.devices())
    const screens = (): Promise<string[]> => page.evaluate(() => window.__tether.ext.remote.devicesScreen())
    assert.equal(await page.evaluate(() => typeof window.__tether.ext.regency), 'undefined', 'the Regency is off')

    const S = '.rr-screen'
    // ---- 1. the icon opens the extension's own screen: the first time ----
    console.log('step 1')
    await until('the icon has news of the daemon', async () => (await page.evaluate(() => window.__tether.ext.remote.icon())).kind === 'off')
    await page.locator('.status-wrap[data-status="remote.status"] .status-btn').click()
    await until('"Aparelhos" on screen', async () => (await screens()).length === 1 && await page.locator(`${S} .rr-dev`).isVisible())
    assert.equal((await snap())!.kind, 'first')
    assert.equal((await snap())!.head, 'Use este tether pelo celular')
    assert.equal(existsSync(join(home, 'settings.json')) && /"extensions/.test(readFileSync(join(home, 'settings.json'), 'utf8')), false, 'a clean home: no setting turned the extension on')
    assert.deepEqual([(await snap())!.keep?.acts, (await snap())!.server.open], [['keep-go', 'server-edit'], false], 'the Keep\'s relay is the choice')
    assert.match((await snap())!.keep!.text, /^Relay da KeepO servidor que a Keep mantém: você não precisa configurar nada\.O relay não lê o que passa por ele/)
    const keepGo = page.locator(`${S} button[data-rr="keep-go"]`)
    assert.equal(await keepGo.isVisible(), true)
    assert.equal(await keepGo.innerText(), 'Aceitar e ligar') // not clicked: it would reach the Keep's real relay

    // ---- 2. the server and the phone page, "Testar e ligar": on, and the sheet opens by itself ----
    console.log('step 2')
    await page.locator(`${S} button[data-rr="server-edit"]`).click()
    await until('the own server\'s form', async () => { const s = (await snap())!; return s.server.open && s.keep === undefined })
    assert.deepEqual((await snap())!.server.acts, ['server-go', 'server-cancel'])
    await page.locator(`${S} button[data-rr="server-cancel"]`).click()
    await until('the Keep\'s relay again', async () => { const s = (await snap())!; return !s.server.open && s.keep !== undefined })
    await page.locator(`${S} button[data-rr="server-edit"]`).click()
    await page.fill(`${S} input[data-field="server-url"]`, relay.url)
    await page.locator(`${S} .rr-more-web > summary`).click()
    await page.fill(`${S} input[data-field="server-web"]`, WEB)
    assert.match(await page.locator(`${S} button[data-rr="server-go"]`).innerText(), /Testar e ligar/)
    await page.locator(`${S} button[data-rr="server-go"]`).click()
    await untilSync(() => relay.linkUp, 20_000, 'the house at the relay')
    assert.equal((await ext(cli, 'remote.status')).mode, 'own')
    assert.equal((await ext(cli, 'remote.status')).webUrl, WEB)
    await until('"Adicionar aparelho" opened by itself', async () => { const p = (await snap())!.pair; return p?.phase === 'code' && p.qr && /^\d{15}$/.test(p.code) }, 20_000)
    const p = (await snap())!.pair!
    assert.deepEqual(p.ways, ['qr', 'open', 'link', 'code'], 'four ways')
    assert.ok(p.qrText?.startsWith(`${WEB}#pair=`), 'the QR opens the phone page')
    assert.equal(p.link, p.qrText, 'the link is the QR\'s')
    assert.doesNotMatch(p.text, /Digite aqui os 6 números|Confira o nome/, 'the steps of an arrived device only once it arrives')
    assert.equal(await page.locator(`${S} .rr-sheet svg.rr-qr`).isVisible(), true, 'the QR drawn')
    assert.equal(await page.locator(`${S} .rr-sheet .rr-btn.pri`).count(), 0, 'no primary button shouting among the ways')
    const copyLink = page.locator(`${S} .rr-way[data-way="link"] button[data-rr="copy-link"]`)
    assert.equal(await copyLink.evaluate(b => getComputedStyle(b).opacity), '0', 'copy hidden until hover or focus')
    await page.locator(`${S} .rr-way[data-way="link"]`).hover()
    await until('copy shows on hover', async () => (await copyLink.evaluate(b => getComputedStyle(b).opacity)) === '1')
    await copyLink.click()
    await until('the link in the clipboard', async () => (await app!.evaluate(({ clipboard }) => clipboard.readText())) === p.link)
    await page.locator(`${S} .rr-way[data-way="code"]`).hover()
    await page.locator(`${S} .rr-way[data-way="code"] button[data-rr="copy-code"]`).click()
    await until('the code in the clipboard', async () => (await app!.evaluate(({ clipboard }) => clipboard.readText())) === p.code)
    await app.evaluate(({ shell }) => { (globalThis as { opened?: string[] }).opened = []; (shell as { openExternal: (u: string) => Promise<void> }).openExternal = async (u: string) => { (globalThis as unknown as { opened: string[] }).opened.push(u) } })
    await page.locator(`${S} button[data-rr="pair-open"]`).click()
    await until('"Abrir" hands the link to the browser', async () => (await app!.evaluate(() => (globalThis as { opened?: string[] }).opened ?? [])).includes(p.link!))
    const openBox = await page.locator(`${S} button[data-rr="pair-open"]`).boundingBox()
    assert.ok(openBox && openBox.width < 200, `a button of its own size (${JSON.stringify(openBox)})`)

    // ---- 3. ✕ closes the sheet; nothing is left disabled ----
    console.log('step 3')
    await page.locator(`${S} button[data-rr="pair-cancel"]`).click()
    await until('the sheet closed', async () => (await snap())!.pair === undefined)
    assert.equal((await snap())!.kind, 'on')
    assert.equal((await snap())!.count, 'Seus aparelhos · 0 de até 32')
    assert.equal(await page.locator(`${S} button[data-rr="pair"]`).isEnabled(), true, '"+ Adicionar aparelho" can be clicked')

    // The web app's fixed address, without opening the sheet: the bare address, never the pairing link.
    const webUrl = page.locator(`${S} .rr-head [data-role="web-url"]`)
    assert.equal(await webUrl.isVisible(), true)
    assert.equal(await webUrl.textContent(), WEB)
    await page.locator(`${S} .rr-head button[data-rr="web-open"]`).click()
    await until('"Abrir" hands the address to the browser', async () => (await app!.evaluate(() => (globalThis as { opened?: string[] }).opened?.at(-1))) === WEB)
    await page.locator(`${S} .rr-head button[data-rr="web-copy"]`).click()
    await until('the address in the clipboard', async () => (await app!.evaluate(({ clipboard }) => clipboard.readText())) === WEB)
    await until('said it was copied', async () => (await page.locator(`${S} .rr-head [role="status"]`).textContent()) === 'Endereço copiado.')

    // ---- 4. off asks first; "Ligar de novo" with nothing typed; "Trocar servidor…" never empty ----
    console.log('step 4')
    await page.locator(`${S} .rr-head button[data-rr="off"]`).click()
    await until('the question', async () => (await snap())!.dialog?.title === 'Desligar o acesso pelo celular?')
    await page.locator(`${S} button[data-rr="ask-cancel"]`).click()
    await until('the question closed', async () => (await snap())!.dialog === undefined)
    assert.equal((await ext(cli, 'remote.status')).on, true, 'nothing happened')
    await page.locator(`${S} .rr-head button[data-rr="off"]`).click()
    await page.locator(`${S} button[data-rr="ask-go"]`).click()
    await until('off', async () => (await snap())!.kind === 'off', 20_000)
    assert.equal((await snap())!.head, 'Acesso pelo celular desligado')
    assert.deepEqual((await snap())!.acts, ['on-again', 'server-edit'])
    await page.locator(`${S} button[data-rr="on-again"]`).click()
    await until('on again, nothing typed', async () => (await snap())!.kind === 'on', 20_000)
    await page.locator(`${S} .rr-adv summary`).click()
    await page.locator(`${S} .rr-adv button[data-rr="server-edit"]`).click()
    await until('the form with the address in force', async () => { const s = (await snap())!.server; return s.open && s.url === relay.url && s.web === WEB })

    // ---- 5. the command brings the same one screen ----
    console.log('step 5')
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.__tether.runCommand('remote.devices.show'))
    await until('one screen, shown again', async () => (await screens()).length === 1 && await page.locator(`${S} .rr-dev`).isVisible())
  } finally {
    if (app) await killElectron(app, root)
    await cli.close?.()
    await daemon.close()
    extHost.dispose?.()
    await relay.close()
    removeHome(home)
  }
})
