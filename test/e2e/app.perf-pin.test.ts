// E2E of PINNING one menu item in a window with many action bars: only what has to change may work. In the live window (202
// bars, 3 on screen) one pin froze the UI for 36 s: every bar of every surface rebuilt its pane's menu (entries(), which walked
// every pane and, per pane, every desk) and measured itself (a forced style recalculation per bar). Here: several desks with
// agent panes (their menus carry the ownership rows of for-agents), most bars out of view; one item is pinned on the pane
// header through the real UI (the ⋮ of the visible header, the row's pin mark). The checks are on COUNTS, independent of the
// machine:
//   A. bars refreshed at the pin (only the visible bars of the pinned surface);
//   B. entries() calls (as many as the refreshes, no more), and the walks of every agent pane each one costs (two, not one per pane);
//   C. measures (fits that read a bar's width) and layout reads (clientWidth, getBoundingClientRect, getComputedStyle) in the window;
//   D. correctness: the pin is in the visible header at once, and in every other desk's header when that desk is shown; unpinned,
//      it leaves them all the same way.
// Times (TaskDuration from Performance.getMetrics, the bars' own entries/noteSurface/fit, the open menu's redraw) are printed.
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

type BarStats = { live: number; refreshes: number; entries: number; entriesMs: number; noteMs: number; measures: number; fitMs: number; refreshMs: number; menuRedraws: number; menuRedrawMs: number; agentWalks: number; entriesWalks: number }
type Hooks = {
  panelIds(): string[]
  desks(): { id: string; panes: string[] }[]
  activeDesk(): string
  switchDesk(id: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  addSlotPane(slotId: string): void
  actionBars?(reset?: boolean): BarStats
}
type Reads = { clientWidth: number; rect: number; style: number }
declare const window: {
  __tether: Hooks
  __reads?: Reads
  tether: { request(r: unknown): Promise<{ slot?: { slotId: string } }> }
  requestAnimationFrame(cb: (t: number) => void): number
}

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const DESKS = 6
const PANES_PER_DESK = 5
const HEADER = '.tab-actions .action-bar'
/** Limits (red: every bar refreshes, measures and reads; green: the visible header only). */
const MAX_LAYOUT_READS = 60
/** Fits that read the width, per bar seen: the refresh's own, and the room observer's when the new pin changed the host's width. */
const MEASURES_PER_SEEN = 2
/**
 * Walks of every agent pane (main.ts agentPanes) per entries(): a pane's menu reads the ownership facts twice (the rows on top
 * and the "Agente" group), each one walk; a walk per pane in the facts (agents.get) made it panes x walks.
 */
const WALKS_PER_ENTRIES = 2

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

/** Counts the layout reads of the whole window from now on (the getters are looked up at each read, so wrapping late counts all). */
const COUNT_READS = `(() => {
  if (window.__reads) { window.__reads.clientWidth = 0; window.__reads.rect = 0; window.__reads.style = 0; return }
  const c = { clientWidth: 0, rect: 0, style: 0 }
  window.__reads = c
  const cw = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')
  Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, enumerable: cw.enumerable, get() { c.clientWidth++; return cw.get.call(this) } })
  const rect = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function () { c.rect++; return rect.call(this) }
  const style = window.getComputedStyle
  window.getComputedStyle = function (el, p) { c.style++; return style.call(window, el, p) }
})()`

/** The headers' bars that are seen: placed, and not in an inert layer (a desk out of view, a closed side bar). */
const seenHeaders = (page: Page): Promise<number> => page.evaluate(sel => [...document.querySelectorAll<HTMLElement>(sel)]
  .filter(b => b.isConnected && !b.closest('[inert]:not([data-inert-onscreen])') && b.getBoundingClientRect().width > 0).length, HEADER)

/** The header's bar of the desk in view (a desk out of view is an inert layer). */
const SEEN_HEADER = `${HEADER}:not([inert] *)`

test('perf: pinning one item refreshes only the visible bars of its surface, and the others catch up when shown', { timeout: 420_000 }, async () => {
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
    for (const desk of deskIds) {
      await page.evaluate(id => window.__tether.switchDesk(id), desk)
      await page.waitForFunction(id => window.__tether.activeDesk() === id, desk)
      for (let i = 0; i < PANES_PER_DESK; i++) {
        const name = `agente-${++n}`
        const id = await page.evaluate(async ({ cwd, name }) => (await window.tether.request({ t: 'create', kind: 'claude', cwd, name, start: false })).slot!.slotId, { cwd: home, name })
        await page.waitForFunction(id => { window.__tether.addSlotPane(id); return window.__tether.panelIds().includes(id) }, id, { polling: 200 })
      }
    }
    await page.evaluate(id => window.__tether.switchDesk(id), first)
    await page.waitForFunction(id => window.__tether.activeDesk() === id, first)
    const layout = await page.evaluate(() => window.__tether.desks().map(d => d.panes.length))
    assert.deepEqual(layout.slice(0, DESKS), Array(DESKS).fill(PANES_PER_DESK), `each desk has its panes (${layout.join(',')})`)
    await page.waitForTimeout(1500)
    await frames(page)

    // ---- open the ⋮ of the visible header and pick a row not pinned yet ----
    const header = SEEN_HEADER
    await page.locator(`${header} .ab-more`).first().click()
    await page.waitForSelector('#ctx-menu li[data-row-id] > .ctx-slot button[data-mark="pin"]', { state: 'attached' })
    const pinnedNow = await page.locator(`${header} .ab-act[data-id]`).evaluateAll(bs => bs.map(b => (b as HTMLElement).dataset.id!))
    const candidates = await page.locator('#ctx-menu > li[data-row-id]:has(> .ctx-slot button[data-mark="pin"])').evaluateAll(ls => ls.map(l => (l as HTMLElement).dataset.rowId!))
    const target = candidates.find(id => !pinnedNow.includes(id))
    assert.ok(target, `a row to pin (rows ${candidates.join(', ')}; pinned ${pinnedNow.join(', ')})`)

    // ---- the measure: one click on the row's pin mark (the row is hovered first, as the person does) ----
    await page.locator(`#ctx-menu > li[data-row-id="${target}"]`).hover()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const totalBars = await page.evaluate(() => document.querySelectorAll('.action-bar').length)
    const seen = await seenHeaders(page)
    await page.evaluate(COUNT_READS)
    await page.evaluate(() => { window.__tether.actionBars!(true) })
    const a = await metrics(cdp)
    await page.locator(`#ctx-menu > li[data-row-id="${target}"] > .ctx-slot button[data-mark="pin"]`).click()
    await page.locator(`${header} .ab-act[data-id="${target}"]`).first().waitFor({ timeout: 60_000 })
    await page.waitForTimeout(1000)
    await frames(page)
    const b = await metrics(cdp)
    const stats = await page.evaluate(() => window.__tether.actionBars!())
    const reads = await page.evaluate(() => ({ ...window.__reads! }))
    const layoutReads = reads.clientWidth + reads.rect + reads.style
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.getElementById('ctx-menu'))

    // ---- the other desks: the pin is in each header once its desk is shown ----
    const missing: string[] = []
    for (const desk of deskIds.slice(1)) {
      await page.evaluate(id => window.__tether.switchDesk(id), desk)
      await page.waitForFunction(id => window.__tether.activeDesk() === id, desk)
      const ok = await page.locator(`${SEEN_HEADER} .ab-act[data-id="${target}"]`).first().waitFor({ timeout: 5000 }).then(() => true, () => false)
      if (!ok) missing.push(desk)
    }

    // ---- unpin from the last desk's header (the pin's own menu): it leaves every header the same way ----
    await page.locator(`${SEEN_HEADER} .ab-act[data-id="${target}"]`).first().click({ button: 'right' })
    await page.locator('#ctx-menu > li[data-row-id="pin.unpin"]').click()
    await page.locator(`${SEEN_HEADER} .ab-act[data-id="${target}"]`).first().waitFor({ state: 'detached' })
    const stuck: string[] = []
    for (const desk of deskIds) {
      await page.evaluate(id => window.__tether.switchDesk(id), desk)
      await page.waitForFunction(id => window.__tether.activeDesk() === id, desk)
      const gone = await page.waitForFunction(sel => !document.querySelector(sel), `${SEEN_HEADER} .ab-act[data-id="${target}"]`, { timeout: 5000 }).then(() => true, () => false)
      if (!gone) stuck.push(desk)
    }

    const ms = (k: string): string => ((b[k]! - a[k]!) * 1000).toFixed(0)
    const f = (x: number): string => x.toFixed(0)
    const report = [
      `scenario: ${DESKS} desks x ${PANES_PER_DESK} agent panes; ${totalBars} action bars in the document (${stats.live} live), ${seen} header bar(s) seen; pinned "${target}" on the pane header`,
      `A. bars refreshed: ${stats.refreshes} (limit ${seen})`,
      `B. entries() calls: ${stats.entries} (limit ${seen}); ${f(stats.entriesMs)} ms in entries(), ${f(stats.noteMs)} ms in noteSurface, ${f(stats.refreshMs)} ms in refresh in all; walks of every agent pane in entries(): ${stats.entriesWalks} (limit ${stats.entries * WALKS_PER_ENTRIES}; ${stats.agentWalks} in the window)`,
      `C. measures (fits that read the width): ${stats.measures} (limit ${seen * MEASURES_PER_SEEN}), ${f(stats.fitMs)} ms; layout reads in the window: ${layoutReads} (clientWidth ${reads.clientWidth}, getBoundingClientRect ${reads.rect}, getComputedStyle ${reads.style}; limit ${MAX_LAYOUT_READS})`,
      `   open menu redraws: ${stats.menuRedraws}, ${f(stats.menuRedrawMs)} ms`,
      `   TaskDuration ${ms('TaskDuration')} ms, ScriptDuration ${ms('ScriptDuration')} ms, RecalcStyleDuration ${ms('RecalcStyleDuration')} ms, LayoutDuration ${ms('LayoutDuration')} ms, RecalcStyleCount +${b.RecalcStyleCount! - a.RecalcStyleCount!}, LayoutCount +${b.LayoutCount! - a.LayoutCount!}`,
      `D. pin in the headers of the desks shown later: ${missing.length ? `MISSING on ${missing.join(', ')}` : 'all'}; after unpinning: ${stuck.length ? `STILL on ${stuck.join(', ')}` : 'gone from all'}`,
    ].join('\n')
    console.log(`\n${report}\n`)

    const failed: string[] = []
    if (stats.refreshes > seen) failed.push(`A: ${stats.refreshes} bars refreshed (≤ ${seen})`)
    if (stats.entries > seen) failed.push(`B: ${stats.entries} entries() calls (≤ ${seen})`)
    if (stats.entriesWalks > stats.entries * WALKS_PER_ENTRIES) failed.push(`B: ${stats.entriesWalks} walks of every agent pane for ${stats.entries} entries() (≤ ${stats.entries * WALKS_PER_ENTRIES})`)
    if (stats.measures > seen * MEASURES_PER_SEEN) failed.push(`C: ${stats.measures} measures (≤ ${seen * MEASURES_PER_SEEN})`)
    if (layoutReads > MAX_LAYOUT_READS) failed.push(`C: ${layoutReads} layout reads (≤ ${MAX_LAYOUT_READS})`)
    if (missing.length) failed.push(`D: the pin is missing in the header of ${missing.join(', ')} once shown`)
    if (stuck.length) failed.push(`D: the unpinned item stays in the header of ${stuck.join(', ')}`)
    assert.equal(failed.length, 0, `${failed.length} check(s) failing:\n  ${failed.join('\n  ')}\n\n${report}`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
