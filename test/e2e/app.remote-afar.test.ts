// RR6, end to end: the mark "from afar" in the app (afar-rules.ts, the tab in panel.ts, the line of the Regency in
// extensions/regency/renderer/columns.ts), read from `SlotState.afar`, seen running. The mould of app.remote-shot: a tetherd
// of the bench in this process (home under TETHER_BENCH_DIR, never the person's) with its daemon extensions (remote and its
// REAL portal, regency), a fake relay, a test device of the protocol with a presence credential of a software authenticator,
// and the real app (hidden window) on the same pipe, with a REAL shell in a terminal tab. Played in order:
//   0. nobody afar: no mark on the tab, none on the Regency's line;
//   1. the device opens the peek: the tab wears "vista de longe" (its accessible name) and the line the chip;
//   2. the device types: the line's chip says "digitando de longe"; the tab shows only the icon in the attention colour (its
//      accessible name says it) and the tab's name keeps its width; the pane's size is not touched (the shell itself says so);
//   3. ~10 s after the last key both go back to "vista de longe";
//   4. the device closes the peek: both marks are gone.
// The tab and the line are shot to REMOTE_SHOTS_DIR (rr6-app-marca-*.png).
// Run: TETHER_BENCH_DIR=C:/atrium/.tmp/.tmp env -u TETHER_USER_DIR node --test --test-force-exit --test-concurrency=1 --test-timeout=180000 test/e2e/app.remote-afar.test.ts   (after `npm run app:build`)
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { setPortalCredential } from '../../src/daemon/handshake.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { OP_CODES, RES_STATUS, type Bytes } from '../../src/remote/index.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { actId, ORIGIN, present, registerAndUnlock } from '../unit/remoted.authenticator.ts'
import { benchHome, FakeRelay, TestDevice, until as untilSync, type DeviceSession } from '../unit/remoted.helpers.ts'
import { terminals } from '../unit/remoted.peek-bench.ts'
import { AFAR_TYPING_MS } from '../../app/renderer/afar-rules.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  activeDesk(): string
  switchDesk(id: string): void
  panelIds(): string[]
  runCommand(id: string): void
  desks(): { id: string; name: string }[]
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const OP = OP_CODES
const OFF = ['web-bridge', 'browser']
const REGENCY_DESK = 'regency.main'
const shots = resolve(process.env.REMOTE_SHOTS_DIR ?? join(root, 'test', 'e2e', 'artifacts'))

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>): Promise<Record<string, any>> =>
  (await c.request({ t: 'ext-request', ext: 'remote', name, ...(args ? { args } : {}) })).result as Record<string, any>
/** A command that makes the shell print the size its terminal has now, as `<tag>=<cols>x<rows>`. */
const sizeCmd = (tag: string): string => `Write-Output ('${tag}=' + $Host.UI.RawUI.WindowSize.Width + 'x' + $Host.UI.RawUI.WindowSize.Height)\r`

