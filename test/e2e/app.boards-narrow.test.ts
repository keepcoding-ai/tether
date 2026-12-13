// E2E of the narrow kanban (extensions/boards, slice Q7) in the REAL app: private home and pipe, hidden window, the app's own tetherd, no LLM.
// Where the columns do not all fit, the board's own choice (kept in its record, `kn`) says how they give way, the same three as the pane
// groups' (menu "Mostrar colunas como", entries as "Mostrar painéis como"):
//   1. wide: all four columns open, no mode applied, and the menu does not offer the choice;
//   2. narrow, sanfona horizontal (the default): the closed columns are 24 px rails, and the orange "espera você" shows on a closed one;
//   3. sanfona vertical (chosen by the ⋯ menu): one 24 px bar per column, ONE open, bars above and below it, the board inside its place
//      (nothing runs past), a click on a bar opens it and closes the other; the orange still shows on a closed bar;
//   4. guias: a strip of tabs (count and orange on each), one column shown;
//   5. the mode is kept in the board: the tab is closed and opened again by its link and the same mode is there; horizontal takes the field away.
// Run alone: node --test test/e2e/app.boards-narrow.test.ts   (TETHER_* unset; one E2E at a time; BOARDS_NO_BUILD=1 skips the build)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ask, build, follow, freeRamGB, launch, Owner, seedIssue, sleep, writeSettings, type StageName } from './boards-kit.ts'

declare const window: any
declare const document: any

const GOD = { id: 'a1', name: 'god' }
// title, stage, with a question to the person (the orange)
const ISSUES: [string, StageName, boolean][] = [
  ['Pintar a parede', 'planning', true],
  ['Lixar a mesa', 'planning', false],
  ['Pintar o portão', 'doing', false],
  ['Trocar a lâmpada', 'doing', false],
  ['Pintar a janela', 'presenting', true],
  ['Pintar o muro', 'closed', false],
]
const STAGES = ['planning', 'doing', 'presenting', 'closed']

/** What the screen shows of the kanban now, read in one pass. */
interface Look {
  kb: { w: number; h: number; scrollH: number; clientH: number; vert: boolean; tabs: boolean; top: number; bottom: number }
  cols: { stage: string; slim: boolean; on: boolean; display: string; w: number; barH: number; barTop: number; barDisplay: string; wait: string; waitShown: boolean; scrollDisplay: string }[]
  tabs: { hidden: boolean; items: { stage: string; selected: boolean; count: string; wait: string; waitShown: boolean }[] }
}

const look = (page: Page): Promise<Look> => page.evaluate(() => {
  const p = [...document.querySelectorAll('.bd-pane')].find((x: any) => x.clientWidth > 0) as HTMLElement
  const kb = p.querySelector('.bd-kb') as HTMLElement
  const r = kb.getBoundingClientRect()
  const shown = (e: Element | null): boolean => !!e && !(e as HTMLElement).hidden && (e as HTMLElement).getBoundingClientRect().width > 0
  const cols = [...kb.querySelectorAll(':scope > .bd-kc')].map((c: any) => {
    const bar = c.querySelector('.bd-kr') as HTMLElement
    const cr = c.getBoundingClientRect()
    const br = bar.getBoundingClientRect()
    const w = bar.querySelector('.bd-kw')
    return {
      stage: c.dataset.stage as string, slim: c.classList.contains('slim'), on: c.classList.contains('on'), display: getComputedStyle(c).display,
      w: cr.width, barH: br.height, barTop: br.top, barDisplay: getComputedStyle(bar).display, wait: w?.textContent ?? '', waitShown: shown(w),
      scrollDisplay: getComputedStyle(c.querySelector('.bd-scroll')).display,
    }
  })
  const strip = p.querySelector('.bd-ktabs') as HTMLElement | null
  const items = [...(strip?.querySelectorAll('.bd-ktb') ?? [])].map((t: any) => ({
    stage: t.dataset.stage as string, selected: t.getAttribute('aria-selected') === 'true', count: t.querySelector('.bd-kn').textContent as string,
    wait: t.querySelector('.bd-kw').textContent as string, waitShown: shown(t.querySelector('.bd-kw')),
  }))
  return { kb: { w: r.width, h: r.height, scrollH: kb.scrollHeight, clientH: kb.clientHeight, vert: kb.classList.contains('vert'), tabs: kb.classList.contains('tabs'), top: r.top, bottom: r.bottom }, cols, tabs: { hidden: !strip || strip.hidden, items } }
})

