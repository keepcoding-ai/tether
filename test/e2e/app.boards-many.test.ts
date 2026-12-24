// E2E of "many at once", "change on the row" and "tidy up" in the board's LIST (extensions/boards, slice Q5 step c) in the REAL app:
// private home and pipe, hidden window, the app's own tetherd, no LLM. Done, in the person's words: "I choose as in the pad, put a tag on
// several, change who directs, close, and one Desfazer takes the whole act back with my choice; one click gathers what is out of order,
// and what I fix leaves; chosen rows move together. Nothing here moves an issue between moments but the close I asked for."
//   1. choose: the box, Ctrl+click, Shift range, Space (it does not open the issue), Ctrl+A, Esc; a whole group;
//   2. the bar offers only what the issue does (tag, mesa, quem dirige, fechar), says "2 de 3" when an act fits only some;
//   3. a tag on 3 chosen reaches the 3 issues (ONE request per issue, no read), the choice is let go, and ONE Desfazer puts each issue's own
//      tags back and brings the choice back; a new tag is born in the chooser; the half state, put in and taken off are one act;
//   4. who directs on 2: set, and the undo puts each issue's previous owner back; the mesa on 3 (one request each, one undo that
//      puts each one's own desk back, none stays none), and the key D;
//   5. close on 2: really closed (the one act of the person that moves a moment), and the undo reopens them;
//   5b. suspend on 3 chosen (with a reason, and without): one request per issue, they stay in sight (a "doing" one reads "impeded"
//      while paused), one undo resumes exactly those; an issue already suspended is not fit again; Esc cancels;
//   6. the chosen rows move together with Alt+arrows, keeping their order, in one undo;
//   7. on the row: the tag cell, T, the owner caret, O and the row menu open the chooser (text box, arrows, Enter, Esc);
//   8. tidy up: the line says "4 a arrumar"; one click gathers three groups with counts, the kept record is not written; fixing a cell makes
//      the row leave and the count drop, the keyboard goes to the next row; "Voltar" returns to the same list;
//   9. cost: an act builds only the rows it changed; no issue's moment moved by any gesture that is not the close and its undo.
// Run alone: node --test test/e2e/app.boards-many.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner,seedIssue, sleep, snap, stageNow, writeSettings } from './boards-kit.ts'

declare const window: any
declare const document: any

const DAY = 86_400_000
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString()
const GOD = { id: 'a1', name: 'god' }
const id = (n: number): string => `i_${String(n).padStart(7, '0')}`