test('remote afar: the tab and the Regency say a pane is seen and typed into from afar, and stop saying it', { timeout: 600_000, skip: process.platform !== 'win32' && "the bench shell and its size command are PowerShell's" }, async () => {
  assert.ok(existsSync(mainPath), 'npm run app:build first')
  const home = benchHome('tether-remote-afar-')
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } })) // both are off until the settings turn them on (the daemon half below takes `enabled` too)
  const pipe = uniquePipe(home)
  const logs: string[] = []
  for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]
  Object.assign(process.env, { TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200' })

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
  let slotId = ''
  try {
    assert.deepEqual(await ext(pairer, 'remote.on', { relayUrl: relay.url, webUrl: `${ORIGIN}/` }), { on: true })
    await untilSync(() => relay.linkUp || undefined, 20_000, 'the house at the relay')

    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1' })
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    app.context().on('dialog', () => {})
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', (e) => console.error(`renderer error: ${e.stack}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1440, 900) })
    // The terminal tab, born while the app looks (the app puts a new slot's tab on the desk in view).
    const work = join(home, 'obra')
    mkdirSync(work, { recursive: true })
    const deskName = (await page.evaluate(() => window.__tether.desks()))[0]!.name
    slotId = (await cli.request({ t: 'create', kind: 'shell', cwd: work, name: 'obra', start: true, desk: deskName })).slot!.slotId
    await page.waitForFunction((id) => window.__tether.panelIds().includes(id), slotId, { timeout: 30_000 })
    const shellDesk = await page.evaluate(() => window.__tether.activeDesk())
    mkdirSync(shots, { recursive: true })

    const until = async (what: string, fn: () => Promise<unknown>, ms = 20_000): Promise<void> => {
      const end = Date.now() + ms
      let last: unknown
      while (Date.now() < end) { try { if (await fn()) return } catch (e) { last = e } await page.waitForTimeout(150) }
      throw new Error(`timeout: ${what}${last ? ` (${(last as Error).message})` : ''}\n${logs.slice(-20).join('\n')}`)
    }
    const frames = (): Promise<void> => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
    const toShell = async (): Promise<void> => {
      if ((await page.evaluate(() => window.__tether.activeDesk())) !== shellDesk) await page.evaluate((d) => window.__tether.switchDesk(d), shellDesk)
      await page.waitForFunction((d) => window.__tether.activeDesk() === d, shellDesk)
      await page.waitForSelector(`.tether-tab[data-slot="${slotId}"]`)
      await frames()
    }
    const toRegency = async (): Promise<void> => {
      if ((await page.evaluate(() => window.__tether.activeDesk())) !== REGENCY_DESK) await page.evaluate((d) => window.__tether.runCommand(`desk.system.${d}`), REGENCY_DESK)
      await page.waitForFunction((d) => window.__tether.activeDesk() === d, REGENCY_DESK)
      await page.waitForSelector('.rg .rg-pane')
      await frames()
    }

    // The tab's mark, read as it stands (the tab is on screen: the shell desk is in view).
    type Mark = { hidden: boolean; kind: string; text: string; label: string; nameW: number; markBox: { x: number; y: number; w: number; h: number }; tabBox: { x: number; y: number; w: number; h: number } } | null
    const tabMark = async (): Promise<Mark> => page.evaluate((id) => {
      const tab = document.querySelector(`.tether-tab[data-slot="${id}"]`) as HTMLElement | null
      const m = tab?.querySelector('.afar-mark') as HTMLElement | null
      if (!tab || !m) return null
      const b = m.getBoundingClientRect(), t = tab.getBoundingClientRect()
      return {
        hidden: m.hidden, kind: m.dataset.kind ?? '', text: m.textContent ?? '', label: m.getAttribute('aria-label') ?? '',
        nameW: (tab.querySelector('.text') as HTMLElement).getBoundingClientRect().width,
        markBox: { x: b.x, y: b.y, w: b.width, h: b.height }, tabBox: { x: t.x, y: t.y, w: t.width, h: t.height },
      }
    }, slotId)
    /** The Regency's chip(s) on the pane's lines: the line says its own slot only when it is the one of this pane. */
    const chips = async (): Promise<{ kind: string; text: string; label: string }[]> => page.evaluate(() =>
      [...document.querySelectorAll('.rg .rg-afar')].map((c) => ({ kind: c.classList.contains('typing') ? 'typing' : 'watched', text: c.textContent ?? '', label: c.getAttribute('aria-label') ?? '' })))
    const markIs = async (want: 'watched' | 'typing' | 'none'): Promise<boolean> => {
      const m = await tabMark()
      if (want === 'none') return !m || m.hidden
      if (!m || m.hidden) return false
      // Icon only on the tab (the name stays readable): the words are the accessible name; the line of the Regency spells them out.
      if (want === 'typing') return m.kind === 'typing' && m.text === '' && /^Digitando de longe/.test(m.label)
      return m.kind === 'watched' && /vista de longe/.test(m.label) && m.text === ''
    }
    const chipIs = async (want: 'watched' | 'typing' | 'none'): Promise<boolean> => {
      const c = await chips()
      if (want === 'none') return c.length === 0
      return c.length === 1 && c[0]!.kind === want && c[0]!.text === (want === 'typing' ? 'digitando de longe' : 'vista de longe') && /de longe/.test(c[0]!.label)
    }
    const shoot = (name: string): Promise<Buffer> => page.screenshot({ path: join(shots, `rr6-app-marca-${name}.png`) })

    // ---- 0. nobody afar ----
    console.log('step 0')
    await toShell()
    assert.ok(await markIs('none'), JSON.stringify(await tabMark()))
    await shoot('aba-sem-marca')
    await toRegency()
    assert.ok(await chipIs('none'), JSON.stringify(await chips()))
    await shoot('regencia-sem-marca')

    // ---- pairing and the credential ----
    console.log('pairing')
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
    const term = terminals(s)
    const call = (op: number, body: Record<string, unknown>, id: Bytes = actId()) => s!.request(op, body, { actId: id })

    // ---- 1. the peek opens: "vista de longe" on the tab and on the line ----
    console.log('step 1')
    const open = await call(OP['peek.terminal.open'], { slotId }, actId())
    assert.equal(open.status, RES_STATUS.ok, JSON.stringify(open.body))
    const { cols, rows } = open.body as { cols: number; rows: number }
    const t = term(open.body.stream as number)
    await until('the line says "vista de longe"', () => chipIs('watched'))
    await shoot('regencia-vista')
    await toShell()
    await until('the tab says "vista de longe"', () => markIs('watched'))
    const watched = (await tabMark())!
    assert.ok(watched.markBox.w > 0 && watched.markBox.h > 0, 'the mark takes room')
    assert.ok(watched.markBox.x >= watched.tabBox.x - 1 && watched.markBox.x + watched.markBox.w <= watched.tabBox.x + watched.tabBox.w + 1, `the mark stays inside the tab: ${JSON.stringify(watched)}`)
    await shoot('aba-vista')

    // ---- 2. the device types: "digitando de longe"; the size is not touched ----
    console.log('step 2')
    assert.equal((await present(s, auth, 'elevate')).status, RES_STATUS.ok)
    const typedAt = Date.now()
    assert.equal((await call(OP['peek.terminal.input'], { stream: t.stream, seq: 1, data: sizeCmd('rr') })).status, RES_STATUS.ok)
    await until('the tab says "digitando de longe"', () => markIs('typing'), 8_000)
    const typing = (await tabMark())!
    assert.ok(typing.markBox.x + typing.markBox.w <= typing.tabBox.x + typing.tabBox.w + 1, `the typing mark stays inside the tab: ${JSON.stringify(typing)}`)
    assert.ok(typing.nameW >= watched.nameW - 1, `"typing" does not squeeze the tab's name: ${typing.nameW} px against ${watched.nameW} px when watched`)
    assert.ok(typing.markBox.w <= 20, `the typing mark is an icon, not a phrase: ${typing.markBox.w} px`)
    await shoot('aba-digitando')
    await toRegency()
    await until('the line says "digitando de longe"', () => chipIs('typing'), 8_000)
    await shoot('regencia-digitando')
    await until('the shell answered with its size', async () => /rr=\d+x\d+/.test(t.text), 30_000)
    assert.ok(t.text.includes(`rr=${cols}x${rows}`), `the pane keeps the size the app gave it (${cols}x${rows}): ${t.text.slice(-200)}`)
    assert.deepEqual([t.cols, t.rows], [cols, rows])

    // ---- 3. ~10 s after the last key: back to "vista de longe" ----
    console.log('step 3')
    const left = typedAt + AFAR_TYPING_MS - Date.now()
    if (left > 0) await page.waitForTimeout(left + 1_500)
    await until('the line is back to "vista de longe"', () => chipIs('watched'), 8_000)
    await shoot('regencia-volta')
    await toShell()
    await until('the tab is back to "vista de longe"', () => markIs('watched'), 8_000)
    await shoot('aba-volta')

    // ---- 4. the device closes the peek: the marks go ----
    console.log('step 4')
    assert.deepEqual(await call(OP['peek.terminal.close'], { stream: t.stream }), { status: RES_STATUS.ok, body: {} })
    await until('the tab has no mark', () => markIs('none'))
    await shoot('aba-fim')
    await toRegency()
    await until('the line has no chip', () => chipIs('none'))
    await shoot('regencia-fim')
  } finally {
    s?.leg.close()
    if (app) await killElectron(app, root).catch(() => {})
    try { await ext(cli, 'remote.off') } catch { /* already off */ }
    try {
      const slots = (await cli.request({ t: 'list' })).slots ?? []
      await Promise.all(slots.filter((x) => x.pid).map((x) => cli.request({ t: 'stop', slotId: x.slotId }).catch(() => undefined)))
      for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((r) => setTimeout(r, 250)))
        if (((await cli.request({ t: 'list' }).catch(() => ({ slots: [] }))).slots ?? []).every((x) => !x.pid)) break
    } catch { /* tetherd gone */ }
    pairer.close()
    cli.close()
    extHost.dispose()
    await daemon.close()
    await door.mcp.close().catch(() => {})
    await relay.close()
    await removeHome(home)
  }
})

