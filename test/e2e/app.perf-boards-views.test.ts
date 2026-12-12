// E2E of what the board costs the app when it is seen as a LIST or a PANEL (extensions/boards, slice Q2): counts, not times (times and
// memory are printed, never asserted). The REAL app (private home and pipe, hidden window, the app's own tetherd, no LLM) with six desks
// and about 200 panes, one board open as a list grouped by agent. In this order:
//   M0. memory BEFORE the board (every process of the app and tetherd, after a garbage collection of the window);
//   A0. the window at rest, no board: timers, frames, fetches and requests of the window to tetherd (the baseline);
//   M1. memory AFTER the board is open as a list;
//   A1/A2. the same rest with the board in view as a list and as a panel: no timer, no frame, no fetch, no request of the boards;
//   B.  a board out of view in list view does not redraw when an issue changes (a control proves the same change DOES redraw it in view);
//   C.  one issue changes in the list: its row is built (one), the others stay the same nodes, the groups of the other agents are not touched.
// Run alone: node --test test/e2e/app.perf-boards-views.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { COUNTER_SCRIPT, DESKS, PANES, REST_S, counted, mark, memory, rest } from './boards-perf-kit.ts'
import { ask, build, follow, freeRamGB, launch, Owner, seedIssue, sleep, snap, writeSettings, type Seed, type StageName } from './boards-kit.ts'

declare const window: any
declare const document: any

const DAY = 86_400_000
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString()
const AGENTS = [{ id: 'a1', name: 'god' }, { id: 'a2', name: 'knot' }, { id: 'a3', name: 'perf' }]
const STAGES: StageName[] = ['planning', 'planning', 'doing', 'presenting', 'planning', 'doing']
const TAGS = [['casa'], ['pintura'], [], ['casa', 'pintura']]

