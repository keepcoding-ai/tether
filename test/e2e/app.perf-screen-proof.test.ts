// Proof of the "Desempenho" screen (extensions/perf-screen) with data COLLECTED by a real tether, never written by the test: a
// private TETHER_HOME, TETHER_PIPE and TETHER_USER_DIR, the three rulers writing every 5 s instead of every minute (their own
// knobs), three terminals running real programs and real stops of the window, of the app's main process and of tetherd.
//   1. the rulers write while the screen is closed, and the closed screen asks nothing;
//   2. the top, the chart, the parts, the programs of the tabs and the freezes say what the files on disk say;
//   3. a tab that floods its terminal is in the list with its name; if it stopped tetherd for half a second, the freeze names it;
//   4. the screen only shows: no control that acts on anything;
//   5. "Detalhes técnicos" starts closed and asks for the ruler only while open;
//   6. app closed and opened again: the same freezes, read back from disk;
//   7. closed again, it asks nothing.
// Not proved here, because minutes of real use do not give it: hours of history, "Computador ocupado", and a freeze that names a
// tab (the flood of one terminal is handled in stretches of some 10 ms, far from the half second of a freeze). The pure rules
// of those are in the unit tests. Takes about seven minutes. Screenshots go to TETHER_SHOT_DIR (default test/e2e/artifacts): perf-proof-*.png.
// The private home and user folders stay in the system temp folder (their path is printed): they are the evidence.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Freeze = { id: string; duration: string; who: string; cause: string }
type Model = {
  state: string; top: Record<'now' | 'nowSub' | 'who' | 'whoSub' | 'last' | 'lastSub', string>
  chart: { series: Array<{ t: number; window: number; service: number; gpu: number; rest: number }>; freezes: unknown[] } | null
  parts: Array<{ id: string; name: string; now: string }>; freezeSub: string; freezes: Freeze[]; tabSub: string; tabs: Array<{ id: string; name: string; now: string }>
}
type Snap = { polls: number; polling: boolean; model: Model | null; tech: { open: boolean; polls: number; polling: boolean; model: { state: string } | null } }
type Hooks = { connection(): { connected: boolean; pid?: number } | undefined; perfScreen(): Snap[]; openSlot(id: string): Promise<void>; text(id: string): string }
type Slot = { slotId: string; memoryMB?: number }
declare const window: { __tether: Hooks; tether: { request(r: object): Promise<{ t: string; message?: string; slot?: Slot; slots?: Slot[] }> }; innerWidth: number }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-perfproof-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const SHOTS = process.env.TETHER_SHOT_DIR ?? join(root, 'test', 'e2e', 'artifacts')
const RULER_MS = 5000
const BUILDER = 'Compilador do site'
const NOISY = 'Registro barulhento'
const CALM = 'Servidor da loja'

// The programs of the tabs: real processes with real memory and real output.
const PROGRAMS: Record<string, string> = {
  // Grows by 40 MB every 10 s up to 480 MB.
  [BUILDER]: "const kept = []; const grow = () => { if (kept.length < 12) kept.push(Buffer.alloc(40 * 1024 * 1024, kept.length + 1)); console.log('modulos compilados:', kept.length) }; grow(); setInterval(grow, 10000)\n",
  // Heavy, coloured output for 60 s, then quiet.
  [NOISY]: "const end = Date.now() + 60000; let n = 0; const line = () => '\\x1b[3' + (n % 8) + 'm' + (n++) + ' GET /produtos/' + (n * 7919 % 10007) + ' 200 \\x1b[0m' + 'x'.repeat(60) + '\\r\\n'; const go = () => { if (Date.now() > end) { console.log('fim do registro'); setInterval(() => {}, 1e6); return } let s = ''; for (let i = 0; i < 400; i++) s += line(); process.stdout.write(s, () => setImmediate(go)) }; go()\n",
  [CALM]: "console.log('servidor pronto'); setInterval(() => {}, 1e6)\n",
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
async function until(what: string, fn: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { if (await fn()) return; await sleep(200) }
  assert.fail(`never: ${what}`)
}
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string, userDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  Object.assign(env, {
    TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_USER_DIR: userDir, TETHER_E2E_HIDDEN: '1',
    TETHER_PERF_PERSIST_MS: String(RULER_MS), TETHER_APP_PERF_EVERY_MS: String(RULER_MS), // tetherd and its terminal host; the app
    TETHER_TEST_BLOCK: '1', // tetherd accepts the request that really holds its loop
  })
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 1000))
  return { app, page }
}

