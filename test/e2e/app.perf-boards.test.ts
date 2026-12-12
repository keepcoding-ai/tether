// E2E of what the issue board costs the app (extensions/boards): the board must not take resources from the agents' sessions.
// The REAL app (private home and pipe, hidden window, the app's own tetherd, no LLM) with six desks and about 200 panes; counts, not times
// (times are printed, never asserted). One launch, in this order:
//   M0. memory BEFORE any board: every process of the app (Electron's own metrics) and tetherd, after a garbage collection of the window;
//   A0. the window at rest with NO board open: the timers made and fired, the animation frames, the fetches and the requests of the window
//       to tetherd counted over a few seconds (the baseline: what the app does by itself);
//   M1. ten boards opened (spread over the desks, one tab each); memory AFTER;
//   A1. the same window at rest with a board in view: the board adds no timer, no frame, no fetch and no request (nothing polls), and no
//       timer made or fired by the board's own code exists;
//   B.  a board that is out of view does not redraw when an issue changes: first with another TAB in front of it, then on another DESK;
//       not a node of it changes, no card is built, no reading is asked, and no request of the boards leaves the window; shown again it
//       reads ONCE and the change is there (a control proves the same change DOES redraw a board in view, so the count can fail);
//   C.  tetherd keeps ONE listener on the issues' changes however many boards are watched: its count (read from outside the process by a
//       probe loaded only into tetherd, boards-daemon-probe.cjs) with no board watched, one watched, ten watched, and none again.
// Run alone: node --test test/e2e/app.perf-boards.test.ts   (one E2E at a time: the build is remade; BOARDS_PERF_KEEP=1 keeps the home)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CDPSession, ElectronApplication, Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { ask, build, daemonMain, follow, freeRamGB, launch, Owner, root, seedIssue, sleep, snap, stageNow, writeSettings, type Seed } from './boards-kit.ts'

declare const window: any
declare const document: any

const DESKS = 6
const PANES = 200
const BOARDS = 10
const REST_S = 5
const PROBE = join(root, 'test', 'e2e', 'boards-daemon-probe.cjs').replace(/\\/g, '/')

// Runs in the page before any app code: every timer, frame, fetch and XHR is recorded with the stack that made it, and (for a timer)
// each time it fires; nothing is kept while `on` is false except the creation site of the timer (to name who fires).
const COUNTER_SCRIPT = `(() => {
  const c = window.__cnt = { on: false, made: [], fired: [], frames: 0, fetches: 0 };
  const site = () => String(new Error().stack || '').split('\\n').slice(3, 9).map(l => l.trim()).join(' | ');
  const wrapTimer = (name) => {
    const native = window[name];
    window[name] = function (fn, ...rest) {
      const s = site();
      if (c.on) c.made.push([name, s]);
      if (typeof fn !== 'function') return native.call(this, fn, ...rest);
      return native.call(this, function (...a) { if (c.on) c.fired.push([name, s]); return fn.apply(this, a) }, ...rest);
    };
  };
  wrapTimer('setTimeout'); wrapTimer('setInterval');
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = function (fn) { const s = site(); if (c.on) c.made.push(['raf', s]); return raf.call(this, function (t) { if (c.on) c.fired.push(['raf', s]); return fn(t) }) };
  const f = window.fetch;
  window.fetch = function (...a) { if (c.on) c.fetches++; return f.apply(this, a) };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (...a) { if (c.on) c.fetches++; return open.apply(this, a) };
})()`

interface Count { made: number; fired: number; boardMade: number; boardFired: number; fetches: number; requests: number; boardRequests: number; byKind: Record<string, number> }

/** A frame of the board's own code: its classes (BoardPane, BoardFeed, BoardsClient, BoardData) and its view watcher. The file path says nothing: this checkout is called `boards`. */
const BOARD_STACK = /\bat (?:new )?(?:Board\w*|ViewWatcher)[. ]/

async function mark(page: Page, app: ElectronApplication, on: boolean): Promise<void> {
  await page.evaluate(v => { const c = window.__cnt; if (v) { c.made.length = 0; c.fired.length = 0; c.fetches = 0 } c.on = v }, on)
  await app.evaluate(({ ipcMain }, v) => {
    const g = globalThis as any
    if (!g.__ipc) {
      g.__ipc = { on: false, n: 0, board: 0 }
      const m = (ipcMain as any)._invokeHandlers as Map<string, (...a: unknown[]) => unknown>
      const orig = m.get('tether:request')!
      m.set('tether:request', (e: unknown, body: any, ...rest: unknown[]) => {
        if (g.__ipc.on) { g.__ipc.n++; if (body?.t === 'ext-request' && body.ext === 'boards') g.__ipc.board++ }
        return orig(e, body, ...rest)
      })
    }
    if (v) { g.__ipc.n = 0; g.__ipc.board = 0 }
    g.__ipc.on = v
  }, on)
}

