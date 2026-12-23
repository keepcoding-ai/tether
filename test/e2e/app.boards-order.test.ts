// E2E of the board's own order in the LIST (extensions/boards, slice Q5 step a) in the REAL app: private home and pipe, hidden window,
// the app's own tetherd, no LLM. Done, in the person's words: "the order I give the list is mine: it is kept in the board, it is the
// same wherever the board is open, I can undo it, a sort by a column never touches it, and nothing I do here changes an issue".
//   1. Alt+Down moves one row and the focus stays on it; two presses within 3 s are one undo (Ctrl+Z), with the note at the foot;
//   2. Alt+End / Alt+Home, and the row menu "Pôr no fim" / "Pôr em primeiro";
//   3. the grip drags a row, with the line showing where it lands; a drop into another group is refused (grouped by agent);
//   4. the order is the board's record: closing the tab and opening it again, and a second place (the pad), show the same order; a move in one
//      shows in the other; another board has its own;
//   5. a sort by a column is passing (no write, no grip, "Por nome" and "Voltar à minha ordem"); "Guardar como minha ordem" keeps it, with undo;
//   6. an issue that enters goes to the end and the quiet line says "1 nova no fim" (a click goes there); one that leaves (the filter) and
//      comes back returns to its place;
//   7. no issue changed: every seed has the stage and the `updated` it had.
// Run alone: node --test test/e2e/app.boards-order.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner, pastBoot, seedIssue, sleep, snap, stageNow, writeSettings, type Seed, type StageName } from './boards-kit.ts'

declare const window: any
declare const document: any

const DAY = 86_400_000
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString()
const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const GOD = { id: 'a1', name: 'god' }
const KNOT = { id: 'a2', name: 'knot' }
const ISSUES: [string, StageName, string[], { id: string; name: string } | null, number][] = [
  ['Pintar a parede da sala', 'planning', ['casa'], GOD, 0],
  ['Pintar a cerca do quintal', 'planning', ['pintura'], KNOT, 1],
  ['Lixar a mesa da varanda', 'planning', [], null, 2],
  ['Pintar o portão', 'doing', ['pintura'], GOD, 3],
  ['Trocar a lâmpada da copa', 'doing', ['casa'], KNOT, 4],
  ['Pintar a janela', 'presenting', ['casa'], GOD, 5],
  ['Consertar a goteira', 'planning', ['casa'], KNOT, 6],
  ['Pintar o muro', 'closed', ['pintura'], KNOT, 6.5],
]
const flat = (rows: Record<string, string[]>): string[] => Object.values(rows).flat()