/** Counts, in the main process, the questions the screen asks. */
async function countAsks(app: ElectronApplication): Promise<() => Promise<{ history: number; perf: number }>> {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
    const asks = (globalThis as unknown as { __asks: Record<string, number> }).__asks = { 'perf:history': 0, 'perf:get': 0 }
    for (const ch of Object.keys(asks)) {
      const real = handlers.get(ch)!
      handlers.set(ch, (...a) => { asks[ch as keyof typeof asks]!++; return real(...a) })
    }
  })
  return () => app.evaluate(() => { const a = (globalThis as unknown as { __asks: Record<string, number> }).__asks; return { history: a['perf:history']!, perf: a['perf:get']! } })
}

const snap = async (page: Page): Promise<Snap | undefined> => (await page.evaluate(() => window.__tether.perfScreen()))[0]
async function openScreen(page: Page): Promise<void> {
  await page.click('#btn-menu')
  await page.waitForSelector('#app-menu:not([hidden])')
  await page.click('#app-menu > li.sub[data-submenu="tools"]')
  await page.click('#app-menu li[data-command="perf.show"]')
  await page.waitForSelector('#peek .perf-pane')
  await page.click('#peek .peek-open')
  await page.waitForSelector('#peek', { state: 'hidden' })
  await page.waitForSelector('.tether-tab[data-pane-type="perf"]')
}
async function closeScreen(page: Page): Promise<void> {
  await page.hover('.tether-tab[data-pane-type="perf"]')
  await page.click('.tether-tab[data-pane-type="perf"] [aria-label="Fechar desempenho"]')
  await until('the screen is closed', async () => (await snap(page)) === undefined)
}

// ---------- what is on disk, read here on its own ----------
type AppLine = { t: number; procs: Array<{ type: string; privateMB: number; view?: string }>; totalCpuPct?: number }
type Incident = { t: number; kind: string; data?: { maxMs?: number; ms?: number; label?: string; slotId?: string; cpuMs?: number; machinePct?: number } }
type DaemonLine = { t: number; mem: { rss: number }; slotMem?: Record<string, number>; incidents?: Incident[] }
type StallLine = { t: number; main: Incident[]; window: Array<{ at: number; kind: string; ms: number }> }
function lines<T>(home: string, name: string): T[] {
  const path = join(home, 'perf', `${name}.jsonl`)
  if (!existsSync(path)) return []
  const text = readFileSync(path, 'utf8')
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(l => JSON.parse(l) as T)
}
/** '1,2 GB' or '345 MB' in MB. */
function mbOf(text: string): number {
  const m = /^(\d+(?:,\d+)?) (MB|GB)$/.exec(text)
  assert.ok(m, `a memory on screen: ${text}`)
  return Number(m[1]!.replace(',', '.')) * (m[2] === 'GB' ? 1024 : 1)
}
type Range = { min: number; max: number }
/** The parts as the ruler files of the last three minutes have them (the screen shows the peak of its last minute): lowest and highest MB. */
function partsOnDisk(home: string): Record<string, Range> {
  const since = Date.now() - 3 * 60_000
  const out: Record<string, Range> = {}
  const add = (part: string, mb: number): void => { const r = out[part] ??= { min: mb, max: mb }; r.min = Math.min(r.min, mb); r.max = Math.max(r.max, mb) }
  for (const who of ['tetherd', 'ptyd'] as const) for (const l of lines<DaemonLine>(home, who)) if (l.t >= since) add(who, l.mem.rss)
  for (const l of lines<AppLine>(home, 'app')) {
    if (l.t < since) continue
    const sums: Record<string, number> = {}
    for (const p of l.procs) { const o = p.type === 'Browser' ? 'main' : p.type === 'GPU' ? 'gpu' : p.type === 'Tab' ? (p.view === 'window' ? 'window' : 'pages') : 'utility'; sums[o] = (sums[o] ?? 0) + p.privateMB }
    for (const [part, mb] of Object.entries(sums)) add(part, mb)
  }
  return out
}
/** 60 MB of slack only where the text is in GB with one decimal. */
const within = (what: string, text: string, r: Range | undefined): void => {
  const mb = mbOf(text), slack = text.endsWith('GB') ? 60 : 1
  assert.ok(r && mb >= r.min - slack && mb <= r.max + slack, `${what}: the screen says ${text} and the disk ${JSON.stringify(r)}`)
}

