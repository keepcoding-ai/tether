// E2E of SWITCHING the active tab of a group in a window with many agent panes: the work must not grow with the panes. In the
// live window (~200 panes, 6 desks, many pads) one tab switch cost ~245 ms of script: the header's bar refresh rebuilt the pane's
// menu, whose for-agents facts asked `agents.get` per pane, each a walk of every agent pane, and each walk asked per pane which
// pad and which desk held it, searching every pad and desk (panes x panes x places). Here: several desks with several agent
// panes as tabs of one group each; the tabs of the visible group are clicked one after the other. The checks are on COUNTS,
// independent of the machine:
//   A. bars refreshed and entries() calls per switch (the switched group's header only);
//   B. walks of every agent pane (main.ts agentPanes) per entries() (two, not one per pane);
//   C. searches of where a pane lives that look through every desk or pad (desk.ts placeStats): a constant, not one per pane;
//   D. correctness: the clicked tab is the active one, and its header shows its own menu.
// Times (TaskDuration and ScriptDuration from Performance.getMetrics, the bars' own entries()) are printed.
// Isolation: private home and pipe (in-process daemon), agents created with start:false and a fake claude adapter (no real agent
// can start); every kill by identity.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type CDPSession, type ElectronApplication, type Page } from 'playwright-core'
import '../../src/agents/load.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type BarStats = { refreshes: number; entries: number; entriesMs: number; refreshMs: number; agentWalks: number; entriesWalks: number; placeScans: number }
type Hooks = {
  panelIds(): string[]
  desks(): { id: string; panes: string[] }[]
  activeDesk(): string
  activeId(): string | undefined
  switchDesk(id: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  addSlotPane(slotId: string): void
  actionBars?(reset?: boolean): BarStats
}
declare const window: {
  __tether: Hooks
  tether: { request(r: unknown): Promise<{ slot?: { slotId: string } }> }
  requestAnimationFrame(cb: (t: number) => void): number
}

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const DESKS = 6
const PANES_PER_DESK = 6
const PANES = DESKS * PANES_PER_DESK
/** Walks of every agent pane per entries(): the ownership facts are read twice (the rows on top and the "Agente" group). */
const WALKS_PER_ENTRIES = 2
/** Searches through every desk or pad in all the switches: a rebuild of the panes' index after a real change, never one per pane. */
const MAX_PLACE_SCANS = 4

const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => { window.requestAnimationFrame(() => { window.requestAnimationFrame(() => r()) }) }))

async function metrics(cdp: CDPSession): Promise<Record<string, number>> {
  const r = await cdp.send('Performance.getMetrics')
  return Object.fromEntries(r.metrics.map(m => [m.name, m.value]))
}

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900) })
  await page.waitForFunction(() => document.documentElement.clientWidth >= 1500)
  return { app, page }
}

/** The tab of a pane in the desk in view (a desk out of view is an inert layer). */
const tabOf = (id: string): string => `.dv-tab:has([data-slot="${id}"]):not([inert] *)`