test('boards narrow: three ways for a narrow kanban, kept in the board; rails of 24 px; the orange on a closed column; a wide board shows all', { timeout: 900_000 }, async () => {
  console.log(`free RAM before the run: ${freeRamGB()} GB`)
  build()
  const home = tempHome()
  writeSettings(home)
  const pipe = uniquePipe(home)
  ISSUES.forEach(([title, stage, asks], i) => seedIssue(home, i + 1, title, stage, [], { owner: GOD, ...(asks ? { asks: [{ question: 'Posso seguir?' }] } : {}) }))
  const own = new Owner()
  try {
    let page: Page
    ;({ app: own.app, page } = await launch(home, pipe))
    const app = own.app!
    await own.claimDaemon(page)
    await page.waitForFunction(() => typeof window.__tether.ext?.boards?.board === 'function')
    const size = async (w: number, h: number): Promise<void> => { await app.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww!, hh!) }, [w, h]); await sleep(600) }
    await size(1700, 900)

    const bid = (await ask<{ board: { id: string } }>(page, 'boards', 'create', { name: 'Casa em obras', filter: {} })).board.id
    await follow(app, `tether://board/${bid}`)
    const ready = (): Promise<unknown> => page.waitForFunction((b) => { const s = window.__tether.ext.boards.board(b); return s?.visible && !s.stale && s.view === 'kanban' && s.draws > 0 }, bid, { timeout: 20_000 })
    await ready()
    const pane = page.locator('.bd-pane').first()
    const record = async (): Promise<any> => (await ask<any>(page, 'boards', 'read', { id: bid })).board
    const menuHas = async (): Promise<boolean> => {
      await pane.locator('.bd-h1 .ab-more').click()
      await page.locator('#ctx-menu').waitFor()
      const n = await page.locator('#ctx-menu li[data-row-id^="group:Mostrar colunas como"]').count()
      await page.keyboard.press('Escape')
      await page.locator('#ctx-menu').waitFor({ state: 'hidden' })
      return n > 0
    }
    const choose = async (view: string): Promise<void> => {
      await pane.locator('.bd-h1 .ab-more').click()
      await page.locator('#ctx-menu li[data-row-id^="group:Mostrar colunas como"]').click()
      await page.locator(`li[data-row-id="boards.kn-${view}"]`).click()
    }
    const until = (fn: (l: Look) => boolean, why: string): Promise<void> => page.waitForFunction(() => true).then(async () => {
      for (let i = 0; i < 80; i++) { if (fn(await look(page))) return; await sleep(150) }
      assert.fail(`${why}: ${JSON.stringify(await look(page))}`)
    })

    // ---- 1. wide: all open, no mode, no choice in the menu ----
    const wide = await look(page)
    assert.deepEqual(wide.cols.map(c => c.stage), STAGES, 'four columns, in order')
    assert.ok(wide.cols.every(c => !c.slim && !c.on && c.barDisplay === 'none'), 'every column open, no rail')
    assert.ok(!wide.kb.vert && !wide.kb.tabs && wide.tabs.hidden, 'no mode applied when nothing is narrow')
    assert.equal(await menuHas(), false, 'wide: "Mostrar colunas como" is not offered')

    // ---- 2. narrow, sanfona horizontal (the default) ----
    await size(560, 800)
    await until(l => l.cols.some(c => c.slim), 'rails appear in a narrow place')
    const h = await look(page)
    const rails = h.cols.filter(c => c.slim)
    assert.ok(rails.length >= 2 && rails.length < 4, 'one or two columns open, the others rails')
    for (const r of rails) assert.ok(Math.abs(r.w - 24) < 0.6, `${r.stage}: the rail is 24 px wide (${r.w})`)
    assert.ok(!h.kb.vert && !h.kb.tabs && h.tabs.hidden, 'horizontal: no vertical, no tabs')
    const orangeRail = rails.filter(r => r.waitShown)
    assert.ok(orangeRail.length > 0, 'the orange shows on a closed column')
    for (const r of orangeRail) assert.equal(r.wait, '1')
    assert.equal(await menuHas(), true, 'narrow: "Mostrar colunas como" is offered')
    assert.equal((await record()).kn, undefined, 'the default is not written')
    // the three choices, as the panes'
    await pane.locator('.bd-h1 .ab-more').click()
    await page.locator('#ctx-menu li[data-row-id^="group:Mostrar colunas como"]').click()
    const labels = await page.locator('li[data-row-id^="boards.kn-"]').allInnerTexts()
    assert.deepEqual(labels.map(t => t.trim()), ['Guias', 'Sanfona vertical', 'Sanfona horizontal'])
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape')

    // ---- 3. sanfona vertical ----
    await choose('vertical')
    await until(l => l.kb.vert, 'the vertical accordion is on')
    const v = await look(page)
    assert.equal(v.cols.length, 4)
    assert.ok(v.cols.every(c => !c.slim && c.barDisplay !== 'none' && Math.abs(c.barH - 24) < 0.6), `one 24 px bar per column (${v.cols.map(c => c.barH)})`)
    assert.equal(v.cols.filter(c => c.on).length, 1, 'only one column is open')
    const openAt = v.cols.findIndex(c => c.on)
    assert.ok(v.cols.every(c => c.on || c.scrollDisplay === 'none'), 'the closed columns show no content')
    assert.ok(v.kb.scrollH <= v.kb.clientH + 1, `the board does not grow past its place (${v.kb.scrollH} > ${v.kb.clientH})`)
    const rect = await page.evaluate(() => { const p = [...document.querySelectorAll('.bd-pane')].find((x: any) => x.clientWidth > 0) as HTMLElement; const o = p.querySelector('.bd-kc.on .bd-scroll') as HTMLElement; const b = p.querySelector('.bd-body') as HTMLElement; const r = o.getBoundingClientRect(); const br = b.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: r.height, bodyBottom: br.bottom, bodyTop: br.top, bars: [...p.querySelectorAll('.bd-kb > .bd-kc > .bd-kr')].map((x: any) => x.getBoundingClientRect().top) } })
    assert.ok(rect.h > 24, 'the open column fills the room that is left')
    assert.ok(rect.bottom <= rect.bodyBottom + 1 && rect.top >= rect.bodyTop, 'the open column stays inside the body')
    assert.ok(openAt >= 0 && (openAt === 0 || rect.bars[openAt]! > rect.bars[0]!), 'bars above and below the open column when it is in the middle')
    const closedShown = v.cols.filter(c => !c.on && c.waitShown)
    assert.ok(closedShown.length > 0, 'the orange shows on a closed bar')
    // a click on a bar opens it and closes the other
    const target = v.cols.find(c => !c.on)!.stage
    await pane.locator(`.bd-kc[data-stage="${target}"] > .bd-kr`).click()
    await until(l => l.cols.find(c => c.stage === target)!.on, 'the clicked column opens')
    const v2 = await look(page)
    assert.equal(v2.cols.filter(c => c.on).length, 1, 'still one open')
    assert.ok(!v2.cols[openAt]!.on || v2.cols[openAt]!.stage === target, 'the other closed')
    assert.ok(v2.kb.scrollH <= v2.kb.clientH + 1, 'still inside its place')
    await page.waitForFunction(async b => (await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } })).result.board.kn === 'vertical', bid)

    // ---- 4. guias ----
    await choose('tabs')
    await until(l => l.kb.tabs && !l.tabs.hidden, 'the tabs are on')
    const t = await look(page)
    assert.deepEqual(t.tabs.items.map(i => i.stage), STAGES, 'one tab per column, in order')
    assert.equal(t.tabs.items.filter(i => i.selected).length, 1, 'one tab selected')
    assert.equal(t.cols.filter(c => c.display !== 'none').length, 1, 'one column shown')
    assert.ok(t.tabs.items.find(i => i.stage === 'planning')!.count === '2', 'the tab holds the count')
    const sel = t.tabs.items.find(i => i.selected)!.stage
    const orangeTabs = t.tabs.items.filter(i => i.waitShown)
    assert.ok(orangeTabs.length > 0 && orangeTabs.every(i => i.wait === '1' && i.stage !== sel), 'the orange shows on a tab that is not open')
    const other = t.tabs.items.find(i => !i.selected)!.stage
    await pane.locator(`.bd-ktb[data-stage="${other}"]`).click()
    await until(l => l.tabs.items.find(i => i.stage === other)!.selected && l.cols.filter(c => c.display !== 'none').length === 1, 'another tab opens its column')
    assert.equal((await look(page)).cols.find(c => c.display !== 'none')!.stage, other)

    // ---- 5. kept in the board: close the tab, open it again by its link ----
    await page.waitForFunction(async b => (await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } })).result.board.kn === 'tabs', bid)
    const tab = page.locator(`.tether-tab[data-slot="board:${bid}"]`)
    await tab.hover()
    await tab.locator('.close').click()
    await page.waitForFunction(b => !window.__tether.panelIds().includes(`board:${b}`), bid)
    await follow(app, `tether://board/${bid}`)
    await ready()
    await until(l => l.kb.tabs && !l.tabs.hidden, 'the mode survives close and reopen')
    // horizontal takes the field away; an old record (no field) is horizontal
    await choose('horizontal')
    await until(l => !l.kb.tabs && l.cols.some(c => c.slim), 'back to the horizontal accordion')
    await page.waitForFunction(async b => (await window.tether.request({ t: 'ext-request', ext: 'boards', name: 'read', args: { id: b } })).result.board.kn === undefined, bid)
    // the agents' door sets it too
    const set = await ask<any>(page, 'boards', 'set', { id: bid, kn: 'vertical' })
    assert.equal(set.board.kn, 'vertical')
    await until(l => l.kb.vert, 'a change from outside is drawn')
    await ask<any>(page, 'boards', 'set', { id: bid, kn: 'horizontal' })
    await until(l => !l.kb.vert && l.cols.some(c => c.slim), 'taken away from outside')
    // wide again: every column open, whatever the mode kept
    await ask<any>(page, 'boards', 'set', { id: bid, kn: 'tabs' })
    await until(l => l.kb.tabs, 'tabs again')
    await size(1700, 900)
    await until(l => !l.kb.tabs && l.cols.every(c => !c.slim && !c.on && c.display !== 'none'), 'wide: all open again')
    assert.ok((await look(page)).tabs.hidden, 'the strip is gone with the room')
  } finally {
    const alive = await own.stop()
    removeHome(home)
    console.log('test processes still alive:', alive)
  }
})
