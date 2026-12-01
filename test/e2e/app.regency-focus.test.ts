// E2E of the keyboard when the Regency is entered with no channel in the centre (no LLM): a tetherd in this process on a private
// home and pipe, with the real channels (none is made) and one fake `claude` agent (test/fixtures/channels/agent.cjs); the real
// app on the same pipe, hidden window. Nothing touches the person's tether.
//   1. entered by keys (the palette), the pane itself has the keyboard and shows the app's focus ring; by the mouse, it has the
//      keyboard and shows no ring, and the first key that goes in shows where it went;
//   2. "Sistema" opened with the keyboard on the pane itself takes the keyboard to its open section;
//   3. the same entry on the TV: the pane, then the first arrow goes to the first line on screen.
// Run alone: node --test --test-force-exit test/e2e/app.regency-focus.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import type { RegencyLayout } from '../../extensions/regency/renderer/layout-rules.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { confirmComputerOff, turnComputerOff } from './computer-off.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  switchDesk(id: string): void
  palette(): { open: boolean; shown: string[] }
  ext: {
    regency: {
      layout(): RegencyLayout | undefined
      system(): { column: string; section: string } | undefined
      openSystem(section?: string | false): void
      tiers(): { tier: string } | undefined
    }
  }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-general-1/regency-fix/shots'
const DESK = 'regency.main'
const PANE = 'regency:main'

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  // computer is off: while on, the app registers a real global Windows shortcut (Ctrl+Alt+Esc) on the person's machine.
  turnComputerOff(home)
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await confirmComputerOff(home)
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1500, 900) })
  await page.waitForFunction(() => typeof window.__tether.ext?.regency?.tiers === 'function')
  return { app, page }
}

