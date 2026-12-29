// RR6, end to end: a photo of a browser tab, asked from afar (fio-spec 21), with no screen on the device. The mould of
// app.remote-acts: a tetherd of the bench in this process (home under TETHER_BENCH_DIR, never the person's) with its daemon
// extensions (remote and its REAL portal, regency), a fake relay, a test device of the protocol holding a presence credential
// of a software authenticator, and the real app built with TETHER_TEST_EXTENSIONS=1 on the same pipe (hidden window, the
// browser ON, its process eager). A page of the bench on http://localhost:<port>. Played in order:
//   1. pair and register the credential;
//   2. a tab of the person's on a desk (create.browser from afar), the page of the bench loaded in it;
//   3. the device asks the photo: a JPEG, valid by its own header, within 1280 px and 400 KB, whole from its chunks; timed;
//   3b. the mark on the machine: the photo lights "vista de longe" on the browser tab and on the Regency's line, and 10 s after
//       the last photo both go; a refused photo lights nothing;
//   4. the pace: a second photo within 2 s is slow-down; five photos, one every ~2 s, to measure the time end to end;
//   5. a tab whose desk is asleep: not-shown (nothing woken); a terminal's pane is no browser tab (0x01);
//   6. the audit: who, which tab, how many bytes; never a byte of the image in the audit, the notes, the log or the portal's files;
//   7. the app closed: no-app.
// Run (it makes its own build, with the test extensions): TETHER_BENCH_DIR=C:/atrium/.tmp/.tmp env -u TETHER_USER_DIR node --test --test-force-exit --test-concurrency=1 --test-timeout=180000 test/e2e/app.remote-shot.test.ts
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { OP_CODES, RES_STATUS, toHex, type Bytes } from '../../src/remote/index.ts'
import { isJpeg, jpegSize, SHOT_CHUNK_BYTES, SHOT_LONG_SIDE_PX, SHOT_MAX_BYTES } from '../../src/remote/peek-browser.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { actId, ORIGIN, present, registerAndUnlock } from '../unit/remoted.authenticator.ts'
import { benchHome, FakeRelay, TestDevice, until as untilSync, type DeviceSession } from '../unit/remoted.helpers.ts'
import { confirmComputerOff, turnComputerOff } from './computer-off.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  activeDesk(): string
  switchDesk(id: string): void
  deskOf(slotId: string): string | undefined
  desks(): { id: string; name: string; asleep?: boolean; panes: string[] }[]
  runCommand(id: string): void
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const OP = OP_CODES
const OFF = ['web-bridge']
const CANARY = `fotocanario${Date.now().toString(36)}`
const shots = resolve(process.env.REMOTE_SHOTS_DIR ?? join(root, 'test', 'e2e', 'artifacts'))

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>): Promise<Record<string, any>> =>
  (await c.request({ t: 'ext-request', ext: 'remote', name, ...(args ? { args } : {}) })).result as Record<string, any>

