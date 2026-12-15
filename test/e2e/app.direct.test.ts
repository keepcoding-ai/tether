// The Direto's face in the app (tether de bolso, the PC face): a PRIVATE tetherd in this process (own home and pipe, the
// extensions on as the app has them), a fake `claude` (test/fixtures/for-agents/direct-claude.cjs, no LLM) whose transcript is a
// fixture file, and the real app on the same pipe in a hidden window. The pane's header pin flips the agent's pane to its Direto,
// which is the channel's own view (one chat: the person on the right, the agent on the left): the transcript's messages show as
// speeches, a message sent from the box reaches the agent (typed by the Claude conductor) and comes back on the feed, building
// only its own row, and a question card the fake raises is answered from the face. The pin flips back to the terminal,
// and the Direto is closed in the daemon (no reader left). Counts, not times.
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/app.direct.test.ts
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { encodeProjectDir } from '../../src/agents/claude-like.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { benchHome } from '../unit/remoted.helpers.ts'
import { killElectron } from './electron.ts'

interface Probe { slot: string; loaded: boolean; degraded: boolean; rows: number; built: number; card: string; note: string | undefined; draft: string; error: string }
interface DirectHook { engines: string[]; faces: Probe[]; listening: boolean; stats: { rowsBuilt: number; pagesRead: number; opens: number; closes: number } }
declare const window: { __tether: { openSlot(id: string): Promise<void>; direct(): DirectHook }; innerWidth: number }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const FAKE = resolve(import.meta.dirname, '../fixtures/for-agents/direct-claude.cjs')
const FIXTURE = resolve(import.meta.dirname, '../fixtures/direct-log/claude.jsonl')
const SESSION = '0d1ec7a0-0000-4000-8000-000000000002'
const OFF = ['web-bridge', 'browser']

