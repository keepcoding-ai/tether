// E2E of one board in SEVERAL places (extensions/boards, slice Q3 step 2) in the REAL app: private home and pipe, hidden window, the
// app's own tetherd, no LLM. The same board is open in a tab and, by the link `tether://board/<id>?pad=global` (and `?pad=desk`), in a pad.
//   1. the first link opens `board:<id>` in the desk; the link with a pad opens a SECOND pane there (`board:<id>@frame-pads.global`), the
//      first one is not moved; the same link again focuses it (no third copy); the client asked the daemon to watch ONCE;
//   2. the filter changed in the pad changes the tab (one `board` event, one reading per place, the cards that stay are the same nodes);
//   3. the view and the grouping changed in one place change the other, and the record holds them; the sort stays in the place where it was chosen (passing: to find things, never in the record);
//   4. the desk of a place: "esta mesa" follows the desk of the pane (a tab, a desk pad) and the active desk (the global pad); a pinned
//      board does not follow; the app listens to desks only while a place follows. (The issue has no desk yet: what is proved is the
//      place's desk, the plumbing; the condition over summaries is the unit test's, with the seam plugged.)
//   5. the project condition: the editor offers the folders that really appear among the owners of the issues;
//   6. the app is restarted: both places come back;
//   7. captures (q3/): the tab and the pad side by side, dark and light, wide and narrow, and the filter editor with "projeto".
// Run alone: node --test test/e2e/app.boards-places.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner, seedIssue, sleep, writeSettings, type Seed } from './boards-kit.ts'
import { killElectron } from './electron.ts'
import { root } from './boards-kit.ts'

declare const window: any
declare const document: any

const SHOTS = join(process.env.BOARDS_SHOTS_DIR ?? 'C:/atrium/.tmp/boards-shots', 'q3')
const GLOBAL = 'frame-pads.global'
const TAB = '.bd-pane:not(.pad .bd-pane)'
const PAD = '.pad .bd-pane'
const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

interface Place { paneId: string; visible: boolean; stale: boolean; view: string; reads: number; built: number; stages: Record<string, string[]>; listRows: Record<string, string[]>; desk: string | undefined; followingDesk: boolean }

