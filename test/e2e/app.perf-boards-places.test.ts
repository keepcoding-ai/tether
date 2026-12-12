// E2E of what ONE board in TWO places costs the app (extensions/boards, slice Q3 step 2): counts, not times (times and memory are
// printed, never asserted). The REAL app (private home and pipe, hidden window, the app's own tetherd, no LLM) with six desks and about
// 200 panes; one board open in a tab and, by the link with `pad=global`, in the global pad. In this order:
//   M0. memory BEFORE the board; A0. the window at rest, no board (the baseline);
//   M1. memory AFTER the two places are open;
//   A1. the same rest with both places in view: no timer, no frame, no fetch, no request of the boards, no desk listener;
//   B.  one change of the filter = ONE `board` event for the connection, ONE watch for the connection (not one per place), one reading
//       per place, and no card of the places is rebuilt but the one that entered;
//   C.  a place out of view (a note in front of its tab) redraws nothing when the other place changes the filter (0 DOM mutations, no
//       reading, no request); shown again it reads once;
//   D.  the app listens to no desk event while no place follows its desk.
// Run alone: node --test test/e2e/app.perf-boards-places.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { COUNTER_SCRIPT, DESKS, PANES, REST_S, counted, mark, memory, rest } from './boards-perf-kit.ts'
import { ask, build, follow, freeRamGB, launch, Owner, seedIssue, sleep, writeSettings, type Seed, type StageName } from './boards-kit.ts'

declare const window: any
declare const document: any

const DAY = 86_400_000
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString()
const AGENTS = [{ id: 'a1', name: 'god' }, { id: 'a2', name: 'knot' }, { id: 'a3', name: 'perf' }]
const STAGES: StageName[] = ['planning', 'planning', 'doing', 'presenting', 'planning', 'doing', 'closed']
const TAGS = [['casa'], ['pintura'], [], ['casa', 'pintura']]

