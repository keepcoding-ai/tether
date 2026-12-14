// E2E of the issue board (extensions/boards, slice Q1) in the REAL app: private home and pipe, hidden window, the app's own tetherd,
// no LLM. The extension is off in the factory list and requires issues, so the home turns both on.
// The done of Q1, in the person's words: "in a test tether I create a board through the +, change the filter, close it, reopen it by
// the link, and it comes back the same. An issue changes and the board follows."
//   1. the home holds issues in every stage (made through the issues' own requests); the `+` (Ctrl+N, then `*` and a name) creates the board;
//   2. the filter changes through the screen's own menus (a stage out, a kept word); the daemon's record carries it;
//   3. the tab is closed by its close button and the board is opened again by tether://board/<id>: the same name, the same filter
//      line, the same cards in each column, the same counts;
//   4. an issue changes stage from outside (the issues' `item` request): its card moves column and both totals change, with no
//      new reading (the event carried it); an issue that leaves the filter goes, one that enters comes;
//   5. captures of the board (board-{dark,light}-{wide,narrow}.png, the narrow ones in a REAL narrow pane: a split beside a note)
//      in BOARDS_SHOTS_DIR (default C:/atrium/.tmp/boards-shots).
// Run alone: node --test test/e2e/app.boards-live.test.ts   (one E2E at a time: the build is remade; BOARDS_LIVE_KEEP=1 keeps the home)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, createBoardByPlus, follow, freeRamGB, launch, OPEN_CUT, Owner, seedIssue, sleep, snap, stageNow, writeSettings, type Seed } from './boards-kit.ts'

declare const window: any
declare const document: any

const SHOTS = process.env.BOARDS_SHOTS_DIR ?? 'C:/atrium/.tmp/boards-shots'
const BOARD_NAME = 'Pintura da casa'

/** What a person reads of a board: its name, its filter line, and per column the cards (by title) and the total. */
interface Look { name: string; tab: string; line: string; columns: Record<string, { total: string; titles: string[] }>; count: string }

async function look(page: Page, board: string): Promise<Look> {
  return page.evaluate(b => {
    const pane = [...document.querySelectorAll('.bd-pane')].find((p: any) => p.clientWidth > 0)
    const columns: Record<string, { total: string; titles: string[] }> = {}
    for (const c of pane.querySelectorAll('.bd-kc')) columns[c.dataset.stage] = { total: c.querySelector('.bd-kn').textContent, titles: [...c.querySelectorAll('.bd-card .bd-t')].map((t: any) => (t.textContent as string).slice(t.querySelector('.bd-no').textContent.length + 1)).sort() }
    const tab = document.querySelector(`.tether-tab[data-slot="board:${b}"]`)
    return {
      name: pane.querySelector('.bd-name').textContent, tab: tab?.textContent ?? '', line: pane.querySelector('.bd-pv').innerText.replace(/\s+/g, ' ').trim(),
      columns, count: pane.querySelector('.bd-fn').textContent,
    }
  }, board)
}