test('perf boards views: no timer, no polling in list and panel, a hidden list redraws nothing, one change touches one row, memory with 6 desks and 200 panes', { timeout: 1_200_000 }, async () => {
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

    // ---- the board, a list grouped by agent, made but not opened ----
    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Lista de obras', filter: { mom: ['planning', 'doing', 'presenting'] }, view: 'list' })).board.id
    await ask(page, 'boards', 'set', { id: bid, grp: 'agent' })

    const m0 = await memory(page, app, cdp, daemonPid)
    const a0 = await rest(page, app, REST_S)
    report.push(`M0 before the board: app ${m0.appMB} MB in ${m0.processes} processes (renderer ${m0.rendererMB}), tetherd ${m0.daemonMB} MB; JS heap ${m0.heapMB} MB, ${m0.nodes} DOM nodes (${panes} panes, ${deskIds.length} desks)`)
    report.push(`A0 rest ${REST_S}s, no board: timers made ${a0.made}, fired ${a0.fired}, raf made ${a0.byKind['made raf'] ?? 0}, fetches ${a0.fetches}, requests ${a0.requests}`)

    await follow(app, `tether://board/${bid}`)
    await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.view === 'list' && Object.values(s.listRows).flat().length > 0 }, bid, { timeout: 20_000 })
    await sleep(2500)
    const m1 = await memory(page, app, cdp, daemonPid)
    report.push(`M1 after the board open as a list (${seeds.length} issues): app ${m1.appMB} MB (renderer ${m1.rendererMB}), tetherd ${m1.daemonMB} MB; JS heap ${m1.heapMB} MB, ${m1.nodes} DOM nodes`)
    report.push(`M  difference: app ${(m1.appMB - m0.appMB).toFixed(1)} MB (renderer ${(m1.rendererMB - m0.rendererMB).toFixed(1)}), tetherd ${(m1.daemonMB - m0.daemonMB).toFixed(1)} MB, JS heap ${(m1.heapMB - m0.heapMB).toFixed(1)} MB, DOM nodes ${m1.nodes - m0.nodes}`)
    assert.equal(Object.keys((await snap(page, bid)).listRows).length, 4, 'grouped by agent: god, knot, perf and nobody')

    // ---- A1 and A2: rest in the list, and in the panel ----
    const check = (name: string, c: Awaited<ReturnType<typeof rest>>): void => {
      report.push(`${name} rest ${REST_S}s: timers made ${c.made} (board ${c.boardMade}), fired ${c.fired} (board ${c.boardFired}), raf made ${c.byKind['made raf'] ?? 0}, fetches ${c.fetches}, requests ${c.requests} (boards ${c.boardRequests})`)
      assert.equal(c.boardMade, 0, `${name}: no timer or frame made by the board's code`)
      assert.equal(c.boardFired, 0, `${name}: none fires`)
      assert.equal(c.boardRequests, 0, `${name}: no request of the boards leaves the window`)
      assert.ok(c.made <= a0.made, `${name}: no timer more than without the board (${c.made} vs ${a0.made})`)
      assert.ok((c.byKind['made raf'] ?? 0) <= (a0.byKind['made raf'] ?? 0), `${name}: no frame more than without the board`)
      assert.ok(c.fired <= a0.fired + 3, `${name}: no timer fired beyond the jitter (${c.fired} vs ${a0.fired})`)
      assert.ok(c.fetches <= a0.fetches, `${name}: no fetch more`)
      assert.ok(c.requests <= a0.requests, `${name}: no request more (${c.requests} vs ${a0.requests})`)
    }
    check('A1 list', await rest(page, app, REST_S))
    await page.locator('.bd-pane [data-act="view"][data-v="panel"]').first().click()
    await page.waitForFunction(b => window.__tether.ext.boards.board(b).view === 'panel' && Object.keys(window.__tether.ext.boards.board(b).panelNumbers).length > 0, bid)
    await sleep(1000)
    check('A2 panel', await rest(page, app, REST_S))
    await page.locator('.bd-pane [data-act="view"][data-v="list"]').first().click()
    await page.waitForFunction(b => window.__tether.ext.boards.board(b).view === 'list' && Object.keys(window.__tether.ext.boards.board(b).listRows).length === 4, bid)

    // ---- B: a hidden list redraws nothing ----
    const install = (): Promise<void> => page.evaluate(() => {
      const w = window as any
      w.__mut = { n: 0, hits: [] as { g: string | null; cls: string }[] }
      const p = [...document.querySelectorAll('.bd-pane')].find((x: any) => x.clientWidth > 0)
      w.__mo?.disconnect()
      w.__mo = new MutationObserver(rs => {
        for (const r of rs) {
          w.__mut.n++
          const el = (r.target.nodeType === 1 ? r.target : r.target.parentElement) as any
          w.__mut.hits.push({ g: el?.closest('.bd-gg')?.querySelector('.bd-gb')?.dataset.g ?? null, cls: String(el?.className ?? '') })
        }
      })
      w.__mo.observe(p, { subtree: true, childList: true, attributes: true, characterData: true })
    })
    const state = (): Promise<{ n: number; hits: { g: string | null; cls: string }[] }> => page.evaluate(() => (window as any).__mut)
    const mine = bid
    // the control: the same change in view
    await install()
    const target = seeds[0]! // planning, god (i = 0)
    const s0 = await snap(page, mine)
    await ask(page, 'issues', 'set', { issue: target.id, title: 'Issue 1 mudada' })
    await page.waitForFunction(id => document.querySelector(`.bd-lr[data-key="${id}"] .bd-lt`)?.textContent === 'Issue 1 mudada', target.id, { timeout: 15_000 })
    const control = await state()
    report.push(`B control (list in view): ${control.n} DOM mutations, rows built ${(await snap(page, mine)).viewBuilt - s0.viewBuilt}`)
    assert.ok(control.n > 0, 'the control: a list in view changes its DOM when an issue changes')

    // C: one issue changes in the list: one row, the count; no other group
    await install()
    const c0 = await snap(page, mine)
    const rowsBefore = await page.evaluate(() => { const set = new Set<string>(); for (const r of document.querySelectorAll('.bd-lr')) { (r as any).__same = true; set.add((r as HTMLElement).dataset.key!) } return set.size })
    await ask(page, 'issues', 'set', { issue: target.id, title: 'Issue 1 mudada outra vez' })
    await page.waitForFunction(id => document.querySelector(`.bd-lr[data-key="${id}"] .bd-lt`)?.textContent === 'Issue 1 mudada outra vez', target.id, { timeout: 15_000 })
    await sleep(300)
    const one = await state()
    const c1 = await snap(page, mine)
    const same = await page.evaluate(id => [...document.querySelectorAll('.bd-lr')].filter((r: any) => r.dataset.key !== id).every((r: any) => r.__same === true), target.id)
    const groups = [...new Set(one.hits.filter(h => !/bd-fn/.test(h.cls)).map(h => h.g))]
    report.push(`C one issue changed in the list of ${rowsBefore} rows: ${one.n} DOM mutations (groups touched ${JSON.stringify(groups)}), rows built ${c1.viewBuilt - c0.viewBuilt}, other rows kept ${same}`)
    assert.equal(c1.viewBuilt - c0.viewBuilt, 1, 'one row was built')
    assert.ok(same, 'every other row is the same node')
    assert.deepEqual(groups, ['a1'], 'only the issue\'s own group (and the count) changed')
    assert.ok(one.n <= 8, `a handful of mutations (${one.n})`)

    // D: one move (Alt+Down on a row of god's group): one write, no row built, the rows that do not move are the same nodes, only the
    // group's own rows (and the undo note, outside the groups) change, nothing is timed
    await install()
    const d0 = await snap(page, mine)
    const g0 = (await snap(page, mine)).listRows.a1 as string[]
    await page.evaluate(() => { for (const r of document.querySelectorAll('.bd-lr')) (r as any).__same = true })
    await mark(page, app, true)
    await page.locator(`.bd-lr[data-key="${g0[0]}"] .bd-lt`).first().focus()
    await page.keyboard.press('Alt+ArrowDown')
    await page.waitForFunction(([b, w]) => (window.__tether.ext.boards.board(b).listRows.a1 as string[]).join() === (w as string[]).join(), [mine, [g0[1], g0[0], ...g0.slice(2)]] as const, { timeout: 15_000 })
    await sleep(500)
    const dc = await counted(page, app)
    await mark(page, app, false)
    const d1 = await snap(page, mine)
    const dm = await state()
    const dSame = await page.evaluate(id => [...document.querySelectorAll('.bd-lr')].filter((r: any) => r.dataset.key !== id).every((r: any) => r.__same === true), g0[0])
    const dGroups = [...new Set(dm.hits.filter(h => !/bd-fn/.test(h.cls)).map(h => h.g))].sort()
    report.push(`D one move in a list of ${rowsBefore} rows: ${dm.n} DOM mutations (groups touched ${JSON.stringify(dGroups)}), rows built ${d1.viewBuilt - d0.viewBuilt}, requests of the boards ${dc.boardRequests}, timers by the board ${dc.boardMade}/${dc.boardFired}, other rows kept ${dSame}`)
    assert.equal(d1.viewBuilt - d0.viewBuilt, 0, 'a move builds no row')
    assert.ok(dSame, 'the rows that do not move are the same nodes')
    assert.equal(dc.boardRequests, 1, 'one write for the gesture')
    assert.equal(dc.boardMade + dc.boardFired, 0, 'no timer: the 3 s of the undo are a comparison of stamps')
    assert.deepEqual(dGroups.filter(g => g !== null), ['a1'], 'only the group of the row that moved')
    assert.ok(dm.n <= 20, `a handful of mutations (${dm.n})`)
    await page.keyboard.press('Control+z')
    await page.waitForFunction(([b, w]) => (window.__tether.ext.boards.board(b).listRows.a1 as string[]).join() === (w as string[]).join(), [mine, g0] as const, { timeout: 15_000 })

    // B: out of view (a note in front of the board's tab): not a mutation
    const noteFile = join(home, 'a-nota.md')
    writeFileSync(noteFile, '# nota\n')
    await install() // on the pane while it is in view: the node is kept when the tab goes behind
    await page.evaluate(p => window.__tether.openNote(p), noteFile)
    await page.waitForSelector('.cm-content')
    await page.waitForFunction(b => window.__tether.ext.boards.board(b)?.visible === false && window.__tether.ext.boards.board(b)?.watching === false, mine)
    await sleep(600)
    await page.evaluate(() => { (window as any).__mut = { n: 0, hits: [] } })
    // a third place keeps the order: written while this list is out of view (before the count: the request is the test's own)
    const hiddenOrder = seeds.map(x => x.id).reverse()
    await ask(page, 'boards', 'set', { id: mine, order: hiddenOrder })
    await sleep(800)
    const h0 = await snap(page, mine)
    await mark(page, app, true)
    await ask(page, 'issues', 'set', { issue: seeds[1]!.id, title: 'Mudada com a lista escondida' })
    await ask(page, 'issues', 'create', { title: 'Nova com a lista escondida' })
    await sleep(2000)
    const hc = await counted(page, app)
    await mark(page, app, false)
    const h1 = await snap(page, mine)
    const hidden = (await state()).n
    report.push(`B list out of view through two changes: DOM mutations ${hidden}, rows built ${h1.viewBuilt - h0.viewBuilt}, readings ${h1.reads - h0.reads}, draws ${h1.draws - h0.draws}, board requests ${hc.boardRequests}, timers by the board ${hc.boardMade + hc.boardFired}`)
    assert.equal(hidden, 0, 'not one DOM node of the hidden list changed')
    assert.equal(h1.viewBuilt, h0.viewBuilt, 'no row built')
    assert.equal(h1.reads, h0.reads)
    assert.equal(h1.draws, h0.draws)
    assert.equal(hc.boardRequests, 0)
    assert.equal(hc.boardMade + hc.boardFired, 0)
    await page.evaluate(b => window.__tether.activatePanel(`board:${b}`), mine)
    await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale }, mine, { timeout: 15_000 })
    const h2 = await snap(page, mine)
    assert.equal(h2.reads - h1.reads, 1, 'shown again: one reading')
    assert.equal(h2.draws - h1.draws, 1, 'and one drawing')
    assert.ok(Object.values(h2.listRows).flat().includes(seeds[1]!.id), 'the change made while hidden is there')
    const rank = new Map(hiddenOrder.map((x, i) => [x, i]))
    const a1 = h2.listRows.a1 as string[]
    assert.deepEqual(a1.filter(x => rank.has(x)), [...a1].filter(x => rank.has(x)).sort((x, y) => rank.get(x)! - rank.get(y)!), 'the order written while hidden is the one shown')

    assert.deepEqual(errs, [], 'no error in the console')
    console.log(`\n${report.join('\n')}\n`)
  } finally {
    console.log(`\n${report.join('\n')}\n`)
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
