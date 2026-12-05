// MEASUREMENT (not a pass/fail gate) of two features of hidden terminal panes, against the real app on a private home/pipe,
// hidden window 1366x768, real tetherd and tether-ptyd, shells only:
//   A (7ef18f8c): a hidden hosted pane receives no output; shown again it gets only what it missed (app/main/panel-route.ts);
//   B (1c8836db): a parked pane (ended, hibernated, suspended) out of view releases its xterm and remounts from the tetherd
//      ring when shown (app/renderer/panel.ts syncMount). A running pane keeps its xterm whatever B says.
// Each feature is switched off by a test-only variable read once by the app (TETHER_MEASURE_NO_A, TETHER_MEASURE_NO_B; see
// app/main/main.ts). WebGL-in-view stays on in every run. Four configs (both on, A off, B off, both off), REPS runs each,
// interleaved (one run of each config per round) so a drift of the machine spreads over all configs.
// Scenario per run: 20 shell panes on three desks, one in view. 10 hidden panes print one line every 50 ms for 60 s (1200
// numbered lines, then END); 9 hidden panes are parked (1000 lines printed, then hibernated): B acts only on parked panes, so
// quiet panes that still run would leave B nothing to release. Metrics per run:
//   - renderer main thread busy % over the 60 s (Performance.getMetrics TaskDuration) and renderer process CPU (getAppMetrics);
//   - `data` events the window received for the hidden producers in the 60 s (each one is an xterm write);
//   - after the 60 s and a forced GC: JS heap used, CDP Nodes (all DOM nodes, detached too), elements in the document,
//     renderer private bytes and working set (getAppMetrics), xterms mounted;
//   - time from the switch to the content painted (END in the buffer, then two animation frames; the window runs at 30 fps,
//     so the resolution is ~33 ms): a producer that is a background tab of the shown desk, a producer shown by a desk switch,
//     and a parked pane (B's remount);
//   - correctness once shown: both producers exactly L000000..L001199, in order, once each, and END once; the parked pane
//     exactly L000000..L000999 and END once.
// Raw rows go to .tmp/canvas-medida.jsonl, the table (median of the runs, min..max) to .tmp/canvas-medida.table.md.
// Knobs (passed explicitly, the run command clears inherited TETHER_*): TETHER_MEASURE_REPS (3), TETHER_MEASURE_ONLY
// (comma list of config names), TETHER_MEASURE_SECONDS (60).
// Every kill goes through test/kill.ts (pid + creation time); the test home's tether-ptyd through stopPtyd. The temp homes
// stay in the OS temp folder (this test deletes nothing).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type CDPSession, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { SCROLLBACK_RANGE } from '../../app/shared/terminal-theme.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { ptydEnv, stopPtyd } from './ptyd-driver.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  slots(): SlotState[]
  openSlot(id: string): void
  activate(id: string): void
  text(slotId: string): string
  termMounted(slotId: string): boolean
  termsMounted(): number
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  switchDesk(id: string): void
  activeDesk(): string
}
declare const window: {
  __tether: Hooks
  __cnt: Record<string, number>
  tether: { request(b: unknown): Promise<{ t: string; slot?: { slotId: string } }>; notice(n: unknown): void; onEvent(fn: (ev: { t: string; slotId?: string }) => void): void }
  requestAnimationFrame(cb: (t: number) => void): number
}
declare const document: { getElementsByTagName(t: string): { length: number }; querySelector(s: string): { checkVisibility(o?: unknown): boolean } | null }
declare const performance: { now(): number }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const outDir = join(root, '.tmp')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const SECONDS = Number(process.env.TETHER_MEASURE_SECONDS) > 0 ? Number(process.env.TETHER_MEASURE_SECONDS) : 60
const REPS = Number(process.env.TETHER_MEASURE_REPS) > 0 ? Number(process.env.TETHER_MEASURE_REPS) : 3
const LINE_MS = 50
const LINES = Math.round(SECONDS * 1000 / LINE_MS)
const PARKED_LINES = 1000
const CONFIGS = [
  { name: 'A+B on', noA: false, noB: false },
  { name: 'A off', noA: true, noB: false },
  { name: 'B off', noA: false, noB: true },
  { name: 'both off', noA: true, noB: true },
].filter(c => !process.env.TETHER_MEASURE_ONLY || process.env.TETHER_MEASURE_ONLY.split(',').map(s => s.trim()).includes(c.name))
type Config = typeof CONFIGS[number]