test('boards many: choose, tag/owner/close on several with one undo, change on the row, tidy up, move together, no moment moved but the close', { timeout: 900_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  const titles = ['Som do terminal', 'Teclado novo', 'Menu lento', 'Revisar o contrato', 'Pintar a cerca', 'Conta antiga', 'Lixar a mesa', 'Trocar a lâmpada']
  seedIssue(home, 1, titles[0]!, 'planning', [], { owner: GOD, updated: ago(1) })
  seedIssue(home, 2, titles[1]!, 'planning', [], { owner: GOD, updated: ago(2) })
  seedIssue(home, 3, titles[2]!, 'doing', ['x'], { owner: GOD, updated: ago(3) })
  seedIssue(home, 4, titles[3]!, 'planning', ['x'], { owner: null, updated: ago(4) })
  seedIssue(home, 5, titles[4]!, 'planning', ['x'], { owner: GOD, updated: ago(8) })
  seedIssue(home, 6, titles[5]!, 'closed', ['y'], { owner: GOD, updated: ago(6) })
  seedIssue(home, 7, titles[6]!, 'planning', ['y'], { owner: GOD, updated: ago(7) })
  seedIssue(home, 8, titles[7]!, 'planning', ['y'], { owner: GOD, updated: ago(2.5) })
  const own = new Owner()
  try {
    let page: Page, errs: string[]
    ;({ app: own.app, page, errors: errs } = await launch(home, pipe))
    const app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function' && typeof window.__tether.ext?.boards?.boardStats === 'function')
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1366, 900) })
    await sleep(500)

    // two real agents (not started): the owners the chooser offers and the ones an issue can really have
    const mk = (name: string): Promise<string> => page.evaluate(async ([n, cwd]) => (await window.tether.request({ t: 'create', kind: 'claude', cwd, name: n, start: false })).slot.slotId as string, [name, home] as const)
    const ana = await mk('ana'), kai = await mk('kai')
    const read = async (n: number): Promise<any> => ask<any>(page, 'issues', 'read', { issue: id(n) })
    const sum = async (n: number): Promise<any> => (await read(n)).summary
    // the two issues whose owner the test changes get a real one, by the person's own path
    for (const n of [1, 2]) await ask(page, 'issues', 'set', { issue: id(n), owner: ana })
    // the chooser lists the agents of the window and the owners the board's issues have: kai is not started, so one issue has it
    await ask(page, 'issues', 'set', { issue: id(8), owner: kai })
    const stages0 = new Map<number, string>()
    for (let n = 1; n <= 8; n++) stages0.set(n, await stageNow(page, id(n)))
    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Casa em obras', filter: {}, view: 'list' })).board.id
    const order = [1, 2, 3, 4, 5, 6, 7, 8].map(id)
    await ask(page, 'boards', 'set', { id: bid, order })
    await follow(app, `tether://board/${bid}`)
    await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.view === 'list' && Object.values(s.listRows).flat().length === 8 }, bid, { timeout: 20_000 })
    const pane = page.locator('[id^="dv-tabpanel"] .bd-pane').first()
    const many = async (): Promise<any> => (await snap(page, bid)).many
    const until = async (pred: (s: any) => boolean, timeout = 15_000): Promise<void> => {
      const end = Date.now() + timeout
      let last: any
      while (Date.now() < end) { last = await snap(page, bid); if (last && pred(last)) return; await sleep(60) }
      throw new Error(`timed out waiting for ${pred.toString()}; the pane says ${JSON.stringify(last?.many)}`)
    }
    const stats = (): Promise<{ peeks: number; acts: number }> => page.evaluate(() => window.__tether.ext.boards.boardStats())
    const built = async (): Promise<number> => (await snap(page, bid)).viewBuilt
    const rows = async (): Promise<string[]> => (await snap(page, bid)).listRows['']
    const row = (n: number) => pane.locator(`.bd-lr[data-key="${id(n)}"]`)
    const title = (n: number) => row(n).locator('.bd-lt')
    const line = (): Promise<string> => pane.locator('.bd-lq:not([hidden])').innerText()
    const noLine = (): Promise<number> => pane.locator('.bd-lq:not([hidden])').count()
    const foot = (): Promise<string> => pane.locator('.bd-ln:not([hidden]) .bd-lnt').innerText()
    const chosen = async (): Promise<number[]> => (await many()).chosen.map((x: string) => Number(x.slice(2))).sort((a: number, b: number) => a - b)
    const settled = (): Promise<void> => until((s) => !s.many.busy)
    const tagsOf = async (n: number): Promise<string[]> => (await sum(n)).tags
    const panels = (): Promise<string[]> => page.evaluate(() => window.__tether.panelIds())
    const choose = async (ns: number[]): Promise<void> => {
      if (await pane.locator('[data-act="boff"]').count() > 0) await pane.locator('[data-act="boff"]').click()
      await until((s) => s.many.chosen.length === 0)
      for (const n of ns) await row(n).locator('[data-act="ck"]').click()
      await until((s) => s.many.chosen.length === ns.length)
    }
    assert.equal((await stats()).acts, 0)

    // ---- 1. choosing ----
    const panels0 = await panels()
    await row(1).locator('[data-act="ck"]').click()
    assert.deepEqual(await chosen(), [1])
    await title(3).click({ modifiers: ['Control'] })
    assert.deepEqual(await chosen(), [1, 3], 'Ctrl+click chooses, it does not open the issue')
    await row(5).locator('[data-act="ck"]').click({ modifiers: ['Shift'] })
    assert.deepEqual(await chosen(), [1, 3, 4, 5], 'Shift: from the last one chosen to this one')
    await title(2).focus()
    await page.keyboard.press('Space')
    assert.deepEqual(await chosen(), [1, 2, 3, 4, 5], 'Space chooses the row in focus')
    assert.deepEqual(await panels(), panels0, 'choosing opened no issue')
    assert.equal(await row(2).getAttribute('aria-selected'), 'true')
    assert.match(await pane.locator('.bd-lbat').innerText(), /5 escolhidas/)
    await page.keyboard.press('Control+a')
    assert.deepEqual(await chosen(), [1, 2, 3, 4, 5, 6, 7, 8], 'Ctrl+A chooses what is in sight')
    await page.keyboard.press('Escape')
    assert.deepEqual(await chosen(), [], 'Esc lets go')
    assert.equal(await pane.locator('.bd-lbat:not([hidden])').count(), 0, 'nothing chosen: no bar')
    // a whole group
    await ask(page, 'boards', 'set', { id: bid, grp: 'tag' })
    await page.waitForFunction(b => Object.keys(window.__tether.ext.boards.board(b).listRows).length > 1, bid)
    const gx = (await snap(page, bid)).listRows['x']
    await pane.locator('.bd-gh:has(.bd-gb[data-g="x"]) [data-act="gck"]').click()
    assert.deepEqual((await many()).chosen.sort(), [...gx].sort(), 'the group chosen whole')
    await pane.locator('.bd-gh:has(.bd-gb[data-g="x"]) [data-act="gck"]').click()
    assert.deepEqual(await chosen(), [], 'again lets the whole group go')
    await ask(page, 'boards', 'set', { id: bid, grp: 'none' })
    await page.waitForFunction(b => Object.keys(window.__tether.ext.boards.board(b).listRows).length === 1, bid)

    // ---- 2. the bar: only what the issue does; "2 de 3" ----
    await choose([1, 2, 6])
    const acts = (await many()).acts
    assert.deepEqual(acts, ['tag', 'desk:2 de 3', 'owner:2 de 3', 'hand:2 de 3', 'close:2 de 3', 'suspend:2 de 3'], 'tag fits all; the mesa, who directs, the hand-over, close and suspend fit the open ones')
    assert.equal(await pane.locator('.bd-lbat [data-act="bmany"]').count(), 6)
    assert.match(await pane.locator('.bd-lbat').innerText(), /entregar a/i, 'the hand-over is a button of the bar now (an agent is there to give it to)')
    assert.match(await pane.locator('.bd-lbat [data-k="owner"]').innerText(), /2 de 3/)

    // ---- 3. a tag on 3 chosen: one request per issue, no read, one undo with the choice ----
    await choose([1, 2, 3])
    const a3 = (await stats()).acts, b3 = await built()
    await pane.locator('.bd-lbat [data-k="tag"]').click()
    await until((s) => s.many.pick?.kind === 'tag')
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'bd-pki', 'the keyboard is in the text box')
    await page.keyboard.type('teclado')
    await until((s) => s.many.pick.rows.some((r: string) => r === 'teclado:0:new'))
    await page.keyboard.press('Enter')
    await until((s) => /Etiqueta “teclado” posta em 3 issues/.test(s.many.note || '') && !s.many.busy)
    for (const n of [1, 2, 3]) assert.ok((await tagsOf(n)).includes('teclado'), `issue ${n} has the new tag`)
    assert.equal((await stats()).acts - a3, 3, 'ONE request per issue')
    assert.equal((await stats()).peeks, 0, 'no read of any issue')
    assert.deepEqual(await chosen(), [], 'the choice is let go with the act')
    assert.ok((await built()) - b3 <= 3, `the act builds only its rows: ${(await built()) - b3}`)
    await page.keyboard.press('Escape')
    await until((s) => s.many.pick === undefined)
    assert.match(await foot(), /Etiqueta “teclado” posta em 3 issues/)
    await pane.locator('.bd-ln [data-act="lundo"]').click()
    await until((s) => s.many.note === undefined && !s.many.busy && s.many.chosen.length === 3)
    assert.deepEqual([await tagsOf(1), await tagsOf(2), await tagsOf(3)], [[], [], ['x']], 'each issue back to its own tags')
    assert.deepEqual(await chosen(), [1, 2, 3], 'the choice came back with the undo')
    assert.equal((await stats()).acts - a3, 6, 'the way back is one request per issue too')

    // the half state, put in and taken off are ONE act, and one undo
    await choose([2, 3])
    await title(2).focus()
    await page.keyboard.press('t')
    await until((s) => s.many.pick?.kind === 'tag')
    assert.deepEqual((await many()).pick.rows[0], 'x:2', 'only one of the two has it: the half state, first')
    await page.keyboard.press('Enter')
    await until((s) => !s.many.busy && /Etiqueta “x” posta em “#\d+ Teclado novo”/.test(s.many.note || ''))
    assert.deepEqual(await tagsOf(2), ['x'])
    await until((s) => s.many.pick?.rows[0] === 'x:1')
    await page.keyboard.press('Enter')
    await until((s) => !s.many.busy && /Etiquetas mudadas: 2 issues/.test(s.many.note || ''))
    assert.deepEqual([await tagsOf(2), await tagsOf(3)], [[], []], 'all had it: taken off from all')
    await page.keyboard.press('Escape')
    await pane.locator('.bd-ln [data-act="lundo"]').click()
    await until((s) => s.many.note === undefined && !s.many.busy)
    assert.deepEqual([await tagsOf(2), await tagsOf(3)], [[], ['x']], 'one undo for both changes: each back to what it had at the start')

    // ---- 4. who directs on 2, and the undo ----
    await choose([1, 2])
    await pane.locator('.bd-lbat [data-k="owner"]').click()
    await until((s) => s.many.pick?.kind === 'owner')
    await page.keyboard.type('kai')
    await until((s) => s.many.pick.rows.length === 1 && s.many.pick.rows[0].startsWith('kai:'))
    await page.keyboard.press('Enter')
    await until((s) => /com kai/.test(s.many.note || '') && !s.many.busy)
    assert.deepEqual([(await sum(1)).owner, (await sum(2)).owner], [kai, kai])
    await pane.locator('.bd-ln [data-act="lundo"]').click()
    await until((s) => s.many.note === undefined && !s.many.busy && s.many.chosen.length === 2)
    assert.deepEqual([(await sum(1)).owner, (await sum(2)).owner], [ana, ana], 'each back to the owner it had')

    // ---- 4b. the mesa on 3 chosen: one request per issue, each issue's own previous desk comes back with one undo ----
    const deskA = await page.evaluate(() => window.__tether.activeDesk() as string)
    assert.equal(await page.evaluate(() => window.__tether.runCommand('desk.new-empty')), 'ran')
    await page.waitForFunction(() => window.__tether.desks().length === 2)
    const deskB = (await page.evaluate(() => window.__tether.desks() as { id: string; name: string }[])).find(d => d.id !== deskA)!
    await page.evaluate(d => window.__tether.switchDesk(d), deskA)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, deskA)
    for (let t = 0; ; t++) { // the daemon learns a new desk a moment after the app makes it
      try { await ask(page, 'issues', 'desk', { issue: id(2), desk: deskA }); break } catch (e) { if (t > 40 || !String(e).includes('no-desk')) throw e; await sleep(250) }
    }
    await choose([1, 2, 3])
    const aD = (await stats()).acts
    await pane.locator('.bd-lbat [data-k="desk"]').click()
    await until((s) => s.many.pick?.kind === 'desk')
    assert.equal((await many()).pick.rows[0].split(':')[0], 'Sem mesa', 'the chooser lists "sem mesa" first')
    await page.keyboard.type(deskB.name)
    await until((s) => s.many.pick.rows.length === 1 && s.many.pick.rows[0].startsWith(`${deskB.name}:`))
    await page.keyboard.press('Enter')
    await until((s) => /na mesa/.test(s.many.note || '') && !s.many.busy)
    assert.deepEqual([(await sum(1)).desk, (await sum(2)).desk, (await sum(3)).desk], [deskB.id, deskB.id, deskB.id], 'the mesa reached the three issues')
    assert.equal((await stats()).acts - aD, 3, 'ONE request per issue')
    assert.equal((await stats()).peeks, 0, 'no read of any issue')
    assert.deepEqual(await chosen(), [], 'the choice is let go with the act')
    assert.deepEqual([(await sum(1)).stage, (await sum(2)).stage, (await sum(3)).stage], [stages0.get(1), stages0.get(2), stages0.get(3)], 'no stage changed')
    await pane.locator('.bd-ln [data-act="lundo"]').click()
    await until((s) => s.many.note === undefined && !s.many.busy && s.many.chosen.length === 3)
    assert.deepEqual([(await sum(1)).desk, (await sum(2)).desk, (await sum(3)).desk], [undefined, deskA, undefined], 'one undo: each issue back to its own desk (none stays none)')
    assert.equal((await stats()).acts - aD, 6, 'the way back is one request per issue too')
    // the key D and the row menu open the same chooser
    await pane.locator('[data-act="boff"]').click()
    await title(1).focus()
    await page.keyboard.press('d')
    await until((s) => s.many.pick?.kind === 'desk')
    await page.keyboard.press('Escape')
    await until((s) => s.many.pick === undefined)

    // ---- 5. close on 2 (an act of the person), and the undo reopens ----
    await choose([7, 8])
    await pane.locator('.bd-lbat [data-k="close"]').click()
    await until((s) => /fechadas/.test(s.many.note || '') && !s.many.busy)
    assert.deepEqual([await stageNow(page, id(7)), await stageNow(page, id(8))], ['closed', 'closed'])
    await pane.locator('.bd-ln [data-act="lundo"]').click()
    await until((s) => s.many.note === undefined && !s.many.busy && s.many.chosen.length === 2)
    assert.deepEqual([await stageNow(page, id(7)), await stageNow(page, id(8))], [stages0.get(7), stages0.get(8)], 'reopened: where each one was')

    // (issue 5 is the stale one the tidy-up counts: a pause would bump its date, so the test leaves it alone)
    // ---- 5b. suspend on 3 chosen, with a reason and without: one request per issue, they stay in sight and in their moment, one undo resumes exactly those ----
    const pauseOf = async (n: number): Promise<any> => (await sum(n)).pause
    await choose([1, 3, 7])
    const a5 = (await stats()).acts, b5 = await built()
    await pane.locator('.bd-lbat [data-k="suspend"]').click()
    await until((s) => /^Suspender 3/.test(s.many.ask || ''))
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'bd-lsi', 'the keyboard is in the reason field')
    assert.equal(await pane.locator('.bd-lsure:not([hidden]) .bd-lsi').count(), 1)
    await page.keyboard.type('espera o cliente')
    await page.keyboard.press('Enter')
    await until((s) => /suspensas/.test(s.many.note || '') && !s.many.busy)
    assert.equal((await stats()).acts - a5, 3, 'one request per issue, no more')
    for (const n of [1, 3, 7]) assert.deepEqual(await pauseOf(n).then((p) => [p.kind, p.reason, p.by]), ['suspended', 'espera o cliente', 'user'])
    assert.equal(await pauseOf(2), undefined, 'the ones not chosen are not touched')
    assert.match(await foot(), /3 suspensas: espera o cliente/)
    // Nobody works on a paused issue: one that was "doing" has started, so it reads "impeded" while paused (rules.ts `stageOf`); the ones that never started stay "planning".
    for (const n of [1, 3, 7]) assert.deepEqual([await stageNow(page, id(n)), await row(n).count()], [stages0.get(n) === 'doing' ? 'impeded' : stages0.get(n), 1], `issue ${n} stays in sight, in the moment of a paused one`)
    assert.equal(await row(1).locator('.bd-md.suspended').count(), 1, 'the row carries the pause mark')
    assert.ok((await built()) - b5 <= 3, `the act builds only the rows it changed: ${(await built()) - b5}`)
    await pane.locator('.bd-ln [data-act="lundo"]').click()
    await until((s) => s.many.note === undefined && !s.many.busy && s.many.chosen.length === 3)
    assert.equal((await stats()).acts - a5, 6, 'the undo is one resume per issue it took')
    for (const n of [1, 3, 7]) assert.equal(await pauseOf(n), undefined, `issue ${n} resumed`)
    for (const n of [1, 3, 7]) assert.equal(await stageNow(page, id(n)), stages0.get(n), `issue ${n} is back in its moment`)
    // no reason: the person may say nothing; an issue already paused is not fit again ("1 de 2")
    await choose([2, 4])
    await pane.locator('.bd-lbat [data-k="suspend"]').click()
    await until((s) => /^Suspender 2/.test(s.many.ask || ''))
    await pane.locator('.bd-lsure [data-act="sureyes"]').click()
    await until((s) => /suspensas/.test(s.many.note || '') && !s.many.busy)
    for (const n of [2, 4]) assert.deepEqual(await pauseOf(n).then((p) => [p.kind, p.reason]), ['suspended', undefined])
    await choose([2, 7])
    assert.ok((await many()).acts.includes('suspend:1 de 2'), 'an issue already suspended is not fit again')
    await pane.locator('.bd-lbat [data-k="suspend"]').click()
    await until((s) => /^Suspender 1 issue/.test(s.many.ask || ''))
    await page.keyboard.press('Escape')
    await until((s) => s.many.ask === undefined)
    assert.equal(await pauseOf(7), undefined, 'cancelled: nothing was sent')
    await ask(page, 'issues', 'resume', { issue: id(2) })
    await ask(page, 'issues', 'resume', { issue: id(4) })
    await choose([])

    // ---- 6. chosen rows move together ----
    await ask(page, 'boards', 'set', { id: bid, order })
    await page.waitForFunction(([b, want]) => JSON.stringify(window.__tether.ext.boards.board(b).listRows['']) === want, [bid, JSON.stringify(order)] as const, { timeout: 10_000 })
    await choose([3, 4])
    await title(3).focus()
    await page.keyboard.press('Alt+ArrowDown')
    await page.waitForFunction(([b, want]) => JSON.stringify(window.__tether.ext.boards.board(b).listRows['']) === want, [bid, JSON.stringify([1, 2, 5, 3, 4, 6, 7, 8].map(id))] as const, { timeout: 10_000 })
    assert.deepEqual(await chosen(), [3, 4], 'the choice stays')
    await pane.locator('.bd-ln [data-act="lundo"]').click()
    await page.waitForFunction(([b, want]) => JSON.stringify(window.__tether.ext.boards.board(b).listRows['']) === want, [bid, JSON.stringify(order)] as const, { timeout: 10_000 })
    await pane.locator('[data-act="boff"]').click()

    // ---- 7. on the row: cells, keys, caret, row menu ----
    const acts7 = (await stats()).acts
    await row(7).locator('.bd-tg').click()
    await until((s) => s.many.pick?.kind === 'tag')
    assert.equal(await page.evaluate(() => document.activeElement?.className), 'bd-pki')
    await page.keyboard.press('Escape')
    await until((s) => s.many.pick === undefined)
    assert.equal(await page.evaluate(() => document.activeElement?.closest?.('.bd-lr')?.dataset.key), id(7), 'Esc gives the keyboard back to the cell')
    await row(7).hover()
    await row(7).locator('.bd-oc').click()
    await until((s) => s.many.pick?.kind === 'owner')
    await page.keyboard.press('ArrowDown')
    assert.equal((await many()).pick.hl, 1, 'the arrows move the lit row')
    await page.keyboard.press('Escape')
    await title(8).focus()
    await page.keyboard.press('o')
    await until((s) => s.many.pick?.kind === 'owner')
    await page.keyboard.press('Escape')
    // With several chosen the row's menu is the batch one; with one, the issue's (its tags are the issue's own).
    await title(7).focus()
    await page.keyboard.press(' ')
    await title(8).focus()
    await page.keyboard.press(' ')
    await row(7).hover()
    await row(7).locator('.bd-qa [data-qa="more"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.tags"]').click()
    await until((s) => s.many.pick?.kind === 'tag')
    await page.keyboard.press('Escape')
    await until((s) => s.many.pick === undefined)
    await page.keyboard.press('Escape') // lets the choice go
    assert.equal((await stats()).acts, acts7, 'opening and closing the chooser sends nothing')

    // ---- 8. tidy up ----
    await until((s) => s.many.tidyCount.issues === 4)
    assert.match(await line(), /4 a arrumar/)
    assert.equal(await pane.locator('.bd-lq [data-act="tidyon"]').count(), 1)
    const rev0 = (await ask<any>(page, 'boards', 'read', { id: bid })).board.rev
    await pane.locator('.bd-lq [data-act="tidyon"]').click()
    await until((s) => s.many.tidy && Object.keys(s.listRows).sort().join() === 'owner,stale,tag')
    const g = (await snap(page, bid)).listRows
    assert.deepEqual([g.tag.length, g.owner.length, g.stale.length], [2, 1, 1], 'sem etiqueta 2, sem dono 1, paradas 1')
    assert.deepEqual(g.stale, [id(5)])
    assert.match(await pane.locator('.bd-gh:has([data-g="tag"])').innerText(), /sem etiqueta\s*2/)
    assert.match(await pane.locator('.bd-gh:has([data-g="stale"])').innerText(), /paradas/)
    assert.match(await line(), /4 a arrumar/)
    assert.equal(await pane.locator('.bd-lq [data-act="tidyoff"]').innerText(), 'Voltar')
    assert.equal((await ask<any>(page, 'boards', 'read', { id: bid })).board.rev, rev0, 'a passing view writes nothing in the board')
    // fix a tag in the row: the cell itself offers
    const t0 = await built()
    await row(1).locator('[data-act="pickat"][data-fd="tag"]').click()
    await until((s) => s.many.pick?.kind === 'tag')
    await page.keyboard.type('som')
    await page.keyboard.press('Enter')
    await until((s) => !s.many.busy && s.listRows.tag?.length === 1, 20_000)
    assert.deepEqual((await snap(page, bid)).listRows.tag, [id(2)], 'fixed: the row left the group')
    await until((s) => s.many.tidyCount.issues === 3)
    assert.match(await line(), /3 a arrumar/, 'the count dropped')
    assert.ok((await tagsOf(1)).includes('som'))
    assert.equal(await page.evaluate(() => document.activeElement?.closest?.('.bd-lr')?.dataset.key), id(2), 'the keyboard went to the row beside it')
    assert.ok((await built()) - t0 <= 3, `fixing builds only what changed: ${(await built()) - t0}`)
    // fix an owner
    await row(4).locator('.bd-gap').click()
    await until((s) => s.many.pick?.kind === 'owner')
    await page.keyboard.type('kai')
    await page.keyboard.press('Enter')
    await until((s) => !s.many.busy && !(s.listRows.owner?.length), 20_000)
    assert.equal((await sum(4)).owner, kai)
    await until((s) => s.many.tidyCount.issues === 2)
    assert.match(await line(), /2 a arrumar/)
    // back to the same list
    await pane.locator('.bd-lq [data-act="tidyoff"]').click()
    await until((s) => !s.many.tidy && Object.keys(s.listRows).join() === '')
    assert.deepEqual(await rows(), order, 'back to the same list, in the same order')
    assert.equal((await ask<any>(page, 'boards', 'read', { id: bid })).board.rev, rev0, 'the record was never written by the tidy-up')

    // ---- 8b. the moments name the rests: a hibernated issue is out of the list until the filter asks for it; suspended stay in their column ----
    await ask(page, 'issues', 'hibernate', { issue: id(2) })
    await ask(page, 'issues', 'suspend', { issue: id(3) })
    await page.waitForFunction((b) => !window.__tether.ext.boards.board(b).listRows[''].includes('i_0000002'), bid, { timeout: 15_000 })
    assert.ok((await rows()).includes(id(3)), 'a suspended issue stays in the list')
    const allStages = ['planning', 'impeded', 'doing', 'presenting', 'closed']
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: [...allStages, 'hibernated'] } })
    await page.waitForFunction((b) => window.__tether.ext.boards.board(b).listRows[''].includes('i_0000002'), bid, { timeout: 15_000 })
    assert.equal((await rows()).length, 8, 'asking for hibernated brings it back beside the others')
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: ['hibernated'] } })
    await page.waitForFunction((b) => window.__tether.ext.boards.board(b).listRows[''].join() === 'i_0000002', bid, { timeout: 15_000 })
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: ['suspended'] } })
    await page.waitForFunction((b) => window.__tether.ext.boards.board(b).listRows[''].join() === 'i_0000003', bid, { timeout: 15_000 })
    assert.deepEqual([stages0.get(3), await stageNow(page, id(3))], ['doing', 'impeded'], 'suspended after it started: nobody works on it, so it reads impeded')
    await ask(page, 'issues', 'resume', { issue: id(2) })
    await ask(page, 'issues', 'resume', { issue: id(3) })
    await ask(page, 'boards', 'set', { id: bid, filter: {} })
    await page.waitForFunction((b) => window.__tether.ext.boards.board(b).listRows[''].length === 8, bid, { timeout: 15_000 })

    // ---- 9. the moment of no issue moved by anything but the close and its undo ----
    for (let n = 1; n <= 8; n++) assert.equal(await stageNow(page, id(n)), stages0.get(n), `issue ${n} is where its own rule has it`)
    assert.deepEqual(errs, [], 'no error in the console')
  } finally {
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
