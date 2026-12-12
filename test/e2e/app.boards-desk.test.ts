// E2E of the mesa (extensions/boards, step c2) in the REAL app: private home and pipe, hidden window, the app's own tetherd, no LLM.
// The issue now carries its desk, so the condition "esta mesa" filters. A board with "esta mesa" sits in the GLOBAL pad (a place with no
// desk of its own: it answers the active desk):
//   1. the board shows the issues of the active desk; switching desk switches them, with NO new reading (the pane re-filters what it holds);
//   2. an issue moved to another desk by the issues' own act leaves the board; one taken out of every desk is in "sem mesa" only;
//   3. pinned to a desk, the board does not follow the active desk, and the app listens to no desk event for it;
//   4. the condition is said in the bar ("desta mesa") and the editor offers it, the pin and the desks by name.
// Run alone: node --test test/e2e/app.boards-desk.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner, seedIssue, sleep, writeSettings, type Seed } from './boards-kit.ts'

declare const window: any

interface Place { paneId: string; visible: boolean; stale: boolean; reads: number; stages: Record<string, string[]>; desk: string | undefined; followingDesk: boolean }

test('boards desk: "esta mesa" shows the issues of the active desk and follows it; pinned does not; an issue that changes desk moves out of the board', { timeout: 900_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  const seeds: Seed[] = []
  for (const [i, title] of ['Pintar a sala', 'Pintar a cerca', 'Lixar a mesa', 'Regar o jardim'].entries()) seeds.push(seedIssue(home, i + 1, title, 'planning', [], { owner: null }))
  const own = new Owner()
  try {
    let page: Page, errors: string[]
    ;({ app: own.app, page, errors } = await launch(home, pipe))
    const app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.boardPlaces === 'function')

    const desk1 = await page.evaluate(() => window.__tether.activeDesk() as string)
    assert.equal(await page.evaluate(() => window.__tether.runCommand('desk.new-empty')), 'ran')
    await page.waitForFunction(() => window.__tether.desks().length === 2)
    const desk2 = (await page.evaluate(() => window.__tether.desks() as { id: string }[])).map(d => d.id).find(d => d !== desk1)!
    const goDesk = async (d: string): Promise<void> => { await page.evaluate(x => window.__tether.switchDesk(x), d); await page.waitForFunction(x => window.__tether.activeDesk() === x, d) }
    await goDesk(desk1)

    // the issues' own act puts each one in a desk (the door of the issues; the person's request)
    // (the app tells the daemon its desks a moment after a desk is born: a desk the daemon does not know yet is refused with `no-desk`)
    for (let t = 0; ; t++) {
      try { await ask(page, 'issues', 'desk', { issue: seeds[2]!.id, desk: desk2 }); break } catch (e) { if (t > 40 || !String(e).includes('no-desk')) throw e; await sleep(250) }
    }
    await ask(page, 'issues', 'desk', { issue: seeds[0]!.id, desk: desk1 })
    await ask(page, 'issues', 'desk', { issue: seeds[1]!.id, desk: desk1 })
    assert.equal((await ask<any>(page, 'issues', 'read', { issue: seeds[2]!.id })).summary.desk, desk2)

    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Desta mesa', filter: { mom: ['planning', 'doing', 'presenting'], desk: ['here'] } })).board.id
    await follow(app, `tether://board/${bid}?pad=global`)
    await page.waitForFunction(x => (window.__tether.ext.boards.boardPlaces(x) as Place[]).length > 0, bid, { timeout: 30_000 })
    const PADID = (await page.evaluate(x => window.__tether.ext.boards.boardPlaces(x), bid) as Place[])[0]!.paneId // (the plain id when open nowhere, as the link rule says)
    console.log('the pad pane', PADID, JSON.stringify(await page.evaluate(() => window.__tether.padFrames())))
    const place = async (): Promise<Place> => (await page.evaluate(x => window.__tether.ext.boards.boardPlaces(x), bid) as Place[]).find(p => p.paneId === PADID)!
    await page.waitForFunction(([x, id]) => (window.__tether.ext.boards.boardPlaces(x) as Place[]).some(p => p.paneId === id && p.visible && !p.stale && Object.keys(p.stages).length > 0), [bid, PADID] as const, { timeout: 30_000 })
    const shown = async (): Promise<string[]> => Object.values((await place()).stages).flat().sort()
    const waitShown = (want: string[]): Promise<unknown> => page.waitForFunction(([x, id, w]) => {
      const p = (window.__tether.ext.boards.boardPlaces(x) as Place[]).find(q => q.paneId === id)
      return !!p && JSON.stringify(Object.values(p.stages).flat().sort()) === JSON.stringify(w)
    }, [bid, PADID, [...want].sort()] as const, { timeout: 15_000 })
    const ids = (...n: number[]): string[] => n.map(i => seeds[i]!.id)

    // ---- 1. the active desk decides ----
    await waitShown(ids(0, 1))
    assert.equal((await place()).desk, desk1)
    assert.equal((await place()).followingDesk, true, 'the board follows the place: the app listens to desks')
    assert.match(await page.locator('.pad .bd-pane .bd-pv').innerText(), /desta mesa/, 'the bar says the condition')
    const reads = (await place()).reads
    await goDesk(desk2)
    await waitShown(ids(2))
    assert.equal((await place()).reads, reads, 'switching desk re-filters what the pane holds: no new reading')
    await goDesk(desk1)
    await waitShown(ids(0, 1))
    assert.equal((await place()).reads, reads, 'and back: still no new reading')

    // ---- 2. an issue that changes desk moves out of the board ----
    await ask(page, 'issues', 'desk', { issue: seeds[1]!.id, desk: desk2 })
    await waitShown(ids(0))
    await ask(page, 'issues', 'desk', { issue: seeds[0]!.id, desk: '' })
    await waitShown([])
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: ['planning', 'doing', 'presenting'], desk: ['none'] } })
    await waitShown(ids(0, 3))
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: ['planning', 'doing', 'presenting'], desk: ['here'] } })
    await waitShown([])
    await ask(page, 'issues', 'desk', { issue: seeds[0]!.id, desk: desk1 })
    await ask(page, 'issues', 'desk', { issue: seeds[1]!.id, desk: desk1 })
    await waitShown(ids(0, 1))

    // ---- 3. pinned: the active desk does not move the board ----
    await ask(page, 'boards', 'set', { id: bid, pinDesk: desk2 })
    await waitShown(ids(2))
    assert.equal((await place()).followingDesk, false, 'pinned: nobody listens to desks')
    const st = await page.evaluate(() => window.__tether.ext.boards.boardStats())
    assert.equal(st.following, 0)
    await goDesk(desk2)
    await goDesk(desk1)
    await waitShown(ids(2))
    await ask(page, 'boards', 'set', { id: bid, pinDesk: null })
    await waitShown(ids(0, 1))

    // ---- 4. the editor: the condition, the desks by name, the pin ----
    await page.locator('.pad .bd-pane [data-act="fold"]').click()
    await page.locator('.pad .bd-pane [data-act="cond"][data-k="desk"]').first().click()
    await page.waitForSelector('#ctx-menu li[data-row-id="boards.desk.here"]')
    assert.equal(await page.locator('#ctx-menu li[data-row-id^="boards.pin."]').count(), 3, 'the pin: follows the place, and one choice per desk')
    await page.locator('#ctx-menu li[data-row-id="boards.pin.' + desk2 + '"]').click()
    await waitShown(ids(2))
    await page.keyboard.press('Escape')
    await sleep(200)
    assert.deepEqual(errors, [], 'no error in the console')
  } finally {
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
