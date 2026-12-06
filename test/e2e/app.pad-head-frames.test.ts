// E2E of the pads that hold panes (frame-pads: "Prancheta do painel", "da mesa", "global") on the model of the pads' bar,
// in the real window (hidden, a tetherd in this process on a private home and pipe):
//   1. no tab at all (the panel pad with no panel in focus): the bar shows the pad's name, with its "⋯" and X;
//   2. the desk pad with four tabs: ONE bar (`.pad-head`), inside the card, 32 px, on the tab strip's tone; the tabs and
//      the "+" are in it, where the other pads show their name; at its end the pane's pins, the pad's own group pinned
//      (the pad's icon and a caret), ONE "⋯" and the X; no floating "⋯", no second row;
//   3. the "⋯" is the pane's menu with the pad's rows in one submenu named for the pad; the pinned group opens those rows;
//   4. narrowing the pad step by step, the bar gives way in the model's order: the tabs shrink to their least width, the
//      pins drop their text, the pins leave, the inactive tabs leave to the "+N" from the end to the start, the "+" leaves
//      (it is a row of the "⋯" then), the active tab shrinks; the active tab, the "+N", the "⋯" and the X never leave;
//      widening back gives, width by width, what narrowing gave;
//   5. the "+N" lists the tabs that left; choosing one makes it the active tab, in the bar;
//   6. a closed pad resized measures nothing (the bar's fits and the tabs' passes), and pays when it opens again;
//   7. the X closes the pad.
// Every kill goes through test/kill.ts (pid + creation time); the daemon here is closed in-process.
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { ctxRows, revealCtxItem } from './ctx-menu-helpers.ts'
import { killElectron } from './electron.ts'

type Stats = { measures: number; tabFits?: number }
type Hooks = {
  togglePad(id: string): void
  actionBars(reset?: boolean): Stats
  sidebars(): { left: { open?: string }; right: { open?: string } } | undefined
  focusablePanel(): string | undefined
}
type UiDoc = Record<string, unknown> & { menus?: unknown }
declare const window: { __tether: Hooks; tether: { getUi(): Promise<UiDoc>; setUi(ui: UiDoc): void } }
interface Rect { left: number; right: number; top: number; bottom: number; width: number; height: number }
interface El {
  hidden: boolean; dataset: Record<string, string>; classList: { contains(c: string): boolean }; style: Record<string, string>
  textContent: string | null; parentElement: El | null
  getBoundingClientRect(): Rect; querySelectorAll(s: string): ArrayLike<El>; querySelector(s: string): El | null; closest(s: string): El | null
}
declare const document: { querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El> }
declare function getComputedStyle(e: El): { display: string; backgroundColor: string; borderBottomWidth: string; getPropertyValue(p: string): string }
declare function requestAnimationFrame(cb: () => void): void

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const PANEL_PAD = 'frame-pads.panel'
const DESK_PAD = 'frame-pads.desk'
const WRAPPER = `#pads .pad.shown[data-pad="${DESK_PAD}"]`
/** The pad's own group as the marks name it (main.ts padSubmenu). */
const PAD_GROUP = `group:pad:${DESK_PAD}`
const DETAILS = 'pane.details'
/** The pins in the order they give way (both in the default mode: from the end of the bar to its start). */
const ORDER = [PAD_GROUP, DETAILS]
const PINS = [
  { id: DETAILS, mode: 'none', text: true },
  { id: PAD_GROUP, mode: 'none', text: true },
]
const TABS = 4
/** The least width of a tab in a pad's bar, and of the active one at its last (app/renderer/pad-tabs-rules.ts). */
const TAB_MIN = 84
const TAB_TINY = 44

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

before(() => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
})

/** Two frames: a pass of the bar runs on the frame after the observer. */
const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

/** Closes the open context menu, submenus included. */
async function closeMenu(page: Page): Promise<void> {
  for (let i = 0; i < 4 && await page.locator('#ctx-menu').count() > 0; i++) await page.keyboard.press('Escape')
  assert.equal(await page.locator('#ctx-menu').count(), 0, 'the menu closed')
}

