// Memory and rest of the pad "Issues" in the REAL app, hidden window, private home (Guga's rules: off costs zero, idle costs zero, hidden does not redraw,
// closed issues stay out of memory). Printed as MEMDIAG lines and one table; only what is a count by gesture is asserted, memory is printed:
//   A. the pad never opened (46 open / 380 closed seeded);
//   B. the pad open on the list; then 10 s at rest with it open: timers made, intervals made, repaints (DOM mutations inside the pad) -> asserted 0 intervals, 0 repaints;
//   C. the pad closed again (back to about A);
//   D. 5,000 open issues (second launch), the pad open, scroll from top to bottom: the rows kept in the DOM stay bounded (asserted);
//   E. the closed view opened and left: the closed summaries are let go (asserted: the pad holds 0 of them; heap printed against B).
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-pad-perf.test.ts   (the build is made before: npm run app:build; TETHER_* cleared)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { closeIssue } from '../../extensions/issues/rules.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

declare const window: any
declare const document: any
const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const r1 = (n: number): number => Math.round(n * 10) / 10
const ICON = 'button.sb-icon[data-pad="issues.list"]'

interface Row { phase: string; tabMB: number; appMB: number; heapMB: number; nodes: number; listeners: number; rows: string }
const table: Row[] = []

/** Seeds the store the daemon reads, by its own write path, before the app starts. */
async function seed(home: string, open: number, closed: number): Promise<void> {
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const store = openIssuesStore({ io: fsIo, home, flushMs: 60_000 })
  await store.ready
  const person = { id: 'user', name: 'Pessoa' }
  const ids: string[] = []
  const t0 = Date.now()
  for (let i = 1; i <= open + closed; i++) {
    // The first one made is the oldest touched: when more than the pad holds are open it is out of the held ones; only the search reaches it.
    const made = await store.create({ title: `Assunto ${i} da bateria de memória${i === 1 ? ' zumbibabel' : ''}`, person, tags: [`t${i % 7}`], description: `Descrição da issue ${i}.\n\nUm segundo parágrafo.` }, person)
    ids.push(made.issue.id)
  }
  for (const id of ids.slice(0, closed)) await store.actOnIssue(id, person, ({ issue }, stamp) => closeIssue(issue, 'fechada pela semeadura', stamp))
  await store.dispose()
  console.log(`SEED ${open} open + ${closed} closed in ${Math.round((Date.now() - t0) / 1000)} s`)
}

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page; errors: string[]; daemons: Owned[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
  env.TETHER_PIPE = uniquePipe(home)
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [join(root, 'app', 'dist', 'main.cjs')], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  const daemons = [await claim((await page.evaluate(() => window.__tether.connection()))?.pid, { cmdIncludes: daemonMain, what: 'tetherd' })]
  await page.setViewportSize({ width: 1300, height: 800 }).catch(() => {})
  return { app, page, errors, daemons }
}