test('app perf screen, with collected data: memory over time, who spends it, real freezes that outlive the app, nothing asked while closed', async t => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-perfproof-home-'))
  const userDir = mkdtempSync(join(tmpdir(), 'tether-perfproof-user-'))
  t.diagnostic(`evidence kept: ${home} and ${userDir}`)
  mkdirSync(SHOTS, { recursive: true })
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, userDir))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const began = Date.now()
    let asks = await countAsks(app)

    // ---------- three tabs, three real programs, started by typing in them ----------
    const ids: Record<string, string> = {}
    for (const [i, name] of [BUILDER, CALM, NOISY].entries()) {
      const script = join(home, `programa-${i}.mjs`)
      writeFileSync(script, PROGRAMS[name]!)
      const r = await page.evaluate(q => window.tether.request(q), { t: 'create', kind: 'shell', cwd: home, name, start: true })
      assert.ok(r.slot, `the shell ${name} was created: ${JSON.stringify(r)}`)
      const id = ids[name] = r.slot.slotId
      await until(`${name} is known`, () => page.evaluate(x => window.tether.request({ t: 'list' }).then(l => !!l.slots?.some(s => s.slotId === x)), id))
      await sleep(500)
      await page.evaluate(x => window.__tether.openSlot(x), id)
      await until(`${name} has a prompt`, async () => (await page.evaluate(x => window.__tether.text(x), id)).includes('>'), 30_000)
      // On a busy machine the pane may still be coming up: the keys go only once its terminal has the focus.
      const input = `.panel[data-slot-id="${id}"] .xterm-helper-textarea`
      await until(`${name} has the focus`, async () => { await page.locator(input).focus(); await sleep(300); return page.evaluate(`document.activeElement === document.querySelector('${input}')`) as Promise<boolean> }, 30_000)
      await page.keyboard.type(`node programa-${i}.mjs`) // the shell starts in this folder
      await until(`${name} shows what was typed`, async () => (await page.evaluate(x => window.__tether.text(x), id)).includes(`programa-${i}.mjs`), 30_000)
      await page.keyboard.press('Enter')
      await until(`${name} runs`, async () => /modulos compilados|servidor pronto|GET \/produtos/.test(await page.evaluate(x => window.__tether.text(x), id)), 30_000)
    }
    await sleep(62_000) // the flood, its tab in front
    await until('the flood ended', async () => (await page.evaluate(x => window.__tether.text(x), ids[NOISY]!)).includes('fim do registro'), 60_000)

    // ---------- real stops, far enough apart to be one freeze each ----------
    const hold = "(() => { const end = performance.now() + 1400; while (performance.now() < end); })()"
    const stops: Record<'window' | 'main' | 'tetherd', number> = { window: 0, main: 0, tetherd: 0 }
    stops.window = Date.now()
    await page.evaluate(`setTimeout(() => ${hold}, 0)`)
    await sleep(6000)
    stops.main = Date.now()
    await app.evaluate(() => { setTimeout(() => { const end = Date.now() + 1200; while (Date.now() < end); }, 0) })
    await sleep(6000)
    stops.tetherd = Date.now()
    const held = await page.evaluate(() => window.tether.request({ t: 'debug-block', ms: 1700 }))
    assert.equal(held.t, 'ok', JSON.stringify(held))
    await sleep(6000)

    // ---------- 1. closed: the rulers write, the screen asks nothing ----------
    await until('memory of the three programs on disk', async () => { const m = lines<DaemonLine>(home, 'tetherd').at(-1)?.slotMem ?? {}; return Object.values(ids).every(i => (m[i] ?? 0) > 0) }, 90_000)
    await until('five minutes of history', async () => Date.now() - began > 5.2 * 60_000, 6 * 60_000)
    assert.deepEqual(await asks(), { history: 0, perf: 0 }, 'nobody asked while the screen was closed')
    const written = { app: lines<AppLine>(home, 'app').length, tetherd: lines<DaemonLine>(home, 'tetherd').length, ptyd: lines<DaemonLine>(home, 'ptyd').length }
    t.diagnostic(`lines written with the screen closed: ${JSON.stringify(written)}`)
    for (const [who, n] of Object.entries(written)) assert.ok(n >= 40, `${who} wrote every ${RULER_MS} ms: ${n} lines`)

    // ---------- 2. what the person reads against what is on disk ----------
    await openScreen(page)
    await page.click('.perf-seg button[data-hours="1"]')
    await until('the screen is ready, over one hour', async () => (await snap(page))?.model?.state === 'ready' && (await page.locator('.perf-parts [data-delta]').innerText()) === 'em 1 h')
    const m = (await snap(page))!.model!
    t.diagnostic(`top: ${JSON.stringify(m.top)}`)
    t.diagnostic(`parts: ${m.parts.map(p => `${p.name} ${p.now}`).join(' · ')}`)
    t.diagnostic(`tabs: ${m.tabs.map(x => `${x.name} ${x.now}`).join(' · ')} (${m.tabSub})`)
    t.diagnostic(`freezes: ${m.freezeSub} ${m.freezes.map(f => `[${f.duration} ${f.who}: ${f.cause}]`).join(' ')}`)
    const disk = partsOnDisk(home)
    for (const p of m.parts) within(p.name, p.now, disk[p.id])
    const ranges = Object.values(disk)
    within('the total', m.top.now, { min: ranges.reduce((a, r) => a + r.min, 0), max: ranges.reduce((a, r) => a + r.max, 0) })
    const quiet = lines<AppLine>(home, 'app').slice(-13, -1).map(l => l.totalCpuPct ?? 0)
    t.diagnostic(`CPU of the whole app with the screen closed, last minute, % of one core: ${quiet.join(' ')}`)
    const lead = [...m.parts].sort((a, b) => mbOf(b.now) - mbOf(a.now))[0]!
    assert.equal(m.top.who, lead.name)
    const drawn = m.chart!.series.filter(p => p.window > 0)
    assert.ok(drawn.length >= 5, `minutes with a reading on the chart: ${drawn.length}`)
    assert.ok(new Set(drawn.map(p => p.window + p.service + p.gpu + p.rest)).size >= 3, 'the memory moves over time')
    assert.equal(await page.locator('.perf-chart svg path').count(), 4)

    // ---------- 3. the names ----------
    assert.deepEqual(m.tabs.map(x => x.name).sort(), [BUILDER, CALM, NOISY].sort())
    assert.equal(m.tabs[0]!.name, BUILDER, 'the program that took the most memory is first')
    assert.ok(mbOf(m.tabs[0]!.now) >= 400, `and its memory is what it really allocated: ${m.tabs[0]!.now}`)
    const at = (where: string, from: number): Freeze | undefined => m.freezes.find(f => { const [ms, w] = f.id.split(':'); return w === where && Number(ms) >= from - 500 && Number(ms) <= from + 5000 })
    const secs = (f: Freeze | undefined): number => Number(f?.duration.replace(',', '.').replace(' s', ''))
    const mine = { window: at('window', stops.window), main: at('main', stops.main), tetherd: at('tetherd', stops.tetherd) }
    t.diagnostic(`provoked: ${JSON.stringify(mine)}`)
    assert.ok(secs(mine.window) >= 1.2, 'the stop of the window is there, with its length')
    assert.equal(mine.window!.who, 'Janela')
    assert.ok(secs(mine.main) >= 1, 'the stop of the main process is there') // without a name: nothing in the main process is labelled
    assert.ok(secs(mine.tetherd) >= 1.5, 'the stop of tetherd is there')
    assert.equal(mine.tetherd!.who, 'Serviço do tether')
    assert.equal(await page.locator('.perf-freeze').count(), Math.min(7, m.freezes.length))
    assert.match(m.top.last, /^(há \d+ min|agora mesmo), por \d+,\d s$/)
    assert.equal(m.top.last.split('por ')[1], m.freezes[0]!.duration, 'the last freeze on top is the first of the list')
    // One stop seen by two measures should be one freeze: the pairs of the same process whose time overlaps, told and not judged.
    const spans = m.freezes.map(f => { const [ms, w] = f.id.split(':'); return { f, w, from: Number(ms) - secs(f) * 1000, to: Number(ms) } })
    const twice = spans.flatMap((a, i) => spans.slice(i + 1).filter(b => a.w === b.w && a.from < b.to && b.from < a.to).map(b => `${a.f.duration} ${a.f.cause} + ${b.f.duration} ${b.f.cause}`))
    t.diagnostic(`overlapping freezes of one process: ${twice.length ? twice.join(' | ') : 'none'}`)
    const lags = lines<DaemonLine>(home, 'tetherd').flatMap(l => l.incidents ?? []).filter(i => i.kind === 'loop-lag')
    const blamed = lags.filter(i => i.data?.slotId === ids[NOISY])
    t.diagnostic(`tetherd's late loops: ${lags.length}, blamed on the noisy tab: ${blamed.length}; longest: ${JSON.stringify([...lags].sort((a, b) => b.data!.maxMs! - a.data!.maxMs!).slice(0, 5).map(i => i.data))}`)
    if (blamed.some(i => i.data!.maxMs! >= 500)) assert.ok(m.freezes.some(f => f.cause.includes(NOISY)), 'the freeze says the name of the tab')

    // ---------- 4. it only shows ----------
    const controls = await page.locator('.perf-pane button:visible, .perf-pane input, .perf-pane select, .perf-pane a, .perf-pane summary').allInnerTexts()
    assert.ok(controls.every(c => /^(1 hora|6 horas|24 horas|Detalhes técnicos|Ver |Mostrar )/.test(c.trim())), `controls: ${controls.join(' | ')}`)

    // ---------- 5. the details ----------
    assert.equal(await page.locator('.perf-tech').getAttribute('open'), null, 'the details start closed')
    assert.equal((await asks()).perf, 0)
    const resize = async (w: number, h: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, z) => { const win = BrowserWindow.getAllWindows()[0]!; win.unmaximize(); win.setContentSize(z.w, z.h) }, { w, h })
      await page.waitForFunction(x => Math.abs(window.innerWidth - x) <= 1, w)
      await sleep(500)
    }
    const theme = async (scheme: 'dark' | 'light'): Promise<void> => {
      await page.click('#btn-theme')
      await page.click(`#ctx-menu li[data-row-id="theme.${scheme}"]`)
      await page.waitForFunction(s => (globalThis as unknown as { document: { documentElement: { dataset: Record<string, string> } } }).document.documentElement.dataset.theme === s, scheme)
      await sleep(400)
    }
    const shot = (name: string): Promise<unknown> => page.screenshot({ path: join(SHOTS, `perf-proof-${name}.png`) })
    for (const scheme of ['dark', 'light'] as const) {
      await resize(1280, 1000)
      await theme(scheme)
      await page.evaluate("document.querySelector('.perf-pane').scrollTop = 0")
      await shot(`wide-${scheme}`)
      await page.evaluate("document.querySelector('.perf-tabs').scrollIntoView({ block: 'end' })")
      await shot(`wide-${scheme}-tabs`)
      await page.click('.perf-tech summary')
      await until('the ruler answered', async () => (await snap(page))!.tech.model?.state === 'ready')
      await page.evaluate("document.querySelector('.perf-tech').scrollIntoView()")
      await sleep(400)
      await shot(`wide-${scheme}-details`)
      await page.click('.perf-tech summary')
      await until('the ruler is left alone', async () => !(await snap(page))!.tech.polling)
      await resize(560, 1000)
      await page.evaluate("document.querySelector('.perf-pane').scrollTop = 0")
      await shot(`narrow-${scheme}`)
      await page.evaluate("document.querySelector('.perf-pane').scrollTop = 1e6")
      await shot(`narrow-${scheme}-end`)
    }
    await resize(1280, 1000)
    await page.evaluate("document.querySelector('.perf-pane').scrollTop = 0")
    await page.click('.perf-seg button[data-hours="6"]') // what the person meets first
    await until('the six hours', async () => (await page.locator('.perf-parts [data-delta]').innerText()) === 'em 6 h')
    await shot('wide-light-6h')
    await page.click('.perf-seg button[data-hours="1"]')
    await until('the hour again', async () => (await page.locator('.perf-parts [data-delta]').innerText()) === 'em 1 h')

    // ---------- 6. the app goes away and comes back ----------
    const told = (await snap(page))!.model!.freezes
    await killElectron(app, root)
    app = undefined
    await sleep(3000)
    ;({ app, page } = await launch(home, userDir))
    asks = await countAsks(app)
    if (await snap(page)) await closeScreen(page) // a desk comes back with its tabs
    await openScreen(page)
    await page.click('.perf-seg button[data-hours="1"]')
    await until('the screen is ready again', async () => (await snap(page))?.model?.state === 'ready')
    const after = (await snap(page))!.model!
    t.diagnostic(`after reopening: ${after.freezeSub}`)
    for (const f of told) assert.deepEqual(after.freezes.find(x => x.id === f.id), f, `the freeze ${f.id} came back from disk`)
    await page.evaluate("document.querySelector('.perf-pane').scrollTop = 0")
    await shot('reopened')

    // ---------- 7. closed again ----------
    await closeScreen(page)
    await sleep(1000)
    const before = await asks()
    assert.ok(before.history > 0, 'open, it did ask')
    const linesBefore = lines<AppLine>(home, 'app').length
    await sleep(33_000) // more than its own period (30 s)
    assert.deepEqual(await asks(), before, 'closed, nothing is asked')
    assert.ok(lines<AppLine>(home, 'app').length > linesBefore, 'and the ruler goes on writing')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
  }
})