test('boards places: one board in a tab and in a pad stays in step (filter, view, group; the sort stays in its place), the link focuses the second pane, the desk of the place, the project, a restart; captures', { timeout: 1_200_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  const seeds: Seed[] = []
  for (const [i, [title, stage]] of ([
    ['Pintar a parede da sala', 'planning'], ['Pintar a cerca do quintal', 'planning'], ['Lixar a mesa da varanda', 'planning'],
    ['Pintar o portão', 'doing'], ['Pintar a janela', 'presenting'], ['Pintar o muro', 'closed'],
  ] as const).entries()) seeds.push(seedIssue(home, i + 1, title, stage, [], { owner: null }))
  const own = new Owner()
  try {
    let page: Page, errors: string[]
    ;({ app: own.app, page, errors } = await launch(home, pipe))
    let app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function' && typeof window.__tether.ext?.boards?.boardPlaces === 'function')

    const places = (b: string): Promise<Place[]> => page.evaluate(x => window.__tether.ext.boards.boardPlaces(x), b)
    const placeOf = async (b: string, id: string): Promise<Place> => (await places(b)).find(p => p.paneId === id)!
    const stats = (): Promise<{ boardEvents: number; watchesAsked: number; unwatchesAsked: number; following: number }> => page.evaluate(() => window.__tether.ext.boards.boardStats())
    const ready = (b: string, ids: string[]): Promise<unknown> => page.waitForFunction(([x, want]) => {
      const ps = window.__tether.ext.boards.boardPlaces(x) as { paneId: string; visible: boolean; stale: boolean; stages: object }[]
      return (want as string[]).every(w => ps.some(p => p.paneId === w && p.visible && !p.stale && Object.keys(p.stages).length > 0))
    }, [b, ids] as const, { timeout: 20_000 })
    const size = async (w: number, h: number): Promise<void> => {
      await app.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww!, hh!) }, [w, h])
      await page.waitForFunction(ww => Math.abs(document.documentElement.clientWidth - ww) < 24, w)
      await sleep(500)
    }
    const setTheme = async (scheme: 'light' | 'dark'): Promise<void> => {
      if ((await page.evaluate(() => document.documentElement.dataset.theme)) === scheme) return
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
      await page.mouse.move(5, 5)
      await sleep(350)
    }
    await size(1366, 900)

    // ---- 1. a tab, then the pad by the link: a second pane, never a move, never a third ----
    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Pintura da casa' })).board.id
    const TABID = `board:${bid}`, PADID = `board:${bid}@${GLOBAL}`
    await follow(app, `tether://board/${bid}`)
    await ready(bid, [TABID])
    assert.deepEqual((await places(bid)).map(p => p.paneId), [TABID], 'open nowhere: the plain pane, no suffix')
    await follow(app, `tether://board/${bid}?pad=global`)
    await ready(bid, [TABID, PADID])
    assert.deepEqual((await places(bid)).map(p => p.paneId).sort(), [TABID, PADID].sort(), 'a second pane in the pad, the tab still there')
    assert.ok((await page.evaluate(() => window.__tether.panelIds() as string[])).includes(TABID), 'the first pane was not moved into the pad')
    const frames = async (): Promise<string[]> => (await page.evaluate(() => window.__tether.padFrames() as { panes: string[] }[])).flatMap(p => p.panes).filter(x => x.startsWith('board:'))
    assert.deepEqual(await frames(), [PADID])
    await follow(app, `tether://board/${bid}?pad=global`)
    await follow(app, `tether://board/${bid}`)
    await sleep(800)
    assert.deepEqual((await places(bid)).map(p => p.paneId).sort(), [TABID, PADID].sort(), 'the link again: no third copy')
    assert.deepEqual(await frames(), [PADID], 'one board pane in the pad')
    let st = await stats()
    assert.equal(st.watchesAsked, 1, `two places of one board: ONE watch for the connection (${st.watchesAsked})`)
    assert.equal(st.following, 0, 'no place follows a desk: the app listens to no desk event for the board')
    const cols = async (id: string): Promise<string[]> => Object.keys((await placeOf(bid, id)).stages)
    assert.deepEqual(await cols(TABID), ['planning', 'doing', 'presenting'])
    assert.deepEqual(await cols(PADID), ['planning', 'doing', 'presenting'])

    // ---- 2. the filter changed in the pad changes the tab ----
    const t0 = await placeOf(bid, TABID), p0 = await placeOf(bid, PADID), s0 = await stats()
    await page.locator(PAD).first().locator('[data-act="cond"][data-k="mom"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.mom.closed"]').click()
    await page.keyboard.press('Escape')
    await page.waitForFunction(([x, a, b]) => ['planning,doing,presenting,closed'].includes(Object.keys(window.__tether.ext.boards.boardPlaces(x).find((p: any) => p.paneId === a).stages).join()) && Object.keys(window.__tether.ext.boards.boardPlaces(x).find((p: any) => p.paneId === b).stages).join() === 'planning,doing,presenting,closed', [bid, TABID, PADID] as const, { timeout: 15_000 })
    await page.waitForFunction(([x, a, b]) => [a, b].every(id => (window.__tether.ext.boards.boardPlaces(x).find((p: any) => p.paneId === id).stages.closed ?? []).length === 1), [bid, TABID, PADID] as const, { timeout: 15_000 })
    await sleep(500)
    const t1 = await placeOf(bid, TABID), p1 = await placeOf(bid, PADID), s1 = await stats()
    console.log(`filter change: board events ${s1.boardEvents - s0.boardEvents}, readings tab ${t1.reads - t0.reads} pad ${p1.reads - p0.reads}, cards built tab ${t1.built - t0.built} pad ${p1.built - p0.built}`)
    assert.equal(s1.boardEvents - s0.boardEvents, 1, 'one `board` event for the connection')
    assert.equal(t1.reads - t0.reads, 1, 'the tab read once')
    assert.equal(p1.reads - p0.reads, 1, 'the pad read once')
    assert.equal(t1.built - t0.built, 1, 'the tab built ONE card (the closed one); the others are the same nodes')
    assert.equal(p1.built - p0.built, 1, 'the pad built one card too')
    assert.equal(s1.watchesAsked, 1, 'still one watch')
    assert.deepEqual(t1.stages.closed, [seeds[5]!.id])

    // ---- 3. view and group in one place, the other follows; the record holds them; the sort stays where it was chosen ----
    await page.locator(TAB).first().locator('[data-act="view"][data-v="list"]').click()
    await page.waitForFunction(([x]) => (window.__tether.ext.boards.boardPlaces(x) as any[]).every(p => p.view === 'list' && Object.values(p.listRows).flat().length === 5 + 1), [bid] as const, { timeout: 15_000 })
    const byTitle = [...seeds].sort((a, b) => (fold(a.title) < fold(b.title) ? -1 : 1)).map(s => s.id)
    const rev3 = (await ask<any>(page, 'boards', 'read', { id: bid })).board.rev
    const rowsOf = (id: string): Promise<string> => page.evaluate(([x, i]) => JSON.stringify(window.__tether.ext.boards.boardPlaces(x).find((p: any) => p.paneId === i).listRows['']), [bid, id] as const)
    const padOwn = await rowsOf(PADID)
    assert.notEqual(padOwn, JSON.stringify(byTitle), 'the test needs the board\'s own order to differ from the order by title')
    await page.locator(TAB).first().locator('[data-act="sort"][data-k="title"]').click()
    await page.waitForFunction(([x, i, want]) => JSON.stringify(window.__tether.ext.boards.boardPlaces(x).find((p: any) => p.paneId === i).listRows['']) === want, [bid, TABID, JSON.stringify(byTitle)] as const, { timeout: 15_000 })
    assert.equal(await rowsOf(PADID), padOwn, 'the sort of one place does not change the other')
    const sorted = (await ask<any>(page, 'boards', 'read', { id: bid })).board
    assert.equal(sorted.sort, undefined, 'the order is not in the record')
    assert.equal(sorted.rev, rev3, 'a sort writes nothing to the board')
    await page.locator(TAB).first().locator('[data-act="sort"][data-k="title"]').click()
    await page.waitForFunction(([x, i, want]) => JSON.stringify(window.__tether.ext.boards.boardPlaces(x).find((p: any) => p.paneId === i).listRows['']) === want, [bid, TABID, JSON.stringify([...byTitle].reverse())] as const, { timeout: 15_000 })
    assert.equal(await rowsOf(PADID), padOwn, 'still the other place\'s own order')
    await page.locator(PAD).first().locator('[data-act="group"]').click()
    // The tidy-up is a passing view now (slice Q5 step c), no longer a kept grouping: the kept ones are agent and tag.
    await page.locator('#ctx-menu li[data-row-id="boards.group.agent"]').click()
    for (const end = Date.now() + 15_000; (await ask<any>(page, 'boards', 'read', { id: bid })).board.grp !== 'agent'; await sleep(60)) if (Date.now() > end) throw new Error('the grouping was not kept')
    const rec = (await ask<any>(page, 'boards', 'read', { id: bid })).board
    assert.deepEqual([rec.view, rec.grp, rec.sort], ['list', 'agent', undefined])
    await page.locator(TAB).first().locator('[data-act="view"][data-v="kanban"]').click()
    await page.waitForFunction(([x]) => (window.__tether.ext.boards.boardPlaces(x) as any[]).every(p => p.view === 'kanban'), [bid] as const, { timeout: 15_000 })

    // ---- 4. the desk of each place ----
    const desk1 = await page.evaluate(() => window.__tether.activeDesk() as string)
    assert.equal((await placeOf(bid, TABID)).desk, desk1)
    assert.equal(await page.evaluate(() => window.__tether.runCommand('desk.new-empty')), 'ran')
    await page.waitForFunction(() => window.__tether.desks().length === 2)
    const desk2 = (await page.evaluate(() => window.__tether.desks() as { id: string }[])).map(d => d.id).find(d => d !== desk1)!
    await page.evaluate(d => window.__tether.switchDesk(d), desk1)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk1)
    await ready(bid, [TABID, PADID])
    const withDesk = { ...(await ask<any>(page, 'boards', 'read', { id: bid })).board.filter, desk: ['here'] }
    await ask(page, 'boards', 'set', { id: bid, filter: withDesk })
    await page.waitForFunction(x => (window.__tether.ext.boards.boardPlaces(x) as any[]).every(p => p.followingDesk), bid)
    assert.equal((await stats()).following, 2, 'both places follow their desk: the app listens to desks now')
    await ready(bid, [TABID])
    await page.evaluate(d => window.__tether.switchDesk(d), desk2)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk2)
    assert.equal((await placeOf(bid, TABID)).desk, desk1, 'the tab is in desk 1 whatever desk is active')
    assert.equal((await placeOf(bid, PADID)).desk, desk2, 'the global pad has no desk: it is the active one')
    await ask(page, 'boards', 'set', { id: bid, pinDesk: desk1 })
    await page.waitForFunction(x => (window.__tether.ext.boards.boardPlaces(x) as any[]).every(p => !p.followingDesk), bid)
    assert.equal((await stats()).following, 0, 'pinned: nobody follows, the app listens to no desk')
    assert.equal((await placeOf(bid, PADID)).desk, desk1, 'a pinned board does not follow the active desk')
    await page.evaluate(d => window.__tether.switchDesk(d), desk1)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk1)
    await page.evaluate(d => window.__tether.switchDesk(d), desk2)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk2)
    assert.equal((await placeOf(bid, PADID)).desk, desk1, 'and still not')
    await ask(page, 'boards', 'set', { id: bid, pinDesk: null })
    await page.waitForFunction(([x, d]) => window.__tether.ext.boards.boardPlaces(x).find((p: any) => p.paneId.includes('@')).desk === d, [bid, desk2] as const)
    // the desk condition out again: the board is as the person left it
    await ask(page, 'boards', 'set', { id: bid, filter: { ...withDesk, desk: undefined } })
    await page.waitForFunction(x => (window.__tether.ext.boards.boardPlaces(x) as any[]).every(p => !p.followingDesk), bid)
    assert.equal((await stats()).following, 0)
    await page.evaluate(d => window.__tether.switchDesk(d), desk1)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk1)
    await ready(bid, [TABID, PADID])

    // ---- 5. the project: the folders that really appear among the owners ----
    const cwdA = join(home, 'projetos', 'casa'), cwdB = join(home, 'projetos', 'jardim')
    mkdirSync(cwdA, { recursive: true }); mkdirSync(cwdB, { recursive: true })
    const mk = (cwd: string, name: string): Promise<string> => page.evaluate(async ([c, n]) => (await window.tether.request({ t: 'create', kind: 'claude', cwd: c, name: n, start: false })).slot.slotId as string, [cwd, name] as const)
    const [slotA, slotB] = [await mk(cwdA, 'Pedro'), await mk(cwdB, 'Lia')]
    await ask(page, 'issues', 'set', { issue: seeds[0]!.id, owner: slotA })
    await ask(page, 'issues', 'set', { issue: seeds[1]!.id, owner: slotB })
    await ask(page, 'issues', 'set', { issue: seeds[2]!.id, owner: slotA })
    const dirs = await ask<{ folders: string[] }>(page, 'boards', 'folders', {})
    assert.equal(dirs.folders.length, 2, `two folders appear among the owners (${JSON.stringify(dirs.folders)})`)
    assert.deepEqual(dirs.folders.map(d => d.replace(/\\/g, '/').split('/').pop()), ['casa', 'jardim'])
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: ['planning', 'doing', 'presenting', 'closed'], dir: [dirs.folders[0]!] } })
    await page.waitForFunction(([x, a, b]) => [a, b].every(id => JSON.stringify(window.__tether.ext.boards.boardPlaces(x).find((p: any) => p.paneId === id).stages.planning?.sort()) !== undefined && (window.__tether.ext.boards.boardPlaces(x).find((p: any) => p.paneId === id).stages.planning ?? []).length === 2), [bid, TABID, PADID] as const, { timeout: 15_000 })
    for (const id of [TABID, PADID]) assert.deepEqual([...((await placeOf(bid, id)).stages.planning ?? [])].sort(), [seeds[0]!.id, seeds[2]!.id].sort(), 'only the issues of the agent that works in the folder (both places)')
    assert.match(await page.locator(TAB).first().locator('.bd-pv').innerText(), /do projeto casa/)

    // ---- 7a. captures: side by side, dark and light, wide and narrow ----
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: ['planning', 'doing', 'presenting', 'closed'] } })
    await ready(bid, [TABID, PADID])
    await sleep(600)
    await size(1366, 900)
    for (const scheme of ['dark', 'light'] as const) { await setTheme(scheme); await page.screenshot({ path: join(SHOTS, `tab-and-pad-${scheme}-wide.png`) }) }
    await size(760, 900)
    for (const scheme of ['dark', 'light'] as const) { await setTheme(scheme); await page.screenshot({ path: join(SHOTS, `tab-and-pad-${scheme}-narrow.png`) }) }
    await size(1366, 900)
    await setTheme('dark')
    await page.locator(TAB).first().locator('[data-act="fold"]').click()
    await page.locator(TAB).first().locator('[data-act="cond"][data-k="dir"]').click()
    await page.waitForSelector('#ctx-menu li[data-row-id^="boards.dir."]')
    await sleep(300)
    assert.equal(await page.locator('#ctx-menu li[data-row-id^="boards.dir."]').count(), 2, 'the editor offers the two folders')
    await page.screenshot({ path: join(SHOTS, 'filter-editor-projeto-dark.png') })
    await setTheme('light')
    await page.locator(TAB).first().locator('[data-act="cond"][data-k="dir"]').click().catch(() => {})
    await page.screenshot({ path: join(SHOTS, 'filter-editor-projeto-light.png') })
    await page.keyboard.press('Escape')
    for (const f of ['tab-and-pad-dark-wide', 'tab-and-pad-light-wide', 'tab-and-pad-dark-narrow', 'tab-and-pad-light-narrow', 'filter-editor-projeto-dark', 'filter-editor-projeto-light']) assert.ok(existsSync(join(SHOTS, `${f}.png`)), f)
    await page.locator(TAB).first().locator('[data-act="fold"]').click()

    // ---- 6. restart the app: both places come back ----
    await sleep(1500) // the debounced layout save
    await killElectron(app, root)
    own.app = undefined
    ;({ app: own.app, page, errors } = await launch(home, pipe))
    app = own.app!
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.boardPlaces === 'function')
    await page.waitForFunction(x => window.__tether.ext.boards.boardPlaces(x).some((p: any) => p.paneId === `board:${x}`), bid, { timeout: 30_000 })
    const back = async (): Promise<string[]> => (await places(bid)).map(p => p.paneId).sort()
    if ((await back()).length < 2) await sleep(2000)
    console.log('places after the restart', JSON.stringify(await back()), JSON.stringify(await page.evaluate(() => window.__tether.padFrames())))
    const padPanes = (await page.evaluate(() => window.__tether.padFrames() as { panes: string[] }[])).flatMap(p => p.panes)
    assert.ok(padPanes.includes(PADID), `the pad's board pane is restored (${JSON.stringify(padPanes)})`)
    assert.ok((await page.evaluate(() => window.__tether.panelIds() as string[])).includes(TABID), 'the tab is restored')
    assert.equal(padPanes.filter(x => x.startsWith('board:')).length, 1, 'neither merged nor doubled')
    await follow(app, `tether://board/${bid}?pad=global`)
    await ready(bid, [TABID, PADID])
    assert.deepEqual(await back(), [TABID, PADID].sort(), 'both places are alive and show the board')
    assert.deepEqual(errors, [], 'no error in the console')
  } finally {
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