/** The window's memory after a double GC (heap, DOM nodes, listeners) and the working set of the window's process and of the whole app. */
async function deep(app: ElectronApplication, page: Page, cdp: Awaited<ReturnType<ReturnType<Page['context']>['newCDPSession']>>, phase: string, rows = ''): Promise<Row> {
  await sleep(1500)
  await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage')
  const m = Object.fromEntries(((await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.map(x => [x.name, x.value]))
  const dom = (await cdp.send('Memory.getDOMCounters')) as { nodes: number; jsEventListeners: number }
  const procs = await app.evaluate(({ app }) => app.getAppMetrics().map(p => ({ type: p.type, pid: p.pid, ws: p.memory.workingSetSize })))
  const row: Row = {
    phase, tabMB: r1(procs.filter(p => p.type === 'Tab').reduce((n, p) => n + p.ws, 0) / 1024), appMB: r1(procs.reduce((n, p) => n + p.ws, 0) / 1024),
    heapMB: r1(m.JSHeapUsedSize! / 1048576), nodes: dom.nodes, listeners: dom.jsEventListeners, rows,
  }
  console.log(`MEMDIAG ${phase} heapUsedMB=${row.heapMB} nodes=${row.nodes} listeners=${row.listeners} | ${procs.map(p => `${p.type}#${p.pid}:ws${Math.round(p.ws / 1024)}`).join(' ')}`)
  table.push(row)
  return row
}

test('issues pad memory: never opened, open, closed again, 5,000 open scrolled, closed view left; and the rest with the pad open', { timeout: 1_800_000 }, async () => {
  // ---- launch 1: 46 open / 380 closed -------------------------------------------------------------------------------------------------
  const home = tempHome()
  await seed(home, 46, 380)
  const l1 = await launch(home)
  try {
    const { app, page, errors } = l1
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const view = (): Promise<any> => page.evaluate(() => window.__tether.ext.issues.issuesPad())
    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(100) }
    }
    await page.waitForSelector(ICON, { timeout: 30_000 })
    await sleep(3000)
    assert.equal(await view(), undefined, 'A: the pad was never opened: no view exists')
    await deep(app, page, cdp, 'A pad never opened (46 open/380 closed)')

    // ---- B. open, then the rest ----------------------------------------------------------------------------------------------------
    await page.click(ICON)
    await page.waitForSelector('.ip-pad .ip-row')
    await until(async () => (await view())?.open === 46, 20_000, 'the pad to hold the 46 open issues')
    const domRows = (): Promise<number> => page.evaluate(() => document.querySelectorAll('.ip-pad [data-key]').length)
    await deep(app, page, cdp, 'B pad open on the list', `${await domRows()} rows`)
    await page.evaluate(() => {
      const c = { timeouts: 0, intervals: 0, raf: 0, mutations: 0, sites: {} as Record<string, number> }
      const w = window as any
      const st = w.setTimeout, si = w.setInterval, raf = w.requestAnimationFrame
      // Whoever asked: the first frame outside this wrapper.
      const site = (k: string): void => { const f = (new Error().stack ?? '').split('\n')[3]?.trim().replace(/^at /, '').slice(0, 110) ?? '?'; const key = `${k} ${f}`; c.sites[key] = (c.sites[key] ?? 0) + 1 }
      w.setTimeout = (...a: unknown[]) => { c.timeouts++; site('timeout'); return st(...a) }
      w.setInterval = (...a: unknown[]) => { c.intervals++; site('interval'); return si(...a) }
      w.requestAnimationFrame = (cb: unknown) => { c.raf++; site('raf'); return raf(cb) }
      const mo = new MutationObserver(rs => { c.mutations += rs.length })
      mo.observe(document.querySelector('.ip-pad'), { subtree: true, childList: true, attributes: true, characterData: true })
      w.__rest = { c, stop: () => { mo.disconnect(); w.setTimeout = st; w.setInterval = si; w.requestAnimationFrame = raf } }
    })
    await sleep(10_000)
    const rest = await page.evaluate(() => { const r = (window as any).__rest; r.stop(); return { ...r.c } })
    console.log(`REST 10 s with the pad open: timeouts made ${rest.timeouts}, intervals made ${rest.intervals}, rAF requested ${rest.raf}, DOM mutations in the pad ${rest.mutations}`)
    for (const [k, n] of Object.entries(rest.sites as Record<string, number>).sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`REST site ${n}x ${k}`)
    assert.equal(rest.intervals, 0, 'no interval is made while the pad rests')
    assert.equal(rest.mutations, 0, 'the pad repaints nothing while it rests')

    // ---- C. close it again -----------------------------------------------------------------------------------------------------------
    // "Fechar a prancheta" (the X): the side bar keeps the view hidden (it is not drawn again until shown), so what stays is the view's own data.
    await page.locator('.pad-close').first().click()
    await until(async () => (await page.locator('.ip-pad:visible').count()) === 0, 15_000, 'the pad to be hidden')
    await deep(app, page, cdp, 'C pad closed again (view kept hidden)', `view ${(await view()) === undefined ? 'let go' : 'kept hidden'}`)

    // ---- E. the closed view opened and left -----------------------------------------------------------------------------------------
    await page.click(ICON)
    await page.waitForSelector('.ip-pad .ip-row')
    await until(async () => (await view())?.open === 46, 20_000, 'the pad to hold the 46 open issues again')
    await page.click('.ip-foot')
    await page.waitForSelector('.ip-closed .ip-row')
    await until(async () => (await view()).closedHeld > 0, 15_000, 'the closed summaries to load')
    const held = (await view()).closedHeld
    await deep(app, page, cdp, 'E1 closed view open', `${held} closed held, ${await domRows()} rows`)
    await page.locator('.pad-crumb-back').first().click()
    await until(async () => (await view()).mode === 'list', 10_000, 'the ‹ to leave the closed view')
    assert.equal((await view()).closedHeld, 0, 'E: leaving the closed view lets the closed summaries go')
    await deep(app, page, cdp, 'E2 closed view left', `${(await view()).closedHeld} closed held`)
    const bad = errors.filter(e => !/ResizeObserver loop/.test(e))
    assert.deepEqual(bad, [], `no error in the page: ${bad.join('\n')}`)
  } finally {
    await killElectron(l1.app, root).catch(e => console.error(String(e)))
    for (const d of l1.daemons.splice(0)) await killOwned(d, { tree: true })
  }

  // ---- launch 2: D. 5,000 open ---------------------------------------------------------------------------------------------------------
  const home2 = tempHome()
  await seed(home2, 5000, 0)
  const l2 = await launch(home2)
  try {
    const { app, page, errors } = l2
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const view = (): Promise<any> => page.evaluate(() => window.__tether.ext.issues.issuesPad())
    await page.waitForSelector(ICON, { timeout: 30_000 })
    await page.click(ICON)
    await page.waitForSelector('.ip-pad .ip-row', { timeout: 60_000 })
    // The pad reads at most MAX_PAGES x PAGE = 2,000 open issues (pad.ts load): what it holds is printed.
    const end = Date.now() + 60_000
    while (((await view())?.open ?? 0) < 2000) { if (Date.now() > end) throw new Error(`timed out waiting for the pad to hold its 2000 open (holds ${(await view())?.open})`); await sleep(200) }
    console.log(`D the pad holds ${(await view()).open} of the 5000 open issues`)
    // The cut is said: one line with the shown count and the daemon's true total; the group heads do not claim a count they cannot know.
    const cutLine = 'Mostrando as 2.000 mexidas por último de 5.000 abertas. A busca olha todas.'
    const tCut = Date.now()
    while ((await view()).cut !== cutLine) { if (Date.now() > tCut + 20_000) throw new Error(`timed out waiting for the cut line (is: "${(await view()).cut}")`); await sleep(100) }
    const heads = (await view()).groupCounts as string[]
    console.log(`D cut line: "${(await view()).cut}"; group heads: ${heads.join(' ')}`)
    assert.ok(heads.length > 0 && heads.every(h => h.endsWith('+')), `a cut list's group heads say "N+": ${heads.join(' ')}`)
    assert.equal(await page.locator('.ip-cut:visible').textContent(), cutLine, 'the line is on the screen')
    // A search for a title only beyond the first 2,000 asks the daemon and finds it.
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.ip-list .ip-row')].some(r => /zumbibabel/.test(r.textContent ?? ''))), false, 'the title is not among the rows the pad holds')
    await page.locator('.ip-pad .ip-q').first().fill('zumbibabel')
    const tFind = Date.now()
    for (;;) {
      const found = await page.evaluate(() => [...document.querySelectorAll('.ip-list .ip-row')].some(r => /zumbibabel/.test(r.textContent ?? '')))
      if (found) break
      if (Date.now() > tFind + 20_000) throw new Error(`timed out waiting for the search to find the title beyond the first 2000 (holds ${(await view()).hitsHeld} answers)`)
      await sleep(100)
    }
    const found = await view()
    console.log(`D search "zumbibabel": found after ${Date.now() - tFind} ms, daemon answers held ${found.hitsHeld}, cut line "${found.cut}"`)
    assert.equal(found.hitsHeld, 1, 'the daemon answered the one issue that has the word')
    assert.equal(found.cut, '', 'a complete answer carries no cut line')
    await page.locator('.ip-pad .ip-qx').first().click()
    await sleep(300)
    // Scroll top -> bottom in steps of 80% of the viewport; the rows kept in the DOM are counted at each stop.
    const sc = await page.evaluate(async () => {
      const box = document.querySelector('.ip-list .ip-scroll') as any
      let max = 0, stops = 0
      const total = () => document.querySelectorAll('.ip-list [data-key]').length
      const step = Math.max(1, Math.floor(box.clientHeight * 0.8))
      for (let y = 0; y <= box.scrollHeight; y += step) {
        box.scrollTop = y
        await new Promise(r => setTimeout(r, 40))
        stops++
        max = Math.max(max, total())
        if (stops > 3000) break
      }
      return { max, stops, height: box.scrollHeight, view: box.clientHeight, atEnd: Math.abs(box.scrollTop + box.clientHeight - box.scrollHeight) < 4, items: (window as any).__tether.ext.issues.issuesPad().items.length }
    })
    console.log(`D scroll: ${sc.stops} stops over ${sc.height}px (viewport ${sc.view}px), items in the list model ${sc.items}, most rows in the DOM ${sc.max}, reached the end ${sc.atEnd}`)
    assert.ok(sc.stops > 5, `the list is tall enough to scroll (${sc.height}px)`)
    assert.ok(sc.max <= 80, `the rows in the DOM stay bounded while 5,000 issues scroll: ${sc.max}`)
    await deep(app, page, cdp, 'D 5,000 open, scrolled to the end', `${sc.max} rows max, ${sc.items} items`)
    const bad = errors.filter(e => !/ResizeObserver loop/.test(e))
    assert.deepEqual(bad, [], `no error in the page: ${bad.join('\n')}`)
  } finally {
    await killElectron(l2.app, root).catch(e => console.error(String(e)))
    for (const d of l2.daemons.splice(0)) await killOwned(d, { tree: true })
  }

  const w = (s: string, n: number): string => s.padEnd(n)
  console.log(`\nMEMORY TABLE (hidden window; working set in MB, heap after a double GC)\n${w('phase', 46)}${w('tab MB', 9)}${w('app MB', 9)}${w('heap MB', 9)}${w('nodes', 8)}${w('listeners', 11)}rows\n${table.map(r => `${w(r.phase, 46)}${w(String(r.tabMB), 9)}${w(String(r.appMB), 9)}${w(String(r.heapMB), 9)}${w(String(r.nodes), 8)}${w(String(r.listeners), 11)}${r.rows}`).join('\n')}\n`)
})