/**
 * Prints L000000.. up to N (a 40-character tail on each), then END: paced by the clock, not by the timer (Windows timers
 * drift), so line i is out at i*MS ms. Args: N, MS.
 */
const EMIT = [
  'const N = Number(process.argv[2]), MS = Number(process.argv[3] || 50), t0 = Date.now(); let i = 0;',
  'const tail = " the quick brown fox jumps over the lazy dog";',
  'const t = setInterval(() => { const want = Math.min(N, Math.floor((Date.now() - t0) / MS) + 1); let o = "";',
  '  for (; i < want; i++) o += "L" + String(i).padStart(6, "0") + tail + "\\n";',
  '  if (i >= N) { o += "END\\n"; clearInterval(t) } if (o) process.stdout.write(o) }, Math.min(MS, 20));',
].join('\n')

type Row = {
  config: string; rep: number; error?: string
  busyPct?: number; cpuS?: number; hiddenDataEvents?: number
  heapMB?: number; cdpNodes?: number; domElements?: number; privateMB?: number; workingSetMB?: number; termsMounted?: number
  switchTabMs?: number; switchDeskMs?: number; switchParkedMs?: number
  correctTab?: string; correctDesk?: string; correctParked?: string
}

async function launch(home: string, c: Config): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = `\\\\.\\pipe\\tether-measure-${process.pid}-${Date.now()}`
  env.TETHER_HOME = home
  ptydEnv(env, undefined)
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  delete env.NODE_TEST_CONTEXT
  delete env.TETHER_MEASURE_NO_A; delete env.TETHER_MEASURE_NO_B
  if (c.noA) env.TETHER_MEASURE_NO_A = '1'
  if (c.noB) env.TETHER_MEASURE_NO_B = '1'
  const switches = ['--disable-features=CalculateNativeWinOcclusion', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
  const app = await _electron.launch({ executablePath: electronPath, args: [...switches, mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

async function metrics(cdp: CDPSession): Promise<Record<string, number>> {
  const r = await cdp.send('Performance.getMetrics')
  return Object.fromEntries(r.metrics.map(m => [m.name, m.value]))
}

/** The numbered lines of a pane: exactly L000000..L<n-1>, each once, in order, then END once. 'ok' or what is wrong. */
async function complete(page: Page, id: string, n: number): Promise<string> {
  const text = await page.evaluate(id => window.__tether.text(id), id)
  const rows = text.match(/L\d{6}(?!\d)/g) ?? []
  if (rows.length !== n) return `${rows.length} numbered lines, expected ${n}`
  for (let i = 0; i < n; i++) if (rows[i] !== 'L' + String(i).padStart(6, '0')) return `row ${i} is ${rows[i]}`
  const ends = text.split(/^END$/m).length - 1
  return ends === 1 ? 'ok' : `END ${ends} times`
}

/**
 * Runs `act` (activate a tab or switch a desk) in the page and returns the ms until pane `id` holds END in its buffer and two
 * animation frames have passed (the frame that paints it). The buffer is read only while the xterm is mounted (reading it
 * mounts one). -1 when it never came within 30 s.
 */
const switchMs = (page: Page, act: 'tab' | 'desk', target: string, id: string): Promise<number> => page.evaluate(([act, target, id]) => new Promise<number>(r => {
  const t = window.__tether
  const t0 = performance.now()
  if (act === 'tab') t.activate(target); else t.switchDesk(target)
  const tick = (): void => {
    if (performance.now() - t0 > 30_000) { r(-1); return }
    if (t.termMounted(id) && /^END$/m.test(t.text(id))) { window.requestAnimationFrame(() => window.requestAnimationFrame(() => r(performance.now() - t0))); return }
    window.requestAnimationFrame(tick)
  }
  window.requestAnimationFrame(tick)
}), [act, target, id] as const)

async function measureOnce(c: Config, rep: number): Promise<Row> {
  const home = mkdtempSync(join(tmpdir(), 'tether-measure-'))
  writeFileSync(join(home, 'emit.cjs'), EMIT)
  // The producers print 1200+ lines: the scrollback (a preference, default 1000) must hold them all for the correctness check.
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ terminal: { scrollback: SCROLLBACK_RANGE.max } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  const row: Row = { config: c.name, rep }
  try {
    let page: Page
    ;({ app, page } = await launch(home, c))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1366, 768))
    const rendererPid = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find(x => /\/renderer\/index\.html(\?|$)/.test(x.webContents.getURL()))
      return w!.webContents.getOSProcessId()
    })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    await page.evaluate(() => { window.__cnt = {}; window.tether.onEvent(ev => { if (ev.t === 'data' && ev.slotId) window.__cnt[ev.slotId] = (window.__cnt[ev.slotId] ?? 0) + 1 }) })

    /** A running shell on the ACTIVE desk; it becomes that desk's active tab. */
    const shell = async (): Promise<string> => {
      const made = await page.evaluate(cwd => window.tether.request({ t: 'create', kind: 'shell', cwd, start: true }), home)
      assert.equal(made.t, 'ok', 'shell created')
      const id = made.slot!.slotId
      await page.evaluate(id => window.__tether.openSlot(id), id)
      await page.waitForFunction(id => window.__tether.slots().find(s => s.slotId === id)?.status === 'running', id, { timeout: 30_000 })
      return id
    }
    const type = (id: string, line: string): Promise<void> => page.evaluate(([id, data]) => window.tether.notice({ t: 'input', slotId: id, data }), [id, line + '\r'] as const)
    const emit = (id: string, n: number, ms: number): Promise<void> => type(id, `node "${join(home, 'emit.cjs')}" ${n} ${ms}`)

    // ---- the scenario: desk A holds K0..K2 (parked), P0 (producer, background tab) and V (in view); desk B holds K3..K5 and
    // P1..P4; desk C holds K6..K8 and P5..P9 (P9 last: the tab a switch to desk C shows). ----
    const deskA = await page.evaluate(() => window.__tether.activeDesk())
    const parked: string[] = []
    const producers: string[] = []
    for (let i = 0; i < 3; i++) parked.push(await shell())
    producers.push(await shell())
    const visible = await shell()
    const deskB = await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(d => window.__tether.switchDesk(d), deskB)
    for (let i = 0; i < 3; i++) parked.push(await shell())
    for (let i = 0; i < 4; i++) producers.push(await shell())
    const deskC = await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(d => window.__tether.switchDesk(d), deskC)
    for (let i = 0; i < 3; i++) parked.push(await shell())
    for (let i = 0; i < 5; i++) producers.push(await shell())
    assert.equal(parked.length + producers.length + 1, 20, '20 panes')
    await sleep(4000) // prompts
    // The parked panes: a burst of lines, then hibernated (the pane stays, stopped; its ring keeps the text).
    for (const id of parked) await emit(id, PARKED_LINES, 2)
    // Waited by the clock: with A on, a hidden pane's buffer does not follow its output, so it cannot be read for END here.
    await sleep(8000)
    for (const id of parked) await page.evaluate(id => window.tether.request({ t: 'stop', slotId: id, why: 'hibernate' }), id)
    await page.waitForFunction(ids => ids.every(id => ['exited', 'error'].includes(window.__tether.slots().find(s => s.slotId === id)?.status ?? '')), parked, { timeout: 30_000 })
    await page.evaluate(d => window.__tether.switchDesk(d), deskA)
    await page.evaluate(id => window.__tether.activate(id), visible)
    await page.waitForFunction(id => document.querySelector(`.panel[data-slot-id="${id}"]`)?.checkVisibility({ visibilityProperty: true }) === true, visible)
    await sleep(3000) // hiding is reported after 300 ms; B releases the parked panes out of view

    // ---- the measured stretch: 10 hidden producers, 60 s ----
    const cpu = (): Promise<number> => app!.evaluate(({ app }, pid) => app.getAppMetrics().find(p => p.pid === pid)?.cpu.cumulativeCPUUsage ?? 0, rendererPid)
    for (const id of producers) await emit(id, LINES, LINE_MS)
    const m0 = await metrics(cdp); const c0 = await cpu(); const n0 = await page.evaluate(() => ({ ...window.__cnt }))
    await sleep(SECONDS * 1000)
    const m1 = await metrics(cdp); const c1 = await cpu(); const n1 = await page.evaluate(() => ({ ...window.__cnt }))
    const span = m1.Timestamp! - m0.Timestamp!
    row.busyPct = (m1.TaskDuration! - m0.TaskDuration!) / span * 100
    row.cpuS = c1 - c0
    row.hiddenDataEvents = producers.reduce((n, id) => n + (n1[id] ?? 0) - (n0[id] ?? 0), 0)
    await sleep(3000) // every producer printed END

    // ---- memory and DOM after a forced GC ----
    await cdp.send('HeapProfiler.enable')
    await cdp.send('HeapProfiler.collectGarbage')
    await sleep(500)
    const mm = await metrics(cdp)
    row.heapMB = mm.JSHeapUsedSize! / 2 ** 20
    row.cdpNodes = mm.Nodes
    row.domElements = await page.evaluate(() => document.getElementsByTagName('*').length)
    row.termsMounted = await page.evaluate(() => window.__tether.termsMounted())
    const mem = await app.evaluate(({ app }, pid) => app.getAppMetrics().find(p => p.pid === pid)?.memory, rendererPid)
    row.privateMB = (mem?.privateBytes ?? 0) / 1024
    row.workingSetMB = (mem?.workingSetSize ?? 0) / 1024

    // ---- switches ----
    row.switchTabMs = await switchMs(page, 'tab', producers[0]!, producers[0]!)
    await sleep(500)
    row.correctTab = await complete(page, producers[0]!, LINES)
    row.switchDeskMs = await switchMs(page, 'desk', deskC, producers[9]!)
    await sleep(500)
    row.correctDesk = await complete(page, producers[9]!, LINES)
    await page.evaluate(d => window.__tether.switchDesk(d), deskA)
    await sleep(1000)
    row.switchParkedMs = await switchMs(page, 'tab', parked[0]!, parked[0]!)
    await sleep(500)
    row.correctParked = await complete(page, parked[0]!, PARKED_LINES)
  } catch (e) {
    row.error = (e as Error).message.split('\n')[0]
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    await stopPtyd(home).catch(e => console.error(String(e)))
    for (const d of daemons) await killOwned(d, { tree: true })
  }
  return row
}

