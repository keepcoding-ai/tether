// E2E of the terminals' VIEW TRACKERS on a desk switch: the reads of one flip must be batched before any tell. Every terminal
// watches the layer that hides it (desk, drawer, pad) and, when its class flips, reads `checkVisibility` and tells its pane
// (which mounts a parked xterm, starts WebGL: DOM writes). One read per terminal interleaved with the writes of the previous
// tell is one forced style recalculation per terminal over the whole document: in the live window (6 desks, ~200 panes) it
// was the biggest script cost of a switch (`checkVisibility` 0.51 s self, `setVisible` 0.21 s). The checks are on COUNTS:
//   A. `checkVisibility` calls per switch (printed);
//   B. forced reads per switch: `checkVisibility` calls with a DOM write since the previous one (the first after the flip
//      counts, the flip is a write): batched reads make one per observer delivery, so at most 2 per switch;
//   C. correctness: after the switches every pane of the shown desk has its xterm (the mounted ones are printed per desk).
// RecalcStyleCount, LayoutCount and the times are printed.
// Isolation: private home and pipe (in-process daemon), a fake claude adapter (no real agent can start); every kill by identity.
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

type Hooks = {
  panelIds(): string[]
  desks(): { id: string; panes: string[] }[]
  activeDesk(): string
  switchDesk(id: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  addSlotPane(slotId: string): void
  duplicate(slotId: string, direction: 'left' | 'right' | 'above' | 'below'): void
  termMounted(slotId: string): boolean
}
type Log = { seq: string[]; writes: number }
declare const window: {
  __tether: Hooks
  __vb?: Log
  tether: { request(r: unknown): Promise<{ slot?: { slotId: string } }> }
  requestAnimationFrame(cb: (t: number) => void): number
}

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const DESKS = 4
const PANES_PER_DESK = 4
const SWITCHES = 6
const FORCED_LIMIT = 2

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
 * Logs, from now on, every `checkVisibility` call ('R', or 'F' when a DOM write happened since the previous read: a forced
 * style recalculation) and counts the DOM writes in between (child list, attributes, classes, inline styles). Methods are
 * looked up at each call, so wrapping late counts all. A second run only resets the log.
 */
const TRACE = `(() => {
  if (window.__vb) { window.__vb.seq = []; window.__vb.writes = 0; return }
  const log = { seq: [], writes: 0 }
  window.__vb = log
  let dirty = true
  const wrap = (proto, name) => {
    const f = proto[name]
    if (typeof f !== 'function') return
    proto[name] = function (...a) { dirty = true; log.writes++; return f.apply(this, a) }
  }
  for (const n of ['appendChild', 'insertBefore', 'removeChild', 'replaceChild']) wrap(Node.prototype, n)
  for (const n of ['append', 'prepend', 'remove', 'replaceChildren', 'replaceWith', 'before', 'after', 'setAttribute', 'removeAttribute', 'toggleAttribute']) wrap(Element.prototype, n)
  for (const n of ['add', 'remove', 'toggle', 'replace']) wrap(DOMTokenList.prototype, n)
  for (const n of ['setProperty', 'removeProperty']) wrap(CSSStyleDeclaration.prototype, n)
  const cv = Element.prototype.checkVisibility
  Element.prototype.checkVisibility = function (o) { log.seq.push(dirty ? 'F' : 'R'); dirty = false; return cv.call(this, o) }
})()`

test('perf: a desk switch reads the visibility of every terminal in one batch before telling any', { timeout: 420_000, skip: 'mede a otimização descartada em 06/12, guardada em archive/gate-reaplicado; volta se ela voltar' }, async () => {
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

    // ---- the window: DESKS desks; on each a parked agent pane and PANES_PER_DESK - 1 splits beside it, all in view ----
    const first = await page.evaluate(() => window.__tether.activeDesk())
    const deskIds = [first]
    for (let i = 1; i < DESKS; i++) deskIds.push(await page.evaluate(rel => window.__tether.createDesk('after', rel), deskIds[i - 1]!))
    let n = 0
    for (const desk of deskIds) {
      await page.evaluate(id => window.__tether.switchDesk(id), desk)
      await page.waitForFunction(id => window.__tether.activeDesk() === id, desk)
      const name = `agente-${++n}`
      const id = await page.evaluate(async ({ cwd, name }) => (await window.tether.request({ t: 'create', kind: 'claude', cwd, name, start: false })).slot!.slotId, { cwd: home, name })
      await page.waitForFunction(id => { window.__tether.addSlotPane(id); return window.__tether.panelIds().includes(id) }, id, { polling: 200 })
      const dirs = ['right', 'below', 'right'] as const
      for (let i = 1; i < PANES_PER_DESK; i++) {
        const count = await page.evaluate(d => window.__tether.desks().find(x => x.id === d)!.panes.length, desk)
        await page.evaluate(({ id, dir }) => window.__tether.duplicate(id, dir), { id, dir: dirs[(i - 1) % dirs.length]! })
        await page.waitForFunction(({ d, c }) => window.__tether.desks().find(x => x.id === d)!.panes.length > c, { d: desk, c: count })
      }
    }
    await page.evaluate(id => window.__tether.switchDesk(id), first)
    await page.waitForFunction(id => window.__tether.activeDesk() === id, first)
    await page.waitForTimeout(1500)
    await frames(page)
    const elements = await page.evaluate(() => document.getElementsByTagName('*').length)

    // ---- the measure: SWITCHES desk switches, each counted on its own until quiet ----
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    await page.evaluate(TRACE)
    const per: { reads: number; forced: number; writes: number; recalc: number; layouts: number; ms: number; seq: string }[] = []
    const a = await metrics(cdp)
    for (let i = 0; i < SWITCHES; i++) {
      const desk = deskIds[(i + 1) % deskIds.length]!
      await page.evaluate(TRACE)
      const m0 = await metrics(cdp)
      const ms = await page.evaluate(id => { const t = performance.now(); window.__tether.switchDesk(id); return performance.now() - t }, desk)
      await page.waitForFunction(id => window.__tether.activeDesk() === id, desk)
      await frames(page)
      const m1 = await metrics(cdp)
      const log = await page.evaluate(() => ({ seq: window.__vb!.seq.join(''), writes: window.__vb!.writes }))
      per.push({ reads: log.seq.length, forced: [...log.seq].filter(c => c === 'F').length, writes: log.writes, recalc: m1.RecalcStyleCount! - m0.RecalcStyleCount!, layouts: m1.LayoutCount! - m0.LayoutCount!, ms, seq: log.seq })
      await page.waitForTimeout(500) // the hide reports (HIDE_DELAY_MS) of the desk left behind land before the next switch
    }
    const b = await metrics(cdp)

    // ---- correctness: the shown desk's panes have their xterm; the parked panes of hidden desks released theirs ----
    const shown = deskIds[SWITCHES % deskIds.length]!
    const state = await page.evaluate(({ shown }) => window.__tether.desks().map(d => ({ id: d.id, shown: d.id === shown, mounted: d.panes.map(p => window.__tether.termMounted(p)) })), { shown })

    const ms = (k: string): string => ((b[k]! - a[k]!) * 1000).toFixed(0)
    const report = [
      `scenario: ${DESKS} desks x ${PANES_PER_DESK} panes in view, ${elements} elements; ${SWITCHES} switches`,
      `A. checkVisibility calls per switch: ${per.map(p => p.reads).join(', ')}`,
      `B. forced reads per switch: ${per.map(p => p.forced).join(', ')} (limit ${FORCED_LIMIT}); sequences: ${per.map(p => p.seq).join(' | ')}`,
      `   DOM writes per switch: ${per.map(p => p.writes).join(', ')}; RecalcStyleCount +${per.map(p => p.recalc).join(', +')}; LayoutCount +${per.map(p => p.layouts).join(', +')}`,
      `   switch time (synchronous): ${per.map(p => p.ms.toFixed(1)).join(', ')} ms; TaskDuration ${ms('TaskDuration')} ms, ScriptDuration ${ms('ScriptDuration')} ms, RecalcStyleDuration ${ms('RecalcStyleDuration')} ms, LayoutDuration ${ms('LayoutDuration')} ms`,
      `C. mounted xterms: ${state.map(d => `${d.shown ? '*' : ''}${d.mounted.map(x => (x ? 1 : 0)).join('')}`).join(' ')}`,
    ].join('\n')
    console.log(`\n${report}\n`)

    const failed: string[] = []
    if (per.some(p => p.reads === 0)) failed.push('A: a switch read no visibility (the trace sees nothing)')
    const over = per.filter(p => p.forced > FORCED_LIMIT)
    if (over.length) failed.push(`B: ${over.length} switch(es) with more than ${FORCED_LIMIT} forced reads (${per.map(p => p.forced).join(', ')})`)
    for (const d of state) if (d.shown && d.mounted.some(x => !x)) failed.push(`C: a pane of the shown desk ${d.id} has no xterm`)
    assert.equal(failed.length, 0, `${failed.length} check(s) failing:\n  ${failed.join('\n  ')}\n\n${report}`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