test('boards order: Alt+arrows and the grip move rows, the order is the board\'s, undo, a sort is passing, what enters goes to the end', { timeout: 900_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  const seeds: Seed[] = ISSUES.map(([title, stage, tags, owner, days], i) => seedIssue(home, i + 1, title, stage, tags, { owner, updated: ago(days) }))
  const own = new Owner()
  try {
    let page: Page, errs: string[]
    ;({ app: own.app, page, errors: errs } = await launch(home, pipe))
    const booted = errs.length
    const app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function' && typeof window.__tether.ext?.boards?.boardPlaces === 'function')
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1366, 900) })
    await sleep(500)
    const before = new Map<string, { stage: string; updated: string }>()
    for (const s of seeds) before.set(s.id, { stage: await stageNow(page, s.id), updated: (await ask<any>(page, 'issues', 'read', { issue: s.id })).summary.updated })

    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Casa em obras', filter: {}, view: 'list' })).board.id
    const TAB = `board:${bid}`
    await follow(app, `tether://board/${bid}`)
    await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.view === 'list' && Object.values(s.listRows).flat().length === 8 }, bid, { timeout: 20_000 })
    const pane = page.locator('[id^="dv-tabpanel"] .bd-pane').first()
    const record = async (): Promise<any> => (await ask<any>(page, 'boards', 'read', { id: bid })).board
    const order = async (): Promise<string[]> => flat((await snap(page, bid)).listRows)
    const waitOrder = (want: string[], timeout = 15_000) => page.waitForFunction(([b, w]) => Object.values(window.__tether.ext.boards.board(b).listRows).flat().join() === (w as string[]).join(), [bid, want] as const, { timeout })
    const move = (xs: string[], from: number, to: number): string[] => { const o = [...xs]; const [x] = o.splice(from, 1); o.splice(to, 0, x!); return o }
    const focusRow = (id: string) => pane.locator(`.bd-lr[data-key="${id}"] .bd-lt`).first().focus()
    const focused = (): Promise<string | undefined> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.closest?.('.bd-lr')?.getAttribute('data-key') ?? undefined)

    // The seeds are loose on purpose (one with no tag and no owner, two still for 5 days or more): the board offers "3 a arrumar" (Q5 step b), the
    // quiet line of what is to tidy. This test is about the order, so "quiet" here is the line without that standing offer.
    const says = async (): Promise<string[]> => (await pane.locator('.bd-lq:not([hidden]) .bd-lqt').allInnerTexts()).filter(t => !/a arrumar/.test(t))
    const own0 = await order()
    assert.equal(own0.length, 8)
    assert.equal((await record()).order, undefined, 'nobody placed a row: the record has no order and the rows go newest first')
    assert.deepEqual(await says(), [], 'calm at rest: no quiet line about the order when there is nothing to say')
    assert.match(await pane.locator('.bd-lq:not([hidden])').innerText(), /\d+ a arrumar/, 'only the standing offer to tidy up: some seeds are loose')
    assert.equal(await pane.locator('.bd-ln:not([hidden])').count(), 0, 'and no undo note')

    // ---- 1. Alt+Down: one step, the focus stays; two presses are one undo ----
    const rev0 = (await record()).rev
    await focusRow(own0[0]!)
    await page.keyboard.press('Alt+ArrowDown')
    await waitOrder(move(own0, 0, 1))
    assert.equal(await focused(), own0[0], 'the focus stays on the row that moved')
    await page.waitForFunction(b => (window.__tether.ext.boards.board(b) as any).view === 'list', bid)
    await page.waitForFunction(async b => (await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } })).result.board.order?.length === 8, bid)
    const r1 = await record()
    assert.deepEqual(r1.order, move(own0, 0, 1), 'the record holds the whole order, written once for the gesture')
    assert.equal(r1.rev, rev0 + 1)
    assert.equal(await pane.locator('.bd-ln:not([hidden])').count(), 1, 'an undo note at the foot')
    await page.keyboard.press('Alt+ArrowDown')
    await waitOrder(move(own0, 0, 2))
    assert.equal(await focused(), own0[0])
    await page.keyboard.press('Control+z')
    await waitOrder(own0)
    await page.waitForFunction(async b => { const o = (await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } })).result.board.order; return !o || o.length === 0 }, bid)
    assert.equal(await pane.locator('.bd-ln:not([hidden])').count(), 0, 'the note is gone with the undo')
    assert.deepEqual(await order(), own0, 'two Alt presses within 3 s: one undo brought the order back')

    // ---- 2. Alt+End, Alt+Home, the row menu ----
    await focusRow(own0[2]!)
    await page.keyboard.press('Alt+End')
    await waitOrder(move(own0, 2, 7))
    await page.keyboard.press('Alt+Home')
    await waitOrder(move(move(own0, 2, 7), 7, 0))
    await page.keyboard.press('Control+z')
    await waitOrder(own0)
    await pane.locator(`.bd-lr[data-key="${own0[3]}"]`).hover()
    await pane.locator(`.bd-lr[data-key="${own0[3]}"] .bd-qa [data-qa="more"]`).click()
    await page.locator('#ctx-menu li[data-row-id="boards.put-last"]').click()
    await waitOrder(move(own0, 3, 7))
    await page.keyboard.press('Control+z')
    await waitOrder(own0)
    await pane.locator(`.bd-lr[data-key="${own0[4]}"]`).hover()
    await pane.locator(`.bd-lr[data-key="${own0[4]}"] .bd-qa [data-qa="more"]`).click()
    await page.locator('#ctx-menu li[data-row-id="boards.put-first"]').click()
    await waitOrder(move(own0, 4, 0))

    // ---- 3. the grip drags; the line shows where it lands ----
    const o3 = await order()
    await pane.locator(`.bd-lr[data-key="${o3[5]}"]`).hover()
    const grip = (await pane.locator(`.bd-lr[data-key="${o3[5]}"] .bd-gr`).boundingBox())!
    const target = (await pane.locator(`.bd-lr[data-key="${o3[1]}"]`).boundingBox())!
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + 40, grip.y - 10, { steps: 4 })
    await page.mouse.move(grip.x + 40, target.y + 4, { steps: 8 })
    assert.equal(await pane.locator('.bd-dl:not([hidden])').count(), 1, 'a line shows where the row lands')
    await page.mouse.up()
    await waitOrder(move(o3, 5, 1))
    assert.equal(await pane.locator('.bd-dl').count(), 0, 'the line is gone after the drop')
    assert.equal(await pane.locator('.bd-dragging').count(), 0)
    const o3b = await order()

    // ---- 4. the order is the board's: reopen, a second place, another board ----
    await page.waitForFunction(async ([b, w]) => (await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } })).result.board.order?.join() === (w as string[]).join(), [bid, o3b] as const)
    const tab = page.locator(`.tether-tab[data-slot="${TAB}"]`)
    await tab.hover()
    await tab.locator('.close').click()
    await page.waitForFunction(id => !window.__tether.panelIds().includes(id), TAB)
    await follow(app, `tether://board/${bid}`)
    await page.waitForFunction(([b, w]) => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && Object.values(s.listRows).flat().join() === (w as string[]).join() }, [bid, o3b] as const, { timeout: 20_000 })
    await follow(app, `tether://board/${bid}?pad=global`)
    const places = (): Promise<{ paneId: string; listRows: Record<string, string[]> }[]> => page.evaluate(b => window.__tether.ext.boards.boardPlaces(b), bid)
    await page.waitForFunction(b => (window.__tether.ext.boards.boardPlaces(b) as any[]).length === 2 && (window.__tether.ext.boards.boardPlaces(b) as any[]).every(p => p.visible && !p.stale && Object.values(p.listRows).flat().length === 8), bid, { timeout: 20_000 })
    const both = (): Promise<string[]> => places().then(ps => ps.map(p => flat(p.listRows).join()))
    assert.equal(new Set(await both()).size, 1, 'two places of the board show the same order')
    assert.equal((await both())[0], o3b.join())
    await pane.locator(`.bd-lr[data-key="${o3b[2]}"]`).first().hover()
    await focusRow(o3b[2]!)
    await page.keyboard.press('Alt+ArrowUp')
    await page.waitForFunction(([b, w]) => (window.__tether.ext.boards.boardPlaces(b) as any[]).every(p => Object.values(p.listRows).flat().join() === (w as string[]).join()), [bid, move(o3b, 2, 1)] as const, { timeout: 15_000 })
    const o4 = move(o3b, 2, 1)
    const other = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Outro quadro', filter: {}, view: 'list' })).board.id
    const otherRec = (await ask<any>(page, 'boards', 'read', { id: other })).board
    assert.equal(otherRec.order, undefined, 'another board has its own order: nobody placed anything there')
    // leave the pad alone from here: one place keeps the test about the tab
    await page.evaluate(b => window.__tether.activatePanel(`board:${b}`), bid)
    await page.waitForFunction(b => window.__tether.ext.boards.board(b)?.visible, bid)

    // ---- 5. a sort by a column is passing; "Guardar como minha ordem" keeps it, with undo ----
    const recBefore = await record()
    await pane.locator('[data-act="sort"][data-k="title"]').click()
    const byTitle = [...o4].sort((a, b) => (fold(seeds.find(s => s.id === a)!.title) < fold(seeds.find(s => s.id === b)!.title) ? -1 : 1))
    await waitOrder(byTitle)
    assert.match(await pane.locator('.bd-lq:not([hidden])').innerText(), /Por nome/)
    assert.match(await pane.locator('.bd-lq:not([hidden])').innerText(), /Voltar à minha ordem/)
    assert.equal(await pane.locator('.bd-lr .bd-gr').first().evaluate((e: any) => getComputedStyle(e).display), 'none', 'while sorted there is no grip')
    await focusRow(byTitle[3]!)
    await page.keyboard.press('Alt+ArrowUp')
    await sleep(400)
    assert.deepEqual(await order(), byTitle, 'Alt+arrow does not move rows of a sorted list')
    assert.equal((await record()).rev, recBefore.rev, 'sorting writes nothing, nor does the refused move')
    await pane.locator('[data-act="lback"]').click()
    await waitOrder(o4)
    assert.deepEqual(await says(), [], 'back to my order: the line is gone')
    await pane.locator('[data-act="sort"][data-k="title"]').click()
    await waitOrder(byTitle)
    await pane.locator(`.bd-lr[data-key="${byTitle[0]}"]`).hover()
    await pane.locator(`.bd-lr[data-key="${byTitle[0]}"] .bd-qa [data-qa="more"]`).click()
    await page.locator('#ctx-menu li[data-row-id="boards.keep-sort"]').click()
    await waitOrder(byTitle)
    await page.waitForFunction(async ([b, w]) => (await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } })).result.board.order?.join() === (w as string[]).join(), [bid, byTitle] as const)
    assert.deepEqual(await says(), [], 'kept: the sort state is over')
    await pane.locator('.bd-ln [data-act="lundo"]').click()
    await page.waitForFunction(([b, w]) => Object.values(window.__tether.ext.boards.board(b).listRows).flat().join() === (w as string[]).join(), [bid, byTitle] as const)
    await page.waitForFunction(async ([b, w]) => (await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } })).result.board.order?.join() === (w as string[]).join(), [bid, o4] as const)
    assert.match(await pane.locator('.bd-lq:not([hidden])').innerText(), /Por nome/, 'the undo gives the sort back too')
    await pane.locator('[data-act="lback"]').click()
    await waitOrder(o4)

    // ---- 3b. grouped by agent: a drop in another group is refused ----
    await pane.locator('[data-act="group"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.group.agent"]').click()
    await page.waitForFunction(b => Object.keys(window.__tether.ext.boards.board(b).listRows).length === 3, bid)
    const g0 = (await snap(page, bid)).listRows as Record<string, string[]>
    const recG = await record()
    const from = g0.a1![0]!
    await pane.locator(`.bd-lr[data-key="${from}"]`).hover()
    const gr = (await pane.locator(`.bd-lr[data-key="${from}"] .bd-gr`).boundingBox())!
    const into = (await pane.locator(`.bd-gg[data-gk="a2"] .bd-lr`).first().boundingBox())!
    await page.mouse.move(gr.x + gr.width / 2, gr.y + gr.height / 2)
    await page.mouse.down()
    await page.mouse.move(gr.x + 40, gr.y + 12, { steps: 4 })
    await page.mouse.move(gr.x + 40, into.y + 4, { steps: 8 })
    assert.equal(await pane.locator('.bd-dl:not([hidden])').count(), 0, 'no line over another group')
    await page.mouse.up()
    await sleep(500)
    assert.deepEqual((await snap(page, bid)).listRows, g0, 'the drop into another group was refused')
    assert.equal((await record()).rev, recG.rev, 'and nothing was written')
    await page.keyboard.press('Escape')
    // inside its own group it works: god's rows are 0, 1 and 2 of the group
    await focusRow(g0.a1![0]!)
    await page.keyboard.press('Alt+End')
    await page.waitForFunction(([b, w]) => (window.__tether.ext.boards.board(b).listRows.a1 as string[]).join() === (w as string[]).join(), [bid, move(g0.a1!, 0, g0.a1!.length - 1)] as const, { timeout: 15_000 })
    await page.keyboard.press('Control+z')
    await page.waitForFunction(([b, w]) => (window.__tether.ext.boards.board(b).listRows.a1 as string[]).join() === (w as string[]).join(), [bid, g0.a1!] as const, { timeout: 15_000 })
    await pane.locator('[data-act="group"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.group.none"]').click()
    await page.waitForFunction(b => Object.keys(window.__tether.ext.boards.board(b).listRows).length === 1, bid)
    const o5 = await order()

    // ---- 6. an issue that enters goes to the end; one that leaves and comes back returns to its place ----
    await page.waitForFunction(async ([b, w]) => (await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } })).result.board.order?.join() === (w as string[]).join(), [bid, o5] as const, { timeout: 15_000 })
    await ask(page, 'issues', 'create', { title: 'Zerar o rodapé' })
    await page.waitForFunction(b => (Object.values(window.__tether.ext.boards.board(b).listRows).flat() as string[]).length === 9, bid, { timeout: 15_000 })
    const newId = (await order()).find(x => !o5.includes(x))!
    assert.equal((await order()).at(-1), newId, 'what entered is at the end, not at the top')
    assert.match(await pane.locator('.bd-lq:not([hidden])').innerText(), /1 nova no fim/)
    await pane.locator('[data-act="lnew"]').click()
    for (let t = 0; (await says()).length > 0 && t < 60; t++) await sleep(250)
    assert.deepEqual(await says(), [], 'the click on "Ir até lá" ends the news')
    assert.equal((await order()).at(-1), newId, 'still at the end')
    // leaves with the filter and comes back: its place is the old one
    const muro = seeds[7]!.id
    const at = o5.indexOf(muro)
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: ['planning', 'doing', 'presenting'] } })
    await page.waitForFunction(([b, m]) => !(Object.values(window.__tether.ext.boards.board(b).listRows).flat() as string[]).includes(m), [bid, muro] as const, { timeout: 15_000 })
    await ask(page, 'boards', 'set', { id: bid, filter: {} })
    await page.waitForFunction(([b, m]) => (Object.values(window.__tether.ext.boards.board(b).listRows).flat() as string[]).includes(m), [bid, muro] as const, { timeout: 15_000 })
    assert.equal((await order()).indexOf(muro), at, 'it comes back to its old place')
    assert.deepEqual(await says(), [], 'and says nothing: what comes with the filter is not news')

    // ---- 7. no issue changed ----
    for (const s of seeds) {
      const b = before.get(s.id)!
      assert.equal(await stageNow(page, s.id), b.stage, `${s.title}: the stage is as it was`)
      assert.equal((await ask<any>(page, 'issues', 'read', { issue: s.id })).summary.updated, b.updated, `${s.title}: not touched`)
    }
    assert.deepEqual(pastBoot(errs, booted), [], 'no error in the console')
  } finally {
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