const fmt = (v: number | undefined, d = 0): string => v === undefined || Number.isNaN(v) ? '-' : v.toFixed(d)
function stat(vals: number[], d: number): string {
  const v = vals.filter(x => Number.isFinite(x) && x >= 0).sort((a, b) => a - b) // -1: a switch that never painted (counted apart)
  if (!v.length) return '-'
  const med = v.length % 2 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2
  return v.length === 1 ? fmt(med, d) : `${fmt(med, d)} (${fmt(v[0], d)}..${fmt(v[v.length - 1], d)})`
}
const COLUMNS: [keyof Row, string, number][] = [
  ['busyPct', 'main thread busy %', 1], ['cpuS', 'renderer CPU s', 1], ['hiddenDataEvents', 'data events, hidden', 0],
  ['heapMB', 'JS heap MB', 1], ['privateMB', 'private MB', 0], ['workingSetMB', 'working set MB', 0],
  ['cdpNodes', 'CDP Nodes', 0], ['domElements', 'DOM elements', 0], ['termsMounted', 'xterms', 0],
  ['switchTabMs', 'switch tab ms', 0], ['switchDeskMs', 'switch desk ms', 0], ['switchParkedMs', 'switch parked ms', 0],
]

const rows: Row[] = []

test('build the app', () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(outDir, { recursive: true })
})