async function counted(page: Page, app: ElectronApplication): Promise<Count> {
  const c = await page.evaluate(() => { const k = window.__cnt; return { made: k.made as [string, string][], fired: k.fired as [string, string][], fetches: k.fetches as number } })
  const ipc = await app.evaluate(() => (globalThis as any).__ipc as { n: number; board: number })
  const byKind: Record<string, number> = {}
  for (const [k] of c.fired) byKind[`fired ${k}`] = (byKind[`fired ${k}`] ?? 0) + 1
  for (const [k] of c.made) byKind[`made ${k}`] = (byKind[`made ${k}`] ?? 0) + 1
  return {
    made: c.made.length, fired: c.fired.length, boardMade: c.made.filter(([, s]) => BOARD_STACK.test(s)).length, boardFired: c.fired.filter(([, s]) => BOARD_STACK.test(s)).length,
    fetches: c.fetches, requests: ipc.n, boardRequests: ipc.board, byKind,
  }
}

/** A stretch at rest: nothing is done by the test, everything is counted. */
async function rest(page: Page, app: ElectronApplication, seconds: number): Promise<Count> {
  await mark(page, app, true)
  await sleep(seconds * 1000)
  const c = await counted(page, app)
  await mark(page, app, false)
  return c
}

const mb = (kb: number): number => Math.round(kb / 102.4) / 10
const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

interface Mem { appMB: number; rendererMB: number; processes: number; daemonMB: number; heapMB: number; nodes: number }