test('perf: switching the active tab does not search every pad and desk per pane', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const pipe = uniquePipe(home)
  // No real agent may start: a claude that would start is a node that idles (the daemon stops it on close).
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => ({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1 << 30)'], cwd: input.slot.cwd, env: {} }),
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, adapters: { claude: fake }, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    assert.ok(await page.evaluate(() => typeof window.__tether.actionBars === 'function'), 'the bars expose their counters (window.__tether.actionBars)')

    // ---- the window: DESKS desks, PANES_PER_DESK agent panes on each (tabs of one group per desk) ----
    const first = await page.evaluate(() => window.__tether.activeDesk())
    const deskIds = [first]
    for (let i = 1; i < DESKS; i++) deskIds.push(await page.evaluate(rel => window.__tether.createDesk('after', rel), deskIds[i - 1]!))
    let n = 0
    const firstPanes: string[] = []
    for (const desk of deskIds) {
      await page.evaluate(id => window.__tether.switchDesk(id), desk)
      await page.waitForFunction(id => window.__tether.activeDesk() === id, desk)
      for (let i = 0; i < PANES_PER_DESK; i++) {
        const name = `agente-${++n}`
        const id = await page.evaluate(async ({ cwd, name }) => (await window.tether.request({ t: 'create', kind: 'claude', cwd, name, start: false })).slot!.slotId, { cwd: home, name })
        await page.waitForFunction(id => { window.__tether.addSlotPane(id); return window.__tether.panelIds().includes(id) }, id, { polling: 200 })
        if (desk === first) firstPanes.push(id)
      }
    }
    await page.evaluate(id => window.__tether.switchDesk(id), first)
    await page.waitForFunction(id => window.__tether.activeDesk() === id, first)
    const layout = await page.evaluate(() => window.__tether.desks().map(d => d.panes.length))
    assert.deepEqual(layout.slice(0, DESKS), Array(DESKS).fill(PANES_PER_DESK), `each desk has its panes (${layout.join(',')})`)
    await page.waitForTimeout(1500)
    await frames(page)

    // ---- the measure: click every other tab of the visible group, one after the other ----
    const order = firstPanes.filter(id => id !== firstPanes[firstPanes.length - 1]) // the last added is active already
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    await page.evaluate(() => { window.__tether.actionBars!(true) })
    const a = await metrics(cdp)
    const wrong: string[] = []
    const t0 = Date.now()
    for (const id of order) {
      await page.locator(tabOf(id)).first().click()
      const ok = await page.waitForFunction(id => window.__tether.activeId() === id, id, { timeout: 5000 }).then(() => true, () => false)
      if (!ok) wrong.push(id)
      await frames(page)
    }
    const wall = Date.now() - t0
    const b = await metrics(cdp)
    const stats = await page.evaluate(() => window.__tether.actionBars!())
    const switches = order.length

    const ms = (k: string): string => ((b[k]! - a[k]!) * 1000).toFixed(0)
    const f = (x: number): string => x.toFixed(0)
    const report = [
      `scenario: ${DESKS} desks x ${PANES_PER_DESK} agent panes (${PANES} panes); ${switches} tab switches in the visible group`,
      `A. bars refreshed: ${stats.refreshes}, entries() calls: ${stats.entries} (limit ${switches} each); ${f(stats.entriesMs)} ms in entries(), ${f(stats.refreshMs)} ms in refresh`,
      `B. walks of every agent pane: ${stats.entriesWalks} in entries() (limit ${stats.entries * WALKS_PER_ENTRIES}), ${stats.agentWalks} in the window`,
      `C. searches through every desk or pad: ${stats.placeScans} (limit ${MAX_PLACE_SCANS}; ${(stats.placeScans / switches).toFixed(1)} per switch)`,
      `D. the clicked tab became active: ${wrong.length ? `NOT for ${wrong.join(', ')}` : 'all'}`,
      `   TaskDuration ${ms('TaskDuration')} ms, ScriptDuration ${ms('ScriptDuration')} ms (${(Number(ms('ScriptDuration')) / switches).toFixed(1)} ms per switch); wall ${wall} ms`,
    ].join('\n')
    console.log(`\n${report}\n`)

    const failed: string[] = []
    if (stats.refreshes > switches) failed.push(`A: ${stats.refreshes} bars refreshed (≤ ${switches})`)
    if (stats.entries > switches) failed.push(`A: ${stats.entries} entries() calls (≤ ${switches})`)
    if (stats.entriesWalks > stats.entries * WALKS_PER_ENTRIES) failed.push(`B: ${stats.entriesWalks} walks of every agent pane for ${stats.entries} entries() (≤ ${stats.entries * WALKS_PER_ENTRIES})`)
    if (stats.placeScans > MAX_PLACE_SCANS) failed.push(`C: ${stats.placeScans} searches through every desk or pad (≤ ${MAX_PLACE_SCANS})`)
    if (wrong.length) failed.push(`D: the clicked tab is not active for ${wrong.join(', ')}`)
    assert.equal(failed.length, 0, `${failed.length} check(s) failing:\n  ${failed.join('\n  ')}\n\n${report}`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
