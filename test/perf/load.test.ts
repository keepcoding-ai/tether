// Load baseline of the renderer with many terminals, most of them out of view and writing without pause (a team of busy agents).
// Not part of the e2e suite (it takes minutes): `npm run perf:load`. Meant to be run against any branch, one piece at a time,
// with the same scenario, and its numbers compared. It MEASURES and prints; it asserts only that the scenario was built.
//
// Scenario (every knob an environment variable, defaults in brackets):
//   PERF_DESKS [6]          desks; the first one is in view, the others are hidden
//   PERF_PER_DESK [4]       shells per desk (24 in all)
//   PERF_FLOOD_KBPS [20]    output of each writer, KB/s (fixtures/perf/flood.mjs)
//   PERF_HIDDEN_WRITERS [all] how many of the shells out of view write; the rest stay quiet (a desk's shells are tabs: one in view)
//   PERF_VISIBLE_WRITERS [1] 1 = the shell in view writes, 0 = it stays quiet
//   PERF_WARMUP_S [10]  PERF_SECONDS [60]  PERF_SAMPLE_S [2]   settling, measured window, CPU sampling period
//   PERF_RUNS [3]           whole runs, each on a fresh app and home
//   PERF_SETTINGS [{}]      JSON merged into the home's settings.json (e.g. {"performance":{"hiddenPanes":false}})
//   PERF_LABEL [base]       names the output; PERF_OUT [test/perf/out] the folder (git ignores it)
// Measured, per run, over the window: CPU % of each Electron process type (app.getAppMetrics, % of one core, mean of the
// samples), working set (MB) of each type, the renderer's JS heap, frames/s the window can draw (rAF over PERF_RAF_S), and the
// census (shells, desks, .xterm and canvas elements). Out: <out>/<label>-<timestamp>.json, with every run and the means.
// Isolation: private TETHER_HOME (OS temp) and TETHER_PIPE; kills by identity; hidden window.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from '../e2e/electron.ts'
import { stopPtyd } from '../e2e/ptyd-driver.ts'