/** Every process of the app (Electron's metrics: working set) and tetherd's (the OS's), after a garbage collection of the window; the median of three. */
async function memory(page: Page, app: ElectronApplication, cdp: CDPSession, daemonPid: number): Promise<Mem> {
  const samples: Mem[] = []
  for (let i = 0; i < 3; i++) {
    await cdp.send('HeapProfiler.collectGarbage')
    await sleep(1200)
    const m = await app.evaluate(({ app }) => { const ms = app.getAppMetrics(); return { all: ms.reduce((n, p) => n + p.memory.workingSetSize, 0), renderer: ms.filter(p => p.type === 'Tab').reduce((n, p) => n + p.memory.workingSetSize, 0), n: ms.length } })
    const d = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${daemonPid}).WorkingSet64`], { encoding: 'utf8' })
    const heap = await cdp.send('Runtime.getHeapUsage') as { usedSize: number }
    const dom = await cdp.send('Memory.getDOMCounters') as { nodes: number }
    samples.push({ appMB: mb(m.all), rendererMB: mb(m.renderer), processes: m.n, daemonMB: Math.round(Number(d.stdout.trim()) / 1048576 * 10) / 10, heapMB: Math.round(heap.usedSize / 104857.6) / 10, nodes: dom.nodes })
  }
  return {
    appMB: median(samples.map(s => s.appMB)), rendererMB: median(samples.map(s => s.rendererMB)), processes: samples[0]!.processes, daemonMB: median(samples.map(s => s.daemonMB)),
    heapMB: median(samples.map(s => s.heapMB)), nodes: median(samples.map(s => s.nodes)),
  }
}

const probe = (file: string): number => { try { return (JSON.parse(readFileSync(file, 'utf8')) as { listeners: number }).listeners } catch { return -1 } }

test('perf boards: no timer, no polling, a hidden board redraws nothing, one issues listener in tetherd, memory with 6 desks and 200 panes', { timeout: 1_200_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  const probeFile = join(home, 'boards-probe.json').replace(/\\/g, '/')
  // The home: a dozen issues across the stages (written before the app starts: the plan is the agent's).
  const seeds: Seed[] = []
  const plan: ['planning' | 'doing' | 'presenting' | 'closed', number][] = [['planning', 5], ['doing', 3], ['presenting', 2], ['closed', 2]]
  for (const [stage, n] of plan) for (let i = 0; i < n; i++) seeds.push(seedIssue(home, seeds.length + 1, `Issue ${stage} ${i + 1}`, stage))
  const own = new Owner()
  const errors: string[] = []
  const report: string[] = []
  try {
    // tetherd is started here, the way the app starts it (the same entry point, detached), with the probe loaded: Electron drops NODE_OPTIONS
    // before it spawns its own, and the app uses the tetherd it finds on its pipe. Everything else is the app's own path.
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
    env.NODE_OPTIONS = `--require=${PROBE}`
    env.BOARDS_PROBE_FILE = probeFile
    const started = await DaemonClient.connect({ home, pipe, client: 'test', execPath: process.execPath, mainPath: daemonMain, env })
    await own.claimPid(started.hello.pid)
    started.close()
    let page: Page, errs: string[]
    ;({ app: own.app, page, errors: errs } = await launch(home, pipe))
    const app = own.app!
    const daemonPid = await own.claimDaemon(page)
    // The counters must exist before the app's code: install them for new documents and reload the (still empty) window.
    await page.addInitScript(COUNTER_SCRIPT)
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function')
    assert.ok(await page.evaluate(() => !!window.__cnt), 'the counters are installed before the app code')
    const cdp = await page.context().newCDPSession(page)
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1366, 900) })
    await sleep(500)
    const K = probe(probeFile)
    assert.ok(K >= 1, `the probe reads tetherd's issues listeners (${K}); the daemon itself keeps one for its own events`)
    console.log(`issues listeners in tetherd, no board watched: ${K}`)

    // ---- six desks, about 200 panes (blank tabs: cheap, and every one is a pane of the app) ----
    const desks = (): Promise<{ id: string; panes: string[] }[]> => page.evaluate(() => window.__tether.desks())
    for (let i = 1; i < DESKS; i++) {
      assert.equal(await page.evaluate(() => window.__tether.runCommand('desk.new-empty')), 'ran')
      await page.waitForFunction(n => window.__tether.desks().length === n, i + 1)
    }
    const deskIds = (await desks()).map(d => d.id)
    const total = (): Promise<number> => page.evaluate(() => window.__tether.empties().length)
    for (const id of deskIds) {
      await page.evaluate(d => window.__tether.switchDesk(d), id)
      await sleep(200)
      const want = Math.round(PANES / DESKS)
      await page.evaluate(async n => { for (let i = 0; i < n; i++) { window.__tether.newTab(); await new Promise(r => setTimeout(r, 15)) } }, want)
    }
    await page.waitForFunction(n => window.__tether.empties().length >= n, PANES - 10, { timeout: 60_000 })
    const panes = await total()
    console.log(`${deskIds.length} desks, ${panes} panes`)
    assert.ok(panes >= PANES - 10, `about ${PANES} panes (${panes})`)
    await page.evaluate(d => window.__tether.switchDesk(d), deskIds[0])
    await sleep(2500)

    // ---- the boards, made (the daemon's own create) but not opened ----
    const boardIds: string[] = []
    for (let i = 0; i < BOARDS; i++) {
      const r = await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: `Quadro ${i + 1}`, filter: { mom: ['planning', 'doing', 'presenting'] } })
      boardIds.push(r.board.id)
    }

    // ---- M0 and A0: nothing of the boards is on the screen ----
    const m0 = await memory(page, app, cdp, daemonPid)
    const a0 = await rest(page, app, REST_S)
    report.push(`M0 before boards: app ${m0.appMB} MB in ${m0.processes} processes (renderer ${m0.rendererMB}), tetherd ${m0.daemonMB} MB; window JS heap ${m0.heapMB} MB, ${m0.nodes} DOM nodes`)
    report.push(`A0 rest ${REST_S}s, no board: timers made ${a0.made}, fired ${a0.fired}, fetches ${a0.fetches}, requests ${a0.requests} (${JSON.stringify(a0.byKind)})`)

    // ---- ten boards opened, spread over the desks (a tab each) ----
    for (const [i, b] of boardIds.entries()) {
      await page.evaluate(d => window.__tether.switchDesk(d), deskIds[i % DESKS])
      await sleep(150)
      await follow(app, `tether://board/${b}`)
      await page.waitForFunction(id => window.__tether.panelIds().includes(`board:${id}`), b)
    }
    const home0 = deskIds[0]!
    await page.evaluate(d => window.__tether.switchDesk(d), home0)
    // The board in view on desk 0: the last one opened there (the desks take the boards round and round, 0 and 6 on the first).
    const mine = boardIds[DESKS]!
    await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && Object.keys(s.stages).length > 0 }, mine)
    await sleep(2500)
    const m1 = await memory(page, app, cdp, daemonPid)
    report.push(`M1 after ${BOARDS} boards: app ${m1.appMB} MB in ${m1.processes} processes (renderer ${m1.rendererMB}), tetherd ${m1.daemonMB} MB; window JS heap ${m1.heapMB} MB, ${m1.nodes} DOM nodes`)
    report.push(`M  difference: app ${(m1.appMB - m0.appMB).toFixed(1)} MB (renderer ${(m1.rendererMB - m0.rendererMB).toFixed(1)}), tetherd ${(m1.daemonMB - m0.daemonMB).toFixed(1)} MB, JS heap ${(m1.heapMB - m0.heapMB).toFixed(1)} MB, DOM nodes ${m1.nodes - m0.nodes}`)
    const watching = await page.evaluate(ids => ids.map(b => window.__tether.ext.boards.board(b)).filter(s => s?.watching).length, boardIds)
    const inView = await page.evaluate(ids => ids.map(b => window.__tether.ext.boards.board(b)).filter(s => s?.visible).length, boardIds)
    report.push(`   boards open ${BOARDS}: in view ${inView}, watched ${watching}; issues listeners in tetherd ${probe(probeFile)}`)
    assert.equal(inView, 1, 'one board is in view (the desk shown has one)')
    assert.equal(watching, 1, 'only the board in view is watched')
    assert.equal(probe(probeFile), K + 1, 'ten boards open, one watched: tetherd holds the daemon\'s own listener and ONE for the boards')

    // ---- A1: a board in view, nothing changing ----
    await sleep(1000)
    const a1 = await rest(page, app, REST_S)
    report.push(`A1 rest ${REST_S}s, a board in view: timers made ${a1.made} (board ${a1.boardMade}), fired ${a1.fired} (board ${a1.boardFired}), fetches ${a1.fetches}, requests ${a1.requests} (boards ${a1.boardRequests}) (${JSON.stringify(a1.byKind)})`)
    assert.equal(a1.boardMade, 0, 'no timer is made by the board\'s code at rest')
    assert.equal(a1.boardFired, 0, 'no timer of the board fires at rest')
    assert.equal(a1.boardRequests, 0, 'no request of the boards leaves the window at rest (nothing polls)')
    assert.ok(a1.made <= a0.made, `the board adds no timer made at rest (${a1.made} vs ${a0.made} without it)`)
    // The app's own intervals beat about eleven times a second, so two readings differ by the jitter of a beat or two; a board that polled would add
    // at least one tick a second (five here), and its own timers are counted by their stack (zero, above).
    assert.ok(a1.fired <= a0.fired + 3, `the board adds no timer fired at rest beyond the jitter (${a1.fired} vs ${a0.fired} without it)`)
    assert.ok(a1.fetches <= a0.fetches, `the board adds no fetch at rest (${a1.fetches} vs ${a0.fetches})`)
    assert.ok(a1.requests <= a0.requests, `the board adds no request at rest (${a1.requests} vs ${a0.requests})`)

    // ---- B: a board out of view redraws nothing when an issue changes ----
    const issueA = seeds.find(s => s.title === 'Issue doing 1')!
    const issueB = seeds.find(s => s.title === 'Issue planning 1')!
    await page.evaluate(b => {
      const pane = [...document.querySelectorAll('.bd-pane')].find((p: any) => p.clientWidth > 0)
      const w = window as any
      w.__mut = { n: 0 }
      w.__mo = new MutationObserver(r => { w.__mut.n += r.length })
      w.__mo.observe(pane, { subtree: true, childList: true, attributes: true, characterData: true })
      w.__watched = b
    }, mine)
    const mutations = (): Promise<number> => page.evaluate(() => window.__mut.n)
    // The control: the same change with the board IN view redraws it (so zero below means something).
    const view0 = await snap(page, mine)
    await ask(page, 'issues', 'close', { issue: issueA.id })
    await page.waitForFunction(([b, id]) => !Object.values(window.__tether.ext.boards.board(b).stages).flat().includes(id), [mine, issueA.id] as const, { timeout: 15_000 })
    const control = await mutations()
    const view1 = await snap(page, mine)
    report.push(`B control: the board in view, an issue closed: ${control} DOM mutations, cards built ${view1.built - view0.built}`)
    assert.ok(control > 0, 'the control: a board in view changes its DOM when an issue changes')
    await ask(page, 'issues', 'reopen', { issue: issueA.id })
    await page.waitForFunction(([b, id]) => Object.values(window.__tether.ext.boards.board(b).stages).flat().includes(id), [mine, issueA.id] as const, { timeout: 15_000 })

    const outOfView = async (how: string, hide: () => Promise<void>, show: () => Promise<void>): Promise<void> => {
      await hide()
      await page.waitForFunction(b => window.__tether.ext.boards.board(b)?.visible === false && window.__tether.ext.boards.board(b)?.watching === false, mine)
      await sleep(600)
      const s0 = await snap(page, mine)
      const m0n = await mutations()
      await mark(page, app, true)
      await ask(page, 'issues', 'close', { issue: issueB.id })
      await ask(page, 'issues', 'reopen', { issue: issueB.id })
      await ask(page, 'issues', 'create', { title: `Nova com o ${how}` })
      await sleep(2000)
      const c = await counted(page, app)
      await mark(page, app, false)
      // The window itself asked for nothing of the boards (the requests above are the test's own, made through the issues).
      const s1 = await snap(page, mine)
      const mutated = (await mutations()) - m0n
      report.push(`B ${how}: out of view through three changes: DOM mutations ${mutated}, cards built ${s1.built - s0.built}, readings ${s1.reads - s0.reads}, draws ${s1.draws - s0.draws}, board requests ${c.boardRequests}, timers by the board ${c.boardMade + c.boardFired}, stale ${s1.stale}`)
      assert.equal(mutated, 0, `${how}: not one DOM node of the hidden board changed`)
      assert.equal(s1.built, s0.built, `${how}: no card was built`)
      assert.equal(s1.reads, s0.reads, `${how}: no reading was asked`)
      assert.equal(s1.draws, s0.draws, `${how}: nothing was drawn`)
      assert.equal(c.boardRequests, 0, `${how}: no request of the boards left the window`)
      assert.equal(c.boardMade + c.boardFired, 0, `${how}: no timer of the board`)
      assert.equal(s1.stale, true, `${how}: it knows it is old`)
      assert.equal(s1.watching, false, `${how}: it asks tetherd for nothing`)
      // Back in view: ONE reading, and the change is there.
      await show()
      await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale }, mine, { timeout: 15_000 })
      const s2 = await snap(page, mine)
      assert.equal(s2.reads - s1.reads, 1, `${how}: shown again, exactly one reading`)
      assert.equal(s2.draws - s1.draws, 1, `${how}: and one drawing`)
      assert.ok((s2.stages.planning as string[]).length >= 5, `${how}: the board is whole again`)
    }
    // B1: another TAB in front (a note in the board's own group).
    const noteFile = join(home, 'a-nota.md')
    writeFileSync(noteFile, '# nota\n')
    await outOfView('tab in front', async () => { await page.evaluate(p => window.__tether.openNote(p), noteFile); await page.waitForSelector('.cm-content') }, async () => { await page.evaluate(b => window.__tether.activatePanel(`board:${b}`), mine) })
    // B2: another DESK in front.
    await outOfView('desk in front', async () => { await page.evaluate(d => window.__tether.switchDesk(d), deskIds[1]) }, async () => { await page.evaluate(d => window.__tether.switchDesk(d), home0) })

    // ---- C: tetherd holds ONE listener however many boards are watched ----
    const one = probe(probeFile)
    for (const b of boardIds.filter(b => b !== mine)) await ask(page, 'boards', 'watch', { id: b })
    const ten = probe(probeFile)
    // The watches are real: an issue that enters every board is told to ten boards by the same one listener (the window hears each).
    await page.evaluate(() => { const w = window as any; w.__heard = new Set(); w.tether.onEvent((e: any) => { if (e.t === 'ext-event' && e.ext === 'boards' && e.name === 'board-issue') w.__heard.add(e.payload.board) }) })
    await ask(page, 'issues', 'create', { title: 'Uma que entra em todos' })
    await page.waitForFunction(n => window.__heard.size >= n, BOARDS, { timeout: 15_000 })
    const heard = await page.evaluate(() => window.__heard.size as number)
    for (const b of boardIds.filter(b => b !== mine)) await ask(page, 'boards', 'unwatch', { id: b })
    const back = probe(probeFile)
    // No board in view anywhere: the note is in front on the first desk.
    await page.evaluate(p => window.__tether.openNote(p), noteFile)
    await page.waitForFunction(b => window.__tether.ext.boards.board(b)?.watching === false, mine)
    await sleep(500)
    const none = probe(probeFile)
    report.push(`C issues listeners in tetherd: no board watched ${K}, one watched ${one}, ten watched ${ten}, back to one ${back}, none again ${none}; one issue entering told ${heard} boards`)
    assert.equal(one, K + 1, 'one board watched: one listener more')
    assert.equal(ten, one, 'ten boards watched: the same listener count as for one')
    assert.equal(back, one, 'let go of nine: still the same')
    assert.equal(none, K, 'the last one let go: the listener is released')
    assert.equal(await stageNow(page, issueB.id), 'planning')
    errors.push(...errs)
    console.log(`\n${report.join('\n')}\n`)
    assert.deepEqual(errors, [], 'no error in the console')
  } finally {
    console.log(`\n${report.join('\n')}\n`)
    await own.stop()
    if (process.env.BOARDS_PERF_KEEP === '1') console.log(`home kept: ${home}`)
    else if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