/** The page of the bench: large text, colours and a block of noise, so the JPEG is a real page's. */
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Bancada da foto</title><style>
body{margin:0;font:28px/1.4 system-ui,sans-serif;background:#f6f3ea;color:#222}h1{background:#2b5797;color:#fff;margin:0;padding:24px}
.g{display:grid;grid-template-columns:repeat(8,1fr);gap:6px;padding:16px}.g div{height:60px}</style></head><body>
<h1>Bancada da foto de longe</h1><p style="padding:0 24px">${CANARY} — esta página existe só na bancada.</p><div class="g">${
  Array.from({ length: 48 }, (_, i) => `<div style="background:hsl(${(i * 37) % 360} 60% 55%)"></div>`).join('')}</div></body></html>`

test('remote shot: a photo of a browser tab from afar, only an image, with no screen on the device', { timeout: 600_000 }, async () => {
  // Its own build: the hooks of the browser's process (`__browserTabs`) exist only with the test extensions, and the run before may have built without them.
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = benchHome('tether-remote-shot-')
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } })) // both are off until the settings turn them on (the daemon half below takes `enabled` too)
  // The computer extension registers a real system-wide shortcut (Ctrl+Alt+Esc): off, or the test takes it from the person.
  turnComputerOff(home)
  const pipe = uniquePipe(home)
  const logs: string[] = []
  for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]
  Object.assign(process.env, { TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200' })

  const server: Server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE) })
  await new Promise<void>((r) => server.listen(0, 'localhost', () => r()))
  const url = `http://localhost:${(server.address() as AddressInfo).port}/`

  const relay = await FakeRelay.start()
  const door = new DoorHost({ log: (m) => logs.push(m) })
  const extHost = new DaemonExtensionHost({ home, log: (m) => logs.push(m), door, enabled: ['regency', 'efforts'], disabled: OFF, settings: { get: () => ({ extensions: { enabled: ['regency', 'efforts'], disabled: OFF } }) } })
  extHost.activate()
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m), panelHost: false, minAgentAgeMs: 1_000,
    transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot,
  })
  extHost.emitStarted()
  const cli = await DaemonClient.open(pipe, 'cli', { home })
  const pairer = await DaemonClient.open(pipe, 'app', { home })
  let app: ElectronApplication | undefined
  let s: DeviceSession | undefined
  try {
    assert.deepEqual(await ext(pairer, 'remote.on', { relayUrl: relay.url, webUrl: `${ORIGIN}/` }), { on: true })
    await untilSync(() => relay.linkUp || undefined, 20_000, 'the house at the relay')

    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1', TETHER_BROWSER_EAGER: '1' })
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    app.context().on('dialog', () => {})
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', (e) => console.error(`renderer error: ${e.stack}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await confirmComputerOff(home)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1440, 900) })
    const until = async (what: string, fn: () => Promise<unknown>, ms = 20_000): Promise<void> => {
      const end = Date.now() + ms
      let last: unknown
      while (Date.now() < end) { try { if (await fn()) return } catch (e) { last = e } await page.waitForTimeout(150) }
      throw new Error(`timeout: ${what}${last ? ` (${(last as Error).message})` : ''}\n${logs.slice(-20).join('\n')}`)
    }
    const browserRun = (body: string, a: unknown): Promise<unknown> =>
      app!.evaluate((_e, x) => ((globalThis as Record<string, unknown>).__browserRun as (src: string, a: unknown) => Promise<unknown>)(`async (t, a) => { ${x.body} }`, x.a), { body, a })
    const desks = () => page.evaluate(() => window.__tether.desks().map((d) => ({ id: d.id, name: d.name, asleep: d.asleep === true, panes: d.panes })))
    const first = (await desks())[0]!.id
    const second = await page.evaluate((x) => window.__tether.createDesk('after', x), first)
    await page.evaluate((x) => window.__tether.switchDesk(x), first)

    // ---- 1. pairing and the credential ----
    console.log('step 1')
    const device = await TestDevice.make(relay)
    const begun = await ext(pairer, 'pair.begin')
    const { sas, done } = await device.pair(String(begun.code), { name: 'Telefone que espia' })
    const digits = await sas
    for (let i = 0; i < 100 && (await ext(pairer, 'pair.state', { pairId: begun.pairId })).state !== 'waiting-sas'; i++) await new Promise((r) => setTimeout(r, 100))
    await ext(pairer, 'pair.sas', { pairId: begun.pairId, digits })
    const fresh = await done
    assert.ok(!('failed' in fresh), `pairing: ${JSON.stringify(fresh)}`)
    for (let i = 0; i < 100 && (await ext(pairer, 'pair.state', { pairId: begun.pairId })).state !== 'done'; i++) await new Promise((r) => setTimeout(r, 100))
    const auth = await registerAndUnlock(fresh as DeviceSession, device.kD.pub)
    ;(fresh as DeviceSession).leg.close()
    const c = await device.connect()
    assert.ok(!('failed' in c), `session: ${JSON.stringify(c)}`)
    s = c as DeviceSession
    assert.equal((await present(s, auth)).status, RES_STATUS.ok)
    const call = (op: number, body: Record<string, unknown>, id?: Bytes) => s!.request(op, body, id ? { actId: id } : {})

    // ---- 2. a tab of the person's, the page of the bench in it ----
    console.log('step 2')
    const tab = async (deskId: string): Promise<string> => {
      // The app holds the tree's lease a moment after it opens: until then every act is no-app (nothing done).
      let r = await call(OP['create.browser'], { deskId }, actId())
      for (let i = 0; i < 20 && r.status === RES_STATUS.noApp; i++) { await page.waitForTimeout(1_000); r =await call(OP['create.browser'], { deskId }, actId()) }
      assert.equal(r.status, RES_STATUS.ok, JSON.stringify(r.body))
      const paneId = String(r.body.paneId)
      assert.match(paneId, /^web:/)
      const tabId = paneId.slice(4)
      await until(`the tab ${tabId} in main`, async () => (await browserRun('return !!t.registry.get(a)', tabId)) === true)
      // The person typing the address in the bar of her own tab: her gesture is the consent a local address needs.
      const loaded = await browserRun('return t.registry.go(a.tabId, a.url)', { tabId, url })
      let title: unknown
      await until(`the page of the bench loaded (load: ${String(loaded)})`, async () => (title = await browserRun('return t.eval(a, "document.title + \' \' + location.href")', tabId), String(title).startsWith('Bancada da foto')), 30_000)
        .catch((e: Error) => { throw new Error(`${e.message} [title: ${String(title)}; load: ${String(loaded)}]`) })
      return paneId
    }
    const pane = await tab(first)

    // ---- 3. the photo: a JPEG valid by its own header, within the ceilings, whole from its chunks ----
    console.log('step 3')
    const photo = async (deskId: string, paneId: string): Promise<{ bytes: Uint8Array; width: number; height: number; ms: number }> => {
      const t0 = performance.now()
      const r = await call(OP['peek.browser.shot'], { deskId, paneId })
      assert.equal(r.status, RES_STATUS.ok, JSON.stringify(r.body))
      const b = r.body as { shot: string; width: number; height: number; size: number; data: string; more?: true }
      let got = Buffer.from(b.data, 'base64url')
      for (let at = SHOT_CHUNK_BYTES; b.more && at < b.size; at += SHOT_CHUNK_BYTES) {
        const p = await call(OP['peek.browser.part'], { shot: b.shot, offset: at })
        assert.equal(p.status, RES_STATUS.ok)
        got = Buffer.concat([got, Buffer.from(String(p.body.data), 'base64url')])
      }
      const ms = performance.now() - t0
      assert.equal(got.length, b.size)
      assert.deepEqual(Object.keys(b).sort(), ['data', 'height', 'shot', 'size', 'width', ...(b.more ? ['more'] : [])].sort(), 'only the image and its size')
      return { bytes: new Uint8Array(got), width: b.width, height: b.height, ms }
    }
    // tetherd's desk map follows the app's layout a moment after the tab is born: until then the tab is unknown there.
    for (let i = 0; i < 10; i++) {
      const r = await call(OP['peek.browser.shot'], { deskId: first, paneId: pane })
      if (!(r.status === RES_STATUS.notFound && (r.body as { error?: string }).error === 'unknown-pane')) break
      await page.waitForTimeout(2_050)
    }
    await page.waitForTimeout(2_050)
    const one = await photo(first, pane)
    assert.ok(isJpeg(one.bytes), 'a JPEG')
    assert.deepEqual(jpegSize(one.bytes), { width: one.width, height: one.height }, 'the size its own header says')
    assert.ok(Math.max(one.width, one.height) <= SHOT_LONG_SIDE_PX && one.width > 0, `${one.width}×${one.height}`)
    assert.ok(one.bytes.length <= SHOT_MAX_BYTES, `${one.bytes.length} bytes`)
    mkdirSync(shots, { recursive: true })
    writeFileSync(join(shots, 'rr6-foto-bancada.jpg'), one.bytes)
    console.log(`photo: ${one.width}×${one.height}, ${one.bytes.length} bytes, ${Math.round(one.ms)} ms end to end`)

    // ---- 3b. the mark on the machine: a photo taken from afar lights "vista de longe" on the tab and on the Regency's line ----
    console.log('step 3b')
    const photoAt = Date.now()
    const tabMark = (paneId: string) => page.evaluate((id) => {
      const m = document.querySelector(`.tether-tab[data-slot="${id}"] .afar-mark`) as HTMLElement | null
      return m && !m.hidden ? { label: m.getAttribute('aria-label') ?? '', kind: m.dataset.kind ?? '' } : null
    }, paneId)
    const chips = () => page.evaluate(() => [...document.querySelectorAll('.rg .rg-afar')].map((c) => ({ text: c.textContent ?? '', label: c.getAttribute('aria-label') ?? '' })))
    const frames = () => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    await until('the tab of the browser says "vista de longe"', async () => {
      const m = await tabMark(pane)
      return m?.kind === 'watched' && /de longe/.test(m.label)
    }, 5_000)
    await page.evaluate((d) => window.__tether.runCommand(`desk.system.${d}`), 'regency.main')
    await page.waitForSelector('.rg .rg-pane')
    await frames()
    await until('the Regency line says "vista de longe"', async () => {
      const c = await chips()
      return c.length === 1 && c[0]!.text === 'vista de longe' && /foto/i.test(c[0]!.label) && /de longe/.test(c[0]!.label)
    }, 5_000)
    await page.screenshot({ path: join(shots, 'rr6-app-marca-foto-regencia.png') })
    // 10 s after the last photo both are gone (no other photo is asked meanwhile).
    const wait = photoAt + 10_000 + 1_500 - Date.now()
    if (wait > 0) await page.waitForTimeout(wait)
    await until('the Regency line has no mark', async () => (await chips()).length === 0, 5_000)
    await page.evaluate((d) => window.__tether.switchDesk(d), first)
    await page.waitForSelector(`.tether-tab[data-slot="${pane}"]`)
    assert.equal(await tabMark(pane), null, 'the tab has no mark 10 s after the photo')
    // ---- 3c. the person's own tab needs `peek:browser:person`: without it (`person` false or absent) the app answers no-scope ----
    // The portal sets `person` from the device's scopes (the default pairing holds it, so the photos above are the `person: true`
    // ones); a device without the scope cannot be made here, so the app's own answer is asked as the portal would hand it on.
    console.log('step 3c')
    const tabId = pane.slice(4)
    const owner = await browserRun('return t.registry.get(a).ownerSlotId', tabId)
    assert.equal(owner, 'person', 'the tab born from afar by create.browser is the person\'s own')
    for (const person of [false, undefined, 'true', 1]) {
      assert.deepEqual(await browserRun('return t.remoteShot(a.tabId, a.person)', { tabId, person }), { ok: false, why: 'no-scope' }, `person: ${String(person)}`)
    }
    const allowed = await browserRun('return t.remoteShot(a.tabId, true)', { tabId }) as { ok: boolean; jpeg?: string }
    assert.equal(allowed.ok, true, 'with person: true the photo goes as before')
    assert.ok(isJpeg(new Uint8Array(Buffer.from(String(allowed.jpeg), 'base64url'))), 'a JPEG')
    assert.equal(await tabMark(pane), null, 'a refused photo lights no mark on the machine')
    // The wait above passed the 2 s pace: a photo now, so that step 4 finds the pace as it measures it.
    await photo(first, pane)

    // ---- 4. the pace; five photos to measure ----
    console.log('step 4')
    assert.deepEqual(await call(OP['peek.browser.shot'], { deskId: first, paneId: pane }), { status: RES_STATUS.limit, body: { error: 'slow-down' } })
    const times: number[] = []
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 2_050))
      times.push((await photo(first, pane)).ms)
    }
    times.sort((a, b) => a - b)
    console.log(`photo end to end: median ${Math.round(times[2]!)} ms, min ${Math.round(times[0]!)} ms, max ${Math.round(times[4]!)} ms`)
    assert.ok(times[2]! < 5_000, 'a photo within a few seconds')

    // ---- 5. a tab whose desk is asleep is not woken; a terminal's pane is no browser tab ----
    console.log('step 5')
    const asleepPane = await tab(second)
    const hib = await call(OP['desks.hibernate'], { deskId: second }, actId())
    assert.equal(hib.status, RES_STATUS.ok, JSON.stringify(hib.body))
    await until('the second desk asleep in the map', async () => {
      await new Promise((r) => setTimeout(r, 2_050))
      const r = await call(OP['peek.browser.shot'], { deskId: second, paneId: asleepPane })
      return r.status === RES_STATUS.failed && (r.body as { error?: string }).error === 'not-shown'
    }, 30_000)
    assert.equal((await call(OP['peek.browser.shot'], { deskId: first, paneId: 's1234567' })).status, RES_STATUS.badRequest)
    // A refused photo (not-shown) lights nothing on the machine.
    assert.equal(await page.evaluate((id) => {
      const m = document.querySelector(`.tether-tab[data-slot="${id}"] .afar-mark`) as HTMLElement | null
      return m ? m.hidden : true
    }, asleepPane), true, 'a refused photo leaves no mark')

    // ---- 6. the audit: who, which tab, how many bytes; never the image anywhere ----
    console.log('step 6')
    const dev = toHex(device.result!.deviceId)
    const read = () => readFileSync(join(home, 'remote', 'audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { act: string; device?: string; target?: string; result: string })
    let lines = read()
    await untilSync(() => { lines = read(); return lines.some((l) => l.act === 'peek.browser.shot' && l.result === 'refused:not-shown') || undefined }, 10_000, 'the refusal in the audit')
    const oks = lines.filter((l) => l.act === 'peek.browser.shot' && l.result.startsWith('ok:'))
    // Equal lines within a minute become one line and a count (extensions/remote/daemon/audit.ts): at least the first is here.
    assert.ok(oks.length >= 1 && oks.every((l) => l.device === dev && l.target === pane && /^ok:\d+$/.test(l.result)), JSON.stringify(oks))
    assert.ok(oks.some((l) => l.result === `ok:${one.bytes.length}`), 'the bytes of the first photo')
    assert.ok(lines.some((l) => l.act === 'peek.browser.shot' && l.result === 'refused:slow-down' && l.target === pane))
    // A run of the image's own bytes (past its header) in base64url, and the page's canary: nowhere on disk nor in the log.
    const tail = Buffer.from(one.bytes.subarray(600, 660)).toString('base64url')
    const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : [p] })
    for (const f of files(join(home, 'remote'))) {
      const t = readFileSync(f)
      assert.equal(t.includes(Buffer.from(tail)) || t.includes(Buffer.from(one.bytes.subarray(600, 660))) || t.includes(Buffer.from(CANARY)), false, f)
    }
    assert.equal(logs.join('\n').includes(tail) || logs.join('\n').includes(CANARY), false, 'nothing of the image in the log')
    assert.equal(relay.allBytes().includes(Buffer.from(one.bytes.subarray(600, 660))), false, 'the image crossed the relay sealed only')

    // ---- 7. the app closed: no-app ----
    console.log('step 7')
    await killElectron(app, root)
    app = undefined
    await new Promise((r) => setTimeout(r, 2_050))
    const t0 = Date.now()
    assert.deepEqual(await call(OP['peek.browser.shot'], { deskId: first, paneId: pane }), { status: RES_STATUS.noApp, body: { error: 'no-app' } })
    assert.ok(Date.now() - t0 < 6_000, `no-app within the claim's wait (${Date.now() - t0} ms)`)
  } finally {
    s?.leg.close()
    if (app) await killElectron(app, root).catch(() => {})
    try { await ext(cli, 'remote.off') } catch { /* already off */ }
    pairer.close()
    cli.close()
    extHost.dispose()
    await daemon.close()
    await door.mcp.close().catch(() => {})
    await relay.close()
    await new Promise<void>((r) => server.close(() => r()))
    await removeHome(home)
  }
})