test('boards live: create by the +, change the filter, close, reopen by the link, an issue changes and the board follows; captures', { timeout: 900_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  // The home: issues in every stage, written before the app starts (the plan is the agent's: the person's requests cannot make one).
  const seeds: Record<string, Seed> = {}
  for (const [i, [key, title, stage]] of ([
    ['parede', 'Pintar a parede da sala', 'planning'], ['cerca', 'Pintar a cerca do quintal', 'planning'], ['mesa', 'Lixar a mesa da varanda', 'planning'],
    ['portao', 'Pintar o portão', 'doing'], ['janela', 'Pintar a janela', 'presenting'], ['muro', 'Pintar o muro', 'closed'],
  ] as const).entries()) seeds[key] = seedIssue(home, i + 1, title, stage)
  const own = new Owner()
  const all: string[] = []
  try {
    let page: Page, errors: string[]
    ;({ app: own.app, page, errors } = await launch(home, pipe))
    const app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function' && typeof window.__tether.ext?.issues?.issue === 'function')

    const size = async (w: number, h: number): Promise<void> => {
      await app.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww!, hh!) }, [w, h])
      await page.waitForFunction(ww => Math.abs(document.documentElement.clientWidth - ww) < 24, w)
      await sleep(400)
    }
    /** The board pane on show: the one with a width (the other tabs of its group are hidden). */
    const paneW = (): Promise<number> => page.evaluate(() => [...document.querySelectorAll('.bd-pane')].find((p: any) => p.clientWidth > 0)?.clientWidth ?? 0)
    const sizeTo = async (want: number, h = 900, gain = 1): Promise<number> => {
      let w = want * gain + 60
      for (let i = 0; i < 6; i++) {
        await size(Math.round(w), h)
        const got = await paneW()
        if (Math.abs(got - want) <= 12) return got
        w += (want - got) * gain
      }
      return paneW()
    }
    const setTheme = async (scheme: 'light' | 'dark'): Promise<void> => {
      if ((await page.evaluate(() => document.documentElement.dataset.theme)) === scheme) return
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
      await page.mouse.move(5, 5)
      await sleep(350)
    }
    await size(1366, 900)

    // ---- the issues are in their stages as the daemon reads them ----
    assert.deepEqual(await Promise.all(Object.values(seeds).map(x => stageNow(page, x.id))), ['planning', 'planning', 'planning', 'doing', 'presenting', 'closed'], 'the issues are in their stages')

    // ---- 1. the `+` creates the board (born "desta mesa"); the old "em aberto" cut is put back ----
    const bid = await createBoardByPlus(page, BOARD_NAME, { asBorn: true })
    console.log(`board ${bid} created through the +`)
    // Born where the `+` was opened: in a desk it is "desta mesa" alone, never "em aberto" with it. Then the old cut, and on as it was.
    const born = (await ask<any>(page, 'boards', 'read', { id: bid })).board
    assert.deepEqual(born.filter, { desk: ['here'] }, `the board is born "desta mesa" (${JSON.stringify(born.filter)})`)
    await ask(page, 'boards', 'set', { id: bid, filter: { mom: [...OPEN_CUT] } })
    assert.ok(existsSync(join(home, 'boards')) && readdirSync(join(home, 'boards')).length > 0, 'the record is on disk, in the daemon\'s home')
    await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && Object.keys(s.stages).length > 0 }, bid)
    const first = await look(page, bid)
    console.log('first look', JSON.stringify(first))
    assert.equal(first.name, BOARD_NAME)
    assert.match(first.tab, /Pintura da casa/, 'the tab says the name')
    assert.deepEqual(Object.keys(first.columns), ['planning', 'doing', 'presenting'], 'em aberto: three columns, no closed')
    assert.deepEqual(first.columns.planning!.titles.sort(), ['Lixar a mesa da varanda', 'Pintar a cerca do quintal', 'Pintar a parede da sala'], 'planning cards')
    assert.deepEqual(first.columns.doing!.titles, ['Pintar o portão'])
    assert.deepEqual(first.columns.presenting!.titles, ['Pintar a janela'])
    assert.equal(first.columns.planning!.total, '3')
    assert.match(first.line, /em aberto/)

    // ---- 2. the filter changes through the screen's own menus ----
    const pane = page.locator('.bd-pane').first()
    await pane.locator('[data-act="cond"][data-k="mom"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.mom.presenting"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.mom.closed"]').click()
    await page.keyboard.press('Escape')
    await page.waitForFunction(b => { const k = Object.keys(window.__tether.ext.boards.board(b).stages).join(); return k === 'planning,doing,closed' }, bid)
    await pane.locator('.bd-q input').focus()
    await page.keyboard.type('pintar')
    await page.keyboard.press('Control+Enter')
    await page.waitForFunction(b => (window.__tether.ext.boards.board(b).word ?? '') === '', bid)
    const record = (await ask<any>(page, 'boards', 'read', { id: bid })).board
    assert.deepEqual(record.filter, { mom: ['planning', 'doing', 'closed'], text: 'pintar' }, `the daemon holds the new filter (${JSON.stringify(record.filter)})`)
    await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return Object.keys(s.stages).join() === 'planning,doing,closed' && s.stages.planning.length === 2 && s.stages.closed.length === 1 }, bid, { timeout: 15_000 })
    const before = await look(page, bid)
    const beforeRaw = await snap(page, bid)
    console.log('before closing', JSON.stringify(before))
    assert.deepEqual(before.columns.planning!.titles.sort(), ['Pintar a cerca do quintal', 'Pintar a parede da sala'])
    assert.deepEqual(before.columns.doing!.titles, ['Pintar o portão'])
    assert.equal(before.columns.planning!.total, '2')
    assert.equal(before.columns.doing!.total, '1')
    assert.deepEqual(before.columns.closed!.titles, ['Pintar o muro'])
    assert.match(before.line, /pintar/i)
    all.push(...errors)

    // ---- 3. close the tab (its close button) and open it again by the link ----
    const tab = page.locator(`.tether-tab[data-slot="board:${bid}"]`)
    await tab.hover()
    await tab.locator('.close').click()
    await page.waitForFunction(b => !window.__tether.panelIds().includes(`board:${b}`), bid)
    assert.equal(await snap(page, bid), undefined, 'the closed board has no pane (nothing is held)')
    await follow(app, `tether://board/${bid}`)
    await page.waitForFunction(b => window.__tether.panelIds().includes(`board:${b}`), bid)
    await page.waitForFunction(b => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && Object.keys(s.stages).length > 0 }, bid)
    const after = await look(page, bid)
    console.log('after reopening', JSON.stringify(after))
    assert.deepEqual(after, before, 'it comes back the same: name, tab, filter line, cards per column, totals')
    assert.deepEqual((await ask<any>(page, 'boards', 'read', { id: bid })).board.filter, record.filter, 'and the same record')
    const reopened = await snap(page, bid)
    assert.equal(reopened.name, beforeRaw.name)
    assert.deepEqual(Object.fromEntries(Object.entries(reopened.stages as Record<string, string[]>).map(([k, v]) => [k, [...v].sort()])),
      Object.fromEntries(Object.entries(beforeRaw.stages as Record<string, string[]>).map(([k, v]) => [k, [...v].sort()])), 'the same cards (ids) per column')

    // ---- 4. an issue changes from outside and the board follows ----
    const col = async (): Promise<Record<string, string[]>> => Object.fromEntries(Object.entries((await look(page, bid)).columns).map(([k, v]) => [k, v.titles.sort()]))
    const totals = async (): Promise<Record<string, string>> => Object.fromEntries(Object.entries((await look(page, bid)).columns).map(([k, v]) => [k, v.total]))
    const reads0 = (await snap(page, bid)).reads
    // The stage moves: closing a doing issue (the issues' own `close`) takes its card from doing to closed.
    await ask(page, 'issues', 'close', { issue: seeds.portao!.id })
    await page.waitForFunction(([b, id]) => window.__tether.ext.boards.board(b).stages.closed.includes(id), [bid, seeds.portao!.id] as const, { timeout: 15_000 })
    assert.deepEqual(await col(), { planning: ['Pintar a cerca do quintal', 'Pintar a parede da sala'], doing: [], closed: ['Pintar o muro', 'Pintar o portão'] }, 'the card moved from doing to closed')
    assert.deepEqual(await totals(), { planning: '2', doing: '0', closed: '2' }, 'both totals changed (doing 1 -> 0, closed 1 -> 2)')
    // One enters (a new issue with the word), one leaves (its title no longer has it).
    await ask(page, 'issues', 'create', { title: 'Pintar o banco do jardim' })
    await page.waitForFunction(b => window.__tether.ext.boards.board(b).stages.planning.length === 3, bid, { timeout: 15_000 })
    await ask(page, 'issues', 'set', { issue: seeds.parede!.id, title: 'Lixar a parede da sala' })
    await page.waitForFunction(([b, id]) => !window.__tether.ext.boards.board(b).stages.planning.includes(id), [bid, seeds.parede!.id] as const, { timeout: 15_000 })
    // And it moves back: reopened, the closed issue is doing again.
    await ask(page, 'issues', 'reopen', { issue: seeds.portao!.id })
    await page.waitForFunction(([b, id]) => window.__tether.ext.boards.board(b).stages.doing.includes(id), [bid, seeds.portao!.id] as const, { timeout: 15_000 })
    console.log('after the changes', JSON.stringify(await look(page, bid)))
    assert.deepEqual(await col(), { planning: ['Pintar a cerca do quintal', 'Pintar o banco do jardim'], doing: ['Pintar o portão'], closed: ['Pintar o muro'] })
    assert.deepEqual(await totals(), { planning: '2', doing: '1', closed: '1' })
    assert.equal((await snap(page, bid)).reads, reads0, 'no new reading in any of these: the events carried them')
    all.push(...errors)

    // ---- 5. captures: wide and narrow (a real split beside a note), light and dark ----
    await sizeTo(1100, 900)
    for (const scheme of ['dark', 'light'] as const) {
      await setTheme(scheme)
      await page.screenshot({ path: join(SHOTS, `board-${scheme}-wide.png`) })
    }
    const notes = join(home, 'notas')
    mkdirSync(notes)
    const notePath = join(notes, 'ao-lado.md')
    writeFileSync(notePath, '# Ao lado\n\nUma nota para dividir a guia.\n')
    await setTheme('dark')
    await page.evaluate(p => window.__tether.openNote(p), notePath)
    await page.waitForSelector('.cm-content')
    await sleep(500)
    const nt = page.locator('.dv-tab', { hasText: 'ao-lado.md' }).first()
    const tb = (await nt.boundingBox())!
    const gb = (await page.locator('.dv-groupview').first().boundingBox())!
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2)
    await page.mouse.down()
    await page.mouse.move(tb.x + tb.width / 2 + 20, tb.y + 60, { steps: 6 })
    await page.mouse.move(gb.x + gb.width - 40, gb.y + gb.height / 2, { steps: 12 })
    await sleep(300)
    await page.mouse.up()
    await sleep(500)
    assert.equal(await page.locator('.dv-groupview').count() >= 2, true, 'the board and the note are side by side (a split)')
    // The board's group is the narrow one: the window is made so that the pane has about 380 px.
    const narrow = await sizeTo(380, 900, 2)
    console.log('narrow pane', narrow)
    assert.ok(narrow > 300 && narrow < 460, `a narrow pane (${narrow})`)
    for (const scheme of ['dark', 'light'] as const) {
      await setTheme(scheme)
      await page.screenshot({ path: join(SHOTS, `board-${scheme}-narrow.png`) })
    }
    for (const f of ['board-dark-wide.png', 'board-light-wide.png', 'board-dark-narrow.png', 'board-light-narrow.png']) assert.ok(existsSync(join(SHOTS, f)), `${f} was captured`)
    all.push(...errors)
    assert.deepEqual(all, [], 'no error in the console')
  } finally {
    await own.stop()
    if (process.env.BOARDS_LIVE_KEEP === '1') console.log(`home kept: ${home}`)
    else if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