for (let rep = 1; rep <= REPS; rep++) {
  for (const c of CONFIGS) {
    test(`measure: ${c.name}, run ${rep}`, { timeout: 600_000 }, async () => {
      const r = await measureOnce(c, rep)
      rows.push(r)
      appendFileSync(join(outDir, 'canvas-medida.jsonl'), JSON.stringify({ at: new Date().toISOString(), seconds: SECONDS, ...r }) + '\n')
      console.log(JSON.stringify(r))
      assert.equal(r.error, undefined, `run failed: ${r.error}`)
    })
  }
}

test('table', () => {
  const lines = [
    `| config | ${COLUMNS.map(c => c[1]).join(' | ')} | correct (tab / desk / parked) |`,
    `|---|${COLUMNS.map(() => '---:').join('|')}|---|`,
  ]
  for (const c of CONFIGS) {
    const rs = rows.filter(r => r.config === c.name && !r.error)
    const ok = rs.map(r => `${r.correctTab} / ${r.correctDesk} / ${r.correctParked}`)
    const never = rs.reduce((n, r) => n + [r.switchTabMs, r.switchDeskMs, r.switchParkedMs].filter(x => x === -1).length, 0)
    const counts = [...new Set(ok)].map(k => `${ok.filter(x => x === k).length}x ${k}`).join('; ')
    lines.push(`| ${c.name} (n=${rs.length}) | ${COLUMNS.map(([k, , d]) => stat(rs.map(r => r[k] as number), d)).join(' | ')} | ${counts || '-'}${never ? `; ${never} switch(es) never painted in 30 s` : ''} |`)
  }
  const md = lines.join('\n') + '\n'
  writeFileSync(join(outDir, 'canvas-medida.table.md'), md)
  console.log('\n' + md)
})
