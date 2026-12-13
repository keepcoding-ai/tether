// E2E of "Aparelhos" WITHOUT the Regency (the remote access is the tether's, not the Regency's): the same bench as
// app.remote-devices.test.ts (a tetherd in this process with the `remote` extension and its real portal, a fake relay, the
// real app on the same pipe, hidden window), with the Regency off (the default settings). Played in order:
//   1. the top bar's icon says "off"; a click opens the extension's own "Aparelhos" screen in the peek card (no Regency);
//   2. "Relay próprio" with the bench relay and the phone app's address typed, "Ligar": the remote is on;
//   3. "Parear aparelho" shows the QR carrying `<webUrl>#pair=…` and the code;
//   4. the command `remote.devices.show` brings the same one screen back (one at a time).
// Run: npm run app:build && node --test --test-force-exit --test-concurrency=1 test/e2e/app.remote-devices-alone.test.ts (TETHER_* unset)
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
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

type Snap = { head: string; acts: string[]; relay: { choice: string; current: string; text: string; acts: string[]; fields: boolean }; pair?: { phase: string; code: string; qr: boolean; qrText?: string } }
type Hooks = {
  runCommand(id: string): Promise<string>
  ext: {
    remote: { devices(): Snap | undefined; icon(): { kind: string; title: string }; refresh(): Promise<void>; devicesScreen(): string[] }
    regency?: unknown
  }
}
declare const window: { __tether: Hooks }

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

    // ---- 1. the icon opens the extension's own screen ----
    console.log('step 1')
    await until('the icon has news of the daemon', async () => (await page.evaluate(() => window.__tether.ext.remote.icon())).kind === 'off')
    await page.locator('.status-wrap[data-status="remote.status"] .status-btn').click()
    await until('"Aparelhos" on screen', async () => (await screens()).length === 1 && await page.locator('.rr-screen .rr-dev').isVisible())
    assert.match((await snap())!.head, /^Desligada/)
    assert.equal((await snap())!.relay.choice, 'off')

    // ---- 2. own relay with both addresses, "Ligar" ----
    console.log('step 2')
    await page.locator('.rr-screen .rr-relay input[value="own"]').check()
    await until('the own relay fields', async () => (await snap())!.relay.fields)
    await page.fill('.rr-screen .rr-relay input[data-field="relay-url"]', relay.url)
    await page.fill('.rr-screen .rr-relay input[data-field="relay-web"]', WEB)
    await until('"Ligar" can go', async () => (await snap())!.relay.acts.join() === 'relay-go')
    await page.locator('.rr-screen .rr-relay button[data-rr="relay-go"]').click()
    await untilSync(() => relay.linkUp, 20_000, 'the house at the relay')
    assert.equal((await ext(cli, 'remote.status')).mode, 'own')
    assert.equal((await ext(cli, 'remote.status')).webUrl, WEB)
    await page.evaluate(() => window.__tether.ext.remote.refresh())
    await until('on, nobody connected', async () => (await page.evaluate(() => window.__tether.ext.remote.icon())).kind === 'idle')

    // ---- 3. pairing: the QR with the app's address ----
    console.log('step 3')
    await page.locator('.rr-screen .rr-head button[data-rr="pair"]').click()
    await until('the QR and the code', async () => { const p = (await snap())!.pair; return p?.phase === 'code' && p.qr && /^\d{15}$/.test(p.code) })
    assert.ok((await snap())!.pair!.qrText?.startsWith(`${WEB}#pair=`), 'the QR opens the phone app')
    assert.equal(await page.locator('.rr-screen .rr-pair canvas, .rr-screen .rr-pair svg, .rr-screen .rr-pair img').first().isVisible(), true, 'the QR drawn')

    // ---- 4. the command brings the same one screen ----
    console.log('step 4')
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.__tether.runCommand('remote.devices.show'))
    await until('one screen, shown again', async () => (await screens()).length === 1 && await page.locator('.rr-screen .rr-dev').isVisible())
  } finally {
    if (app) await killElectron(app, root)
    await cli.close?.()
    await daemon.close()
    extHost.dispose?.()
    await relay.close()
    removeHome(home)
  }
})
