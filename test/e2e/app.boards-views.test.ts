// E2E of the board's three ways of looking (extensions/boards, slice Q2) in the REAL app: private home and pipe, hidden window, the
// app's own tetherd, no LLM. Done of Q2, in the person's words: "changing the way does not change what I see; the list sorts and groups;
// a number of the panel shows its issues".
//   1. kanban -> lista -> painel -> kanban keeps the cut: the same issue ids and the same count line and filter line;
//   2. the way (view) and the grouping (grp) and the fold are kept in the board: the tab is closed and opened again by its link;
//   3. a number of the panel opens a menu with its issues, and a click on one opens that issue;
//   4. a header sorts (the order of the rows changes), again reverses, a third click gives the board's own order back; the sort is kept in the board's record (slice Q3: every place of the board looks the same way);
//   5. an issue changes while the board is a list: only its row is built, the other rows stay the same nodes;
//   6. captures q2/{list-agent,panel}-{dark,light}-{wide,narrow}.png in BOARDS_SHOTS_DIR/q2 (default C:/atrium/.tmp/boards-shots/q2).
// Run alone: node --test test/e2e/app.boards-views.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner, seedIssue, sleep, snap, writeSettings, type Seed, type StageName } from './boards-kit.ts'

declare const window: any
declare const document: any

const SHOTS = join(process.env.BOARDS_SHOTS_DIR ?? 'C:/atrium/.tmp/boards-shots', 'q2')
const DAY = 86_400_000
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString()
const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

const GOD = { id: 'a1', name: 'god' }
const KNOT = { id: 'a2', name: 'knot' }
// title, stage, tags, owner, days since the last change
const ISSUES: [string, StageName, string[], { id: string; name: string } | null, number][] = [
  ['Pintar a parede da sala', 'planning', ['casa', 'pintura'], GOD, 0],
  ['Pintar a cerca do quintal', 'planning', ['pintura'], KNOT, 1],
  ['Lixar a mesa da varanda', 'planning', [], null, 2],
  ['Pintar o portão', 'doing', ['pintura'], GOD, 0],
  ['Trocar a lâmpada da copa', 'doing', ['casa'], KNOT, 9],
  ['Pintar a janela', 'presenting', ['casa', 'pintura'], GOD, 1],
  ['Consertar a goteira', 'planning', ['casa'], KNOT, 7],
  ['Pintar o muro', 'closed', ['pintura'], KNOT, 3],
]

const paneSel = '.bd-pane'
/** The rows of the list, flat, in the order on screen. */
const flat = (rows: Record<string, string[]>): string[] => Object.values(rows).flat()