test('perf boards places: two places of one board cost one watch and one event, no timer at rest, a hidden place redraws nothing, no desk listener, memory with 6 desks and 200 panes', { timeout: 1_200_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  const seeds: Seed[] = []
  for (let i = 0; i < 24; i++) seeds.push(seedIssue(home, i + 1, `Issue ${i + 1}`, STAGES[i % STAGES.length]!, TAGS[i % TAGS.length]!, { owner: i % 7 === 6 ? null : AGENTS[i % 3]!, updated: ago(i % 9) }))
  const own = new Owner()
  const report: string[] = []
  try {
    let page: Page, errs: string[]
    ;({ app: own.app, page, errors: errs } = await launch(home, pipe))
    const app = own.app!
    const daemonPid = await own.claimDaemon(page)
    await page.addInitScript(COUNTER_SCRIPT)
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function')
    const cdp = await page.context().newCDPSession(page)
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1366, 900) })
    await sleep(500)

    // ---- six desks, about 200 panes ----
    for (let i = 1; i < DESKS; i++) {
      assert.equal(await page.evaluate(() => window.__tether.runCommand('desk.new-empty')), 'ran')
      await page.waitForFunction(n => window.__tether.desks().length === n, i + 1)
    }
    const deskIds = (await page.evaluate(() => window.__tether.desks()) as { id: string }[]).map(d => d.id)
    for (const id of deskIds) {
      await page.evaluate(d => window.__tether.switchDesk(d), id)
      await sleep(200)
      await page.evaluate(async n => { for (let i = 0; i < n; i++) { window.__tether.newTab(); await new Promise(r => setTimeout(r, 15)) } }, Math.round(PANES / DESKS))
    }
    await page.waitForFunction(n => window.__tether.empties().length >= n, PANES - 10, { timeout: 60_000 })
    await page.evaluate(d => window.__tether.switchDesk(d), deskIds[0])
    await sleep(2500)
    const panes = await page.evaluate(() => window.__tether.empties().length as number)
    assert.ok(panes >= PANES - 10, `about ${PANES} panes (${panes})`)

    // ---- the board, made but not opened ----
    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Dois lugares', filter: { mom: ['planning', 'doing', 'presenting'] } })).board.id
    const TABID = `board:${bid}`, PADID = `board:${bid}@frame-pads.global`
    const places = (): Promise<any[]> => page.evaluate(x => window.__tether.ext.boards.boardPlaces(x), bid)
    const placeOf = async (id: string): Promise<any> => (await places()).find(p => p.paneId === id)
    const stats = (): Promise<{ boardEvents: number; watchesAsked: number; unwatchesAsked: number; following: number }> => page.evaluate(() => window.__tether.ext.boards.boardStats())

    const m0 = await memory(page, app, cdp, daemonPid)
    const a0 = await rest(page, app, REST_S)
    report.push(`M0 before the board: app ${m0.appMB} MB in ${m0.processes} processes (renderer ${m0.rendererMB}), tetherd ${m0.daemonMB} MB; JS heap ${m0.heapMB} MB, ${m0.nodes} DOM nodes (${panes} panes, ${deskIds.length} desks)`)
    report.push(`A0 rest ${REST_S}s, no board: timers made ${a0.made}, fired ${a0.fired}, raf made ${a0.byKind['made raf'] ?? 0}, fetches ${a0.fetches}, requests ${a0.requests}`)

    await follow(app, `tether://board/${bid}`)
    await follow(app, `tether://board/${bid}?pad=global`)
    const open = (): Promise<unknown> => page.waitForFunction(([x, a, b]) => [a, b].every(id => { const p = window.__tether.ext.boards.boardPlaces(x).find((q: any) => q.paneId === id); return p?.visible && !p.stale && Object.keys(p.stages).length > 0 }), [bid, TABID, PADID] as const, { timeout: 30_000 })
    await open()
    await sleep(2500)
    const m1 = await memory(page, app, cdp, daemonPid)
    report.push(`M1 after the board in two places (${seeds.length} issues): app ${m1.appMB} MB (renderer ${m1.rendererMB}), tetherd ${m1.daemonMB} MB; JS heap ${m1.heapMB} MB, ${m1.nodes} DOM nodes`)
    report.push(`M  difference: app ${(m1.appMB - m0.appMB).toFixed(1)} MB (renderer ${(m1.rendererMB - m0.rendererMB).toFixed(1)}), tetherd ${(m1.daemonMB - m0.daemonMB).toFixed(1)} MB, JS heap ${(m1.heapMB - m0.heapMB).toFixed(1)} MB, DOM nodes ${m1.nodes - m0.nodes}`)

    // ---- A1: rest with both places in view ----
    const c = await rest(page, app, REST_S)
    report.push(`A1 two places, rest ${REST_S}s: timers made ${c.made} (board ${c.boardMade}), fired ${c.fired} (board ${c.boardFired}), raf made ${c.byKind['made raf'] ?? 0}, fetches ${c.fetches}, requests ${c.requests} (boards ${c.boardRequests})`)
    assert.equal(c.boardMade, 0, 'no timer or frame made by the board\'s code')
    assert.equal(c.boardFired, 0, 'none fires')
    assert.equal(c.boardRequests, 0, 'no request of the boards leaves the window')
    assert.ok(c.made <= a0.made + 1, `no timer more than without the board, beyond the window's jitter of one (${c.made} vs ${a0.made})`)
    assert.ok((c.byKind['made raf'] ?? 0) <= (a0.byKind['made raf'] ?? 0) + 1, 'no frame more than without the board, beyond the jitter of one')
    assert.ok(c.fired <= a0.fired + 3, `no timer fired beyond the jitter (${c.fired} vs ${a0.fired})`)
    assert.ok(c.fetches <= a0.fetches, 'no fetch more')
    assert.ok(c.requests <= a0.requests, `no request more (${c.requests} vs ${a0.requests})`)

    // ---- D: no desk listener while no place follows its desk ----
    let st = await stats()
    report.push(`D places following a desk: ${st.following}`)
    assert.equal(st.following, 0, 'the app listens to no desk event for the board')
    assert.equal(st.watchesAsked, 1, `one watch for the connection, however many places (${st.watchesAsked})`)

    // ---- B: one change of the filter ----
    const t0 = await placeOf(TABID), p0 = await placeOf(PADID), s0 = await stats()
    await mark(page, app, true)
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: ['planning', 'doing', 'presenting', 'closed'] } })
    await page.waitForFunction(([x, a, b]) => [a, b].every(id => (window.__tether.ext.boards.boardPlaces(x).find((q: any) => q.paneId === id).stages.closed ?? []).length > 0), [bid, TABID, PADID] as const, { timeout: 15_000 })
    await sleep(800)
    const bc = await counted(page, app)
    await mark(page, app, false)
    const t1 = await placeOf(TABID), p1 = await placeOf(PADID), s1 = await stats()
    const closedN = t1.stages.closed.length
    report.push(`B one filter change, two places: board events ${s1.boardEvents - s0.boardEvents}, watches asked ${s1.watchesAsked - s0.watchesAsked}, unwatches ${s1.unwatchesAsked - s0.unwatchesAsked}, readings tab ${t1.reads - t0.reads} pad ${p1.reads - p0.reads}, cards built tab ${t1.built - t0.built} pad ${p1.built - p0.built} (the closed ones: ${closedN}), requests of the boards from the window ${bc.boardRequests} (the test's own set plus the readings)`)
    assert.equal(s1.boardEvents - s0.boardEvents, 1, 'one `board` event for the connection')
    assert.equal(s1.watchesAsked - s0.watchesAsked, 0, 'no new watch')
    assert.equal(s1.unwatchesAsked - s0.unwatchesAsked, 0, 'no unwatch')
    assert.equal(t1.reads - t0.reads, 1, 'one reading in the tab')
    assert.equal(p1.reads - p0.reads, 1, 'one reading in the pad')
    assert.equal(t1.built - t0.built, closedN, 'the tab built only the cards that entered')
    assert.equal(p1.built - p0.built, closedN, 'the pad built only the cards that entered')

    // ---- C: a place out of view ----
    const install = (): Promise<void> => page.evaluate(() => {
      const w = window as any
      w.__mut = { n: 0 }
      const p = [...document.querySelectorAll('.bd-pane')].find((x: any) => !x.closest('.pad'))
      w.__mo?.disconnect()
      w.__mo = new MutationObserver(rs => { w.__mut.n += rs.length })
      w.__mo.observe(p, { subtree: true, childList: true, attributes: true, characterData: true })
    })
    // out of view = on another desk: the global pad stays in view (it has no desk), the tab does not
    await install()
    await page.evaluate(d => window.__tether.switchDesk(d), deskIds[1])
    await page.waitForFunction(([x, a, b]) => { const ps = window.__tether.ext.boards.boardPlaces(x); return ps.find((q: any) => q.paneId === a)?.visible === false && ps.find((q: any) => q.paneId === b)?.visible === true }, [bid, TABID, PADID] as const, { timeout: 15_000 })
    await sleep(600)
    await page.evaluate(() => { (window as any).__mut = { n: 0 } })
    const h0 = await placeOf(TABID), q0 = await placeOf(PADID), e0 = await stats()
    await mark(page, app, true)
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: ['planning', 'doing', 'presenting'] } })
    await page.waitForFunction(([x, b]) => (window.__tether.ext.boards.boardPlaces(x).find((q: any) => q.paneId === b).stages.closed ?? []).length === 0, [bid, PADID] as const, { timeout: 15_000 })
    await sleep(1200)
    const hc = await counted(page, app)
    await mark(page, app, false)
    const h1 = await placeOf(TABID), q1 = await placeOf(PADID), e1 = await stats()
    const hidden = (await page.evaluate(() => (window as any).__mut.n)) as number
    report.push(`C tab out of view, the pad changed: DOM mutations in the tab ${hidden}, tab readings ${h1.reads - h0.reads}, cards built ${h1.built - h0.built}, pad readings ${q1.reads - q0.reads}, board events ${e1.boardEvents - e0.boardEvents}, requests of the boards ${hc.boardRequests}, timers by the board ${hc.boardMade + hc.boardFired}`)
    assert.equal(hidden, 0, 'not one DOM node of the hidden place changed')
    assert.equal(h1.reads - h0.reads, 0, 'the hidden place did not read')
    assert.equal(h1.built, h0.built, 'no card built there')
    assert.equal(h1.stale, true, 'it only knows it is old')
    assert.equal(q1.reads - q0.reads, 1, 'the place in view read once')
    assert.equal(e1.boardEvents - e0.boardEvents, 1, 'one event for the connection')
    assert.equal(hc.boardMade + hc.boardFired, 0)
    await page.evaluate(d => window.__tether.switchDesk(d), deskIds[0])
    await page.waitForFunction(([x, a]) => { const q = window.__tether.ext.boards.boardPlaces(x).find((p: any) => p.paneId === a); return q?.visible && !q.stale }, [bid, TABID] as const, { timeout: 15_000 })
    const h2 = await placeOf(TABID)
    assert.equal(h2.reads - h1.reads, 1, 'shown again: one reading')
    assert.equal((h2.stages.closed ?? []).length, 0, 'and it shows what the pad changed meanwhile')
    assert.equal((await stats()).following, 0)

    assert.deepEqual(errs, [], 'no error in the console')
    console.log(`\n${report.join('\n')}\n`)
  } finally {
    console.log(`\n${report.join('\n')}\n`)
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
