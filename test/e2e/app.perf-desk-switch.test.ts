// E2E of SWITCHING DESK in a window with several desks and panes: the side bars must not re-measure when nothing about their
// width changed. In the live window (~16,000 elements, 6 desks) every switch spent ~0.2 s in SideBars.applyWidths: the switch
// re-renders the side bars (strips rebuilt, views shown and hidden), and applyWidths then read the workbench's clientWidth and
// each strip's offsetWidth, forcing a layout of the whole window right after those writes. The checks are on COUNTS:
//   A. width passes per switch (applyWidths runs that write the widths: `--sb-left-w` set on the workbench): none, the widths
//      did not change;
//   B. layout reads of the side bars per switch (clientWidth / offsetWidth / getBoundingClientRect / getComputedStyle on the
//      workbench or a strip): none;
//   C. correctness: the side bars' widths are the same after the switches, and a window resize still refits them.
// Every layout read in the window and the times (TaskDuration, LayoutDuration, the switch's own time) are printed.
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

type SideSnap = { strip: string[]; open?: string; width: number; shownWidth: number; slot: number }
type Hooks = {
  panelIds(): string[]
  desks(): { id: string; panes: string[] }[]
  activeDesk(): string
  switchDesk(id: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  addSlotPane(slotId: string): void
  sidebars(): { left: SideSnap; right: SideSnap } | undefined
  togglePad(id: string): void
}
type Reads = { all: number; bars: number; passes: number }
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
const DESKS = 5
const PANES_PER_DESK = 4
const SWITCHES = 8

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

/**
 * Counts, from now on, the layout reads of the whole window (`all`), those on the side bars' own elements (`bars`: the
 * workbench and the strips) and the width passes (`passes`: `--sb-left-w` written). Getters are looked up at each read, so
 * wrapping late counts all.
 */
const COUNT_READS = `(() => {
  if (window.__reads) { window.__reads.all = 0; window.__reads.bars = 0; window.__reads.passes = 0; return }
  const c = { all: 0, bars: 0, passes: 0 }
  window.__reads = c
  const mine = el => !!el && (el.id === 'workbench' || (el.classList && el.classList.contains('sb-strip')))
  const note = el => { c.all++; if (mine(el)) c.bars++ }
  for (const [proto, name] of [[Element.prototype, 'clientWidth'], [HTMLElement.prototype, 'offsetWidth']]) {
    const d = Object.getOwnPropertyDescriptor(proto, name)
    Object.defineProperty(proto, name, { configurable: true, enumerable: d.enumerable, get() { note(this); return d.get.call(this) } })
  }
  const rect = Element.prototype.getBoundingClientRect
  Element.prototype.getBoundingClientRect = function () { note(this); return rect.call(this) }
  const style = window.getComputedStyle
  window.getComputedStyle = function (el, p) { note(el); return style.call(window, el, p) }
  const set = CSSStyleDeclaration.prototype.setProperty
  CSSStyleDeclaration.prototype.setProperty = function (name, ...rest) { if (name === '--sb-left-w') c.passes++; return set.call(this, name, ...rest) }
})()`

test('perf: switching desk does not make the side bars re-measure when their widths did not change', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const pipe = uniquePipe(home)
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

    // ---- the window: DESKS desks, PANES_PER_DESK agent panes on each ----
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
    // A pad open on its side, so the side bars have a real width to keep.
    const strip = await page.evaluate(() => window.__tether.sidebars()?.left.strip ?? [])
    if (strip[0] && !(await page.evaluate(() => window.__tether.sidebars()?.left.open))) await page.evaluate(id => window.__tether.togglePad(id), strip[0])
    await page.waitForTimeout(1500)
    await frames(page)
    const before = await page.evaluate(() => window.__tether.sidebars()!)
    const elements = await page.evaluate(() => document.getElementsByTagName('*').length)

    // ---- the measure: SWITCHES desk switches, each counted on its own ----
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    await page.evaluate(COUNT_READS)
    const a = await metrics(cdp)
    const per: { passes: number; bars: number; all: number; ms: number }[] = []
    for (let i = 0; i < SWITCHES; i++) {
      const desk = deskIds[(i + 1) % deskIds.length]!
      await page.evaluate(COUNT_READS)
      const ms = await page.evaluate(id => { const t = performance.now(); window.__tether.switchDesk(id); return performance.now() - t }, desk)
      await page.waitForFunction(id => window.__tether.activeDesk() === id, desk)
      await frames(page)
      const r = await page.evaluate(() => ({ ...window.__reads! }))
      per.push({ passes: r.passes, bars: r.bars, all: r.all, ms })
    }
    const b = await metrics(cdp)
    await frames(page)
    const after = await page.evaluate(() => window.__tether.sidebars()!)

    // ---- a window resize still refits the side bars ----
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1200, 900) })
    await page.waitForFunction(() => document.documentElement.clientWidth < 1300)
    await frames(page)
    await frames(page)
    const resized = await page.evaluate(() => window.__tether.sidebars()!)
    const wb = await page.evaluate(() => Math.round(document.getElementById('workbench')!.getBoundingClientRect().width))

    const sum = (k: 'passes' | 'bars' | 'all'): number => per.reduce((x, p) => x + p[k], 0)
    const ms = (k: string): string => ((b[k]! - a[k]!) * 1000).toFixed(0)
    const report = [
      `scenario: ${DESKS} desks x ${PANES_PER_DESK} agent panes, ${elements} elements; left pad open: ${before.left.open ?? 'none'} (${before.left.shownWidth}px); ${SWITCHES} switches`,
      `A. width passes: ${sum('passes')} (per switch: ${per.map(p => p.passes).join(', ')}; limit 0)`,
      `B. side bars' layout reads: ${sum('bars')} (per switch: ${per.map(p => p.bars).join(', ')}; limit 0); layout reads in the window: ${sum('all')} (per switch: ${per.map(p => p.all).join(', ')})`,
      `   switch time (synchronous): ${per.map(p => p.ms.toFixed(1)).join(', ')} ms; TaskDuration ${ms('TaskDuration')} ms, ScriptDuration ${ms('ScriptDuration')} ms, LayoutDuration ${ms('LayoutDuration')} ms, RecalcStyleDuration ${ms('RecalcStyleDuration')} ms, LayoutCount +${b.LayoutCount! - a.LayoutCount!}`,
      `C. widths before/after: left ${before.left.shownWidth}/${after.left.shownWidth}, right ${before.right.shownWidth}/${after.right.shownWidth}; resized to workbench ${wb}px: left ${resized.left.shownWidth}px, right ${resized.right.shownWidth}px`,
    ].join('\n')
    console.log(`\n${report}\n`)

    const failed: string[] = []
    if (sum('passes') > 0) failed.push(`A: ${sum('passes')} width passes in ${SWITCHES} switches (0)`)
    if (sum('bars') > 0) failed.push(`B: ${sum('bars')} side bars' layout reads in ${SWITCHES} switches (0)`)
    if (after.left.shownWidth !== before.left.shownWidth || after.right.shownWidth !== before.right.shownWidth) failed.push('C: the side bars changed width on a desk switch')
    if (before.left.open && resized.left.shownWidth > wb - 44) failed.push(`C: after the resize the left pad (${resized.left.shownWidth}px) does not fit the workbench (${wb}px)`)
    if (before.left.open && resized.left.shownWidth !== Math.min(before.left.width, resized.left.shownWidth)) failed.push('C: the left pad is wider than its saved width after the resize')
    assert.equal(failed.length, 0, `${failed.length} check(s) failing:\n  ${failed.join('\n  ')}\n\n${report}`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