type State = {
  width: number
  /** The tabs in the strip's order: whether each is in the bar, and how wide. */
  tabs: { id: string; active: boolean; out: boolean; width: number; inside: boolean }[]
  noText: string[]; hidden: string[]
  /** The "+N": its text while it shows. */
  more: string | null; moreIn: boolean
  plus: boolean
  menuIn: boolean; closeIn: boolean
}

const readState = (page: Page, width: number, sel = WRAPPER): Promise<State> =>
  page.evaluate(([s, w]) => {
    const wrapper = document.querySelector(s)!
    const head = wrapper.querySelector('.pad-head')!
    const h = head.getBoundingClientRect()
    const inside = (r: Rect): boolean => r.width > 0 && r.left >= h.left - 0.5 && r.right <= h.right + 0.5
    const shows = (e: El | null): e is El => !!e && !e.hidden && getComputedStyle(e).display !== 'none'
    const tabs = [...(head.querySelectorAll('.dv-tabs-container > .dv-tab') as unknown as El[])].map(t => {
      const r = t.getBoundingClientRect()
      const out = !shows(t)
      return { id: t.querySelector('[data-slot]')!.dataset.slot!, active: t.classList.contains('dv-active-tab'), out, width: out ? 0 : Math.round(r.width * 10) / 10, inside: !out && inside(r) }
    })
    const acts = [...(head.querySelectorAll('.action-bar .ab-act[data-id]') as unknown as El[])]
    const more = head.querySelector('.tab-more:not(.tab-sleep)')
    const plus = head.querySelector('.tab-act.add')
    return {
      width: w, tabs,
      noText: acts.filter(a => !a.hidden && a.classList.contains('ab-compact')).map(a => a.dataset.id!),
      hidden: acts.filter(a => a.hidden).map(a => a.dataset.id!),
      more: shows(more) ? more.textContent : null, moreIn: shows(more) ? inside(more.getBoundingClientRect()) : false,
      plus: shows(plus) && inside(plus.getBoundingClientRect()),
      menuIn: inside(head.querySelector('.ab-more')!.getBoundingClientRect()),
      closeIn: inside(head.querySelector('.pad-close')!.getBoundingClientRect()),
    }
  }, [sel, width] as const)

async function stateAt(page: Page, width: number): Promise<State> {
  await page.evaluate(([s, w]) => { document.querySelector(s)!.style.width = `${w}px` }, [WRAPPER, width] as const)
  await frames(page)
  await frames(page)
  return readState(page, width)
}

const brief = (s: State): string => `${s.width}: abas ${s.tabs.filter(t => !t.out).map(t => Math.round(t.width)).join('/')} | sem texto ${s.noText.length} | pins fora ${s.hidden.length} | ${s.more ?? '-'} | ${s.plus ? '+' : 'sem +'}`