test('boards views: the same cut in three ways, kept in the board, the numbers open issues, a header sorts, one row changes; captures', { timeout: 900_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  const seeds: Seed[] = ISSUES.map(([title, stage, tags, owner, days], i) => seedIssue(home, i + 1, title, stage, tags, { owner, updated: ago(days) }))
  const own = new Owner()
  const errors: string[] = []
  try {
    let page: Page, errs: string[]
    ;({ app: own.app, page, errors: errs } = await launch(home, pipe))
    const app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function')
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1366, 900) })
    await sleep(500)

    // ---- the board: no filter, every stage (the daemon's own create), opened by its link ----
    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Casa em obras', filter: {} })).board.id
    await follow(app, `tether://board/${bid}`)
    const ready = (view: string) => page.waitForFunction(([b, v]) => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.view === v && s.draws > 0 }, [bid, view] as const, { timeout: 20_000 })
    await ready('kanban')
    const pane = page.locator(paneSel).first()
    const kanbanIds = async (): Promise<string[]> => flat((await snap(page, bid)).stages).sort()
    const lineAndCount = (): Promise<string> => page.evaluate(() => { const p = [...document.querySelectorAll('.bd-pane')].find((x: any) => x.clientWidth > 0); return `${p.querySelector('.bd-pv').innerText.replace(/\s+/g, ' ').trim()} | ${p.querySelector('.bd-fn').textContent}` })
    const flipTo = async (v: 'kanban' | 'list' | 'panel'): Promise<void> => { await pane.locator(`[data-act="view"][data-v="${v}"]`).click(); await ready(v) }
    const ids0 = await kanbanIds()
    const text0 = await lineAndCount()
    assert.deepEqual(ids0, seeds.map(s => s.id).sort(), 'the kanban holds the eight issues')
    assert.match(text0, /8 issues/)
    const stageCount = (await snap(page, bid)).stages as Record<string, string[]>

    // ---- 1. kanban -> lista -> painel -> kanban: the same cut ----
    await flipTo('list')
    await page.waitForFunction(b => Object.values(window.__tether.ext.boards.board(b).listRows).flat().length > 0, bid)
    const listIds = flat((await snap(page, bid)).listRows).sort()
    assert.deepEqual(listIds, ids0, 'the list holds the same ids')
    assert.equal(await lineAndCount(), text0, 'the same filter line and count in the list')
    await flipTo('panel')
    await page.waitForFunction(b => Object.keys(window.__tether.ext.boards.board(b).panelNumbers).length > 0, bid)
    const numbers = (await snap(page, bid)).panelNumbers as Record<string, number>
    assert.deepEqual([numbers.planning, numbers.doing, numbers.presenting, numbers.closed], ['planning', 'doing', 'presenting', 'closed'].map(s => stageCount[s]!.length), 'the numbers per column are the kanban\'s counts')
    assert.equal(numbers.closed! + numbers.planning! + numbers.doing! + numbers.presenting!, ids0.length)
    assert.equal(numbers.stop, 2, 'paradas: the two untouched for five days or more')
    assert.equal(await lineAndCount(), text0, 'the same filter line and count in the panel')
    const panelRows = flat((await snap(page, bid)).panelRows)
    assert.ok(panelRows.every(id => ids0.includes(id)), 'the panel lists only issues of the cut')
    await flipTo('kanban')
    assert.deepEqual(await kanbanIds(), ids0, 'back to the kanban: the same ids')
    assert.equal(await lineAndCount(), text0)
    assert.equal((await ask<any>(page, 'boards', 'read', { id: bid })).board.filter && Object.keys((await ask<any>(page, 'boards', 'read', { id: bid })).board.filter).length, 0, 'the filter was never touched')
    errors.push(...errs)

    // ---- 3. a number of the panel opens its issues ----
    await flipTo('panel')
    await pane.locator('.bd-pn[data-k="planning"]').click()
    const rows = page.locator('#ctx-menu li[data-row-id^="boards.open."]')
    await rows.first().waitFor()
    assert.equal(await rows.count(), stageCount.planning!.length, 'the menu lists the issues of the number')
    assert.equal(await page.locator('#ctx-menu li[data-row-id="boards.as-list"]').count(), 1, '"Ver como lista" is there')
    assert.ok((await page.locator('.bd-pn[data-k="blk"]').count()) === 0, 'blocked has no number when none is blocked')
    assert.ok((await page.locator('.bd-pn[data-k="sus"]').count()) === 0, 'suspended never shows (nothing is suspended)')
    const clicked = await rows.first().getAttribute('data-row-id')
    await rows.first().click()
    await page.waitForFunction(() => window.__tether.panelIds().some((p: string) => p.startsWith('issue:')), undefined, { timeout: 15_000 })
    const opened = (await page.evaluate(() => window.__tether.panelIds() as string[])).find(p => p.startsWith('issue:'))!
    assert.equal(`boards.open.${opened.slice('issue:'.length)}`, clicked, 'the click opened that issue')
    // "Ver como lista" from the menu changes the way, once
    await page.evaluate(b => window.__tether.activatePanel(`board:${b}`), bid)
    await ready('panel')
    await pane.locator('.bd-pn[data-k="doing"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.as-list"]').click()
    await ready('list')

    // ---- 4. a header sorts, again reverses, the third gives the board's own order back ----
    const order = async (): Promise<string[]> => flat((await snap(page, bid)).listRows)
    const own0 = await order()
    const titleOf = new Map(seeds.map((s, i) => [s.id, ISSUES[i]![0]]))
    const byTitle = [...own0].sort((a, b) => (fold(titleOf.get(a)!) < fold(titleOf.get(b)!) ? -1 : 1))
    const waitOrder = (want: string[]) => page.waitForFunction(([b, w]) => Object.values(window.__tether.ext.boards.board(b).listRows).flat().join() === w.join(), [bid, want] as const)
    await pane.locator('[data-act="sort"][data-k="title"]').click()
    await waitOrder(byTitle)
    await pane.locator('[data-act="sort"][data-k="title"]').click()
    await waitOrder([...byTitle].reverse())
    await pane.locator('[data-act="sort"][data-k="title"]').click()
    await waitOrder(own0)
    assert.deepEqual(await order(), own0, 'a third click: the board\'s own order')
    const revSorted = (await ask<any>(page, 'boards', 'read', { id: bid })).board.rev
    await pane.locator('[data-act="sort"][data-k="owner"]').click()
    await page.waitForFunction(async ([b, r]) => { const x = await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } }); return x.result.board.rev > r && x.result.board.sort?.sort === 'owner' }, [bid, revSorted] as const)
    assert.deepEqual((await ask<any>(page, 'boards', 'read', { id: bid })).board.sort, { sort: 'owner', desc: false }, 'a sort is the board\'s (slice Q3): kept in the record, so every place looks the same way')
    await pane.locator('[data-act="sort"][data-k="owner"]').click()
    await pane.locator('[data-act="sort"][data-k="owner"]').click()
    await waitOrder(own0)
    await page.waitForFunction(async b => { const x = await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } }); return x.result.board.sort === undefined }, bid)

    // ---- 2. grouping and fold are kept in the board: close the tab, open it again by the link ----
    await pane.locator('[data-act="group"]').click()
    await page.locator('#ctx-menu li[data-row-id="boards.group.agent"]').click()
    await page.waitForFunction(b => Object.keys(window.__tether.ext.boards.board(b).listRows).length === 3, bid)
    const groups = Object.keys((await snap(page, bid)).listRows)
    assert.deepEqual([...groups].sort(), ['', 'a1', 'a2'].sort(), 'three groups: god, knot and nobody')
    await pane.locator('.bd-gb[data-g="a2"]').click()
    await page.waitForFunction(b => window.__tether.ext.boards.board(b).listRows.a2.length === 0, bid)
    await page.waitForFunction(async b => { const r = await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } }); return r.result.board.grp === 'agent' && r.result.board.fold?.[0] === 'agent.a2' && r.result.board.view === 'list' }, bid)
    const tab = page.locator(`.tether-tab[data-slot="board:${bid}"]`)
    await tab.hover()
    await tab.locator('.close').click()
    await page.waitForFunction(b => !window.__tether.panelIds().includes(`board:${b}`), bid)
    await follow(app, `tether://board/${bid}`)
    await ready('list')
    await page.waitForFunction(b => Object.keys(window.__tether.ext.boards.board(b).listRows).length === 3, bid)
    const back = (await snap(page, bid)).listRows as Record<string, string[]>
    assert.equal(back.a2!.length, 0, 'the group stays folded')
    assert.ok(back.a1!.length > 0 && back[''] !== undefined, 'the others are open')
    await pane.locator('.bd-gb[data-g="a2"]').click()
    await page.waitForFunction(b => window.__tether.ext.boards.board(b).listRows.a2.length > 0, bid)

    // ---- 5. an issue changes: only its row ----
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('.bd-pane')].find((x: any) => x.clientWidth > 0)
      for (const r of p.querySelectorAll('.bd-lr')) r.__same = true
      const w = window as any
      w.__muts = []
      w.__mo = new MutationObserver(rs => {
        for (const r of rs) {
          const el = (r.target.nodeType === 1 ? r.target : r.target.parentElement) as any
          const sec = el?.closest('.bd-gg')
          w.__muts.push({ g: sec?.querySelector('.bd-gb')?.dataset.g ?? null, cls: el?.className ?? '', kind: r.type })
        }
      })
      w.__mo.observe(p, { subtree: true, childList: true, attributes: true, characterData: true })
    })
    const built0 = (await snap(page, bid)).viewBuilt as number
    const target = seeds[0]! // god's, planning
    await ask(page, 'issues', 'set', { issue: target.id, title: 'Pintar a parede da sala de jantar' })
    await page.waitForFunction(([b, id]) => document.querySelector(`.bd-lr[data-key="${id}"] .bd-lt`)?.textContent?.includes('de jantar'), [bid, target.id] as const, { timeout: 15_000 })
    await sleep(300)
    const muts = await page.evaluate(() => (window as any).__muts as { g: string | null; cls: string; kind: string }[])
    const built1 = (await snap(page, bid)).viewBuilt as number
    const stillSame = await page.evaluate(([id]) => [...document.querySelectorAll('.bd-lr')].filter((r: any) => r.dataset.key !== id).every((r: any) => r.__same === true), [target.id] as const)
    console.log(`one issue changed in the list: ${muts.length} DOM mutations, rows built ${built1 - built0}, groups touched ${JSON.stringify([...new Set(muts.map(m => m.g))])}: ${JSON.stringify(muts)}`)
    assert.equal(built1 - built0, 1, 'one row was built')
    assert.ok(stillSame, 'every other row is the very same node')
    assert.deepEqual([...new Set(muts.filter(m => !/bd-fn|bd-pn/.test(m.cls)).map(m => m.g))].filter(g => g !== 'a1'), [], 'no mutation outside the issue\'s own group (god), but the count')

    // ---- 6. captures: list grouped by agent, and the panel; dark and light, wide and narrow ----
    const size = async (w: number, h: number): Promise<void> => {
      await app.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww!, hh!) }, [w, h])
      await page.waitForFunction(ww => Math.abs(document.documentElement.clientWidth - ww) < 24, w)
      await sleep(400)
    }
    const paneW = (): Promise<number> => page.evaluate(() => [...document.querySelectorAll('.bd-pane')].find((p: any) => p.clientWidth > 0)?.clientWidth ?? 0)
    const sizeTo = async (want: number, gain = 1): Promise<number> => {
      let w = want * gain + 60
      for (let i = 0; i < 6; i++) { await size(Math.round(w), 900); const got = await paneW(); if (Math.abs(got - want) <= 12) return got; w += (want - got) * gain }
      return paneW()
    }
    const setTheme = async (scheme: 'light' | 'dark'): Promise<void> => {
      if ((await page.evaluate(() => document.documentElement.dataset.theme)) === scheme) return
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
      await page.mouse.move(5, 5)
      await sleep(350)
    }
    // the panel needs a blocked and a suspended-free home: the numbers as they are
    const shoot = async (kind: 'list-agent' | 'panel', wide: boolean): Promise<void> => {
      if (kind === 'panel') await flipTo('panel'); else await flipTo('list')
      for (const scheme of ['dark', 'light'] as const) { await setTheme(scheme); await page.screenshot({ path: join(SHOTS, `${kind}-${scheme}-${wide ? 'wide' : 'narrow'}.png`) }) }
    }
    await page.evaluate(b => window.__tether.activatePanel(`board:${b}`), bid)
    await sizeTo(1100)
    await shoot('list-agent', true)
    await shoot('panel', true)
    // narrow: a real split beside a note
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
    assert.ok(await page.locator('.dv-groupview').count() >= 2, 'the board and the note are side by side')
    const narrow = await sizeTo(380, 2)
    assert.ok(narrow > 300 && narrow < 460, `a narrow pane (${narrow})`)
    await shoot('list-agent', false)
    await shoot('panel', false)
    for (const k of ['list-agent', 'panel']) for (const t of ['dark', 'light']) for (const w of ['wide', 'narrow']) assert.ok(existsSync(join(SHOTS, `${k}-${t}-${w}.png`)), `${k}-${t}-${w}.png`)
    errors.push(...errs)
    assert.deepEqual(errors, [], 'no error in the console')
  } finally {
    await own.stop()
    if (existsSync(home)) await removeHome(home).catch(() => {})
    console.log(`test processes still alive: ${JSON.stringify(own.alive())}`)
  }
})