declare const window: {
  tether: { notice(n: unknown): void }
  __tether: { connection(): { pid?: number } | undefined; panelIds(): string[]; activeId(): string | undefined; text(id: string): string; desks(): { id: string; panes: string[] }[]; switchDesk(id: string): void; slots(): { slotId: string; status: string }[] }
  requestAnimationFrame(cb: () => void): number
  performance: { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }
}
declare const document: { querySelectorAll(s: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const num = (k: string, d: number): number => { const v = Number(process.env[k]); return process.env[k] !== undefined && Number.isFinite(v) ? v : d }

const CFG = {
  desks: num('PERF_DESKS', 6), perDesk: num('PERF_PER_DESK', 4), kbps: num('PERF_FLOOD_KBPS', 20),
  hiddenWriters: process.env.PERF_HIDDEN_WRITERS === undefined ? Infinity : num('PERF_HIDDEN_WRITERS', 0), visibleWriters: num('PERF_VISIBLE_WRITERS', 1),
  warmupS: num('PERF_WARMUP_S', 10), seconds: num('PERF_SECONDS', 60), sampleS: num('PERF_SAMPLE_S', 2), rafS: num('PERF_RAF_S', 5),
  runs: num('PERF_RUNS', 3), label: process.env.PERF_LABEL ?? 'base', out: resolve(process.env.PERF_OUT ?? join(root, 'test', 'perf', 'out')),
  settings: JSON.parse(process.env.PERF_SETTINGS ?? '{}') as Record<string, unknown>,
}

type ProcType = string
interface RunResult {
  run: number
  cpu: Record<ProcType, number> // mean % of one core, summed over the processes of the type
  cpuTotal: number
  workingSetMB: Record<ProcType, number> // mean over the samples, summed over the processes of the type
  workingSetTotalMB: number
  rendererHeapMB: number
  fps: number
  census: { shells: number; desks: number; hiddenShells: number; xterms: number; canvases: number }
  samples: number
  visibleWriterLines: number
}

async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(b => window.__tether.panelIds().some(id => !b.includes(id)), before)
  return (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
}

interface Metric { type: string; cpu: { percentCPUUsage: number }; memory: { workingSetSize: number } }
const metrics = (app: ElectronApplication): Promise<Metric[]> => app.evaluate(({ app }) => app.getAppMetrics() as unknown as Metric[])
const mean = (xs: number[]): number => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0
const round = (x: number, d = 1): number => Math.round(x * 10 ** d) / 10 ** d

async function oneRun(run: number): Promise<RunResult> {
  const home = mkdtempSync(join(tmpdir(), `tether-load-${run}-`))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    copyFileSync(join(root, 'test', 'e2e', 'fixtures', 'perf', 'flood.mjs'), join(home, 'flood.mjs'))
    writeFileSync(join(home, 'settings.json'), JSON.stringify(CFG.settings))
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
    env.TETHER_PIPE = `\\\\.\\pipe\\tether-load-${process.pid}-${run}`
    env.TETHER_HOME = home
    env.TETHER_E2E_HIDDEN = '1'
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(30_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // ---- build: desks x shells; each new desk becomes the active one, so the shells are made in it ----
    const shellsByDesk: string[][] = []
    for (let d = 0; d < CFG.desks; d++) {
      if (d > 0) { await page.keyboard.press('Control+Shift+N'); await page.waitForFunction(n => window.__tether.desks().length === n, d + 1) }
      const mine: string[] = []
      for (let i = 0; i < CFG.perDesk; i++) mine.push(await createShell(page, home))
      shellsByDesk.push(mine)
    }
    const all = shellsByDesk.flat()
    await page.waitForFunction(ids => { const s = window.__tether.slots(); return ids.every(id => s.some(x => x.slotId === id && x.status === 'running')) }, all, { timeout: 60_000 })
    const deskIds = (await page.evaluate(() => window.__tether.desks())).map(d => d.id)
    assert.equal(deskIds.length, CFG.desks, 'desks built')
    await page.evaluate(id => window.__tether.switchDesk(id), deskIds[0]!)
    await sleep(3000)

    // ---- writers: busy shells, in and out of view ----
    // the shells of a desk are tabs of one group: only the active one of the active desk is in view
    const inView = (await page.evaluate(() => window.__tether.activeId()))!
    assert.ok(all.includes(inView), 'a shell is in view')
    const writers = [...(CFG.visibleWriters > 0 ? [inView] : []), ...all.filter(id => id !== inView).slice(0, CFG.hiddenWriters)]
    for (const id of writers) await page.evaluate(([id, cmd]) => window.tether.notice({ t: 'input', slotId: id, data: cmd }), [id, `node "${join(home, 'flood.mjs')}" ${CFG.kbps}\r`] as const)
    await sleep(CFG.warmupS * 1000)
    if (process.env.PERF_DEBUG) console.log('DESKS', JSON.stringify(await page.evaluate(() => ({ active: (window.__tether as any).activeDesk?.(), desks: window.__tether.desks() }))), JSON.stringify(shellsByDesk), JSON.stringify(Object.keys((await page.evaluate(() => window.__tether.slots()))[0]!)))
    if (process.env.PERF_DEBUG) for (const id of writers.slice(0, 3)) console.log('WRITER', id, JSON.stringify((await page.evaluate(id => window.__tether.text(id), id)).slice(-200)), JSON.stringify(await page.evaluate(id => window.__tether.slots().find(s => s.slotId === id), id)))

    // ---- measured window ----
    const byType = new Map<string, { cpu: number[]; ws: number[] }>()
    const totals = { cpu: [] as number[], ws: [] as number[] }
    await metrics(app) // percentCPUUsage is since the previous call: this one only starts the clock
    const t0 = Date.now()
    let samples = 0
    while (Date.now() - t0 < CFG.seconds * 1000) {
      await sleep(CFG.sampleS * 1000)
      const m = await metrics(app)
      const now = new Map<string, { cpu: number; ws: number }>()
      for (const p of m) { const c = now.get(p.type) ?? { cpu: 0, ws: 0 }; c.cpu += p.cpu.percentCPUUsage; c.ws += p.memory.workingSetSize / 1024; now.set(p.type, c) }
      for (const [t, c] of now) { const b = byType.get(t) ?? { cpu: [], ws: [] }; b.cpu.push(c.cpu); b.ws.push(c.ws); byType.set(t, b) }
      totals.cpu.push([...now.values()].reduce((a, c) => a + c.cpu, 0)); totals.ws.push([...now.values()].reduce((a, c) => a + c.ws, 0))
      samples++
    }
    // after the window, so the probe does not disturb the CPU samples
    const fps = await page.evaluate(ms => new Promise<number>(res => {
      let n = 0; const t = performance.now()
      const tick = (): void => { n++; if (performance.now() - t < ms) window.requestAnimationFrame(tick); else res(n / ((performance.now() - t) / 1000)) }
      window.requestAnimationFrame(tick)
    }), CFG.rafS * 1000)
    const page2 = await page.evaluate(() => ({
      heap: window.performance.memory?.usedJSHeapSize ?? 0,
      xterms: document.querySelectorAll('.xterm').length,
      canvases: document.querySelectorAll('.xterm canvas').length,
      desks: window.__tether.desks().length,
    }))
    // proof the writers wrote: the last numbered line of the first writer in view
    const lastLine = await page.evaluate(id => { const m = window.__tether.text(id).match(/line (\d+) the agent/g); return m ? Number(/line (\d+)/.exec(m[m.length - 1]!)![1]) : 0 }, inView)
    if (process.env.PERF_DEBUG) console.log("TEXT:", JSON.stringify((await page.evaluate(id => window.__tether.text(id), inView)).slice(-400)))
    const cpu: Record<string, number> = {}; const ws: Record<string, number> = {}
    for (const [t, b] of byType) { cpu[t] = round(mean(b.cpu)); ws[t] = round(mean(b.ws)) }
    return {
      run, cpu, cpuTotal: round(mean(totals.cpu)), workingSetMB: ws, workingSetTotalMB: round(mean(totals.ws)), rendererHeapMB: round(page2.heap / 1048576),
      fps: round(fps), samples, visibleWriterLines: lastLine,
      census: { shells: all.length, desks: page2.desks, hiddenShells: all.length - 1, xterms: page2.xterms, canvases: page2.canvases },
    }
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    await stopPtyd(home).catch(e => console.error(String(e)))
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
}

const sd = (xs: number[]): number => { const m = mean(xs); return Math.sqrt(mean(xs.map(x => (x - m) ** 2))) }

test(`load: ${CFG.desks} desks x ${CFG.perDesk} shells, ${CFG.seconds} s, ${CFG.runs} run(s) [${CFG.label}]`, { timeout: (CFG.runs * (CFG.seconds + CFG.warmupS + 240) + 60) * 1000 }, async () => {
  const runs: RunResult[] = []
  for (let r = 1; r <= CFG.runs; r++) {
    const res = await oneRun(r)
    runs.push(res)
    console.log(`run ${r}: ${JSON.stringify(res)}`)
  }
  const types = [...new Set(runs.flatMap(r => Object.keys(r.cpu)))].sort()
  const stat = (f: (r: RunResult) => number): { mean: number; sd: number } => { const xs = runs.map(f); return { mean: round(mean(xs)), sd: round(sd(xs)) } }
  const summary = {
    cpu: Object.fromEntries(types.map(t => [t, stat(r => r.cpu[t] ?? 0)])), cpuTotal: stat(r => r.cpuTotal),
    workingSetMB: Object.fromEntries(types.map(t => [t, stat(r => r.workingSetMB[t] ?? 0)])), workingSetTotalMB: stat(r => r.workingSetTotalMB),
    rendererHeapMB: stat(r => r.rendererHeapMB), fps: stat(r => r.fps),
  }
  mkdirSync(CFG.out, { recursive: true })
  const file = join(CFG.out, `${CFG.label}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  writeFileSync(file, JSON.stringify({ label: CFG.label, config: { ...CFG, hiddenWriters: CFG.hiddenWriters === Infinity ? 'all' : CFG.hiddenWriters }, runs, summary }, null, 2))
  console.log('\n| metric | mean | sd |\n|---|---|---|')
  for (const t of types) console.log(`| CPU % ${t} | ${summary.cpu[t]!.mean} | ${summary.cpu[t]!.sd} |`)
  console.log(`| CPU % total | ${summary.cpuTotal.mean} | ${summary.cpuTotal.sd} |`)
  for (const t of types) console.log(`| working set MB ${t} | ${summary.workingSetMB[t]!.mean} | ${summary.workingSetMB[t]!.sd} |`)
  console.log(`| working set MB total | ${summary.workingSetTotalMB.mean} | ${summary.workingSetTotalMB.sd} |`)
  console.log(`| renderer JS heap MB | ${summary.rendererHeapMB.mean} | ${summary.rendererHeapMB.sd} |`)
  console.log(`| frames/s (rAF) | ${summary.fps.mean} | ${summary.fps.sd} |`)
  console.log(`census (last run): ${JSON.stringify(runs.at(-1)!.census)}\nout: ${file}`)
  assert.equal(runs.length, CFG.runs)
})