// RR7: the record of a background process read from afar (`ProcState.afar`, derived from a `remote` connection's
// proc-attach) lights "visto de longe" on the process' row in the pad "Processos" and puts it out on proc-detach. A tetherd
// of the bench with an in-process host, no relay and no device: the `remote` connection is opened on the pipe with the
// portal credential, as tetherd's own unit test does. Needs the app built with TETHER_TEST_EXTENSIONS=1 (the pad's hooks).
test('remote afar: a process row in the board says its record is read from afar, and stops saying it', { timeout: 300_000 }, async () => {
  assert.ok(existsSync(mainPath), 'npm run app:build first')
  const home = benchHome('tether-remote-afar-proc-')
  const hostPipe = uniquePipe(home)
  const pipe = uniquePipe(home)
  const cred = randomBytes(32)
  for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') delete process.env[k]
  const host = new ProcHost({ home, pipe: hostPipe, store: hostStore })
  await host.listen()
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, connectProcHost: () => HostClient.open(hostPipe), procHostReconnectMs: 300 })
  setPortalCredential(home, cred)
  const cli = await DaemonClient.open(pipe, 'app', { home })
  let remote: DaemonClient | undefined
  let app: ElectronApplication | undefined
  try {
    await cli.request({ t: 'proc-start', name: 'web', recipe: { command: 'node', args: ['-e', 'setInterval(() => console.log("tick"), 200)'], cwd: home } })
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1' })
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    app.context().on('dialog', () => {})
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', (e) => console.error(`renderer error: ${e.stack}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1440, 900) })
    await page.evaluate(() => (window as unknown as { __tether: { runCommand(id: string): void } }).__tether.runCommand('processes.open'))
    const row = '#pads div[data-pad="processes.list"] .rpad-row[data-key="r:web"]'
    // The pad's groups (by agent) are folded by default: open them all to see the row.
    await page.evaluate(() => (window as unknown as { __tether: { processesPadExpand(): void } }).__tether.processesPadExpand())
    await page.waitForSelector(row)
    // The row's sub line (the mold's) leads with "visto de longe" while a device reads the record.
    const marks = (): Promise<{ text: string }[]> => page.evaluate((sel) =>
      [...document.querySelectorAll(`${sel} .rpad-sub`)].map((m) => m.textContent ?? '').filter((t) => t.startsWith('visto de longe')).map((text) => ({ text })), row)
    const until = async (what: string, fn: () => Promise<boolean>): Promise<void> => {
      const end = Date.now() + 20_000
      while (Date.now() < end) { if (await fn()) return; await page.waitForTimeout(150) }
      throw new Error(`timeout: ${what}`)
    }

    // nobody afar: no mark on the row
    assert.deepEqual(await marks(), [])
    // a device attaches to the process: the row's sub line leads with the mark
    remote = await DaemonClient.open(pipe, 'remote', { home, cred: cred.toString('hex') })
    await remote.request({ t: 'proc-attach', name: 'web' })
    await until('the row says "visto de longe"', async () => { const m = await marks(); return m.length === 1 })
    // it detaches: the mark goes
    await remote.request({ t: 'proc-detach', name: 'web' })
    await until('the row has no mark', async () => (await marks()).length === 0)
  } finally {
    remote?.close()
    if (app) await killElectron(app, root).catch(() => {})
    try { await cli.request({ t: 'proc-stop', name: 'web' }) } catch { /* already stopped */ }
    cli.close()
    setPortalCredential(home, undefined)
    await daemon.close()
    await host.close()
    await removeHome(home)
  }
})