test('frame pads on the model: one bar with the tabs, the pad group pinned, one ⋯ and the X; the space negotiation; a closed pad measures nothing', { timeout: 600_000 }, async () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setMinimumSize(1, 1); w.setContentSize(1600, 900) })

    // ---- 1. no tab at all: the name is in the bar ----
    assert.equal(await page.evaluate(() => window.__tether.focusablePanel()), undefined, 'no panel has the focus yet')
    await page.evaluate(id => window.__tether.togglePad(id), PANEL_PAD)
    const NT = `#pads .pad.shown[data-pad="${PANEL_PAD}"]`
    await page.waitForSelector(`${NT} .blank-view`)
    const none = await page.evaluate(s => {
      const w = document.querySelector(s)!
      const heads = w.querySelectorAll('.pad-head')
      const head = heads[0]
      return {
        heads: heads.length, inCard: !!head?.parentElement?.classList.contains('pad-card'),
        title: head?.querySelector(':scope > .pad-title')?.textContent ?? null,
        tabs: w.querySelectorAll('.dv-tab').length, more: w.querySelectorAll('.pad-more').length, close: w.querySelectorAll('.pad-close').length,
        float: w.querySelectorAll('.pad-float').length, message: w.querySelector('.blank-message')?.textContent ?? null,
      }
    }, NT)
    assert.deepEqual(none, { heads: 1, inCard: true, title: 'Prancheta do painel', tabs: 0, more: 1, close: 1, float: 0, message: 'Nenhum painel em foco.' }, 'no tab: the name, the "⋯" and the X in the one bar; the empty state under it')
    await page.evaluate(id => window.__tether.togglePad(id), PANEL_PAD)
    await page.waitForFunction(() => !window.__tether.sidebars()?.right.open)

    // ---- 2. the desk pad with four tabs: one bar ----
    await page.evaluate(id => window.__tether.togglePad(id), DESK_PAD)
    await page.waitForSelector(`${WRAPPER} .dv-tab`)
    for (let i = 0; i < 8 && await page.locator(`${WRAPPER} .dv-tab`).count() < TABS; i++) {
      const n = await page.locator(`${WRAPPER} .dv-tab`).count()
      await page.click(`${WRAPPER} .tab-act.add`)
      await page.waitForFunction(([s, was]) => document.querySelectorAll(`${s} .dv-tab`).length !== was, [WRAPPER, n] as const).catch(() => {})
    }
    assert.equal(await page.locator(`${WRAPPER} .dv-tab`).count(), TABS, 'four tabs in the pad')
    // The first tab is the active one: the tabs that leave are the ones after it.
    await page.locator(`${WRAPPER} .dv-tab`).first().click()
    await page.waitForFunction(s => document.querySelector(`${s} .dv-tab`)!.classList.contains('dv-active-tab'), WRAPPER)
    // Wide enough for everything to show (at the pad's own width the bar has already given way: step 4).
    await stateAt(page, 1000)
    const one = await page.evaluate(([s, group]) => {
      const w = document.querySelector(s)!
      const heads = w.querySelectorAll('.pad-head')
      const head = heads[0]
      if (!head) return { heads: 0 }
      const cs = getComputedStyle(head)
      const pin = head.querySelector(`.action-bar .ab-act[data-id="${group}"]`)
      const order = [...(head.querySelectorAll('.dv-tab, .tab-act.add, .action-bar .ab-act[data-id], .ab-more, .pad-close') as unknown as El[])]
        .filter(e => !e.hidden && e.getBoundingClientRect().width > 0)
        .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
        .map(e => e.classList.contains('dv-tab') ? 'tab' : e.classList.contains('add') ? '+' : e.classList.contains('ab-more') ? '⋯' : e.classList.contains('pad-close') ? 'X' : e.dataset.id!)
      const card = head.closest('.frame, .pad-card')
      return {
        heads: heads.length, height: Math.round(head.getBoundingClientRect().height), rule: cs.borderBottomWidth,
        bg: cs.backgroundColor, tone: getComputedStyle(w).getPropertyValue('--pad-head-bg').trim().startsWith('color-mix('),
        inCard: !!card && card.getBoundingClientRect().top <= head.getBoundingClientRect().top + 0.5,
        tabsIn: head.querySelectorAll('.dv-tab').length, tabsAll: w.querySelectorAll('.dv-tab').length,
        title: w.querySelectorAll('.pad-title').length,
        more: w.querySelectorAll('.ab-more').length, close: w.querySelectorAll('.pad-close').length, float: w.querySelectorAll('.pad-float').length,
        pin: !!pin, pinLabel: pin?.dataset.label ?? null, pinCaret: !!pin?.querySelector('.pin-caret'), pinIcon: !!pin?.querySelector('svg:not(.pin-caret)'),
        order,
      }
    }, [WRAPPER, PAD_GROUP] as const)
    console.log(JSON.stringify({ one }))
    assert.equal(one.heads, 1, 'one bar only')
    assert.equal(one.height, 32, 'the bar is 32 px tall')
    assert.equal(one.rule, '1px', 'a rule under the bar')
    assert.ok(one.tone, 'the pad carries the tab strip\'s tone')
    assert.ok(one.inCard, 'the bar is the first row inside the card')
    assert.equal(one.tabsIn, TABS, 'the tabs are inside the bar')
    assert.equal(one.tabsAll, TABS, 'and nowhere else')
    assert.equal(one.title, 0, 'with tabs the name is not written: the tabs take its place')
    assert.equal(one.more, 1, 'one "⋯" in the whole pad')
    assert.equal(one.close, 1, 'one X of the pad')
    assert.equal(one.float, 0, 'no floating "⋯"')
    assert.ok(one.pin, 'the pad\'s own group is pinned by the app')
    assert.ok(one.pinLabel?.startsWith('Prancheta da mesa'), `the pinned group is named for the pad (${one.pinLabel})`)
    assert.ok(one.pinCaret && one.pinIcon, 'the pinned group shows the pad\'s icon and a caret')
    assert.deepEqual(one.order, ['tab', 'tab', 'tab', 'tab', '+', DETAILS, PAD_GROUP, 'pad.dock', '⋯', 'X'], 'the order: tabs, "+", the pane\'s pins, the pad\'s group, the dock pin, "⋯", X')

    // ---- 3. the "⋯": the pane's menu, the pad's rows in one submenu; the pinned group opens the pad's rows ----
    await page.click(`${WRAPPER} .pad-head .ab-more`)
    await page.locator('#ctx-menu > li').first().waitFor()
    const rootRows = await ctxRows(page)
    assert.equal(rootRows.filter(r => r.includes('Prancheta da mesa')).length, 1, `one submenu named for the pad: ${rootRows.join(' | ')}`)
    assert.ok(!rootRows.some(r => r.includes('Fechar Prancheta da mesa')), 'the pad\'s rows are not in the root')
    assert.ok(!rootRows.some(r => r.includes('Nova aba')), 'the "+" is in the bar, not in the menu')
    await (await revealCtxItem(page, 'Fechar Prancheta da mesa')).waitFor({ state: 'visible' })
    await closeMenu(page)
    await page.click(`${WRAPPER} .pad-head .ab-act[data-id="${PAD_GROUP}"]`)
    await page.locator('#ctx-menu li', { hasText: 'Fechar Prancheta da mesa' }).first().waitFor({ state: 'visible' })
    await page.locator('#ctx-menu li', { hasText: 'Mover para a barra esquerda' }).first().waitFor({ state: 'visible' })
    await closeMenu(page)
    await frames(page)

    // ---- 4. the space negotiation ----
    // Both pins with their text, written in the person's marks, so that "drop the text" is a step to see.
    await page.evaluate(async ([surface, pins]) => {
      const ui = await window.tether.getUi()
      window.tether.setUi({ ...ui, menus: { version: 1, menus: { [surface]: { pins } } } })
    }, ['pane-header', PINS] as const)
    for (const id of ORDER) await page.waitForSelector(`${WRAPPER} .pad-head .ab-act[data-id="${id}"][data-text="true"]`)

    const widths: number[] = []
    for (let w = 1100; w >= 170; w -= 10) widths.push(w)
    const down: State[] = []
    for (const w of widths) down.push(await stateAt(page, w))
    console.log(JSON.stringify({ states: down.map(brief) }))

    const prefix = (ids: string[]): boolean => ids.every(id => ORDER.slice(0, ids.length).includes(id))
    const ids = down[0]!.tabs.map(t => t.id)
    let last = { noText: 0, hidden: 0, out: 0, plusOut: false, widest: 0 }
    /** A sweep step of 10 px shared by the tabs: how far over their least width they may be right before the next thing gives way. */
    const NEAR = 10
    for (const s of down) {
      const at = `${s.width}px`
      const shown = s.tabs.filter(t => !t.out)
      const out = s.tabs.filter(t => t.out)
      const active = s.tabs.find(t => t.active)
      assert.deepEqual(s.tabs.map(t => t.id), ids, `${at}: the strip keeps its order`)
      // What never leaves.
      assert.ok(active && !active.out && active.inside, `${at}: the active tab is whole inside the bar`)
      assert.ok(active.width >= TAB_TINY - 0.5, `${at}: the active tab keeps its least width (${active.width})`)
      assert.ok(s.menuIn, `${at}: the "⋯" is whole inside the bar`)
      assert.ok(s.closeIn, `${at}: the X is whole inside the bar`)
      assert.equal(s.more, out.length ? `+${out.length}` : null, `${at}: the "+N" counts the tabs that left`)
      if (out.length) assert.ok(s.moreIn, `${at}: the "+N" is whole inside the bar`)
      assert.ok(shown.every(t => t.inside), `${at}: every shown tab is whole inside the bar`)
      // The order.
      const gave = s.noText.length + s.hidden.length
      // A pin that gives way frees room the tabs take back, so the tabs are read at the width right before: there they were at their least.
      if (gave > last.noText + last.hidden) assert.ok(last.widest <= TAB_MIN + NEAR, `${at}: the tabs were at their least width before a pin gave way (${last.widest})`)
      // A pin that left had dropped its text first: the texts are counted with the pins that left.
      assert.ok(prefix([...s.hidden, ...s.noText]), `${at}: texts drop from the end (${s.noText.join(', ')})`)
      assert.ok(prefix(s.hidden), `${at}: pins leave from the end (${s.hidden.join(', ')})`)
      if (s.hidden.length) assert.equal(s.noText.length + s.hidden.length, ORDER.length, `${at}: every text dropped before any pin leaves`)
      if (out.length) assert.equal(s.hidden.length, ORDER.length, `${at}: every pin left before any tab leaves`)
      assert.deepEqual(out.map(t => t.id), ids.filter(id => id !== active.id).slice(ids.length - 1 - out.length), `${at}: the inactive tabs leave from the end to the start`)
      if (!s.plus) assert.equal(out.length, TABS - 1, `${at}: the "+" leaves only once every inactive tab left`)
      if (active.width < TAB_MIN - 0.5) assert.ok(!s.plus, `${at}: the active tab shrinks only once the "+" left`)
      if (shown.length > 1) assert.ok(shown.every(t => t.width >= TAB_MIN - 0.5), `${at}: beside another, no tab is under its least width`)
      assert.ok(s.noText.length + s.hidden.length >= last.noText + last.hidden && s.hidden.length >= last.hidden && out.length >= last.out && (!last.plusOut || !s.plus), `${at}: narrower never gives back`)
      last = { noText: s.noText.length, hidden: s.hidden.length, out: out.length, plusOut: !s.plus, widest: Math.max(...shown.map(t => t.width)) }
    }
    const first = down[0]!, end = down[down.length - 1]!
    const outOf = (s: State): number => s.tabs.filter(t => t.out).length
    assert.ok(first.noText.length === 0 && first.hidden.length === 0 && outOf(first) === 0 && first.plus, `at ${first.width}px everything shows`)
    assert.ok(first.tabs.every(t => t.width > TAB_MIN + 0.5), 'wide, the tabs are as wide as what they show')
    assert.ok(down.some(s => s.noText.length === 0 && s.hidden.length === 0 && s.tabs.some(t => t.width < first.tabs.find(f => f.id === t.id)!.width - 0.5)), 'a width where only the tabs shrank')
    assert.ok(down.some(s => s.noText.length > 0 && s.hidden.length === 0), 'a width where texts dropped and no pin left')
    assert.ok(down.some(s => s.hidden.length > 0 && s.hidden.length < ORDER.length), 'a width where only some pins left')
    assert.ok(down.some(s => s.hidden.length === ORDER.length && outOf(s) === 0), 'a width where every pin left and every tab stays')
    for (let n = 1; n < TABS; n++) assert.ok(down.some(s => outOf(s) === n && s.plus), `a width where ${n} tab(s) left and the "+" stays`)
    assert.ok(down.some(s => !s.plus && s.tabs.find(t => t.active)!.width >= TAB_MIN - 0.5), 'a width where the "+" left and the active tab is whole')
    assert.ok(end.tabs.find(t => t.active)!.width < TAB_MIN - 0.5, `at ${end.width}px the active tab shrank`)

    for (const s of [...down].reverse()) {
      const back = await stateAt(page, s.width)
      assert.deepEqual(back, s, `widening back to ${s.width}px gives what narrowing gave`)
    }

    // The "+" out of the bar is a row of the "⋯".
    const noPlus = down.find(s => !s.plus)!
    await stateAt(page, noPlus.width)
    await page.click(`${WRAPPER} .pad-head .ab-more`)
    await page.locator('#ctx-menu li', { hasText: 'Nova aba' }).first().waitFor({ state: 'visible' })
    await closeMenu(page)

    // ---- 5. the "+N" lists the tabs that left; choosing one activates it ----
    const two = down.find(s => outOf(s) === 2)!
    const before = await stateAt(page, two.width)
    assert.deepEqual(before, two)
    const gone = before.tabs.filter(t => t.out).map(t => t.id)
    await page.click(`${WRAPPER} .pad-head .tab-more:not(.tab-sleep)`)
    await page.locator('#ctx-menu li[role^=menuitem]').first().waitFor({ state: 'visible' })
    assert.equal(await page.locator('#ctx-menu li[role^=menuitem]').count(), gone.length, 'the "+N" lists the tabs that left')
    await page.locator('#ctx-menu li[role^=menuitem]').last().click()
    await page.waitForFunction(([s, id]) => document.querySelector(`${s} .dv-tab.dv-active-tab [data-slot]`)?.dataset.slot === id, [WRAPPER, gone[gone.length - 1]!] as const)
    await frames(page); await frames(page)
    const after = await readState(page, two.width)
    const picked = after.tabs.find(t => t.id === gone[gone.length - 1])!
    assert.ok(picked.active && !picked.out && picked.inside, 'the chosen tab is the active one, in the bar')
    assert.equal(after.tabs.filter(t => t.out).length, 2, 'the bar still holds what fits')
    assert.equal(after.more, '+2')

    // ---- 6. a closed pad resized measures nothing; it pays when it opens ----
    const open = await stateAt(page, 420)
    await page.evaluate(id => window.__tether.togglePad(id), DESK_PAD)
    await page.waitForFunction(() => !window.__tether.sidebars()?.right.open)
    const closed = `#pads .pad[data-pad="${DESK_PAD}"]:not(.shown)`
    await page.waitForSelector(closed, { state: 'attached' })
    await frames(page); await frames(page)
    await page.evaluate(() => window.__tether.actionBars(true))
    for (const w of [300, 200, 560, 150]) {
      await page.evaluate(([s, px]) => { document.querySelector(s)!.style.width = `${px}px` }, [closed, w] as const)
      await frames(page)
    }
    await frames(page)
    const hidden = await page.evaluate(() => window.__tether.actionBars())
    console.log(JSON.stringify({ closedPad: { measures: hidden.measures, tabFits: hidden.tabFits } }))
    assert.equal(hidden.measures, 0, 'a closed pad resized: no fit of its bar')
    assert.equal(hidden.tabFits, 0, 'a closed pad resized: no pass over its tabs')
    await page.evaluate(([s, px]) => { document.querySelector(s)!.style.width = `${px}px` }, [closed, 420] as const)
    await page.evaluate(id => window.__tether.togglePad(id), DESK_PAD)
    await page.waitForSelector(WRAPPER)
    assert.deepEqual(await stateAt(page, 420), open, 'opened again, the bar is as it was at that width')

    // ---- 7. the X closes the pad ----
    await stateAt(page, 600)
    await page.click(`${WRAPPER} .pad-head .pad-close`)
    await page.waitForFunction(() => !window.__tether.sidebars()?.right.open)
    assert.equal(await page.locator(`#pads .pad.shown[data-pad="${DESK_PAD}"]`).count(), 0, 'the X closed the pad')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
