// E2E of the core's `slots.sleep` with the app open: the daemon puts a pane back to sleep on its own (as the broadcast's waves do,
// with no request of the app) and the layout follows the slot's intent (app/renderer/slot-want.ts). A tetherd in this process on a
// private home and pipe with a fake `soul` adapter (an idle `.cjs`), the real app on the same pipe, hidden window. No LLM.
//   1. a slot with a pane in desk-1, running; `slots.sleep(id, 'asleep')`: the pane is hibernated in the layout (asleepPanes);
//   2. `slots.start`: the pane wakes (out of asleepPanes);
//   3. `slots.sleep(id, 'suspended')`: the pane is suspended in the layout (suspendedPanes), not hibernated.
// The daemon here is closed in-process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DoorSlots } from '../../src/daemon/door/types.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Layout = { asleepPanes?: string[]; suspendedPanes?: string[] }
type Hooks = {
  panelIds(): string[]
  desks(): { id: string; name: string; panes: string[] }[]
  layout(): Layout
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('ELECTRON_') || k.toUpperCase().startsWith('CLAUDE') || k.startsWith('TETHER_')) continue
    env[k] = v
  }
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('door sleep: the layout follows the daemon putting a pane back to sleep', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const pipe = uniquePipe(home)
  writeFileSync(join(home, 'idle.cjs'), "process.stdout.write('READY\\r\\n'); setInterval(() => {}, 60000)")
  const fake: AgentAdapter = {
    name: 'soul',
    resumes: true,
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TETHER_')) env[k] = v
      delete env.NODE_TEST_CONTEXT
      return { command: process.execPath, args: [join(home, 'idle.cjs')], cwd: input.resume?.cwd ?? input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()
  const daemon = await startDaemon({ home, pipe, adapters: { soul: fake }, panelHost: false, memoryIntervalMs: 0, minAgentAgeMs: 0, readyFallbackMs: 60_000, door, log: m => logs.push(m) })
  const slots: DoorSlots = door.apiFor('probe', own).slots
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    const desk = (await page.evaluate(() => window.__tether.desks()))[0]!
    await waitUntil(() => door.desks.map()?.desks.some(d => d.id === desk.id) === true, 20_000, 'the desk map reached the daemon')

    // ---- 1. hibernated by the daemon ----
    console.log('step 1')
    const s = await slots.create({ kind: 'soul', cwd: home, desk: desk.id, start: true })
    const id = s.slotId
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), id)
    await waitUntil(() => slots.get(id)?.pid !== undefined, 30_000, 'the slot runs')
    await slots.sleep(id, 'asleep')
    await waitUntil(() => slots.get(id)?.pid === undefined, 30_000, 'the slot stopped')
    await page.waitForFunction(id => (window.__tether.layout().asleepPanes ?? []).includes(id), id)
    assert.equal((await page.evaluate(() => window.__tether.layout().suspendedPanes ?? [])).includes(id), false)

    // ---- 2. woken by the daemon ----
    console.log('step 2')
    await slots.start(id, 'new')
    await waitUntil(() => slots.get(id)?.pid !== undefined, 30_000, 'the slot runs again')
    await page.waitForFunction(id => !(window.__tether.layout().asleepPanes ?? []).includes(id), id)

    // ---- 3. suspended by the daemon ----
    console.log('step 3')
    await slots.sleep(id, 'suspended')
    await waitUntil(() => slots.get(id)?.pid === undefined, 30_000, 'the slot stopped again')
    await page.waitForFunction(id => (window.__tether.layout().suspendedPanes ?? []).includes(id), id)
    assert.equal((await page.evaluate(() => window.__tether.layout().asleepPanes ?? [])).includes(id), false, 'suspended, not hibernated')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    own.dispose()
    await daemon.close()
    await removeHome(home)
  }
})