test('regency focus: the keyboard of an entry with no channel, its ring, "Sistema" and the TV', { timeout: 280_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } })) // both are off until the settings turn them on
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      env.OPEN_STREAM = '0'
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  contribution.channels = () => []
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
    log: m => logs.push(m),
  })
  const doorApi = door.apiFor('channels', own)
  own.add(doorApi.delivery.enable())
  const api: ChannelsApi = { slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery, events: doorApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(doorApi, Promise.resolve(ch))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const ana = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'ana', desk: 'desk-1' })).slotId
    await waitUntil(() => doorApi.slots.get(ana)?.status === 'running', 30_000, 'ana running')
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), ana)
    const until = async (what: string, fn: () => Promise<unknown>, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      while (Date.now() < end) { if (await fn()) return; await page.waitForTimeout(100) }
      throw new Error(`timeout: ${what}: ${JSON.stringify(await keyboard())}`)
    }
    /** Where the keyboard is, the ring of what has it, and the first line on screen. */
    const keyboard = () => page.evaluate(() => {
      const g = globalThis as any
      const a = g.document.activeElement
      const rg = g.document.querySelector('.rg')
      // The pane's ring is a layer over its columns (its own outline would be under them): it counts whole, over the pane.
      const st = g.getComputedStyle(a, a === rg ? '::after' : undefined)
      const whole = a !== rg || (st.content !== 'none' && st.position === 'absolute' && parseFloat(st.width) === rg.clientWidth && parseFloat(st.height) === rg.clientHeight)
      const first = [...(rg?.querySelectorAll('[data-target]') ?? [])].find((e: any) => e.getClientRects().length > 0) as any
      return {
        what: `${a.tagName}.${String(a.className).slice(0, 30)}`, pane: a === rg, ring: whole && st.outlineStyle !== 'none' && parseFloat(st.outlineWidth) > 0,
        line: a.dataset?.target as string | undefined, first: first?.dataset.target as string | undefined,
        system: a.closest('.rg-sys') !== null, section: a.dataset?.section as string | undefined,
      }
    })
    const onRegency = async (): Promise<void> => {
      await page.waitForFunction(d => window.__tether.activeDesk() === d, DESK)
      await page.waitForFunction(p => window.__tether.panelIds().includes(p), PANE)
      await until('the keyboard is on the pane itself', async () => (await keyboard()).pane)
      assert.equal((await page.evaluate(() => window.__tether.ext.regency.layout()))?.channelId, undefined, 'no channel in the centre')
    }
    const leave = async (): Promise<void> => {
      await page.evaluate(() => window.__tether.switchDesk('desk-1'))
      await page.waitForFunction(() => window.__tether.activeDesk() === 'desk-1')
      await page.locator('.xterm-helper-textarea').first().focus()
      await until('the keyboard is in the terminal', async () => (await keyboard()).what.startsWith('TEXTAREA'))
    }
    const enterByKeys = async (): Promise<void> => {
      await page.keyboard.press('Control+Shift+P')
      await page.waitForFunction(() => window.__tether.palette().open)
      await page.keyboard.type('Abrir ou fechar a Regência')
      await page.waitForFunction(c => window.__tether.palette().shown[0] === c, `desk.system.${DESK}`)
      await page.keyboard.press('Enter')
      await onRegency()
    }
    const enterByMouse = async (): Promise<void> => {
      await page.click(`#desk-switch .seg.sys[data-system="${DESK}"]`)
      await onRegency()
    }

    // ---- 1. the ring: by keys it shows, by the mouse it does not ----
    console.log('step 1: the ring')
    await leave()
    await enterByKeys()
    assert.equal((await keyboard()).ring, true, `entered by keys, the pane shows the ring: ${JSON.stringify(await keyboard())}`)
    await page.screenshot({ path: join(SHOTS, 'foco-no-painel.png') })
    await leave()
    await enterByMouse()
    assert.equal((await keyboard()).ring, false, `entered by the mouse, no ring: ${JSON.stringify(await keyboard())}`)
    await page.screenshot({ path: join(SHOTS, 'foco-no-painel-mouse.png') })
    await page.keyboard.press('ArrowDown')
    const arrow = await keyboard()
    assert.ok(arrow.line !== undefined && arrow.line === arrow.first && arrow.ring, `the first arrow shows the line it went to: ${JSON.stringify(arrow)}`)

    // ---- 2. "Sistema" opened with the keyboard on the pane itself ----
    console.log('step 2: "Sistema"')
    await leave()
    await enterByMouse()
    await page.evaluate(() => window.__tether.ext.regency.openSystem('ronda'))
    await until('"Sistema" is open', async () => (await page.evaluate(() => window.__tether.ext.regency.system()))?.column === 'system')
    const sys = await keyboard()
    assert.ok(sys.system && sys.section === 'ronda', `the keyboard is on its open section: ${JSON.stringify(sys)}`)
    await page.evaluate(() => window.__tether.ext.regency.openSystem(false))
    await until('the tree is back', async () => (await page.evaluate(() => window.__tether.ext.regency.system()))?.column === 'tether')

    // ---- 3. the TV ----
    console.log('step 3: the TV')
    await leave()
    // A hidden window may be clamped to the screen: the zoom then halves the device pixels per CSS px (the layout is the same).
    for (const zoom of [1, 0.5]) {
      await app.evaluate(({ BrowserWindow }, z) => {
        const win = BrowserWindow.getAllWindows()[0]!
        win.webContents.setZoomFactor(z)
        win.setContentSize(Math.round(2700 * z), Math.round(1300 * z))
      }, zoom)
      const wide = await page.waitForFunction(() => (globalThis as unknown as { innerWidth: number }).innerWidth >= 2690, undefined, { timeout: 2_000 }).then(() => true, () => false)
      if (wide) break
    }
    await enterByKeys()
    await until('the TV', async () => (await page.evaluate(() => window.__tether.ext.regency.tiers()))?.tier === 'wide')
    const tv = await keyboard()
    assert.ok(tv.pane && tv.ring, `on the TV the pane has the keyboard and its ring: ${JSON.stringify(tv)}`)
    await page.screenshot({ path: join(SHOTS, 'foco-no-painel-tv.png') })
    await page.keyboard.press('ArrowDown')
    const tvArrow = await keyboard()
    assert.ok(tvArrow.line !== undefined && tvArrow.line === tvArrow.first && tvArrow.ring, `the first arrow goes to the first line on screen: ${JSON.stringify(tvArrow)}`)
  } finally {
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(() => {})
    ch.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
  }
})