async function until<T>(f: () => T | Promise<T>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_') && !k.startsWith('DIRECTFAKE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', (e) => console.error(`renderer error: ${e.stack}`))
  page.on('console', (m) => { if (m.type() === 'error') console.log('renderer console:', m.text()) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('the Direto face: flip the agent pane, read, send, answer a card, flip back', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'ignore', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')

  const home = benchHome('tether-app-direct-')
  const pipe = uniquePipe(home)
  const hostPipe = uniquePipe(home)
  const procHome = join(home, 'procd')
  const shim = join(home, 'shim')
  const cfg = join(home, 'claude-cfg')
  const work = join(home, 'obra')
  const transcript = join(cfg, 'projects', encodeProjectDir(work), `${SESSION}.jsonl`)
  const logs: string[] = []
  const saved: Record<string, string | undefined> = {}
  let daemon: Daemon | undefined
  let extHost: DaemonExtensionHost | undefined
  let procHost: ProcHost | undefined
  let door: DoorHost | undefined
  let cli: DaemonClient | undefined
  let app: ElectronApplication | undefined
  try {
    for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') { saved[k] = process.env[k]; delete process.env[k] }
    mkdirSync(shim, { recursive: true })
    mkdirSync(work, { recursive: true })
    mkdirSync(join(cfg, 'projects', encodeProjectDir(work)), { recursive: true })
    copyFileSync(FIXTURE, transcript)
    if (process.platform === 'win32') writeFileSync(join(shim, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${FAKE}" %*\r\n`)
    else writeFileSync(join(shim, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 })
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
    saved[pathKey] = process.env[pathKey]
    process.env[pathKey] = `${shim}${process.platform === 'win32' ? ';' : ':'}${process.env[pathKey] ?? ''}`
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: cfg, DIRECTFAKE_TRANSCRIPT: transcript, DIRECTFAKE_SESSION: SESSION })
    mkdirSync(procHome, { recursive: true })
    procHost = new ProcHost({ home: procHome, pipe: hostPipe, store: hostStore })
    await procHost.listen()
    door = new DoorHost({ log: (m) => logs.push(m) })
    extHost = new DaemonExtensionHost({ home, log: (m) => logs.push(m), door, disabled: OFF })
    extHost.activate()
    daemon = await startDaemon({
      home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m), panelHost: false,
      transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot, connectProcHost: () => HostClient.open(hostPipe, 5_000, { home: procHome }),
    })
    extHost.emitStarted()
    cli = await DaemonClient.open(pipe, 'cli', { home })
    const c = cli
    const slotId = (await c.request({ t: 'create', kind: 'claude', cwd: work, name: 'direto', start: true })).slot!.slotId
    await until(async () => {
      const s = ((await c.request({ t: 'list' })).slots ?? []).find((x) => x.slotId === slotId)
      return s?.status === 'running' && s.binding?.sessionId === SESSION
    }, 45_000, `the fake claude running with its session\n${logs.slice(-30).join('\n')}`)

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1400, 900) })
    await page.waitForFunction(() => window.innerWidth >= 1300)
    await page.evaluate((id) => window.__tether.openSlot(id), slotId)
    const tab = page.locator(`.tether-tab[data-slot="${slotId}"]`)
    await tab.waitFor()
    await tab.click()
    const hook = (): Promise<DirectHook> => page.evaluate(() => window.__tether.direct())
    assert.ok((await hook()).engines.includes('claude'))
    assert.equal((await hook()).listening, false, 'no face, no feed listener')

    // ---- the pin of the pane's header flips it to the Direto ----
    const pin = page.locator('.tab-actions button[data-id^="for-agents.direct"]').first()
    await pin.waitFor({ state: 'visible' })
    await pin.click()
    const face = page.locator(`.panel-face .fa-direct[data-slot="${slotId}"]`)
    await face.waitFor({ state: 'visible' })
    const probe = async (): Promise<Probe | undefined> => (await hook()).faces.find((f) => f.slot === slotId)
    await until(async () => (await probe())?.loaded, 20_000, 'the first page read')
    const first = (await probe())!
    assert.equal(first.degraded, false)
    assert.ok(first.rows > 0, `rows drawn: ${first.rows}`)
    assert.ok((await hook()).listening, 'the feed is heard while the face shows')
    // A message of the fixture transcript is on screen as a speech of the channel's view, with nothing of a channel's members.
    assert.ok(await face.locator('.ch-msg').count() > 0, 'speeches drawn')
    assert.equal(await face.locator('.ch-count, .ch-pollbtn, .ch-rx').count(), 0, 'no members, poll or reactions')
    // Nor the members' box of a channel (its head, "Adicionar", the rows, the fold).
    assert.equal(await face.locator('.ch-members:visible, .ch-mhead:visible, .ch-mrow:visible, .ch-fold:visible').count(), 0, 'no members\' box')
    // The face has the keyboard; the terminal under it is hidden.
    await until(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.classList.contains('ch-field') === true), 10_000, 'the box has the keyboard')
    assert.equal(await page.locator(`.panel-body.faced .panel-term`).evaluate((e) => getComputedStyle(e).visibility), 'hidden')

    // ---- send: typed into the agent's box, back on the feed as the person's bubble ----
    const built = (await hook()).stats.rowsBuilt
    const box = face.locator('textarea.ch-field')
    await box.fill('olá pelo Direto')
    await box.press('Enter')
    // The person's speech, on the right.
    await face.locator('.ch-msg.ch-me', { hasText: 'olá pelo Direto' }).waitFor({ timeout: 20_000 })
    await until(async () => (await box.inputValue()) === '', 10_000, 'a sent text leaves the box')
    const afterSend = (await hook()).stats.rowsBuilt
    assert.ok(afterSend - built <= 2, `a sent message builds only its own rows, not the list: ${afterSend - built}`)

    // ---- a question card: raised by the fake, seen by detect, answered from the face ----
    let sawBusy = false
    await box.fill('pergunta: qual cor?')
    await box.press('Enter')
    // Right after a send the agent's box may still be taking it: `busy` keeps the text in the box with a note, and the person
    // sends again.
    await until(async () => {
      const p = await probe()
      if (p?.note !== 'busy') return p?.draft === ''
      assert.equal(p.draft, 'pergunta: qual cor?', 'busy keeps the text as a draft')
      sawBusy = true
      await new Promise((r) => setTimeout(r, 500))
      await box.press('Enter')
      return false
    }, 20_000, 'the question sent')
    const card = face.locator('.ch-pcard')
    await card.waitFor({ state: 'visible', timeout: 20_000 })
    assert.match(await card.innerText(), /Qual cor você prefere\?/)
    await card.locator('button.ch-pcard-opt', { hasText: 'Verde' }).click()
    await card.waitFor({ state: 'hidden', timeout: 20_000 })
    // The agent's speech, on the left, as markdown.
    const answer = face.locator('.ch-msg:not(.ch-me)', { hasText: 'Você escolheu Verde.' })
    await answer.waitFor({ timeout: 20_000 })
    assert.equal(await answer.locator('strong', { hasText: 'Verde' }).count(), 1, 'the agent text as markdown')

    // ---- back to the terminal: the face goes, the Direto closes in the daemon ----
    const stats = (await hook()).stats
    await page.locator('.tab-actions button[data-id^="for-agents.direct"]').first().click()
    await face.waitFor({ state: 'detached' })
    await until(async () => (await hook()).faces.length === 0 && !(await hook()).listening, 10_000, 'no face, no listener')
    assert.equal((await hook()).stats.closes, stats.closes + 1, 'the Direto closed once')
    assert.equal(await page.locator('.panel-body.faced').count(), 0)
    console.log(`direct face: busy seen ${sawBusy}, rows built ${stats.rowsBuilt}, pages read ${stats.pagesRead}, opens ${stats.opens}, closes ${stats.closes + 1}`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    try {
      const c = cli
      if (c) {
        const slots = (await c.request({ t: 'list' })).slots ?? []
        await Promise.all(slots.filter((x) => x.pid).map((x) => c.request({ t: 'stop', slotId: x.slotId }).catch(() => undefined)))
        for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((r) => setTimeout(r, 250)))
          if (((await c.request({ t: 'list' }).catch(() => ({ slots: [] }))).slots ?? []).every((x) => !x.pid)) break
      }
    } catch { /* tetherd gone */ }
    cli?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => {})
    await daemon?.close()
    await procHost?.close()
    for (const k of ['CLAUDE_CONFIG_DIR', 'DIRECTFAKE_TRANSCRIPT', 'DIRECTFAKE_SESSION']) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    await removeHome(home)
  }
})
