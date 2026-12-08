// E2E of the desk's owner on its pill: only the agent's emblem, the desk's state on its corner, the identity card on hover
// and on keyboard focus, and the click that goes to the owner. A tetherd in this process on a private home and pipe, the
// real app, hidden window. No LLM: the agent is a fake that prints only after it is typed into (soul's busy heuristic).
// With TETHER_OWNER_PRINTS set to a folder, the capsule and the card go there.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

declare const window: {
  __tether: { activeDesk(): string; currentPane(): string | undefined; switchDesk(id: string): void; openSlot(id: string): Promise<void> }
  tether: { request(r: unknown): Promise<unknown> }
  innerWidth: number
}

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const T = new Date(2026, 10, 21, 14, 2).toISOString()
const AGENT = ["process.stdout.write('READY\\r\\n')", "process.stdin.once('data', () => setInterval(() => process.stdout.write('.'), 150))", 'setInterval(() => {}, 1000)'].join('\n')

const seg = (page: Page, desk: string) => page.locator(`#desk-switch .seg[data-desk="${desk}"]`)

test('desk owner: the emblem alone, the state badge, the card on hover and focus, the click', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const pipe = uniquePipe(home)
  writeFileSync(join(home, 'agent.cjs'), AGENT)
  const fake: AgentAdapter = {
    name: 'soul',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      return { command: process.execPath, args: [join(home, 'agent.cjs')], cwd: input.resume?.cwd ?? input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const door = new DoorHost({ log: () => {} })
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 500, minAgentAgeMs: 0, adapters: { soul: fake }, door, log: () => {} })
  const api = door.apiFor('for-agents', new DisposableStore())
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1' })
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1600, 900) })
    await page.waitForFunction(() => window.innerWidth >= 1500)

    const owner = (await api.slots.create({ kind: 'soul', cwd: home, name: 'tether-god', start: false })).slotId
    await page.evaluate(id => window.__tether.openSlot(id), owner)
    await page.keyboard.press('Control+Shift+N')
    await page.waitForFunction(() => window.__tether.activeDesk() === 'desk-2')
    await api.objects.set('desk', 'desk-2', 'owner', { owner, since: T, givenBy: 'user' })
    await api.objects.set('desk', 'desk-1', 'owner', { owner, since: T, givenBy: 'user' })
    const emblem = seg(page, 'desk-1').locator('.desk-seal.agent')
    await emblem.waitFor()

    // The emblem alone: no name on the pill; the letter until the agent wears an emblem, then the emblem with its colour.
    assert.equal(await seg(page, 'desk-1').locator('.desk-seal .nm').count(), 0, 'no name on the pill')
    assert.equal(await emblem.locator('.aid-letter').innerText(), 'T')
    await page.evaluate(slotId => window.tether.request({ t: 'set-slot-identity', slotId, emblem: 'b-deploy' }), owner)
    await emblem.locator('.aid-emblem svg').waitFor()
    assert.ok((await emblem.boundingBox())!.width <= 16.5, 'the emblem takes 16px')

    // (1) the state badge on the corner, in place of the separate dot.
    await emblem.locator('.aid-seal[data-state="idle"]').waitFor()
    await page.evaluate(id => window.__tether.openSlot(id), owner)
    await page.waitForFunction(id => window.__tether.currentPane() === id, owner)
    await page.locator('.xterm-helper-textarea:visible, .xterm-helper-textarea').first().focus()
    await page.waitForTimeout(1500)
    await page.keyboard.press('Enter')
    await emblem.locator('.aid-seal[data-state="busy"]').waitFor()
    assert.equal(await seg(page, 'desk-1').locator('.busy-dot').count(), 0, 'one state mark only')

    // (2) the card on hover, gone on leave; and on keyboard focus.
    const card = page.locator('#owner-card')
    assert.equal(await card.count(), 0, 'no card at rest')
    await emblem.hover()
    await card.waitFor()
    const text = await card.innerText()
    for (const part of ['tether-god', 'Deploy', 'dono da mesa', 'Clique para ir para tether-god']) assert.ok(text.includes(part), `the card says "${part}": ${text}`)
    assert.equal(await card.locator('.arow-seal[data-seal="state"]').count(), 1, 'with the agent\'s state')
    if (process.env.TETHER_OWNER_PRINTS) {
      mkdirSync(process.env.TETHER_OWNER_PRINTS, { recursive: true })
      await page.screenshot({ path: join(process.env.TETHER_OWNER_PRINTS, 'card.png'), clip: { x: 0, y: 0, width: 1500, height: 260 } })
    }
    await page.mouse.move(5, 500)
    await card.waitFor({ state: 'detached' })
    await emblem.focus()
    await card.waitFor()
    await page.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })

    // (3) the click goes to the owner, as the name pill did; so does Enter; the right click is still the desk's menu.
    await page.evaluate(() => window.__tether.switchDesk('desk-2'))
    await page.waitForFunction(() => window.__tether.activeDesk() === 'desk-2')
    await emblem.click()
    await page.waitForFunction(id => window.__tether.activeDesk() === 'desk-1' && window.__tether.currentPane() === id, owner)
    assert.equal(await card.count(), 0, 'the click closes the card')
    await page.evaluate(() => window.__tether.switchDesk('desk-2'))
    await page.waitForFunction(() => window.__tether.activeDesk() === 'desk-2')
    await emblem.focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(id => window.__tether.activeDesk() === 'desk-1' && window.__tether.currentPane() === id, owner)
    await emblem.click({ button: 'right' })
    await page.locator('#ctx-menu li').first().waitFor()
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
